// The same five native bits represent different fields on different terrain.
// Test the allowed combinations independently of the transfer descriptors.
import assert from 'node:assert/strict';
import { enums, enumIndex } from '../js/nethack/livesnap-state.js';
import { readSavedTerrain, writeSavedTerrain } from '../js/nethack/livesnap-level.js';

function valid(terrain, bits) {
    switch (terrain) {
    case 'door': return [0,1,2,4,8].includes(bits & 15);
    case 'altar': return [0,1,2,4].includes(bits & 7);
    case 'ladder': return (bits & 3) !== 3;
    case 'ice': return (bits & 24) !== 24;
    case 'drawbridge up':
    case 'drawbridge down': return [0,4,8,16].includes(bits & 28);
    default: return true;
    }
}

let count = 0;
for (const {key, cIndex} of enums.terrain) {
    for (let bits = 0; bits < 32; bits++) {
        if (!valid(key, bits)) {
            assert.throws(() => readSavedTerrain(cIndex, bits), /Unknown .* value/);
            continue;
        }
        const saved = readSavedTerrain(cIndex, bits);
        assert.equal(saved.terrain, key);
        assert.deepEqual(writeSavedTerrain(saved), [cIndex, bits]);
        count++;
    }
}

const read = (terrain, bits) => readSavedTerrain(enumIndex('terrain', terrain), bits);
assert.deepEqual(read('ice', 0), {terrain:'ice'});
assert.deepEqual(read('ice', 16), {terrain:'ice', iceOrigin:'moat'});
assert.deepEqual(read('drawbridge up', 0), {
    terrain:'drawbridge up', drawbridgeDirection:'north', drawbridgeSubstrate:'moat'
});
assert.deepEqual(read('secret door', 31), {
    terrain:'secret door', wallMode:7, doorState:'locked', doorTrapped:true
});
assert.throws(() => writeSavedTerrain({terrain:'door'}), /Missing Livesnap doorState/);
assert.throws(() => writeSavedTerrain({terrain:'ice', terrainTransitionResidue:8}), /overlaps/);
assert.throws(() => writeSavedTerrain({terrain:'room', doorTrapped:true}), /terrain field/);
console.log('Round-tripped', count, 'terrain combinations and rejected invalid flags.');
