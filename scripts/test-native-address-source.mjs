import {addBuyUndoRedoCommands} from '../js/nethack/bindings/cmd.js';
import {addressSource, compiledPorts} from './address-source.mjs';
// Invert the lowering at AST level and compare every source policy node.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {withCEnvironment} from '../js/c-runtime/context.js';
import {member as portableMember} from '../js/nethack/native/member.js';
const {parse}=await import(process.argv[2]?pathToFileURL(process.argv[2]):'acorn');
const ports=JSON.parse(fs.readFileSync('js/nethack/address-ports.json')).ports;
ports.cmd={schema:addBuyUndoRedoCommands(JSON.parse(fs.readFileSync('js/nethack/command-abi.json')).schema)};
const selected = process.argv.slice(3);
for (const name of selected) assert.ok(Object.hasOwn(ports, name), 'Unknown address port ' + name);
const names = selected.length ? selected : Object.keys(ports);
const testField = {value:1, address:32};
withCEnvironment({field(pointer, kind, field) {
 assert.deepEqual([pointer,kind,field], [24,'obj','where']);
 return testField;
}}, () => {
 assert.equal(portableMember(24, 'obj.where').address, 32);
 portableMember(24, 'obj.where').value = 2;
 assert.equal(testField.value, 2);
});
const identifier=name=>({type:'Identifier',name});
const literal=value=>({type:'Literal',value});
const member=(object,property)=>({type:'MemberExpression',object,property:identifier(property),computed:false,optional:false});
const call=(callee,args)=>({type:'CallExpression',callee,arguments:args,optional:false});
const scalarCells=[
 ['char','Int8'],['signed char','Int8'],['unsigned char','Uint8'],['short','Int16'],['unsigned short','Uint16'],
 ['int','Int32'],['unsigned int','Uint32'],['unsigned','Uint32'],['long','BigInt64'],
 ['unsigned long','BigUint64'],['long long','BigInt64'],['unsigned long long','BigUint64'],
];
function clean(v){if(Array.isArray(v))return v.map(clean);if(!v||typeof v!=='object')return v;return Object.fromEntries(Object.entries(v).filter(([k])=>!['start','end','raw'].includes(k)).map(([k,x])=>[k,clean(x)]));}
let functions=0,operations=0,nativeValueAllocations=0,nativeRngCallers=0,cellOperations=0;
for(const name of names){
 const {schema} = ports[name];
 if(compiledPorts.has(name)){
  const {default:runtime,...original}=await import(pathToFileURL(addressSource(name)));
  assert.deepEqual(Object.keys(runtime),Object.keys(original),name+' public members');
  for(const [key,value] of Object.entries(original)){
   if(typeof value==='function'){
    assert.equal(typeof runtime[key],'function');
    assert.equal(runtime[key].length,value.length,name+'.'+key);
   }else if(key==='initializers'){
    assert.deepEqual(Object.keys(runtime[key]),Object.keys(value),name+' initializer names');
    for(const [field,fn] of Object.entries(value)){
     assert.equal(typeof fn,'function');
     assert.equal(fn,original[field]);
     assert.equal(runtime[key][field],runtime[field],name+' initializer '+field);
    }
   }else assert.deepEqual(runtime[key],value);
  }
 }
 const old=parse(fs.readFileSync(addressSource(name),'utf8'),{ecmaVersion:'latest',sourceType:'module'});
 const next=parse(fs.readFileSync('js/nethack/native/address/'+name+'.js','utf8'),{ecmaVersion:'latest',sourceType:'module'});
 const factory=next.body.find(n=>n.type==='ExportNamedDeclaration').declaration;
 const imports=next.body.filter(n=>n.type==='ImportDeclaration');
 for(const path of ['../const.js','./container.js','./here-actions.js']){
  const helper=old.body.find(n=>n.type==='ImportDeclaration'&&n.source.value===path);
  if(!helper)continue;
  const binding=imports.pop();
  assert.equal(binding.source.value,'../../../'+(path.startsWith('./')?'ported/'+path.slice(2):path.slice(3)));
  assert.deepEqual(clean(binding.specifiers),clean(helper.specifiers));
 }
 if(name==='cmd'){
  assert.equal(imports.length,0);
  const table=['extcmdlist','extcmdlist_length'];
  assert.deepEqual(factory.params[1].properties.map(p=>[p.key.name,p.value.name]),table.map(k=>[k,k]));
  const wrapper=parse(fs.readFileSync('js/ported/cmd.js','utf8'),{ecmaVersion:'latest',sourceType:'module'});
  for(const key of table){
   const find=ast=>ast.body.find(n=>n.declaration?.declarations?.[0].id.name===key);
   assert.deepEqual(clean(find(wrapper)),clean(find(old)),key);
  }
  assert.equal(schema.data.extcmdlist.initializerExport,'extcmdlist');
 }else assert.equal(imports.length,0);
 const windowBindings=new Map();
 for(const n of factory.body.body)if(n.type==='VariableDeclaration')for(const d of n.declarations)if(/^NWC\d+$/.test(d.id.name)){
  assert.equal(name,'cmd');assert.equal(d.init.callee.object.name,'C');assert.equal(d.init.callee.property.name,'nativeWindowCall');
  assert.ok(d.init.arguments.every(a=>a.type==='Literal'&&typeof a.value==='string'));windowBindings.set(d.id.name,d.init.arguments);
 }
 const fields=Object.entries(schema.schema).flatMap(([kind,row])=>row.fields.map(f=>({kind,field:f.name})));
 const named = new Map(), slots = new Set();
 for (const statement of factory.body.body) {
  if (statement.type !== 'VariableDeclaration') continue;
  for (const {id, init} of statement.declarations) {
   const slot = id.name?.match(/^([RWA])(\d+)$/);
   if (slot) {
    const [, op, index] = slot;
    assert.equal(init.object.object.name, 'NF');
    assert.equal(init.object.property.name, {R:'readers',W:'writers',A:'addresses'}[op]);
    assert.equal(init.property.value, Number(index));
    slots.add(id.name);
   }
   if (!/^(read|write|addr)_/.test(id.name)) continue;
   assert.ok(slots.has(init.name), name + ' missing slot for ' + id.name);
   const [,op,index] = init.name.match(/^([RWA])(\d+)$/);
   const {kind,field} = fields[index];
   const prefix = {R:'read',W:'write',A:'addr'}[op];
   assert.equal(id.name, `${prefix}_${kind}_${field}`, name + ' named field binding');
   named.set(id.name, {op, key:kind + '.' + field});
  }
 }
 function cellValue(id,at){
  const [type]=scalarCells[id];cellOperations++;
  return member(call(member(identifier('C'),'cell'),[at,literal(type)]),'value');
 }
 function lvalue(id,at,property='value'){
  const f=fields[id];assert.ok(f);operations++;
  return member(call(member(identifier('C'),'field'),[at,literal(f.kind),literal(f.field)]),property);
 }
 function invert(node){
  if(Array.isArray(node))return node.map(invert);if(!node||typeof node!=='object')return node;
  node=Object.fromEntries(Object.entries(node).map(([k,v])=>[k,invert(v)]));
  if(node.type==='CallExpression'&&node.callee.type==='MemberExpression'&&node.callee.object.name==='C'&&node.callee.property.name==='nativeRngCaller'){
   assert.equal(node.arguments.length,3);for(const arg of [node.arguments[0],node.arguments[2]])assert.ok(arg.type==='Literal'&&typeof arg.value==='string');nativeRngCallers++;
   return call(member(identifier('C'),'rng_log_set_caller'),node.arguments.map((arg,i)=>i===1?arg:call(member(identifier('C'),'literal'),[arg])));
  }
  if(node.type==='CallExpression'&&node.callee.type==='MemberExpression'&&node.callee.object.name==='C'&&node.callee.property.name==='nativeLocalRecord'){
   assert.ok(name==='display'&&node.arguments.length===1&&node.arguments[0].type==='Literal'&&node.arguments[0].value==='struct glyphinfo','Unexpected native display value allocation');
   nativeValueAllocations++;
   const size={type:'MemberExpression',object:member(identifier('C'),'sizes'),property:literal('struct glyphinfo'),computed:true,optional:false};
   return call(member(identifier('C'),'stackAlloc'),[size]);
  }
  if(node.type==='CallExpression'&&node.callee.type==='Identifier'){
   if (named.has(node.callee.name)) {
    const {op,key} = named.get(node.callee.name);
    assert.equal(node.arguments.length, op === 'W' ? 2 : 1);
    const left = member(call(identifier('member'), [node.arguments[0], literal(key)]), op === 'A' ? 'address' : 'value');
    operations++;
    return op === 'W' ? {type:'AssignmentExpression',operator:'=',left,right:node.arguments[1]} : left;
   }
   const cell=node.callee.name.match(/^(RC|WC)(\d+)$/);
   if(cell){
    const left=cellValue(Number(cell[2]),node.arguments[0]);
    if(cell[1]==='RC'){assert.equal(node.arguments.length,1);return left;}
    assert.equal(node.arguments.length,2);
    return {type:'AssignmentExpression',operator:'=',left,right:node.arguments[1]};
   }
   if(windowBindings.has(node.callee.name)){const [field,prototype]=windowBindings.get(node.callee.name),value=node.arguments[0];assert.equal(value.object.arguments[1].value,'window_procs');assert.equal(value.object.arguments[2].value,field.value);return call(member(identifier('C'),'callProc'),[value,prototype,...node.arguments.slice(1)]);}
   const m=node.callee.name.match(/^([RWA])(\d+)$/);
   if(m){const id=Number(m[2]);if(m[1]==='W')return {type:'AssignmentExpression',operator:'=',left:lvalue(id,node.arguments[0]),right:node.arguments[1]};return lvalue(id,node.arguments[0],m[1]==='A'?'address':'value');}
  }
  if(node.type==='CallExpression'&&node.callee.object?.name==='NF'&&['compound','update'].includes(node.callee.property?.name)){
   const [read,write,at,operator,rhs]=node.arguments;
   const match=read.name?.match(/^(R|RC)(\d+)$/);
   assert.ok(match);
   const id=Number(match[2]),cell=match[1]==='RC';
   assert.equal(write.name,(cell?'WC':'W')+id);
   const value=cell?cellValue(id,at):lvalue(id,at);
   if(node.callee.property.name==='update')return {type:'UpdateExpression',operator:operator.value,argument:value,prefix:rhs.value};
   return {type:'AssignmentExpression',operator:operator.value,left:value,right:rhs.body};
  }
  return node;
 }
 if(name==='display'){assert.throws(()=>invert(call(member(identifier('C'),'nativeLocalRecord'),[literal('struct monst')])),/Unexpected native display value allocation/);assert.throws(()=>invert(call(member(identifier('C'),'nativeLocalRecord'),[literal('struct glyphinfo'),literal(1)])),/Unexpected native display value allocation/);}
 assert.equal(factory.id.name,'createNativeAddressNamespace');
 const actual=factory.body.body.filter((n,i,all)=>{
  if(i===all.length-1){assert.equal(n.type,'ReturnStatement');assert.equal(n.argument.callee.object.name,'C');assert.equal(n.argument.callee.property.name,'nativeAddressNamespaceReady');assert.equal(n.argument.arguments.length,2);assert.equal(n.argument.arguments[1].name,'C');assert.equal(n.argument.arguments[0].callee.object.name,'Object');assert.equal(n.argument.arguments[0].callee.property.name,'freeze');assert.equal(n.argument.arguments[0].arguments.length,1);const exported=n.argument.arguments[0].arguments[0];assert.equal(exported.type,'ObjectExpression');const names=old.body.filter(x=>x.type==='ExportNamedDeclaration').flatMap(x=>x.declaration.id?[x.declaration.id.name]:x.declaration.declarations.map(d=>d.id.name));assert.deepEqual(exported.properties.map(p=>{assert.equal(p.type,'Property');assert.equal(p.shorthand,true);assert.equal(p.computed,false);assert.equal(p.key.name,p.value.name);return p.key.name;}),names,'every original namespace export stays connected');return false;}
  if(n.type==='VariableDeclaration'&&n.declarations.every(d=>named.has(d.id.name)||d.id.name==='NF'||/^(?:[RWA]|NWC|RC|WC)\d+$/.test(d.id.name))){
   for(const d of n.declarations){
    const match=d.id.name.match(/^(RC|WC)(\d+)$/);
    if(!match)continue;
    const method=scalarCells[Number(match[2])][1];
    assert.equal(d.init.object.name,'C');
    assert.equal(d.init.property.name,(match[1]==='RC'?'read':'write')+method+'At');
   }
   return false;
  }
  return true;
 });
 const expected=old.body.filter(n=>n.type!=='ImportDeclaration'&&n.type!=='ExportDefaultDeclaration').map(n=>n.type==='ExportNamedDeclaration'?n.declaration:n)
  .filter(n=>!(name==='cmd' && ['extcmdlist','extcmdlist_length'].includes(n.declarations?.[0]?.id.name)));
 assert.deepEqual(clean(invert(actual)),clean(expected),name+' source policy/RNG AST after inverse lowering');
 functions+=expected.filter(n=>n.type==='FunctionDeclaration').length;
}
if (names.includes('display')) assert.equal(nativeValueAllocations,3,'remaining native DISPLAY glyph values invert to their original allocations');
if (!selected.length) assert.equal(nativeRngCallers,526);
console.log(JSON.stringify({passed:true,nativeRngCallers,nativeValueAllocations,ports:names.length,functions,invertedFieldOperations:operations,invertedCellOperations:cellOperations,sourcePolicyAstEqual:true}));
