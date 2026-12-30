import {addBuyUndoRedoCommands} from '../js/nethack/bindings/cmd.js';
import {addressSource, compiledPorts} from './address-source.mjs';
// Generate game-bound kernels and eliminate ordinary C.field lvalue carriers.
import fs from 'node:fs';
import {sourceLayoutSignature} from './source-layout-signature.mjs';
import {pathToFileURL} from 'node:url';
const parser = process.argv[2] === '--check' ? null : process.argv[2];
const {parse}=await import(parser ? pathToFileURL(parser) : 'acorn');
const metadata=JSON.parse(fs.readFileSync('js/nethack/address-ports.json')).ports;
metadata.cmd={schema:addBuyUndoRedoCommands(JSON.parse(fs.readFileSync('js/nethack/command-abi.json')).schema)};
const scalarCells=Object.entries({
 char:'Int8','signed char':'Int8','unsigned char':'Uint8',short:'Int16','unsigned short':'Uint16',
 int:'Int32','unsigned int':'Uint32',unsigned:'Uint32',long:'BigInt64',
 'unsigned long':'BigUint64','long long':'BigInt64','unsigned long long':'BigUint64',
});
const chosen=process.argv.slice(3).filter(x=>x!=='--check'),names=chosen.length?chosen:Object.keys(metadata);
const report={};
for(const name of names){
 const source=fs.readFileSync(addressSource(name),'utf8'),ast=parse(source,{ecmaVersion:'latest',sourceType:'module'}),schema=metadata[name].schema;
 const fields=new Map();let flat=0;
 for(const[kind,row]of Object.entries(schema.schema))for(const field of row.fields)fields.set(kind+'.'+field.name,{id:flat++,field});
 function hygiene(node){if(!node||typeof node!=='object')return;const bound=node.type==='VariableDeclarator'?[node.id]:/Function/.test(node.type)?[node.id,...(node.params??[])]:[];for(const id of bound)if(id?.type==='Identifier'&&(id.name==='NF'||id.name==='member'||/^(?:read|write|addr)_/.test(id.name)||/^(?:[RWA]|NWC|RC|WC)\d+$/.test(id.name)))throw Error('Native binding collision '+name+':'+id.name);for(const value of Object.values(node))if(Array.isArray(value))value.forEach(hygiene);else if(value&&typeof value==='object')hygiene(value);}
 hygiene(ast);
 const namedFields = new Map();
 const memberImport = ast.body.find(node => node.type === 'ImportDeclaration' && node.source.value === '../nethack/native/member.js');
 function accessor(field, operation) {
  const slot = operation + field.id;
  if (!field.qualified) return slot;
  const prefix = {R:'read', W:'write', A:'addr'}[operation];
  const alias = prefix + '_' + field.qualified.replace('.', '_');
  if (namedFields.has(alias) && namedFields.get(alias) !== slot) throw Error('Ambiguous field ' + alias);
  namedFields.set(alias, slot);
  return alias;
 }
 const windowCalls=new Map();
 const cells=new Set();
 const exports=[],used=new Set(),counts={reads:0,writes:0,addresses:0,compound:0,updates:0};
 function match(node){
  if(node?.type!=='MemberExpression'||node.computed||!['value','address'].includes(node.property.name))return;
  const call=node.object;
  if (call.type === 'CallExpression' && call.callee.name === 'member') {
   const [at, key] = call.arguments, qualified = key?.value;
   const entry = fields.get(qualified);
   if (!memberImport || call.arguments.length !== 2 || !entry || !/^\w+\.\w+$/.test(qualified))
    throw Error('Unknown named field ' + name + ':' + qualified);
   used.add(entry.id);
   return {...entry, at, qualified, op:node.property.name};
  }
  if(call.type!=='CallExpression'||call.callee.type!=='MemberExpression'||call.callee.object.name!=='C'||call.callee.property.name!=='field'||call.arguments.length!==3)return;
  const[at,kind,field]=call.arguments;if(kind.type!=='Literal'||field.type!=='Literal')return;
  const entry=fields.get(kind.value+'.'+field.value);if(!entry)throw Error('Unknown native field '+name+':'+kind.value+'.'+field.value);
  used.add(entry.id);return {...entry,at,op:node.property.name};
 }
 function matchCell(node){
  if(node?.type!=='MemberExpression'||node.computed||node.property.name!=='value')return;
  const {object:call}=node;
  if(call.type!=='CallExpression'||call.callee.object?.name!=='C'||call.callee.property?.name!=='cell'||call.arguments.length!==2)return;
  const [at,type]=call.arguments;
  if(type.type!=='Literal')return;
  const id=scalarCells.findIndex(([name])=>name===type.value);
  if(id<0)return;
  cells.add(id);
  return {id,at};
 }
 const sharedInitializer = schema.data?.extcmdlist?.initializerExport;
 if (sharedInitializer && (name !== 'cmd' || sharedInitializer !== 'extcmdlist'))
  throw Error('Unknown shared native initializer ' + sharedInitializer);
 function render(node,shadow=false){
  if(!node||typeof node!=='object'||node.start===undefined)return '';
  if (node === memberImport) {
   if (node.specifiers.length !== 1 || node.specifiers[0].imported?.name !== 'member' || node.specifiers[0].local.name !== 'member')
    throw Error('Expected a named member import');
   return '';
  }
  if(node.type==='ImportDeclaration'){if(!['../c-runtime/context.js','../../js/c-runtime/context.js','./container.js','../../js/ported/container.js','./here-actions.js','../../js/ported/here-actions.js','../const.js','../nethack/native/address/'+name+'.js'].includes(node.source.value))throw Error('Review native import '+node.source.value);return '';}
  if(node.type==='ExportDefaultDeclaration')return '';
  if(node.type==='ExportNamedDeclaration'){
   const d=node.declaration;if(!d)throw Error('Unsupported native re-export');
   if(d.id)exports.push(d.id.name);else for(const row of d.declarations)exports.push(row.id.name);
   if(sharedInitializer && d.declarations?.length===1 && [sharedInitializer,'extcmdlist_length'].includes(d.declarations[0].id.name))
    return ''; // Both owners use the source factory, with their own game context.
   return render(d,shadow);
  }
  if(/Function|ArrowFunctionExpression/.test(node.type)&&node.params?.some(p=>p.name==='C'))shadow=true;
  if (node.type === 'CallExpression' && node.callee.name === 'member')
   throw Error('Expected member(...).value or .address with the active C environment');
  if(!shadow){
   if(node.type==='CallExpression'&&node.callee.object?.name==='C'&&node.callee.property?.name==='rng_log_set_caller'){
    if(node.arguments.length!==3)throw Error('Review native RNG caller arity '+name);
    const [file,line,caller]=node.arguments;
    for(const arg of [file,caller])if(arg.type!=='CallExpression'||arg.callee.object?.name!=='C'||arg.callee.property?.name!=='literal'||arg.arguments.length!==1||arg.arguments[0].type!=='Literal'||typeof arg.arguments[0].value!=='string')throw Error('Review native RNG caller text '+name);
    return 'C.nativeRngCaller('+render(file.arguments[0])+','+render(line)+','+render(caller.arguments[0])+')';
   }
   if(name==='display'&&node.type==='CallExpression'&&node.callee.object?.name==='C'&&node.callee.property?.name==='stackAlloc'&&node.arguments[0]?.object?.object?.name==='C'&&node.arguments[0]?.object?.property?.name==='sizes'&&node.arguments[0]?.property?.value==='struct glyphinfo')return 'C.nativeLocalRecord("struct glyphinfo")';

   if(name==='cmd'&&node.type==='CallExpression'&&node.callee.object?.name==='C'&&node.callee.property?.name==='callProc'){
    const value=node.arguments[0],access=value?.object;
    if(value?.type==='MemberExpression'&&value.property.name==='value'&&access?.type==='CallExpression'&&access.callee.object?.name==='C'&&access.callee.property?.name==='field'&&access.arguments[0].object?.name==='C'&&access.arguments[0].property?.name==='windowprocs'&&access.arguments[1].value==='window_procs'){
     const field=access.arguments[2].value,prototype=node.arguments[1].value;
     if(typeof field!=='string'||typeof prototype!=='string')throw Error('Review native command window call');
     const key=field+'|'+prototype;if(!windowCalls.has(key))windowCalls.set(key,{id:windowCalls.size,field,prototype});
     return 'NWC'+windowCalls.get(key).id+'('+[node.arguments[0],...node.arguments.slice(2)].map(n=>render(n,shadow)).join(',')+')';
    }
   }
   if(node.type==='AssignmentExpression'){
    const cell=matchCell(node.left);
    if(cell){
     const {id}=cell,at=render(cell.at,shadow),rhs=render(node.right,shadow);
     if(node.operator==='=')return 'WC'+id+'('+at+','+rhs+')';
     return 'NF.compound(RC'+id+',WC'+id+','+at+','+JSON.stringify(node.operator)+',()=>('+rhs+'))';
    }
    const field=match(node.left);
    if(field?.op==='value'){
     counts.writes++;const at=render(field.at,shadow),rhs=render(node.right,shadow);
     if(node.operator==='=')return `${accessor(field,'W')}(${at},${rhs})`;
     if(field.qualified)throw Error('Compound member assignment is not supported');
     counts.compound++;return `NF.compound(R${field.id},W${field.id},${at},${JSON.stringify(node.operator)},()=>(${rhs}))`;
    }
   }
   if(node.type==='UpdateExpression'){
    const cell=matchCell(node.argument);
    if(cell)return 'NF.update(RC'+cell.id+',WC'+cell.id+','+render(cell.at,shadow)+','+JSON.stringify(node.operator)+','+node.prefix+')';
    const field=match(node.argument);
    if(field?.qualified)throw Error('Member updates are not supported');
    if(field?.op==='value'){counts.updates++;return `NF.update(R${field.id},W${field.id},${render(field.at,shadow)},${JSON.stringify(node.operator)},${node.prefix})`;}
   }
   const cell=matchCell(node);if(cell)return 'RC'+cell.id+'('+render(cell.at,shadow)+')';
   const field=match(node);if(field){counts[field.op==='address'?'addresses':'reads']++;return `${accessor(field,field.op==='address'?'A':'R')}(${render(field.at,shadow)})`;}
  }
  const children=[];
  for(const[k,v]of Object.entries(node))if(!['start','end'].includes(k)){
   if(Array.isArray(v)){for(const child of v)if(child?.start!==undefined)children.push(child);}
   else if(v?.start!==undefined)children.push(v);
  }
  children.sort((a,b)=>a.start-b.start);let cursor=node.start,out='';
  for(const child of children){if(child.start<cursor)continue;out+=source.slice(cursor,child.start)+render(child,shadow);cursor=child.end;}
  return out+source.slice(cursor,node.end);
 }
 const body=render(ast),bindings=[...used].sort((a,b)=>a-b).map(i=>`const R${i}=NF.readers[${i}],W${i}=NF.writers[${i}],A${i}=NF.addresses[${i}];`).join('\n');
 const aliases = [...namedFields].sort().map(([alias,slot]) => `const ${alias} = ${slot};\n`).join('');
 const windowBindings=[...windowCalls.values()].map(({id,field,prototype})=>`const NWC${id}=C.nativeWindowCall(${JSON.stringify(field)},${JSON.stringify(prototype)});`).join('\n');
 const cellBindings=[...cells].sort((a,b)=>a-b).map(id=>{
  const method=scalarCells[id][1];
  return 'const RC'+id+'=C.read'+method+'At,WC'+id+'=C.write'+method+'At;';
 }).join('\n');
 const sourceImport=sharedInitializer ? "import { addHereActions, queueHereAction } from '../../../ported/here-actions.js';\n" : '';
 const helper = ast.body.some(n=>n.type==='ImportDeclaration' && n.source.value.endsWith('/container.js'))
  ? "import { containerType } from '../../../ported/container.js';\n" : '';
 // Named constants imported by the readable source keep their names in the kernel.
 const constants = ast.body.filter(n=>n.type==='ImportDeclaration' && n.source.value==='../const.js')
  .map(n=>'import { '+n.specifiers.map(s=>s.local.name).join(', ')+" } from '../../../const.js';\n").join('');
 const result=`// Generated by scripts/generate-native-address.mjs; original policy and RNG order retained.\n${sourceImport}${helper}${constants}export function createNativeAddressNamespace(C${sharedInitializer?', {extcmdlist, extcmdlist_length}':''}) {\nconst NF=C.nativeFields;\n${bindings}${windowBindings?'\n'+windowBindings:''}${cellBindings?'\n'+cellBindings:''}\n${aliases}${body}\nreturn C.nativeAddressNamespaceReady(Object.freeze({${exports.join(',')}}),C);\n}\n`;
 parse(result,{ecmaVersion:'latest',sourceType:'module'});
 const path='js/nethack/native/address/'+name+'.js';
 // Preserve existing generated files on source-layout-only changes. Real changes
 // to operations, comments, or their order still require regeneration.
 const existing = fs.existsSync(path) ? fs.readFileSync(path, 'utf8') : null;
 let current = existing === result;
 if (!current && existing !== null) {
  try {
   current = sourceLayoutSignature(parse, existing) === sourceLayoutSignature(parse, result);
  } catch (error) {
   // A truncated output is stale and can be regenerated.
   if (!(error instanceof SyntaxError)) throw error;
  }
 }
 if (!current) {
  if (process.argv.includes('--check')) throw Error('Native address generator drift '+name);
  fs.writeFileSync(path,result);
 }
 if(compiledPorts.has(name)){
  // The readable source ships the generated kernel as its default export. The
  // command table stays in the source; both call paths evaluate its factories.
  const entryPoint=sharedInitializer ? 'export default bindAddress(C => createNativeAddressNamespace(C, {extcmdlist, extcmdlist_length}));'
    : 'export default bindAddress(createNativeAddressNamespace);';
  const binding=`import { createNativeAddressNamespace } from '../nethack/native/address/${name}.js';`;
  if(!source.includes(binding)||!source.trimEnd().endsWith(entryPoint)||!/import \{[^}]*\bbindAddress\b[^}]*\} from '\.\.\/c-runtime\/context\.js'/.test(source))
   throw Error('Address binding drift '+name);
 }
 report[name]={...counts,fields:used.size,exports:exports.length,nativeWindowBindings:windowCalls.size};
}
console.log(JSON.stringify(report));
