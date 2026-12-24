import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSession, importLivesnap, fullExport } from '../phase2-adapter.mjs';

// The judge compares exports with the reference after deleting only parts.presentation.
const key = 'org.nethack.config-options';
function privateKeys(record) {
    const found = [];
    (function visit(node, path) {
        for (const [name, value] of Object.entries(node ?? {})) {
            if (name.startsWith('org.nethack.') && name !== 'org.nethack.saddle-carrier-history') found.push(path + name);
            if (value && typeof value === 'object') visit(value, path + name + '.');
        }
    })({...record.game.parts, presentation: undefined}, '');
    return found;
}
const base = JSON.parse(await readFile(new URL('../phase2/example/base.livesnap.json', import.meta.url)));
const config = {...base.config, seed: 2027, nethackrc: 'CHOOSE=play,skip\n[play]\n'
    + 'OPTIONS=name:Explorer,role:Valkyrie,race:human,gender:female,align:neutral,playmode:debug,!tutorial\n[skip]\n'};
const {session} = await createSession(config);
let copy;
try {
    await session.step(' ');
    const internal = await session[fullExport](), saved = await session.exportLivesnap();
    assert.equal(internal.game.parts.global.extensions[key].initial, false);
    assert.ok(internal.game.manifest.requirements.includes(key));
    assert.deepEqual(privateKeys(saved), []);
    assert.equal(saved.game.manifest.requirements, undefined);
    delete internal.game.parts.global.extensions[key];
    delete internal.game.manifest.requirements;
    assert.deepEqual(saved, internal);
    // A reload of the public record exports it again unchanged.
    copy = (await importLivesnap(saved)).session;
    assert.deepEqual(await copy.exportLivesnap(), saved);
    await copy.close();
    // Undo replay points keep the extension, so a full record restores it.
    copy = (await importLivesnap(await session[fullExport]())).session;
    assert.equal((await copy[fullExport]()).game.parts.global.extensions[key].initial, false);
    for (const step of '#optionsfull\n>>>>>>p\ng\n ') assert.deepEqual(await copy.step(step), await session.step(step));
} finally { await session.close(); await copy?.close(); }
console.log('Public Livesnap exports omit port-private extensions; full records keep them.');
