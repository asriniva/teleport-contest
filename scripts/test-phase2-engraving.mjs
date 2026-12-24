import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as adapter from '../phase2-adapter.mjs';
// These checks read the full replay-point record. The public export omits port-private extensions.
const full = opened => (opened.session.exportLivesnap = opened.session[adapter.fullExport], opened);
const createSession = async (...args) => full(await adapter.createSession(...args));
const importLivesnap = async (...args) => full(await adapter.importLivesnap(...args));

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
for (const [section,field,value] of [
    ['engraving','actionCount',2147483648], ['engraving','actionCount',-2147483649],
    ['engraving','position',[0,32768]], ['digging','position',[-32769,0]],
]) {
    const malformed = structuredClone(base);
    malformed.game.parts.global.commandContext[section][field] = value;
    await assert.rejects(importLivesnap(malformed), /outside native range/);
}
const game = await importLivesnap(base);
try {
    for (const key of 'E- silver ' + Buffer.from('☾').toString('latin1') + ' mark\n') await game.session.step(key);
    const saved = await game.session.exportLivesnap();
    const level = saved.game.parts[saved.game.manifest.currentLevel];
    const entry = level.entities.engravings['engraving:' + saved.game.parts.global.hero.position.join(':')];
    for (const key of ['actualText','rememberedText','pristineText']) assert.equal(entry[key], 'silver ☾ mark');
    for (const completionMove of ['9223372036854775808','-9223372036854775809']) {
        const malformed = structuredClone(saved);
        malformed.game.parts[level.levelId].entities.engravings[entry.id].completionMove = completionMove;
        await assert.rejects(importLivesnap(malformed), /engraving completion move outside native range/);
    }
    entry.recoverableText = '  ' + entry.actualText;
    entry.recoverableRememberedText = ' ' + entry.rememberedText;
    for (const key of ['actualText','rememberedText','pristineText','recoverableText','recoverableRememberedText']) {
        const malformed = structuredClone(saved);
        const row = malformed.game.parts[level.levelId].entities.engravings[entry.id];
        row[key] = 'lost\0' + row[key];
        await assert.rejects(importLivesnap(malformed), /engraving text containing NUL/);
    }
    for (const key of ['recoverableText','recoverableRememberedText']) {
        const malformed = structuredClone(saved);
        malformed.game.parts[level.levelId].entities.engravings[entry.id][key] += '!';
        await assert.rejects(importLivesnap(malformed), /recoverable engraving text/);
    }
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
    for (const [text,nextCharacterIndex] of [['',1],['é',3],['a\0b',1]]) {
        Object.assign(context,{text,nextCharacterIndex});
        await assert.rejects(importLivesnap(saved), /engraving text or cursor/);
    }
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

// Wiping can replace just one byte of a valid UTF-8 character in the dust.
{
    const config = {...base.config,seed:5101,datetime:'20260502120000',
        nethackrc:'OPTIONS=name:wizard,role:Wizard,race:human,gender:male,align:neutral,!legacy,!tutorial,eight_bit_tty,pettype:cat\n'};
    const {session} = await createSession(config);
    let copy;
    try {
        for (const key of ' E- '+Buffer.from('éééé').toString('latin1')+'\n: l') await session.step(key);
        const saved = await session.exportLivesnap();
        const engravings = saved.game.parts[saved.game.manifest.currentLevel].entities.engravings;
        const row = Object.values(engravings).find(r=>r.actualText.includes('\uFFFD'));
        assert.ok(row);
        const nativeBuffer = globalThis.Buffer;
        try {
            globalThis.Buffer = undefined;
            copy = (await importLivesnap(saved)).session;
        } finally { globalThis.Buffer = nativeBuffer; }
        for (const keys of ['h: ', '2\x1a', '#redo 2\n', '2\x1a', 's', '#redo\n']) {
            for (const key of keys) assert.deepEqual(await copy.step(key),await session.step(key));
            assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
        }
        row.extensions['org.nethack.engraving-text-bytes'].actualText = [0];
        await assert.rejects(importLivesnap(saved), /engraving text bytes/);
    } finally { await copy?.close(); await session.close(); }
}
