import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { importLivesnap } from '../phase2-adapter.mjs';
import { decodeFrame } from '../js/phase2-observation.js';
import { phase2RecordingProfile } from '../js/recording-profile.js';
import { prepareRecorderLaunch, recorderKey } from '../js/standalone-recorder-adapter.js';
import { exportLivesnap } from '../js/nethack/livesnap-export.js';
import { createNativeRecordViews } from '../js/nethack/native/record-views.js';
import { enumIndex, gameGlobals } from '../js/nethack/livesnap-state.js';

const {config} = JSON.parse(readFileSync(new URL('../phase2/example/base.livesnap.json',import.meta.url)));
// The pinned C recorder does not consume the Phase II module option.
config.nethackrc = config.nethackrc.replace(',mods:none','');
const launch = await prepareRecorderLaunch(config,phase2RecordingProfile(config),1768478400);

// Each hash covers the complete screen with cursor and ordered RNG after one wait.
// Reference: pinned C wizwhere prepares the monster on a free command at (8,5).
for (const [terrain,revive,expected] of [
    ['pool',false,'d14086b2240ec1a32c2c748f47a2c541f5f9b98ddc36677c983ff7ee4c0d5bcb'],
    ['lava pool',false,'0f280372d3bc21fdf150f1d8215382923637b0942ee02ff057e42dfa14ad2877'],
    ['pool',true,'1b4cfcc2b07dc26bff8c26c93645aeb0aafded39bed32c3d2fd0064e877162a0']
]) {
    const halted = new Error('First command prompt');
    let keys = 0, setup = false;
    const {program,name} = launch(() => {
        if (!keys++ || setup) return recorderKey(32);
        throw halted;
    });
    assert.throws(() => program.run(['-u',name],{programName:'nethack'}),err => err === halted);
    setup = true; // Acknowledge the normal revival message.
    const env = program.environment, G = gameGlobals(env);
    const species = key => env.requireGlobal('mons')
        + enumIndex('monster',key)*env.ctypes.record('struct permonst').size;
    const setTerrain = () => env.resolve('set_levltyp')(8,5,enumIndex('terrain',terrain));
    if (revive) {
        setTerrain();
        const body = env.resolve('mkcorpstat')(enumIndex('object','corpse'),0,species('kitten'),8,5,0);
        env.resolve('revive_corpse')(body);
    } else {
        const bat = env.resolve('makemon')(species('bat'),8,5,0x20000); // MM_NOMSG
        setTerrain();
        env.resolve('newcham')(bat,species('kitten'),0);
    }
    const monster = G('svl').level.monlist, id = 'monster:'+monster.m_id;
    assert.equal(monster.mhp,revive ? 8 : 7);
    assert.equal(monster.mstate,0x30000000n);
    assert.equal(G('gp').pending_terrain_effects,0x30000000);
    const frame = program.terminal.frames.filter(f => !f.animation).at(-1);
    const checkpoint = exportLivesnap(program,config,{screen:decodeFrame(frame),inputSequence:1});
    const {session,observation} = await importLivesnap(checkpoint);
    assert.deepEqual(observation.rng,[]);
    const result = await session.step('.');
    const actual = createHash('sha256').update(JSON.stringify([result.screen,result.rng])).digest('hex');
    assert.equal(actual,expected);
    const final = await session.exportLivesnap();
    assert.ok(!Object.hasOwn(final.game.parts['level:1'].entities.monsters,id));
    await session.close();
}
console.log('Deferred drowning, burning, and floor revival after Livesnap import match pinned C.');

// The same kitten knows about the same trap in both branches. The movement
// search admits its square only when the branch is Sokoban.
{
    const firstCommand = new Error('First command');
    let inputs = 0;
    const {program,name} = launch(() => {
        if (!inputs++) return recorderKey(32);
        throw firstCommand;
    });
    assert.throws(() => program.run(['-u',name],{programName:'nethack'}), e => e === firstCommand);
    const env=program.environment, G=gameGlobals(env), pet=G('svl').level.monlist;
    const trap=env.resolve('maketrap')(4,4,7); // ROLLING_BOULDER_TRAP
    pet.mtrapseen |= 1n << 6n;
    const at=env.memory.calloc(1,env.ctypes.size('struct mfndposdata'));
    const moves=createNativeRecordViews(env).record('struct mfndposdata',at);
    const level=G('u','struct you').uz;
    for (const [branch,expected] of [[level.dnum,false],[G('svd').dungeon_topology.d_sokoban_dnum,true]]) {
        level.dnum=branch;
        assert.equal(Boolean(env.resolve('m_harmless_trap')(pet.address,trap)),expected);
        const count=env.resolve('mfndpos')(pet.address,at,0n);
        assert.equal(Array.from({length:count},(_,i)=>moves.poss[i]).some(p=>p.x===4 && p.y===4),expected);
    }
}

// A nested action can still own several inventory items on entry to lava.
{
    const boundary = new Error('First command');
    let enteringLava = false, reads = 0;
    const {program,name} = launch(() => {
        if (!reads++) return recorderKey(32);
        if (!enteringLava) throw boundary;
        assert.ok(reads < 80, 'wizard survival prompts did not finish');
        return recorderKey(reads % 2 ? 110 : 32); // Decline death and acknowledge messages.
    });
    assert.throws(() => program.run(['-u',name],{programName:'nethack'}), err => err === boundary);
    const env=program.environment, G=gameGlobals(env), hero=G('u','struct you');
    for (let obj=G('gi').invent;obj;obj=obj.nobj) obj.in_use=1;
    env.resolve('set_levltyp')(hero.ux,hero.uy,enumIndex('terrain','lava pool'));
    enteringLava=true;
    assert.equal(env.resolve('lava_effects')(),1);
    const protectedIds=[];
    for (let obj=G('gi').invent;obj;obj=obj.nobj) if (obj.in_use) protectedIds.push(obj.o_id);
    assert.deepEqual(protectedIds,[47,49,50,51]); // Observed from the pinned seed-2026 C inventory.
}
