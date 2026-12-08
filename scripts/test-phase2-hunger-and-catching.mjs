import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { importLivesnap } from '../phase2-adapter.mjs';
import { enumIndex, gameGlobals } from '../js/nethack/livesnap-state.js';
import { phase2RecordingProfile } from '../js/recording-profile.js';
import { prepareRecorderLaunch, recorderKey } from '../js/standalone-recorder-adapter.js';
import { DEFAULT_RECORDING_EPOCH } from '../js/wasm-replay-support.js';

const base = JSON.parse(readFileSync(new URL('../phase2/example/base.livesnap.json',import.meta.url)));
const {config} = base;
const launch = await prepareRecorderLaunch(config,phase2RecordingProfile(config),DEFAULT_RECORDING_EPOCH);
// Leave the starting kitten on its level, search downstairs, and return. Native
// C restores its hunger at turn 1000. The stale value before catch-up is 1004.
const keys = ' \x14  lllllll.\x162\n   15s\x161\n   ';
const exhausted = new Error('End of input');
let index = 0;
const {program,name} = launch(() => {
    if (index === keys.length) throw exhausted;
    return recorderKey(keys.charCodeAt(index++));
});
assert.throws(() => program.run(['-u',name],{programName:'nethack'}),err => err === exhausted);
const env = program.environment, G = gameGlobals(env);
const deadlines = [];
for (let m = G('svl').level.monlist; m; m = m.nmon) {
    if (m.mextra?.edog) deadlines.push(m.mextra.edog.hungrytime);
}
assert.deepEqual(deadlines,[1000n]);

// Call the same helper used when a monster's projectile enters the hero's square.
// Pinned C draws once for an awake hero, even if another effect prevents movement.
const u = G('u','struct you'), dagger = enumIndex('object','dagger');
const rolls = () => new TextDecoder().decode(env.filesystem.readFile('/rng.log')).split('\n')
    .filter(line => line.includes('u_catch_thrown_obj')).length;
for (const [multi,sleep,hunger,expected] of [[-3,1n,1,0],[-3,0n,5,0],[-3,0n,1,1],[0,0n,1,1]]) {
    G('gm').multi = multi;
    u.usleep = sleep;
    u.uhs = hunger;
    const object = env.resolve('mksobj')(dagger,0,0), before = rolls();
    env.enableMthrowu().call('u_catch_thrown_obj',object);
    assert.equal(rolls() - before,expected);
}
console.log('Pet hunger after a level return and four projectile catch states match C.');

for (const category of ['satiated',null]) {
    const save = structuredClone(base);
    save.game.parts.global.hero.hunger = {nutrition:99,category:'hungry'};
    save.game.parts.global.commandContext.savedMealHungerCategory = category;
    const {session} = await importLivesnap(save);
    try {
        const stored = async () => (await session.exportLivesnap()).game.parts.global.commandContext.savedMealHungerCategory ?? null;
        assert.equal(await stored(),category);
        const wait = await session.step('.');
        assert.equal(wait.screen.cells[0].map(cell=>cell.ch).join('').trimEnd(),category ? 'You feel hungry.' : '');
        assert.equal(await stored(),null);
        await session.step('\x1a');
        assert.equal(await stored(),category);
    } finally { await session.close(); }
}
