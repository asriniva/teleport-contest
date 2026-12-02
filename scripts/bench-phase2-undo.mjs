// Run each limit in a fresh process, e.g. node --max-old-space-size=768 scripts/bench-phase2-undo.mjs 250
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSession } from '../phase2-adapter.mjs';

const limit = Number(process.argv[2] ?? 100);
const config = JSON.parse(readFileSync(new URL('../phase2/example/session.json', import.meta.url))).segments[0].config;
const storage = new Map();
const { session } = await createSession({ ...config, historyLimit: limit }, {
    storage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) }
});
const capture = [], restore = [], counted = [], replay = [];
const p95 = times => +times.sort((a, b) => a - b)[Math.ceil(0.95 * times.length) - 1].toFixed(2);
function play(keys) {
    let observation;
    for (const key of keys) observation = session.step(key);
    return observation;
}
try {
    session.step(' ');
    play('\x12'.repeat(8));
    const rss = process.memoryUsage.rss();
    play('\x12'.repeat(limit));
    for (let i = 0; i < 32; i++) {
        const start = performance.now();
        session.step('\x12');
        capture.push(performance.now() - start);
    }
    const wait = session.step('.');
    for (let i = 0; i < 5; i++) {
        const countStart = performance.now();
        play(String(limit));
        const start = performance.now();
        const back = session.step('\x1a');
        restore.push(performance.now() - start);
        counted.push(performance.now() - countStart);
        assert.equal(back.turn, wait.turn - 1);
        assert.deepEqual(back.rng, []);
        assert.deepEqual(back.animationFrames, []);
        const redo = play('#redo ' + limit + '\n');
        assert.deepEqual(redo, { ...wait, rng: [], animationFrames: [] });
    }
    session.step('\x1a');
    const start = performance.now();
    const forward = session.step('.');
    replay.push(performance.now() - start);
    assert.deepEqual(forward, wait);
    console.log(JSON.stringify({ limit, captureP95Ms: p95(capture), undoKeyP95Ms: p95(restore),
        countedUndoP95Ms: p95(counted), firstBranchMs: p95(replay),
        peakMiB: Math.round(process.resourceUsage().maxRSS / 1024),
        rssChangeMiB: Math.round((process.memoryUsage.rss() - rss) / 1048576) }));
} finally { session.close(); }
