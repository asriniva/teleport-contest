import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createStandaloneEnvironment} from '../js/nethack/environment.js';
import {C,withCEnvironment,bindAddress} from '../js/c-runtime/context.js';
import {createJsRuntime,CPanic} from '../js/nethack/runtime.js';
import {connectNativeAddressState} from '../js/nethack/native/address-state.js';
import {nativeStateFor} from '../js/nethack/native/state-bridge.js';
// Retained runtime dependencies must work from a native closure with no C
// context, and must not borrow another game's active context.
// Portable address kernels capture their helpers before the first game starts.
// Enter a second owner from a read and verify that the next write uses the first.
{
 const kernel=bindAddress(context=>{
  const read=context.nativeFields.readers[0],write=context.nativeFields.writers[0];
  const scalar=context.readInt32At;
  return context.nativeAddressNamespaceReady({
   copy(at){write(at, read(at)+scalar(at));}
  },context);
 });
 const writes=[];
 function game(value,enter){
  return {value,readInt32At(at){return this.value+at;},nativeFields:{
   readers:[at=>{enter?.();return value*at;}],
   writers:[(at,n)=>writes.push([value,at,n])]
  }};
 }
 const second=game(2),first=game(1,()=>withCEnvironment(second,kernel.copy,4));
 withCEnvironment(first,kernel.copy,3);
 assert.deepEqual(writes,[[2,4,14],[1,3,7]]);
 assert.equal(C,undefined);
}
const runtime=createJsRuntime({initialBytes:1024,maximumBytes:2048});
const own=runtime.services.alloc(13);runtime.memory.bounds(own,16);
assert.equal(C,undefined);
const foreign={malloc(){throw Error('foreign allocator used');}};
withCEnvironment(foreign,()=>{
 const p=runtime.services.alloc(7);runtime.memory.bounds(p,8);
 assert.equal(C,foreign);
 assert.throws(()=>runtime.services.alloc(4096),CPanic);
 assert.equal(C,foreign,'failed retained dependency restores caller context');
});
assert.equal(C,undefined);
const L=JSON.parse(fs.readFileSync('js/wasm/tu-layouts.json'));
const env=createStandaloneEnvironment({initialBytes:1024,maximumBytes:128*1024*1024});
env.enableDecl(L.decl);env.enableDrawing(L.drawing);env.enableObjects(L.objects);env.enableMonst(L.monst);
const dungeon=env.enableAddressPort('dungeon',{only:['on_level']});
assert.ok(dungeon.services.nativeFieldPlans.length);
const config=env.enableConfiguration(L);
assert.equal(config.services.nativeFieldPlans,undefined);
// First field of the measured configuration error record is the line number.
const cfg=JSON.parse(fs.readFileSync('js/nethack/configuration-abi.json'));
const kind=Object.keys(cfg.schema.schema).indexOf('_config_error_errmsg');
const at=env.memory.calloc(1,cfg.records._config_error_errmsg.size);
config.services.write(kind,at,0,27n);
assert.equal(Number(config.services.read(kind,at,0)),27);
env.memory.free(at);
assert.equal(env.status().dungeon,'registered');
const entry=env.services.on_level.nativeEntry;
assert.equal(typeof entry,'function');assert.equal(entry.nativeDirect,true);
assert.equal(env.status().dungeon,'registered','native lookup must not initialize a module');
const a=env.memory.calloc(1,env.ctypes.size('struct d_level')),b=env.memory.calloc(1,env.ctypes.size('struct d_level'));
const field=(p,n,v)=>env.ctypes.setField('struct d_level',p,n,'short',v);
field(a,'dnum',1);field(a,'dlevel',2);field(b,'dnum',1);field(b,'dlevel',2);
const marker={nativeDispatchCaller:true};
const owner=nativeStateFor(env);
const level=p=>{const record={address:p};for(const key of ['dnum','dlevel']){const at=env.ctypes.fieldAddress('struct d_level',p,key);Object.defineProperty(record,key,owner.field(()=>env.memory.view.getInt16(at,true),v=>env.memory.view.setInt16(at,v,true),v=>Number(v)<<16>>16));}owner.records.set('struct d_level:'+p,record);return record;};
const levelA=level(a),levelB=level(b);
owner.enter();levelA.dnum=3;levelB.dnum=3;
assert.equal(env.ctypes.getField('struct d_level',a,'dnum','short'),owner.nativeArena?3:1);
withCEnvironment(marker,()=>{assert.equal(entry(a,b),1);assert.equal(C,marker,'native dispatch retains the caller context');});
assert.equal(owner.depth,1);
assert.equal(env.ctypes.getField('struct d_level',a,'dnum','short'),3,'first adapter construction publishes pending native state');
levelB.dnum=4;assert.equal(entry(a,b),0,'a later native call consumes a dirty canonical field');
assert.equal(env.ctypes.getField('struct d_level',b,'dnum','short'),owner.nativeArena?4:3,'nested native calls retain the current canonical state');
if(!owner.nativeArena)assert.ok(owner.dirty.size>0);levelB.dnum=3;owner.leave();
assert.equal(env.status().dungeon,'ready');assert.equal(C,undefined);
field(b,'dlevel',3);assert.equal(entry(a,b),0);assert.equal(env.services.on_level(a,b),0);
assert.equal(env.services.on_level.nativeEntry,entry);
const pointer=env.functionPointer('on_level','ipp');
assert.equal(env.functions.indirect(pointer,'ipp',a,b),0,'callback ABI still invokes the same native policy');
env.resolve('depth');assert.equal(typeof env.services.depth.nativeEntry,'function','deferred native functions expose their selected kernel');
assert.throws(()=>entry(0xfffffff8,b),RangeError);assert.equal(C,undefined);
const pickup=env.enableAddressPort('pickup',{only:[]}).services;
const kernel=Object.create(pickup);
connectNativeAddressState(kernel,pickup);
assert.equal(kernel.notifyPickup,undefined);
env.extensionPickup=(object,count)=>[object,count];
const original=kernel.notifyPickup;
assert.equal(kernel.notifyPickup,original);
assert.deepEqual(kernel.notifyPickup(17,2),[17,2]);
env.extensionPickup=()=>42;
assert.notEqual(kernel.notifyPickup,original);
assert.equal(kernel.notifyPickup(17,2),42);
delete env.extensionPickup;
assert.equal(kernel.notifyPickup,undefined);
console.log('PASS native direct/deferred lookup, lazy initialization, context isolation, callback ABI and exceptional cleanup');
