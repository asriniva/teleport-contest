import {O_APPEND} from '../js/c-runtime/vfs.js';
import {transferMap} from '../js/nethack/livesnap-level.js';
// Verify the Lua and file state restored alongside a private command checkpoint.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {withCEnvironment} from '../js/c-runtime/context.js';
import {tele_trap} from '../js/ported/teleport.js';
import {nativeStateFor} from '../js/nethack/native/state-bridge.js';
import {isaac64_reseed} from '../js/isaac64.js';
import {undoVisualState} from '../js/nethack/livesnap-queues.js';
import {captureCommand} from '../js/nethack/command-checkpoint.js';
import {colornames} from '../js/ported/coloratt.js';
import {namedMapColor, captureMapDescriptions, forgetMapDescriptions, getMapDescription, setMapDescription} from '../js/nethack/map-descriptions.js';
import {exportLivesnap} from '../js/nethack/livesnap-export.js';
import {restoreLivesnap,validateLivesnap} from '../js/nethack/livesnap-import.js';
import {readHistory} from '../js/nethack/livesnap-presentation.js';
import layouts from '../js/wasm/tu-layouts.json' with {type:'json'};
import {conditionRows,writeOptions} from '../js/nethack/livesnap-options.js';
import {readContext} from '../js/nethack/livesnap-context.js';
import {eatContext} from '../js/nethack/bindings/eat.js';
import {defs,enumIndex,gameGlobals,readRng,writeRng} from '../js/nethack/livesnap-state.js';
import {phase2RecordingProfile} from '../js/recording-profile.js';
import {prepareRecorderLaunch} from '../js/standalone-recorder-adapter.js';
import {DEFAULT_RECORDING_EPOCH} from '../js/wasm-replay-support.js';
import {LuaChunkReader} from '../js/lua/incremental-lexer.js';

// A Lua reader can reuse a slice of its input buffer after delivering a chunk.
{
    const bytes = Uint8Array.from({length:258}, (_, i) => i);
    const chunk = bytes.subarray(1, 257), expected = chunk.slice();
    const reader = new LuaChunkReader(chunk);
    assert.equal(reader.peek(), String.fromCharCode(1));
    bytes.fill(0);
    assert.deepEqual(reader.readBytes(256), expected);
    assert.equal(reader.peek(), null);
}

const record = JSON.parse(await readFile(new URL('../phase2/example/base.livesnap.json',import.meta.url)));
// A private Undo baseline may share installed bytes, but each game owns its writes.
{
    const config = {...record.config, configfile_path:'/nethack/./history'};
    const prepare = () => prepareRecorderLaunch(config,phase2RecordingProfile(config),DEFAULT_RECORDING_EPOCH,undefined,true);
    const first = await prepare(), second = await prepare();
    const a = first(()=>32), b = second(()=>32);
    const path = '/nethack/quest.lua', original = a.baseline[path];
    assert.ok(original.length);
    assert.equal(original,b.baseline[path]);
    assert.deepEqual(a.baseline['/nethack/history'],new TextEncoder().encode(config.nethackrc));
    const env = a.program.environment, fs = env.filesystem;
    assert.equal(fs.FS.analyzePath(path).object.bytes, original);
    const fd = fs.open(path,'r+');
    fs.write(fd,Uint8Array.of(original[0]^1));
    fs.close(fd);
    assert.notDeepEqual(fs.readFile(path),original);
    assert.deepEqual(b.program.environment.filesystem.readFile(path),original);
    assert.deepEqual(Object.keys(env.captureFiles(a.baseline).files),[path]);
    const next = first(()=>32);
    assert.equal(next.baseline,a.baseline);
    const other = next.program.environment.filesystem;
    const append = other.open(path,'a');
    other.write(append,Uint8Array.of(42));
    other.close(append);
    const appended = other.readFile(path);
    const node = other.FS.analyzePath(path).object;
    const saved = other.checkpointFile(node);
    for (const byte of [3, 4]) {
        const writer = other.open(path,'r+');
        other.write(writer,Uint8Array.of(byte),0,1,appended.length-1);
        other.close(writer);
        assert.equal(other.readFile(path).at(-1),byte);
        assert.deepEqual(saved.bytes,appended);
        other.checkpointFile(node,saved);
        assert.deepEqual(other.readFile(path),appended);
    }
    assert.equal(appended.at(-1),42);
    assert.deepEqual(appended.subarray(0,-1),original);
    other.writeFile(path,Uint8Array.of(7));
    assert.deepEqual(other.readFile(path),Uint8Array.of(7));
    assert.deepEqual(b.program.environment.filesystem.readFile(path),original);
}
const launch = await prepareRecorderLaunch(record.config,phase2RecordingProfile(record.config),DEFAULT_RECORDING_EPOCH);
const {program} = launch(()=>32);
restoreLivesnap(program,validateLivesnap(record),record);
const env = program.environment, L = Number(gameGlobals(env)('gl').luacore);
assert.ok(env.globals.gl.luathemes[0]);
assert.equal(env.globals.iflags.in_lua,1,'opening pager follows the first themed level');
{
    const noPager=structuredClone(record);
    delete noPager.game.parts.global.scriptState.data.questTextLoaded;
    const copy=launch(()=>32).program;
    const saved=validateLivesnap(noPager);
    // Caller edits must not change the validated tiles.
    noPager.game.parts[saved.currentLevel.levelId].map.columns.terrain[0]='invalid';
    assert.notEqual(saved.currentLevel.map.columns.terrain[0],'invalid');
    restoreLivesnap(copy,saved,noPager);
    assert.equal(copy.environment.globals.iflags.in_lua,0,'themed room restore must exit Lua');
    // The first command can reserve its literal arena from an existing free range.
    const {memory,transport}=copy.environment;
    memory.free(memory.malloc(65536));
    const restore=captureCommand(copy), {base,capacity}=transport.commandLiteralArena();
    const empty=memory.commandPages.after;
    assert.deepEqual(empty,[]);
    captureCommand(copy);
    assert.equal(memory.commandPages.after,empty);
    const grown=memory.malloc(Math.max(0,...memory.available.map(r=>r.capacity))+16);
    assert.ok(grown>=base+capacity);
    captureCommand(copy);
    assert.ok(memory.commandPages.after.length);
    assert.deepEqual(empty,[]);
    assert.ok(restore());
    captureCommand(copy);
    assert.equal(memory.commandPages.after,empty);
    assert.ok(memory.available.every(r=>r.address+r.capacity<=base || r.address>=base+capacity),
        'Undo must keep the command literal arena allocated');
}
// Checkpoint spans may start at zero or use subarrays of older pages.
{
    const {memory}=env, buffer=globalThis.Buffer;
    const at=memory.HEAPU8.length-1024;
    try {
        for (const api of [buffer,undefined]) {
            globalThis.Buffer=api;
            for (const start of [0,at]) {
                const page=new Uint8Array(1026).subarray(1,1025);
                page.set(memory.HEAPU8.subarray(start,start+page.length));
                assert.ok(memory.matches(start,page));
                for (const i of [0,page.length-1]) {
                    page[i]^=1;
                    assert.equal(memory.matches(start,page),false);
                    page[i]^=1;
                }
            }
        }
    } finally { globalThis.Buffer=buffer; }
}
// Both arrays participate in a map cache hit, including their last cells.
{
    const restore=captureCommand(program), {level,lastseentyp}=env.globals.svl;
    const initial=transferMap(env), tile=level.locations[79][20];
    assert.equal(transferMap(env),initial);
    tile.seenv^=1;
    const terrain=transferMap(env);
    assert.notEqual(terrain,initial);
    assert.equal(terrain.columns.seenDirections.at(-1),tile.seenv);
    lastseentyp[79][20]=lastseentyp[79][20]===1?0:1;
    const changed=transferMap(env);
    assert.notEqual(changed,terrain);
    assert.notEqual(changed.memory.lastSeenTerrain?.at(-1),terrain.memory.lastSeenTerrain?.at(-1));
    assert.ok(restore());
    assert.deepEqual(transferMap(env),initial);
    lastseentyp[3][17]=-1;
    lastseentyp[17][3]=1;
    const asymmetric=structuredClone(transferMap(env));
    assert.equal(asymmetric.memory.lastSeenTerrain[17*80+3],'stone');
    lastseentyp[3][17]=1;
    lastseentyp[17][3]=0;
    transferMap(env,asymmetric);
    assert.equal(lastseentyp[3][17],0);
    assert.equal(lastseentyp[17][3],1);
    const wire=structuredClone(initial);
    const cells=wire.memory.rememberedGlyph;
    cells.splice(0,3,{kind:'unexplored'},{kind:'nothing'},{kind:'unexplored'});
    const gold={kind:'object',detail:{kind:'object',object:'gold piece'}};
    cells.splice(3,4,{kind:'nothing'},gold,structuredClone(gold),{...gold,pileTop:false});
    transferMap(env,wire);
    assert.equal(cells[1],cells[3]);
    assert.equal(cells[4],cells[5]);
    assert.ok(Object.isFrozen(cells[4].detail));
    assert.equal(cells[6].pileTop,false);
    assert.equal(cells[0],cells[2]);
    assert.ok(Object.isFrozen(cells[0]));
    assert.equal(transferMap(env).memory.rememberedGlyph[1].kind,'nothing');
    assert.ok(restore());
}
// A failed private replay must not partially restore the view or its light list.
{
    const restore=captureCommand(program), {gv,gl}=env.globals;
    const initial=undoVisualState(env), head=gl.light_base;
    const light=env.views.allocate('struct ls_t');
    light.next=head;
    light.x=75;
    light.y=10;
    light.flags=1;
    gl.light_base=light;
    gv.vision_full_recalc^=1;
    const lit=undoVisualState(env);
    assert.throws(()=>undoVisualState(env,initial),/light count/);
    assert.deepEqual(undoVisualState(env),lit);
    light.x=0;
    light.y=0;
    light.flags=0;
    undoVisualState(env,lit);
    assert.deepEqual(undoVisualState(env),lit);
    gl.light_base=head;
    undoVisualState(env,initial);
    assert.throws(()=>undoVisualState(env,lit),/light count/);
    assert.deepEqual(undoVisualState(env),initial);
    assert.ok(restore());
}
// The raw cursor remains visible after teardown, even if the saved command
// was taken before another branch printed a different number of lines.
{
    const original=captureCommand(program), {memory}=env;
    const call=(name,...args)=>env.call('termcap',name,...args);
    const xy=memory.calloc(2,4);
    const cursor=()=>{
        call('nomux_get_cursor',xy,xy+4);
        return [memory.view.getInt32(xy,true),memory.view.getInt32(xy+4,true)];
    };
    memory.view.setBigUint64(env.requireGlobal('ttyDisplay'),0n,true);
    const print=text=>{
        call('nomux_enter_raw_mode');
        for(const ch of text)call('nomux_raw_putch',ch.charCodeAt(0));
        call('nomux_reset_raw_mode');
        return captureCommand(program);
    };
    const first=print('a\nbc'), second=print('xyz');
    assert.deepEqual(cursor(),[3,0]);
    assert.ok(first());
    assert.deepEqual(cursor(),[2,1]);
    assert.ok(second());
    assert.deepEqual(cursor(),[3,0]);
    assert.ok(original());
}
// An unplaced endpoint can retain a nominal depth. It must not alias a
// main-dungeon level when an old digging target is restored.
{
    const original=captureCommand(program), {svc,svn,svd}=env.globals;
    const target=svc.context.digging.level;
    const read=()=>readContext(env).digging.level;
    target.dnum=svd.dungeon_topology.d_mines_dnum;
    target.dlevel=1;
    const expected='level:'+(svd.dungeons[target.dnum].ledger_start+1);
    assert.equal(read(),expected);
    const placed=captureCommand(program);
    target.dnum=svn.n_dgns;
    const floating=captureCommand(program);
    assert.equal(read(),undefined);
    assert.ok(placed());
    assert.equal(read(),expected);
    assert.ok(floating());
    assert.equal(read(),undefined);
    assert.ok(original());
}
// Check the restored stock ranges against native o_init order, including
// generic slots, empty classes and both sentinels.
{
    const {svb, svd, svm} = env.globals;
    const starts = Array.from(svb.bases), count = starts.length - 2;
    let i = count;
    for (let cls=0; cls<starts.length; cls++) {
        assert.equal(starts[cls], i);
        while (i < svd.disco.length) {
            const obj = env.views.record('struct objclass', env.requireGlobal('objects') + i * env.ctypes.size('struct objclass'));
            if (obj.oc_class !== cls) break;
            i++;
        }
    }
    assert.equal(i, svd.disco.length);
    for (let n=0; n<env.vitalityCount; n++) {
        const species = env.views.record('struct permonst', env.requireGlobal('mons') + n * env.ctypes.size('struct permonst'));
        assert.equal(env.speciesAddress(n), species.address);
        assert.equal(svm.mvitals[n].mvflags & 16, species.geno & 16);
    }
}
const beforeItemCommands = captureCommand(program);
// A discarded disguise can leave a species number in an otherwise empty mextra.
{
    const bare = game => {
        let mon=game.environment.globals.svl.level.monlist;
        while(mon.m_id!==14)mon=mon.nmon;
        return mon;
    };
    const mon=bare(program);
    assert.ok(!mon.mextra);
    mon.mextra=env.invoke('newmextra');
    mon.mextra.mcorpsenm=3;
    const save=exportLivesnap(program,record.config);
    const copy=launch(()=>32).program;
    restoreLivesnap(copy,validateLivesnap(save),save);
    assert.equal(bare(copy).mextra?.mcorpsenm,-1);
    assert.deepEqual(exportLivesnap(copy,record.config),save);
    assert.ok(beforeItemCommands());
    assert.ok(!bare(program).mextra);
}
// Reusing a checkpoint must restore both the movement record and its nested coordinates.
{
    const {movement,turn}=program.commandState, messages=nativeStateFor(env).plineState;
    const names=env.capitalizedMonsterNames, location=movement.spotloc;
    const read=()=>[movement.spotloc.x,movement.spotloc.y,movement.spotterrain,
        turn.mvl_wtcap,messages.in_pline,names.CapMonstCnt];
    const initial=read();
    Object.assign(movement.spotloc,{x:15,y:7});
    movement.spotterrain=3;
    turn.mvl_wtcap=2;
    messages.in_pline=1;
    names.CapMonstCnt=4;
    const changed=read(), later=captureCommand(program);
    for(let i=0;i<3;i++){
        movement.spotloc.x=40;
        assert.ok(beforeItemCommands());
        assert.equal(movement.spotloc,location);
        assert.deepEqual(read(),initial);
        movement.spotloc.y=10;
        assert.ok(later());
        assert.equal(movement.spotloc,location);
        assert.deepEqual(read(),changed);
    }
    assert.ok(beforeItemCommands());
}
// The native hero's conduct counter travels with its heap page in both directions.
{
    const conduct=env.globals.u.uconduct;
    assert.equal(env.globals.u,gameGlobals(env)('u','struct you'));
    const at=env.ctypes.fieldAddress('struct u_conduct',conduct.address,'reserved1');
    const raw=()=>env.memory.view.getBigInt64(at,true);
    const count=raw();
    env.globals.u.uconduct.reserved1++;
    const branch=captureCommand(program);
    assert.ok(beforeItemCommands());
    assert.equal(raw(),count);
    assert.equal(conduct.reserved1,count);
    assert.ok(branch());
    assert.equal(raw(),count+1n);
    assert.equal(conduct.reserved1,count+1n);
    assert.ok(beforeItemCommands());
}
// Expiring a distant cloud can release its address before another vision rebuild.
{
    const start = captureCommand(program);
    const r = env.enableRegion().context;
    const pending = () => exportLivesnap(program,record.config).game.parts['level:1']
        .entities.regions['region:1'].extensions?.['org.nethack.pending-cloud-occlusion'];
    env.invoke('create_gas_cloud',65,8,1,0);
    env.invoke('vision_recalc',0);
    const first = r.gr.regions[0], saved = captureCommand(program);
    assert.equal(pending(),undefined);
    first.ttl = 0n;
    env.invoke('run_regions');
    env.invoke('create_gas_cloud',5,5,1,0);
    assert.equal(r.gr.regions[0].address,first.address);
    assert.deepEqual(pending(),{pending:true});
    const replacement = captureCommand(program);
    assert.ok(saved());
    assert.equal(pending(),undefined);
    assert.ok(replacement());
    assert.deepEqual(pending(),{pending:true});
    // Before the next redraw, the replacement already blocks paths but the last view is unchanged.
    function visibility(game) {
        const {memory,ctypes} = game.environment;
        const pointer = at => Number(memory.view.getBigUint64(at,true));
        const rows = pointer(ctypes.fieldAddress('struct instance_globals_v',game.environment.requireGlobal('gv'),'viz_array'));
        return Array.from({length:21},(_,y) => {
            const row = pointer(rows + 8*y);
            return Array.from(memory.HEAPU8.subarray(row,row+80), bits => bits & 3); // COULD_SEE and IN_SIGHT
        });
    }
    const snapshot = exportLivesnap(program,record.config);
    const {program:copy} = launch(()=>32);
    restoreLivesnap(copy,validateLivesnap(snapshot),snapshot);
    assert.deepEqual(visibility(copy),visibility(program));
    env.invoke('vision_recalc',0);
    assert.equal(pending(),undefined);
    assert.ok(start());
}
// A peek moves the repeat queue to native nodes, where callers can edit it.
{
    const start=captureCommand(program);
    env.resolve('cmdq_clear')(1);
    env.resolve('cmdq_add_key')(1,97);
    env.resolve('cmdq_add_dir')(1,1,-1,0);
    const before=readContext(env).repeatCommand, queued=captureCommand(program);
    env.resolve('cmdq_clear')(1);
    assert.ok(queued());
    assert.deepEqual(readContext(env).repeatCommand,before);
    env.resolve('cmdq_peek')(1);
    const head=gameGlobals(env)('gc').command_queue[1];
    head.key=98;
    const edited=captureCommand(program);
    assert.ok(queued());
    assert.deepEqual(readContext(env).repeatCommand,before);
    assert.ok(edited());
    assert.equal(readContext(env).repeatCommand[0].character,'b');
    assert.ok(start());
}

// The imported seed rolls 3 on rnl(7). A nonzero adjustment also draws
// rn2(38), so a missed luckstone changes all subsequent core draws.
{
    const u = env.globals.u, roll = env.resolve('rnl');
    for (const [base, carried, result, draws] of [[0,3,2,2],[0,-3,4,2],[-3,3,3,1]]) {
        assert.ok(beforeItemCommands());
        u.uluck = base;
        u.moreluck = carried;
        const saved = captureCommand(program);
        for (let attempt = 0; attempt < 2; attempt++) {
            const core = env.state('rnd').rnglist[0].rng_state;
            const remaining = core.n;
            assert.equal(roll(7), result);
            assert.equal(remaining - core.n, draws);
            u.moreluck = 0;
            assert.ok(saved());
        }
    }
    assert.ok(beforeItemCommands());
}

// Both ISAAC streams overwrite their word arrays on a refill.
const random = env.resolve('rn2'), displayRandom = env.resolve('rn2_on_display_rng');
const draw = () => Array.from({length:600}, () => [random(10000),displayRandom(10000)]);
const expectedDraws = draw();
for (let retry=0; retry<2; retry++) {
    assert.ok(beforeItemCommands());
    assert.deepEqual(draw(),expectedDraws);
}
assert.ok(beforeItemCommands());
// Loading a different batch with the same counter must invalidate the saved words.
{
    const seed = record.config.seed, changed = readRng(env,seed);
    const luaCopy = readRng(env,seed).lua;
    luaCopy.memory[0] = luaCopy.results[0] = 'mutated';
    luaCopy.remaining = -1;
    assert.deepEqual(readRng(env,seed).lua,record.game.parts.global.rng.lua);
    assert.notDeepEqual(readRng(env,seed+1).lua,changed.lua);
    assert.deepEqual(readRng(env,seed).lua,changed.lua);
    const core = () => env.state('rnd').rnglist[0].rng_state;
    const retry = captureCommand(program);
    const batch = () => env.memory.commandPages.randomState.rnglist[0].rng_state;
    const {m,r} = batch();
    captureCommand(program);
    assert.equal(batch().m,m);
    assert.equal(batch().r,r);
    for (let i=0;i<2;i++) {
        assert.notEqual(core().m,m);
        assert.notEqual(core().r,r);
        isaac64_reseed(core(), Uint8Array.of(1,2,3));
        assert.ok(retry());
        assert.deepEqual(readRng(env,seed),changed);
    }
    const prior = {...core()};
    for (const stream of [changed.core,changed.display])
        for (const words of [stream.memory,stream.results])
            [words[0],words[1]] = [words[1],words[0]];
    writeRng(env,changed);
    assert.notEqual(core().m,prior.m);
    assert.notEqual(core().r,prior.r);
    const loaded = captureCommand(program), expected = draw();
    assert.ok(beforeItemCommands());
    assert.deepEqual(draw(),expectedDraws);
    assert.ok(loaded());
    assert.deepEqual(readRng(env,seed),changed);
    assert.deepEqual(draw(),expected);
    assert.ok(beforeItemCommands());
}
env.memory.writeString(env.requireGlobal('trap.trapnote__tnbuf'), 'C note');
env.resolve('dobjsfree')();
env.resolve('allow_all')(0);
env.resolve('endmultishot')(0);
env.resolve('okdoor')(5,5);
env.resolve('cancel_monst')(gameGlobals(env)('gy').youmonst.address,0,1,0,0);
assert.ok(beforeItemCommands());
for (const [field, value] of [
    ['trap.trapnote__tnbuf', ''],
    ['mkobj.ofmt0', '%s obj %s %s: %s'],
    ['zap.cancel_monst.writing_vanishes', 'Some writing vanishes from %s head!'],
    ['pickup.moderateloadpfx', 'You have trouble'],
    ['dothrow.acceptgift', ' accepts your gift.'],
    ['mklev.gen_stairs_panic', 'generate_stairs: failed to find a room! (%d)'],
]) assert.equal(env.memory.readString(env.requireGlobal(field)), value);
// A nested trap is suppressed, but a suspended outer trap can be retried.
const waitingForTrap = new Error('waiting for trap input');
const trapContext = {TRUE:1, FALSE:0, u:{uz:{}}, teleportState:{in_tele_trap:0}, In_endgame() {
    tele_trap({});
    throw waitingForTrap;
}};
for (let attempt=0; attempt<2; attempt++)
    assert.throws(() => withCEnvironment(trapContext,tele_trap,{}), error => error===waitingForTrap);
const beforeEating = captureCommand(program);
const eating = eatContext(env.start('hero-hunger').environment);
const checkHuman = () => eating.nativeNamespace.maybe_cannibal(enumIndex('monster','human'),0);
assert.equal(checkHuman(),1);
assert.equal(checkHuman(),0);
assert.equal(readHistory(env).lastCannibalismCheckMove,record.game.parts.global.time.moves);
assert.ok(beforeEating());
assert.equal(readHistory(env).lastCannibalismCheckMove,undefined);
assert.equal(checkHuman(),1);
assert.ok(beforeEating());
// Color aliases must resolve identically before and after game initialization.
for (const {name} of colornames) if (name) {
    for (const spelling of [name, name.toUpperCase().split('').join('_- ')]) {
        const expected = env.resolve('match_str2clr')(env.services.literal(spelling), 1);
        assert.equal(namedMapColor(spelling)?.cIndex, expected, spelling);
    }
}
const unmarked = captureMapDescriptions(env);
assert.throws(()=>setMapDescription(env,{x:2,y:3,text:'First landmark',color:'red\0extra'}),/Invalid map color/);
setMapDescription(env,{x:2,y:3,text:'First landmark'});
assert.equal(getMapDescription(env,82,2),undefined);
assert.equal(getMapDescription(env,-78,4),undefined);
const activeLevel = record.game.manifest.currentLevel;
const inactive = new Map([[242,{position:[2,3],text:'Other level'}]]);
env.landmarks.levels.set('level:2',inactive);
const marked = captureMapDescriptions(env);
unmarked();
assert.equal(getMapDescription(env,2,3),undefined);
setMapDescription(env,{x:2,y:3,text:'Alternate landmark'});
marked();
assert.equal(getMapDescription(env,2,3).text,'First landmark');
setMapDescription(env,{x:2,y:3,text:'Changed'},{replace:true});
assert.equal(env.landmarks.levels.get('level:2'),inactive);
const changed = captureMapDescriptions(env);
setMapDescription(env,{x:2,y:3,text:null},{replace:true});
assert.equal(getMapDescription(env,2,3),undefined);
marked();
forgetMapDescriptions(env,activeLevel);
assert.equal(env.landmarks.levels.get('level:2'),inactive);
setMapDescription(env,{x:4,y:5,text:'Replacement level'});
const replacementLevel=captureMapDescriptions(env);
assert.equal(getMapDescription(env,2,3),undefined);
changed();
assert.equal(getMapDescription(env,2,3).text,'Changed');
assert.equal(getMapDescription(env,4,5),undefined);
replacementLevel();
assert.equal(getMapDescription(env,4,5).text,'Replacement level');
marked();
assert.equal(getMapDescription(env,2,3).text,'First landmark');
unmarked();
assert.equal(getMapDescription(env,2,3),undefined);
const lua = (name,...args) => env.resolve('lua_'+name)(L,...args);
let invalidations = 0;
env.invalidateCommandRetry = () => { invalidations++; if (env.luaLookupUndo) env.luaLookupUndo.length=0; };
exportLivesnap(program,record.config);
assert.equal(invalidations,0,'exporting a settled game must preserve its Lua checkpoint');
const size = () => [lua('gettop'),lua('gc',3,0),lua('gc',4,0)];
const initial = size(), core = env.services.literal('nhcore'), key = env.services.literal('missing_lookup_key');
// The first position tip invokes nh.text, growing the VM stack and string storage.
{
    const start = captureCommand(program);
    // Redo interns a new copy of this key before restoring the tip.
    lua('getglobal',key);
    env.invoke('l_nhcore_call',4);
    assert.equal(invalidations,0);
    const after = size(), end = captureCommand(program);
    assert.notDeepEqual(after,initial);
    for (let i=0;i<3;i++) {
        assert.ok(start());
        assert.deepEqual(size(),initial);
        assert.ok(end());
        assert.deepEqual(size(),after);
    }
    assert.ok(start());
}
// Raw scalar reads push a value without allocating a new Lua object.
for (const [name,field,type] of [['math','pi',3],['math','maxinteger',3],['_VERSION',null,4]]) {
    const globalKey = env.services.literal(name), fieldKey = field && env.services.literal(field);
    const start = captureCommand(program);
    invalidations = 0;
    lua('getglobal',globalKey);
    if (field) lua('getfield',-1,fieldKey);
    assert.equal(lua('type',-1),type);
    assert.equal(invalidations,0,field ?? name);
    const end = captureCommand(program), after = size();
    assert.ok(start());
    assert.deepEqual(size(),initial);
    assert.ok(end());
    assert.deepEqual(size(),after);
    assert.equal(lua('type',-1),type);
    assert.ok(start());
    assert.deepEqual(size(),initial);
}
const before = captureCommand(program);
const editors = ['resumeMoreInput','resumeCountInput','resumeLineInput','resumePositionInput'];
for (const name of editors) env[name] = () => assert.fail('abandoned input handler');
assert.ok(before());
for (const name of editors) assert.equal(env[name], undefined, name);
for (let i=0;i<3;i++) {
    invalidations=0;
    lua('getglobal',core);
    assert.equal(lua('type',-1),5);
    lua('getfield',-1,key);
    assert.equal(lua('type',-1),0);
    assert.equal(size()[0],initial[0]+2);
    assert.equal(invalidations,0);
    assert.ok(before());
    assert.deepEqual(size(),initial);
}
lua('getglobal',core);
const middle = captureCommand(program);
lua('getfield',-1,key);
const futureSize = size(), future = captureCommand(program);
assert.ok(before());
assert.ok(middle());
assert.equal(lua('type',-1),5);
assert.ok(future());
assert.deepEqual(size(),futureSize);
// Any checkpoint can now reconstruct its prefix without advance preparation.
const delayed = captureCommand(program);
assert.ok(before());
assert.ok(delayed());
assert.deepEqual(size(),futureSize);
assert.ok(before());
assert.ok(future());
assert.ok(before());
assert.ok(delayed());
assert.deepEqual(size(),futureSize);
for (let i=0;i<2;i++) {
    assert.ok(before());
    assert.deepEqual(size(),initial);
    assert.ok(future());
    assert.deepEqual(size(),futureSize);
    assert.equal(lua('type',-2),5);
    assert.equal(lua('type',-1),0);
    assert.ok(middle());
    assert.ok(future());
}
assert.ok(before());
lua('getglobal',core);
assert.ok(future(), 'a repeated raw read can resume the retained future');
assert.deepEqual(size(),futureSize);
assert.ok(middle());
assert.equal(lua('type',-1),5);
assert.ok(before());
lua('getglobal',env.services.literal('different_missing_key'));
const branchSize = size();
assert.equal(future(),false);
assert.equal(lua('type',-1),0);
assert.deepEqual(size(),branchSize);
assert.ok(before());
lua('createtable',0,0);
lua('createtable',0,0);
lua('setmetatable',-2);
captureCommand(program);
invalidations=0;
lua('getfield',-1,key);
assert.equal(invalidations,1);

const fs=env.filesystem, fd=fs.open('/rng.log','a+');
const append=text=>{fs.write(fd,new TextEncoder().encode(text));program.stdio.hostError(text);};
const contents=()=>[fs.readFile('/rng.log'),program.stdio.captured(2)];
const io = program.stdio;
{
    const restore=captureCommand(program);
    const reader=fs.open('/rng.log','r');
    assert.equal(restore(),false);
    const other=fs.open('/rng.log','r');
    assert.equal(restore(true),false);
    assert.ok(fs.descriptors.has(reader) && fs.descriptors.has(other));
    fs.close(other);
    assert.ok(restore(true));
    assert.ok(!fs.descriptors.has(reader));
    const writer=fs.open('/rng.log','r+');
    assert.equal(restore(true),false);
    assert.ok(fs.descriptors.has(writer));
    fs.close(writer);
    assert.ok(restore());
}
{
    const file=fs.open('/rng.log','r+'), alias=fs.dup(file);
    const flags=io.descriptorFlags(file), stdout=io.descriptorFlags(1);
    assert.equal(flags & O_APPEND,0);
    const normal=captureCommand(program);
    io.addDescriptorFlags(alias,O_APPEND);
    io.addDescriptorFlags(1,O_APPEND);
    const appending=captureCommand(program);
    for(const [restore,extra] of [[normal,0],[appending,O_APPEND],[normal,0]]){
        assert.ok(restore());
        assert.equal(io.descriptorFlags(file),flags|extra);
        assert.equal(io.descriptorFlags(alias),flags|extra);
        assert.equal(io.descriptorFlags(1),stdout|extra);
        assert.equal(fs.descriptors.get(alias),fs.descriptors.get(file));
    }
    // Standard streams have a private FILE table and a separate closed descriptor set.
    assert.equal(io.ungetc(67,io.stdin),67);
    const open=captureCommand(program);
    assert.equal(io.fclose(io.stdin),0);
    const closed=captureCommand(program);
    for(let i=0;i<2;i++){
        assert.ok(open());
        assert.equal(io.fgetc(io.stdin),67);
        assert.ok(closed());
        assert.throws(()=>io.descriptorFlags(0),/EBADF/);
    }
    assert.ok(normal());
    fs.close(alias);
    fs.close(file);
}
assert.equal(io.ungetc(65, io.stdin), 65);
append('A');
const first=contents(), restoreFirst=captureCommand(program);
assert.equal(io.fgetc(io.stdin), 65);
assert.equal(io.ungetc(66, io.stdin), 66);
append('B');
const second=contents(), restoreSecond=captureCommand(program);
// Restore this checkpoint after a branch has written the same byte count.
const delayedOutput = captureCommand(program);
assert.ok(restoreFirst());
assert.equal(io.fgetc(io.stdin), 65);
assert.deepEqual(contents(),first);
append('X');
assert.ok(delayedOutput());
assert.deepEqual(contents(),second);
append('X');
assert.ok(restoreSecond());
assert.equal(io.fgetc(io.stdin), 66);
assert.deepEqual(contents(),second);
const marker = new TextEncoder().encode('X');
fs.write(fd,marker,0,marker.length,0);
assert.ok(restoreSecond());
assert.equal(io.fgetc(io.stdin), 66);
assert.deepEqual(contents(),second);
append('C');
assert.ok(contents().every(bytes=>new TextDecoder().decode(bytes).endsWith('ABC')));
fs.close(fd);
console.log('Verified Lua stack and allocation rollback, metatable fallback, and exact RNG and stdio restoration in both directions.');

const wishes = Array.from({length:20}, (_,i) => 'test wish ' + (10+i));
record.game.parts.global.history.wishHistory = wishes;
record.game.parts.global.history.lastCannibalismCheckMove = record.game.parts.global.time.moves;
record.game.parts.global.commandContext.lastShopkeeperPickComplaintMove = record.game.parts.global.time.moves;
const wished = launch(()=>32).program;
restoreLivesnap(wished,validateLivesnap(record),record);
const wizard = wished.environment;
// Undo can release the first rectangle allocation made after importing.
const pool = wizard.state('rect');
const originalPool = {...pool};
const beforeLevel = captureCommand(wished);
wizard.invoke('init_rect');
assert.ok(pool.rect);
const allocatedPool = {...pool};
const afterLevel = captureCommand(wished);
assert.ok(beforeLevel());
assert.deepEqual(pool,originalPool);
assert.ok(afterLevel());
assert.deepEqual(pool,allocatedPool);
assert.ok(beforeLevel());
wizard.resolve('inside_shop')(4,5);
assert.equal(readContext(wizard).lastShopkeeperPickComplaintMove,record.game.parts.global.time.moves);
assert.equal(readHistory(wizard).lastCannibalismCheckMove,record.game.parts.global.time.moves);
assert.equal(eatContext(wizard.start('hero-hunger').environment).nativeNamespace.maybe_cannibal(enumIndex('monster','human'),0),0);
const addWish = text => wizard.resolve('wish_history_add')(wizard.services.literal(text));
const history = () => readHistory(wizard).wishHistory;
assert.deepEqual(history(),wishes);
const beforeWish = captureCommand(wished);
addWish('TEST WISH 11 with suffix');
assert.deepEqual(history(),wishes);
addWish('blessed leash');
assert.deepEqual(history(),[...wishes.slice(1),'blessed leash']);
const afterWish = captureCommand(wished);
const wishSlots = wizard.memory.commandPages.copies.at(-2);
captureCommand(wished);
assert.equal(wizard.memory.commandPages.copies.at(-2),wishSlots);
assert.ok(beforeWish());
assert.deepEqual(history(),wishes);
assert.ok(afterWish());
assert.deepEqual(history(),[...wishes.slice(1),'blessed leash']);
// A full wrap leaves the cursor unchanged. Every slot must still rewind.
const wrapped = Array.from({length:20}, (_,i) => 'wrapped wish ' + (100+i));
for (const text of wrapped) addWish(text);
assert.deepEqual(history(),wrapped);
const afterWrap = captureCommand(wished);
assert.notEqual(wizard.memory.commandPages.copies.at(-2),wishSlots);
assert.ok(afterWish());
assert.deepEqual(history(),[...wishes.slice(1),'blessed leash']);
assert.ok(afterWrap());
assert.deepEqual(history(),wrapped);
console.log('Verified imported wizard wish history, prefix deduplication, ring eviction, undo and redo.');

// Pinned getdir reduces each queued horizontal displacement to a unit step.
const globals=gameGlobals(env), hero=globals('u','struct you');
for (const [x,y] of [[4,0],[-3,6],[0,-8]]) {
    env.resolve('cmdq_add_dir')(0,x,y,0);
    assert.equal(env.resolve('getdir')(0),1);
    assert.deepEqual([hero.dx,hero.dy],[Math.sign(x),Math.sign(y)]);
}
const flags=globals('iflags','struct instance_flags');
for (const button of [1,2]) {
    flags.getdir_click=0;
    env.resolve('click_to_cmd')(hero.ux+1,hero.uy,button);
    assert.equal(flags.getdir_click,button);
    env.resolve('cmdq_clear')(0);
}


const freeSlot = env.resolve('get_wormno')();
const beforeWorm = captureCommand(program);
const species = env.requireGlobal('mons') + enumIndex('monster','long worm') * env.ctypes.size('struct permonst');
const worm = env.resolve('makemon')(species,0,0,0);
assert.ok(worm);
env.resolve('worm_move')(worm);
const segments = env.resolve('count_wsegs')(worm);
const growth = program.commandState.worms.growtimeValues[freeSlot];
assert.ok(growth > 0n);
const afterWorm = captureCommand(program);
assert.ok(beforeWorm());
assert.equal(env.resolve('get_wormno')(),freeSlot);
assert.equal(program.commandState.worms.growtimeValues[freeSlot],0n);
assert.ok(afterWorm());
assert.equal(env.resolve('count_wsegs')(worm),segments);
assert.equal(program.commandState.worms.growtimeValues[freeSlot],growth);
env.resolve('see_wsegs')(worm);

// Repeated restores must not share mutable queues or key maps with the saved point.
{
    const initial = captureCommand(program), repeat = nativeStateFor(env).repeatCommands;
    repeat.entries = [42];
    env.commandBindingChanges = new Map([[65,{command:1}]]);
    const prefs = env.customGlyphPreferences, hunger = env.savedMealHunger;
    const restore = captureCommand(program);
    for (let i = 0; i < 2; i++) {
        repeat.entries.push(43);
        env.commandBindingChanges.clear();
        env.customGlyphPreferences = [];
        env.savedMealHunger = 99;
        assert.ok(restore());
        assert.deepEqual(repeat.entries, [42]);
        assert.deepEqual([...env.commandBindingChanges], [[65,{command:1}]]);
        assert.equal(env.customGlyphPreferences, prefs);
        assert.equal(env.savedMealHunger, hunger);
    }
    assert.ok(initial());
}

// A message ring can change in the middle without changing its length or last entry.
{
    const history=nativeStateFor(env).toplHistory, initial=captureCommand(program);
    const original=history.moves.slice(), shared=env.memory.commandPages.copies.at(-1);
    assert.deepEqual(shared,original);
    captureCommand(program);
    assert.equal(env.memory.commandPages.copies.at(-1),shared);
    history.moves[1]='123';
    const edited=captureCommand(program);
    assert.notEqual(env.memory.commandPages.copies.at(-1),shared);
    history.moves.length=1;
    const shorter=captureCommand(program);
    for(let i=0;i<2;i++){
        assert.ok(edited());
        assert.equal(history.moves[1],'123');
        assert.ok(shorter());
        assert.deepEqual(history.moves,original.slice(0,1));
        assert.ok(initial());
        assert.deepEqual(history.moves,original);
    }
}
// A ring restored out of order can have unused slots before a later message.
{
    const {moves}=nativeStateFor(env).toplHistory, initial=captureCommand(program);
    const slot=moves.length;
    moves[slot+2]='999';
    const sparse=moves.slice(), restoreSparse=captureCommand(program);
    moves[slot]=undefined;
    const filled=moves.slice(), restoreFilled=captureCommand(program);
    for(const [restore,expected] of [[restoreSparse,sparse],[restoreFilled,filled],[restoreSparse,sparse]]){
        assert.ok(restore());
        assert.deepEqual(moves,expected);
    }
    assert.ok(initial());
}
// Equal lengths alone cannot identify a log after Undo and branching.
{
    const log=nativeStateFor(env).chronicle, start=captureCommand(program);
    const [entries,heads]=env.memory.commandPages.copies;
    captureCommand(program);
    assert.equal(env.memory.commandPages.copies[0],entries);
    assert.equal(env.memory.commandPages.copies[1],heads);
    const event=text=>({turn:1n,flags:1,text});
    log.push(event('first'));
    log.push(event('same text'));
    const first=captureCommand(program);
    assert.ok(start());
    log.push(event('second'),event('same text'));
    const second=captureCommand(program);
    for(const [restore,text] of [[first,'first'],[second,'second']]){
        assert.ok(restore());
        assert.deepEqual(log.slice(-2),[event(text),event('same text')]);
    }
    assert.ok(start());
    assert.deepEqual(log,entries);
}

// Restoring an earlier branch reinstalls that checkpoint's allocator journal.
const heap=env.memory, blockSize=65536, addr=heap.malloc(blockSize);
// A retained page must stay independent of later writes, including its edge bytes.
{
    const end=addr+blockSize;
    const prior=heap.HEAPU8.slice(addr,end), undo=captureCommand(program);
    const arena=env.transport.commandLiteralArena();
    const base=addr<arena.base?0:arena.base+arena.capacity;
    // Growth appends a span starting at the former heap end, which can be unaligned.
    let start=base;
    for(const span of heap.commandPages[base?'after':'before']){
        if(start+span.length>addr) break;
        start+=span.length;
    }
    const pageSize=384, edge=start+(Math.floor((addr-start)/pageSize)+1)*pageSize;
    const page=(at=edge)=>{
        let end=base;
        return heap.commandPages[base?'after':'before'].find(span=>(end+=span.length)>at);
    };
    const originalPage=page();
    for(const at of [addr,edge-1,edge,edge+1,end-1])heap.HEAPU8[at]^=255;
    const changed=heap.HEAPU8.slice(addr,end), redo=captureCommand(program);
    const tail=arena.base+arena.capacity;
    const spans=heap.commandPages.after;
    assert.equal([...spans].reduce((at,span)=>at+span.length,tail),heap.end);
    const extended=heap.malloc(Math.max(...heap.available.map(block=>block.capacity),0)+1024);
    assert.ok(extended>=tail);
    heap.HEAPU8[extended]=71;
    const grown=captureCommand(program);
    assert.equal(heap.commandPages.after.length,spans.length+1);
    assert.ok(redo());
    assert.equal(heap.HEAPU8[extended],0);
    assert.ok(grown());
    assert.equal(heap.HEAPU8[extended],71);
    assert.ok(redo());
    const changedPage=page();
    assert.notEqual(originalPage,changedPage);
    assert.ok(changedPage.length<=pageSize);
    assert.ok(page(edge-1).length<=pageSize);
    assert.notEqual(page(edge-1),changedPage);
    for(const [restore,expected,saved] of [[undo,prior,originalPage],[redo,changed,changedPage],[undo,prior,originalPage]]){
        assert.ok(restore());
        assert.deepEqual(heap.HEAPU8.slice(addr,end),expected);
        captureCommand(program);
        assert.ok(page()===saved, 'Reused the restored page');
    }
}
const originalBlock=heap.live.get(addr);
const original=captureCommand(program), originalSnapshot=heap.allocationLog.live;
const originalOrder=[...heap.live.keys()];
const originalBlocks=[...heap.live].map(([address,block])=>[address,block,block.size]);
// Each live allocation needs two saved slots. The block owns its address
// even when a replacement later occupies that same address.
assert.equal(originalSnapshot.reduce((n,part)=>n+part.length,0),2*heap.live.size);
assert.equal(originalBlock.address,addr);
const tracker=heap.allocationLog;
assert.equal(heap.realloc(addr,blockSize),addr);
heap.free(heap.malloc(16));
const unchanged=captureCommand(program);
assert.ok(heap.allocationLog===tracker);
assert.equal(heap.allocationLog.live,originalSnapshot);
assert.equal(heap.realloc(addr,blockSize-8),addr);
const shrunk=captureCommand(program);
heap.free(addr);
assert.equal(heap.malloc(blockSize),addr);
const replacement=heap.live.get(addr), replaced=captureCommand(program);
const replacementOrder=[...heap.live.keys()];
assert.notEqual(replacement,originalBlock);
assert.equal(replacement.address,addr);
assert.ok(shrunk());
assert.equal(heap.live.get(addr),originalBlock);
assert.equal(originalBlock.size,blockSize-8);
assert.ok(unchanged());
assert.deepEqual([...heap.live.keys()],originalOrder);
assert.equal(originalBlock.size,blockSize);
const branch=captureCommand(program);
assert.equal(heap.allocationLog.live,originalSnapshot);
assert.ok(replaced());
assert.equal(heap.live.get(addr),replacement);
assert.deepEqual([...heap.live.keys()],replacementOrder);
assert.ok(branch());
assert.equal(heap.live.get(addr),originalBlock);
assert.ok(original());
assert.deepEqual([...heap.live.keys()],originalOrder);
for (const [address,block,size] of originalBlocks) {
    assert.equal(heap.live.get(address),block);
    assert.equal(block.size,size);
}

// Repeated restores must never expose saved free ranges to split or coalescing writes.
{
    heap.free(addr);
    const released=captureCommand(program), ranges=heap.commandPages.free;
    assert.notEqual(ranges,heap.available);
    assert.ok(ranges.every((range,i)=>range===heap.available[i]));
    ranges.forEach(Object.freeze);
    const expected=structuredClone(heap.available);
    captureCommand(program);
    assert.ok(ranges.length);
    assert.equal(heap.commandPages.free,ranges);
    Object.freeze(ranges);
    const part=heap.malloc(blockSize/2), split=captureCommand(program);
    assert.notEqual(heap.commandPages.free,ranges);
    const remaining=structuredClone(heap.available);
    for(let i=0;i<2;i++){
        assert.ok(released());
        assert.deepEqual(heap.available,expected);
        assert.equal(heap.malloc(blockSize/2),part);
        assert.ok(split());
        assert.deepEqual(heap.available,remaining);
        heap.free(part);
        assert.deepEqual(heap.available,expected);
    }
    assert.ok(original());
}

// When more than a third of the new table is appended, the next capture
// can share those blocks. Each branch must recover its own prefix.
for (const growth of [Math.floor(originalOrder.length/2)+1, originalOrder.length+1]) {
    for (let i=0; i<growth; i++) assert.ok(heap.malloc(16));
    const large = captureCommand(program), futurePrefix = heap.allocationLog.live[0];
    assert.ok(futurePrefix !== originalSnapshot[0]);
    assert.ok(original());
    heap.malloc(16);
    captureCommand(program);
    assert.ok(heap.allocationLog.live[0] === originalSnapshot[0], 'Undo must restore the allocation prefix');
    assert.ok(large());
    assert.equal(heap.live.size, originalOrder.length + growth);
    heap.malloc(16);
    captureCommand(program);
    assert.ok(heap.allocationLog.live[0] === futurePrefix, 'Redo must restore the allocation prefix');
    assert.ok(original());
}

// Keep the common Map prefix, including after changing an original block
// between captures. A later suffix can use the same address at a new size.
{
    const table=heap.live, extra=heap.malloc(16), added=heap.live.get(extra);
    const appended=captureCommand(program);
    assert.ok(originalSnapshot[0].length && heap.allocationLog.live[0] === originalSnapshot[0]);
    heap.realloc(extra,8);
    const resized=captureCommand(program);
    heap.realloc(addr,blockSize-8);
    heap.malloc(16);
    for(const [restore,size] of [[appended,16],[resized,8],[original,0],[resized,8],[original,0]]){
        assert.ok(restore());
        assert.ok(heap.live===table, 'Shared prefix must survive suffix replacement');
        assert.equal(originalBlock.size,blockSize);
        assert.deepEqual([...table.keys()],size?[...originalOrder,extra]:originalOrder);
        if(size){
            assert.equal(table.get(extra),added);
            assert.equal(added.size,size);
        }
    }
}

// A restored rule must match its own expression even if another rule reused its address.
const setRule = (pattern, action) => writeOptions(env, {...record.game.parts.global.gameplayFlags,
    messageRules: [{pattern, action}]});
const matching = () => ['You walk.', 'The door opens.'].map(message =>
    env.resolve('msgtype_type')(env.services.literal(message), 0));
setRule('^You', 'hide');
const hiding = captureCommand(program);
setRule('^The', 'stop for acknowledgement');
const stopping = captureCommand(program);
assert.deepEqual(matching(), [0, 3]);
assert.ok(hiding());
assert.deepEqual(matching(), [2, 0]);
setRule('door', 'suppress repeats');
assert.deepEqual(matching(), [0, 1]);
assert.ok(stopping());
assert.deepEqual(matching(), [0, 3]);
assert.ok(hiding());
assert.deepEqual(matching(), [2, 0]);

// Enhanced1 writes the room floor through UTF-8. The adjacent hero uses the recorder.
{
    const enhanced = structuredClone(record);
    enhanced.game.parts.presentation.displayOptions.primarySymbolSet = 'Enhanced1';
    const saved = validateLivesnap(enhanced);
    const {program: original} = launch(()=>32), {program: copy} = launch(()=>32);
    restoreLivesnap(original,saved,enhanced);
    const cells = runtime => runtime.environment.memory.HEAPU8.subarray(runtime.terminal.global('nomux_buf'));
    const floor = (5*80+3)*4, hero = (6*80+3)*4;
    for (const offset of [floor,hero]) cells(original).set([72,5,0,0],offset);
    const snapshot=exportLivesnap(original,enhanced.config);
    const overrides=snapshot.game.parts.presentation.extensions['org.nethack.tty-map'].cells;
    assert.ok(overrides.some(c=>c.row===5 && c.col===3 && c.ch===72 && c.fg===5));
    assert.ok(!overrides.some(c=>c.row===6 && c.col===3));
    restoreLivesnap(copy,validateLivesnap(snapshot),snapshot);
    assert.deepEqual([...cells(copy).subarray(floor,floor+4)], [72,5,0,0]);
    assert.equal(cells(copy)[hero], '@'.charCodeAt(0));
}

// The worm's first two segments block the diagonal between their neighboring squares.
{
    const snapshot = structuredClone(record), level = snapshot.game.parts['level:1'];
    const monster = level.entities.monsters['monster:14'];
    Object.assign(monster, {species:'long worm',position:[6,5],wormState:{kind:'level worm',wormId:'worm:1'}});
    level.entities.worms = {'worm:1':{id:'worm:1',monster:{$ref:'#/entities/monsters/monster:14'},
        segments:[[4,6],[5,5],[6,5]],nextGrowthMove:'19'}};
    level.ordering.worms = ['worm:1'];
    const {program: game} = launch(()=>32);
    restoreLivesnap(game,validateLivesnap(snapshot),snapshot);
    const cross = game.environment.resolve('worm_cross');
    assert.equal(cross(4,5,5,6),1);
    assert.equal(cross(5,6,4,5),1);
    assert.equal(cross(4,5,4,6),0);
}

// A failed arrival is on the migration chain but still has MON_LIMBO.
for (const offMap of [0n,1n]) {
    const {program: original}=launch(()=>32);
    restoreLivesnap(original,validateLivesnap(record),record);
    const source=original.environment, mon=gameGlobals(source)('svl').level.monlist;
    mon.mstate|=offMap;
    source.resolve('m_into_limbo')(mon.address);
    const snapshot=exportLivesnap(original,record.config), g=snapshot.game.parts.global;
    const id='monster:'+mon.m_id;
    assert.deepEqual(g.ordering.migratingMonsters,[id]);
    assert.equal(g.entities.monsters[id].placement,'limbo');
    for(const change of [{track:[[2,1]]},{believedHeroPosition:[5,1]}]){
        const bad=structuredClone(snapshot);
        Object.assign(bad.game.parts.global.entities.monsters[id],change);
        assert.throws(()=>restoreLivesnap(launch(()=>32).program,validateLivesnap(bad),bad),/migration track or hero position/);
    }
    // A limbo monster can also be retained in the level processing list.
    const local=structuredClone(snapshot), parts=local.game.parts, level=parts['level:1'];
    level.entities.monsters[id]=parts.global.entities.monsters[id];
    level.ordering.monsters.unshift(id);
    delete parts.global.entities.monsters;
    delete parts.global.ordering.migratingMonsters;
    const {program: staged}=launch(()=>32);
    restoreLivesnap(staged,validateLivesnap(local),local);
    assert.deepEqual(exportLivesnap(staged,record.config).game.parts['level:1'].entities.monsters[id],g.entities.monsters[id]);
    const {program: copy}=launch(()=>32);
    restoreLivesnap(copy,validateLivesnap(snapshot),snapshot);
    assert.notEqual(copy.environment.globals.gm,source.globals.gm);
    assert.notEqual(copy.environment.globals.u,source.globals.u);
    assert.equal(gameGlobals(copy.environment)('gm').migrating_mons.mstate,12n|offMap);
    assert.deepEqual(exportLivesnap(copy,record.config),snapshot);
    for(const game of [original,copy]) game.environment.resolve('losedogs')();
    const arrived=exportLivesnap(original,record.config);
    assert.equal(arrived.game.parts['level:1'].entities.monsters[id].placement,'floor');
    assert.deepEqual(exportLivesnap(copy,record.config),arrived);
}

// An Undo restart shares only pointer-free glyph names. A native lookup or insertion detaches.
{
    const memo = {};
    for (let i = 0; i < 2; i++) {
        const {program: game} = launch(()=>32);
        restoreLivesnap(game,validateLivesnap(record),record);
        const runtime = game.environment, glyphs = runtime.enableGlyphs();
        runtime.startupGlyphMemo = () => memo;
        const fill = runtime.resolve('fill_glyphid_cache'), free = runtime.resolve('free_glyphid_cache');
        const cache = glyphs.services.glyphCache;
        fill();
        assert.equal(cache.entries, memo.entries);
        assert.equal(cache.byGlyph, memo.byGlyph);
        const [number, slot] = memo.byGlyph.entries().next().value;
        const first = glyphs.call('find_glyphid_in_cache_by_glyphnum', number);
        assert.notEqual(cache.entries, memo.entries);
        assert.equal(memo.entries[slot].pointer, 0);
        free();
        assert.ok(!runtime.memory.live.has(Number(first)));
        for (const insert of [false, true]) {
            fill();
            assert.equal(cache.entries, memo.entries);
            if (insert) {
                glyphs.call('add_glyph_to_cache', 55555, runtime.services.literal('G_test_entry'));
                assert.ok(cache.byGlyph.has(55555));
                assert.ok(!memo.byGlyph.has(55555));
            }
            const ptr = glyphs.call('find_glyphid_in_cache_by_glyphnum', number);
            assert.equal(runtime.memory.readString(ptr), memo.entries[slot].original);
            assert.equal(memo.entries[slot].pointer, 0);
            fill();
            assert.equal(glyphs.call('find_glyphid_in_cache_by_glyphnum', number), ptr);
            assert.equal(cache.byGlyph.has(55555), insert);
            assert.ok(runtime.memory.live.has(Number(ptr)));
            free();
            assert.ok(!runtime.memory.live.has(Number(ptr)));
            assert.equal(cache.byGlyph.size, 0);
            assert.equal(memo.byGlyph.get(number), slot);
        }
        // A partly populated table can already own a native string before fill.
        const other = {};
        runtime.startupGlyphMemo = () => other;
        glyphs.call('init_glyph_cache');
        glyphs.call('add_glyph_to_cache', 55555, runtime.services.literal('G_test_entry'));
        const privateName = glyphs.call('find_glyphid_in_cache_by_glyphnum', 55555);
        assert.ok(runtime.memory.live.has(Number(privateName)));
        fill();
        assert.equal(other.entries, undefined);
        free();
        assert.ok(!runtime.memory.live.has(Number(privateName)));
    }
}

// Undo can reuse the same address for a different reason the hero cannot move.
{
    const saved = structuredClone(record), {program: game} = launch(()=>32);
    saved.game.parts.presentation.displayOptions.statusConditions = ['busy','paralyzed','unconscious'];
    restoreLivesnap(game,validateLivesnap(saved),saved);
    const runtime = game.environment, G = gameGlobals(runtime), restore = captureCommand(game);
    const rows=conditionRows(runtime,layouts.botl);
    assert.deepEqual(rows.map(row=>runtime.memory.readString(row.useroption)),
        defs.displayOptionsPresentation.properties.statusConditions.items.enum);
    const status = runtime.requireGlobal('nomux_buf') + 23*80*4;
    let address;
    for (const [group, field, reason, label] of [
        ['gm','multi_reason','paralyzed','Parlyz'],
        ['gm','multi_reason','disrobing','Busy'],
        ['gm','multi_reason','frozen','Parlyz'],
        ['gn','nomovemsg','You regain consciousness.','Out'],
        ['gn','nomovemsg','You finish dressing up.','Busy'],
        ['gn','nomovemsg','You are conscious again.','Out']
    ]) {
        assert.ok(restore());
        const at = runtime.memory.cstring(reason);
        address ??= at;
        assert.equal(at, address);
        G('gm').multi = -4;
        G(group)[field] = at;
        runtime.resolve('bot')();
        const row = Array.from({length:80}, (_,i)=>String.fromCharCode(runtime.memory.HEAPU8[status+4*i])).join('');
        assert.ok(row.includes(label), row);
    }
}
