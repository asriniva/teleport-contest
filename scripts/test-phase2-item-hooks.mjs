// Exercise real item commands in separate branches from the public Quendor save.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {importLivesnap} from '../phase2-adapter.mjs';

const fixture = JSON.parse(await readFile(new URL('../phase2/example/quendor.livesnap.json', import.meta.url)));
async function useItem(type, keys, configure) {
    const save = structuredClone(fixture);
    const global = save.game.parts.global, level = save.game.parts[save.game.manifest.currentLevel];
    const item = Object.values(global.entities.objects).find(obj => obj.inventoryLetter === 'd');
    item.type = type;
    configure?.(item, global, level);
    const {session} = await importLivesnap(save);
    try {
        let observation;
        const messages = [];
        for (const key of keys) {
            observation = await session.step(key);
            messages.push(observation.screen.cells[0].map(cell => cell.ch).join('').trim());
        }
        assert.equal(observation.phase, 'command');
        const after = (await session.exportLivesnap()).game.parts.global;
        return {messages:messages.join('\n'), turns:Number(after.time.moves) - Number(global.time.moves),
            state:Object.values(after.extensions)[0].moduleState.quendor, position:global.hero.position};
    } finally {
        await session.close();
    }
}
for (const keys of ['ad', '#invoke\nd']) {
    const result = await useItem('mod:quendor:jeweled_egg', keys, (item, global) => {
        item.artifact = 'mod:quendor:egg_artifact';
        item.nameSource = 'artifact';
        item.condition.broken = true;
        global.progress.artifacts[item.artifact] = {exists:true,found:true};
    });
    assert.match(result.messages, /The broken clockwork will not stir\./);
    assert.equal(result.turns, 1);
}
const dip = await useItem('mod:quendor:folded_raft', '#dip\nd', (_, global, level) => {
    const [x, y] = global.hero.position;
    level.map.columns.terrain[y * level.map.width + x] = 'fountain';
});
assert.match(dip.messages, /There is no way to attach the valve to the fountain\./);
assert.equal(dip.turns, 1);

const mirror = await useItem('mirror', 'ad.');
assert.match(mirror.messages, /In what direction\?/);
assert.deepEqual([mirror.state.beacon.x, mirror.state.beacon.y], mirror.position);
assert.equal(mirror.turns, 1);
console.log('Quendor item command hooks passed.');
