import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as adapter from '../phase2-adapter.mjs';
const {createSession, importLivesnap} = adapter;

const { segments } = JSON.parse(readFileSync(new URL('../phase2/example/session.json', import.meta.url)));
for (const wand of ['teleportation', 'cancellation']) {
    const { session } = await createSession(segments[0].config);
    try {
        let observation;
        for (const key of ` \x17blessed ring of invisibility\nPel \x17wand of ${wand}\nlE- hello\nE`)
            observation = await session.step(key);
        assert.equal(observation.screen.cells[6][4].ch, '`');
        for (const key of 'f  bye') {
            observation = await session.step(key);
            assert.equal(observation.screen.cells[6][4].ch, '·');
        }
    } finally {
        await session.close();
    }
}
console.log('Floor engraving clears at the disappearance prompt for both wands.');

const base = JSON.parse(readFileSync(new URL('../phase2/example/base.livesnap.json', import.meta.url)));
const game = await importLivesnap(base);
try {
    for (const key of 'E- silver ' + Buffer.from('☾').toString('latin1') + ' mark\n') await game.session.step(key);
    const saved = await game.session.exportLivesnap();
    const level = saved.game.parts[saved.game.manifest.currentLevel];
    const entry = level.entities.engravings['engraving:' + saved.game.parts.global.hero.position.join(':')];
    for (const key of ['actualText','rememberedText','pristineText']) assert.equal(entry[key], 'silver ☾ mark');
    entry.recoverableText = '  ' + entry.actualText;
    entry.recoverableRememberedText = ' ' + entry.rememberedText;
    const context = saved.game.parts.global.commandContext.engraving;
    context.text = 'silver ☾ mark';
    context.nextCharacterIndex = Buffer.byteLength('silver ☾');
    const copy = await importLivesnap(saved);
    try { assert.deepEqual(await copy.session.exportLivesnap(), saved); }
    finally { await copy.session.close(); }
    // BUFSZ includes the NUL. Count the bytes of the last character at the cursor.
    context.text = '雪'.repeat(85);
    context.nextCharacterIndex = 255;
    const full = await importLivesnap(saved);
    try {
        await full.session.step('s');
        await full.session.step('\x1a');
        assert.deepEqual((await full.session.exportLivesnap()).game.parts.global.commandContext.engraving, context);
    } finally { await full.session.close(); }
    context.text += 'x';
    await assert.rejects(importLivesnap(saved), /engraving text or cursor/);
    Object.assign(context,{text:'a\0b',nextCharacterIndex:1});
    await assert.rejects(importLivesnap(saved), /engraving text or cursor/);
} finally { await game.session.close(); }

// read_engr_at copies the visible bytes into an independently advanced
// remembered cursor. The pristine text immediately follows that buffer.
for (const [actualText, prefix, pristineText] of [
    ['bright glow!', '   ', 'bright glow!'],
    ['éééé.', '雪', 'αβγδ.']
]) {
    const save = structuredClone(base), {parts} = save.game;
    const {level, position} = parts.global.hero, id = 'engraving:' + position.join(':');
    const entry = {id, position, type:'engraving', completionMove:'1', actualText, pristineText,
        rememberedText:'x', recoverableRememberedText:prefix + 'x'};
    parts[level].entities.engravings = {[id]:entry};
    parts[level].ordering.engravings = [id];
    const {session} = await importLivesnap(save);
    let copy;
    try {
        const read = async game => {
            let view = await game.step(':');
            while (view.phase === 'prompt') view = await game.step(' ');
            return view;
        };
        const before = await session.exportLivesnap();
        await read(session);
        const after = await session.exportLivesnap(), row = after.game.parts[level].entities.engravings[id];
        assert.equal(row.pristineText, pristineText);
        assert.equal(row.rememberedText, actualText);
        assert.equal(row.recoverableRememberedText, prefix + actualText);
        await session.step('\x1a');
        assert.deepEqual(await session.exportLivesnap(), before);
        for (const key of '#redo\n') await session.step(key);
        assert.deepEqual(await session.exportLivesnap(), after);
        ({session:copy} = await importLivesnap(after));
        assert.deepEqual(await read(copy), await read(session));
        assert.deepEqual(await copy.exportLivesnap(), await session.exportLivesnap());
    } finally { await copy?.close(); await session.close(); }
}

