// Compare public Phase II observations, then compare prompt continuation against one
// uninterrupted execution. Keep the reference trace outside the shipping adapter.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSession, importLivesnap } from '../phase2-adapter.mjs';
import { prepareRecorderLaunch, recorderKey } from '../js/standalone-recorder-adapter.js';
import { phase2RecordingProfile } from '../js/recording-profile.js';
import { DEFAULT_RECORDING_EPOCH } from '../js/wasm-replay-support.js';
import { decodeFrame } from '../js/phase2-observation.js';
import { canonicalRng } from './phase2-recorder-rng.mjs';

const decFrame = decodeFrame({screen: '\x0ebcdehipr}\x0fp', cursor: [0, 0]});
assert.equal(decFrame.cells[0].slice(0, 10).map(cell => cell.ch).join(''), '␉␌␍␊␤␋⎻⎼£p');
const styled = decodeFrame({screen: '\x1b[1;4;7;96mA\x1b[22;27mB\x1b[mC', cursor: [3, 0]});
assert.deepEqual(styled.cells[0].slice(0, 3), [
    {ch: 'A', color: 14, attr: 7}, {ch: 'B', color: 14, attr: 4}, {ch: 'C', color: 'default', attr: 0}
]);

// Decode repeated cells without sharing mutable rows or leaking a style across frames.
{
    const frame = {screen: '\x1b[31;1m@@\x1b[39m@\x1b[22m@\n@', cursor: [1,1]};
    const first = decodeFrame(frame), second = decodeFrame(frame);
    const [red, repeat, bold, plain] = first.cells[0];
    assert.equal(red, repeat);
    assert.ok(Object.isFrozen(red));
    assert.deepEqual(bold, {ch:'@', color:'default', attr:2});
    assert.deepEqual(plain, {ch:'@', color:'default', attr:0});
    first.cells[0][0] = plain;
    assert.deepEqual(second.cells[0][0], {ch:'@', color:1, attr:2});
    assert.equal(first.cells[1][0], plain);
    const collision = decodeFrame({screen:'AŁA😀😁😀', cursor:[6,0]});
    assert.equal(collision.cells[0].slice(0,6).map(cell => cell.ch).join(''), 'AŁA😀😁😀');
}

// The recorder compresses padded spaces into cursor-forward runs even inside SGR.
// The C shadow buffer drew them styled: an options heading is inverse through its
// padding and topten bolds its whole 79-column entry.
{
    const heading = decodeFrame({screen:' \x1b[7m General\x1b[24C\x1b[0m', cursor:[0,0]});
    assert.deepEqual(heading.cells[0].map(cell => cell.attr).join(''), '0' + '1'.repeat(32) + '0'.repeat(47));
    assert.equal(heading.cells[0][32].ch, ' ');
    const topten = decodeFrame({screen:'\n\x1b[1m\x1b[13C0  Agnes\x1b[58C\x1b[0m\n\x1b[31m\x1b[6CX', cursor:[0,0]});
    assert.deepEqual(topten.cells[1].map(cell => cell.attr).join(''), '2'.repeat(79) + '0');
    assert.deepEqual(topten.cells[2].slice(0, 7), [...Array(6).fill({ch:' ', color:1, attr:0}), {ch:'X', color:1, attr:0}]);
    const plain = decodeFrame({screen:'a\x1b[5Cb\x1b[7m\x1b[90C', cursor:[0,0]});
    assert.deepEqual(plain.cells[0].slice(1, 6), Array(5).fill({ch:' ', color:'default', attr:0}));
    assert.equal(plain.cells[0].length, 80);
    assert.deepEqual(plain.cells[0][79], {ch:' ', color:'default', attr:1});
}

// On a cold launch Hachi's name pointer has a zero low byte, but xkilled must still log the name.
{
    const {session} = await createSession({seed:7040, datetime:'20261118050000', tzOffset:0,
        nethackrc:'OPTIONS=name:Explorer,role:Samurai,race:human,gender:female,align:lawful\n'
            + 'OPTIONS=playmode:debug,!tutorial,!autopickup,mods:none\nOPTIONS=suppress_alert:3.4.3\nSYMBOLS=S_boulder:0\n'});
    try {
        for (const key of ' FhFh FkFh ') await session.step(key);
        const {history} = (await session.exportLivesnap()).game.parts.global;
        assert.equal(history.gameLog.at(-1).text, 'murdered Hachi, her faithful little dog');
    } finally { await session.close(); }
}

const example = JSON.parse(readFileSync(new URL('../phase2/example/session.json', import.meta.url)));
const { config, keys } = example.segments[0];
{
    const {session} = await createSession({...config, seed:5101, nethackrc:
        'OPTIONS=name:wizard,role:Wizard,race:human,gender:male,align:neutral\nOPTIONS=reroll,!legacy,!tutorial,!tips\n'});
    try {
        assert.equal((await session.step('p')).phase, 'command');
        const view = await session.step('\\');
        assert.ok(view.screen.cells.some(row => row.map(cell => cell.ch).join('').includes('spellbook of detect monsters')));
    } finally { await session.close(); }
}
{
    const {session} = await createSession({...config, nethackrc:config.nethackrc + '\nOPTIONS=!legacy\n'});
    try {
        let result;
        for (const key of ' #wizintrinsic\n' + '9223372036854775808' + '2a\n')
            result = await session.step(key);
        assert.match(result.screen.cells[0].map(cell => cell.ch).join(''), /Timeout for invulnerable set to 2\./);
    } finally { await session.close(); }
}
{
    const plain = await createSession(config);
    const launch = {...config, configfile_path:'/home/雪/café/.nethackrc', unix_username:'雪'};
    const unicode = await createSession(launch);
    try {
        assert.deepEqual(unicode.observation, plain.observation);
        for (const key of keys) assert.deepEqual(await unicode.session.step(key), await plain.session.step(key));
        const saved = await unicode.session.exportLivesnap();
        assert.equal(saved.config.configfile_path, launch.configfile_path);
        assert.equal(saved.config.unix_username, launch.unix_username);
        const copy = await importLivesnap(saved);
        try { assert.deepEqual(await copy.session.step('s'), await unicode.session.step('s')); }
        finally { await copy.session.close(); }
    }
    finally { await unicode.session.close(); await plain.session.close(); }
}
const game = await createSession({...config,nethackrc:config.nethackrc+'\nOPTIONS=map_mode:ascii8x8\nOPTIONS=map_mode:ascii6x8\n'});
let observation = game.observation;
let draws = 0;
try {
    for (let i = 0; i <= keys.length; i++) {
        if (i) observation = await game.session.step(keys[i - 1]);
        assert.deepEqual(observation.screen, example.reference.screens[i]);
        assert.equal(observation.phase, i ? 'command' : 'prompt');
        assert.equal(observation.turn, Math.max(1, i));
        assert.deepEqual(observation.animationFrames, []);
        assert.deepEqual(observation.rng, example.reference.rng.slice(draws, draws + observation.rng.length));
        draws += observation.rng.length;
    }
    assert.equal(draws, 2845);
} finally {
    await game.session.close();
}

// glibc rejects the Darwin-only rune character class in configuration regexes.
{
    const game = await createSession({...config, nethackrc:config.nethackrc+'\nMSGTYPE=hide "Unknown[[:rune:]]command"\n'});
    try {
        assert.ok(game.observation.screen.cells.some(row => row.map(cell => cell.ch).join('')
            .includes('MSGTYPE regex error: Invalid character class name.')));
    } finally { await game.session.close(); }
}

// Linux mktime accepts dates before 1900. The pinned C recorder warns on this Friday.
{
    const {session} = await createSession({...config, datetime:'18880713080000'});
    try {
        await session.step(' ');
        const friday = await session.step(' ');
        assert.equal(friday.screen.cells[0].map(cell => cell.ch).join('').trimEnd(),
            'Watch out!  Bad things can happen on Friday the 13th.');
        const record = await session.exportLivesnap();
        assert.equal(record.game.parts.global.time.birthDatetime, '1888-07-13T08:00:00Z');
    } finally { await session.close(); }
}

// This troll first rolls a successful revival after the old 50-turn cutoff.
{
    const {segments:[recipe]} = JSON.parse(readFileSync(new URL('../tests/recordings/native/icebox-tip.session.json', import.meta.url)));
    const {session} = await createSession({seed:recipe.seed, datetime:recipe.datetime, nethackrc:recipe.nethackrc, tzOffset:0});
    try {
        for (const key of ' \x17ice box\n   \x17blessed sack\n   \x17troll corpse\n   ') await session.step(key);
        const {entities} = (await session.exportLivesnap()).game.parts.global;
        const troll = Object.values(entities.objects).find(obj => obj.species === 'troll');
        const timer = Object.values(entities.timers).find(t => t.target.$ref === '#/entities/objects/' + troll.id);
        assert.equal(timer.action, 'revive monster');
        assert.equal(timer.deadline, '99');
    } finally { await session.close(); }
}

// Loading bones after an Undo must finish even when an extended command crosses levels.
{
    const {segments} = JSON.parse(readFileSync(new URL('../tests/recordings/native/wizard-bones-pair.session.json', import.meta.url)));
    const files = new Map(), storage = {getItem:k=>files.get(k)??null, setItem:(k,v)=>files.set(k,v)};
    for (const [index,{moves,steps,...config}] of segments.entries()) {
        const {session} = await createSession({...config,tzOffset:0},{storage});
        try {
            for (const [i,key] of [...moves].entries()) {
                const seen = await session.step(key);
                if (index === 1 && i === 0) {
                    await session.step('s');
                    assert.deepEqual(await session.step('\x1a'), {...seen,rng:[],animationFrames:[]});
                }
                if (index === 1 && i === 16) assert.deepEqual(seen.screen, decodeFrame(steps[i+1]));
                if (seen.phase === 'terminal') break;
            }
            if (index === 1) {
                const {game} = await session.exportLivesnap();
                assert.ok(game.parts[game.manifest.currentLevel].entities.cemetery.length);
            }
        } finally { await session.close(); }
    }
}
const configfile_path = '/nethack/custom.rc';
const badOptions = await createSession({...config, configfile_path,
    nethackrc:config.nethackrc.trimEnd()+'\nOPTIONS=unknown_alpha,unknown_beta\n'});
try {
    const row = config.nethackrc.trimEnd().split('\n').length + 1;
    const rows = badOptions.observation.screen.cells.map(cells=>cells.map(c=>c.ch).join('').trimEnd());
    assert.deepEqual(rows.slice(0,6), ['', 'OPTIONS=unknown_alpha,unknown_beta',
        ` * Line ${row}: Unknown option 'unknown_beta'.`, ` * Line ${row}: Unknown option 'unknown_alpha'.`,
        '', `2 errors in ${configfile_path}.`]);
    assert.deepEqual((await badOptions.session.step('x')).screen,badOptions.observation.screen);
    assert.deepEqual((await badOptions.session.step('\n')).screen,example.reference.screens[0]);
    const ready = await badOptions.session.step(' ');
    const record = await badOptions.session.exportLivesnap();
    const resumed = await importLivesnap(record);
    try {
        assert.equal(resumed.observation.phase, 'command');
        assert.deepEqual(resumed.observation.screen, ready.screen);
        assert.deepEqual(await resumed.session.exportLivesnap(), record);
        for (const key of 'i\x1b#adjust\naZ')
            assert.deepEqual(await resumed.session.step(key), await badOptions.session.step(key));
    } finally { await resumed.session.close(); }
} finally { await badOptions.session.close(); }

const sectionGame = await createSession({...config, nethackrc:config.nethackrc +
    '\nCHOOSE=plain,decor\n[plain]\nOPTIONS=!mention_decor\n[decor]\nOPTIONS=mention_decor\n'});
try {
    const first = await sectionGame.session.step(' ');
    assert.deepEqual(first.rng.slice(-2), ['rn2(2)=1','rn2(2)=0']);
    const saved = await sectionGame.session.exportLivesnap();
    assert.equal(saved.game.parts.global.gameplayFlags.mentionDecor ?? false, false);
} finally { await sectionGame.session.close(); }

const sequence = ' _ >\n..i Fh23s#version\n  \x14  hjHkj.l\x14hj\x1b.Oef \x1b.';
const expected = [];
const stop = new Error('End of test input');
const launch = await prepareRecorderLaunch(config, phase2RecordingProfile(config), DEFAULT_RECORDING_EPOCH);
let previousBytes = 0;
const { program, name } = launch(isCommand => {
    const { filesystem, ctypes } = program.environment;
    const frames = program.terminal.frames.splice(0);
    const bytes = filesystem.readFile('/rng.log');
    const index = expected.length;
    expected.push({
        phase: isCommand ? 'command' : 'prompt',
        turn: Number(ctypes.getField('struct instance_globals_saved_m',
            program.environment.requireGlobal('svm'), 'moves', 'long')),
        screen: decodeFrame(frames.at(-1)),
        rng: canonicalRng(new TextDecoder().decode(bytes.subarray(previousBytes))),
        animationFrames: frames.filter(frame => frame.animation).map(decodeFrame)
    });
    previousBytes = bytes.length;
    if (index === sequence.length) throw stop;
    return recorderKey(sequence.charCodeAt(index));
});
assert.throws(() => program.run(['-u', name], { programName: 'nethack' }), err => err === stop);

const continued = await createSession(config);
try {
    // Retain the actual arrays. Later inputs and retries must not clear prior observations.
    const draws = [continued.observation.rng];
    assert.deepEqual(continued.observation, expected[0]);
    for (let i = 0; i < sequence.length; i++) {
        const next = await continued.session.step(sequence[i]);
        draws.push(next.rng);
        assert.deepEqual(next, expected[i + 1], 'Mismatch after ' + JSON.stringify(sequence.slice(0, i + 1)));
    }
    const last = expected.at(-1);
    assert.equal(last.phase, 'command');
    assert.ok(last.rng.length);
    const back = await continued.session.step('\x1a');
    assert.equal(back.turn, last.turn - 1);
    assert.deepEqual(back.rng, []);
    let redo;
    for (const key of '#redo\n') redo = await continued.session.step(key);
    assert.deepEqual(redo, {...last, rng: [], animationFrames: []});
    assert.deepEqual(draws, expected.map(entry => entry.rng));
} finally {
    await continued.session.close();
}
console.log('Matched 7 Base example observations and ' + expected.length + ' uninterrupted input boundaries.');

// The first probe identifies the trap before the native contents menu opens.
const probe = await createSession(config);
try {
    let frame;
    for (const key of ' \x17blessed trapped unlocked chest\n  \x17wand of probing\n  i\x1bde zf> ')
        frame = await probe.session.step(key);
    const title = frame.screen.cells[0].map(cell => cell.ch).join('').trim();
    assert.equal(title,'Contents of a trapped unlocked chest containing 5 items:');
} finally { await probe.session.close(); }

const corpses = await createSession(config);
try {
    async function inventoryAfter(keys) {
        let result;
        for (const key of keys + 'i') result = await corpses.session.step(key);
        const rows = result.screen.cells.map(row => row.map(cell => cell.ch).join('').trim());
        await corpses.session.step('\x1b');
        return rows.filter(row => / - .*corpse$/.test(row)).map(row => row.split(' - ').at(-1));
    }
    assert.deepEqual(await inventoryAfter(' \x17female newt corpse\n '),['a newt corpse']);
    assert.deepEqual(await inventoryAfter('\x17male newt corpse\n '),['a female newt corpse','a male newt corpse']);
    assert.deepEqual(await inventoryAfter('df'),['a newt corpse']);
} finally { await corpses.session.close(); }
console.log('Verified corpse labels appear and disappear with the matching inventory pair.');

const knight=await createSession({...config,nethackrc:config.nethackrc.replace('role:Valkyrie','role:Knight')
    .replace('align:neutral','align:lawful')+'\nOPTIONS=pettype:none,!tips\n'});
try {
    for(const key of ' \x17dagger\n\x07sleeping grid bug\n')await knight.session.step(key);
    const alignment=async()=>(await knight.session.exportLivesnap()).game.parts.global.hero.alignment.record;
    const before=await alignment();
    await knight.session.step('t');
    await knight.session.step('i');
    const attack=await knight.session.step('y');
    assert.equal(attack.screen.cells[0].map(cell=>cell.ch).join('').trim(),
        'You caitiff!  The dagger misses the grid bug.');
    assert.equal(await alignment(),before-1);
} finally {await knight.session.close();}

// Seed 7 lands inside the level 2 shop. The two bill entries each consume
// display RNG under hallucination, visible on the redraw after dismissing p.
const shop = await createSession({...config, seed:7});
try {
    let frame;
    for (const key of ' \x162\n     \x175000 gold pieces\n\x17potion of hallucination\n, l,  qep')
        frame = await shop.session.step(key);
    assert.match(frame.screen.cells[0].map(cell=>cell.ch).join(''), /Pay for which items/);
    frame = await shop.session.step('\x1b');
    assert.deepEqual(frame.screen.cells[13].slice(2,5), [
        {ch:'(', color:15, attr:0}, {ch:')', color:3, attr:0}, {ch:')', color:6, attr:0}
    ]);
} finally { await shop.session.close(); }

// Successive menu choices reuse the command-name buffer. Pinned C prints
// a successful bind each time, including the final unbind.
const binding = await createSession(config);
try {
    for (const key of [...keys, ...'#optionsfull\n>>>>>>u\n']) await binding.session.step(key);
    for (const [choice, oldName, newName] of [
        ['f','movesouthwest','apply'], ['g','apply','attributes'], ['a','attributes','nothing']
    ]) {
        await binding.session.step('a');
        await binding.session.step('b');
        const changed = await binding.session.step(choice);
        assert.equal(changed.screen.cells[0].map(c=>c.ch).join('').trim(),
            `Changed key 'b' from "${oldName}" to "${newName}".--More--`);
        await binding.session.step(' ');
    }
} finally { await binding.session.close(); }

// spot_monsters announces the actual pet while sober. After a hallucinating
// hero notices another tame kitten, the article follows the apparent monster.
const spotting = await createSession({...config, nethackrc:config.nethackrc+'OPTIONS=spot_monsters\n'});
try {
    for (const [input, message] of [
        ['  ', 'You see your kitten.'],
        ['\x17potion of hallucination\nqe \x07tame kitten\nm.m.', 'You see a Luggage.']
    ]) {
        let seen;
        for (const key of input) seen = await spotting.session.step(key);
        assert.equal(seen.screen.cells[0].map(c=>c.ch).join('').trim(),message);
    }
} finally { await spotting.session.close(); }

const blast = await createSession({...config, nethackrc:config.nethackrc.replace('role:Valkyrie','role:Wizard')
    +'OPTIONS=pettype:none,!tips\n'});
try {
    let death;
    for (const key of ' \x17blindfold\n\x07sleeping gas spore\nPnFkFk\x07sleeping gas spore\nFn  ynnnnnn')
        death = await blast.session.step(key);
    const rows = death.screen.cells.map(row => row.map(cell=>cell.ch).join(''));
    assert.ok(rows.some(row => row.includes('|   killed by an   |')));
    assert.ok(rows.some(row => row.includes('|    explosion     |')));
} finally { await blast.session.close(); }

// Restart from the ordinary game file before taking a portable snapshot.
for (const withLandmark of [false, true]) {
    let file;
    const storage = { getItem: () => file, setItem: (_, value) => { file = value; } };
    let started = await createSession(config, { storage });
    await started.session.step(' ');
    const snapshot = await started.session.exportLivesnap();
    const {currentLevel} = snapshot.game.manifest;
    const landmarkKey = 'ai.mazesofmenace.phase2.map-descriptions.v1';
    if (withLandmark) {
        await started.session.close();
        snapshot.game.manifest.requirements = [...(snapshot.game.manifest.requirements ?? []), landmarkKey].sort();
        (snapshot.game.parts[currentLevel].extensions ??= {})[landmarkKey] = {
            descriptions: [{position:[18,12], text:'carved tile', color:'red', glyph:'!'}]
        };
        started = await importLivesnap(snapshot,config,{storage});
    }
    for (const key of 'Sy   ')
        if ((await started.session.step(key)).phase === 'terminal') break;
    await started.session.close();

    const launch = withLandmark ? {...config,datetime:'20260115120100'} : config;
    const resumed = await createSession(launch, { storage });
    try {
        let obs = resumed.observation;
        for (let i = 0; i < 10 && obs.phase === 'prompt'; ++i) {
            const prompt = obs.screen.cells[0].map(cell => cell.ch).join('');
            obs = await resumed.session.step(/keep the save/i.test(prompt) ? 'n' : ' ');
        }
        assert.equal(obs.phase, 'command');
        const restored = await resumed.session.exportLivesnap();
        assert.deepEqual(restored.game.parts.global.player, snapshot.game.parts.global.player);
        // The restored character keeps its original birthday, which the save file stored.
        const global = restored.game.parts.global;
        assert.equal(global.extensions?.['org.nethack.original-birth'], undefined);
        assert.equal(global.time.birthDatetime, snapshot.game.parts.global.time.birthDatetime);
        const {session:copy} = await importLivesnap(restored,launch);
        try {
            assert.deepEqual(await copy.exportLivesnap(),restored);
            for (const key of 's.\x1a#redo\n\x1ah')
                assert.deepEqual(await copy.step(key),await resumed.session.step(key));
        } finally { await copy.close(); }
        assert.deepEqual(restored.game.parts[currentLevel].extensions?.[landmarkKey],
            snapshot.game.parts[currentLevel].extensions?.[landmarkKey]);
    } finally {
        await resumed.session.close();
    }
}

// Linux save filenames distinguish player names that differ only by case.
{
    let saved;
    const storage = {getItem: () => saved, setItem: (_, value) => { saved = value; }};
    const named = name => ({...config, nethackrc:config.nethackrc
        .replace('Explorer', name).replace('playmode:debug,', '')});
    const started = await createSession(named('Sneaky'), {storage});
    try {
        for (const key of ' Sy') await started.session.step(key);
    } finally { await started.session.close(); }
    for (const [name, message] of [['sneaky', /Book of Odin/], ['Sneaky', /welcome back/]]) {
        const reopened = await createSession(named(name), {storage});
        try { assert.match(reopened.observation.screen.cells[0].map(cell => cell.ch).join(''), message); }
        finally { await reopened.session.close(); }
    }
}

// Three brain meals extend the pet's initial hunger deadline by 35, 15 and 30 turns.
{
    const {session} = await createSession({seed:130, datetime:'20000115090000', tzOffset:300,
        nethackrc:'OPTIONS=name:Elanor,role:Valkyrie,race:human,gender:female,align:neutral\n'
            + 'OPTIONS=!tutorial,!autopickup,disclose:-i -a -v -g -c -o,playmode:debug\n'
            + 'OPTIONS=!legacy,pettype:none\n'});
    try {
        const monsters = ['tame master mind flayer', 'hostile iron golem', 'hostile owlbear'];
        for (const monster of monsters)
            for (const key of '\x07' + monster + '\n  \x1b') await session.step(key);
        for (const key of 'hjlks..  '.repeat(10) + 'hjlks.. ') await session.step(key);
        const {game} = await session.exportLivesnap();
        const level = game.parts[game.manifest.currentLevel];
        const pet = Object.values(level.entities.monsters).find(m => m.species === 'master mind flayer');
        assert.equal(pet.extra.pet.hungryAtMove, '1081');
    } finally { await session.close(); }
}
