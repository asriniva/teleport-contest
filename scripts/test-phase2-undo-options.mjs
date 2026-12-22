import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CVFS } from '../js/c-runtime/vfs.js';
import { importLivesnap } from '../phase2-adapter.mjs';

const record = JSON.parse(readFileSync(new URL('../phase2/example/quendor.livesnap.json', import.meta.url)));
record.config.configfile_path = '/home/rodney/.nethackrc';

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
try {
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
        // Leave the written boundary so Redo has a retained checkpoint for it.
        await play('\x122\x1a');
        assert.deepEqual(snapshot(), original);
        await play('#redo\n');
        assert.deepEqual(snapshot(), written);
        // A single command-boundary Undo must also restore the file immediately.
        await play('\x1a');
        assert.deepEqual(snapshot(), original);
        await play('#redo\n');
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
} finally {
    CVFS.prototype._changed = change;
}
