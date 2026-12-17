// Run one game per process with --max-old-space-size=768. Timings include export.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { importLivesnap } from '../phase2-adapter.mjs';

const kind = process.argv[2] ?? 'quendor';
assert.ok(['base', 'quendor'].includes(kind));
const path = new URL('../phase2/example/' + kind + '.livesnap.json', import.meta.url);
const initial = JSON.parse(readFileSync(path));
const { session } = await importLivesnap(initial, { ...initial.config, historyLimit: 250 });
let moves = 0;

async function play(keys) {
    let result;
    for (const key of keys) {
        result = await session.step(key);
        if (result.phase === 'command') moves++;
    }
    for (let i = 0; i < 24 && result.phase === 'prompt'; i++) {
        result = await session.step(i % 2 ? '\x1b' : ' ');
        if (result.phase === 'command') moves++;
    }
    assert.equal(result.phase, 'command');
    return result;
}

async function navigate(keys, expected) {
    const start = performance.now();
    const restored = await play(keys);
    const saved = await session.exportLivesnap();
    const elapsed = performance.now() - start;
    assert.deepEqual(restored, { ...expected.observation, rng: [], animationFrames: [] });
    // Keep a mismatch from formatting several megabytes of state.
    assert.ok(isDeepStrictEqual(saved, expected.saved), 'Changed save at ' + expected.saved.game.manifest.currentLevel);
    return Math.round(elapsed);
}

try {
    let previous;
    for (let depth = 2; depth <= 48; depth++) {
        await play('\x16' + depth + '\n');
        const observation = await play('s');
        if (![33, 38, 42, 46, 48].includes(depth)) continue;
        const saved = await session.exportLivesnap();
        assert.equal(saved.game.manifest.currentLevel, 'level:' + depth);
        const current = { observation, saved };
        const length = JSON.stringify(saved).length;
        if (previous) {
            const count = moves;
            const undoMs = await navigate(count + '\x1a', previous);
            const redoMs = await navigate('#redo ' + count + '\n', current);
            console.log({ kind, depth, length, count, undoMs, redoMs });
        }
        moves = 0;
        previous = current;
    }
} finally {
    await session.close();
}
