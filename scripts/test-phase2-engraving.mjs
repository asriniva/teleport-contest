import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSession, importLivesnap } from '../phase2-adapter.mjs';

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
} finally { await game.session.close(); }
