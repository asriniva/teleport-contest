// Exercise the native game entry points on the kit's saved Guardian level.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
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
    assert.deepEqual(ops.map(op=>op.name),['rn2','pline']);
});

await exercise((env,g)=>env.resolve('do_attack')(Number(g)), (result,g,entries,initialHP)=>{
    assert.equal(result,1);
    assert.equal(g.mhp,initialHP);
    assert.deepEqual(entries.map(e=>e.key),['event:attack_monster','event:hero_attack_monster']);
    const {state,result:admitted,ops} = entries[1].value;
    assert.equal(admitted,false);
    assert.equal(state.moduleState.quendor.guardian_flight,true);
    assert.deepEqual(ops.map(op=>op.name),['rn2','pline','hurtle']);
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
