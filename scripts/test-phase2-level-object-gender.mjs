import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { prepareRecorderLaunch, recorderKey } from '../js/standalone-recorder-adapter.js';
import { phase2RecordingProfile } from '../js/recording-profile.js';
import { DEFAULT_RECORDING_EPOCH } from '../js/wasm-replay-support.js';

const example = JSON.parse(await readFile(new URL('../phase2/example/session.json', import.meta.url)));
const config = {...example.segments[0].config};
config.nethackrc = config.nethackrc.replace(',mods:none','');
const launch = await prepareRecorderLaunch(config, phase2RecordingProfile(config), DEFAULT_RECORDING_EPOCH);
const keys = ' #wizloaddes\ngenders\n    ';
let next = 0;
const finished = new Error('End of input');
const {program,name} = launch(() => {
    if (next === keys.length) throw finished;
    return recorderKey(keys.charCodeAt(next++));
});
// Each first value is the pinned recorder's randomly rolled sex for this seed.
// Remaining entries specify neutral, named, explicit, or historic values.
program.environment.filesystem.writeFile('/nethack/genders.lua', new TextEncoder().encode(`
des.level_init({style='solidfill', fg='.', lit=1})
local square = 0
for i,kind in ipairs({'statue','figurine','corpse'}) do
    for j,spec in ipairs({{}, {montype='dwarf ruler'}, {montype='dwarf king'},
                         {montype='dwarf queen'}, {montype='dwarf ruler',male=1},
                         {montype='dwarf ruler',female=1}, {montype='gnome king',historic=1}}) do
        square = square + 1
        spec.id, spec.x, spec.y = kind, square+2, 5
        local object = des.object(spec):totable()
        local rolled = {1,2,2}
        local expected = {rolled[i],0,2,1,2,1,6}
        if object.spe ~= expected[j] then
            nh.pline('Wrong gender on '..kind..' '..j)
            return
        end
    end
end
nh.pline('All object genders matched.')
`));
try { program.run(['-u',name], {programName:'nethack'}); }
catch (error) { if (error !== finished) throw error; }
assert.ok(program.terminal.frames.some(frame => frame.screen.includes('All object genders matched.')));
console.log('Matched pinned statue, figurine and corpse gender flags in 21 level declarations.');
