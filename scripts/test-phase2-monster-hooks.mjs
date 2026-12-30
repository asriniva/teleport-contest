// Exercise the native game entry points on the kit's saved Guardian level.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import layouts from '../js/wasm/tu-layouts.json' with {type:'json'};
import {nativeSteedFor} from '../js/nethack/native/steed-graph.js';
import {nativeWornFor} from '../js/nethack/native/worn-graph.js';
import {nativeEngraveFor} from '../js/nethack/engrave.js';
import {importLivesnap} from '../phase2-adapter.mjs';
import {buildExtensionImports, createExtensionCatalogue} from '../js/nethack/extensions.js';
import {restoreLivesnap, validateLivesnap} from '../js/nethack/livesnap-import.js';
import {enumIndex, gameGlobals, readRng} from '../js/nethack/livesnap-state.js';
import {prepareRecorderLaunch} from '../js/standalone-recorder-adapter.js';
import {phase2RecordingProfile} from '../js/recording-profile.js';
import {DEFAULT_RECORDING_EPOCH} from '../js/wasm-replay-support.js';

const record = JSON.parse(await readFile(new URL('../phase2/example/quendor.livesnap.json',import.meta.url)));
const saved = validateLivesnap(record), {config} = record;
const modules = await buildExtensionImports(config.jsModules);
const quendor = modules.get('quendor');
const counts = Object.fromEntries(['object','monster','artifact'].map(k=>[k,quendor.content[k+'s'].length]));
const launch = await prepareRecorderLaunch(config,phase2RecordingProfile(config),DEFAULT_RECORDING_EPOCH);
function start() {
    const {program} = launch(()=>32,undefined,false,counts);
    const env = program.environment;
    env.extensions = createExtensionCatalogue(config.jsModules);
    env.prepareExtensions = () => env.extensions.install(modules,env);
    restoreLivesnap(program,saved,record);
    const G = gameGlobals(env);
    let guardian = G('svl').level.monlist;
    while (guardian && env.extensionTypes.find('monster',guardian.mnum)?.key !== 'mod:quendor:stone_guardian') guardian=guardian.nmon;
    assert.ok(guardian);
    return {env,guardian};
}

// The public level already contains a registered Stone Guardian.
{
    const {env,guardian} = start();
    env.resolve('mon_sanity_check')();
    const steed = nativeSteedFor(env,layouts).context;
    const worn = nativeWornFor(env,layouts).context;
    const engrave = nativeEngraveFor(env,layouts).context;
    for (const context of [steed,worn,engrave,env.enableApply(layouts).context]) {
        assert.equal(context.mons[guardian.mnum].pmidx,guardian.mnum);
        for (const {cIndex} of env.extensionTypes.groups.object)
            assert.equal(context.objects[cIndex].oc_name_idx,cIndex);
    }
    const item = {otyp:env.extensionTypes.groups.object[0].cIndex};
    assert.equal(steed.is_metallic(item),true);
    assert.equal(worn.is_flimsy(item),false);
}

// Exercise rendering only. A Guardian is not a legal mount in gameplay.
{
    const {env,guardian} = start();
    const hero = gameGlobals(env)('u','struct you');
    const species = env.extensionTypes.find('monster',guardian.mnum).baseIndex;
    hero.usteed = guardian.address;
    for (const female of [0,1]) {
        guardian.female = female;
        const offset = female ? layouts.detect.GLYPH_RIDDEN_FEM_OFF : layouts.detect.GLYPH_RIDDEN_MALE_OFF;
        assert.equal(env.heroDisplayGlyph(), species + offset);
    }
    // Resistance suppresses the display roll. An unresisted hallucination
    // consumes exactly one roll without advancing the gameplay generator.
    const {HALLUC,HALLUC_RES,GLYPH_RIDDEN_FEM_OFF,NUMMONS} = layouts.detect;
    hero.uprops[HALLUC].intrinsic = 10n;
    hero.uprops[HALLUC_RES].extrinsic = 1n;
    const before = readRng(env,config.seed);
    assert.equal(env.heroDisplayGlyph(),species + GLYPH_RIDDEN_FEM_OFF);
    assert.deepEqual(readRng(env,config.seed),before);
    hero.uprops[HALLUC_RES].extrinsic = 0n;
    const glyph = env.heroDisplayGlyph() - GLYPH_RIDDEN_FEM_OFF;
    assert.ok(glyph >= 0 && glyph < NUMMONS);
    const after = readRng(env,config.seed);
    assert.deepEqual(after.core,before.core);
    assert.equal(after.display.remaining,(before.display.remaining || before.display.results.length) - 1);
}

async function exercise(invoke,verify) {
    const entries = [];
    for (;;) {
        const {env,guardian} = start();
        let cursor = 0, pending;
        const suspended = {};
        env.runExtensionBoundary = (key,execute,replay) => {
            const entry = entries[cursor++];
            if (entry) {
                assert.equal(key,entry.key);
                return replay(structuredClone(entry.value));
            }
            const next = {key};
            entries.push(next);
            const out = execute(next);
            if (out.sync) {
                next.value = out.value;
                return out.value.result;
            }
            pending = out.then(value => { next.value = value; });
            throw suspended;
        };
        const initialHP = guardian.mhp;
        let result;
        try { result = invoke(env,guardian); }
        catch (error) {
            if (error !== suspended) throw error;
            await pending;
            continue;
        }
        verify(result,guardian,entries,initialHP,env);
        return;
    }
}

await exercise((env,g)=>env.resolve('hmon')(Number(g),0,1,10), (result,g,entries,initialHP,env)=>{
    assert.equal(result,1);
    assert.equal(g.mhp,initialHP);
    assert.deepEqual(entries.map(e=>e.key),['event:attack_monster','event:hero_attack_monster']);
    const {result:admitted,ops} = entries[1].value;
    assert.equal(admitted,false);
    assert.equal(env.extensions.exportState().moduleState.quendor.guardian_bounce,true);
    assert.deepEqual(ops.filter(op=>op.name!=='stateWrite').map(op=>op.name),['rn2','pline']);
});

await exercise((env,g)=>env.resolve('do_attack')(Number(g)), (result,g,entries,initialHP,env)=>{
    assert.equal(result,1);
    assert.equal(g.mhp,initialHP);
    assert.deepEqual(entries.map(e=>e.key),['event:attack_monster','event:hero_attack_monster']);
    const {result:admitted,ops} = entries[1].value;
    assert.equal(admitted,false);
    assert.equal(env.extensions.exportState().moduleState.quendor.guardian_flight,true);
    assert.deepEqual(ops.filter(op=>op.name!=='stateWrite').map(op=>op.name),['rn2','pline','hurtle']);
});

await exercise((env,g)=>{
    g.mhp=0; g.mhpmax=7; g.mcanmove=0; g.mfrozen=3;
    env.resolve('mondead')(Number(g));
},(_,g,entries)=>{
    assert.deepEqual(entries.map(e=>e.key),['event:monster_lifesave']);
    assert.equal(entries[0].value.result,true);
    assert.deepEqual([g.mhp,g.mhpmax,g.mcanmove,g.mfrozen],[10,10,1,0]);
});

let veto = false;
const phases = [];
modules.set('quendor',{...quendor,install(api){
    api.on('hero_attack_monster',()=>false);
    api.on('attack_monster',()=>false);
    api.on('monster_action',({phase,type})=>{
        assert.equal(type,'quendor:stone_guardian');
        phases.push(phase);
        return phase !== 'before' || !veto;
    });
}});
for (veto of [false,true]) {
    phases.length=0;
    await exercise((env,g)=>{
        g.mcanmove=0; g.mfrozen=4;
        return env.resolve('dochug')(Number(g));
    },(result,g,entries)=>{
        assert.equal(result,0);
        assert.deepEqual(entries.map(e=>e.key),Array(veto?1:2).fill('event:monster_action'));
        assert.deepEqual(phases,veto ? ['before'] : ['before','after']);
        assert.equal(g.mfrozen,4);
    });
}
for (const moduleTarget of [false,true]) {
    await exercise((env,guardian)=>{
        const ordinary = gameGlobals(env)('svl').level.monlist;
        assert.equal(env.extensionTypes.find('monster',ordinary.mnum),undefined);
        return env.resolve('hmon')(Number(moduleTarget ? guardian : ordinary),0,1,10);
    },(result,g,entries)=>{
        assert.equal(result,1);
        assert.deepEqual(entries.map(e=>e.key),[moduleTarget ? 'event:attack_monster' : 'event:hero_attack_monster']);
    });
}
console.log('Verified Guardian melee, projectile and lifesave responses, native target admission and frozen monster turn order.');

// Exercise the owning module's operations on the two Guardians in the supplied save.
// The module grue has two real attacks; the remainder of its native attack table is AT_NONE.
function setSpecies(env,g,key) {
    const type=env.extensionTypes.find('monster','mod:quendor:'+key);
    g.mnum=type.cIndex;
    g.data=env.requireGlobal('mons')+type.cIndex*env.ctypes.size('struct permonst');
}
{
    const {env,guardian} = start(), mon = env.enableMonsterLifecycle(layouts);
    for (const species of ['grue', 'dread_pirate', 'stone_guardian']) {
        setSpecies(env,guardian,species);
        const corpse = mon.call('make_corpse',Number(guardian),0);
        if (species === 'stone_guardian') assert.equal(corpse,0);
        else assert.equal(mon.context.object(corpse).corpsenm,guardian.mnum);
    }
}
// The native nymph and shopkeeper carry exceptions bypass the usual weight limit.
{
    const {env} = start(), level = gameGlobals(env)('svl').level;
    const run = (name,...args) => env.resolve(name)(...args);
    function monster(name,x) {
        const spec = env.requireGlobal('mons') + enumIndex('monster',name)*env.ctypes.size('struct permonst');
        const flags = layouts.makemon.NO_MINVENT | layouts.makemon.MM_NOMSG |
            (name === 'shopkeeper' ? layouts.makemon.MM_ESHK : 0);
        const pointer = run('makemon',spec,x,10,flags);
        let m = level.monlist;
        while (m && Number(m) !== Number(pointer)) m = m.nmon;
        assert.ok(m);
        m.isshk = Number(name === 'shopkeeper');
        m.mpeaceful = m.isshk;
        return m;
    }
    const nymph = monster('wood nymph',40), shop = monster('shopkeeper',42), cube = monster('gelatinous cube',44);
    const fixed = ['trophy_case','mailbox'].map(key=>run('mksobj',
        env.extensionTypes.find('object','mod:quendor:'+key).cIndex,0,0));
    const box = run('mksobj',enumIndex('object','large box'),0,0);
    for (const m of [nymph,shop]) {
        for (const obj of fixed) assert.equal(run('can_carry',Number(m),obj),0);
        assert.equal(run('can_carry',Number(m),box),1);
    }
    const pile = () => level.objects[cube.mx][cube.my];
    assert.ok(!pile());
    for (const obj of fixed) run('place_object',obj,cube.mx,cube.my);
    const before = readRng(env,config.seed);
    assert.equal(run('meatobj',Number(cube)),0);
    assert.deepEqual(readRng(env,config.seed),before);
    const dagger = run('mksobj',enumIndex('object','dagger'),0,0);
    const ration = run('mksobj',enumIndex('object','food ration'),0,0);
    for (const obj of [dagger,ration]) run('place_object',obj,cube.mx,cube.my);
    assert.equal(run('meatobj',Number(cube)),1);
    assert.equal(Number(cube.minvent),Number(dagger));
    assert.equal(Number(pile()),Number(fixed[1]));
    assert.equal(Number(pile().v.v_nexthere),Number(fixed[0]));
    assert.ok(!pile().v.v_nexthere.v.v_nexthere);
}
let baseline;
for (const mode of ['native','allow','veto','remove']) {
    const slots=[];
    modules.set('quendor',{...quendor,install(api) {
        if (mode!=='native') api.on('monster_attack_hero',async actor=>{
            assert.equal(actor.type,'quendor:grue');
            slots.push(actor.slot);
            if (mode==='remove') return await api.monster.remove(actor.mid);
            return mode==='allow';
        });
    }});
    await exercise((env,g)=>{
        setSpecies(env,g,'grue');
        const u=gameGlobals(env)('u','struct you');
        g.mpeaceful=0; g.msleeping=0; g.mcanmove=1; g.mfrozen=0;
        u.ux=g.mx+1; u.uy=g.my; g.mux=u.ux; g.muy=u.uy;
        u.uhp=u.uhpmax=200;
        const result=env.resolve('mattacku')(Number(g));
        return {result,hp:u.uhp,rng:readRng(env,config.seed)};
    },result=>{
        if (mode==='native') baseline=result;
        else {
            assert.deepEqual(slots,mode==='remove'?[1]:[1,2]);
            if (mode==='remove') assert.equal(result.result,1);
            if (mode==='allow') assert.deepEqual(result,baseline);
            else assert.equal(result.hp,200);
        }
    });
}
for (const how of ['hero','other','direct','lifesaved']) {
    const events=[];
    modules.set('quendor',{...quendor,install(api) {
        api.on('monster_lifesave',()=>how==='lifesaved');
        api.on('monster_killed',actor=>{events.push(actor);actor.how='changed';return false;});
        api.on('monster_killed',actor=>{events.push(actor);});
    }});
    await exercise((env,g)=>{
        const mon=gameGlobals(env)('svl').level.monlist; // ordinary species also notify
        if (how==='hero') env.resolve('xkilled')(Number(mon),0);
        else if (how==='direct') env.resolve('mondead')(Number(mon));
        else env.resolve('monkilled')(Number(mon),0,0);
    },()=>{
        if(how==='direct'||how==='lifesaved') assert.deepEqual(events,[]);
        else {
            assert.equal(events.length,2);
            assert.equal(events[1].how,how);
            assert.equal(events[1].mid,events[0].mid);
        }
    });
}

// Use the bundled listeners themselves. A lit grue flees instead of striking,
// and Quendor restores the broken artifact at the dead canary's square.
const pirateAttacks=[];
modules.set('quendor',{...quendor,install(api){
    api.on('attack_monster',attack=>{
        if (attack.type==='quendor:dread_pirate') pirateAttacks.push(attack.kind);
        return true;
    });
    quendor.install(api);
}});
for (const effect of ['missile','last square','wand','charm','fear','blast','lightning','taming scroll','scare scroll']) {
    pirateAttacks.length=0;
    await exercise((env,g)=>{
        setSpecies(env,g,'dread_pirate');
        const G=gameGlobals(env),u=G('u','struct you'),level=G('svl').level;
        g.mpeaceful=0; g.msleeping=1;
        u.ux=g.mx+1; u.uy=g.my;
        env.resolve('vision_recalc')(0);
        G('gb').bhitpos.x=g.mx; G('gb').bhitpos.y=g.my;
        const object=type=>env.resolve('mksobj')(enumIndex('object',type),0,0);
        switch(effect){
        case 'missile':
        case 'last square':
            return env.resolve('ohitmon')(Number(g),object('arrow'),effect==='missile'?2:0,1);
        case 'wand':
            if (!env.hasFunction('mbhitm')) env.exposeAddressPort('muse',['mbhitm']);
            return env.resolve('mbhitm')(Number(g),object('wand of striking'));
        case 'charm':
        case 'taming scroll':
            return env.enableRead(layouts).call('maybe_tame',Number(g),
                object(effect==='charm'?'spellbook of charm monster':'scroll of taming'));
        case 'fear':
        case 'scare scroll':
            return env.transport.scoped(()=>{
                const ptr=env.transport.stackAlloc(8);
                env.memory.view.setBigUint64(ptr,BigInt(object(effect==='fear'?'spellbook of cause fear':'scroll of scare monster')),true);
                return env.enableRead(layouts).call('seffect_scare_monster',ptr);
            });
        case 'blast':
            level.locations[g.mx][g.my].typ=enumIndex('terrain','pool');
            env.resolve('explode')(g.mx,g.my,layouts.explode.AD_COLD-1,6,layouts.explode.WAND_CLASS,layouts.explode.EXPL_FROSTY);
            return level.locations[g.mx][g.my].typ;
        case 'lightning':
            return env.enableSpell(layouts).call('cast_chain_lightning');
        }
    },(result,g,entries,hp)=>{
        if (effect.endsWith('scroll')) {assert.deepEqual(pirateAttacks,[]);return;}
        const missile=effect==='missile'||effect==='last square';
        assert.deepEqual(pirateAttacks,[missile?'projectile':'magic:'+effect]);
        assert.ok(entries.some(e=>e.key==='event:attack_monster' && e.value.result===false));
        assert.equal(g.mhp,hp);
        if (missile) assert.equal(result,Number(effect==='last square'));
        if (effect==='blast') assert.equal(result,enumIndex('terrain','ice'));
        if (effect==='wand'||effect==='lightning') assert.equal(g.msleeping,1);
        if (effect==='fear') assert.equal(g.mflee,0);
        if (effect==='charm') assert.equal(g.mtame,0);
    });
}
modules.set('quendor',quendor);
for (const item of ['glaive','potion of acid']) {
    for (const stage of ['watching','house']) {
        await exercise((env,g)=>{
            setSpecies(env,g,'dread_pirate');
            const u=gameGlobals(env)('u','struct you');
            const obj=env.resolve('mksobj')(enumIndex('object',item),0,0);
            if (item==='glaive') {
                env.resolve('setuwep')(obj);
                u.uhitinc=100;
            } else {
                u.acurr.a[3]=25;
                env.resolve('rn2')(2); // Select a successful Dexterity roll in the saved stream.
            }
            env.extensions.installed.apis.get('quendor').state.set('thief_stage',stage);
            const consumed=env.resolve('thitmonst')(Number(g),obj);
            return {consumed,conduct:u.uconduct.weaphit};
        },({consumed,conduct},g,entries,hp)=>{
            assert.deepEqual(entries.map(e=>e.key),['event:attack_monster']);
            const dodged=stage==='watching';
            assert.equal(entries[0].value.result===false,dodged);
            assert.equal(g.mhp===hp,dodged);
            assert.equal(consumed,Number(!dodged && item==='potion of acid'));
            assert.equal(conduct,BigInt(!dodged && item==='glaive'));
        });
    }
}
await exercise((env,g)=>{
    setSpecies(env,g,'grue');
    const globals=gameGlobals(env),u=globals('u','struct you');
    globals('svl').level.locations[g.mx][g.my].lit=1;
    u.ux=g.mx+1; u.uy=g.my; g.mux=u.ux; g.muy=u.uy;
    g.mpeaceful=0; g.msleeping=0; g.mcanmove=1; g.mfrozen=0;
    u.uhp=u.uhpmax=200;
    env.resolve('mattacku')(Number(g));
    return u.uhp;
},(hp,g,entries)=>{
    assert.equal(hp,200);
    assert.ok(g.mflee);
    assert.deepEqual(entries.filter(e=>e.key==='event:monster_attack_hero').map(e=>e.value.result),[false,false]);
});
await exercise((env,g)=>{
    setSpecies(env,g,'canary');
    const api=env.extensions.installed.apis.get('quendor');
    api.state.set('clockwork_form','canary');
    api.state.set('clockwork_mid',g.m_id);
    const x=g.mx,y=g.my;
    env.resolve('monkilled')(Number(g),0,0);
    const egg=api.objects_at(x,y).find(o=>o.artifact==='quendor:egg_artifact');
    return {egg,home:api.state.get('egg_home')};
},({egg,home})=>{
    assert.ok(egg?.broken);
    assert.equal(home,'floor');
});

console.log('Verified native attack slots, post-death observers, lit grue flight and canary recovery.');

const levelId=record.game.manifest.currentLevel, g=record.game.parts[levelId].entities.monsters['monster:40'];
record.game.parts[levelId].entities.objects[g.inventory[0]].nameSource='player';
record.game.parts[levelId].entities.objects[g.inventory[0]].extra.givenName='Renée ☾';
g.statuses.peaceful=true;record.game.parts.global.hero.position=[63,6];
const mod=record.config.jsModules[0];
mod.files[mod.entry]=mod.files[mod.entry].replace('export function install(api) {',`export function install(api) {
api.on('hero_climb',async()=>{
 const m=api.monster;
 if(m.current(82)!==null || await m.name(82,'bat') || (await m.anger(82)))throw Error('Foreign monster admitted');
 api.state.set('test_spotted',api.monsters().map(m=>m.mid));
 if(m.inventory(40)[0].called!=='Renée ☾')throw Error('Inventory name changed');
 api.state.set('test_pack',m.inventory(40).map(o=>o.oid));
 const box=await api.createObject({id:'sack'},63,6);
 const coin=await api.createObject({id:'gold piece',quantity:17},63,6);
 if(!await m.take(40,box.oid) || !await m.take(40,coin.oid))throw Error('Failed to take sack and gold');
 for(const id of ['quendor:folded_raft','quendor:jeweled_egg','bag of tricks']){
     const item=await api.createObject({id},63,6);
     if(!await m.take(40,item.oid) || await m.stow(40,coin.oid,item.oid))throw Error('Invalid container '+id);
 }
 if(!await m.stow(40,coin.oid,box.oid))throw Error('Failed to stow gold in sack');
 if(await m.take(40,coin.oid) || await m.stow(40,box.oid,box.oid))throw Error('Invalid transfer accepted');
 api.state.set('test_box',box.oid);
 api.state.set('test_coin',coin.oid);
 if(!await m.name(40,'Gardien ☾') || m.current(40).called!=='Gardien ☾' || !await m.anger(40) || await m.anger(40) || !await m.flee(40,12))throw Error('Guardian action refused');
 if(!await m.remove(66,true) || m.current(66)!==null)throw Error('Second Guardian removal failed');
 return false;
});`);
const {session}=await importLivesnap(record);
try{
 await session.step('<');
 const out=await session.exportLivesnap(),level=out.game.parts[levelId],m=level.entities.monsters['monster:40'];
 assert.equal(m.extra.givenName,'Gardien ☾');assert.ok(!m.statuses.peaceful);assert.ok(m.fleeTurns>0);
 assert.ok(!level.entities.monsters['monster:66']);
 const moduleState=out.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.quendor;
 assert.deepEqual(moduleState.test_pack,g.inventory.map(s=>Number(s.slice(7))));
 const box=level.entities.objects['object:'+moduleState.test_box],coin=level.entities.objects['object:'+moduleState.test_coin];
 assert.deepEqual(box.contents,[coin.id]); assert.equal(coin.quantity,'17');
 assert.ok(m.inventory.includes(box.id));assert.ok(!m.inventory.includes(coin.id));
 assert.deepEqual(moduleState.test_spotted,[84,82,66,40]);
 const fresh=await importLivesnap(out);
 try {
     const again=(await fresh.session.exportLivesnap()).game.parts[levelId].entities;
     assert.deepEqual(again.objects[box.id],box);
     assert.deepEqual(again.objects[coin.id],coin);
     assert.deepEqual(again.monsters[m.id].inventory,m.inventory);
 } finally { await fresh.session.close(); }
} finally { await session.close(); }
