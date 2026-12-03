// Compare a freshly imported game against a running game across a real level change.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSession, importLivesnap } from '../phase2-adapter.mjs';

const load = async path => JSON.parse(await readFile(new URL('../phase2/example/'+path, import.meta.url)));
const example = await load('session.json');
const base = await load('base.livesnap.json');
const original = await createSession(base.config);
const fromBase = await importLivesnap(base);
const observations = [original.observation];
async function advance(session, keys) {
    let result;
    for (const key of keys) result = await session.step(key);
    return result;
}

for (const key of example.segments[0].keys) observations.push(await original.session.step(key));
assert.deepEqual(fromBase.observation, {...observations.at(-1), rng:[], animationFrames:[]});
observations.push(fromBase.observation);
for (const key of example.segments[1].keys) {
    const observed = await fromBase.session.step(key);
    assert.deepEqual(observed, await original.session.step(key));
    observations.push(observed);
}
const screens = observations.flatMap(obs => [...obs.animationFrames, obs.screen]);
assert.deepEqual(screens, example.reference.screens.slice(0, screens.length));
const draws = observations.flatMap(obs => obs.rng);
assert.deepEqual(draws, example.reference.rng.slice(0, draws.length));
await fromBase.session.close();

const entered = await advance(original.session, '\x162\n');
const record = await original.session.exportLivesnap();
assert.deepEqual(record.game.manifest.levels.map(level=>level.levelId), ['level:1','level:2']);
const restored = await importLivesnap(record);
assert.deepEqual(restored.observation, {...entered, rng:[], animationFrames:[]});
for (const key of '.\x161\n.') {
    assert.deepEqual(await restored.session.step(key), await original.session.step(key));
}
await original.session.close();
await restored.session.close();

// Change facts the engine must consume independently of the original inputs.
const changed = structuredClone(base);
const global = changed.game.parts.global;
global.hero.health.current = 6;
global.rng.core.results[global.rng.core.remaining-1] = '0000000000000003';
const edited = await importLivesnap(changed);
assert.match(edited.observation.screen.cells.at(-1).map(cell=>cell.ch).join(''), /HP:6\(16\)/);
assert.equal((await edited.session.step('l')).rng[0], 'rn2(5)=3');
assert.deepEqual((await edited.session.step('\x1a')).screen, edited.observation.screen);
assert.equal((await edited.session.step('.')).turn, edited.observation.turn+1);
await edited.session.close();

const scripted = structuredClone(base);
const script = scripted.game.parts.global.scriptState.data;
script.callbacks = {commandBefore:['tutorial command filter'], levelEnter:['tutorial enter'],
    levelLeave:['tutorial leave'], endTurn:['tutorial turn']};
script.tutorialTransitionAvailable = false;
const resumedScript = await importLivesnap(scripted);
assert.deepEqual(resumedScript.observation.rng, []);
const savedScript = (await resumedScript.session.exportLivesnap()).game.parts.global;
assert.deepEqual(savedScript.scriptState.data, script);
assert.deepEqual(savedScript.rng, scripted.game.parts.global.rng);
await resumedScript.session.close();

for (const damage of [
    record => { record.game.parts.global.hero.position = [400,4]; },
    record => { record.game.parts.global.unexpected = true; },
    record => { record.game.parts.global.rng.core.memory[7] = 'g'.repeat(16); },
    record => { record.game.parts.global.hero.equipment.primaryWeapon.$ref = '#/entities/objects/object:99999'; },
    record => { record.game.manifest.requirements = ['missing']; },
]) {
    const invalid = structuredClone(base);
    damage(invalid);
    await assert.rejects(async () => importLivesnap(invalid), /Livesnap/);
}
// An imported landmark changes the native map display at its square while
// preserving the underlying memory glyph. Exercise the normal public adapter.
const quendor = await load('quendor.livesnap.json');
const imported = await importLivesnap(quendor);
const levelId = quendor.game.manifest.currentLevel;
const namespace = 'ai.mazesofmenace.phase2.map-descriptions.v1';
const landmarks = quendor.game.parts[levelId].extensions[namespace];
const [heroX,heroY]=quendor.game.parts.global.hero.position;
for (const {position:[x,y]} of landmarks.descriptions.filter(row => row.glyph==='^'))
    assert.equal(imported.observation.screen.cells[y+1][x-1].ch,x===heroX&&y===heroY?'@':'^');
assert.deepEqual(imported.observation.rng,[]);
const exported = await imported.session.exportLivesnap();
assert.deepEqual(exported.game.parts[levelId].extensions[namespace],landmarks);
for(const [section, fields] of Object.entries({knowledge:['objectTypeKnowledge'],progress:['artifacts','monsterVitality'],staticOverlays:['objectDefinitions']}))
    for(const field of fields)
        assert.deepEqual(exported.game.parts.global[section][field],quendor.game.parts.global[section][field]);
imported.session.close();
console.log('Base reference, fresh two-level handoff, modified state, undo branch and invalid records passed.');
