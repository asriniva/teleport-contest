import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createSession, importLivesnap } from '../phase2-adapter.mjs';
import { createStandaloneEnvironment } from '../js/nethack/environment.js';
import {buildExtensionImports, createExtensionCatalogue} from '../js/nethack/extensions.js';
import {restoreLivesnap, validateLivesnap} from '../js/nethack/livesnap-import.js';
import {prepareRecorderLaunch} from '../js/standalone-recorder-adapter.js';
import {phase2RecordingProfile} from '../js/recording-profile.js';
import {DEFAULT_RECORDING_EPOCH} from '../js/wasm-replay-support.js';
import {createNativeObjnam} from '../js/nethack/native/objnam.js';
import {captureCommand} from '../js/nethack/command-checkpoint.js';
const saved=JSON.parse(fs.readFileSync('phase2/example/quendor.livesnap.json'));
// A failed diagnostic during replay must not identify a type or erase its custom name.
{
    const type = {oc_name_idx:0, oc_name_known:0, oc_uname:123};
    const naming = createNativeObjnam({
        STRANGE_OBJECT:0, NUM_OBJECTS:1, objects:[type], obj_descr:[{oc_name:1}],
        argument:value=>value, ptrAdd:(table,index)=>table[index], deref:value=>value,
        callLocal() {
            assert.equal(type.oc_name_known,1);
            assert.equal(type.oc_uname,0);
            throw Error('interrupted naming');
        }
    });
    assert.throws(()=>naming.safe_typename(0),/interrupted naming/);
    assert.equal(type.oc_name_known,0);
    assert.equal(type.oc_uname,123);
}
// The final artifact ID fits in a signed byte. Only artilist needs a trailing sentinel.
for (const count of [94, 95]) {
    const env = createStandaloneEnvironment({extensionTypeCounts: {artifact: count}});
    for (const [name, type, length] of [
        ['artilist', 'struct artifact', 35], ['artiexist', 'struct arti_info', 34], ['artidisco', 'short', 33]
    ]) {
        const allocate = () => env.allocateGlobal(name, env.ctypes.size(type) * length);
        if (count === 94) assert.equal(env.extensionTableLengths.get(allocate()).length, length + count);
        else assert.throws(allocate, /Invalid extension artifact table size/);
    }
}
for(const [from,to,error] of [
    ["like: 'large box'","like: 'heavy iron ball'",/Invalid object prototype heavy iron ball/],
    ["like: 'large box'","like: 'sack'",/Only a box/],
    ["fixed: 'It is securely anchored.'","fixed: ''",/Invalid fixed object message/],
    ["name: 'The Jewel-Encrusted Egg', cost","cost",/Invalid extension name/],
    ["name: 'jeweled egg'","name: 'HEALING'",/Invalid extension name HEALING/],
    ["Egg', cost: 4500","Egg', cost: null",/Invalid extension type value/],
    ...["name: 'jeweled egg'", "name: 'grue'"].map(field=>[field,"name: null",/Invalid extension name/]),
    ...['PRIEST','Dwarf Lady','dwarf leader'].map(name=>["name: 'grue'",`name: '${name}'`,/Invalid extension name/]),
    ["killer: 'grue'","killer: 'bad:name'",/Invalid monster killer name/],
    ["sound: 'silent'","sound: null",/Invalid extension type value/],
    ["diet: 'none'","diet: ['metal']",/Invalid monster diet/],
    ["attacks: []","attacks: null",/Invalid monster attack list/],
    ["attacks: []","attacks: [null]",/Invalid monster attack record/],
    ...["type: ['bite']", "type: 'claw', damage: ['fire']", "type: 'claw', damage: null"].map(fields =>
        ["type: 'claw', dice: 4", fields + ", dice: 4", /Invalid monster attack type or damage/]),
    ["resistances: ['poison', 'sleep', 'stone']","resistances: null",/Invalid monster resistance list/],
    ["resistances: ['poison', 'sleep', 'stone']","resistances: ['fire', , 'cold']",/Invalid extension type value/],
    ...['7garbage','turquoise','transparent','NO-color'].map(color=>
        ["color: 'black'",`color: '${color}'`,/Invalid monster color/]),
]){
    const config=structuredClone(saved.config), module=config.jsModules[0];
    module.files[module.entry]=module.files[module.entry].replace(from,to);
    await assert.rejects(async()=>{
        const game=await createSession(config);
        try {for(const key of '?\nnny ')await game.session.step(key);} finally {await game.session.close();}
    },error);
}
// Object creation resolves any registered ID, even when the caller has no content.
{
    const jsModules = ['owner','observer','guest'].map(id => {
        const entry = 'index.mjs', manifest = {id,entry,name:id,version:1,description:'',defaultEnabled:true};
        const content = id === 'owner' ? 'export const content={namespace:"null",objects:[{id:"null:marble",like:"rock"}]};'
            : id === 'guest' ? 'export const content={namespace:"guest"};' : '';
        const source = content + `export function install(api) {
            api.on('cmd_before', async command => {
                if (command !== 'search') return;
                const {x,y} = api.hero();
                api.state.set('created', (await api.createObject({id:'null:marble'},x,y)).type);
            });
        }`;
        return {id,entry,files:{'module.json':JSON.stringify(manifest),[entry]:source}};
    });
    const {session} = await createSession({...saved.config,jsModules,nethackrc:saved.config.nethackrc.replace('mods:quendor','mods:owner observer guest')});
    try {
        for (const key of '?\nnny s') await session.step(key);
        for (let i=0;i<2;i++) {
            const record = await session.exportLivesnap();
            const state = record.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState;
            assert.equal(state.owner.created,'null:marble');
            assert.equal(state.observer.created,'null:marble');
            assert.equal(state.guest.created,'null:marble');
            if (!i) { await session.step('\x1a'); await session.step('s'); }
        }
    } finally { await session.close(); }
}
// Sharing a namespace does not grant ownership of undeclared types.
{
    const jsModules = ['maker', 'partner', 'observer'].map(id => {
        const entry = 'index.mjs', manifest = {id,entry,name:id,version:1,description:'',defaultEnabled:true};
        const content = {namespace:'team', objects:[], monsters:[]};
        if (id !== 'observer') {
            content.objects.push({id:'team:crate',like:'chest'});
            content.monsters.push({id:'team:watcher',like:'gnome',speed:0});
        }
        const source = `export const content = ${JSON.stringify(content)};
            export function install(api) {
                api.on('cmd_before', async cmd => {
                    if (cmd !== 'search') return;
                    const {x,y} = api.hero();
                    if ('${id}' === 'maker') {
                        for (const dx of [1,-1,2,-2])
                            if (await api.monster.create({id:'team:watcher',peaceful:true},x+dx,y)) break;
                    }
                    const box = await api.createObject({id:'team:crate'},x,y);
                    const actor = [1,-1,2,-2].map(dx=>api.monsterAt(x+dx,y)).find(m=>m?.type==='team:watcher');
                    api.state.set('access', [await api.setLock(box.oid,'locked'),
                        !!api.monster.current(actor.mid), await api.monster.name(actor.mid,'Lookout')]);
                    try { await api.monster.create({id:'team:watcher'},actor.x,actor.y); }
                    catch (error) { api.state.set('refused',error.name); }
                });
            }`;
        return {id,entry,files:{'module.json':JSON.stringify(manifest),[entry]:source}};
    });
    const nethackrc = saved.config.nethackrc.replace('mods:quendor','mods:maker partner observer');
    const {session} = await createSession({...saved.config,jsModules,nethackrc});
    try {
        for (const key of '?\nnny s') await session.step(key);
        const record = await session.exportLivesnap();
        const state = record.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState;
        assert.deepEqual(state.maker.access, [true,true,true]);
        assert.deepEqual(state.partner.access, [true,true,true]);
        assert.deepEqual(state.observer.access, [false,false,false]);
        assert.equal(state.partner.refused, undefined);
        assert.equal(state.observer.refused, 'TypeError');
        await session.step('\x1a');
        for (const key of '#redo\n') await session.step(key);
        const redo = await session.exportLivesnap();
        assert.deepEqual(redo.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState, state);
    } finally { await session.close(); }
}
// Another enabled module may consume an artifact. Its defining module can reclaim it.
{
    const config = structuredClone(saved.config);
    const quendor = config.jsModules[0];
    quendor.files[quendor.entry] = quendor.files[quendor.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before', async command => {
            if (command !== 'search') return;
            const {x,y} = api.hero();
            for (const artifact of [['quendor:egg_artifact'], '', false, null]) {
                try { await api.createObject({id:'quendor:jeweled_egg', artifact}, x, y); }
                catch (error) { if (error instanceof TypeError) continue; throw error; }
                throw Error('Accepted invalid artifact ID');
            }
            const egg = await api.createObject({id:'quendor:jeweled_egg', artifact:'quendor:egg_artifact'}, x, y);
            if (!egg) throw Error('Cannot create the egg');
        });`);
    const collector = {id:'collector', name:'Collector', version:1, description:'', entry:'index.mjs', defaultEnabled:true};
    config.jsModules.push({id:collector.id, entry:collector.entry, files:{
        'module.json':JSON.stringify(collector),
        'index.mjs':`export function install(api) {
            api.on('cmd_before', async command => {
                if (command !== 'wait') return;
                const {x,y} = api.hero();
                const egg = api.objects_at(x,y).find(obj => obj.artifact === 'quendor:egg_artifact');
                if (!egg || !await api.consume(egg.oid)) throw Error('Cannot consume the egg');
            });
        }`,
    }});
    config.nethackrc = config.nethackrc.replace('mods:quendor', 'mods:quendor collector');
    function eggState(save) {
        const {parts,manifest} = save.game;
        const artifact = 'mod:quendor:egg_artifact';
        return [parts.global.progress.artifacts[artifact],
            Object.values(parts[manifest.currentLevel].entities.objects).filter(o => o.artifact === artifact)];
    }
    const {session} = await createSession(config);
    try {
        for (const key of '?\nnny s') await session.step(key);
        const placedSave = await session.exportLivesnap();
        const placed = eggState(placedSave);
        // An imported artifact can lose its identity without changing its object ID.
        // Exercise the same native field read used by inventory and objects_at.
        {
            const modules = await buildExtensionImports(config.jsModules);
            const {content} = modules.get('quendor');
            const counts = Object.fromEntries(['object','monster','artifact'].map(k=>[k,content[k+'s'].length]));
            const launch = await prepareRecorderLaunch(config,phase2RecordingProfile(config),DEFAULT_RECORDING_EPOCH);
            const {program} = launch(()=>32,undefined,false,counts);
            const env = program.environment;
            env.extensions = createExtensionCatalogue(config.jsModules);
            env.prepareExtensions = () => env.extensions.install(modules,env);
            restoreLivesnap(program,validateLivesnap(placedSave),placedSave);
            const api = env.extensions.installed.apis.get('quendor');
            assert.equal(api.hero().place, `dungeon:${env.globals.u.uz.dnum}:${env.globals.u.uz.dlevel}`);
            let egg = env.globals.svl.level.objlist;
            while (egg && !egg.oartifact) egg = egg.nobj;
            const artifact = () => env.builderEntityView('object',egg.address).artifact;
            const restore = captureCommand(program);
            assert.equal(artifact(),'quendor:egg_artifact');
            egg.oartifact = 0;
            assert.equal(artifact(),null);
            assert.ok(restore());
            assert.equal(artifact(),'quendor:egg_artifact');
        }
        assert.deepEqual(placed[0], {exists:true, found:true, levelDefined:true});
        assert.equal(placed[1].length, 1);
        await session.step('.');
        const kept = await session.exportLivesnap();
        assert.deepEqual(eggState(kept), [{exists:true, found:true}, []]);
        await session.step('\x1a');
        assert.deepEqual(eggState(await session.exportLivesnap()), placed);
        for (const key of '#redo\n') await session.step(key);
        assert.deepEqual(eggState(await session.exportLivesnap()), eggState(kept));
        const resumed = await importLivesnap(kept);
        try {
            await resumed.session.step('s');
            const reclaimed = eggState(await resumed.session.exportLivesnap());
            assert.deepEqual(reclaimed[0], placed[0]);
            assert.equal(reclaimed[1].length, 1);
            assert.notEqual(reclaimed[1][0].id, placed[1][0].id);
        } finally { await resumed.session.close(); }
    } finally { await session.close(); }
}

// A counted pickup can split a module artifact into two physical objects.
{
    const record = structuredClone(saved), mod = record.config.jsModules[0];
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before', async command => {
            if (command !== 'search') return;
            const {x,y,inventory} = api.hero();
            const spec = {id:'quendor:jeweled_egg', artifact:'quendor:egg_artifact'};
            const held = inventory.find(o => o.artifact === spec.artifact);
            if (held) {
                const oid = held.oid;
                held.oid = -1;
                if (!api.hero().inventory.some(o => o.oid === oid) || !api.hero(oid).carries)
                    throw Error('Hero inventory leaked a caller edit');
                await api.consume(oid);
                if (api.hero().inventory.some(o => o.oid === oid)) throw Error('Stale hero after consumption');
            }
            const created = await api.createObject({...spec,quantity:2},x,y);
            await api.pline(created ? 'Egg created.' : 'Egg already exists.');
            return 'handled';
        });`);
    const game = await importLivesnap(record);
    try {
        for (const key of 's1,') await game.session.step(key);
        const split = await game.session.exportLivesnap();
        const result = await game.session.step('s');
        assert.match(result.screen.cells[0].map(c => c.ch).join(''), /Egg already exists/);
        const after = await game.session.exportLivesnap();
        const artifact = 'mod:quendor:egg_artifact';
        assert.equal(after.game.parts.global.progress.artifacts[artifact].levelDefined,true);
        await game.session.step('\x1a');
        assert.deepEqual(await game.session.exportLivesnap(),split);
        for (const key of '#redo\n') await game.session.step(key);
        assert.deepEqual(await game.session.exportLivesnap(),after);
        // Older saves can lack the origin flag while a split copy remains.
        delete after.game.parts.global.progress.artifacts[artifact].levelDefined;
        const resumed = await importLivesnap(after);
        try {
            const denied = await resumed.session.step('s');
            assert.match(denied.screen.cells[0].map(c => c.ch).join(''), /Egg already exists/);
        } finally { await resumed.session.close(); }
    } finally { await game.session.close(); }
}

// Stone prototypes inherit the portable meaning of the native corpsenm field.
{
    const config = structuredClone(saved.config), mod = config.jsModules[0];
    mod.files[mod.entry] = mod.files[mod.entry].replace('objects: freezeRecords([', `objects: freezeRecords([
        {id:'quendor:stone',like:'loadstone',name:'test stone'},
        {id:'quendor:rock',like:'boulder',name:'test boulder'},`);
    const {session} = await createSession(config);
    try {
        for (const key of '?\nnny ') await session.step(key);
        const record = await session.exportLivesnap();
        const obj = Object.values(record.game.parts.global.entities.objects).find(o => o.type === 'food ration');
        Object.assign(obj,{type:'mod:quendor:stone',unmodeledState:{corpsenm:3}});
        const resumed = await importLivesnap(record);
        try {
            for (const key of '\x12\x1a') await resumed.session.step(key);
            assert.deepEqual((await resumed.session.exportLivesnap()).game.parts.global.entities.objects[obj.id],obj);
        } finally { await resumed.session.close(); }
        obj.type = 'mod:quendor:rock';
        await assert.rejects(importLivesnap(record),/boulder push flag/);
    } finally { await session.close(); }
}

// Water changes the leaflet's type in place, keeping its object ID.
{
    const record = structuredClone(saved), {hero, entities} = record.game.parts.global;
    Object.assign(entities.objects['object:37'], {type:'mod:quendor:leaflet', weight:5});
    Object.assign(entities.objects['object:34'], {type:'potion of water', weight:20, blessed:false, wornMask:'0'});
    delete hero.equipment.secondaryWeapon;
    const mod = record.config.jsModules[0];
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before', command => {
            if (command === 'redraw') api.state.set('bookView', api.hero().inventory.find(o => o.oid === 37));
        });`);
    const {session} = await importLivesnap(record);
    let resumed;
    try {
        for (const key of '#dip\ndb \x1b') await session.step(key);
        const wet = await session.exportLivesnap();
        assert.equal(wet.game.parts.global.entities.objects['object:37'].type, 'spellbook of blank paper');
        ({session:resumed} = await importLivesnap(wet));
        for (const game of [session,resumed]) {
            await game.step('\x12');
            const global = (await game.exportLivesnap()).game.parts.global;
            const view = global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.quendor.bookView;
            assert.equal(view.id, 'blank paper');
            assert.equal(view.type, 'blank paper');
        }
    } finally { await resumed?.close(); await session.close(); }
}

{
    const {session} = await createSession({...saved.config, nethackrc: saved.config.nethackrc + '\nOPTIONS=menu_objsyms:entries\n'});
    let resumed;
    try {
        for (const key of '?\nnny \x17jeweled egg\n\x17large box\n') await session.step(key);
        resumed = (await importLivesnap(await session.exportLivesnap())).session;
        for (const game of [session, resumed]) {
            for (const prefix of ['', '.\x1a']) {
                for (const key of prefix) await game.step(key);
                const {screen} = await game.step('i');
                const rows = screen.cells.map(row => row.map(cell => cell.ch).join('')).join('\n');
                assert.match(rows, /e \( a jeweled egg/);
                assert.match(rows, /f \( a large box/);
                await game.step(' ');
            }
            for (const key of 'dedf') await game.step(key);
            const {screen} = await game.step(',');
            const rows = screen.cells.map(row => row.map(cell => cell.ch).join('')).join('\n');
            assert.match(rows, /a \( a jeweled egg/);
            assert.match(rows, /b \( a large box/);
        }
    } finally { await resumed?.close(); await session.close(); }
}

for (const trapped of [true, false]) {
    const {session} = await importLivesnap(saved);
    try {
        for (const key of '\x17uncursed empty ' + (trapped ? 'trapped' : 'untrapped') + ' unlocked jeweled egg\n')
            await session.step(key);
        const {game} = await session.exportLivesnap();
        const egg = Object.values(game.parts.global.entities.objects).find(obj => obj.type === 'mod:quendor:jeweled_egg');
        assert.equal(!!egg.condition.hazardActive, trapped);
        await session.step('a');
        const opened = await session.step(egg.inventoryLetter);
        assert.match(opened.screen.cells[0].map(cell => cell.ch).join(''),
            trapped ? /You trigger a trap!/ : /Do what with your jeweled egg/);
    } finally { await session.close(); }
}

const mod=saved.config.jsModules[0];
mod.files[mod.entry]=mod.files[mod.entry].replace("like: 'large box'", "like: 'LARGE BOX'").replace('export function install(api) {',`export function install(api) {
api.on('hero_climb', async ({at})=>{
 const spec={id:'quendor:jeweled_egg',artifact:'quendor:egg_artifact'};
 const egg=await api.createObject({...spec,quantity:2},at.x,at.y);
 if(!egg)throw Error('First egg unavailable');
 if(!await api.setLock(egg.oid,'locked',false))throw Error('Lock not accepted');
 if(await api.createObject(spec,at.x,at.y)!==null)throw Error('Duplicate artifact');
 if(!await api.consume(egg.oid))throw Error('Already missing egg');
 if(await api.createObject(spec,at.x,at.y)!==null)throw Error('Remaining artifact was duplicated');
 if(!await api.consume(egg.oid))throw Error('Last egg missing');
 if(await api.consume(egg.oid))throw Error('Empty stack consumed');
 const replacement=await api.createObject(spec);
 if(!replacement || replacement.oid===egg.oid || !api.hero().inventory.some(i=>i.oid===replacement.oid))throw Error('Reclaim failed');
 if(!await api.setLock(replacement.oid,'locked',true))throw Error('Carried lock failed');
 api.state.set('test_object_id',replacement.oid);
 return false;
});`);
const {session}=await importLivesnap(saved);
try {
    const observation = await session.step('<');
    assert.match(observation.screen.cells[0].map(cell => cell.ch).join(''), /the unlocked Jewel-Encrusted Egg\./);
    const result = await session.exportLivesnap();
    const egg = Object.values(result.game.parts.global.entities.objects)
        .find(row => row.artifact === 'mod:quendor:egg_artifact');
    assert.equal(egg.placement.kind, 'hero-inventory');
    assert.equal(egg.condition.locked, true);
    assert.equal(egg.knownLock, true);
    assert.equal(egg.nameSource, 'artifact');
    const resumed = await importLivesnap(result);
    try { assert.deepEqual(await resumed.session.exportLivesnap(), result); }
    finally { await resumed.session.close(); }
} finally {
    session.close();
}

// Wizard wishes take the native naming route, independently of api.createObject.
for (const identified of [true, false]) {
    const wish = structuredClone(saved), module = wish.config.jsModules[0];
    if (!identified) module.files[module.entry] = module.files[module.entry].replace('identified: true', 'identified: false');
    const {session: wishing} = await importLivesnap(wish);
    try {
        let page;
        for (const key of '\x17locked The Jewel-Encrusted Egg\n') page = await wishing.step(key);
        const message = page.screen.cells[0].map(cell => cell.ch).join('');
        assert.match(message, identified ? /the locked Jewel-Encrusted Egg\./ : /a jeweled egg named the Jewel-Encrusted Egg\./);
        const checkpoint = await wishing.exportLivesnap();
        const egg = Object.values(checkpoint.game.parts.global.entities.objects).find(obj => obj.artifact === 'mod:quendor:egg_artifact');
        assert.equal(egg.condition.locked, true);
        assert.equal(!!egg.knownBuc, false);
        assert.equal(!!egg.knownErosionProof, identified);
        assert.equal(!!egg.knownContents, identified);
        assert.equal(!!egg.knownLock, identified);
    } finally { await wishing.close(); }
}

// Teleporting inside a listener can invoke a second listener when the hero lands.
const nested = JSON.parse(fs.readFileSync('phase2/example/quendor.livesnap.json'));
nested.config.nethackrc = nested.config.nethackrc.replace('!autopickup', 'autopickup');
nested.game.parts.global.gameplayFlags.pickup = true;
const nestedModule = nested.config.jsModules[0];
nestedModule.files[nestedModule.entry] = nestedModule.files[nestedModule.entry].replace(
    'export function install(api) {', `export function install(api) {
    let climbs = 0, pickups = 0;
    const trace = mark => api.state.set('trace', [...(api.state.get('trace') ?? []), mark]);
    api.on('hero_climb', async () => {
        trace(++climbs);
        trace('before teleport');
        const invalid = await api.teleport(0, 0).catch(error => error.name);
        const message = await api.pline('Collecting the gold.').then(value => typeof value);
        const angered = await api.monster.anger(0).then(value => value);
        api.state.set('types', [invalid, message, angered, typeof api.rn2(1),
            typeof api.map.isLit(34,9), api.markPrize(0)]);
        await api.createObject({id:'gold piece', quantity:3}, 34, 9);
        await api.teleport(34, 9);
        await api.createObject({id:'rock'}, 35, 9).then(rock => api.state.set('rock', rock.oid));
        trace('after teleport');
        return false;
    });
    api.on('pickup', async () => {
        trace(++pickups);
        trace('before question');
        await api.yn('Keep the gold?').then(trace);
        trace(await api.yn('Confirm?'));
    });`);
const {session: collecting, observation: initial} = await importLivesnap(nested);
try {
    const top = page => page.screen.cells[0].map(cell => cell.ch).join('').trimEnd();
    assert.equal(top(await collecting.step('<')), 'Collecting the gold.  $ - 3 gold pieces.--More--');
    assert.equal(top(await collecting.step(' ')), 'Keep the gold? [yn] (n)');
    assert.equal(top(await collecting.step('x')), 'Keep the gold? [yn] (n)');
    assert.equal(top(await collecting.step('y')), 'Confirm? [yn] (n)');
    const completed = await collecting.step('n');
    assert.equal(completed.phase, 'command');
    const {game} = await collecting.exportLivesnap();
    const {global} = game.parts;
    const state = Object.values(global.extensions)[0].moduleState.quendor;
    assert.deepEqual(state.types, ['TypeError', 'undefined', false, 'number', 'boolean', false]);
    assert.deepEqual(state.trace, [1, 'before teleport', 1, 'before question', 'y', 'n', 'after teleport']);
    assert.deepEqual(global.hero.position, [34, 9]);
    const level = game.parts[game.manifest.currentLevel];
    const rock = level.entities.objects['object:' + state.rock];
    assert.equal(rock.type, 'rock');
    assert.deepEqual(rock.position, [35, 9]);
    const gold = Object.values(global.entities.objects).filter(obj => obj.type === 'gold piece');
    assert.deepEqual(gold.map(obj => [obj.quantity, obj.placement.kind]), [['3', 'hero-inventory']]);
    assert.deepEqual((await collecting.step('\x1a')).screen, initial.screen);
    const undone = (await collecting.exportLivesnap()).game.parts.global;
    assert.deepEqual(undone.hero.position, [32, 9]);
    assert.equal(Object.values(undone.extensions)[0].moduleState.quendor.trace, undefined);
    let redone;
    for (const key of '#redo\n') redone = await collecting.step(key);
    assert.deepEqual(redone.screen, completed.screen);
    assert.deepEqual((await collecting.exportLivesnap()).game.parts.global, global);
    assert.equal((await collecting.step('.')).phase, 'command');
    const continued = (await collecting.exportLivesnap()).game.parts.global;
    assert.deepEqual(Object.values(continued.extensions)[0].moduleState.quendor.trace, state.trace);
} finally { await collecting.close(); }
