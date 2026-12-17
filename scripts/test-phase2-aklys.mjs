import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSession, importLivesnap } from '../phase2-adapter.mjs';

const example = JSON.parse(await readFile(new URL('../phase2/example/session.json', import.meta.url)));
const row = (obs, n) => obs.screen.cells[n].map(c => c.ch).join('').trim();
async function input(session, keys) {
    let obs;
    for (const key of keys) obs = await session.step(key);
    return obs;
}

for (const [seed, message, frames] of [
    [2026, 'Your tethered aklys snaps back but the tether slips from your arm.', 4],
    [7, 'Your tethered aklys returns and hits your arm!--More--', 0]
]) {
    const {session} = await createSession({...example.segments[0].config, seed});
    try {
        await input(session, ' \x17blessed +3 aklys\nwe\x17blindfold\nPf    ');
        const before = await session.exportLivesnap();
        const {session: resumed} = await importLivesnap(before);
        try {
            let obs;
            for (const key of 'tel     i') {
                obs = await session.step(key);
                assert.deepEqual(await resumed.step(key), obs);
                if (key === 'l') {
                    assert.equal(row(obs,0), message);
                    assert.equal(obs.animationFrames.length, frames);
                }
            }
            assert.ok(obs.screen.cells.some((_, i) => row(obs,i) === 'e - an aklys'));
        } finally { await resumed.close(); }
    } finally { await session.close(); }
}

const {session} = await createSession({...example.segments[0].config, seed:22});
try {
    await input(session, ' \x17blessed +3 aklys\nwetel   tel   ');
    const before = await session.exportLivesnap();
    const lost = await input(session, 'tel');
    assert.equal(row(lost,0), 'The tether comes off your arm.');
    assert.equal(lost.animationFrames.length, 3);
    await session.step('\x1a');
    const after = await session.exportLivesnap();
    assert.deepEqual(after.game.parts.global.hero.inventory, before.game.parts.global.hero.inventory);
    assert.deepEqual(await input(session, 'tel'), lost);
} finally { await session.close(); }
console.log('Aklys return messages, inventory, flight frames, handoff and undo matched.');
for (const [seed, message] of [
    [7, 'The war hammer named Mjollnir hits your arm!--More--'],
    [23, 'Something lands at your feet.']
]) {
    const {session} = await createSession({...example.segments[0].config, seed});
    try {
        await input(session, ' \x17blessed gauntlets of power\nWe   \x17blessed Mjollnir\nwf    \x17blindfold\nPg    ');
        const before = await session.exportLivesnap();
        const {session: resumed} = await importLivesnap(before);
        try {
            let obs = await input(session, 'tfl');
            assert.equal(row(obs, 0), message);
            assert.deepEqual(await input(resumed, 'tfl'), obs);
            for (let i = 0; i < 20 && obs.phase === 'prompt'; i++) {
                obs = await session.step(' ');
                assert.deepEqual(await resumed.step(' '), obs);
            }
            assert.equal(obs.phase, 'command');
            const after = await session.exportLivesnap();
            assert.deepEqual(await resumed.exportLivesnap(), after);
            await session.step('\x1a');
            assert.deepEqual(await session.exportLivesnap(), before);
            await input(session, '#redo\n');
            assert.deepEqual(await session.exportLivesnap(), after);
        } finally { await resumed.close(); }
    } finally { await session.close(); }
}
console.log('Blind Mjollnir returns matched across handoff, undo and redo.');
