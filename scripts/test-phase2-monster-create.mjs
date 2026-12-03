import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {importLivesnap} from '../phase2-adapter.mjs';

const fixture = JSON.parse(await readFile(new URL('../phase2/example/quendor.livesnap.json',import.meta.url)));
function register(save, handler) {
    const mod=save.config.jsModules[0];
    mod.files[mod.entry]=mod.files[mod.entry].replace('export function install(api) {',
        'export function install(api) { api.on("hero_climb",async ({at})=>{'+handler+';return false;});');
}
async function blocked(check) {
    const save=structuredClone(fixture);
    register(save,check ? `
        let rejected=false;
        try { await api.monster.create({id:'quendor:dread_pirate',inventory:[{id:'missing'}]},at.x,at.y); }
        catch(error) { rejected=error instanceof TypeError; }
        if(!rejected) throw Error('Unchecked inventory');
        const mon=await api.monster.create({id:'quendor:dread_pirate'},at.x,at.y);
        if(mon!==null) throw Error('Spawned on the hero');` : '');
    const {session}=await importLivesnap(save);
    try { return (await session.step('<')).rng; } finally { await session.close(); }
}
assert.deepEqual(await blocked(true),await blocked(false));

const save=structuredClone(fixture);
save.game.parts.global.hero.position=[10,10];
save.game.parts.global.hero.previousPosition=[10,10];
register(save,`
    const egg=await api.createObject({id:'quendor:jeweled_egg',artifact:'quendor:egg_artifact'},at.x,at.y);
    if(!egg)throw Error('Missing egg');`);
const {session}=await importLivesnap(save);
try {
    await session.step('<');
    await session.step(',');
    const carried=(await session.exportLivesnap()).game.parts.global;
    const egg=Object.values(carried.entities.objects).find(row=>row.artifact==='mod:quendor:egg_artifact');
    assert.ok(egg);
    await session.step('d');
    let observation=await session.step(egg.inventoryLetter);
    for(let i=0; i<12 && observation.phase==='prompt'; i++) observation=await session.step(' ');
    const current=await session.exportLivesnap();
    const entities=current.game.parts[current.game.manifest.currentLevel].entities;
    const pirate=Object.values(entities.monsters).find(mon=>mon.species==='mod:quendor:dread_pirate');
    assert.ok(pirate);
    const gear=pirate.inventory.map(id=>entities.objects[id]);
    assert.deepEqual(gear.map(o=>o.type).reverse(),['stiletto','bag of holding','blindfold','lock pick','gold piece',
        'jade','amber','citrine','potion of sickness','apple','scroll of gold detection']);
    assert.equal(gear.find(o=>o.type==='gold piece').quantity,'45');
    assert.equal(gear.find(o=>o.type==='stiletto').enchantment,2);
    let stolen;
    for(let i=0;i<16 && !stolen;i++) {
        observation=await session.step('.');
        for(let q=0;q<12 && observation.phase==='prompt';q++) observation=await session.step(' ');
        const save=await session.exportLivesnap();
        if(save.game.parts.global.commandContext.achievementTracking.sokobanPrize) stolen=save;
    }
    assert.ok(stolen);
    const global=stolen.game.parts.global, level=stolen.game.parts[stolen.game.manifest.currentLevel];
    assert.equal(global.commandContext.achievementTracking.sokobanPrize,egg.id);
    assert.equal(global.commandContext.achievementTracking.sokobanPrizeType,egg.type);
    const bag=Object.values(level.entities.objects).find(obj=>obj.contents?.includes(egg.id));
    assert.equal(bag.type,'bag of holding');
    assert.ok(level.entities.monsters[pirate.id].inventory.includes(bag.id));
    const recovered=await importLivesnap(stolen);
    try {
        const again=await recovered.session.exportLivesnap();
        assert.deepEqual(again.game.parts.global.commandContext.achievementTracking,global.commandContext.achievementTracking);
        assert.deepEqual(again.game.parts[level.partId].entities.objects[bag.id].contents,bag.contents);
    } finally {await recovered.session.close();}
} finally {await session.close();}

const pet=structuredClone(fixture);
register(pet,`
    const bird=await api.monster.create({id:'quendor:canary',tame:true},10,10);
    if(!bird?.tame)throw Error('Canary not tamed');`);
const bird=await importLivesnap(pet);
try {
    await bird.session.step('<');
    const current=await bird.session.exportLivesnap();
    const canary=Object.values(current.game.parts[current.game.manifest.currentLevel].entities.monsters)
        .find(mon=>mon.species==='mod:quendor:canary');
    assert.ok(canary);
} finally {await bird.session.close();}
console.log('Monster placement, bundled thief gear, and native taming passed.');
