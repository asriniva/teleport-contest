import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { importLivesnap } from '../phase2-adapter.mjs';
import { prepareRecorderLaunch } from '../js/standalone-recorder-adapter.js';
import { phase2RecordingProfile } from '../js/recording-profile.js';
import { DEFAULT_RECORDING_EPOCH } from '../js/wasm-replay-support.js';
import { objectTree, restoreStashTree } from '../js/nethack/livesnap-entities.js';
import { extensionObjectActions } from '../js/nethack/extension-objects.js';

// The wire format represents containment with IDs, so even this deep
// inventory is a flat document well below the 32 MiB limit.
const record=JSON.parse(readFileSync(new URL('../phase2/example/base.livesnap.json',import.meta.url)));
const {hero,identity,entities:{objects}}=record.game.parts.global;
const food=objects[hero.inventory.pop()];
function sack(...children){
    const id='object:'+identity.nextEntity;
    identity.nextEntity=identity.nextLightSource=String(Number(identity.nextEntity)+1);
    for(const child of children)
        child.placement={kind:'contained',container:{$ref:'#/entities/objects/'+id}};
    const row=objects[id]={...food,id,type:'sack',inventoryLetter:'',placement:{kind:'free'}};
    if(children.length)row.contents=children.map(item=>item.id);
    return row;
}
let nested=food;
for(let i=0;i<7500;i++)nested=sack(nested);
const first=sack(sack()),last=sack(),root=sack(first,nested,last);
root.placement={kind:'hero-inventory'};
root.inventoryLetter='d';
hero.inventory.push(root.id);
const {session,observation}=await importLivesnap(record);
try{
    let before,after,redraw;
    for(const keys of ['','\x12','\x1a','#redo\n','\x1a\x12']){
        let result;
        for(const key of keys)result=await session.step(key);
        const save=await session.exportLivesnap();
        assert.ok(isDeepStrictEqual(save.game.parts.global.entities.objects,objects),'container ownership '+keys);
        if(!keys)before=save;
        else if(keys==='\x12'){after=save;redraw=result;}
        else if(keys==='\x1a'){
            assert.deepEqual(result,observation);
            assert.ok(isDeepStrictEqual(save,before));
        }else{
            assert.deepEqual(result,redraw);
            if(keys.startsWith('\x1a'))after.game.parts.global.hero.conduct.reserved1++;
            assert.ok(isDeepStrictEqual(save,after));
        }
    }
}finally{await session.close();}

// Detached stash reconstruction must preserve sibling order and parent
// pointers. Its neighboring floor item is outside the tree.
const launch=await prepareRecorderLaunch(record.config,phase2RecordingProfile(record.config),DEFAULT_RECORDING_EPOCH);
const {program}=launch(()=>32),env=program.environment;
const box=restoreStashTree(env,objects,root), neighbor=restoreStashTree(env,objects,sack());
box.nobj=neighbor;
const order=[];
for(const [obj,parent] of objectTree(box)){
    const id='object:'+obj.o_id;
    order.push(id);
    if(parent){
        assert.equal(obj.v.v_ocontainer.address,parent.address);
        assert.equal(objects[id].placement.container.$ref,'#/entities/objects/object:'+parent.o_id);
    }
}
assert.deepEqual(order.slice(0,4),[root.id,first.id,first.contents[0],nested.id]);
assert.deepEqual(order.slice(-2),[food.id,last.id]);
assert.equal(order.length,7505);
const {findIn}=extensionObjectActions(env,env.globals,env.views);
assert.equal('object:'+findIn(box,Number(food.id.split(':')[1])).o_id,food.id);
assert.equal(findIn(box,neighbor.o_id).address,neighbor.address);
console.log('Nested inventory, Undo, Redo, branching, detached stash and extension search passed.');
