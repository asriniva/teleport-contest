import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {importLivesnap} from '../phase2-adapter.mjs';
import {phase2RecordingProfile} from '../js/recording-profile.js';
import {prepareRecorderLaunch} from '../js/standalone-recorder-adapter.js';
import {exportLivesnap} from '../js/nethack/livesnap-export.js';
import {restoreLivesnap,validateLivesnap} from '../js/nethack/livesnap-import.js';
import {enumIndex,gameGlobals} from '../js/nethack/livesnap-state.js';
import {createNativeRecordViews} from '../js/nethack/native/record-views.js';
import layouts from '../js/wasm/tu-layouts.json' with {type:'json'};

const base=JSON.parse(readFileSync(new URL('../phase2/example/base.livesnap.json',import.meta.url)));
const launch=await prepareRecorderLaunch(base.config,phase2RecordingProfile(base.config),1768478400);
const {program}=launch(()=>32);
restoreLivesnap(program,validateLivesnap(base),base);
const env=program.environment,G=gameGlobals(env),u=G('u','struct you'),V=createNativeRecordViews(env);
const make=name=>env.resolve('mksobj')(enumIndex('object',name),0,0);
const tool=env.resolve('addinv')(make('lock pick'));
const apply='a'+String.fromCharCode(V.record('struct obj',tool).invlet);
const chest=make('chest');
V.record('struct obj',chest).olocked=1;
env.resolve('place_object')(chest,u.ux,u.uy);
const north=[u.ux,u.uy-1],door=G('svl').level.locations[north[0]][north[1]];
door.typ=layouts.lock.DOOR;
door.flags=layouts.lock.D_LOCKED;
const jackal=env.requireGlobal('mons')+enumIndex('monster','jackal')*env.ctypes.size('struct permonst');
const monster=env.resolve('makemon')(jackal,u.ux+1,u.uy,0);
V.record('struct monst',monster).mpeaceful=0;
u.acurr.a[3]=3;
const fixture=exportLivesnap(program,base.config);
const box={$ref:'level:1#/entities/objects/object:'+V.record('struct obj',chest).o_id};
async function play(session,keys){
    let observation;
    for(const key of keys)observation=await session.step(key);
    return observation;
}
async function finishMessages(session,observation){
    while(observation.phase==='prompt'){
        assert.match(observation.screen.cells[0].map(c=>c.ch).join(''),/--More--/);
        observation=await session.step(' ');
    }
}

for(const action of ['box','door','force']){
    const {session}=await importLivesnap(fixture);
    let copy;
    try{
        const keys=action==='force'?'#force\ny':apply+(action==='door'?'ky':'.y');
        await finishMessages(session,await play(session,keys));
        const saved=await session.exportLivesnap(),attempt=saved.game.parts.global.commandContext.lockAttempt;
        assert.equal(attempt.usedTurns,1);
        assert.deepEqual(attempt.method,action==='force'?{kind:'forcing',force:'blunt'}:{kind:'picking',tool:'lock pick'});
        if(action==='door')assert.deepEqual(attempt.door,north);
        else assert.deepEqual(attempt.box,box);
        copy=(await importLivesnap(saved)).session;
        const resume=action==='force'?'#force\n':apply;
        let actual,expected;
        for(const key of resume){
            actual=await copy.step(key);
            expected=await session.step(key);
            assert.deepEqual(actual,expected);
        }
        assert.match(actual.screen.cells[0].map(c=>c.ch).join(''),/resume your attempt/);
        if(action==='box'){
            // Declining #force after using a different tool clears only the box.
            const declined=(await importLivesnap(saved)).session;
            try {
                await finishMessages(declined,await play(declined,'#force\nn'));
                const empty=(await declined.exportLivesnap()).game.parts.global.commandContext.lockAttempt;
                assert.deepEqual(empty,{method:attempt.method,usedTurns:attempt.usedTurns,successChance:attempt.successChance});
            }finally{declined.close();}
        }
    }finally{session.close();copy?.close();}
}

// Check reference identity, including fields which can be supplied independently on the wire.
for(const [method,targets,canonical] of [
    [{kind:'picking',tool:'credit card'},{box:null,door:null,target:{kind:'door',position:north}},{door:north}],
    [{kind:'picking',tool:'skeleton key'},{target:{kind:'box',object:box}},{box}],
    [{kind:'forcing',force:'blade'},{box,door:north},{box,door:north}],
]){
    const input=structuredClone(fixture),context=input.game.parts.global.commandContext;
    const fields={usedTurns:0,successChance:37,magicKey:true,method};
    context.lockAttempt={...fields,...targets};
    const loaded=launch(()=>32).program;
    restoreLivesnap(loaded,validateLivesnap(input),input);
    const g=gameGlobals(loaded.environment),lock=g('gx').xlock;
    if(canonical.door)assert.equal(lock.door.address,g('svl').level.locations[north[0]][north[1]].address);
    if(canonical.box)assert.equal(lock.box.address,g('svl').level.objects[u.ux][u.uy].address);
    assert.deepEqual(exportLivesnap(loaded,base.config).game.parts.global.commandContext.lockAttempt,{...fields,...canonical});
}
// A legacy target cannot silently override or be discarded by modern fields.
for(const fields of [{door:north},{box}]) {
    const input=structuredClone(fixture);
    input.game.parts.global.commandContext.lockAttempt={
        usedTurns:1,successChance:37,method:{kind:'picking',tool:'lock pick'},
        target:{kind:'door',position:[1,1]},...fields
    };
    await assert.rejects(importLivesnap(input),/mixed lock targets/);
}
console.log('Verified interrupted chest and door picks, forced locks, targetless state and legacy target identity.');
