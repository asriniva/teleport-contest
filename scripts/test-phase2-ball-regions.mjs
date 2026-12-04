import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { prepareRecorderLaunch, recorderKey } from '../js/standalone-recorder-adapter.js';
import { phase2RecordingProfile } from '../js/recording-profile.js';
import { DEFAULT_RECORDING_EPOCH } from '../js/wasm-replay-support.js';
import { enableLevelCapture, exportLivesnap } from '../js/nethack/livesnap-export.js';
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
