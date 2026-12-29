import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as adapter from '../phase2-adapter.mjs';
const {createSession, importLivesnap} = adapter;

const fixture = new URL('../phase2/example/quendor.livesnap.json', import.meta.url);
const moduleState = 'ai.mazesofmenace.phase2.modules.v1';
const quarry = 'level:71';
const seam = 19 * 80 + 41;
const hall = 8 * 80 + 69;

async function command(record, keys, messages = []) {
    const { session } = await importLivesnap(record);
    try {
        let observation;
        for (const key of keys) observation = await session.step(key);
        for (let i = 0; i < 12; i++) {
            messages.push(observation.screen.cells[0].map(cell => cell.ch).join('').trim());
            if (observation.phase === 'command') break;
            observation = await session.step(' ');
        }
        assert.equal(observation.phase, 'command');
        return await session.exportLivesnap();
    } finally {
        await session.close();
    }
}

// Enter through native wizard level teleport so both native generation and the
// Quarry builder must work after importing the supplied checkpoint.
const initial = JSON.parse(await readFile(fixture, 'utf8'));
{
    const record = structuredClone(initial), level = record.game.manifest.currentLevel;
    const descriptions = save => save.game.parts[level].extensions['ai.mazesofmenace.phase2.map-descriptions.v1'].descriptions;
    descriptions(record).push({position:[79,20], text:'discarded landmark'});
    const rebuilt = descriptions(await command(record, '#wizmakemap\n'));
    assert.ok(rebuilt.some(row => row.text === 'a long lever'));
    assert.ok(rebuilt.every(row => row.text !== 'discarded landmark'));
}
// Native Oracle arrivals after declaring each region on dungeon level 1.
for (const [operation, landing, upStairs] of [
    ["teleport_region({region:[16,13,16,13],region_islev:true,dir:'down'})", [16,13], 1],
    ["levregion({region:[1,0,79,20],region_islev:true,type:'stair-up'})", [64,12], 2]
]) {
    const id = 'probe', entry = 'index.mjs';
    const files = {'module.json':JSON.stringify({id,entry,name:'Probe',version:1,description:'',defaultEnabled:true}),
        [entry]:`export function install(api) { api.on('cmd_before', async cmd => {
            if (cmd !== 'search') return;
            api.rn2(3); api.rn2(2); // Native wizard Lua startup draws.
            await api.des.${operation};
            return false;
        }); }`};
    const config = {seed:5064,datetime:'20260502120000',tzOffset:0,jsModules:[{id,entry,files}],
        nethackrc:'OPTIONS=name:wizard,role:Wizard,race:human,gender:male,align:neutral,playmode:debug\n'
            + 'OPTIONS=!autopickup,!legacy,!tutorial,symset:DECgraphics,mods:probe\n'
            + 'OPTIONS=disclose:-i -a -v -g -c -o,whatis_filter:view\n'};
    const original = await createSession(config);
    try {
        let obs = original.observation;
        for (let i=0; i<12 && obs.phase==='prompt'; i++) obs = await original.session.step(' ');
        assert.equal(obs.phase,'command');
        await original.session.step('s');
        const extension = 'org.nethack.pending-level-regions';
        await original.session.step('\x1a');
        for (const key of '#redo\n') await original.session.step(key);
        for (const session of [original.session]) {
            for (const key of '\x16oracle\n') obs = await session.step(key);
            for (let i=0; i<12 && obs.phase==='prompt'; i++) obs = await session.step(' ');
            assert.equal(obs.phase,'command');
            const {game} = await session.exportLivesnap();
            assert.equal(game.parts.global.extensions[extension],undefined);
            assert.deepEqual(game.parts.global.hero.position, landing);
            const stairs = Object.values(game.parts[game.manifest.currentLevel].entities.stairs);
            assert.equal(stairs.filter(stair => stair.up).length, upStairs);
        }
    } finally { await original.session.close(); }
}
{
    const record = structuredClone(initial), mod = record.config.jsModules[0];
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before', async command => {
            if (command !== 'search') return;
            await api.des.map({x:20,y:5,map:'FF\\nT#',lit:true});
            const x=24, y=5, area=api.selection.area(x,y,x+1,y+1);
            const results = [await api.des.terrain({selection:area,typ:'F',lit:1})];
            const cell = (x,y) => api.map.getmap(x,y);
            const bars = [[x,y],[x+1,y],[x,y+1],[x+1,y+1]].every(([i,j])=>{
                const tile=cell(i,j); return tile.typ_name==='iron bars' && tile.lit && tile.horizontal;
            });
            results.push(await api.des.terrain(x,y,'.'), await api.des.terrain([x+1,y],'#'),
                await api.des.terrain({x,y:y+1,typ:'T'}), await api.des.terrain({coord:[x+1,y+1],typ:'S'}));
            const types=[cell(x,y),cell(x+1,y),cell(x,y+1),cell(x+1,y+1)].map(tile=>tile.typ_name);
            results.push(await api.des.terrain(area,'.'));
            await api.des.terrain(x,y,'F');
            await api.des.terrain(x+1,y,'T');
            await api.des.terrain(x,y+1,'|');
            results.push(await api.des.non_diggable(api.selection.area(x,y,x+1,y)),
                await api.des.non_passwall(area));
            results.push(await api.des.door('locked',26,5), await api.des.feature({type:'sink',x:27,y:5,ring:true}),
                await api.des.stair('up',28,5), await api.des.ladder({dir:'up',coord:[29,5]}),
                await api.des.engraving({coord:[30,5],type:'burn',text:'Elbereth',degrade:false,guardobjects:true}));
            results.push(await api.des.level_flags('nommap','nomongen','hot','cold'));
            const center=api.selection.area(11,5,11,5);
            const lights=()=>[3,4,5,6,7].map(y=>[9,10,11,12,13].map(x=>Number(cell(x,y).lit)).join(''));
            await api.des.region({region:[9,3,13,7],lit:0,contents:()=>{throw Error('lighting invoked contents')}});
            await api.des.region(center,'lit');
            const lit=lights();
            await api.des.region(center,'unlit');
            api.state.set('regionLights',[lit,lights()]);
            await api.des.region({region:[12,4,15,7],lit:1,arrival_room:true,joined:false,contents:async room=>{
                api.state.set('createdRoom',room);
                if (await api.yn('Place a door?') === 'y') await api.des.door('closed',13,5);
            }});
            api.state.set('placements',[cell(26,5).flags.locked,cell(27,5).flags.ring,cell(28,5).flags.up,cell(29,5).flags.up]);
            api.state.set('terrainCheck',[bars,types,results.every(value=>value===undefined),cell(x+1,y+1).typ_name]);
        });`);
    const {session} = await importLivesnap(record);
    try {
        const start = await session.exportLivesnap();
        assert.equal((await session.step('s')).phase,'prompt');
        await session.step('y');
        const changed = await session.exportLivesnap();
        assert.deepEqual(changed.game.parts.global.extensions[moduleState].moduleState.quendor.terrainCheck,
            [true,['room','corridor','tree','secret door'],true,'room']);
        const level = changed.game.manifest.currentLevel;
        const {entities,map,flags} = changed.game.parts[level], columns = map.columns;
        const room = changed.game.parts[level].rooms[changed.game.parts[level].roomOrder.at(-1)];
        assert.equal(room.doorCount,1);
        assert.deepEqual(changed.game.parts[level].doors[room.firstDoorIndex],[13,5]);
        assert.deepEqual(changed.game.parts.global.extensions[moduleState].moduleState.quendor.createdRoom,
            {width:4,height:4,region:{x1:12,y1:4,x2:15,y2:7},lit:true,irregular:false,needjoining:false,type:'ordinary'});
        assert.ok(flags.noMagicMapping && flags.hardFloor && flags.noTeleport);
        assert.equal(flags.temperature,-1);
        assert.ok(!flags.randomMonsterGeneration);
        assert.deepEqual(changed.game.parts.global.extensions[moduleState].moduleState.quendor.placements,[true,true,true,true]);
        assert.deepEqual(changed.game.parts.global.extensions[moduleState].moduleState.quendor.regionLights,
            [['00000','01110','01110','01110','00000'],['00000','01110','01010','01110','00000']]);
        assert.deepEqual(columns.terrain.slice(420,422),['iron bars','iron bars']);
        assert.deepEqual(columns.terrain.slice(500,502),['tree','corridor']);
        assert.ok([420,421,500,501].every(i => columns.lit[i]));
        assert.deepEqual(columns.terrain.slice(426,430),['door','sink','stairs','ladder']);
        const engraving = Object.values(entities.engravings).find(e=>e.position[0]===30 && e.position[1]===5);
        assert.equal(engraving.actualText,'Elbereth');
        assert.ok(engraving.wipeproof && engraving.guardsObjects);
        for (const key of ['wallNonDiggable','wallNonPassable']) {
            const expected = start.game.parts[level].map.columns[key].slice();
            expected[5*80+24] = expected[5*80+25] = true;
            if (key === 'wallNonPassable') expected[6*80+24] = true;
            assert.deepEqual(columns[key],expected);
        }
        await session.step('\x1a');
        assert.deepEqual(await session.exportLivesnap(),start);
        for (const key of '#redo\n') await session.step(key);
        assert.deepEqual(await session.exportLivesnap(),changed);
        const resumed = await importLivesnap(changed);
        try {
            assert.deepEqual(await session.step('.'),await resumed.session.step('.'));
            assert.deepEqual(await session.exportLivesnap(),await resumed.session.exportLivesnap());
        } finally { await resumed.session.close(); }
        await session.step('\x1a');
        await session.step('\x1a');
        const fresh = await importLivesnap(record);
        try {
            for (const key of 'sn#redo\n.') assert.deepEqual(await session.step(key),await fresh.session.step(key));
            const branch = (await session.exportLivesnap()).game.parts[level];
            assert.equal(branch.rooms[branch.roomOrder.at(-1)].doorCount,0);
            assert.deepEqual(branch,(await fresh.session.exportLivesnap()).game.parts[level]);
        } finally { await fresh.session.close(); }
    } finally { await session.close(); }
}
{
    const record = structuredClone(initial), mod = record.config.jsModules[0];
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before', async cmd => {
            if (cmd !== 'search') return;
            const chest = await api.des.object({id:'chest',x:20,y:5,contents:async chest => {
                if (await api.yn('Pack the sack?') === 'y')
                    await api.des.object({id:'sack',contents:async () => {
                        await api.des.object({id:'rock',quantity:3});
                    }});
                api.state.set('boxId',chest.oid);
            }});
            const arrows = {id:'arrow',spe:0,buc:'uncursed',x:24,y:5};
            await api.des.object({...arrows,quantity:3});
            const stack = await api.des.object({...arrows,quantity:4});
            api.state.set('floorStack',[stack.oid,stack.quantity,api.objects_at(24,5).some(o=>o.oid===stack.oid)]);
            const soldier = await api.des.monster({id:'soldier',x:22,y:5,inventory:async mon => {
                await api.des.object({id:'plate mail',spe:0,buc:'uncursed'});
                api.state.set('soldierId',mon.mid);
            }});
            api.state.set('placed',[chest.oid,soldier.mid]);
            return false;
        });`);
    const {session} = await importLivesnap(record);
    try {
        assert.equal((await session.step('s')).phase,'prompt');
        await session.step('y');
        const saved = await session.exportLivesnap(), {parts,manifest} = saved.game;
        const {monsters,objects} = parts[manifest.currentLevel].entities;
        const state = parts.global.extensions[moduleState].moduleState.quendor;
        assert.deepEqual(state.placed,[state.boxId,state.soldierId]);
        const floorStack = Object.values(objects).find(o=>o.type==='arrow' && o.position?.join(',')==='24,5');
        assert.deepEqual(state.floorStack,[Number(floorStack.id.slice(7)),7,true]);
        const box = objects['object:'+state.boxId], bag = objects[box.contents[0]];
        assert.equal(bag.type,'sack');
        assert.equal(objects[bag.contents[0]].quantity,'3');
        const armor = objects[monsters['monster:'+state.soldierId].inventory[0]];
        assert.equal(armor.type,'plate mail');
        assert.equal(armor.wornMask,'1');
        for (const key of '\x1a#redo\n') await session.step(key);
        assert.deepEqual(await session.exportLivesnap(),saved);
        await session.step('\x1a');
        for (const key of 'sn#redo\n') await session.step(key);
        const branch = (await session.exportLivesnap()).game;
        assert.deepEqual(branch.parts[branch.manifest.currentLevel].entities.objects[box.id].contents ?? [],[]);
    } finally { await session.close(); }
}
{
    const wrapped = structuredClone(initial), mod = wrapped.config.jsModules[0];
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        const hero = api.hero;
        api.hero = () => ({...hero(), x:0, level:'module-side'});
        api.on('hero_step', event => {
            const {dungeon, level} = hero();
            api.state.set('stepOrigin', {...event, heroLocation:[dungeon,level]});
            return false;
        });
    `);
    const result = await command(wrapped, 'h');
    assert.deepEqual(result.game.parts.global.extensions[moduleState].moduleState.quendor.stepOrigin,
        {from:{x:32,y:9}, to:{x:31,y:9}, level:'colossal-cave', heroLocation:['Sokoban','colossal-cave']});
}
{
    const record = structuredClone(initial), mod = record.config.jsModules[0];
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before',async cmd=>{
            if (cmd!=='search' && cmd!=='wait') return;
            await api.des.level_init(cmd==='search' ? {style:'solidfill',fg:'#'} : {style:'solidfill',fg:'.',lit:true});
            return false;
        });`);
    const {session} = await importLivesnap(record);
    try {
        const start = await session.exportLivesnap();
        for (const [key,terrain] of [['s','corridor'],['.','room']]) {
            const {rng} = await session.step(key);
            assert.deepEqual(rng,key==='s' ? ['rn2(2)=1'] : []);
            const changed = await session.exportLivesnap();
            const {columns} = changed.game.parts[changed.game.manifest.currentLevel].map;
            for (const [x,y] of [[4,4],[30,5],[50,14],[70,18]]) {
                assert.equal(columns.terrain[y*80+x],terrain);
                assert.equal(columns.lit[y*80+x],true);
            }
            await session.step('\x1a');
            assert.deepEqual(await session.exportLivesnap(),start);
            for (const k of '#redo\n') await session.step(k);
            assert.deepEqual(await session.exportLivesnap(),changed);
            await session.step('\x1a');
            assert.deepEqual(await session.exportLivesnap(),start);
        }
    } finally { await session.close(); }
}
// Restrict the two-square arrival region to one square, then exclude both.
for (const [firstExcludedX,landing] of [[null,[25,5]], [25,[24,5]], [24,null]]) {
    const record = structuredClone(initial), level = record.game.parts[record.game.manifest.currentLevel];
    level.arrival.upDestination.area = {lowX:24,lowY:5,highX:25,highY:5};
    const mod = record.config.jsModules[0];
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before',async cmd=>{
            if (cmd!=='search') return;
            if (${firstExcludedX !== null}) await api.des.exclusion({type:'teleport-up',region:[${firstExcludedX},5,25,5]});
            await api.teleport();
            return true;
        });`);
    const messages = [], after = await command(record,'s',messages);
    assert.deepEqual(after.game.parts.global.hero.position,landing ?? record.game.parts.global.hero.position);
    if (!landing) assert.ok(messages.some(text => text.includes("Couldn't place lregion type 4!")));
}
// Opening the hero's wall before a random teleport must not apply arrival effects at the source.
{
    const record = structuredClone(initial), hero = record.game.parts.global.hero;
    const level = record.game.parts[record.game.manifest.currentLevel], [x,y] = hero.position;
    const tile = y * 80 + x, columns = level.map.columns;
    columns.terrain[tile] = 'vertical wall';
    columns.orientation[tile] = 'vertical';
    columns.wallMode[tile] = 1;
    hero.properties['pass through walls'].intrinsic = hero.properties.levitation.intrinsic =
        hero.properties.levitation.blocked = '268435456';
    level.arrival.upDestination.area = {lowX:24,lowY:5,highX:24,highY:5};
    const mod = record.config.jsModules[0];
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('hero_climb', async () => {
            await api.map.setTerrain(${x}, ${y}, 'floor');
            await api.teleport();
            return false;
        });`);
    const messages = [], after = await command(record, '<', messages);
    assert.deepEqual(after.game.parts.global.hero.position, [24,5]);
    assert.ok(!messages.some(message => message.includes('start to float')));
}
// Removing the target of an interrupted lock attempt must clear its saved reference.
for (const operation of ["sendObject(39, 'white-house')", "consume(39)"]) {
    const record = structuredClone(initial), mod = record.config.jsModules[0];
    const level = record.game.parts[record.game.manifest.currentLevel];
    const box = level.entities.objects['object:39'];
    box.type = 'mod:quendor:mailbox';
    delete box.novelIndex;
    box.condition.locked = true;
    record.game.parts.global.commandContext.lockAttempt = {
        box: {$ref: level.partId + '#/entities/objects/' + box.id}, usedTurns: 1,
        successChance: 37, method: {kind: 'picking', tool: 'lock pick'}
    };
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before', async cmd => {
            if (cmd !== 'search') return;
            if (!await api.${operation}) throw Error('Could not remove the box');
            return 'handled';
        });`);
    const after = await command(record, 's');
    assert.equal(after.game.parts.global.commandContext.lockAttempt, undefined);
}
// The punishment ball and chain can both be on the floor while worn by the hero.
{
    const scroll = structuredClone(initial);
    const item = Object.values(scroll.game.parts.global.entities.objects).find(o => o.inventoryLetter === 'd');
    Object.assign(item, {type:'scroll of punishment', cursed:true});
    const punished = await command(scroll, 'rd');
    const {punishment} = punished.game.parts.global.hero;
    const level = punished.game.parts[punished.game.manifest.currentLevel];
    const ids = ['ball','chain'].map(key => punishment[key].$ref.split('/').at(-1));
    const mod = punished.config.jsModules[0];
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before', async cmd => {
            if (cmd !== 'search') return;
            for (const id of ${JSON.stringify(ids.map(id => Number(id.split(':')[1])))})
                if (await api.sendObject(id, 'white-house')) throw Error('Sent an attached punishment object');
            const {x,y} = api.hero();
            const loose = await api.createObject({id:'heavy iron ball'}, x, y);
            if (!await api.sendObject(loose.oid, 'white-house')) throw Error('Could not send a loose ball');
            return 'handled';
        });`);
    const after = await command(punished, 's');
    assert.deepEqual(after.game.parts.global.hero.punishment, punishment);
    for (const id of ids) assert.deepEqual(after.game.parts[level.levelId].entities.objects[id], level.entities.objects[id]);
}
{
    const record = structuredClone(initial);
    const rows = save => save.game.parts[save.game.manifest.currentLevel].extensions['ai.mazesofmenace.phase2.map-descriptions.v1'].descriptions;
    rows(record)[0].color = 'light blue';
    const saved = await command(record, '\x12');
    assert.deepEqual(rows(saved), rows(record));
    rows(record)[0].color = rows(saved)[0].color = 'bright blue';
    assert.deepEqual(await command(record, '\x12'), saved);
}

// A remembered module object still matches its prototype glyph outside sight.
{
    const house = await command(initial, '\x165\n');
    house.game.parts.global.hero.position = [16,10];
    const seen = await command(house, '\x12');
    seen.game.parts.global.hero.position = [35,9];
    const {session} = await importLivesnap(seen);
    try {
        for (const key of '\x12;' + 'h'.repeat(18)) await session.step(key);
        for (const key of 'h.') {
            const look = await session.step(key);
            assert.match(look.screen.cells[0].map(cell => cell.ch).join(''), /a mailbox/);
            assert.deepEqual(look.rng, []);
        }
    } finally { await session.close(); }
}

const landmark = structuredClone(initial), landmarkModule = landmark.config.jsModules[0];
landmarkModule.files[landmarkModule.entry] = landmarkModule.files[landmarkModule.entry].replace(
    'export function install(api) {', `export function install(api) {
    api.on('hero_climb', async () => {
        const plaque = {x:34, y:9, text:'a silver ☾ marker', glyph:'!', color:'yellow'};
        await api.des.map_description(plaque);
        try { await api.des.map_description({...plaque, text:'replacement'}); }
        catch (error) { if (error instanceof TypeError) return false; throw error; }
        throw Error('Accepted a duplicate map description');
    });`);
const plaques = await importLivesnap(landmark);
try {
    const view = await plaques.session.step('<');
    assert.deepEqual(view.screen.cells[10][33], {ch:'!', color:11, attr:0});
    const saved = await plaques.session.exportLivesnap();
    const rows = saved.game.parts[saved.game.manifest.currentLevel].extensions['ai.mazesofmenace.phase2.map-descriptions.v1'].descriptions;
    assert.equal(rows.find(row => row.position[0] === 34 && row.position[1] === 9).text, 'a silver ☾ marker');
    assert.deepEqual((await plaques.session.step('\x1a')).screen, plaques.observation.screen);
    for (const key of '#redo\n') await plaques.session.step(key);
    assert.deepEqual(await plaques.session.exportLivesnap(), saved);
    let looking;
    for (const key of ';ll') looking = await plaques.session.step(key);
    assert.equal(looking.screen.cells[0].map(cell => cell.ch).join('').trimEnd(), 'a silver     marker');
    // Farlook names the overlaid symbol, not the floor beneath it.
    looking = await plaques.session.step('.');
    const farlook = looking.screen.cells[0].map(cell => cell.ch).join('').trimEnd();
    assert.match(farlook, /^! {8}\S.*\(a silver     marker\)$/, farlook);
} finally { await plaques.session.close(); }

const bumpTravel = structuredClone(initial), bumpModule = bumpTravel.config.jsModules[0];
bumpModule.files[bumpModule.entry] = bumpModule.files[bumpModule.entry].replace('export function install(api) {',
    "export function install(api) { api.on('hero_bump', () => api.transfer('dungeon:0:1', ''));");
const stayed = await command(initial,'k'), traveled = await command(bumpTravel,'k');
assert.equal(stayed.game.manifest.currentLevel, initial.game.manifest.currentLevel);
assert.equal(stayed.game.parts.global.time.moves, initial.game.parts.global.time.moves);
assert.equal(traveled.game.manifest.currentLevel, 'level:1');
assert.equal(BigInt(traveled.game.parts.global.time.moves), BigInt(initial.game.parts.global.time.moves) + 1n);

// A target outside the map can alias another square when flattened to y*80+x.
for (const tuple of [[31,9,111,8],[0,9,31,9],[31,9,31,9,1]]) {
    const bad = structuredClone(initial);
    bad.game.parts.global.extensions[moduleState].moduleState.quendor.mirror_targets = [tuple];
    await assert.rejects(importLivesnap(bad), /Invalid reflection/);
}

// Empty reflections must not repaint the cleared Mirror Box during engulfment.
{
    const record = structuredClone(initial), {parts, manifest} = record.game;
    parts.global.hero.position = [40,9];
    const monsters = Object.values(parts[manifest.currentLevel].entities.monsters);
    Object.assign(monsters.find(m => m.species === 'gnome zombie'), {
        species:'dust vortex', position:[41,9], level:20, hitPoints:100, maximumHitPoints:100
    });
    const {session} = await importLivesnap(record);
    try {
        for (const key of '\x12m.m.') await session.step(key);
        const view = await session.step(' ');
        assert.equal((await session.exportLivesnap()).game.parts.global.hero.swallowing.active, true);
        for (const row of view.screen.cells.slice(10,13))
            assert.equal(row.slice(27,32).map(c => c.ch).join(''), '     ');
    } finally { await session.close(); }
}

// Hold one reflection across a handoff; the regular Mirror Box listener
// otherwise clears and registers its targets at the next end_turn.
const mirrorSave=structuredClone(initial), mirrorModule=mirrorSave.config.jsModules[0];
const mirrorFile=Object.keys(mirrorModule.files).find(path=>path.endsWith('/mirror.mjs'));
mirrorModule.files[mirrorFile]=mirrorModule.files[mirrorFile].replace("api.on('end_turn', () => updateReflections(api));",`
    api.on('end_turn',async()=>{
        if(api.state.get('mirror_targets')?.length)return;
        const {x,y}=api.hero(), target=[x,y,x-2,y];
        await api.map.reflect(...target);
        api.state.set('mirror_targets',[target]);
    });`);
mirrorSave.game.parts.global.hero.properties.hallucination.intrinsic='100';
const reflecting=await importLivesnap(mirrorSave);
try {
    const atMirror=await reflecting.session.step('.');
    const saved=await reflecting.session.exportLivesnap();
    assert.equal(saved.game.parts.global.extensions[moduleState].moduleState.quendor.mirror_targets.length,1);
    const copy=await importLivesnap(saved);
    try {
        assert.deepEqual(copy.observation.screen,atMirror.screen);
        for(const key of 'i\x1bh.')assert.deepEqual(await copy.session.step(key),await reflecting.session.step(key));
        assert.deepEqual((await copy.session.exportLivesnap()).game.parts.global.rng,
            (await reflecting.session.exportLivesnap()).game.parts.global.rng);
    } finally {await copy.session.close();}
} finally {await reflecting.session.close();}
// Removing the reflected object reveals the actors or floor object beneath its images.
const actors = structuredClone(initial), actorModule = actors.config.jsModules[0];
const source = Object.keys(actorModule.files).find(path => path.endsWith('/mirror.mjs'));
actorModule.files[source] = actorModule.files[source].replace(
    "api.on('end_turn', () => updateReflections(api));", '');
actorModule.files[actorModule.entry] = actorModule.files[actorModule.entry].replace(
    'export function install(api) {', `export function install(api) {
    api.on('hero_climb', async () => {
        const id = api.state.get('mirror_coin');
        if (id) {
            await api.consume(id);
            await api.yn('What do you see?');
        } else {
            if (api.state.get('mirror_rock')) await api.createObject({id:'rock'},31,9);
            const coin = await api.createObject({id:'gold piece'}, 34, 9);
            api.state.set('mirror_coin', coin.oid);
            const targets = [[34,9,31,9], [34,9,32,9]];
            for (const target of targets) await api.map.reflect(...target);
            api.state.set('mirror_targets', targets);
        }
        return false;
    });`);
const zombie = Object.values(actors.game.parts[actors.game.manifest.currentLevel].entities.monsters)
    .find(mon => mon.species === 'gnome zombie');
zombie.position = [31,9];
zombie.frozenTurns = 24;
zombie.statuses.canMove = false;
for (const [hallucinating,heroMemory] of [[false,true],[true,true],[false,false]]) {
    actors.game.parts.global.hero.properties.hallucination.intrinsic=hallucinating ? '100' : '0';
    if (!heroMemory) {
        actors.game.parts[actors.game.manifest.currentLevel].flags.heroMemory=false;
        actors.game.parts.global.extensions[moduleState].moduleState.quendor.mirror_rock=true;
        zombie.position=[46,6];
    }
    const live = await importLivesnap(actors);
    try {
        await live.session.step('\x12');
        const image = await live.session.step('<');
        const glyphs = observation => observation.screen.cells[10].slice(30,32).map(cell => cell.ch).join('');
        assert.equal(glyphs(image), hallucinating ? ')%' : '$$');
        const saved = await live.session.exportLivesnap(), key = 'org.nethack.reflection-backing-glyphs';
        const level = saved.game.parts[saved.game.manifest.currentLevel];
        assert.equal(level.extensions?.[key],undefined);
        {
            const steps = [];
            for (const key of '<y.') {
                const expected = await live.session.step(key);
                steps.push([key, expected]);
                if (!hallucinating || key === '<') assert.equal(glyphs(expected), hallucinating ? 'D@' : heroMemory ? 'Z@' : '*@');
            }
            const end = await live.session.exportLivesnap();
            // Rewind again after Redo and actually remove the coin on a new branch.
            async function rewind() {
                await live.session.step('2');
                assert.deepEqual((await live.session.step('\x1a')).screen, image.screen);
                assert.deepEqual(await live.session.exportLivesnap(), saved);
            }
            await rewind();
            for (const key of '#redo 2\n') await live.session.step(key);
            assert.deepEqual(await live.session.exportLivesnap(), end);
            await rewind();
            for (const [key, expected] of steps) assert.deepEqual(await live.session.step(key), expected);
            end.game.parts.global.hero.conduct.reserved1++;
            assert.deepEqual(await live.session.exportLivesnap(), end);
        }
    } finally { await live.session.close(); }
}
let record = await command(initial, '\x168\n');
assert.equal(record.game.manifest.currentLevel, quarry);
assert.equal(record.game.parts[quarry].map.columns.terrain[seam], 'secret door');

// A hall boulder has filled the first hole. The stock end-turn listener sees
// the newly closed hall door and resets the puzzle while the hero is outside.
{
    const plugged = structuredClone(record), board = plugged.game.parts[quarry];
    const puzzle = plugged.game.parts.global.extensions[moduleState].moduleState.quendor;
    const [{x,y}] = puzzle.hall_holes, hole = 'trap:'+x+':'+y, block = 'object:'+puzzle.hall_boulders[0];
    delete board.entities.traps[hole];
    board.ordering.traps = board.ordering.traps.filter(id => id !== hole);
    delete board.entities.objects[block];
    board.ordering.floorObjects = board.ordering.floorObjects.filter(id => id !== block);
    for (const pile of board.ordering.piles) pile.objects = pile.objects.filter(id => id !== block);
    board.ordering.piles = board.ordering.piles.filter(pile => pile.objects.length);
    puzzle.hall_filled = [{x,y}];
    puzzle.hall_door_closed = false;
    const reset = await command(plugged,'.'), restored = reset.game.parts[quarry];
    assert.deepEqual(restored.entities.traps[hole],record.game.parts[quarry].entities.traps[hole]);
    assert.deepEqual(restored.flags,board.flags);
    const resetPuzzle = reset.game.parts.global.extensions[moduleState].moduleState.quendor;
    assert.deepEqual(resetPuzzle.hall_filled,[]);
    assert.deepEqual(resetPuzzle.hall_boulders.map(id => restored.entities.objects['object:'+id].position),
        puzzle.hall_starts.map(({x,y}) => [x,y]));
}

// Position the hero next to the seam and inside the hall. The normal turn
// boundary runs Quendor's listeners; each call starts a fresh engine.
function place(x, y) {
    const hero = record.game.parts.global.hero;
    hero.position = [x,y];
    hero.previousPosition = [x,y];
}
place(40,19);
record = await command(record, '.');
assert.equal(record.game.parts[quarry].map.columns.doorState[seam], 'closed');
assert.equal(record.game.parts.global.extensions[moduleState].moduleState.quendor.quarry_passage_found, true);
assert.equal(record.game.parts[quarry].map.columns.seenDirections[hall], 0);
record.game.parts[quarry].entities.traps['trap:69:8'].seen = false;

place(52,8);
record = await command(record, '.');
const mapped = record.game.parts[quarry];
assert.equal(mapped.map.columns.doorState[seam], 'closed');
assert.equal(mapped.map.columns.seenDirections[hall], 255);
assert.equal(mapped.entities.traps['trap:69:8'].seen, true);
assert.equal(record.game.parts.global.extensions[moduleState].moduleState.quendor.puzzle_hall_mapped, true);

place(27,17);
const messages = [];
record = await command(record, '<', messages);
assert.match(messages.join(' '), /egg drops out of the tree/);
const level = record.game.parts[quarry];
assert.equal(level.map.columns.seenDirections[hall], 255);
const eggs = Object.values(level.entities.objects).filter(object => object.artifact === 'mod:quendor:egg_artifact');
assert.equal(eggs.length, 1);
const [egg] = eggs;
assert.deepEqual(egg.position, [27,17]);
assert.equal(egg.condition.locked, true);
assert.equal(egg.knownLock ?? false, false);
assert.equal(egg.knownBuc ?? false, false);
assert.equal(egg.knownContents, true);
const { session: restored } = await importLivesnap(record);
try {
    const saved = await restored.exportLivesnap();
    assert.deepEqual(saved.game.parts[quarry].entities.objects[egg.id], egg);
} finally {
    await restored.close();
}
console.log('Quarry generation, seam discovery, hall mapping and the locked egg survive independent handoffs.');

// The module creates floating support before teleporting in the same callback.
const raft = structuredClone(record);
const module = raft.config.jsModules[0];
module.files[module.entry] = module.files[module.entry].replace('export function install(api) {', `export function install(api) {
    api.on('hero_climb', async () => {
        api.state.set('quarry_raft',[5,1]);
        api.state.set('landed', await api.teleport(5,1));
        return false;
    });
`);
const landed = await command(raft,'<');
assert.deepEqual(landed.game.parts.global.hero.position,[5,1]);
assert.ok(!landed.game.parts.global.hero.inWater);
assert.equal(landed.game.parts.global.extensions[moduleState].moduleState.quendor.landed, true);

// WATER is distinct from POOL and MOAT in the landing rules.
const deepWater = structuredClone(raft);
deepWater.game.parts[quarry].map.columns.terrain[85] = 'water';
const refused = await command(deepWater, '<');
assert.deepEqual(refused.game.parts.global.hero.position, deepWater.game.parts.global.hero.position);
assert.equal(refused.game.parts.global.extensions[moduleState].moduleState.quendor.landed, false);

// A saved raft coordinate in stone cannot bypass a blocked transfer landing.
const blocked = structuredClone(initial), blockedMod = blocked.config.jsModules[0];
blockedMod.files[blockedMod.entry] = blockedMod.files[blockedMod.entry].replace('export function install(api) {', `export function install(api) {
    api.on('hero_climb', async () => {
        await api.transfer('quarry', '', [1,0]);
        return false;
    });
    api.on('level_travel', () => api.state.set('quarry_raft', [1,0]));`);
const diverted = await command(blocked, '<');
assert.equal(diverted.game.parts[quarry].map.columns.terrain[1], 'stone');
assert.deepEqual(diverted.game.parts.global.hero.position, [3,2]);

// Mark the egg as abandoned, as if the hero had picked it up and dropped it.
// The module's actual level_leave hook sends it, and its level_travel hook
// retrieves it from the floor and puts it in the pirate's sack on arrival.
const abandoned = structuredClone(record);
abandoned.game.parts.global.extensions[moduleState].moduleState.quendor.egg_home = 'floor';
const away = await command(abandoned, '\x167\n');
const migrating = away.game.parts.global.entities.objects[egg.id];
assert.equal(migrating.placement.destination.levelId, 'level:69');
assert.equal(migrating.placement.migrationOrigin.levelId, quarry);
assert.equal(migrating.placement.arrival, 'random location');
assert.equal(migrating.placement.doNotBreak, true);
assert.equal(migrating.condition.locked, true);
assert.equal(away.game.parts.global.extensions[moduleState].moduleState.quendor.egg_home, 'sent');
const maze = await command(away, '\x166\n');
const pirate = maze.game.parts.global.extensions[moduleState].moduleState.quendor;
assert.equal(pirate.thief_stage, 'lair');
assert.equal(pirate.egg_home, 'thief-bag');
const delivered = maze.game.parts['level:69'].entities.objects[egg.id];
assert.equal(delivered.placement.kind, 'contained');
assert.equal(delivered.artifact, egg.artifact);
assert.equal(delivered.condition.locked ?? false, false); // The pirate unlocks it himself.

// Step on the central pad of a movable room on a board with native doors.
const beforeSlide = structuredClone(maze);
const mazeState = save => save.game.parts.global.extensions[moduleState].moduleState.quendor;
const roomId = mazeState(beforeSlide).maze.rooms[0].id;
const roomOrigin = mazeState(beforeSlide).maze_room_positions[roomId];
beforeSlide.game.parts.global.hero.position = [roomOrigin.x+4,roomOrigin.y+1];
beforeSlide.game.parts.global.hero.previousPosition = [...beforeSlide.game.parts.global.hero.position];
const afterSlide = await command(beforeSlide,'j');
const movedRoom = mazeState(afterSlide).maze_room_positions[roomId];
assert.equal(mazeState(afterSlide).maze.shuffles,mazeState(beforeSlide).maze.shuffles+1);
assert.deepEqual(afterSlide.game.parts.global.hero.position,[movedRoom.x+4,movedRoom.y+2]);
assert.deepEqual(afterSlide.game.parts['level:69'].doors,beforeSlide.game.parts['level:69'].doors);

// The real shuffle settles a message before sliding. Undo rolls the whole
// command back, including the level geometry and the module's room positions.
{
    const {session,observation}=await importLivesnap(beforeSlide);
    async function shuffle(){
        const steps=[await session.step('j')];
        while(steps.at(-1).phase==='prompt' && steps.length<12)steps.push(await session.step(' '));
        assert.equal(steps.at(-1).phase,'command');
        assert.equal(steps.flatMap(step=>step.animationFrames).length,5);
        return steps;
    }
    try{
        const prior=await session.exportLivesnap(), steps=await shuffle();
        assert.deepEqual(await session.exportLivesnap(),afterSlide);
        assert.deepEqual(await session.step('\x1a'),observation);
        assert.deepEqual(await session.exportLivesnap(),prior);
        let redo;
        for(const key of '#redo\n')redo=await session.step(key);
        assert.deepEqual(redo,{...steps.at(-1),rng:[],animationFrames:[]});
        assert.deepEqual(await session.exportLivesnap(),afterSlide);
        await session.step('\x1a');
        assert.deepEqual(await shuffle(),steps);
        const fork=structuredClone(afterSlide);
        fork.game.parts.global.hero.conduct.reserved1=(fork.game.parts.global.hero.conduct.reserved1??0)+1;
        assert.deepEqual(await session.exportLivesnap(),fork);
    }finally{await session.close();}
}

// Move onto the authored coal chute and return to the already generated Quarry.
maze.game.parts.global.hero.position = [3,12];
maze.game.parts.global.hero.previousPosition = [3,12];
const chuteMessages = [];
const landedQuarry = await command(maze, 'h', chuteMessages);
assert.equal(landedQuarry.game.manifest.currentLevel, quarry);
assert.deepEqual(landedQuarry.game.parts.global.hero.position, [59,3]);
assert.match(chuteMessages.join(' '), /slide down a long sooty coal chute/);
console.log('The abandoned egg survives migration into the pirate’s sack and the coal chute lands at the Quarry exit.');

// Start at a generated Reservoir shore with the raft ready to board. Paddling
// relocates the hero in hero_step, before the ordinary native movement finishes.
const reservoir = await command(initial,'\x167\n');
const riverHero = reservoir.game.parts.global.hero;
riverHero.position = [46,10];
riverHero.previousPosition = [46,10];
const damState = save => save.game.parts.global.extensions[moduleState].moduleState.quendor;
damState(reservoir).dam_raft = [47,10];
const {session:crossing} = await importLivesnap(reservoir);
let resumed;
try {
    const board = await crossing.step('l');
    assert.match(board.screen.cells[0].map(c=>c.ch).join(''),/climb aboard/);
    const aboard = await crossing.exportLivesnap();
    assert.deepEqual(aboard.game.parts.global.hero.position,[47,10]);
    ({session:resumed} = await importLivesnap(aboard));
    for (const [key,position,message] of [
        ['l',[48,10],/paddle smoothly/], ['k',[48,9],/step off the raft/]
    ]) {
        const observation = await crossing.step(key);
        assert.deepEqual(await resumed.step(key),observation);
        assert.equal(observation.phase,'command');
        assert.match(observation.screen.cells[0].map(c=>c.ch).join(''),message);
        const reached = await crossing.exportLivesnap();
        assert.deepEqual(reached.game.parts.global.hero.position,position);
        assert.deepEqual(damState(reached).dam_raft,[48,10]);
    }
} finally {
    await resumed?.close();
    await crossing.close();
}
console.log('Reservoir boarding, paddling and disembarking survive an afloat Livesnap handoff.');

// Extension movement must leave boulders on their original square.
{
    const record = structuredClone(initial), mod = record.config.jsModules[0];
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before', async cmd => {
            if (cmd !== 'search') return;
            const rock = await api.createObject({id:'boulder'},31,9);
            const moved = await api.moveObject(rock.oid,30,9);
            api.state.set('boulderMove',[moved,api.objects_at(31,9).some(o=>o.oid===rock.oid)]);
            return false;
        });`);
    const save = await command(record,'s');
    assert.deepEqual(save.game.parts.global.extensions[moduleState].moduleState.quendor.boulderMove,[false,true]);
}

// A moved lamp illuminates its new square before the callback returns.
{
    const record = structuredClone(initial), mod = record.config.jsModules[0];
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before', async cmd => {
            if (cmd !== 'search') return;
            const lamps = api.state.get('lamps');
            const lighting = () => [[31,9],[42,9],[34,9],[50,9]].map(([x,y]) => api.map.isLit(x,y));
            if (!lamps) {
                await api.des.region({region:[27,5,45,13],lit:0});
                const a = await api.des.object({id:'oil lamp',x:31,y:9,lit:true});
                const b = await api.des.object({id:'oil lamp',x:31,y:10,lit:true});
                api.state.set('lamps',[a.oid,b.oid]);
                api.state.set('before',lighting());
            } else {
                await api.moveObject(lamps[0],42,9);
                api.state.set('overlap',lighting());
                await api.moveObject(lamps[1],42,10);
                api.state.set('after',lighting());
            }
            return false;
        });`);
    const {session} = await importLivesnap(record);
    try {
        await session.step('s');
        assert.deepEqual((await session.step('s')).rng,[]);
        const state = (await session.exportLivesnap()).game.parts.global.extensions[moduleState].moduleState.quendor;
        // The third square is behind a wall beside the source. The fourth has ambient light.
        assert.deepEqual(state.before,[true,false,false,true]);
        assert.deepEqual(state.overlap,[true,true,false,true]);
        assert.deepEqual(state.after,[false,true,false,true]);
    } finally { await session.close(); }
}

// Both a monster's own light and a lamp in its pack follow extension movement.
for (const carriesLamp of [false,true]) {
    const record = structuredClone(initial), mod = record.config.jsModules[0];
    const id = carriesLamp ? 'quendor:company_mason' : 'quendor:canary', radius = carriesLamp ? 3 : 1;
    if (!carriesLamp) {
        mod.files[mod.entry] = mod.files[mod.entry].replace("id: 'quendor:canary', like: 'chickatrice'",
            "id: 'quendor:canary', like: 'yellow light'");
        record.game.parts.global.extensions[moduleState].monsterTypes.find(m=>m.key==='mod:'+id).like='yellow light';
    }
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before', async cmd => {
            if (cmd !== 'search') return;
            const lights = () => [28-${radius},29+${radius},42].map(x => api.map.isLit(x,5));
            const mid = api.state.get('moving_light');
            if (!mid) {
                await api.des.region({region:[21,1,48,10],lit:0});
                const monster = await api.des.monster({id:'${id}',x:28,y:5,peaceful:true,asleep:1,
                    ${carriesLamp ? "inventory:async () => { await api.des.object({id:'oil lamp',lit:true}); }" : ''}});
                api.state.set('moving_light',monster.mid);
            } else {
                const stayed = await api.step(mid,28,5), refused = await api.shove(mid,32,9);
                const before = lights();
                // Extra arguments must never switch the movement operation.
                const stepped = await api.step(mid,42,5${carriesLamp ? ",false" : ""}), afterStep = lights();
                const shoved = await api.shove(mid,42,5${carriesLamp ? ",true" : ""});
                const afterShove = lights();
                const sent = await api.monster.transfer(mid,'white-house',42,5);
                api.state.set('light_moves',[stayed,refused,stepped,shoved,sent,before,afterStep,afterShove,lights()]);
            }
            return false;
        });`);
    const {session} = await importLivesnap(record);
    try {
        await session.step('s');
        assert.deepEqual((await session.step('s')).rng,[]);
        const movement = async () => (await session.exportLivesnap()).game.parts.global.extensions[moduleState].moduleState.quendor.light_moves;
        const expected = [false,false,true,true,true,[true,false,false],[false,true,false],[false,false,true],[false,false,false]];
        assert.deepEqual(await movement(),expected);
        for (const replay of ['#redo\n','s']) {
            await session.step('\x1a');
            assert.equal(await movement(),undefined);
            for (const key of replay) assert.deepEqual((await session.step(key)).rng,[]);
            assert.deepEqual(await movement(),expected);
        }
    } finally { await session.close(); }
}

// A lamp stops lighting the floor when taken, enclosed in a sack, or sent away.
{
    const record = structuredClone(initial), mod = record.config.jsModules[0];
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before', async cmd => {
            if (cmd !== 'search') return;
            await api.des.region({region:[21,1,48,10],lit:0});
            const mason = await api.des.monster({id:'quendor:company_mason',x:42,y:5,peaceful:true,asleep:1,
                inventory:async () => { await api.des.object({id:'sack'}); }});
            const sack = api.monster.inventory(mason.mid).find(item => item.id === 'sack');
            const lamp = await api.des.object({id:'oil lamp',x:28,y:5,lit:true});
            const lighting = () => [28,42].map(x => api.map.isLit(x,5));
            const seen = [lighting()];
            await api.monster.take(mason.mid,lamp.oid);
            seen.push(lighting());
            await api.monster.stow(mason.mid,lamp.oid,sack.oid);
            seen.push(lighting());
            const other = await api.des.object({id:'oil lamp',x:28,y:5,lit:true});
            seen.push(lighting());
            await api.sendObject(other.oid,'white-house');
            seen.push(lighting());
            api.state.set('lamp_locations',seen);
            return false;
        });`);
    const save = await command(record,'s');
    assert.deepEqual(save.game.parts.global.extensions[moduleState].moduleState.quendor.lamp_locations,
        [[true,false],[false,true],[false,false],[true,false],[false,false]]);
}

// The grue reacts to the lamp's light independently of the hero's sight.
const darkRoom = structuredClone(reservoir), explorer = darkRoom.game.parts.global;
explorer.hero.position = explorer.hero.previousPosition = [74,2];
explorer.hero.properties.blindness.intrinsic = '100';
const lamp = explorer.entities.objects['object:37'];
Object.assign(lamp, {type:'oil lamp', age:'1000', quantity:'1'});
const applyLamp = 'a' + lamp.inventoryLetter;
const illuminated = await command(darkRoom, applyLamp);
assert.equal(damState(illuminated).grue_inside, false);
const {session:inDarkRoom} = await importLivesnap(illuminated);
try {
    let page;
    for (const key of '#lightsources\n') page = await inDarkRoom.step(key);
    assert.match(page.screen.cells.map(row => row.map(c => c.ch).join('')).join('\n'),
        /74,\s*2\s+3\s+0x[0-9a-f]+\s+obj\s+<ptr>/);
} finally { await inDarkRoom.close(); }
assert.equal(damState(await command(illuminated, '.')).grue_inside, false);
assert.equal(damState(await command(illuminated, applyLamp)).grue_inside, true);

// Darkness consults each lamp's last vision coordinates even after a blind hero drops it.
{
    const record = structuredClone(initial), g = record.game.parts.global;
    g.hero.position = g.hero.previousPosition = [7,5];
    for (const [id,type,slot] of [['object:33','scroll of light','primaryWeapon'],['object:34','blindfold','secondaryWeapon'],
        ['object:35','brass lantern','shield'],['object:37','oil lamp']]) {
        const obj = g.entities.objects[id];
        Object.assign(obj,{type,wornMask:'0',age:'130',quantity:'1'});
        delete obj.enchantment;
        if (slot) delete g.hero.equipment[slot];
    }
    g.entities.objects['object:33'].cursed = true;
    const {session} = await importLivesnap(record);
    async function play(keys) {
        let page;
        for (const key of keys) page = await session.step(key);
        return page;
    }
    const lights = page => page.screen.cells.map(row=>row.map(c=>c.ch).join('')).filter(line=>line.includes('obj  <ptr>'));
    try {
        for (const keys of ['ac','dc','ad','Pb', ...'l'.repeat(8),'dd']) {
            let page = await play(keys);
            while (page.phase === 'prompt') page = await play(' ');
        }
        const expected = lights(await play('#lightsources\n'));
        assert.equal(expected.length,2);
        assert.match(expected.join('\n'),/7,\s*5\s+3\s+0x0001/);
        await play('\x1b\x165\n'+'\x12'.repeat(30)+'31\x1a');
        assert.deepEqual(lights(await play('#lightsources\n')),expected);
        await play('\x1bra \n');
        const save = await session.exportLivesnap(), level = save.game.parts[save.game.manifest.currentLevel];
        assert.deepEqual(save.game.parts.global.hero.position,[15,5]);
        assert.equal(save.game.parts.global.entities.objects['object:33'],undefined);
        assert.equal(level.entities.objects['object:37'].lit,true);
    } finally { await session.close(); }
}

// A Sokoban-rules floor uses the branch adjective for both wall refusal and
// the game log. Fill the last pit on the actual second branch level.
const puzzle = structuredClone(record), puzzleLevel = puzzle.game.parts[quarry];
const puzzleModule = puzzle.config.jsModules[0];
puzzleModule.files[puzzleModule.entry] = puzzleModule.files[puzzleModule.entry]
    .replace("displayName: 'Quendor'", "displayName: 'The 100% Vault'")
    .replace('export function install(api) {', `export function install(api) {
        api.on('hero_climb', async () => { await api.createObject({id:'boulder'},59,3); return false; });`);
puzzle.game.parts.global.hero.position = [60,3];
puzzle.game.parts.global.hero.properties['pass through walls'].intrinsic = '67108864';
puzzleLevel.flags.sokobanRules = true;
puzzleLevel.entities.traps = {'trap:58:3': {id:'trap:58:3',position:[58,3],type:'pit',seen:true}};
puzzleLevel.ordering.traps = ['trap:58:3'];
const wallMessages = [];
const stoppedAtWall = await command(puzzle, 'l', wallMessages);
assert.ok(wallMessages.includes('The 100% Vault walls resist your ability.'));
const solved = await command(stoppedAtWall, '<h');
assert.ok(solved.game.parts.global.history.gameLog.some(entry => entry.text === 'completed 2nd 100% Vault level'));

// The Reservoir's invisible grue declares its own death notice, even when named.
const fatalEncounter = structuredClone(reservoir);
const victim = fatalEncounter.game.parts.global, chamber = fatalEncounter.game.parts[fatalEncounter.game.manifest.currentLevel];
const grue = Object.values(chamber.entities.monsters).find(actor => actor.species === 'mod:quendor:grue');
fatalEncounter.config.nethackrc = fatalEncounter.config.nethackrc.replace('playmode:debug','playmode:normal');
victim.gameplayFlags.debugMode = false;
victim.hero.position = [grue.position[0] - 1, grue.position[1]];
victim.hero.health.current = 1;
grue.extra.givenName = 'Nightshade';
const ending = await importLivesnap(fatalEncounter);
try {
    let page = await ending.session.step('.');
    for (let i = 0; i < 30 && page.phase !== 'terminal'; i++) {
        const top = page.screen.cells[0].map(cell => cell.ch).join('');
        page = await ending.session.step(page.phase === 'command' ? '.' : /\[ynq\]/.test(top) ? 'n' : ' ');
    }
    assert.equal(page.phase, 'terminal');
    assert.match(page.screen.cells.map(row => row.map(cell => cell.ch).join('')).join('\n'), /Killed by a grue\./);
} finally { await ending.session.close(); }
