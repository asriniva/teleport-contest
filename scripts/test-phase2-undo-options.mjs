import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CVFS } from '../js/c-runtime/vfs.js';
import { importLivesnap } from '../phase2-adapter.mjs';

// Distinguish writes within one game tick without changing the game's clock.
const change = CVFS.prototype._changed;
let node, stamp = 1000;
CVFS.prototype._changed = function (file) {
    change.call(this, file);
    if (file.name === '.nethackrc') {
        node = file;
        file.mtime = ++stamp;
        file.ctime = ++stamp;
    }
};
async function checkRollback(record, undo) {
    const { session } = await importLivesnap(record);
    const snapshot = () => [node.mtime, node.ctime, node.bytes.slice()];
    async function play(keys) {
        for (const key of keys) await session.step(key);
    }
    try {
        await play('\x12');
        const original = snapshot();
        await play('#saveoptions\n   yes\n');
        const written = snapshot();
        assert.notEqual(original[0], written[0]);
        await play(undo);
        assert.deepEqual(snapshot(), original);
        await play('#redo\n');
        assert.deepEqual(snapshot(), written);
        // A single command-boundary Undo must also restore the file immediately.
        await play('\x1a');
        assert.deepEqual(snapshot(), original);
        await play('#redo\n');
        assert.deepEqual(snapshot(), written);
        // The same settings can be written twice in a single game tick.
        await play('\x12#saveoptions\n   yes\n\x12');
        const again = snapshot();
        assert.notEqual(again[0], written[0]);
        assert.deepEqual(again[2], written[2]);
        await play('\x1a');
        assert.deepEqual(snapshot(), again);
        await play('\x1a');
        assert.deepEqual(snapshot(), written);
        await play('#redo 2\n');
        assert.deepEqual(snapshot(), again);
        await play('2\x1a');
        assert.deepEqual(snapshot(), written);
        // Force a fresh runtime to use the portable checkpoint across level travel.
        await session.exportLivesnap();
        const prior = node;
        await play('\x162\n\x1a#\x1b');
        assert.ok(node !== prior);
        assert.deepEqual(snapshot(), written);
    } finally {
        await session.close();
    }
}
try {
    for (const game of ['base', 'quendor']) {
        const record = JSON.parse(readFileSync(new URL(`../phase2/example/${game}.livesnap.json`, import.meta.url)));
        for (const path of ['/home/rodney/.nethackrc', '/nethack/.nethackrc', '.nethackrc']) {
            record.config.configfile_path = path;
            // Undo immediately or after a redraw, then verify both Redo paths.
            await checkRollback(record, '\x1a');
            await checkRollback(record, '\x122\x1a');
        }
    }
} finally {
    CVFS.prototype._changed = change;
}
