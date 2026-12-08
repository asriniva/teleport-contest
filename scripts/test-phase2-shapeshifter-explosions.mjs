import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {restoreLivesnap,validateLivesnap} from '../js/nethack/livesnap-import.js';
import {readHistory} from '../js/nethack/livesnap-presentation.js';
import {captureCommand} from '../js/nethack/command-checkpoint.js';
import {exportLivesnap} from '../js/nethack/livesnap-export.js';
import {canonicalRng,decodeFrame} from '../js/phase2-observation.js';
import {phase2RecordingProfile} from '../js/recording-profile.js';
import {prepareRecorderLaunch,recorderKey} from '../js/standalone-recorder-adapter.js';
import {enumIndex,gameGlobals} from '../js/nethack/livesnap-state.js';
import {createNativeRecordViews} from '../js/nethack/native/record-views.js';
import layouts from '../js/wasm/tu-layouts.json' with {type:'json'};

const {config}=JSON.parse(readFileSync(new URL('../phase2/example/base.livesnap.json',import.meta.url)));
config.nethackrc=config.nethackrc.replace(',mods:none','');
const launch=await prepareRecorderLaunch(config,phase2RecordingProfile(config),1768478400);
const normal='5a2103edd764eaa510c6cbcf0335089207c60255bf5bb42751180beec2439fd0';
// Pinned C wizwhere creates a flaming sphere, sets cham when requested, and calls mon_explodes.
// Hash the two complete "caught in" frames (cells and cursors) and the full native RNG sequence.
for(const [shifter,hallu,expected] of [
    [false,false,normal],[true,false,normal],
    [false,true,'7d28767c7fc535829a11bcf7c206cd489c5eec94116e434c1140e0275c5f2fb0'],
    [true,true,'20fc9d2bc230dbfe0189d8d270069a9125291dd70697d3259f8f06f8a2a796ba'],
    [true,false,'fatal'],[true,false,'blind fatal']
]){
    let started=false,exploding=false;
    const prompt=new Error('first command prompt');
    const {program,name}=launch(()=>{
        if(started && !exploding)throw prompt;
        started=true;
        return recorderKey(32);
    });
    assert.throws(()=>program.run(['-u',name],{programName:'nethack'}),e=>e===prompt);
    exploding=true;
    const env=program.environment,G=gameGlobals(env),V=createNativeRecordViews(env),u=G('u','struct you');
    const rng=()=>new TextDecoder().decode(env.filesystem.readFile('/rng.log')),start=rng().length;
    const species=env.requireGlobal('mons')+enumIndex('monster','flaming sphere')*env.ctypes.size('struct permonst');
    const ptr=env.resolve('makemon')(species,u.ux,u.uy,layouts.makemon.MM_NOMSG|layouts.makemon.MM_ADJACENTOK);
    if(shifter)V.record('struct monst',ptr).cham=enumIndex('monster','chameleon');
    const lethal=expected.endsWith('fatal');
    u.uhpmax=200; u.uhp=lethal?1:200;
    if(expected==='blind fatal'){
        u.uprops[layouts.mon.BLINDED].intrinsic=100n;
        env.resolve('vision_recalc')(2);
    }
    if(hallu)u.uprops[layouts.explode.HALLUC].intrinsic=100n;
    const fatal=new Error('death reached');
    let cause;
    if(lethal)env.enableExplode(layouts).services.done=()=>{
        const killer=G('svk').killer;
        cause=[killer.format,env.memory.readString(killer.name.address)];
        throw fatal;
    };
    const explode=()=>env.transport.scoped(()=>{
        const at=env.transport.stackAlloc(env.ctypes.size('struct attack'));
        Object.assign(V.record('struct attack',at),{aatyp:layouts.monst.AT_EXPL,adtyp:layouts.explode.AD_FIRE,damn:2,damd:6});
        env.resolve('mon_explodes')(ptr,at);
    });
    if(lethal){
        assert.throws(explode,e=>e===fatal);
        assert.deepEqual(cause,[layouts.explode.KILLED_BY_AN,expected==='blind fatal'?'explosion':'explosion of a chameleon morphed into a flaming sphere']);
    }else{
        explode();
        const frames=program.terminal.frames.filter(frame=>!frame.animation).map(decodeFrame)
            .filter(frame=>frame.cells[0].map(c=>c.ch).join('').includes('caught in'));
        const draws=canonicalRng(rng().slice(start));
        assert.equal(draws.length,62);
        assert.equal(createHash('sha256').update(JSON.stringify([frames,draws])).digest('hex'),expected);
    }
}
console.log('Shapeshifter and ordinary explosions match pinned C messages, RNG and fatal attribution.');

// MON retains the corpse-destruction flag after a monster kills another monster.
{
    let started=false;
    const boundary=new Error('first command');
    const {program,name}=launch(()=>{
        if(started)throw boundary;
        started=true;
        return recorderKey(32);
    });
    assert.throws(()=>program.run(['-u',name],{programName:'nethack'}),e=>e===boundary);
    const env=program.environment,G=gameGlobals(env),u=G('u','struct you');
    const species=env.requireGlobal('mons')+enumIndex('monster','newt')*env.ctypes.size('struct permonst');
    const kill=how=>{
        const newt=env.resolve('makemon')(species,u.ux,u.uy,layouts.makemon.MM_NOMSG|layouts.makemon.MM_ADJACENTOK);
        assert.ok(newt);
        env.resolve('monkilled')(newt,0,how);
        env.resolve('dmonsfree')();
    };
    kill(layouts.mon.AD_DGST);
    const save=exportLivesnap(program,config);
    assert.equal(save.game.parts.global.commandContext.lastMonsterCorpseDestroyed,true);
    const restore=captureCommand(program);
    kill(layouts.monst.AD_PHYS);
    const ordinary=exportLivesnap(program,config);
    assert.equal(ordinary.game.parts.global.commandContext.lastMonsterCorpseDestroyed,undefined);
    assert.ok(restore());
    assert.equal(G('gd').disintegested,1);
    for(const [snapshot,verb] of [[save,'reconstitutes'],[ordinary,'transforms']]){
        const loaded=launch(()=>32).program;
        restoreLivesnap(loaded,validateLivesnap(snapshot),snapshot);
        const env=loaded.environment,u=gameGlobals(env)('u','struct you');
        const species=env.requireGlobal('mons')+enumIndex('monster','vampire bat')*env.ctypes.size('struct permonst');
        const bat=env.resolve('makemon')(species,u.ux,u.uy,layouts.makemon.MM_NOMSG|layouts.makemon.MM_ADJACENTOK);
        assert.ok(bat);
        createNativeRecordViews(env).record('struct monst',bat).cham=enumIndex('monster','vampire');
        env.resolve('mondead')(bat);
        assert.equal(readHistory(env).pendingMessage.text,
            'The seemingly dead vampire bat suddenly '+verb+' and rises as a vampire!');
    }
}
console.log('Verified corpse destruction after digestion, ordinary death, private undo and portable handoff.');
