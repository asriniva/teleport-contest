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

// Changing level writes a crash-recovery file, which first copies the top line into the message
// history without advancing it (FIELDS.md 12.2). The screen does not show whether that happened.
const wizard = {...config, nethackrc: 'OPTIONS=name:Explorer,role:Wizard,race:human,gender:male,align:neutral\n'
    + 'OPTIONS=playmode:debug,!tutorial\n'};
const travel = (await createSession(wizard)).session;
try {
    let view;
    for (const key of '\r\r\x164\r') view = await travel.step(key);
    assert.equal(view.phase, 'command');
    const {history} = (await travel.exportLivesnap()).game.parts.global;
    assert.equal(history.messages[0].text, 'You materialize on a different level!');
    assert.deepEqual(history.messages[0], history.pendingMessage);
    assert.equal(history.oldestAtNextWrite, true);
} finally { await travel.close(); }
console.log('A level change copies the top line into the saved message history.');

// The unknown-command message leaves no line to recall, so Ctrl-P then shows a blank one. FIELDS.md 14
// requires a message wherever requiresAcknowledgement is true.
const recall = (await createSession(wizard)).session;
let recalled;
try {
    let view;
    for (const key of '\r\r \x10') view = await recall.step(key);
    assert.equal(view.phase, 'command');
    assert.equal(view.screen.cells[0].map(cell => cell.ch).join('').trim(), '');
    const saved = await recall.exportLivesnap();
    assert.deepEqual(saved.game.parts.presentation.messageWindow, {});
    recalled = await importLivesnap(saved);
    assert.deepEqual(recalled.observation.screen, view.screen);
    assert.deepEqual(await recalled.session.exportLivesnap(), saved);
} finally { await recall.close(); await recalled?.session.close(); }
console.log('Recalling a blank line saves no message.');
