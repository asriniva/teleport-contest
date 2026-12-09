import assert from 'node:assert/strict';
import fs from 'node:fs';
import { importLivesnap } from '../phase2-adapter.mjs';

const record = JSON.parse(fs.readFileSync('phase2/example/quendor.livesnap.json'));
const mod = record.config.jsModules[0];
mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
    let climbs = 0, arrivals = 0;
    const { hero, yn, createObject } = api;
    api.on('hero_climb', async () => {
        api.state.set('climbs', ++climbs);
        if (api.state.get('prefix')) await api.transfer('dungeon:0:1', 'Across', [4,4]);
        api.state.set('prefix', true);
        return false;
    });
    api.on('level_travel', async () => {
        const visit = ++arrivals;
        const answer = await yn('Check the landing?');
        const { x, y } = hero();
        const coin = await createObject({id:'gold piece', quantity:climbs+visit}, x, y);
        api.state.set('landing', {climbs, visit, answer, position:[x,y], id:coin.oid});
    });`);

async function cross(session, answer, expectedClimbs) {
    const prompt = await session.step('<');
    assert.equal(prompt.phase, 'prompt');
    assert.match(prompt.screen.cells[0].map(cell => cell.ch).join(''), /Check the landing\?/);
    const result = await session.step(answer);
    assert.equal(result.phase, 'command');
    const {game} = await session.exportLivesnap();
    const global = game.parts.global;
    const {landing,climbs} = Object.values(global.extensions)[0].moduleState.quendor;
    const level = game.parts[game.manifest.currentLevel];
    const coin = level.entities.objects['object:' + landing.id];
    assert.equal(climbs,expectedClimbs);
    assert.deepEqual(landing,{climbs, visit:1, answer, position:coin.position, id:landing.id});
    assert.equal(coin.quantity,String(climbs+1));
    return coin;
}

const {session} = await importLivesnap(record);
try {
    assert.equal((await session.step('<')).phase, 'command');
    const prefix = await session.exportLivesnap();
    const coin = await cross(session,'y',2);
    await session.step('\x1a');
    assert.deepEqual(await cross(session,'n',2),coin);
    await session.step('\x1a');
    for (const key of '#redo\n') await session.step(key);
    const {game} = await session.exportLivesnap();
    assert.deepEqual(game.parts[game.manifest.currentLevel].entities.objects[coin.id],coin);
    assert.equal((await session.step('.')).phase,'command');

    const fresh = await importLivesnap(prefix);
    try { await cross(fresh.session,'n',1); }
    finally { await fresh.session.close(); }
} finally { await session.close(); }
