import {DataView as FixtureDataView} from './native-test-backend.mjs';
import './pure-js-probes/deny-wasm.mjs';
import {referenceLabelFor as fixtureReferenceLabelFor} from './native-test-backend.mjs';
const fixtureReferenceLabel=fixtureReferenceLabelFor("detect");
import {createProbe,createReference,loadFixture,fixtureImports} from './pure-js-fixtures/load.mjs';
import assert from './native-test-assert.mjs';
import {memoryCheckpoint,assertMemoryGrowth,referenceBackend} from './native-test-backend.mjs';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {withCEnvironment,C} from '../js/c-runtime/context.js';
import * as core from '../js/ported/detect.js';
import {createDetectEnvironment} from '../js/nethack/bindings/detect.js';
const dir=resolve(process.env.DETECT_PROBE_DIR??'.cache/tu-probes'),schema=JSON.parse(await readFile(new URL('../nethack-c/wasm/tu-fragments/detect-schema.json',import.meta.url),'utf8'));
const factory=async mode=>(await loadFixture("detect",pathToFileURL(resolve(dir,'detect-'+mode+'.mjs')).href)).default;
const rf=await factory('reference'),hf=await factory('hybrid'),reference=await referenceBackend('detect',rf)();
function text(m,p){p=Number(p);if(!p)return null;let e=p;while(m.HEAPU8[e])e++;return Buffer.from(m.HEAPU8.slice(p,e)).toString('utf8');}
function layout(m){const out={};for(let i=0;i<m._probe_layout_count();i++)out[text(m,m._probe_layout_name(i))]=Number(BigInt.asIntN(64,m._probe_layout_value(i)));return out;}
const L=layout(reference),envs=new WeakMap(),ops=Object.keys(schema.functionTypes),index=name=>{const i=ops.indexOf(name);if(i<0)throw Error(name);return i;};
// The standalone DETECT probe has no display owner. Read its hero through
// the production display accessors against the probe's own memory.
import {heroDisplayGlyph} from '../js/nethack/bindings/display.js';
import {installDirectDisplayFields} from '../js/nethack/bindings/display-direct.js';
function attachDisplay(e,services) {
 const display=Object.create(e);
 installDirectDisplayFields(display,()=>new FixtureDataView(services.heap().buffer),e.ptr);
 display.nativeNamespace=e;
 display.rn2_on_display_rng=n=>e.callProc(e.functionPointer('rn2_on_display_rng'),'int (int)',n);
 e.heroDisplayGlyph=()=>heroDisplayGlyph(display);
}
const runtime={detect(services,name,...args){let e=envs.get(services.moduleKey);if(!e){e=createDetectEnvironment(services,L,core);attachDisplay(e,services);envs.set(services.moduleKey,e);}const stack=services.stackSave();try{const v=withCEnvironment(e,e.nativeNamespace[name],...args.map(e.ptr));return schema.functionTypes[name].split('(')[0].includes('*')?BigInt(v??0):v;}finally{services.stackRestore(stack);}}};
const hybrid=await hf({nethackPorted:runtime}),modules=[reference,hybrid];
function manual(m){let next=0;const cache=new Map();const ptr=Number;return {moduleKey:m,heap:()=>m.HEAPU8,dataView:()=>new FixtureDataView(m.HEAPU8.buffer),global:i=>ptr(m._teleport_detect_global(i)),read:(k,a,f)=>m._teleport_detect_read(k,BigInt(a),f),write:(k,a,f,v)=>m._teleport_detect_write(k,BigInt(a),f,v),address:(k,a,f)=>ptr(m._teleport_detect_address(k,BigInt(a),f)),literal:s=>{if(cache.has(s))return cache.get(s);const at=ptr(m._teleport_detect_literal_storage())+next;next+=m.lengthBytesUTF8(s)+1;m.stringToUTF8(s,at,next);cache.set(s,at);return at;},stackAlloc:n=>ptr(m.stackAlloc(n)),stackSave:()=>m.stackSave(),stackRestore:v=>m.stackRestore(v)};}
const re=createDetectEnvironment(manual(reference),L,core);envs.set(reference,re);
hybrid._probe_reset();hybrid._probe_action(index('detecting'),0n,0n,0n,0n,0n);
const he=envs.get(hybrid),stacks=modules.map(m=>m._probe_stack());let comparisons=0,active='',called=new Set();
const both=(method,...args)=>modules.map(m=>m['_probe_'+method](...args));
const pool=(m,k,i=0)=>Number(m._probe_pool(k,i));
function field(m,at,kind,name,v){const f=envs.get(m).field(at,kind,name);if(v!==undefined)f.value=v;return f.value;}
function global(m,n){return envs.get(m)[n];}
function cell(m,at,t,v){const f=envs.get(m).cell(at,t);if(v!==undefined)f.value=v;return f.value;}
function set(path,v){for(const m of modules){const e=envs.get(m);let at=e[path[0]];for(let i=1;i<path.length;i++){const[k,n]=path[i].split('.');if(i===path.length-1)e.field(at,k,n).value=typeof v==='function'?v(m):v;else at=e.field(at,k,n).address;}}}
function typeSize(t){const a=/^(.*?)\[(\d+)\]$/.exec(t);return a?typeSize(a[1])*Number(a[2]):t.includes('*')?8:L['size:'+t]??({int:4,short:2,char:1,long:8,'unsigned int':4})[t];}
function normalize(m,p){p=Number(p);if(!p)return 0;for(const [k,size,count]of [[0,L['size:struct obj'],8],[1,L['size:struct monst'],4],[2,L['size:struct trap'],4],[3,L['size:struct d_level'],4],[4,L['size:struct nhcoord'],4],[5,4,8],[6,8,8],[7,L['size:struct found_things'],4],[8,1,4096],[9,L['size:struct obj'],32]]){const at=pool(m,k);if(p>=at&&p<at+size*count)return [k,p-at];}for(const g of schema.globals){const at=global(m,g.name),s=typeSize(g.canonical);if(s&&p>=at&&p<at+s)return [g.name,p-at];}return ['raw',p];}
function recordBytes(m,at,kind){const size=L['size:'+schema.schema[kind].ctype],out=Buffer.from(m.HEAPU8.slice(at,at+size)),pointers={};for(const f of schema.schema[kind].fields){if(!f.canonical.includes('*')||f.bit)continue;const e=envs.get(m).field(at,kind,f.name),addr=e.address,off=addr-at;if(off>=0&&off+8<=size){pointers[f.name]=normalize(m,e.value);out.fill(0,off,off+8);}}if(kind==='obj'){const off=Number(envs.get(m).field(at,'obj','v').address)-at;pointers['v.v_nexthere']=normalize(m,field(m,at+off,'vptrs','v_nexthere'));out.fill(0,off,off+8);}return {bytes:out.toString('hex'),pointers};}
function snapshot(m){const e=envs.get(m),out={};for(const [name,kind]of [['u','you'],['iflags','instance_flags'],['flags','flag'],['gs','instance_globals_s'],['gm','instance_globals_m'],['gn','instance_globals_n'],['ga','instance_globals_a']]){out[name]={};for(const f of schema.schema[kind].fields){if(f.canonical.includes('*')){if(['multi_reason','nomovemsg'].includes(f.name))out[name][f.name]=text(m,e.field(e[name],kind,f.name).value);else out[name][f.name]=normalize(m,e.field(e[name],kind,f.name).value);}else if(!f.canonical.startsWith('struct ')&&!f.canonical.includes('['))out[name][f.name]=e.field(e[name],kind,f.name).value.toString();}}const level=e.field(e.svl,'instance_globals_saved_l','level').address,locations=e.field(level,'dlevel_t','locations').address;out.map=Buffer.from(m.HEAPU8.slice(locations,locations+80*21*L['size:struct rm'])).toString('hex');out.dummytrap=recordBytes(m,Number(m._probe_dummytrap()),'trap');out.objects=Array.from({length:8},(_,i)=>recordBytes(m,pool(m,0,i),'obj'));out.captured=Array.from({length:m._probe_captured()},(_,i)=>recordBytes(m,pool(m,9,i),'obj'));out.monsters=Array.from({length:4},(_,i)=>recordBytes(m,pool(m,1,i),'monst'));out.traps=Array.from({length:4},(_,i)=>recordBytes(m,pool(m,2,i),'trap'));out.found=Buffer.from(m.HEAPU8.slice(pool(m,7),pool(m,7)+4*L['size:struct found_things'])).toString('hex');out.ints=Buffer.from(m.HEAPU8.slice(pool(m,5),pool(m,5)+32)).toString('hex');out.slots=Array.from({length:8},(_,i)=>normalize(m,cell(m,pool(m,6,i),'struct obj *')));return out;}
function compare(){assert.equal(text(hybrid,hybrid._probe_trace()),text(reference,reference._probe_trace()),active+' trace');comparisons++;assert.deepEqual(snapshot(hybrid),snapshot(reference),active+' state');comparisons++;modules.forEach((m,i)=>{assert.equal(m._probe_stack(),stacks[i],active+' stack');comparisons++;});assert.equal(C,undefined);}
function reset(){active='reset';both('reset');compare();}
function action(name,args=()=>[]){active=name;called.add(name);const v=modules.map(m=>{const a=typeof args==='function'?args(m):args;return m._probe_action(index(name),...a.map(BigInt),...Array(5-a.length).fill(0n));});if(['level_distance'].includes(name))assert.equal(text(hybrid,v[1]),text(reference,v[0]));else if(['o_in','o_material'].includes(name))assert.deepEqual(normalize(hybrid,v[1]),normalize(reference,v[0]));else assert.equal(v[1],v[0],name+' result');comparisons++;compare();return v;}
const option=(k,v)=>both('option',k,BigInt(v));
reset();
const K=Object.fromEntries(['D_NODOOR','D_BROKEN','D_ISOPEN','D_CLOSED','D_LOCKED','D_TRAPPED','W_NONDIGGABLE','W_NONPASSWALL','TER_MAP','TER_TRP','TER_OBJ','TER_MON','TER_FULL','ROOM','GLYPH_NOTHING','GLYPH_INVISIBLE','APPLE','OBJ_FREE','OBJ_FLOOR','OBJ_CONTAINED','OBJ_INVENT','BLINDFOLD','I_SPECIAL'].map((n,i)=>[n,Number(reference._probe_constant(i))]));
for(const flag of ['uinwater','uburied','uswallow']){reset();set(['u','you.'+flag],7);action('unconstrain_map');assert.equal(field(hybrid,he.u,'you',flag),0);action('reconstrain_map');}
action('map_redisplay');action('browse_map',m=>[5,pool(m,8)]);
for(const [i,row]of he.level_detects.entries()){assert.equal(text(hybrid,row.what),text(reference,reference._probe_level_what(i)));assert.deepEqual(normalize(hybrid,row.where),normalize(reference,reference._probe_level_where(i)));comparisons+=2;}
reset();action('map_monst',m=>[pool(m,1),1]);
reset();action('o_in',m=>[pool(m,0),L.FOOD_CLASS]);action('o_material',m=>[pool(m,0),0]);action('observe_recursively',m=>[pool(m,0)]);
reset();action('trapped_chest_at',[L.TRAPPED_CHEST,10,10]);action('trapped_door_at',[L.TRAPPED_DOOR,10,10]);action('check_map_spot',[10,10,L.FOOD_CLASS,0]);action('clear_stale_map',[L.FOOD_CLASS,0]);
reset();action('gold_detect',m=>[pool(m,0)]);action('food_detect',[0]);action('object_detect',[0,0]);action('monster_detect',[0,0]);action('trap_detect',[0]);action('furniture_detect');
reset();action('level_distance',m=>[pool(m,3)]);action('use_crystal_ball',m=>{cell(m,pool(m,6),'struct obj *',pool(m,0));return [pool(m,6)];});
reset();action('sense_trap',m=>[pool(m,2),10,10,0]);action('detect_obj_traps',m=>[pool(m,0),1,0,pool(m,7)]);action('display_trap_map',[0]);
reset();action('show_map_spot',[10,10,0]);action('do_mapping');action('do_vicinity_map',[0]);
reset();action('cvt_sdoor_to_door',m=>{const e=envs.get(m),lev=e.field(e.svl,'instance_globals_saved_l','level').address,at=e.field(lev,'dlevel_t','locations').address+(10*21+10)*L['size:struct rm'];field(m,at,'rm','typ',L.SDOOR);return[at];});action('foundone',[10,10,5]);action('findone',m=>[10,10,pool(m,7)]);action('openone',m=>[10,10,pool(m,5)]);action('findit');action('openit');
reset();for(const id of [0,1,2])action('detecting',m=>[m._probe_function(id)]);action('find_trap',m=>[pool(m,2)]);action('mfind0',m=>[pool(m,1),0]);action('dosearch0',[0]);action('dosearch');action('warnreveal');action('skip_premap_detect',[10,10]);action('premap_detect');action('reveal_terrain_getglyph',[10,10,0,0,0]);action('reveal_terrain',[0]);
function each(fn){for(const m of modules)fn(m,envs.get(m));}
function put(m,kind,index,values){const at=pool(m,{obj:0,monst:1,trap:2,d_level:3,nhcoord:4,found_things:7}[kind],index);for(const[k,v]of Object.entries(values))field(m,at,kind,k,typeof v==='function'?v(m):v);return at;}
function level(m){const e=envs.get(m);return e.field(e.svl,'instance_globals_saved_l','level').address;}
function spot(m,x,y,values={}){const e=envs.get(m),at=e.field(level(m),'dlevel_t','locations').address+(x*21+y)*L['size:struct rm'];for(const[k,v]of Object.entries(values))field(m,at,'rm',k,v);return at;}
function root(m,name,value){field(m,level(m),'dlevel_t',name,value);}
function pointerArray(m,name,x,y,value){const at=envs.get(m).field(level(m),'dlevel_t',name).address+(x*21+y)*8;cell(m,at,'void *',value);}
function prop(m,id,intrinsic=0n,extrinsic=0n){const e=envs.get(m),at=e.field(e.u,'you','uprops').address+id*L['size:struct prop'];field(m,at,'prop','intrinsic',intrinsic);field(m,at,'prop','extrinsic',extrinsic);return at;}
// Nested source containers, source nobj/nexthere aliases, class and material.
for(const target of [L.COIN_CLASS,L.FOOD_CLASS,L.ROCK_CLASS]){reset();each(m=>{put(m,'obj',0,{oclass:L.ROCK_CLASS,cobj:pool(m,0,1)});put(m,'obj',1,{oclass:L.ROCK_CLASS,nobj:pool(m,0,2)});put(m,'obj',2,{oclass:L.ROCK_CLASS,cobj:pool(m,0,3)});put(m,'obj',3,{oclass:target});});action('o_in',m=>[pool(m,0),target]);action('observe_recursively',m=>[pool(m,0)]);}
reset();each((m,e)=>{put(m,'obj',0,{otyp:L.CHEST,cobj:pool(m,0,1)});put(m,'obj',1,{otyp:L.GOLD_PIECE});field(m,e.objects+L.GOLD_PIECE*L['size:struct objclass'],'objclass','oc_material',L.GOLD);});action('o_material',m=>[pool(m,0),L.GOLD]);
// Canonical native permonst identity and persistent trap backing, not detached copies.
reset();each((m,e)=>put(m,'monst',0,{data:e.mons+L.PM_LONG_WORM*L['size:struct permonst'],mtame:-3,female:1}));action('map_monst',m=>[pool(m,1),1]);assert.ok(text(hybrid,hybrid._probe_trace()).includes('detect_wsegs:'));comparisons++;
reset();each(m=>{field(m,Number(m._probe_dummytrap()),'trap','tseen',1);field(m,Number(m._probe_dummytrap()),'trap','ntrap',pool(m,2,1));});action('sense_trap',[0,13,14,0]);each(m=>{assert.equal(field(m,Number(m._probe_dummytrap()),'trap','tseen'),1);assert.equal(field(m,Number(m._probe_dummytrap()),'trap','ntrap'),pool(m,2,1));});comparisons+=4;
reset();option(5,9007199254741017n);action('gold_detect',m=>[pool(m,0)]);
// Every native door bit pattern, secret-door candig and source flags aliases.
for(const typ of [L.DOOR,L.SDOOR,K.ROOM])for(const flags of [K.D_NODOOR,K.D_BROKEN,K.D_ISOPEN,K.D_CLOSED,K.D_LOCKED,K.D_TRAPPED|K.D_LOCKED,31]){reset();each(m=>spot(m,10,10,{typ,flags,candig:1}));option(6,L.GLYPH_CMAP_B_OFF+L.S_arrow_trap-L.S_grave+L.TRAPPED_DOOR-1);action('trapped_door_at',[L.TRAPPED_DOOR,10,10]);option(6,-1);if(typ===L.SDOOR)action('cvt_sdoor_to_door',m=>[spot(m,10,10)]);action('openone',m=>[10,10,pool(m,5)]);}
for(const flags of [0,K.W_NONDIGGABLE,K.W_NONPASSWALL,31]){reset();each(m=>spot(m,10,10,{typ:L.STONE,flags}));action('skip_premap_detect',[10,10]);}
// Box trap callbacks mutate location out-refs and live found counters.
for(const how of [0,1])for(const location of [[10,10],[11,12]]){reset();each((m,e)=>{put(m,'obj',0,{otyp:L.CHEST,otrapped:1,ox:location[0],oy:location[1]});const ft=e.field(pool(m,7),'found_things','ft_cc').address;field(m,ft,'nhcoord','x',location[0]);field(m,ft,'nhcoord','y',location[1]);});action('detect_obj_traps',m=>[pool(m,0),1,how,pool(m,7)]);assert.equal(field(hybrid,pool(hybrid,0),'obj','tknown'),1);comparisons++;}
reset();each((m,e)=>{put(m,'obj',0,{otyp:L.CHEST,otrapped:1});field(m,pool(m,7),'found_things','num_traps',255);const ft=e.field(pool(m,7),'found_things','ft_cc').address;field(m,ft,'nhcoord','x',10);field(m,ft,'nhcoord','y',10);});action('detect_obj_traps',m=>[pool(m,0),1,0,pool(m,7)]);assert.equal(field(hybrid,pool(hybrid,7),'found_things','num_traps'),0);comparisons++;
// Underlying object chain alias must retain the second object on a square.
reset();each((m,e)=>{put(m,'obj',0,{otyp:L.CHEST,olocked:1});put(m,'obj',1,{otyp:L.CHEST,olocked:1});field(m,e.field(pool(m,0),'obj','v').address,'vptrs','v_nexthere',pool(m,0,1));pointerArray(m,'objects',10,10,pool(m,0));});action('openone',m=>[10,10,pool(m,5)]);assert.equal(cell(hybrid,pool(hybrid,5),'int'),2);comparisons++;
// True coordinate pointer mutation and short-circuit trap callbacks.
reset();option(0,1);action('openone',m=>[10,10,pool(m,5)]);assert.ok(text(hybrid,hybrid._probe_trace()).includes('openbridge:11:12;'));comparisons++;
reset();each((m,e)=>field(m,e.gf,'instance_globals_f','ftrap',pool(m,2)));option(0,1);action('openone',m=>[10,10,pool(m,5)]);assert.ok(!text(hybrid,hybrid._probe_trace()).includes('falling:'));comparisons++;
reset();each((m,e)=>field(m,e.gf,'instance_globals_f','ftrap',pool(m,2)));action('openone',m=>[10,10,pool(m,5)]);assert.ok(text(hybrid,hybrid._probe_trace()).includes('falling:'));comparisons++;
// Source synthetic object assignments preserve every byte of the zeroobj seed.
reset();each((m,e)=>{put(m,'obj',1,{oclass:L.COIN_CLASS,otyp:L.GOLD_PIECE});put(m,'monst',0,{mx:12,my:10,minvent:pool(m,0,1)});root(m,'monlist',pool(m,1));});action('gold_detect',m=>[pool(m,0)]);assert.equal(hybrid._probe_captured(),1);comparisons++;
for(const cursed of [0,1]){reset();each((m,e)=>{put(m,'obj',0,{cursed});put(m,'monst',0,{mx:12,my:10,m_ap_type:L.M_AP_OBJECT,mappearance:L.GOLD_PIECE});root(m,'monlist',pool(m,1));field(m,e.objects+L.GOLD_PIECE*L['size:struct objclass'],'objclass','oc_class',L.COIN_CLASS);});action('object_detect',m=>[pool(m,0),L.COIN_CLASS]);}
for(const hallu of [0,1]){reset();each(m=>{if(hallu)prop(m,L.HALLUC,77n);put(m,'trap',0,{ttyp:L.BEAR_TRAP});});action('sense_trap',m=>[pool(m,2),10,10,1]);assert.equal(hybrid._probe_captured(),1);comparisons++;}
// Goto-owned crystal ball teardown clears the actual obj** slot on both paths.
for(const hallu of [0,1]){reset();each(m=>{put(m,'obj',0,{spe:-1});cell(m,pool(m,6),'struct obj *',pool(m,0));if(hallu)prop(m,L.HALLUC,1n);});option(2,'x'.charCodeAt(0));action('use_crystal_ball',m=>[pool(m,6)]);assert.equal(cell(hybrid,pool(hybrid,6),'struct obj *'),0);assert.ok(text(hybrid,hybrid._probe_trace()).includes('useup:100;'));comparisons+=2;}
// Original lazy Maybe_Half_Phys calls rnd exactly once on each selected branch.
for(const half of [0,1]){reset();option(1,4);each(m=>{put(m,'obj',0,{spe:3,cursed:1});cell(m,pool(m,6),'struct obj *',pool(m,0));if(half)prop(m,L.HALF_PHDAM,1n);});action('use_crystal_ball',m=>[pool(m,6)]);const tr=text(hybrid,hybrid._probe_trace());assert.equal(tr.split('rnd:30:').length-1,1);assert.ok(tr.includes('losehp:'+(half?3:5)+':'));comparisons+=2;}
for(const v of [0,1,2,3]){reset();option(1,v);each(m=>{put(m,'obj',0,{spe:3,cursed:1});cell(m,pool(m,6),'struct obj *',pool(m,0));});action('use_crystal_ball',m=>[pool(m,6)]);}
for(const ch of ['_','$','D','^','x',']']){reset();option(2,ch.charCodeAt(0));each(m=>{put(m,'obj',0,{spe:2});cell(m,pool(m,6),'struct obj *',pool(m,0));});action('use_crystal_ball',m=>[pool(m,6)]);}
// Live d_level table aliases, signed short and schar distance narrowing.
for(const d of [-150,-10,-1,0,1,2,15,140])for(const branch of [0,1]){reset();each(m=>put(m,'d_level',0,{dlevel:d,dnum:branch}));action('level_distance',m=>[pool(m,3)]);}
reset();each((m,e)=>{const topology=e.field(e.svd,'instance_globals_saved_d','dungeon_topology').address;const target=e.field(topology,'dgn_topology','d_oracle_level').address;field(m,target,'d_level','dlevel',-90);put(m,'obj',0,{spe:2});cell(m,pool(m,6),'struct obj *',pool(m,0));});option(2,'x'.charCodeAt(0));action('use_crystal_ball',m=>[pool(m,6)]);assert.ok(text(hybrid,hybrid._probe_trace()).includes('Delphi, far above.'));comparisons++;
// Display RNG identity differs from gameplay logging; bare rn2 stays unlogged.
reset();each(m=>prop(m,L.HALLUC,1n));action('map_monst',m=>[pool(m,1),0]);assert.ok(text(hybrid,hybrid._probe_trace()).includes('displayrng:'));assert.ok(!text(hybrid,hybrid._probe_trace()).includes('rng:detect.c'));comparisons+=2;
// Source find/open callbacks retain actual function-table identities and cells.
reset();each((m,e)=>{spot(m,9,9,{typ:L.SDOOR,flags:K.D_LOCKED});spot(m,9,10,{typ:L.SCORR});spot(m,10,11,{typ:L.DOOR,flags:K.D_LOCKED|K.D_TRAPPED});field(m,e.gf,'instance_globals_f','ftrap',pool(m,2));});action('findit');action('openit');
// rnl source sites and narrow door mutations run in explicit search.
for(const aflag of [0,1]){reset();each((m,e)=>{spot(m,9,9,{typ:L.SDOOR});spot(m,9,10,{typ:L.SCORR});put(m,'trap',0,{tx:11,ty:11});field(m,e.gf,'instance_globals_f','ftrap',pool(m,2));});action('dosearch0',[aflag]);assert.ok(text(hybrid,hybrid._probe_trace()).includes('rng:detect.c:2043:dosearch0;'));comparisons++;}
// Full rm copy/restore survives a helper changing current fields and padding.
reset();each((m,e)=>{spot(m,10,10,{typ:L.DOOR,flags:K.D_ISOPEN,seenv:17,candig:1,glyph:L.GLYPH_OBJ_OFF+K.APPLE});field(m,e.field(level(m),'dlevel_t','flags').address,'levelflags','hero_memory',1);const at=e.field(e.svl,'instance_globals_saved_l','lastseentyp').address+(10*21+10);cell(m,at,'signed char',1);});const beforeRm=modules.map(m=>Buffer.from(m.HEAPU8.slice(spot(m,10,10),spot(m,10,10)+L['size:struct rm'])).toString('hex'));action('reveal_terrain_getglyph',[10,10,0,K.GLYPH_NOTHING,0]);assert.ok(text(hybrid,hybrid._probe_trace()).includes('wallstate:10:10;'));comparisons++;modules.forEach((m,i)=>assert.equal(Buffer.from(m.HEAPU8.slice(spot(m,10,10),spot(m,10,10)+L['size:struct rm'])).toString('hex'),beforeRm[i]));comparisons+=2;
// Saved 64-bit detection status and live callback memory after heap growth.
reset();const wideStatus=9007199254741013n;each(m=>prop(m,L.DETECT_MONSTERS,0n,wideStatus));action('do_vicinity_map',[0]);each((m,e)=>assert.equal(field(m,e.field(e.u,'you','uprops').address+L.DETECT_MONSTERS*L['size:struct prop'],'prop','extrinsic'),wideStatus));comparisons+=2;
reset();option(3,1);option(4,1);const memories=modules.map(memoryCheckpoint);action('browse_map',m=>[K.TER_OBJ,pool(m,8)]);modules.forEach((m,i)=>assertMemoryGrowth(m,memories[i]));comparisons+=2;
// Typed pointer normalization never rewrites arbitrary matching scalar bytes.
reset();each(m=>field(m,pool(m,0),'obj','quan',BigInt(pool(reference,0,1))+(m===hybrid?1n:0n)));assert.notDeepEqual(recordBytes(hybrid,pool(hybrid,0),'obj').bytes,recordBytes(reference,pool(reference,0),'obj').bytes);comparisons++;reset();
const savedStack=hybrid._probe_stack(),oldgetpos=he.getpos;he.getpos=()=>{throw Error('fixture getpos throw');};try{assert.throws(()=>withCEnvironment(he,core.browse_map,K.TER_OBJ,pool(hybrid,8)),/fixture getpos throw/);}finally{delete he.getpos;}assert.equal(C,undefined);assert.equal(hybrid._probe_stack(),savedStack);comparisons+=2;
const hybrid2=await hf({nethackPorted:runtime});hybrid2._probe_reset();hybrid2._probe_action(index('detecting'),0n,0n,0n,0n,0n);const he2=envs.get(hybrid2);assert.notEqual(he,he2);assert.notEqual(he.level_detects,he2.level_detects);he2.field(he2.dummytrap,'trap','ttyp').value=L.TRAPPED_DOOR;assert.notEqual(he2.field(he2.dummytrap,'trap','ttyp').value,he.field(he.dummytrap,'trap','ttyp').value);comparisons+=3;

assert.equal(called.size,42);console.log('DETECT '+comparisons+' comparisons, '+called.size+'/42 directly selected; '+fixtureReferenceLabel+' controlled dependencies; native/public pending for this first pass');
