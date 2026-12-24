import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CVFS } from '../js/c-runtime/vfs.js';
import * as adapter from '../phase2-adapter.mjs';
// These checks read the full replay-point record. The public export omits port-private extensions.
const full = opened => (opened.session.exportLivesnap = opened.session[adapter.fullExport], opened);
const createSession = async (...args) => full(await adapter.createSession(...args));
const importLivesnap = async (...args) => full(await adapter.importLivesnap(...args));

const record = JSON.parse(fs.readFileSync('phase2/example/quendor.livesnap.json'));
const mod = record.config.jsModules[0];
{
    const config = structuredClone(record.config), files = config.jsModules[0].files;
    const manifest = JSON.parse(files['module.json']);
    manifest.description = 'a'.repeat(68) + ' ' + 'b'.repeat(78) + ' tail';
    files['module.json'] = JSON.stringify(manifest);
    const {session, observation} = await createSession(config);
    try {
        const menu = await session.step('?');
        const rows = menu.screen.cells.map(row => row.map(cell => cell.ch).join('').trim());
        const first = rows.indexOf('a'.repeat(68));
        assert.ok(first >= 0);
        assert.deepEqual(rows.slice(first + 1, first + 3), ['b'.repeat(72), 'bbbbbb tail']);
        assert.deepEqual((await session.step('\x1b')).screen, observation.screen);
    } finally { await session.close(); }
}
for (const configured of ['quendor','none']) {
    const config={...record.config,nethackrc:record.config.nethackrc.replace('mods:quendor','mods:'+configured)};
    const {session}=await createSession(config);
    let copy;
    try {
        for (const key of '?a\nnny ') await session.step(key);
        const saved=await session.exportLivesnap(), enabled=configured==='none';
        assert.deepEqual(saved.config.jsModules?.map(module=>module.id)??[],enabled?['quendor']:[]);
        assert.equal(!!saved.game.parts.global.extensions?.['ai.mazesofmenace.phase2.modules.v1'],enabled);
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.step('s'),await session.step('s'));
    } finally { await session.close(); await copy?.close(); }
}
// A callback using an explicit optional argument should rebuild its private
// variables from the journal without restarting the native game on each fork.
{
    const save = structuredClone(record), module = save.config.jsModules[0];
    save.config.configfile_path = '/nethack/.nethackrc';
    const install = 'export function install(api) {';
    module.files[module.entry] = module.files[module.entry].replace(install, install + `
        let count = 0;
        api.on('cmd_before', name => {
            const {x,y} = api.hero(undefined);
            api.state.set('probe', [++count,x,y,name]);
        });`);
    const change = CVFS.prototype._changed, games = new Set();
    CVFS.prototype._changed = function (file) {
        if (file.name === '.nethackrc') games.add(this);
        return change.call(this, file);
    };
    let session;
    try {
        ({session} = await importLivesnap(save));
        const count = async () => (await session.exportLivesnap()).game.parts.global
            .extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.quendor.probe[0];
        const play = async keys => {
            let observation;
            for (const key of keys) observation = await session.step(key);
            return observation;
        };
        for (let i = 0; i < 3; i++) {
            const prior = await play('s'), before = await count();
            const tip = await play('\x12\x12\x12');
            assert.deepEqual(await play('3\x1a'), {...prior, rng: [], animationFrames: []});
            assert.deepEqual(await play('#redo 3\n'), {...tip, rng: [], animationFrames: []});
            const branch = await play('3\x1as');
            assert.equal(await count(), before + 1);
            assert.deepEqual(await play('#redo\n'), {...branch, rng: [], animationFrames: []});
        }
        assert.equal(games.size, 1, 'replaying optional callback arguments relaunched the game');
    } finally {
        CVFS.prototype._changed = change;
        await session?.close();
    }
}

mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
    let climbs = 0, arrivals = 0;
    const { hero, yn, createObject } = api;
    const set = api.state.set;
    api.state.set = (key,value) => set(key, key === 'arrivalCount' ? value + 1 : value);
    api.on('hero_climb', async () => {
        api.state.set('departure', hero().level);
        api.state.set('climbs', ++climbs);
        if (api.state.get('prefix')) await api.transfer('dungeon:0:1', 'Across', [4,4]);
        else await api.pline('Silver ☾ marker');
        api.state.set('prefix', true);
        return false;
    });
    api.on('level_travel', async () => {
        const visit = ++arrivals;
        api.state.set('arrivalCount', 0);
        const answer = await yn('Check the ☾ landing?');
        const { x, y, level } = hero();
        const coin = await createObject({id:'gold piece', quantity:climbs+visit}, x, y);
        api.state.set('landing', {climbs, visit, answer, level, position:[x,y], id:coin.oid});
    });`);

async function cross(session, answer, expectedClimbs) {
    const prompt = await session.step('<');
    assert.equal(prompt.phase, 'prompt');
    assert.match(prompt.screen.cells[0].map(cell => cell.ch).join(''), /Check the     landing\?/);
    const result = await session.step(answer);
    assert.equal(result.phase, 'command');
    const {game} = await session.exportLivesnap();
    const global = game.parts.global;
    const {landing,climbs,arrivalCount,departure} = global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.quendor;
    assert.equal(departure,'colossal-cave');
    assert.equal(arrivalCount,1);
    const level = game.parts[game.manifest.currentLevel];
    const coin = level.entities.objects['object:' + landing.id];
    assert.equal(climbs,expectedClimbs);
    assert.deepEqual(landing,{climbs, visit:1, answer, level:null, position:coin.position, id:landing.id});
    assert.equal(coin.quantity,String(climbs+1));
    return coin;
}

const {session} = await importLivesnap(record);
try {
    const first = await session.step('<');
    assert.equal(first.phase, 'command');
    assert.match(first.screen.cells[0].map(cell => cell.ch).join(''), /Silver     marker/);
    const prefix = await session.exportLivesnap();
    const coin = await cross(session,'y',2);
    await session.step('\x1a');
    assert.deepEqual(await cross(session,'n',2),coin);
    await session.step('\x1a');
    for (const key of '#redo\n') await session.step(key);
    const {game} = await session.exportLivesnap();
    assert.deepEqual(game.parts[game.manifest.currentLevel].entities.objects[coin.id],coin);
    assert.equal((await session.step('.')).phase,'command');

    const fresh = await importLivesnap(prefix);
    try { await cross(fresh.session,'n',1); }
    finally { await fresh.session.close(); }
} finally { await session.close(); }

const delayed = JSON.parse(fs.readFileSync('phase2/example/quendor.livesnap.json'));
const travelModule = delayed.config.jsModules[0];
travelModule.files[travelModule.entry] = travelModule.files[travelModule.entry].replace('export function install(api) {', `export function install(api) {
    api.on('end_turn', async ({timeSpent}) => {
        if (!timeSpent && !api.state.get('requested')) {
            api.state.set('requested', true);
            await api.transfer('dungeon:0:1', 'Across the threshold ☾.', [13,7]);
        }
    });`);
const {session: source} = await importLivesnap(delayed);
let resumed;
try {
    const redraw = await source.step('\x12');
    const pending = await source.exportLivesnap();
    const transferKey = 'org.nethack.pending-hero-transfer';
    assert.equal(pending.game.parts.global.extensions[transferKey].message, 'Across the threshold ☾.');
    const stairs = structuredClone(pending);
    const hero = stairs.game.parts.global.hero;
    const down = Object.values(stairs.game.parts[hero.level].entities.stairs).find(s => !s.up);
    hero.position = down.position.slice();
    const {session:walker} = await importLivesnap(stairs);
    let reloaded;
    try {
        const before = await walker.exportLivesnap();
        const descent = await walker.step('>');
        if (descent.phase === 'prompt') {
            assert.match(descent.screen.cells[0].map(cell => cell.ch).join(''), /--More--/);
            await walker.step(' ');
        }
        const after = await walker.exportLivesnap();
        assert.equal(after.game.parts.global.hero.level, down.destinationLevel);
        assert.equal(after.game.parts.global.extensions[transferKey], undefined);
        ({session:reloaded} = await importLivesnap(after));
        await walker.step('\x1a');
        assert.deepEqual(await walker.exportLivesnap(), before);
        for (const key of '#redo\n') await walker.step(key);
        assert.deepEqual(await walker.exportLivesnap(), after);
        assert.deepEqual(await walker.step('s'), await reloaded.step('s'));
    } finally { await walker.close(); await reloaded?.close(); }
    const conflicting = structuredClone(pending);
    conflicting.game.parts.global.extensions[transferKey].place = 'dungeon:0:2';
    await assert.rejects(importLivesnap(conflicting), /Invalid pending hero transfer/);
    const truncated = structuredClone(pending);
    truncated.game.parts.global.extensions[transferKey].message = 'left\0right';
    await assert.rejects(importLivesnap(truncated), /Invalid pending hero transfer/);
    ({session:resumed} = await importLivesnap(pending));
    assert.deepEqual(await resumed.exportLivesnap(), pending);
    const arrival = await source.step('s');
    assert.deepEqual(await resumed.step('s'), arrival);
    assert.match(arrival.screen.cells[0].map(cell => cell.ch).join(''), /Across the threshold/);
    const arrived = await source.exportLivesnap();
    assert.deepEqual(await resumed.exportLivesnap(), arrived);
    assert.deepEqual((await resumed.step('\x1a')).screen, redraw.screen);
    assert.deepEqual(await resumed.exportLivesnap(), pending);
    for (const key of '#redo\n') await resumed.step(key);
    assert.deepEqual(await resumed.exportLivesnap(), arrived);
} finally {
    await resumed?.close();
    await source.close();
}


// A state-only arrival can resume after goto_level and still apply its landing square.
const silent = structuredClone(delayed), travel = silent.config.jsModules[0];
travel.files[travel.entry] = travel.files[travel.entry].replace("'dungeon:0:1', 'Across the threshold ☾.', [13,7]", "'white-house', '', [53,10]");
const {session: crossing} = await importLivesnap(silent);
try {
    await crossing.step('\x12');
    const pending = await crossing.exportLivesnap();
    await crossing.step('s');
    const arrived = await crossing.exportLivesnap();
    assert.deepEqual(arrived.game.parts.global.hero.position, [53,10]);
    assert.equal(arrived.game.parts.global.extensions['org.nethack.pending-hero-transfer'], undefined);
    await crossing.step('\x1a');
    assert.deepEqual(await crossing.exportLivesnap(), pending);
    for (const key of '#redo\n') await crossing.step(key);
    assert.deepEqual(await crossing.exportLivesnap(), arrived);
} finally { await crossing.close(); }

// The Quendor notices sit between NetHack's license and support information.
const notices = await importLivesnap(JSON.parse(fs.readFileSync('phase2/example/quendor.livesnap.json')));
try {
    const menu = await notices.session.step('?');
    const rows = menu.screen.cells.map(row => row.map(cell => cell.ch).join(''));
    for (const title of ['n - The NetHack license.', 'o - The Zork license (MIT).',
        'p - The Adventure license (BSD 2-Clause).', 'q - Support information.'])
        assert(rows.some(row => row.includes(title)), title);
    const page = await notices.session.step('o');
    assert.match(page.screen.cells[0].map(cell => cell.ch).join(''), /^Quendor depicts scenes based on Zork/);
} finally { await notices.session.close(); }

// Native save files are reopened by a fresh launch with the modules enabled in the save.
{
    const base = JSON.parse(fs.readFileSync('phase2/example/quendor.livesnap.json'));
    const stored = new Map();
    const storage = {getItem:key => stored.get(key) ?? null, setItem:(key,value) => stored.set(key,value)};
    const game = await importLivesnap(base,base.config,{storage});
    let before;
    try {
        for (const key of 'hly') await game.session.step(key);
        before = await game.session.exportLivesnap();
        let o = await game.session.step('S');
        assert.equal(o.phase,'prompt');
        o = await game.session.step('y');
        for (let i=0; i<12 && o.phase==='prompt'; ++i) o = await game.session.step(' ');
        assert.equal(o.phase,'terminal');
    } finally { await game.session.close(); }

    const config = {...base.config, nethackrc:base.config.nethackrc.replace('mods:quendor','mods:none')};
    const changed = structuredClone(config.jsModules);
    changed[0].files[changed[0].entry] += '\n// changed saved module';
    // A rejected launch must release the game without publishing its partial files.
    const readOnly = {...storage, setItem() { assert.fail('Rejected launch wrote storage'); }};
    for (const jsModules of [[],changed])
        await assert.rejects(createSession({...config,jsModules},{storage:readOnly}), /module in native save/);
    const resumed = await createSession(config,{storage});
    try {
        let o = resumed.observation;
        for (let i=0; i<20 && o.phase==='prompt'; ++i) {
            const text = o.screen.cells.map(row => row.map(cell => cell.ch).join('')).join('\n');
            o = await resumed.session.step(text.includes('keep the save file?') ? 'n' : ' ');
        }
        assert.equal(o.phase,'command');
        const after = await resumed.session.exportLivesnap();
        const modules = 'ai.mazesofmenace.phase2.modules.v1';
        assert.deepEqual(after.config.jsModules,before.config.jsModules);
        assert.deepEqual(after.game.parts.global.extensions[modules],before.game.parts.global.extensions[modules]);
        assert.deepEqual(after.game.manifest.levels,before.game.manifest.levels);
        const landmarks = 'ai.mazesofmenace.phase2.map-descriptions.v1';
        for (const {levelId} of before.game.manifest.levels)
            assert.deepEqual(after.game.parts[levelId]?.extensions?.[landmarks],before.game.parts[levelId].extensions?.[landmarks]);
        await resumed.session.step('s');
    } finally { await resumed.session.close(); }
}
