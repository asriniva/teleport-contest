import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { importLivesnap } from '../phase2-adapter.mjs';

const fixture = JSON.parse(await readFile(new URL('../phase2/example/quendor.livesnap.json', import.meta.url)));
const current = r => r.game.parts[r.game.manifest.currentLevel];
const global = r => r.game.parts.global;
const quendor = g => g.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.quendor;
const line = o => o.screen.cells[0].map(c => c.ch).join('').trim();
async function keys(session, input) {
    let o;
    for (const key of input) o = await session.step(key);
    return o;
}
async function settle(session, o) {
    for (let i = 0; i < 25 && o.phase !== 'command'; i++)
        o = await keys(session, line(o).includes('For what do you wish') ? 'nothing\n' : ' ');
    assert.equal(o.phase, 'command', line(o));
    return session.exportLivesnap();
}
async function travel(record, command) {
    const {session} = await importLivesnap(record);
    try { return await settle(session, await keys(session, command)); }
    finally { await session.close(); }
}
let house = await travel(fixture, '\x165\n');
{
    const record = structuredClone(fixture), g = global(record);
    const sack = Object.values(g.entities.objects).find(o => o.type === 'food ration');
    Object.assign(sack, {type:'sack', weight:15, placement:{kind:'migrating', arrival:'random location',
        destination:current(house).identity, migrationOrigin:current(record).identity, doNotBreak:true}});
    g.hero.inventory = g.hero.inventory.filter(id => id !== sack.id);
    g.ordering.migratingObjects = [sack.id];
    quendor(g).trophy_case = Number(sack.id.split(':')[1]);
    const earth = await travel(record, '\x16?\n  O');
    assert.equal(current(earth).identity.dungeon, 'The Elemental Planes');
    assert.equal(global(earth).entities.objects[sack.id], undefined);
}
const raftHouse = structuredClone(house);
const raft = Object.values(current(raftHouse).entities.objects).find(o => o.placement.kind === 'floor' && !o.contents && !o.artifact);
Object.assign(raft, {type:'mod:quendor:folded_raft', weight:40});
quendor(global(raftHouse)).trophy_case = Number(raft.id.split(':')[1]);
for (const departure of [raftHouse, await travel(raftHouse, '\x161\n')]) {
    const earth = await travel(departure, '\x16?\n  O');
    assert.equal(current(earth).identity.dungeon, 'The Elemental Planes');
    assert.equal(global(earth).entities.objects[raft.id], undefined);
}
const box = Object.values(current(house).entities.objects).find(o => o.type === 'mod:quendor:trophy_case');
assert.ok(box);
global(house).hero.position = global(house).hero.previousPosition = box.position;
const {session: looting} = await importLivesnap(house);
try {
    house = await settle(looting, await keys(looting, '#loot\n: \x1b'));
} finally { await looting.close(); }
const g = global(house), artifact = current(house).entities.objects[box.contents[0]];
assert.equal(artifact.artifact, 'Orcrist');
const moduleState = quendor(g);
assert.equal(moduleState.trophy_case, Number(box.id.split(':')[1]));

// Add a nested, timed sack containing gold. The final score also counts Orcrist.
const objects = current(house).entities.objects;
const owner = id => ({kind:'contained', container:{$ref:'#/entities/objects/'+id}});
function addContent(parent, type, quantity) {
    const id = 'object:'+g.identity.nextEntity;
    g.identity.nextLightSource = g.identity.nextEntity = String(Number(g.identity.nextEntity)+1);
    const row = {...artifact, id, type, placement:owner(parent.id), quantity, weight:10,
        nameSource:'none', extra:{}};
    delete row.artifact;
    delete row.cursed;
    objects[id] = row;
    (parent.contents ??= []).push(id);
    return row;
}
const sack = addContent(objects[box.id], 'sack', '1');
const gold = addContent(sack, 'gold piece', '1000');
sack.timersAttached = 1;
const tid = 'timer:'+g.identity.nextTimer;
g.identity.nextTimer = String(Number(g.identity.nextTimer)+1);
(g.entities.timers ??= {})[tid] = {id:tid, kind:'object', action:'rot organic', deadline:'10000',
    target:{$ref:current(house).levelId+'#/entities/objects/'+sack.id}};
(g.scheduler.timerQueue ??= []).push(tid);

const main = await travel(house, '\x161\n');
for (const departure of [house, main]) {
    const earth = await travel(departure, '\x16?\n  O');
    assert.equal(current(earth).identity.depth, -1);
    assert.equal(current(earth).identity.dungeon, 'The Elemental Planes');
    const retained = global(earth).entities.objects;
    const {placement} = retained[box.id];
    assert.equal(placement.kind, 'migrating');
    assert.equal(placement.arrival, 'random location');
    assert.equal(placement.destination.levelId, current(house).levelId);
    assert.deepEqual(placement.migrationOrigin, placement.destination);
    assert.deepEqual(retained[box.id].contents, objects[box.id].contents);
    assert.equal(retained[artifact.id].artifact, 'Orcrist');
    assert.equal(retained[sack.id].timersAttached, 0);
    assert.equal(retained[gold.id].quantity, '1000');
    assert.ok(!global(earth).entities.timers?.[tid]);
    if (departure === main) {
        const portal = Object.values(current(earth).entities.traps).find(t => t.type === 'magic portal');
        global(earth).hero.position = global(earth).hero.previousPosition = portal.position;
        const air = await travel(earth, '#sit\n');
        assert.equal(current(air).levelId, portal.destinationLevel);
        assert.deepEqual(global(air).entities.objects[box.id], retained[box.id]);
    }
    const {session} = await importLivesnap(earth);
    try { assert.deepEqual(global(await session.exportLivesnap()).entities.objects[box.id], retained[box.id]); }
    finally { await session.close(); }
}

const up = Object.values(current(main).entities.stairs).find(s => s.up);
global(main).hero.position = global(main).hero.previousPosition = up.position;
const {session} = await importLivesnap(main);
try {
    let o = await keys(session, '<y'), screens = '';
    for (let i = 0; i < 40; i++) {
        screens += o.screen.cells.map(row => row.map(c => c.ch).join('')).join('\n')+'\n';
        if (screens.includes('You escaped from the dungeon')) break;
        const prompt = line(o);
        o = await session.step(prompt.includes('[ynq') ? (prompt.includes('possessions') ? 'y' : 'n') : ' ');
    }
    assert.match(screens, /Contents of the trophy case:/);
    assert.match(screens, /Contents of the .*sack:/);
    assert.match(screens, /Orcrist \(worth 2000 zorkmids and 5000 points\)/);
    assert.match(screens, /1000 pieces of gold/);
} finally { await session.close(); }
console.log('Endgame stash retention, fresh import, disclosure and scoring passed.');
