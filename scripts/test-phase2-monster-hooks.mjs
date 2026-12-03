// Exercise the native game entry points on the kit's saved Guardian level.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {importLivesnap} from '../phase2-adapter.mjs';
import {buildExtensionImports, createExtensionCatalogue} from '../js/nethack/extensions.js';
import {restoreLivesnap, validateLivesnap} from '../js/nethack/livesnap-import.js';
import {gameGlobals} from '../js/nethack/livesnap-state.js';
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
            pending = execute().then(value=>entries.push({key,value}));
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
        verify(result,guardian,entries,initialHP);
        return;
    }
}

await exercise((env,g)=>env.resolve('hmon')(Number(g),0,1,10), (result,g,entries,initialHP)=>{
    assert.equal(result,1);
    assert.equal(g.mhp,initialHP);
    assert.deepEqual(entries.map(e=>e.key),['event:attack_monster','event:hero_attack_monster']);
    const {state,result:admitted,ops} = entries[1].value;
    assert.equal(admitted,false);
    assert.equal(state.moduleState.quendor.guardian_bounce,true);
    assert.deepEqual(ops.filter(op=>op.name!=='stateWrite').map(op=>op.name),['rn2','pline']);
});

await exercise((env,g)=>env.resolve('do_attack')(Number(g)), (result,g,entries,initialHP)=>{
    assert.equal(result,1);
    assert.equal(g.mhp,initialHP);
    assert.deepEqual(entries.map(e=>e.key),['event:attack_monster','event:hero_attack_monster']);
    const {state,result:admitted,ops} = entries[1].value;
    assert.equal(admitted,false);
    assert.equal(state.moduleState.quendor.guardian_flight,true);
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
const levelId=record.game.manifest.currentLevel, g=record.game.parts[levelId].entities.monsters['monster:40'];
g.statuses.peaceful=true;record.game.parts.global.hero.position=[63,6];
const mod=record.config.jsModules[0];
mod.files[mod.entry]=mod.files[mod.entry].replace('export function install(api) {',`export function install(api) {
api.on('hero_climb',async()=>{
 const m=api.monster;
 if(m.current(82)!==null || await m.name(82,'bat') || (await m.anger(82)))throw Error('Foreign monster admitted');
 api.state.set('test_spotted',api.monsters().map(m=>m.mid));
 api.state.set('test_pack',m.inventory(40).map(o=>o.oid));
 const box=await api.createObject({id:'sack'},63,6);
 const coin=await api.createObject({id:'gold piece',quantity:17},63,6);
 if(!await m.take(40,box.oid) || !await m.take(40,coin.oid) || !await m.stow(40,coin.oid,box.oid))throw Error('Failed to take and stow');
 if(await m.take(40,coin.oid) || await m.stow(40,box.oid,box.oid))throw Error('Invalid transfer accepted');
 api.state.set('test_box',box.oid);
 api.state.set('test_coin',coin.oid);
 if(!await m.name(40,'a test Guardian') || !await m.anger(40) || await m.anger(40) || !await m.flee(40,12))throw Error('Guardian action refused');
 if(!await m.remove(66,true) || m.current(66)!==null)throw Error('Second Guardian removal failed');
 return false;
});`);
const {session}=await importLivesnap(record);
try{
 await session.step('<');
 const out=await session.exportLivesnap(),level=out.game.parts[levelId],m=level.entities.monsters['monster:40'];
 assert.equal(m.extra.givenName,'a test Guardian');assert.ok(!m.statuses.peaceful);assert.ok(m.fleeTurns>0);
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
