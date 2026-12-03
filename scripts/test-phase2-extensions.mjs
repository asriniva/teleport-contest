import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { buildExtensionImports, createExtensionCatalogue } from '../js/nethack/extensions.js';

const source = new URL('../phase2/extensions/quendor/', import.meta.url);
const files = Object.fromEntries(readdirSync(source, { recursive: true })
    .filter(name => name === 'module.json' || name.endsWith('.mjs'))
    .map(name => [name, readFileSync(new URL(name, source), 'utf8')]));
const quendor = { id: 'quendor', entry: 'index.mjs', files };
const simple = { id: 'simple', entry: 'start.mjs', files: {
    'module.json': JSON.stringify({id:'simple',name:'Simple',version:2,description:'',defaultEnabled:true,entry:'start.mjs'}),
    'start.mjs': "import { value } from './lib/init.mjs'; export function install(api) { " +
        "api.state.set('base',value); api.on('cmd_before', cmd => cmd === 'foo' ? 'handled' : undefined); }",
    'lib/init.mjs': 'export const value = {nested:[1,2]};'
} };
const catalog = createExtensionCatalogue([quendor, simple]);
assert.equal(catalog.optionValue(), 'simple');
const errors = [];
catalog.parseOption('mods:simple + QUENDOR simple missing', e => errors.push(e));
assert.equal(catalog.optionValue(), 'quendor simple');
assert.deepEqual(errors, ["mods: no extension named 'missing'"]);
catalog.parseOption('!mods');
assert.equal(catalog.optionValue(), 'simple');
catalog.parseOption('mods:none');
assert.equal(catalog.optionValue(), 'none');
catalog.selectFromMenu(['quendor','simple']);
const namespaces = await buildExtensionImports(catalog.enabledConfig());
const installed = catalog.install(namespaces,{});
const state = catalog.exportState();
assert.deepEqual(state.modules.map(m=>m.id),['quendor','simple']);
assert.deepEqual([state.objectTypes.length,state.monsterTypes.length,state.artifactTypes.length],[6,5,1]);
assert.equal(state.moduleState.quendor.schema_version,5);
assert.deepEqual(state.moduleState.simple.base,{nested:[1,2]});
assert.equal(installed.definitions.get('quendor').levels.length,5);
state.moduleState.simple.base.nested[0]=42;
assert.equal(catalog.exportState().moduleState.simple.base.nested[0],1);
catalog.restoreState(state);
assert.equal(catalog.exportState().moduleState.simple.base.nested[0],42);
const restoreCommand=installed.captureCommand(), sampleState=installed.apis.get('simple').state;
const original=sampleState.get('base');
sampleState.set('base',{nested:[3]});
original.nested[0]=5;
restoreCommand();
assert.deepEqual(sampleState.get('base'),{nested:[42,2]});
sampleState.set('base',[]);
restoreCommand();
assert.deepEqual(sampleState.get('base'),{nested:[42,2]});
state.moduleState.quendor.schema_version=99;
assert.throws(()=>catalog.restoreState(state),/99.*5/);
const single=createExtensionCatalogue([simple]);
single.install(namespaces,{});
assert.equal(await single.installed.dispatch('cmd_before','foo'),'handled');
assert.equal(await single.installed.dispatch('cmd_before','bar'),undefined);
assert.throws(()=>createExtensionCatalogue([{...simple,invalid:true}]),/expected id, entry and files/);
for(const request of ['node:fs','../escape.mjs','./absent.mjs']){
    const invalid={...simple,files:{...simple.files,'start.mjs':`import ${JSON.stringify(request)};`}};
    await assert.rejects(buildExtensionImports([invalid]),/relative|leaves module tree|missing import/);
}
console.log('Extension manifest, selection, imports, installation, hook order and portable state checks passed.');
