// Actual generated JS access paths, not only a native AST inventory.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const root=resolve(new URL('../../../',import.meta.url).pathname),sdk=resolve(process.env.EMSDK??root+'/.cache/emsdk');
const {parse}=await import(pathToFileURL(sdk+'/upstream/emscripten/node_modules/acorn/dist/acorn.mjs'));
const schema=JSON.parse(await readFile(root+'/nethack-c/wasm/tu-fragments/mkobj-schema.json','utf8'));
const tree=parse(await readFile(root+'/src/ported/mkobj.js','utf8'),{sourceType:'module',ecmaVersion:'latest'});
const allowed=new Set(['ptr','i8','u8','i16','u16','i32','u32','i64','u64','sizes','literal','field','cell','global','stackAlloc','stackSave','stackRestore','copyRecord','variadic','callProc','functionPointer','staticArray','staticData',...Object.keys(schema.data),...schema.globals.map(g=>g.name),...schema.enums,...Object.keys(schema.dependencies)]);
let count=0;const paths=new Set();
// Phase II host functions have no C field descriptor. Only direct calls are valid.
const host={extensionMonster:[1],restoringLevel:[0],builderInventoryMerge:[2]};
function walk(n,parent){if(!n||typeof n!=='object')return;if(n.type==='MemberExpression'&&n.object?.type==='Identifier'&&n.object.name==='C'){assert.equal(n.computed,false,'No unchecked dynamic C member lookup');const key=n.property.name;
 if(Object.hasOwn(host,key)){
  assert.equal(parent.type,'CallExpression',key);
  assert.equal(parent.callee,n,key);
  assert.ok(host[key].includes(parent.arguments.length),'Host arguments '+key);
 }else assert.ok(allowed.has(key),'Untyped C member '+key);}if(n.type==='CallExpression'&&n.callee?.object?.name==='C'&&n.callee?.property?.name==='field'){const [at,kind,field]=n.arguments;assert.equal(kind.type,'Literal');assert.equal(field.type,'Literal');assert.ok(schema.schema[kind.value]?.fields.some(f=>f.name===field.value),'Missing native field '+kind.value+'.'+field.value);paths.add(kind.value+'.'+field.value);count++;}for(const v of Object.values(n))if(Array.isArray(v))v.forEach(child=>walk(child,n));else if(v&&typeof v==='object')walk(v,n);}
walk(tree);assert.ok(paths.has('vptrs.v_nexthere')&&paths.has('any.a_obj')&&paths.has('icp.iprob')&&paths.has('icp.iclass'));
const support=await readFile(root+'/nethack-c/wasm/tu-fragments/mkobj-support.c','utf8');
for(const action of ['read','write','address']){const body=support.split('teleport_mkobj_'+action+'(')[1].split('default:abort();}}\n')[0];assert.ok(body,'Native helper exists '+action);}
console.log('MKOBJ actual JS paths guarded: '+count+' field accesses, '+paths.size+' unique typed fields; obj.v.v_nexthere/anything.a_obj/icp paths present; no raw C aliases');
