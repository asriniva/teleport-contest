import assert from 'node:assert/strict';
import {connectNativeAddressState} from '../js/nethack/native/address-state.js';
import {NativeStateBridge,nativeStateFor} from '../js/nethack/native/state-bridge.js';
// A cached address must see newly installed providers exactly once.
{
 const bridge=nativeStateFor({}),tile={typ:3},calls=[];
 bridge.records.set('struct rm:16',tile);
 const {accessor}=connectNativeAddressState({},{nativeOwner:bridge});
 const get=accessor({ctype:'rm'},{name:'typ',canonical:'char'});
 const late=accessor({ctype:'rm'},{name:'late',canonical:'char'});
 bridge.registerSchemas(new Map([['struct rm',at=>calls.push(at)]]));
 assert.equal(get(16),tile);
 assert.equal(late(16),undefined);
 bridge.registerSchemas(new Map([['struct rm',at=>{calls.push(at);tile.late=1;}]]));
 assert.equal(get(16).late,1);
 assert.equal(late(16),tile);
 assert.deepEqual(calls,[16,16]);
}
const owner=new NativeStateBridge();
let reads=0,writes=0,heap=2;
const object={};
Object.defineProperty(object,'hp',owner.field(()=>{reads++;return heap;},v=>{writes++;heap=v;},v=>Number(v)|0));
owner.enter();
assert.equal(object.hp,2);assert.equal(object.hp,2);assert.equal(reads,1);
object.hp=9;assert.equal(object.hp,9);assert.equal(heap,2);
assert.equal(owner.boundary(()=>{assert.equal(heap,9);heap=13;return 'ok';}),'ok');
assert.equal(object.hp,13);assert.equal(writes,1);
assert.throws(()=>owner.boundary(()=>{heap=17;throw new Error('unwind');}),/unwind/);
assert.equal(object.hp,17,'exception invalidates cached state');
object.hp=21;
owner.boundary(()=>{
 assert.equal(heap,21,'outer state published before reentry');
 owner.enter();object.hp=30;owner.leave();
 assert.equal(heap,30,'inner state published on exit');
 heap=31;
});
assert.equal(object.hp,31,'outer native references see reentrant mutation');
object.hp=0xffffffff;owner.leave();assert.equal(heap,-1,'assignment width is applied before publication');
heap=99;owner.enter();assert.equal(object.hp,99,'next turn sees raw legacy writes');owner.leave();
const identity={};let pointer=identity;const references={};
Object.defineProperty(references,'monster',owner.field(()=>pointer,v=>{pointer=v;}));
assert.equal(references.monster,identity);owner.boundary(()=>{});assert.equal(references.monster,identity);
// Backing-memory growth and arbitrary overlapping byte writes are observed on return.
let buffer=new ArrayBuffer(8);const value={};
Object.defineProperty(value,'count',owner.field(()=>new DataView(buffer).getInt32(0,true),v=>new DataView(buffer).setInt32(0,v,true),v=>v|0));
value.count=42;owner.boundary(()=>{const next=new ArrayBuffer(16);new Uint8Array(next).set(new Uint8Array(buffer));buffer=next;new DataView(buffer).setInt32(0,88,true);});
assert.equal(value.count,88);owner.leave();
// Different native projections can alias one physical global field while
// exposing different JS values. Their mutations share a version and last writer.
const aliases=new NativeStateBridge();let raw=10;
const numeric={},projected={};
Object.defineProperty(numeric,'value',aliases.field(()=>raw,v=>{raw=v;},Number,128));
Object.defineProperty(projected,'value',aliases.field(()=>({address:raw}),v=>{raw=v.address;},v=>({address:Number(v.address)}),128));
aliases.enter();assert.equal(numeric.value,10);assert.equal(projected.value.address,10);
numeric.value=20;assert.equal(projected.value.address,20);
projected.value={address:30};assert.equal(numeric.value,30);
numeric.value=40;projected.value={address:50};numeric.value=60;
aliases.flush();assert.equal(raw,60,'alternating alias writes publish the actual last mutation');
assert.equal(projected.value.address,60);assert.equal(projected.value,projected.value,'unchanged projected projected identity remains stable');
assert.throws(()=>{projected.value={get address(){throw Error('failed conversion');}};},/failed conversion/);
assert.equal(numeric.value,60,'rejected alias normalization retains the prior mutation');
aliases.boundary(()=>{raw=70;});assert.equal(projected.value.address,70);
aliases.leave();assert.equal(aliases.pendingAliases.size,0);
console.log('PASS native state publication, invalidation, reentry, exceptions, widths, identities, memory growth and differently represented field aliases');
