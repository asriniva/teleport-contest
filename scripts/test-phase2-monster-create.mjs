import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createSession,importLivesnap} from '../phase2-adapter.mjs';

const fixture = JSON.parse(await readFile(new URL('../phase2/example/quendor.livesnap.json',import.meta.url)));
{
    const save = structuredClone(fixture), level = save.game.parts[save.game.manifest.currentLevel];
    const potion = Object.values(save.game.parts.global.entities.objects).find(o => o.inventoryLetter === 'd');
    potion.type = 'potion of monster detection';
    const guardians = Object.values(level.entities.monsters).filter(m => m.species === 'mod:quendor:stone_guardian');
    assert.ok(guardians.length);
    const {session} = await importLivesnap(save);
    try {
        await session.step('q');
        const look = await session.step('d');
        assert.match(look.screen.cells[0].map(c => c.ch).join(''), /sense the presence of monsters/);
        for (const {position:[x,y]} of guardians) assert.equal(look.screen.cells[y+1][x-1].ch,'H');
    } finally { await session.close(); }
}
{
    const {session} = await importLivesnap(fixture);
    try {
        for (const key of 's\x14kk.\x17leaflet\n') await session.step(key);
        const ready = await session.exportLivesnap();
        const leaflet = Object.values(ready.game.parts.global.entities.objects).find(o => o.type === 'mod:quendor:leaflet');
        for (const key of 'd' + leaflet.inventoryLetter + '\x07tame gelatinous cube\nl' + '.'.repeat(30)) await session.step(key);
        const result = await session.exportLivesnap(), level = result.game.parts[result.game.manifest.currentLevel];
        const cube = Object.values(level.entities.monsters).find(m => m.species === 'gelatinous cube');
        assert.deepEqual(level.entities.objects[leaflet.id].placement, {kind:'monster-inventory', monster:{$ref:'#/entities/monsters/' + cube.id}});
    } finally { await session.close(); }
}
{
    const {session} = await importLivesnap(fixture);
    try {
        for (const key of 's\x07invisible grue') await session.step(key);
        const flash = await session.step('\n');
        assert.deepEqual(flash.animationFrames.map(frame => frame.cells[8][31].ch),
            ['g','·','g','·','g','·','g','·']);
        for (const key of '\x1a\x07grue\n') await session.step(key);
        const current = await session.exportLivesnap(), id = current.game.manifest.currentLevel;
        const grue = Object.values(current.game.parts[id].entities.monsters).find(m => m.species === 'mod:quendor:grue');
        assert.deepEqual(grue?.position, [32,7]);
        for (const key of '#wizkill\nkk.\x1b') await session.step(key);
        const killed = await session.exportLivesnap(), {objects,monsters} = killed.game.parts[id].entities;
        assert.equal(monsters[grue.id], undefined);
        assert.equal(Object.values(objects).find(o => o.type === 'corpse' && o.species === grue.species)?.weight, 100);
        for (const key of '\x14kk.') await session.step(key);
        const beforeMeal = await session.exportLivesnap();
        await session.step('e');
        const finished = await session.step('y');
        assert.match(finished.screen.cells[0].map(c => c.ch).join(''), /You finish eating the grue corpse/);
        const afterMeal = await session.exportLivesnap();
        assert.ok(!Object.values(afterMeal.game.parts[id].entities.objects).some(o => o.type === 'corpse' && o.species === grue.species));
        await session.step('\x1a');
        assert.deepEqual(await session.exportLivesnap(), beforeMeal);
        for (const key of '#redo\n') await session.step(key);
        assert.deepEqual(await session.exportLivesnap(), afterMeal);

        // A little dog can be tamed with the pirate's corpse, just like a rogue's.
        const corpse = Object.values(beforeMeal.game.parts[id].entities.objects).find(o => o.type === 'corpse' && o.species === grue.species);
        corpse.species = 'mod:quendor:dread_pirate';
        corpse.weight = 1450;
        const {session: feeding} = await importLivesnap(beforeMeal);
        try {
            for (const key of ', \x07little dog\n') await feeding.step(key);
            const ready = await feeding.exportLivesnap(), food = ready.game.parts.global.entities.objects[corpse.id];
            const dog = Object.values(ready.game.parts[id].entities.monsters).find(m => m.species === 'little dog');
            assert.deepEqual(dog.position, [32,6]);
            let observation;
            for (const key of 't' + food.inventoryLetter + 'k') observation = await feeding.step(key);
            for (let i = 0; i < 4 && observation.phase === 'prompt'; i++) observation = await feeding.step(' ');
            assert.equal(observation.phase, 'command');
            assert.ok((await feeding.exportLivesnap()).game.parts[id].entities.monsters[dog.id].tameness > 0);
        } finally { await feeding.close(); }
    } finally { await session.close(); }
}
// The extension names the species as the game does. The save identifies its native form.
{
    const save=structuredClone(fixture), mod=save.config.jsModules[0];
    mod.files[mod.entry]=mod.files[mod.entry].replace("like: 'gremlin'", "like: 'werewolf'");
    const types=save.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].monsterTypes;
    types.find(type=>type.key==='mod:quendor:grue').like='werewolf (animal form)';
    const {session}=await importLivesnap(save);
    try {
        const result=await session.exportLivesnap();
        assert.deepEqual(result.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].monsterTypes,types);
    } finally { await session.close(); }
}
function register(save, handler) {
    const mod=save.config.jsModules[0];
    mod.files[mod.entry]=mod.files[mod.entry].replace('export function install(api) {',
        'export function install(api) { api.on("hero_climb",async ({at})=>{'+handler+';return false;});');
}
async function blocked(check) {
    const save=structuredClone(fixture);
    register(save,check ? `
        const id='quendor:dread_pirate';
        for (const spec of [{id:[id]}, {id,inventory:[{id:'missing'}]},
                            {id,inventory:Array(1)}, {id,inventory:[{id:'rock',buc:['blessed']}]}]) {
            let rejected=false;
            try { await api.monster.create(spec,at.x,at.y); }
            catch(error) { rejected=error instanceof TypeError; }
            if(!rejected) throw Error('Unchecked monster specification');
        }
        const mon=await api.monster.create({id:'quendor:dread_pirate'},at.x,at.y);
        if(mon!==null) throw Error('Spawned on the hero');` : '');
    const {session}=await importLivesnap(save);
    try { return (await session.step('<')).rng; } finally { await session.close(); }
}
assert.deepEqual(await blocked(true),await blocked(false));

{
    const save=structuredClone(fixture);
    register(save,`
        const potion=await api.createObject({id:'potion of gain ability'},at.x,at.y);
        const copy=await api.createObject({id:potion.id},at.x,at.y);
        if(potion.id!=='gain ability' || copy.id!==potion.id)throw Error('Native object name mismatch');`);
    const {session}=await importLivesnap(save);
    try {
        await session.step('<');
        const {game}=await session.exportLivesnap();
        const objects=Object.values(game.parts[game.manifest.currentLevel].entities.objects);
        assert.ok(objects.filter(o=>o.type==='potion of gain ability').length>=2);
    } finally { await session.close(); }
}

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
    for (const [type, response] of [
        ['wand of striking', /The stranger /],
        ['wand of fire', /the flames only lick at the hem of a black coat/],
    ]) {
        const branch = structuredClone(current);
        const level = branch.game.parts[branch.game.manifest.currentLevel];
        const global = branch.game.parts.global;
        level.entities.monsters[pirate.id].position = [global.hero.position[0] + 1, global.hero.position[1]];
        const wand = Object.values(global.entities.objects).find(o => o.inventoryLetter === 'd');
        wand.type = type;
        wand.charges = 5;
        delete wand.enchantment;
        const zap = await importLivesnap(branch);
        try {
            let seen = '', view;
            for (const key of 'zdl') {
                view = await zap.session.step(key);
                seen += view.screen.cells[0].map(c => c.ch).join('') + '\n';
            }
            assert.match(seen, response);
            for (let i=0; i<12 && view.phase === 'prompt'; i++) view = await zap.session.step(' ');
            const after = await zap.session.exportLivesnap();
            const target = after.game.parts[level.partId].entities.monsters[pirate.id];
            assert.equal(target.hitPoints, pirate.hitPoints);
            const potion = gear.find(o => o.type === 'potion of sickness');
            assert.equal(after.game.parts[level.partId].entities.objects[potion.id]?.type, potion.type);
            assert.equal(after.game.parts.global.entities.objects[wand.id].charges, 4);
            assert.equal(Number(after.game.parts.global.time.moves), Number(global.time.moves) + 1);
        } finally { await zap.session.close(); }
    }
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
    let migration;
    for(let i=0;i<16 && !migration;i++) {
        await session.step('m'); // A nearby hostile monster requires a forced wait.
        observation=await session.step('.');
        for(let q=0;q<12 && observation.phase==='prompt';q++) observation=await session.step(' ');
        const save=await session.exportLivesnap();
        if(save.game.parts.global.entities.monsters?.[pirate.id]?.placement === 'migrating') migration=save;
    }
    assert.ok(migration);
    const traveler=migration.game.parts.global.entities.monsters[pirate.id];
    assert.equal(traveler.originLevel.levelId,fixture.game.manifest.currentLevel);
    assert.equal(traveler.destinationLevel,'level:69');
    assert.equal(traveler.arrivalMode,'exact coordinates');
    assert.deepEqual(traveler.preferredPosition,[75,12]);
    const tracked=structuredClone(migration), context=tracked.game.parts.global.commandContext;
    context.meal.object={$ref:'#/entities/objects/'+egg.id};
    context.polearm.lastTarget={$ref:'#/entities/monsters/'+pirate.id};
    const fresh=await importLivesnap(tracked);
    try {
        const refs=(await fresh.session.exportLivesnap()).game.parts.global.commandContext;
        assert.deepEqual(refs.meal.object,context.meal.object);
        assert.deepEqual(refs.polearm.lastTarget,context.polearm.lastTarget);
        for(const key of '\x166\n') observation=await fresh.session.step(key);
        for(let q=0;q<12 && observation.phase==='prompt';q++) observation=await fresh.session.step(' ');
        const save=await fresh.session.exportLivesnap();
        const lair=save.game.parts[save.game.manifest.currentLevel];
        assert.equal(lair.levelId,traveler.destinationLevel);
        assert.equal(save.game.parts.global.commandContext.meal.object.$ref,lair.levelId+'#/entities/objects/'+egg.id);
        assert.deepEqual(lair.entities.monsters[pirate.id].position,[75,12]);
        assert.deepEqual(lair.entities.objects[bag.id].contents,migration.game.parts.global.entities.objects[bag.id].contents);
    } finally {await fresh.session.close();}
    const mid=Number(pirate.id.slice('monster:'.length));
    const baseline=structuredClone(migration);
    register(baseline,'');
    const control=await importLivesnap(baseline);
    let expected;
    try {expected=await control.session.step('<');} finally {await control.session.close();}
    register(migration,`
        if(await api.monster.transfer(${mid},'white-house',80,12))throw Error('Accepted off-map arrival');
        if(!await api.monster.transfer(${mid},'dungeon:4:5',10,10))throw Error('Failed redirection to current level');
        if(!await api.monster.transfer(${mid},'white-house',48,10))throw Error('Failed branch redirection');`);
    const reroute=await importLivesnap(migration);
    try {
        const redirected=await reroute.session.step('<');
        assert.deepEqual(redirected.rng,expected.rng);
        assert.equal(redirected.turn,expected.turn);
        const global=(await reroute.session.exportLivesnap()).game.parts.global;
        assert.deepEqual(global.entities.monsters[pirate.id],
            {...traveler,destinationLevel:'level:68',preferredPosition:[48,10]});
        assert.deepEqual(global.ordering.migratingMonsters,migration.game.parts.global.ordering.migratingMonsters);
        assert.deepEqual(global.entities.objects[bag.id].contents,migration.game.parts.global.entities.objects[bag.id].contents);
    } finally {await reroute.session.close();}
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

// A mimic can retain the type of an object long after the object leaves the level.
{
    const config={...fixture.config,nethackrc:'OPTIONS=name:Explorer,role:Valkyrie,race:human,gender:female,align:neutral,playmode:debug,!tutorial,!autopickup,!mail,pettype:none,mods:quendor\n'};
    const game=await createSession(config);
    let floor, view=game.observation;
    try {
        for(let n=0;n<25 && view.phase==='prompt';n++)view=await game.session.step(' ');
        assert.equal(view.phase,'command');
        for(const key of '\x164\n')view=await game.session.step(key);
        for(let n=0;n<25 && view.phase==='prompt';n++)view=await game.session.step(' ');
        assert.equal(view.phase,'command');
        floor=await game.session.exportLivesnap();
    } finally {await game.session.close();}
    floor.game.parts.global.hero.properties.petrification.intrinsic='1';
    const level=floor.game.parts[floor.game.manifest.currentLevel];
    const mimic=Object.values(level.entities.monsters).at(-1);
    mimic.species='small mimic';
    for(const [value,canSave] of [['mod:quendor:folded_raft',false],['large box',true]]){
        mimic.appearance={kind:'object',value};
        let files,offered=false;
        const storage={getItem:()=>null,setItem:(_,text)=>{files=JSON.parse(text).files;}};
        const {session}=await importLivesnap(floor,config,{storage});
        try {
            view=await session.step('h');
            for(let n=0;n<40 && view.phase!=='terminal';n++){
                const text=view.screen.cells[0].map(cell=>cell.ch).join('');
                offered ||= text.includes('Save bones?');
                const answer=/Die\?|Save bones\?/.test(text)?'y':/\[[yn]/.test(text)?'n':' ';
                view=await session.step(view.phase==='command'?'l':answer);
            }
            assert.equal(view.phase,'terminal');
        } finally {await session.close();}
        assert.equal(offered,canSave);
        assert.equal(Object.keys(files).some(path=>path.includes('/bonD0.4')),canSave);
    }
}
console.log('Monster placement, thief pursuit, prize migration, native taming and mimic bones checks passed.');
