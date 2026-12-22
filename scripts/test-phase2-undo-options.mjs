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
// A fresh launch replaces the options inode. Rejected More keys must
// move the following prompt forward too, even with a learned Escape.
async function checkPromptRetry() {
    const record = JSON.parse(readFileSync(new URL('../phase2/example/base.livesnap.json', import.meta.url)));
    record.config.configfile_path = '/nethack/.nethackrc';
    const {session} = await importLivesnap(record);
    function play(keys) {
        let observation;
        for (const key of keys) observation = session.step(key);
        return observation;
    }
    try {
        const before = play('db'), original = node;
        assert.ok(original);
        for (const ignored of ['u', 'uu', 'uhj']) {
            let more = play('tb');
            const expected = structuredClone({...more,rng:[],animationFrames:[]});
            for (const key of ignored) {
                // The caller can edit its observation before a rejected key repeats the page.
                more.screen.cells[0] = [];
                more.screen.cursor.col = -1;
                more.turn = -1;
                more.phase = 'terminal';
                more = play(key);
                assert.deepEqual(more, expected);
            }
            const prompt = play('\x1b');
            assert.match(prompt.screen.cells[0].map(cell=>cell.ch).join(''), /What do you want to throw/);
            const done = play(' ');
            assert.equal(done.phase, 'command');
            assert.ok(node === original, 'prompt retry relaunched the game');
        }
        assert.deepEqual(play('3\x1a').screen, before.screen);
        assert.equal(play('#redo 3\n').phase, 'command');
    } finally { await session.close(); }
}
// The first teleport prompt shows the Lua map tip after the More message.
// Escape through both and cancel the cursor without losing the command start.
async function checkMapTip() {
    const record = JSON.parse(readFileSync(new URL('../phase2/example/base.livesnap.json', import.meta.url)));
    record.config.configfile_path = '/nethack/.nethackrc';
    const {session, observation} = await importLivesnap(record);
    const original = node;
    try {
        const line = key => session.step(key).screen.cells[0].map(c=>c.ch).join('');
        assert.match(line('\x14'), /--More--/);
        assert.match(line('\x1b'), /Tip: Farlooking/);
        assert.match(line('\x1b'), /Move cursor/);
        const end = session.step('\x1b');
        assert.equal(end.phase, 'command');
        assert.ok(node === original, 'map tip cancellation relaunched the game');
        const after = await session.exportLivesnap();
        assert.equal(after.game.parts.global.commandContext.tipsShown, '8');
        assert.deepEqual(session.step('\x1a').screen, observation.screen);
        assert.equal((await session.exportLivesnap()).game.parts.global.commandContext.tipsShown, '0');
        for (const key of '#redo\n') session.step(key);
        assert.deepEqual(await session.exportLivesnap(), after);
    } finally { await session.close(); }
}
try {
    await checkMapTip();
    await checkPromptRetry();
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
