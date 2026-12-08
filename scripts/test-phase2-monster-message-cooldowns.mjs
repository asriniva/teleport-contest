import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { captureCommand } from '../js/nethack/command-checkpoint.js';
import { exportLivesnap } from '../js/nethack/livesnap-export.js';
import { restoreLivesnap, validateLivesnap } from '../js/nethack/livesnap-import.js';
import { readHistory } from '../js/nethack/livesnap-presentation.js';
import { enumIndex, gameGlobals } from '../js/nethack/livesnap-state.js';
import { canonicalRng } from '../js/phase2-observation.js';
import { phase2RecordingProfile } from '../js/recording-profile.js';
import { prepareRecorderLaunch } from '../js/standalone-recorder-adapter.js';
import { DEFAULT_RECORDING_EPOCH } from '../js/wasm-replay-support.js';

const base = JSON.parse(readFileSync(new URL('../phase2/example/base.livesnap.json',import.meta.url)));
const launch = await prepareRecorderLaunch(base.config,phase2RecordingProfile(base.config),DEFAULT_RECORDING_EPOCH);
function load(save) {
    const {program} = launch(()=>32);
    restoreLivesnap(program,validateLivesnap(save),save);
    return program;
}
function trigger(program,kind,move) {
    const env=program.environment, G=gameGlobals(env), mon=G('svl').level.monlist;
    G('svm').moves=BigInt(move);
    env.resolve('pline')(env.services.literal('Control.'));
    const before=readHistory(env).pendingMessage.text;
    const log=()=>env.filesystem.readFile('/rng.log');
    let start=log().length;
    if(kind==='weapon') {
        const aklys=env.resolve('mksobj')(enumIndex('object','aklys'),0,0);
        G('gb').bhitpos.x=mon.mx;
        G('gb').bhitpos.y=mon.my;
        start=log().length;
        env.enableMthrowu().call('return_from_mtoss',mon.address,aklys,0);
    } else {
        // The only monster on the fixture's level is the subject. On the
        // Astral Plane this reaches the real message gate without relocation.
        const uz=G('u','struct you').uz, old=[uz.dnum,uz.dlevel];
        const astral=env.enableMonsterLifecycle().context.astral_level;
        [uz.dnum,uz.dlevel]=[astral.dnum,astral.dlevel];
        try { env.resolve('elemental_clog')(mon.address); }
        finally { [uz.dnum,uz.dlevel]=old; }
    }
    const after=readHistory(env).pendingMessage.text;
    return {message:after===before?'':after,draws:canonicalRng(new TextDecoder().decode(log().slice(start)))};
}
for(const [kind,field,delay] of [
    ['weapon','returningWeaponMessageCooldownMove',500],
    ['siege','elementalSiegeMessageCooldownMove',200]
]) {
    const original=load(base);
    let invalidations=0;
    original.environment.invalidateCommandRetry=()=>{ invalidations++; };
    const undo=captureCommand(original);
    assert.equal(readHistory(original.environment)[field],undefined);
    const first=trigger(original,kind,550);
    assert.match(first.message,kind==='weapon'?/aklys returns to the kitten's paw!$/:/You feel besieged\.$/);
    if(kind==='siege')assert.deepEqual(first.draws,[]);
    const redo=captureCommand(original);
    assert.ok(redo.keepForRedo());
    assert.equal(invalidations,0);
    assert.ok(undo());
    assert.equal(readHistory(original.environment)[field],undefined);
    assert.ok(redo());
    assert.equal(readHistory(original.environment)[field],'550');
    delete original.environment.invalidateCommandRetry;
    const save=exportLivesnap(original,base.config);
    assert.equal(save.game.parts.global.history[field],'550');
    const copy=load(save);
    for(const distance of [1,delay,delay+1]) {
        const observed=trigger(original,kind,550+distance);
        assert.deepEqual(trigger(copy,kind,550+distance),observed);
        if(distance<=delay)assert.equal(observed.message,'');
        if(kind==='siege')
            assert.equal(observed.draws.filter(draw=>draw.startsWith('rn2(2)=')).length,Number(distance>delay));
        else if(distance>delay)assert.match(observed.message,/aklys returns to the kitten's paw!$/);
    }
    assert.equal(readHistory(copy.environment)[field],String(551+delay));
}
console.log('Verified native return and siege messages, exact cooldown limits, RNG, portable handoff and undo.');
