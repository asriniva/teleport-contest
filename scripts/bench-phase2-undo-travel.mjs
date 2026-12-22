// Run each example in a separate process to isolate the RSS high-water mark.
// node --max-old-space-size=768 scripts/bench-phase2-undo-travel.mjs base
// node --max-old-space-size=768 scripts/bench-phase2-undo-travel.mjs quendor
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { importLivesnap } from '../phase2-adapter.mjs';

const game = process.argv[2] ?? 'base';
assert.ok(['base', 'quendor'].includes(game));
const path = new URL('../phase2/example/' + game + '.livesnap.json', import.meta.url);
const save = JSON.parse(readFileSync(path));
const start = performance.now();
const { session, observation } = await importLivesnap(save, {...save.config, historyLimit:250});
let current = observation;
const settled = () => ({...current, rng:[], animationFrames:[]});

async function play(keys) {
    for (const key of keys) current = await session.step(key);
}
async function move(keys) {
    await play(keys);
    for (let i = 0; current.phase === 'prompt' && i < 12; i++)
        await play(i % 3 === 2 ? ' ' : '\x1b');
    assert.equal(current.phase, 'command');
}
function report(round) {
    console.log(JSON.stringify({game, round, elapsedMs:Math.round(performance.now() - start),
        peakMiB:Math.ceil(process.resourceUsage().maxRSS / 1024)}));
}
try {
    for (let i = 0; i < 250; i++) await move('\x12');
    report(0);
    for (let round = 1; round <= 24; round++) {
        const route = ['s', '\x16' + (round + 1) + '\n', '\x12', 's', '\x161\n', '\x12'];
        const before = settled();
        for (const keys of route) await move(keys);
        const after = settled(), original = await session.exportLivesnap();
        await play('6\x1a');
        assert.deepEqual(current, before);
        await play('#redo 6\n');
        assert.deepEqual(current, after);
        await play('6\x1a');
        assert.deepEqual(current, before);
        for (const keys of route) await move(keys);
        assert.deepEqual(settled(), after);
        const branch = await session.exportLivesnap();
        const conduct = original.game.parts.global.hero.conduct;
        assert.equal(conduct.reserved1, round - 1);
        conduct.reserved1++;
        assert.deepEqual(branch, original);
        report(round);
    }
} finally {
    await session.close();
}
