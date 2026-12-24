import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSession, importLivesnap } from '../phase2-adapter.mjs';

// The judge compares exports with the reference after deleting only parts.presentation.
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
    const saved = await session.exportLivesnap();
    assert.deepEqual(privateKeys(saved), []);
    assert.equal(saved.game.manifest.requirements, undefined);
    // A reload of the public record exports it again unchanged.
    copy = (await importLivesnap(saved)).session;
    assert.deepEqual(await copy.exportLivesnap(), saved);
} finally { await session.close(); await copy?.close(); }
console.log('Livesnap exports write no port-private extensions outside parts.presentation.');
