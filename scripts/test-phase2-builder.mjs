import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createSession, importLivesnap} from '../phase2-adapter.mjs';

const fixture = JSON.parse(await readFile(new URL('../phase2/example/quendor.livesnap.json', import.meta.url)));
async function generate(depth) {
    const {session} = await importLivesnap(fixture);
    try {
        let observation;
        for (const key of '\x16' + depth + '\n') observation = await session.step(key);
        for (let i=0; i<16 && observation.phase === 'prompt'; i++) observation = await session.step(' ');
        assert.equal(observation.phase, 'command');
        const save = await session.exportLivesnap();
        const level = save.game.parts[save.game.manifest.currentLevel];
        assert.equal(level.identity.depth, depth);
        return level.entities;
    } finally {
        await session.close();
    }
}
const house = await generate(5);
const objectByType = type => Object.values(house.objects).find(object => object.type === type);
const mailbox = objectByType('mod:quendor:mailbox'), leaflet = objectByType('mod:quendor:leaflet');
assert.deepEqual(mailbox.contents, [leaflet.id]);
assert.equal(leaflet.placement.container.$ref, '#/entities/objects/' + mailbox.id);
const sack = objectByType('sack');
assert.deepEqual(sack.contents.map(id => house.objects[id].type).sort(), ['clove of garlic','food ration']);
const maze = await generate(6);
const troll = Object.values(maze.monsters).find(monster => monster.species === 'rock troll');
assert.ok(troll);
assert.deepEqual(troll.inventory.map(id => maze.objects[id].type), ['axe']);
console.log('Quendor container contents and monster inventory passed.');

// The module checks native species names while looking for its Guardians.
const cave = structuredClone(fixture);
const monsters = cave.game.parts[cave.game.manifest.currentLevel].entities.monsters;
Object.values(monsters).find(mon => mon.species === 'cave spider').position = [65, 7];
delete cave.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.quendor.guardian_mids;
const {session} = await importLivesnap(cave);
try {
    assert.equal((await session.step('.')).phase, 'command');
} finally { await session.close(); }

// A named builder can replace a native special level without replacing its dungeon.
const config = JSON.parse(await readFile(new URL('../phase2/example/base.livesnap.json', import.meta.url))).config;
const id = 'forge', entry = 'index.mjs';
config.nethackrc = config.nethackrc.replace('mods:none', 'mods:forge');
config.jsModules = [{id, entry, files:{
    'module.json': JSON.stringify({id, entry, version:1, name:'Forge', description:'', defaultEnabled:true}),
    [entry]: `export function install() {}
        export const levels = {oracle: async api => {
            await api.des.level_init({style:'solidfill', fg:'.', lit:1});
            await api.des.stair('up', 3, 3);
            await api.des.stair('down', 5, 5);
            api.state.set('visits', (api.state.get('visits') ?? 0) + 1);
        }};`
}}];
const forge = await createSession(config);
try {
    let view = forge.observation;
    while (view.phase === 'prompt') view = await forge.session.step(' ');
    const start = await forge.session.exportLivesnap();
    const oracle = Object.values(start.game.parts.global.dungeon.specialLevels).find(row => row.key === 'oracle');
    for (const key of '\x16' + oracle.level.slice(6) + '\n') view = await forge.session.step(key);
    while (view.phase === 'prompt') view = await forge.session.step(' ');
    const built = await forge.session.exportLivesnap();
    assert.equal(built.game.manifest.currentLevel, oracle.level);
    assert.equal(built.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.forge.visits, 1);
    await forge.session.step('\x1a');
    assert.deepEqual(await forge.session.exportLivesnap(), start);
    for (const key of '#redo\n') await forge.session.step(key);
    assert.deepEqual(await forge.session.exportLivesnap(), built);
} finally { await forge.session.close(); }
