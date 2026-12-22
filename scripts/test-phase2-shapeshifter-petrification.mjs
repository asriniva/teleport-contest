import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {canonicalRng} from '../js/phase2-observation.js';
import {phase2RecordingProfile} from '../js/recording-profile.js';
import {prepareRecorderLaunch,recorderKey} from '../js/standalone-recorder-adapter.js';
import {enumIndex,gameGlobals} from '../js/nethack/livesnap-state.js';
import {createNativeRecordViews} from '../js/nethack/native/record-views.js';
import layouts from '../js/wasm/tu-layouts.json' with {type:'json'};

const {config}=JSON.parse(readFileSync(new URL('../phase2/example/base.livesnap.json',import.meta.url)));
config.nethackrc=config.nethackrc.replace(',mods:none','');
const launch=await prepareRecorderLaunch(config,phase2RecordingProfile(config),1768478400);
// Pinned C rescham() applied to a stone golem wielding a cockatrice corpse.
for(const [hallu,gloves,expectedGlyph,expectedDisplay,expectedRng] of [
    [false,false,7879,111237,'03905821f712108bbcce09323b45d4bc34bb5636b5dad60a69ca28fe243b3eeb'],
    [true,false,246,481317,'aec02a0a639f160daaaa8349acc10a2278d455c47fcbeef954d4585d286dda8f'],
    [false,true,653,111237,'50cfd0cd1e065b1992f851afaeee3e025e6e6f328dfa1e21c4410eb8c859c7d8']
]){
    let startup=true,testing=false;
    const prompt=new Error('first command prompt');
    const {program,name}=launch(()=>{
        if(!startup && !testing)throw prompt;
        startup=false;
        return recorderKey(32);
    });
    assert.throws(()=>program.run(['-u',name],{programName:'nethack'}),e=>e===prompt);
    testing=true;
    const env=program.environment,V=createNativeRecordViews(env),u=gameGlobals(env)('u','struct you');
    const rng=()=>new TextDecoder().decode(env.filesystem.readFile('/rng.log')),start=rng().length;
    const species=env.requireGlobal('mons')+enumIndex('monster','stone golem')*env.ctypes.size('struct permonst');
    const ptr=env.resolve('makemon')(species,u.ux,u.uy,
        layouts.makemon.MM_NOMSG|layouts.makemon.MM_ADJACENTOK|layouts.makemon.NO_MINVENT);
    const mon=V.record('struct monst',ptr),corpse=env.resolve('mksobj')(enumIndex('object','corpse'),0,0);
    env.resolve('set_corpsenm')(corpse,enumIndex('monster','cockatrice'));
    env.resolve('mpickobj')(ptr,corpse);
    mon.mw=corpse;
    V.record('struct obj',corpse).owornmask=256n; // W_WEP
    mon.cham=enumIndex('monster','doppelganger');
    if(gloves){
        const obj=env.resolve('mksobj')(enumIndex('object','leather gloves'),0,0);
        env.resolve('mpickobj')(ptr,obj);
        V.record('struct obj',obj).owornmask=BigInt(layouts.mon.W_ARMG);
        mon.misc_worn_check|=BigInt(layouts.mon.W_ARMG);
    }
    if(hallu)u.uprops[layouts.explode.HALLUC].intrinsic=100n;
    env.resolve('rescham')();
    assert.equal(mon.mhp,gloves?35:0);
    assert.equal(env.resolve('glyph_at')(mon.mx,mon.my),expectedGlyph);
    assert.equal(env.resolve('rn2_on_display_rng')(1000000),expectedDisplay);
    const draws=canonicalRng(rng().slice(start));
    assert.equal(createHash('sha256').update(JSON.stringify(draws)).digest('hex'),expectedRng);
}
console.log('Shape reversion matches pinned C for petrified and gloved monsters.');
