import {createNativeDescriptorViews} from '../js/nethack/native/descriptor-state.js';
import measured from '../js/nethack/records.json' with {type:'json'};
import supplemental from '../js/nethack/supplemental-record-layouts.json' with {type:'json'};
import assert from 'node:assert/strict';
import {createStandaloneEnvironment} from '../js/nethack/environment.js';
import {createNativeRecordViews} from '../js/nethack/native/record-views.js';
import {createRecordViews} from '../js/c-runtime/record-views.js';
import {fieldAliases} from '../js/nethack/declarations.js';
import {nativeStateFor} from '../js/nethack/native/state-bridge.js';
const env=createStandaloneEnvironment(),{memory,ctypes}=env;
const native=createNativeRecordViews(env),legacy=createRecordViews(env,fieldAliases),owner=nativeStateFor(env);
assert.equal(createNativeRecordViews(env),native,'all game adapters use one complete native record owner');
{
 const rm=ctypes.record('struct rm'),at=memory.calloc(1,rm.size),tile=native.record('struct rm',at);
 tile.typ=15;
 const view=createNativeDescriptorViews({
  owner,schemas:{rm:{ctype:'struct rm',fields:[{name:'typ',d:{t:'i8'}}]}},records:{rm},addr:Number,
  memory:()=>memory.view,decorate(name,obj){Object.defineProperty(obj,'lateTerrain',{get(){return this.typ}})}
 });
 assert.equal(native.record('struct rm',at),tile);
 assert.equal(view('rm',at),tile);
 assert.equal(tile.lateTerrain,15);
 tile.typ=12;
 assert.equal(view('rm',at).lateTerrain,12);
}
let checks=0,fields=0;
const types=process.env.NATIVE_RECORD_VIEW_ALL_TYPES==='1'?Object.keys({...measured.records,...supplemental.records}):['struct monst','struct you','struct prop','struct permonst','struct obj','struct rm','struct instance_globals_saved_c','struct window_procs'];
for(const type of types){
 const row=ctypes.record(type),at=memory.calloc(1,row.size),a=native.record(type,at),b=legacy.record(type,at);
 assert.equal(native.record(type,at),a);
 if(owner.sharedTypes.has(type))assert.equal(owner.records.get(type+':'+at),a);
 for(const[name,field]of Object.entries(row.fields)){
  const scalar=ctypes.canonical(field.ctype.replace(new RegExp('\\s+'+name+'$'),''));
  if(field.record||scalar.includes('[')||(!field.bits&&!scalar.includes('*')&&!/^(?:unsigned |signed )?(?:char|short|int|long|long long|float|double)$/.test(scalar)&&!scalar.startsWith('enum ')))continue;
  fields++;
  for(const value of [0,-0,-1,65537,4294967297,2n**80n+1n,'17',undefined,NaN,Infinity,1.5]){
   memory.HEAPU8.fill(0xa5,at,at+row.size);const initial=memory.readBytes(at,row.size);
   let expectedError,actualError;
   try{b[name]=value;}catch(e){expectedError=e.constructor;}
   const expected=memory.readBytes(at,row.size);memory.HEAPU8.set(initial,at);
   try{a[name]=value;}catch(e){actualError=e.constructor;}
   assert.equal(actualError,expectedError,type+'.'+name+' '+String(value)+' coercion');
   assert.deepEqual(memory.readBytes(at,row.size),expected,type+'.'+name+' '+String(value)+' bytes');checks++;
   if(!actualError&&!scalar.includes('*')){assert.equal(a[name],b[name],type+'.'+name+' read');checks++;}
  }
 }
 memory.HEAPU8.fill(0,at,at+row.size);
}
const monAt=memory.calloc(1,ctypes.size('struct monst')),monster=native.record('struct monst',monAt);
const artifactAt=memory.calloc(1,ctypes.size('struct artifact')),artifact=native.record('struct artifact',artifactAt);
artifact.attk.aatyp=3;artifact.defn=artifact.attk;assert.equal(artifact.defn.aatyp,3);assert.equal(legacy.record('struct artifact',artifactAt).attk.aatyp,3);
monster.nmon=monster;assert.equal(monster.nmon,monster);
assert.equal([...monster.mtrack].length,monster.mtrack.length);
for(const point of monster.mtrack){point.x=1;point.y=2;}
for(let i=0;i<monster.mtrack.length;i++){assert.equal(monster.mtrack[i].x,1);assert.equal(monster.mtrack[i].y,2);}
const propAt=memory.calloc(69,ctypes.size('struct prop')),props=native.array('struct prop',propAt,69);
assert.equal(props,native.array('struct prop',propAt,69));assert.equal(props[1],native.record('struct prop',propAt+ctypes.size('struct prop')));
assert.equal(props[69].address,propAt+69*ctypes.size('struct prop'));assert.throws(()=>props[70],RangeError);
props[1].intrinsic=123n;props[2]=props[1];props[1].intrinsic=456n;assert.equal(props[2].intrinsic,123n);
const intsAt=memory.calloc(4,4),ints=native.array('int',intsAt,4);ints[1]=4294967297;assert.equal(ints[1],1);assert.equal(ints['01'],1);
assert.throws(()=>ints[4],RangeError);assert.throws(()=>native.array('int',0,4)[0],RangeError);
const before=memory.buffer,firstGrowthBytes=before.byteLength;assert.equal(memory.grow(before.byteLength+1),true);assert.ok(memory.buffer.byteLength>firstGrowthBytes);assert.equal(memory.buffer===before,memory.stableBuffer);
assert.equal(props[1].intrinsic,456n);monster.mhp=42;assert.equal(legacy.record('struct monst',monAt).mhp,42);
assert.equal(native.advance(props[1],1),props[2]);
const pairAt=memory.calloc(2,ctypes.size('struct monst')),left=native.record('struct monst',pairAt),right=native.record('struct monst',pairAt+ctypes.size('struct monst'));
function sharedAccessor(a,b,field){
    const proto=Object.getPrototypeOf(a);
    assert.equal(proto,Object.getPrototypeOf(b));
    assert.ok(!Object.hasOwn(a,field) && !Object.hasOwn(b,field),field+' must not shadow the shared accessor');
    const descriptor=Object.getOwnPropertyDescriptor(proto,field);
    assert.ok(descriptor?.enumerable,field+' is enumerable on the record prototype');
    assert.equal(typeof descriptor.get,'function');
    assert.equal(typeof descriptor.set,'function');
    return descriptor;
}
for(const field of ['mx','my','m_lev','mcan','mpeaceful','data','misc_worn_check','mstrategy'])
    sharedAccessor(left,right,field);
assert.equal(left[Symbol.toPrimitive],right[Symbol.toPrimitive],'native address coercion shares its method');
left.mhp=17;right.mhp=29;assert.equal(left.mhp,17);assert.equal(right.mhp,29);
const oldAddress=left.address;try{left.address=right.address;left.mhp=18;assert.equal(right.mhp,29);assert.equal(memory.view.getInt32(ctypes.fieldAddress('struct monst',oldAddress,'mhp'),true),18,'public address metadata never rebinds native storage');}finally{left.address=oldAddress;}
assert.equal(sharedAccessor(left,right,'mhp').get.call(right),29,'a shared accessor reads its native receiver');
const coordAt=memory.calloc(1,ctypes.size('struct nhcoord')+1)+1,unaligned=native.record('struct nhcoord',coordAt);unaligned.x=-123;unaligned.y=321;assert.equal(memory.view.getInt16(coordAt,true),-123);assert.equal(unaligned.y,321);
const cellAt=memory.calloc(2,ctypes.size('struct rm')),cellA=native.record('struct rm',cellAt),cellB=native.record('struct rm',cellAt+ctypes.size('struct rm'));
sharedAccessor(cellA,cellB,'lit');cellA.lit=1;cellB.lit=0;assert.equal(cellA.lit,1);
const previousBytes=memory.buffer.byteLength;memory.grow(previousBytes+1);left.mhp=19;assert.equal(memory.view.getInt32(ctypes.fieldAddress('struct monst',left.address,'mhp'),true),19);assert.equal(unaligned.y,321);assert.equal(cellA.lit,1);
// Shared accessors must read each receiver’s own pointers, aggregates and integers.
left.nmon=right;right.nmon=left;assert.equal(left.nmon,right);assert.equal(right.nmon,left);
left.nmon=0;assert.equal(left.nmon,0);left.nmon=right;assert.equal(left.nmon,right);
const allocated=native.allocate('struct monst',8);
assert.equal(allocated.nmon,0);assert.equal(allocated.mstrategy,0n);
assert.equal(memory.view.getBigUint64(allocated.address+ctypes.size('struct monst'),true),0n);
left.mstrategy=-1n;right.mstrategy=123n;assert.equal(left.mstrategy,2n**64n-1n);assert.equal(right.mstrategy,123n);
const strategy=ctypes.fieldAddress('struct monst',pairAt,'mstrategy');memory.view.setBigUint64(strategy,7n,true);assert.equal(left.mstrategy,7n);assert.equal(right.mstrategy,123n);
left.mtrack[0].x=11;right.mtrack[0].x=22;assert.equal(left.mtrack[0].x,11);assert.equal(right.mtrack[0].x,22);assert.notEqual(left.mtrack,right.mtrack);
sharedAccessor(left,right,'nmon');
sharedAccessor(left,right,'mtrack');
let late=0;owner.registerSchemas(new Map([['struct monst',p=>{if(p===right.address){late++;Object.defineProperty(right,'nativeLateProvider',{value:17,configurable:true});}}]]));assert.equal(left.nmon,right);assert.equal(right.nativeLateProvider,17);assert.ok(late>0,'pointer cache adopts late native providers');
const signedAt=memory.calloc(2,ctypes.size('struct prop')),signedA=native.record('struct prop',signedAt),signedB=native.record('struct prop',signedAt+ctypes.size('struct prop'));
signedA.intrinsic=-1n;signedB.intrinsic=2n**63n;assert.equal(signedA.intrinsic,-1n);assert.equal(signedB.intrinsic,-(2n**63n));memory.view.setUint32(ctypes.fieldAddress('struct prop',signedAt,'intrinsic'),7,true);assert.equal(signedA.intrinsic,-4294967289n);assert.equal(signedB.intrinsic,-(2n**63n));
const wideUnalignedAt=memory.calloc(1,ctypes.size('struct prop')+1)+1,wideUnaligned=native.record('struct prop',wideUnalignedAt);wideUnaligned.intrinsic=-123n;assert.equal(wideUnaligned.intrinsic,-123n);assert.equal(memory.view.getBigInt64(ctypes.fieldAddress('struct prop',wideUnalignedAt,'intrinsic'),true),-123n);
const second=createStandaloneEnvironment({resizable:false}),other=createNativeRecordViews(second),otherAt=second.memory.calloc(1,second.ctypes.size('struct monst'));
assert.notEqual(other.record('struct monst',otherAt),monster);
// A catalog's extension rows must be reachable through every spelling of
// its record type. A different view at the same address keeps its own bound.
{
    const game=createStandaloneEnvironment({extensionTypeCounts:{monster:4}});
    const views=createNativeRecordViews(game), stride=game.ctypes.size('struct permonst');
    const at=game.allocateGlobal('u',game.ctypes.size('you'));
    const hero=game.globals.u, seen=[];
    nativeStateFor(game).registerSchemas(new Map([['struct you',p=>seen.push(p)]]));
    assert.equal(game.globals.u,hero);
    assert.deepEqual(seen,[at]);
    assert.equal(views.record('struct you',at),hero);
    const base=game.allocateGlobal('monst.0',384*stride);
    const last=views.record('struct permonst',base+387*stride);
    for(const type of ['struct permonst','permonst','const struct permonst']){
        const table=views.table(type,base,stride,384), rows=views.array(type,base,384);
        assert.equal(table.length,388);
        assert.equal(table[387],last);
        assert.equal(rows.length,384);
        assert.equal(rows[387],last);
        assert.throws(()=>rows[389],RangeError);
    }
    assert.throws(()=>views.array('short',base,2)[2],RangeError);
}
// Fixed native tables and on-demand object projections refer to the same live rows.
for (const [type,field] of [['struct objclass','oc_name_idx'],['struct objdescr','oc_name']]) {
    for (const length of [3,32,33]) checkObjectRows(type,field,length);
}
function checkObjectRows(type,field,length) {
    const stride=ctypes.size(type), base=memory.calloc(length,stride);
    const rows=native.array(type,base,length), table=native.table(type,base,stride,length);
    assert.equal(native.table(type,base,stride,length),table);
    assert.notEqual(other.table(type,base,stride,length),table);
    assert.equal(native.table(type,base,stride,length,true).address,base);
    assert.equal(table.address,undefined);
    // Short record arrays have inline accessors; larger object tables project rows on demand.
    assert.equal(Object.hasOwn(rows,1),length <= 32);
    assert.equal(rows['01'],table[1]);
    assert.equal(Object.hasOwn(rows,1),length <= 32);
    rows[0][field]=16;
    rows[1]=rows[0];
    rows[0][field]=0;
    assert.equal(Number(table[1][field]),16);
    assert.equal([...rows][1],table[1]);
    assert.equal(rows[length].address,base+length*stride);
    assert.throws(()=>rows[length+1],RangeError);
    assert.throws(()=>{rows[length]=rows[0];},RangeError);
}
// Reading an existing row picks up schemas registered by a later adapter.
{
    const type='struct permonst',stride=ctypes.size(type),base=memory.calloc(2,stride);
    const table=native.table(type,base,stride,2,true),array=native.array(type,base,2);
    const first=table[0],second=array[1],seen=[];
    owner.registerSchemas(new Map([[type,at=>seen.push(at)]]));
    assert.equal(table[0],first);
    assert.equal(array[1],second);
    assert.deepEqual(seen,[base,base+stride]);
    assert.equal(array[0],first);
    assert.equal(table[1],second);
    assert.equal(seen.length,2);
}
// Embedded records must also pick up a provider registered after the first read.
{
    const hero=other.allocate('struct you'),level=hero.uz,seen=[];
    nativeStateFor(second).registerSchemas(new Map([['struct d_level',at=>seen.push(at)]]));
    assert.equal(hero.uz,level);
    assert.equal(hero.uz,level);
    assert.deepEqual(seen,[level.address]);
    assert.equal(other.record('struct d_level',level.address),level);
}
// A cached map column still resolves its cells against the live arena and current providers.
{
    const type='struct rm',stride=second.ctypes.size(type),base=second.memory.calloc(80*21,stride);
    const grid=other.value('struct rm[80][21]',base),column=grid[79],cell=column[20];
    const seen=[];
    nativeStateFor(second).registerSchemas(new Map([[type,at=>seen.push(at)]]));
    assert.ok(second.memory.grow(second.memory.buffer.byteLength+1));
    assert.equal(grid[79],column);
    assert.equal(grid[79][20],cell);
    assert.deepEqual(seen,[base+1679*stride]);
    cell.typ=7;
    assert.equal(grid[79][20].typ,7);
    assert.throws(()=>grid[79][22],RangeError);
    assert.throws(()=>grid[81],RangeError);
    const flat=other.array(type,base,1680);
    assert.equal(flat[1679],cell);
    assert.equal(flat[1680].address,base+1680*stride);
    assert.throws(()=>flat[1681],RangeError);
}
// Value conversion can replace the buffer before the field is written.
const wide=other.record('UValue',second.memory.calloc(1,second.ctypes.size('UValue')));
wide.u={valueOf(){assert.ok(second.memory.grow(second.memory.buffer.byteLength+1));return 42.25;}};
assert.equal(wide.u,42.25);
const monsters=other.table('struct monst',otherAt,second.ctypes.size('struct monst'),1);
const first=monsters[0], previousBuffer=second.memory.buffer;
first.mstrategy={valueOf(){second.memory.grow(previousBuffer.byteLength+1);return (1n<<63n)+42n;}};
assert.notEqual(second.memory.buffer,previousBuffer);
assert.equal(monsters[0],first);
assert.equal(first.mstrategy,(1n<<63n)+42n);
// BigInt stores narrow to the destination width for records and array elements.
first.mstrategy = -(1n << 80n) - 1n;
assert.equal(first.mstrategy, (1n << 64n) - 1n);
const longs = other.array('long', second.memory.calloc(2, 8), 2);
longs[0] = (1n << 80n) + (1n << 63n);
longs[1] = -1n;
assert.equal(longs[0], -(1n << 63n));
assert.equal(longs[1], -1n);
first.mstrategy = (1n << 63n) + 42n;
const high=second.ctypes.fieldAddress('struct monst',otherAt,'mstrategy')+4;
second.memory.view.setUint32(high,0,true);
assert.equal(first.mstrategy,42n);
console.log(JSON.stringify({passed:true,recordTypes:types.length,fields,checks,canonicalIdentity:true,aliases:true,narrowing:true,arrays:true,growth:true,isolation:true,sharedScalarAndBitAccessors:true,sharedPointerAggregateAndWideAccessors:true,projectionCacheIsolation:true,lateProviderRefresh:true,enumerablePrototypeFields:true,fixedStorageAddress:true,unalignedRecords:true}));
