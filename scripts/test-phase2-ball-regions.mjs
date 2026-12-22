import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { prepareRecorderLaunch, recorderKey } from '../js/standalone-recorder-adapter.js';
import { phase2RecordingProfile } from '../js/recording-profile.js';
import { DEFAULT_RECORDING_EPOCH } from '../js/wasm-replay-support.js';
import { enableLevelCapture, exportLivesnap } from '../js/nethack/livesnap-export.js';
import { restoreLivesnap, validateLivesnap } from '../js/nethack/livesnap-import.js';
import { gameGlobals } from '../js/nethack/livesnap-state.js';
import { decodeFrame } from '../js/phase2-observation.js';
import { importLivesnap } from '../phase2-adapter.mjs';

const example = JSON.parse(await readFile(new URL('../phase2/example/session.json', import.meta.url)));
const config = {...example.segments[0].config};
config.nethackrc = config.nethackrc.replace(',mods:none','');
const launch = await prepareRecorderLaunch(config, phase2RecordingProfile(config), DEFAULT_RECORDING_EPOCH);
const start = ' #wizloaddes\nballroom\n  \x17cursed scroll of punishment\nre     ';
const room = "des.level_init({style='solidfill',fg='.',lit=1})";
for (const [name, position, setup, action] of [
    ['ballgas', [74,18], '', ',      i '],
    ['landpit', [75,18], 'des.trap({type="pit",x=u.ux+4,y=u.uy})', ',      i '],
    ['dragtest2', [71,18], 'des.trap({type="pit",x=u.ux-2,y=u.uy})', 'll   ']
]) {
    const throwBall = name !== 'dragtest2';
    const area = name === 'ballgas' ? 'u.ux+1,u.uy-1,u.ux+6,u.uy+1'
        : throwBall ? 'u.ux+4,u.uy,u.ux+4,u.uy' : 'u.ux-2,u.uy,u.ux-2,u.uy';
    const keys = start+action+'#wizloadlua\n'+name+'\n'+(throwBall ? '   tfl    ' : '  l     ');
    let next = 0;
    const done = new Error('End of input');
    const {program,name:player} = launch(() => {
        if (next === keys.length) throw done;
        return recorderKey(keys.charCodeAt(next++));
    });
    enableLevelCapture(program.environment);
    for (const [file,source] of [['ballroom',room], [name,setup+'\ndes.gas_cloud({selection=selection.area('+area+'),damage=4,ttl=50})']])
        program.environment.filesystem.writeFile('/nethack/'+file+'.lua', new TextEncoder().encode(source));
    try { program.run(['-u',player],{programName:'nethack'}); }
    catch (error) { if (error !== done) throw error; }
    const frames = program.terminal.frames.filter(f=>!f.animation);
    assert.ok(frames.some(f=>f.screen.includes('You cough and spit blood!')));
    const r = exportLivesnap(program,config,{screen:decodeFrame(frames.at(-1)),inputSequence:next});
    assert.deepEqual(r.game.parts.global.hero.position,position);
    const level = r.game.parts[r.game.manifest.currentLevel];
    assert.equal(Object.values(level.entities.regions)[0].heroInside,true);
    const {session} = await importLivesnap(r);
    try {
        await session.step('m');
        const wait = await session.step('.');
        assert.match(wait.screen.cells[0].map(c=>c.ch).join(''), /burning your lungs/);
    } finally { await session.close(); }
}
console.log('Ball throws and pit drag entered the gas region and preserved its effects after a handoff.');

// Engulfing temporarily removes the attached pieces from the floor.
const base = JSON.parse(await readFile(new URL('../phase2/example/base.livesnap.json', import.meta.url)));
const global = base.game.parts.global, level = base.game.parts[base.game.manifest.currentLevel];
const scroll = Object.values(global.entities.objects).find(obj => obj.inventoryLetter === 'd');
Object.assign(scroll, {type:'scroll of punishment', cursed:true});
const floor = await importLivesnap(base);
try {
    await floor.session.step('r');
    let observation = await floor.session.step('d');
    while (observation.phase === 'prompt') observation = await floor.session.step(' ');
    async function checkOrder(order, nativeOrder) {
        const record = await floor.session.exportLivesnap();
        assert.deepEqual(record.game.parts.global.hero.punishment.displayOrder ?? [],order);
        const {program} = launch(()=>32);
        restoreLivesnap(program,validateLivesnap(record),record);
        assert.equal(gameGlobals(program.environment)('u','struct you').bc_order,nativeOrder);
        return record;
    }
    const stacked = await checkOrder(['ball','chain'],1);
    const invalid = structuredClone(stacked), pieces = invalid.game.parts.global.hero.punishment;
    [pieces.ball,pieces.chain]=[pieces.chain,pieces.ball];
    pieces.displayOrder.reverse();
    await assert.rejects(importLivesnap(invalid),/punishment ball/);
    const loose = structuredClone(stacked);
    const pack = loose.game.parts.global;
    const item = pack.entities.objects[pack.hero.inventory[0]];
    item.wornMask = String(BigInt(item.wornMask) | 4194304n);
    await assert.rejects(importLivesnap(loose),/Unattached Livesnap punishment/);
    stacked.game.parts.global.hero.punishment.displayOrder.reverse();
    assert.throws(()=>validateLivesnap(stacked),/punishment display order/);
    await assert.rejects(importLivesnap(stacked),/punishment display order/);
    await floor.session.step(',');
    const carried = (await checkOrder([],0)).game.parts.global;
    const ballId = carried.hero.punishment.ball.$ref.split('/').at(-1);
    await floor.session.step('d');
    await floor.session.step(carried.entities.objects[ballId].inventoryLetter);
    await checkOrder(['chain','ball'],2);
} finally { await floor.session.close(); }

Object.assign(global.hero.health, {current:300, maximum:300, peakMaximum:300});
const [x,y] = global.hero.position;
const attacker = Object.values(level.entities.monsters).find(mon => mon.species === 'jackal');
Object.assign(attacker, {species:'air elemental', position:[x+1,y], level:30, hitPoints:90, maximumHitPoints:90});
level.map.columns.terrain[y*level.map.width+x+1] = level.map.columns.terrain[y*level.map.width+x];
const {session} = await importLivesnap(base);
try {
    await session.step('r');
    let observation = await session.step('d');
    while (observation.phase === 'prompt') observation = await session.step(' ');
    const swallowed = await session.exportLivesnap(), hero = swallowed.game.parts.global.hero;
    assert.equal(hero.swallowing.active,true);
    const misplaced = structuredClone(swallowed), rider = misplaced.game.parts.global.hero;
    const id = rider.swallowing.stuckTo.$ref.split('/').at(-1);
    const monster = misplaced.game.parts[rider.level].entities.monsters[id];
    monster.position = [x+1,y];
    await assert.rejects(importLivesnap(misplaced), /swallower placement/);
    monster.position = [...rider.position];
    rider.riding.steed = rider.swallowing.stuckTo;
    await assert.rejects(importLivesnap(misplaced), /mounted while swallowed/);
    const {program} = launch(()=>32);
    restoreLivesnap(program,validateLivesnap(swallowed),swallowed);
    const env = program.environment, G = gameGlobals(env);
    const [cx,cy] = hero.position, row = G('gg').gbuf[cy];
    const unexplored = row[cx-2].glyphinfo.glyph;
    assert.notEqual(row[cx-1].glyphinfo.glyph,unexplored);
    G('u','struct you').ux = cx+1;
    env.resolve('swallowed')(0);
    assert.equal(row[cx-1].glyphinfo.glyph,unexplored);
    for (const key of ['ball','chain']) {
        const id = hero.punishment[key].$ref.split('/').at(-1);
        assert.deepEqual(swallowed.game.parts.global.entities.objects[id].placement,{kind:'free'});
    }
    const resumed = await importLivesnap(swallowed);
    try {
        assert.deepEqual(await resumed.session.exportLivesnap(),swallowed);
        assert.deepEqual(await resumed.session.step('.'),await session.step('.'));
    } finally { await resumed.session.close(); }
} finally { await session.close(); }
