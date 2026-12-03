import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { importLivesnap } from '../phase2-adapter.mjs';

const fixture = new URL('../phase2/example/quendor.livesnap.json', import.meta.url);
const moduleState = 'ai.mazesofmenace.phase2.modules.v1';
const quarry = 'level:71';
const seam = 19 * 80 + 41;
const hall = 8 * 80 + 69;

async function command(record, keys, messages = []) {
    const { session } = await importLivesnap(record);
    try {
        let observation;
        for (const key of keys) observation = await session.step(key);
        for (let i = 0; i < 12; i++) {
            messages.push(observation.screen.cells[0].map(cell => cell.ch).join('').trim());
            if (observation.phase === 'command') break;
            observation = await session.step(' ');
        }
        assert.equal(observation.phase, 'command');
        return await session.exportLivesnap();
    } finally {
        await session.close();
    }
}

// Enter through native wizard level teleport so both native generation and the
// Quarry builder must work after importing the supplied checkpoint.
const initial = JSON.parse(await readFile(fixture, 'utf8'));
let record = await command(initial, '\x168\n');
assert.equal(record.game.manifest.currentLevel, quarry);
assert.equal(record.game.parts[quarry].map.columns.terrain[seam], 'secret door');

// Position the hero next to the seam and inside the hall. The normal turn
// boundary runs Quendor's listeners; each call starts a fresh engine.
function place(x, y) {
    const hero = record.game.parts.global.hero;
    hero.position = [x,y];
    hero.previousPosition = [x,y];
}
place(40,19);
record = await command(record, '.');
assert.equal(record.game.parts[quarry].map.columns.doorState[seam], 'closed');
assert.equal(record.game.parts.global.extensions[moduleState].moduleState.quendor.quarry_passage_found, true);
assert.equal(record.game.parts[quarry].map.columns.seenDirections[hall], 0);
record.game.parts[quarry].entities.traps['trap:69:8'].seen = false;

place(52,8);
record = await command(record, '.');
const mapped = record.game.parts[quarry];
assert.equal(mapped.map.columns.doorState[seam], 'closed');
assert.equal(mapped.map.columns.seenDirections[hall], 255);
assert.equal(mapped.entities.traps['trap:69:8'].seen, true);
assert.equal(record.game.parts.global.extensions[moduleState].moduleState.quendor.puzzle_hall_mapped, true);

place(27,17);
const messages = [];
record = await command(record, '<', messages);
assert.match(messages.join(' '), /egg drops out of the tree/);
const level = record.game.parts[quarry];
assert.equal(level.map.columns.seenDirections[hall], 255);
const eggs = Object.values(level.entities.objects).filter(object => object.artifact === 'mod:quendor:egg_artifact');
assert.equal(eggs.length, 1);
const [egg] = eggs;
assert.deepEqual(egg.position, [27,17]);
assert.equal(egg.condition.locked, true);
assert.equal(egg.knownLock ?? false, false);
assert.equal(egg.knownBuc ?? false, false);
assert.equal(egg.knownContents, true);
const { session: restored } = await importLivesnap(record);
try {
    const saved = await restored.exportLivesnap();
    assert.deepEqual(saved.game.parts[quarry].entities.objects[egg.id], egg);
} finally {
    await restored.close();
}
console.log('Quarry generation, seam discovery, hall mapping and the locked egg survive independent handoffs.');
