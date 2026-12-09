import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createSession, importLivesnap } from '../phase2-adapter.mjs';
const saved=JSON.parse(fs.readFileSync('phase2/example/quendor.livesnap.json'));
for(const [from,to,error] of [
    ["like: 'large box'","like: 'heavy iron ball'",/Invalid object prototype heavy iron ball/],
    ["like: 'large box'","like: 'sack'",/Only a box/],
    ["fixed: 'It is securely anchored.'","fixed: ''",/Invalid fixed object message/],
    ["name: 'The Jewel-Encrusted Egg', cost","cost",/Invalid extension name/],
    ["name: 'jeweled egg'","name: 'HEALING'",/Invalid extension name HEALING/],
    ["name: 'grue'","name: 'PRIEST'",/Invalid extension name PRIEST/],
    ["killer: 'grue'","killer: 'bad:name'",/Invalid monster killer name/],
    ["color: 'black'","color: '7garbage'",/Invalid monster color/],
]){
    const config=structuredClone(saved.config), module=config.jsModules[0];
    module.files[module.entry]=module.files[module.entry].replace(from,to);
    await assert.rejects(async()=>{
        const game=await createSession(config);
        try {for(const key of '?\nnny ')await game.session.step(key);} finally {await game.session.close();}
    },error);
}
const mod=saved.config.jsModules[0];
mod.files[mod.entry]=mod.files[mod.entry].replace("like: 'large box'", "like: 'LARGE BOX'").replace('export function install(api) {',`export function install(api) {
api.on('hero_climb', async ({at})=>{
 const spec={id:'quendor:jeweled_egg',artifact:'quendor:egg_artifact'};
 const egg=await api.createObject(spec,at.x,at.y);
 if(!egg)throw Error('First egg unavailable');
 if(!await api.setLock(egg.oid,'locked',false))throw Error('Lock not accepted');
 if(await api.createObject(spec,at.x,at.y)!==null)throw Error('Duplicate artifact');
 if(!await api.consume(egg.oid))throw Error('Already missing egg');
 if(await api.consume(egg.oid))throw Error('Consumed twice');
 const replacement=await api.createObject(spec);
 if(!replacement || replacement.oid===egg.oid || !api.hero().inventory.some(i=>i.oid===replacement.oid))throw Error('Reclaim failed');
 if(!await api.setLock(replacement.oid,'locked',true))throw Error('Carried lock failed');
 api.state.set('test_object_id',replacement.oid);
 return false;
});`);
const {session}=await importLivesnap(saved);
try {
    const observation = await session.step('<');
    assert.match(observation.screen.cells[0].map(cell => cell.ch).join(''), /the unlocked Jewel-Encrusted Egg\./);
    const result = await session.exportLivesnap();
    const egg = Object.values(result.game.parts.global.entities.objects)
        .find(row => row.artifact === 'mod:quendor:egg_artifact');
    assert.equal(egg.placement.kind, 'hero-inventory');
    assert.equal(egg.condition.locked, true);
    assert.equal(egg.knownLock, true);
    assert.equal(egg.nameSource, 'artifact');
    const resumed = await importLivesnap(result);
    try { assert.deepEqual(await resumed.session.exportLivesnap(), result); }
    finally { await resumed.session.close(); }
} finally {
    session.close();
}

// Wizard wishes take the native naming route, independently of api.createObject.
for (const identified of [true, false]) {
    const wish = structuredClone(saved), module = wish.config.jsModules[0];
    if (!identified) module.files[module.entry] = module.files[module.entry].replace('identified: true', 'identified: false');
    const {session: wishing} = await importLivesnap(wish);
    try {
        let page;
        for (const key of '\x17locked The Jewel-Encrusted Egg\n') page = await wishing.step(key);
        const message = page.screen.cells[0].map(cell => cell.ch).join('');
        assert.match(message, identified ? /the locked Jewel-Encrusted Egg\./ : /a jeweled egg named the Jewel-Encrusted Egg\./);
        const checkpoint = await wishing.exportLivesnap();
        const egg = Object.values(checkpoint.game.parts.global.entities.objects).find(obj => obj.artifact === 'mod:quendor:egg_artifact');
        assert.equal(egg.condition.locked, true);
        assert.equal(!!egg.knownBuc, false);
        assert.equal(!!egg.knownErosionProof, identified);
        assert.equal(!!egg.knownContents, identified);
        assert.equal(!!egg.knownLock, identified);
    } finally { await wishing.close(); }
}

// Teleporting inside a listener can invoke a second listener when the hero lands.
const nested = JSON.parse(fs.readFileSync('phase2/example/quendor.livesnap.json'));
nested.config.nethackrc = nested.config.nethackrc.replace('!autopickup', 'autopickup');
nested.game.parts.global.gameplayFlags.pickup = true;
const nestedModule = nested.config.jsModules[0];
nestedModule.files[nestedModule.entry] = nestedModule.files[nestedModule.entry].replace(
    'export function install(api) {', `export function install(api) {
    let climbs = 0, pickups = 0;
    const trace = mark => api.state.set('trace', [...(api.state.get('trace') ?? []), mark]);
    api.on('hero_climb', async () => {
        trace(++climbs);
        trace('before teleport');
        const invalid = await api.teleport(0, 0).catch(error => error.name);
        const message = await api.pline('Collecting the gold.').then(value => typeof value);
        const angered = await api.monster.anger(0).then(value => value);
        api.state.set('types', [invalid, message, angered, typeof api.rn2(1),
            typeof api.map.isLit(34,9), api.markPrize(0)]);
        await api.createObject({id:'gold piece', quantity:3}, 34, 9);
        await api.teleport(34, 9);
        await api.createObject({id:'rock'}, 35, 9).then(rock => api.state.set('rock', rock.oid));
        trace('after teleport');
        return false;
    });
    api.on('pickup', async () => {
        trace(++pickups);
        trace('before question');
        await api.yn('Keep the gold?').then(trace);
        trace(await api.yn('Confirm?'));
    });`);
const {session: collecting, observation: initial} = await importLivesnap(nested);
try {
    const top = page => page.screen.cells[0].map(cell => cell.ch).join('').trimEnd();
    assert.equal(top(await collecting.step('<')), 'Collecting the gold.  $ - 3 gold pieces.--More--');
    assert.equal(top(await collecting.step(' ')), 'Keep the gold? [yn] (n)');
    assert.equal(top(await collecting.step('x')), 'Keep the gold? [yn] (n)');
    assert.equal(top(await collecting.step('y')), 'Confirm? [yn] (n)');
    const completed = await collecting.step('n');
    assert.equal(completed.phase, 'command');
    const {game} = await collecting.exportLivesnap();
    const {global} = game.parts;
    const state = Object.values(global.extensions)[0].moduleState.quendor;
    assert.deepEqual(state.types, ['TypeError', 'undefined', false, 'number', 'boolean', false]);
    assert.deepEqual(state.trace, [1, 'before teleport', 1, 'before question', 'y', 'n', 'after teleport']);
    assert.deepEqual(global.hero.position, [34, 9]);
    const level = game.parts[game.manifest.currentLevel];
    const rock = level.entities.objects['object:' + state.rock];
    assert.equal(rock.type, 'rock');
    assert.deepEqual(rock.position, [35, 9]);
    const gold = Object.values(global.entities.objects).filter(obj => obj.type === 'gold piece');
    assert.deepEqual(gold.map(obj => [obj.quantity, obj.placement.kind]), [['3', 'hero-inventory']]);
    assert.deepEqual((await collecting.step('\x1a')).screen, initial.screen);
    const undone = (await collecting.exportLivesnap()).game.parts.global;
    assert.deepEqual(undone.hero.position, [32, 9]);
    assert.equal(Object.values(undone.extensions)[0].moduleState.quendor.trace, undefined);
    let redone;
    for (const key of '#redo\n') redone = await collecting.step(key);
    assert.deepEqual(redone.screen, completed.screen);
    assert.deepEqual((await collecting.exportLivesnap()).game.parts.global, global);
    assert.equal((await collecting.step('.')).phase, 'command');
    const continued = (await collecting.exportLivesnap()).game.parts.global;
    assert.deepEqual(Object.values(continued.extensions)[0].moduleState.quendor.trace, state.trace);
} finally { await collecting.close(); }
