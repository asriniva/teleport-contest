import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {importLivesnap} from '../phase2-adapter.mjs';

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
