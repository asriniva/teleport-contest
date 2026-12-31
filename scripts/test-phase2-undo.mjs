import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CVFS } from '../js/c-runtime/vfs.js';
import * as adapter from '../phase2-adapter.mjs';
const {createSession, importLivesnap} = adapter;

// Pin both copies to Phase I (87baf07), even in a checkout without Git history.
for (const [name, digest] of Object.entries({
    isaac64: '0e6f41b795f49e58f0d410785c8d14c8dd9d68ac9143ae68319bd555ea247d1e',
    terminal: '43cdd662b628f28b76fca03c426782d25d1b6b3d1762ae09010f49d2eb96af8e',
    storage: '38804e1048c8b2520d60c2dcbe90f86c47627a6d3094a832b85af8756a07fe6c',
})) {
    for (const dir of ['frozen', 'js']) {
        const file = new URL(`../${dir}/${name}.js`, import.meta.url);
        assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), digest, file.pathname);
    }
}

const { segments } = JSON.parse(readFileSync(new URL('../phase2/example/session.json', import.meta.url)));
const config = segments[0].config;
const ctrlZ = '\x1a';

async function start(overrides) {
    const game = await createSession({ ...config, ...overrides });
    // Advancing through the opening More page may reuse the RNG log buffer.
    if (!overrides) assert.equal(game.observation.rng[0], 'rn2(2)=1');
    const first = game.session.step(' ');
    assert.equal(first.phase, 'command');
    return { session: game.session, first };
}
function play(session, keys) {
    let last;
    for (const key of keys) last = session.step(key);
    return last;
}
function restored(observation, expected) {
    assert.deepEqual(observation, { ...expected, rng: [], animationFrames: [] });
}

// Escape starts an altmeta prompt. Only a subsequent command-boundary
// control key navigates, including after import and a replayed branch.
for(const [layout,key] of [[0,ctrlZ],[-1,'\x19'],[1,ctrlZ]]){
    const {session}=await start({nethackrc:config.nethackrc+'OPTIONS=altmeta,number_pad:'+layout+'\n'});
    let copy;
    try{
        const before=session.step('s'), saved=await session.exportLivesnap();
        assert.equal(saved.game.parts.global.gameplayFlags.combineMetaEscape,true);
        ({session:copy}=await importLivesnap(saved));
        for(const game of [session,copy]){
            const prompt=game.step('\x1b');
            assert.equal(prompt.phase,'prompt');
            const result=game.step(key);
            assert.equal(result.phase,'command');
            assert.match(result.screen.cells[0].map(c=>c.ch).join(''),/Unknown command 'M-\^[YZ]'/);
            const after=await game.exportLivesnap();
            restored(game.step(key),before);
            assert.deepEqual(await game.exportLivesnap(),saved);
            restored(play(game,'#redo\n'),result);
            assert.deepEqual(await game.exportLivesnap(),after);
            restored(game.step(key),before);
            assert.deepEqual(game.step('\x1b'),prompt);
            assert.deepEqual(game.step(key),result);
            after.game.parts.global.hero.conduct.reserved1++;
            assert.deepEqual(await game.exportLivesnap(),after);
        }
    }finally{await copy?.close();await session.close();}
}

// Counting floor containers must not consume the hallucinated menu glyphs.
{
    const {session} = await start({nethackrc: config.nethackrc + 'OPTIONS=menu_objsyms:entries\n'});
    try {
        const before = play(session, '\x17empty sack\n\x17empty oilskin sack\n\x17potion of hallucination\nqg  dedf');
        const save = await session.exportLivesnap();
        const copy = (await importLivesnap(save)).session;
        try {
            for (const command of ['#loot\n', '#tip\n']) {
                const menu = play(session, command);
                assert.equal(menu.phase, 'prompt');
                assert.deepEqual(menu.screen.cells.slice(2, 4).map(row => row.map(c => c.ch).join('').trim()),
                    ['a ( a bag', 'b ? a bag']);
                assert.deepEqual(play(copy, command), menu);
                assert.deepEqual(copy.step('\x1b'), session.step('\x1b'));
                for (const game of [session, copy]) {
                    restored(game.step(ctrlZ), before);
                    assert.deepEqual(await game.exportLivesnap(), save);
                }
            }
        } finally { copy.close(); }
    } finally { session.close(); }
}

// On Air a single move can show several messages before returning to the command prompt.
{
    const { session } = await start();
    try {
        const before = play(session, '\x16?\n  M' + ' '.repeat(15) + '\x1b\x1bsh');
        const first = session.step('j');
        assert.equal(first.phase, 'prompt');
        assert.deepEqual(session.step(ctrlZ).screen, first.screen);
        const next = session.step('\r');
        assert.match(next.screen.cells[0].map(c => c.ch).join(''), /Wizard of Yendor.*--More--/);
        const end = session.step('\x1b');
        assert.equal(end.phase, 'command');
        const save = await session.exportLivesnap();
        restored(session.step(ctrlZ), before);
        restored(play(session, '#redo\n'), end);
        assert.deepEqual(await session.exportLivesnap(), save);

        restored(session.step(ctrlZ), before);
        const prior = play(session, 'j    ');
        const question = play(session, 'k    ');
        assert.match(question.screen.cells[0].map(c => c.ch).join(''), /Die\? \[yn\] \(n\)/);
        const survived = play(session, 'n    ');
        const alive = await session.exportLivesnap();
        restored(session.step(ctrlZ), prior);
        restored(play(session, '#redo\n'), survived);
        assert.deepEqual(await session.exportLivesnap(), alive);
        restored(session.step(ctrlZ), prior);
        const possessions = play(session, 'k    y');
        assert.match(possessions.screen.cells[0].map(c => c.ch).join(''), /possessions identified/);
        restored(play(session, 'aAa'), possessions);
    } finally { await session.close(); }
}

// A key typed before the first command rewinds startup instead of relaunching the game,
// both for a new hero and for a restored save.
{
    const change = CVFS.prototype._changed, games = new Set(), files = new Map();
    CVFS.prototype._changed = function (...args) {
        games.add(this);
        return change.apply(this, args);
    };
    const storage = {getItem:key => files.get(key) ?? null, setItem:(key, value) => files.set(key, String(value)),
        removeItem:key => files.delete(key)};
    const top = o => o.screen.cells.slice(0, 24).map(row => row.map(c => c.ch).join('')).join('\n');
    const launch = async () => {
        const game = await createSession({seed:4242, datetime:'20260115120000', tzOffset:0,
            nethackrc:'OPTIONS=name:Ann,role:Wizard,playmode:debug,mods:none\n'}, {storage});
        games.clear();
        return game;
    };
    try {
        let {session, observation:o} = await launch();
        for (const [question, keys] of [[/Shall I pick/, 'xy'], [/Is this ok/, 'x#y'], [/Book of/, 'x '],
            [/welcome to NetHack/, 'x '], [/Do you want a tutorial/, 'x n']]) {
            assert.match(top(o), question);
            o = play(session, keys);
        }
        assert.equal(o.phase, 'command');
        assert.equal(games.size, 1, 'a startup key relaunched the game');
        assert.equal(play(session, 'Sy ').phase, 'terminal');
        session.close();

        ({session, observation:o} = await launch());
        assert.match(top(o), /welcome back/);
        assert.match(top(play(session, 'x ')), /keep the save file/);
        assert.equal(play(session, 'x#3').phase, 'prompt');
        o = session.step('n');
        assert.equal(o.phase, 'command');
        assert.equal(games.size, 1, 'a key typed after restoring relaunched the game');
        assert.match(top(session.step('i')), /Weapons/);
        session.close();
    } finally { CVFS.prototype._changed = change; }
}

// Ctrl-P consumes the next key to restore this question, not later questions in the same move.
{
    const {segments:[{seed, datetime, nethackrc, moves}]} = JSON.parse(readFileSync(
        new URL('../tests/recordings/native/wizard-bones-pair.session.json', import.meta.url)));
    const {session} = await createSession({seed, datetime, tzOffset:0, nethackrc:nethackrc + 'OPTIONS=msg_window:single\n'});
    const change = CVFS.prototype._changed, games = new Set();
    CVFS.prototype._changed = function (...args) {
        games.add(this);
        return change.apply(this, args);
    };
    try {
        const ready = play(session, moves.slice(0, moves.indexOf('ey ')));
        const searched = session.step('s');
        restored(session.step(ctrlZ), ready);
        restored(play(session, '#redo\n'), searched);
        restored(session.step(ctrlZ), ready);
        const die = play(session, 'ey ');
        assert.notDeepEqual(session.step('\x10').screen, die.screen);
        restored(session.step('x'), die);
        const bones = play(session, 'y ');
        assert.match(bones.screen.cells[0].map(c => c.ch).join(''), /Save bones\?/);
        const launched = games.size;
        for (const key of 'xz#') restored(session.step(key), bones);
        assert.equal(games.size, launched, 'rejected bones answers relaunched the game');
        restored(session.step(ctrlZ), bones);
        assert.equal(play(session, 'y  ').phase, 'terminal');
        assert.equal(games.size, launched, 'writing bones or score files relaunched the game');
    } finally {
        CVFS.prototype._changed = change;
        session.close();
    }
}

// Dying removes the level files. Each disclosure answer still retries the
// final command from its checkpoint instead of relaunching the game.
{
    const change = CVFS.prototype._changed, games = new Set();
    CVFS.prototype._changed = function (...args) {
        games.add(this);
        return change.apply(this, args);
    };
    const { session } = await start();
    try {
        play(session, '\x16?\n  M' + ' '.repeat(15) + '\x1b\x1bsh');
        let o = play(session, 'j    k    y');
        assert.match(o.screen.cells[0].map(c => c.ch).join(''), /possessions identified/);
        const launched = games.size, question = o => /\[ynq\]/.test(o.screen.cells[0].map(c => c.ch).join(''));
        for (let i = 0; question(o) && i < 10; i++) o = session.step('n');
        assert.equal(games.size, launched, 'a disclosure answer relaunched the game');
        for (let i = 0; o.phase === 'prompt' && i < 10; i++) o = session.step('\r');
        assert.equal(o.phase, 'terminal');
    } finally {
        CVFS.prototype._changed = change;
        await session.close();
    }
}

// A report opened on a new branch sees the mark before its last page closes.
{
    const { session, first } = await start();
    try {
        play(session, 's' + ctrlZ);
        const page = play(session, '#conduct\n');
        assert.equal(page.phase, 'prompt');
        assert.match(page.screen.cells.map(row => row.map(c => c.ch).join('')).join('\n'), /You have used undo once/);
        const done = session.step('\x1b');
        const saved = await session.exportLivesnap();
        restored(session.step(ctrlZ), first);
        restored(play(session, '#redo\n'), done);
        assert.deepEqual(await session.exportLivesnap(), saved);
    } finally { await session.close(); }
}

// A time highlight and a persistent condition can occupy the same status row.
// The timer belongs to the enabled display only, including after branching.
{
    const {session}=await start({nethackrc:config.nethackrc+
        '\nOPTIONS=statuslines:3,time,statushilites:4,weaponstatus,armorstatus,terrainstatus\n'+
        'OPTIONS=hilite_status:time/up/yellow\nOPTIONS=hilite_status:condition/blind/red\n'});
    const key='org.nethack.tty-status-highlights';
    let copy,disabled;
    try{
        const before=play(session,'\x17uncursed potion of blindness\nqe');
        const saved=await session.exportLivesnap();
        assert.ok(saved.game.parts.presentation.extensions[key].fields.length);
        const loaded=await importLivesnap(saved);
        copy=loaded.session;
        restored(loaded.observation,before);
        const after=play(session,'ss');
        assert.deepEqual(play(copy,'ss'),after);
        for(const game of [session,copy]){
            restored(play(game,'2'+ctrlZ),before);
            assert.deepEqual(await game.exportLivesnap(),saved);
            restored(play(game,'#redo 2\n'),after);
            restored(play(game,'2'+ctrlZ),before);
        }
        assert.deepEqual(play(copy,'..'),play(session,'..'));
        assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
        const p=saved.game.parts.presentation;
        delete p.extensions[key];
        ({session:disabled}=await importLivesnap(saved));
        assert.equal((await disabled.exportLivesnap()).game.parts.presentation.extensions?.[key],undefined);
    }finally{await disabled?.close();await copy?.close();await session.close();}
}

// The stronger of two identical colors must survive reload and history replay.
{
    const { session } = await start({
        nethackrc: config.nethackrc + '\nOPTIONS=statushilites:4,hilite_status:gold/>10/red/>20/red/always/yellow\n'
    });
    let copy;
    try {
        const before = play(session, '\x17100 gold pieces\n \x1b');
        const saved = await session.exportLivesnap();
        const highlights = saved.game.parts.presentation.extensions['org.nethack.tty-status-highlights'];
        assert.equal(highlights.fields[0].selected, 1);
        copy = (await importLivesnap(saved)).session;
        for (const game of [session, copy]) {
            assert.deepEqual(await game.exportLivesnap(), saved);
            const after = game.step('s');
            restored(game.step(ctrlZ), before);
            assert.deepEqual(await game.exportLivesnap(), saved);
            restored(play(game, '#redo\n'), after);
        }
    } finally {
        await session.close();
        await copy?.close();
    }
}

// A new rule takes effect on the next gold update, even with a prior color.
for (const [edit, prior] of [['jab', 'default'], ['jn<110\nb', 'default'], ['gold/<110/red', 4]]) {
    const { session } = await start(prior === 4 ? {
        nethackrc: config.nethackrc + '\nOPTIONS=statushilites:4,hilite_status:gold/always/blue\n'
    } : {});
    let copy;
    try {
        const before = play(session, '#optionsfull\n:status highlight rules\n\n' + edit + '\n \x1b\x1b');
        const reloaded = await importLivesnap(await session.exportLivesnap());
        copy = reloaded.session;
        restored(reloaded.observation, before);
        const gold = obs => obs.screen.cells[23].find(cell => cell.ch === '$').color;
        assert.equal(gold(before), prior);
        for (const [keys, color] of [['s\x17100 gold pieces\n', 1], [ctrlZ, prior], ['#redo\n', 1]]) {
            const expected = play(session, keys);
            assert.equal(gold(expected), color);
            assert.deepEqual(play(copy, keys), expected);
        }
        assert.deepEqual(await copy.exportLivesnap(), await session.exportLivesnap());
    } finally {
        await session.close();
        await copy?.close();
    }
}

const { session, first } = await start({ historyLimit: 2 });
try {
    restored(session.step(ctrlZ), first);
    const wait = session.step('.');
    const waitSave = await session.exportLivesnap();
    const originalName = waitSave.game.parts.global.player.name;
    waitSave.game.parts.global.player.name = 'changed by caller';
    assert.equal(session.step('F').phase, 'prompt');
    const fight = session.step('h');
    assert.equal(fight.phase, 'command');
    restored(session.step(ctrlZ), wait);
    assert.equal((await session.exportLivesnap()).game.parts.global.player.name, originalName);
    restored(play(session, '#redo\n'), fight);
    restored(play(session, '99' + ctrlZ), first);
    restored(play(session, '#redo 99\n'), fight);
    const search = session.step('s');
    restored(play(session, '#undo 99\n'), wait);
    restored(play(session, '#redo 99\n'), search);
    // The tty editor accepts 80 characters, while a raw count is read outside it.
    for (const count of ['9'.repeat(74), '0'.repeat(73) + '2']) {
        restored(play(session, '#undo ' + count + '\n'), wait);
        restored(play(session, '#   \n'), wait);
        restored(play(session, '#redo ' + count + '\n'), search);
        restored(play(session, '0'.repeat(300) + '2' + ctrlZ), wait);
        restored(play(session, '#redo 2\n'), search);
    }
    restored(play(session, '2' + ctrlZ), wait);
    restored(play(session, '#\x1b'), wait);
    restored(play(session, '#?\n\x1b\x1b'), wait);
    restored(play(session, '#zz\x1b\r'), wait);
    restored(play(session, '#redo\n'), fight);
    restored(session.step(ctrlZ), wait);
    const branch = session.step('s');
    const reference = await start();
    try {
        reference.session.step('.');
        assert.deepEqual(branch, reference.session.step('s'));
    } finally { reference.session.close(); }
    restored(play(session, '#redo\n'), branch);
    restored(session.step(ctrlZ), wait);
    restored(play(session, '#redo\n'), branch);
    assert.deepEqual(play(session, '#conduct\n').screen.cells
        .map(row => row.map(cell => cell.ch).join('')).join('\n').includes('You have used undo once.'), true);
} finally { session.close(); }

// Cancelling the second prompt still commits the completed search.
{
    const {session, first} = await start();
    try {
        for (const cancel of ['\x1b', '\n']) {
            const tip = play(session, '2#search\n' + cancel);
            assert.equal(tip.turn, first.turn + 1);
            const saved = await session.exportLivesnap();
            assert.equal(saved.game.parts.global.hero.conduct.reserved1, Number(cancel === '\n'));
            restored(session.step(ctrlZ), first);
            restored(play(session, '#redo\n'), tip);
            assert.deepEqual(await session.exportLivesnap(), saved);
            restored(session.step(ctrlZ), first);
        }
    } finally { session.close(); }
}

// Erasing an autocompleted command and cancelling joins the previous move.
{
    const { session } = await start();
    try {
        const before = session.step('.');
        session.step('s');
        const cancel = '#q\x7f\x7f\x1b';
        const tip = play(session, cancel);
        const save = await session.exportLivesnap();
        for (let i = 0; i < 2; i++) {
            restored(play(session, '01' + ctrlZ), before);
            restored(play(session, cancel), before);
            restored(play(session, '#redo 1\n'), tip);
            assert.deepEqual(await session.exportLivesnap(), save);
        }
    } finally { session.close(); }
}

// Extended map commands must finish the same command after cursor input resumes.
{
    const {session, first} = await start({nethackrc: config.nethackrc + 'OPTIONS=!tips\n'});
    try {
        let previous = first;
        for (const keys of ['#glance\nhh\x1b', '#whatis\ny hh\x1b', '#travel\nl\x1b', '#travel\nh.']) {
            const target = play(session, keys);
            assert.equal(target.phase, 'command');
            const saved = await session.exportLivesnap();
            restored(session.step(ctrlZ), previous);
            restored(play(session,'#redo\n'), target);
            const copy = await importLivesnap(saved);
            try {
                assert.deepEqual(await copy.session.exportLivesnap(), saved);
                assert.deepEqual(session.step('s'), copy.session.step('s'));
                restored(session.step(ctrlZ), target);
                previous = play(session, '#redo\n');
            } finally { copy.session.close(); }
        }
    } finally { session.close(); }
}

// Cancelling the quick-look cursor restores verbose mode and completes one move.
{
    const {session, first} = await start();
    try {
        const initial = await session.exportLivesnap();
        assert.equal(play(session,';\x1b\x1bh').phase,'prompt');
        for (const [next, previous] of [['m','M'], ['a','A']]) {
            const target = session.step(next);
            assert.equal(target.phase, 'prompt');
            assert.deepEqual(play(session, previous + next).screen.cursor, target.screen.cursor);
        }
        const cancelled = session.step('\x1b');
        assert.equal(cancelled.phase,'command');
        assert.deepEqual(cancelled.screen.cursor,first.screen.cursor);
        const after = await session.exportLivesnap();
        assert.equal(after.game.parts.global.gameplayFlags.verboseCombat,initial.game.parts.global.gameplayFlags.verboseCombat);
        restored(session.step(ctrlZ),first);
        restored(play(session,'#redo\n'),cancelled);
        assert.deepEqual(await session.exportLivesnap(),after);
        restored(session.step(ctrlZ),first);
        const tip = session.step(';');
        assert.equal(tip.phase,'prompt');
        assert.deepEqual(session.step('q').screen,tip.screen);
        assert.equal(session.step(' ').phase,'prompt');
        assert.equal(session.step('\r').phase,'prompt');
        assert.equal(session.step('\x1b').phase,'command');
        restored(session.step(ctrlZ),first);
    } finally { session.close(); }
}

for (const mode of [-1, 0, 1, 2, 3, 4]) {
    const setting = 'number_pad:' + mode, undo = mode === -1 ? '\x19' : ctrlZ;
    const count = mode > 0 ? 'n2' : '2';
    const game = await start({ nethackrc: config.nethackrc + '\nOPTIONS=' + setting + '\n' });
    try {
        const tip = play(game.session, '..');
        const prefix = count.slice(0, -1) + '0';
        for (const digits of [count, prefix + '2', prefix + '2']) {
            restored(play(game.session, digits + undo), game.first);
            restored(play(game.session, '#redo 2\n'), tip);
        }
        // The same prefix can also end in a real zero-count command.
        const zero = play(game.session, prefix + undo);
        assert.equal(zero.phase, 'command');
        restored(game.session.step(undo), tip);
        restored(play(game.session, '#redo\n'), zero);
        // Editing the count makes the control key ordinary input and forks the history.
        restored(game.session.step(undo), tip);
        const saved = await game.session.exportLivesnap();
        for (const erase of ['\x08', '\x7f']) {
            const branch = play(game.session, count + erase + undo);
            assert.equal(branch.phase, 'command');
            const after = await game.session.exportLivesnap();
            assert.equal(after.game.parts.global.hero.conduct.reserved1, 1);
            restored(play(game.session, '#redo\n'), branch);
            restored(game.session.step(undo), tip);
            assert.deepEqual(await game.session.exportLivesnap(), saved);
            restored(play(game.session, '#redo\n'), branch);
            assert.deepEqual(await game.session.exportLivesnap(), after);
            restored(game.session.step(undo), tip);
        }
        // Resuming after an erased count must echo the next digit, including zero.
        const echo = keys => play(game.session, keys).screen.cells[0].map(c => c.ch).join('').trimEnd();
        assert.equal(echo(count + '\b'), 'Count:');
        assert.equal(echo('0'), 'Count: 0');
        assert.equal(echo('4\x7f1'), 'Count: 1');
        assert.equal(game.session.step('\x1b').phase, 'command');
        restored(game.session.step(undo), tip);
    } finally { game.session.close(); }
}
const rebound = await start({ nethackrc: config.nethackrc + '\nOPTIONS=number_pad:1\nBIND=v:count,n:fight\n' });
try {
    const before = play(rebound.session, '.');
    const fight = play(rebound.session, 'n' + ctrlZ);
    assert.equal(fight.turn, before.turn);
    assert.match(fight.screen.cells[0].map(cell => cell.ch).join(''), /The 'n' prefix should be followed by a movement command/);
    const count = play(rebound.session, 'v2' + ctrlZ);
    assert.match(count.screen.cells[0].map(cell => cell.ch).join(''), /Suspend command not available/);
    restored(rebound.session.step(ctrlZ), fight);
} finally { rebound.session.close(); }
const baseRecord = JSON.parse(readFileSync(new URL('../phase2/example/base.livesnap.json', import.meta.url)));
// Quitting after Undo commits the branch before disclosure, even without a new command prompt.
{
    const record = structuredClone(baseRecord);
    const {hero, gameplayFlags} = record.game.parts.global;
    hero.conduct.reserved1 = 2;
    const policy = gameplayFlags.disclosurePolicy;
    for (const key of Object.keys(policy)) policy[key] = key === 'conduct' ? 'always' : 'never';
    const {session} = await importLivesnap(record);
    try {
        const page = play(session, 's' + ctrlZ + '#quit\nyn'); // confirm quit, decline wizard core dump
        assert.match(page.screen.cells.map(row => row.map(cell => cell.ch).join('')).join('\n'),
            /You used undo thrice\./);
    } finally { await session.close(); }
}
// Agreeing to the wizard-mode core dump aborts the game: it ends on the screen last shown.
{
    const {session} = await importLivesnap(baseRecord);
    try {
        const question = play(session, 's' + ctrlZ + '#redo\n#quit\ny');
        assert.match(question.screen.cells[0].map(c => c.ch).join(''), /^Dump core\? \[ynq\] \(q\)/);
        const ended = session.step('y');
        assert.deepEqual(ended, { ...question, phase: 'terminal', rng: [], animationFrames: [] });
        assert.deepEqual(session.step(ctrlZ), ended);
        assert.deepEqual(session.step('s'), ended);
    } finally { await session.close(); }
}
// A single species hides the 'a' response but still accepts it.
for (const count of [1, 2]) {
    const record = structuredClone(baseRecord);
    for (const vital of Object.values(record.game.parts.global.progress.monsterVitality).slice(0, count))
        vital.born = vital.died = 1;
    const {session} = await importLivesnap(record);
    try {
        const question = play(session, 's' + ctrlZ + '#redo\n#quit\nynnn');
        assert.match(question.screen.cells[0].map(c => c.ch).join(''), /creatures vanquished/);
        assert.match(session.step('A').screen.cells[0].map(c => c.ch).join(''),
            count === 1 ? /Vanquished creatures/ : /Sort order/);
    } finally { await session.close(); }
}
// A saved key layout can differ from the rc file after an in-game option change.
{
    const record = structuredClone(baseRecord);
    record.game.parts.global.gameplayFlags.commandBindings = [{key:'~',command:'#'}, {key:'#',command:'nothing'}];
    const {session} = await importLivesnap(record);
    try {
        const start = session.step('s'), tip = session.step('.');
        for (let i = 0; i < 2; i++) {
            restored(play(session,'~undo\n'),start);
            restored(play(session,'~redo\n'),tip);
        }
        restored(play(session,'~undo\n'),start);
        restored(play(session,'~redx\x1b\x1b'),start);
        const branch = session.step('s');
        restored(play(session,'~redo\n'),branch);
        const after = play(session,'.\x12');
        const save = await session.exportLivesnap();
        restored(play(session,'~redo\n'),after);
        restored(play(session,'~undo 2\n'),branch);
        restored(play(session,'~redo 2\n'),after);
        assert.deepEqual(await session.exportLivesnap(),save);
        assert.equal((await session.exportLivesnap()).game.parts.global.hero.conduct.reserved1,1);
    } finally { await session.close(); }
}
// After repeated dismissals an item choice must still reach its own menu.
for (const open of ['i','\x01','#inventory\n']) {
    const {session}=await start();
    try {
        const before=play(session,'i i i\x1bi\x1bi\ni\ni\ri\r');
        const item=play(session,open+'a');
        assert.equal(item.phase,'prompt');
        assert.match(item.screen.cells[0].map(c=>c.ch).join(''),/Do what with the spear/);
        const after=session.step('\x1b'), saved=await session.exportLivesnap();
        restored(session.step(ctrlZ),before);
        restored(play(session,'#redo\n'),after);
        assert.deepEqual(await session.exportLivesnap(),saved);
    } finally { session.close(); }
}

// Drop everything, then resume with the schema default for an empty inventory.
{
    const {session} = await importLivesnap(baseRecord);
    try {
        play(session, 'Tdadbdcdd');
        const record = await session.exportLivesnap();
        assert.deepEqual(record.game.parts.global.hero.inventory, []);
        delete record.game.parts.global.hero.inventory;
        const {session: resumed} = await importLivesnap(record);
        try {
            for (const key of 'i.' + ctrlZ + '#redo\ns')
                assert.deepEqual(resumed.step(key), session.step(key));
            assert.deepEqual(await resumed.exportLivesnap(), await session.exportLivesnap());
        } finally { resumed.close(); }
    } finally { session.close(); }
}
{
    const config = {...baseRecord.config,nethackrc:baseRecord.config.nethackrc+'\nOPTIONS=!bgcolors,!cmdassist,!tips,!autodescribe\n'};
    const {session} = await createSession(config);
    try {
        const armed = play(session,' \x17blessed halberd\nTwe');
        assert.equal(play(session,'ae').phase,'prompt');
        assert.equal(session.step('$').screen.cells[4][3].ch,'$');
        assert.equal(session.step('$').screen.cells[4][3].ch,'─');
        const cancelled = session.step('\x1b');
        restored(session.step(ctrlZ),armed);
        restored(play(session,'#redo\n'),cancelled);
    } finally { session.close(); }
}
{
    const record = structuredClone(baseRecord);
    const {hero,entities} = record.game.parts.global;
    Object.assign(entities.objects['object:50'], {type:'iron shoes', wornMask:'32'});
    hero.equipment.boots = hero.equipment.shield;
    delete hero.equipment.shield;
    const {session} = await importLivesnap(record);
    try {
        const before = play(session,'....');
        const first = session.step('T');
        assert.match(first.screen.cells[0].map(cell => cell.ch).join(''), /You finish taking off your shoes\./);
        restored(session.step(ctrlZ), before);
        restored(play(session,'#redo\n'), first);
        restored(session.step(ctrlZ), before);
        assert.deepEqual(session.step('T'), first);
    } finally { await session.close(); }
}
// Identical expressions can carry different actions. Preserve both list orders.
{
    const record = structuredClone(baseRecord);
    const rows = actions => actions.map(action => ({pattern:'silver ☾ marker', action}));
    const rules = {
        autopickupExceptions: rows(['always pick up', 'never pick up']),
        messageRules: rows(['show', 'suppress repeats', 'hide', 'stop for acknowledgement'])
    };
    Object.assign(record.game.parts.global.gameplayFlags, rules);
    const {session, observation} = await importLivesnap(record);
    async function checkRules() {
        const flags = (await session.exportLivesnap()).game.parts.global.gameplayFlags;
        for (const [key, expected] of Object.entries(rules)) assert.deepEqual(flags[key], expected);
    }
    try {
        await checkRules();
        const end = session.step('s');
        restored(session.step(ctrlZ), observation);
        await checkRules();
        restored(play(session, '#redo\n'), end);
        await checkRules();
    } finally { await session.close(); }
}
for (const redo of [false, true]) {
    const record = structuredClone(baseRecord);
    record.game.parts.global.gameplayFlags.messageRules = [{pattern:'anything to zap', action:'hide'}];
    const { session } = await importLivesnap(record);
    try {
        // Remove the rule through the full options menu, then rewind that move.
        play(session, '..s.#optionsfull\n       b\nra\nx' + ctrlZ);
        if (redo) play(session, '#redo\n');
        const row = session.step('z').screen.cells[0].map(cell => cell.ch).join('');
        assert.equal(row.includes('anything to zap'), redo);
    } finally { session.close(); }
}
for (const [rc, layout, keys] of [
    ['number_pad:1', 'numeric keypad', '4n1' + ctrlZ],
    ['number_pad:2', 'numeric keypad with pc compatibility', '2n1' + ctrlZ],
    ['number_pad:3', 'phone keypad', '2n1' + ctrlZ],
    ['number_pad:4', 'phone keypad with pc compatibility', '2n1' + ctrlZ],
    ['number_pad:-1', 'vi with y-z swap', '.\x19'],
    ['rest_on_space', null, ' ' + ctrlZ],
]) {
    const record = structuredClone(baseRecord), flags = record.game.parts.global.gameplayFlags;
    if (layout) flags.directionKeyLayout = layout;
    else flags.restOnSpace = true;
    const restored = await importLivesnap(record);
    record.config.nethackrc += '\nOPTIONS=' + rc + '\n';
    const control = await importLivesnap(record);
    try {
        for (const key of keys + '#redo\n')
            assert.deepEqual(await restored.session.step(key), await control.session.step(key));
    } finally { await restored.session.close(); await control.session.close(); }
}
// An import starts with the saved layout. Only a keypad transition performed
// in the actual game can remove the default Meta-2 two-weapon binding.
{
    const record = structuredClone(baseRecord);
    record.config.nethackrc += '\nOPTIONS=number_pad:1\n';
    const { session } = await importLivesnap(record);
    const binding = () => session.exportLivesnap().then(r => r.game.parts.global.gameplayFlags.commandBindings);
    try {
        assert.match(session.step('\xb2').screen.cells[0].map(c => c.ch).join(''), /two weapons/);
        play(session, 'Obb\x1b');
        play(session, 'Oba\x1b');
        const removed = [{key:'M-2', command:'nothing'}];
        assert.deepEqual(await binding(), removed);
        session.step(ctrlZ);
        assert.equal(await binding(), undefined);
        play(session, '#redo\n');
        assert.deepEqual(await binding(), removed);
        const restored = await importLivesnap(await session.exportLivesnap());
        try { assert.deepEqual(restored.session.step('\xb2'), session.step('\xb2')); }
        finally { restored.session.close(); }
    } finally { session.close(); }
}
{
    const record = structuredClone(baseRecord);
    const flags = record.game.parts.global.gameplayFlags;
    flags.directionKeyLayout = 'numeric keypad';
    flags.commandBindings = [{key:'h', command:'inventory'}];
    const { session } = await importLivesnap(record);
    try {
        play(session, 'Oba\x1bObd\x1b');
        session.step(ctrlZ);
        const hidden = await session.exportLivesnap();
        assert.ok(!hidden.game.parts.global.gameplayFlags.commandBindings?.some(b => b.key === 'h'));
        play(session, '#redo\n');
        const active = await session.exportLivesnap();
        assert.deepEqual(active.game.parts.global.gameplayFlags.commandBindings, flags.commandBindings);
        const resumed = await importLivesnap(active);
        try { assert.deepEqual(resumed.session.step('h'), session.step('h')); }
        finally { resumed.session.close(); }
    } finally { session.close(); }
}
for (const menu of ['', 'OPTIONS=extmenu']) {
    const rc = config.nethackrc + '\n' + menu + '\n';
    const control = await start({ nethackrc: rc });
    const configured = await start({ nethackrc: rc + 'AUTOCOMPLETE=undo,redo\n' });
    try {
        for (const key of '.#und\x1b\x1b#red')
            assert.deepEqual(configured.session.step(key), control.session.step(key));
    } finally { configured.session.close(); control.session.close(); }
}
const disabled = await start({ nethackrc: config.nethackrc + '\nOPTIONS=!undo\n' });
try {
    const suspended = disabled.session.step(ctrlZ);
    assert.match(suspended.screen.cells[0].map(cell => cell.ch).join(''), /Suspend command not available/);
    restored(play(disabled.session, '#redo\n'), suspended);
} finally { disabled.session.close(); }
// Reload with Undo off, then cross the option change in both directions.
{
    const game = await start({nethackrc: config.nethackrc + '\nBIND=~:toggle(undo)\n'});
    function toggle(session) {
        const result = session.step('~');
        return result.phase === 'prompt' ? session.step(' ') : result;
    }
    let save;
    try {
        toggle(game.session);
        save = await game.session.exportLivesnap();
        assert.equal(save.settings.historyEnabled, false);
    } finally { game.session.close(); }
    const {session, observation} = await importLivesnap(save);
    try {
        const suspended = session.step(ctrlZ);
        assert.match(suspended.screen.cells[0].map(c => c.ch).join(''), /Suspend command not available/);
        const unknown = play(session, '#undo 2\n');
        assert.match(unknown.screen.cells[0].map(c => c.ch).join(''), /#undo 2: unknown extended command/);
        const disabledTip = await session.exportLivesnap();
        const enabled = toggle(session);
        assert.equal((await session.exportLivesnap()).settings.historyEnabled, true);
        restored(session.step(ctrlZ), unknown);
        for (const keys of ['#undo\n', '#redo\n', '#?\n\x1b\x1b'])
            restored(play(session, keys), unknown);
        assert.deepEqual(await session.exportLivesnap(), disabledTip);
        assert.deepEqual(toggle(session), enabled);
        assert.equal((await session.exportLivesnap()).game.parts.global.hero.conduct.reserved1, 1);
        restored(play(session, '2' + ctrlZ), suspended);
        toggle(session);
        restored(play(session, '99' + ctrlZ), observation);
        assert.deepEqual(await session.exportLivesnap(), save);
    } finally { session.close(); }
}
console.log('Verified history limits, counted navigation, prompted moves, cancellation, branching, conduct and keypad modes.');

// Consecutive rewinds can cross an export without resuming the game.
// Check the selected command against both a fresh export and direct play.
{
    const {session,first}=await start();
    const ref=await start();
    try {
        const wait=session.step('.');
        ref.session.step('.');
        const save=await session.exportLivesnap();
        const search=session.step('s');
        const tip=session.step('\x12');
        restored(session.step(ctrlZ),search);
        restored(session.step(ctrlZ),wait);
        assert.deepEqual(await session.exportLivesnap(),save);
        restored(session.step(ctrlZ),first);
        restored(play(session,'#redo 3\n'),tip);
        restored(play(session,'#undo 1\n'),search);
        restored(session.step(ctrlZ),wait);
        const branch=session.step('.');
        assert.deepEqual(branch,ref.session.step('.'));
        restored(play(session,'#redo\n'),branch);
        const expected=await ref.session.exportLivesnap();
        expected.game.parts.global.hero.conduct.reserved1=1;
        assert.deepEqual(await session.exportLivesnap(),expected);
    } finally { session.close(); ref.session.close(); }
}

for (const [redo, pending] of [[false, ''], [true, ''], [false, '#red'], [true, '12']]) {
    let writes = 0, saved;
    const storage = { getItem: () => null, setItem(k, v) { writes++; saved = JSON.parse(v); } };
    const path = '/nethack/options.rc';
    const game = await createSession({ ...config, configfile_path: path }, { storage });
    try {
        const before = play(game.session, ' ');
        const after = play(game.session, '#saveoptions\n   yes\n');
        assert.equal(after.phase, 'command');
        restored(game.session.step(ctrlZ), before);
        if (redo) restored(play(game.session, '#redo\n'), after);
        if (pending) assert.equal(play(game.session, pending).phase, 'prompt');
        assert.equal(writes, 0);
    } finally { game.session.close(); }
    assert.equal(writes, 1);
    assert.equal(Object.hasOwn(saved.files, path), redo);
}
{
    let attempts = 0;
    const storage = {getItem:()=>null, setItem() {
        if (++attempts === 1) throw Error('storage unavailable');
    }};
    const {session:{step,close,exportLivesnap}} = await createSession(config,{storage});
    const first = step(' ');
    step('s');
    restored(step(ctrlZ),first);
    assert.throws(close,/storage unavailable/);
    await exportLivesnap();
    close();
    close();
    assert.equal(attempts,2);
    assert.throws(()=>step('s'),/session has ended/);
    await assert.rejects(exportLivesnap(),/command boundary/);
}
console.log('Verified that close publishes only the restored file state.');

{
    let saved;
    const storage = { getItem: () => saved ?? null, setItem(k, v) { saved = v; } };
    const launch = { ...config, configfile_path: 'options.rc' };
    const first = await createSession({ ...launch, nethackrc: launch.nethackrc + '\nOPTIONS=!time\n' }, { storage });
    try { play(first.session, ' #saveoptions\n   yes\n'); } finally { first.session.close(); }
    assert.ok(JSON.parse(saved).files['/nethack/options.rc']);
    const next = { ...launch, nethackrc: launch.nethackrc + '\nOPTIONS=time\n' };
    const shared = await createSession(next, { storage }), fresh = await createSession(next);
    try {
        assert.deepEqual(shared.observation, fresh.observation);
        assert.deepEqual(shared.session.step(' '), fresh.session.step(' '));
        assert.equal((await shared.session.exportLivesnap()).game.parts.global.gameplayFlags.showTime, true);
    } finally { shared.session.close(); fresh.session.close(); }
}

for (const redo of [false,true]) {
    const {session} = await start();
    try {
        play(session, '#saveoptions\n   yes\n' + ctrlZ);
        if (redo) play(session, '#redo\n');
        const view = play(session, '#wizloadlua\n/home/rodney/.nethackrc\n');
        const message = view.screen.cells[1].map(cell => cell.ch).join('');
        assert.match(message, redo ? /unexpected symbol near '#'/ : /function arguments expected near ','/);
    } finally { session.close(); }
}

const quendor = JSON.parse(readFileSync(new URL('../phase2/example/quendor.livesnap.json', import.meta.url)));
// A host can reuse its launch options or edit an imported record for a second game.
for (const open of [config => createSession(config), config => importLivesnap({...quendor, config})]) {
    const options = structuredClone(quendor.config);
    const opening = open(options);
    options.seed++;
    options.jsModules[0].files[options.jsModules[0].entry] = '';
    const {session, observation} = await opening;
    try {
        let current = observation;
        while (current.phase === 'prompt') current = await session.step(' ');
        const before = await session.exportLivesnap();
        assert.deepEqual(before.config, quendor.config);
        await session.step('\x12');
        const after = await session.exportLivesnap();
        assert.deepEqual(after.config, before.config);
        const mod = after.config.jsModules[0];
        mod.files[mod.entry] = '// caller edit';
        after.config.nethackrc = '';
        await session.step(ctrlZ);
        assert.deepEqual(await session.exportLivesnap(), before);
        await navigate(session, '#redo\n');
        assert.deepEqual((await session.exportLivesnap()).config, quendor.config);
        await session.step('\x12');
        assert.deepEqual((await session.exportLivesnap()).config, quendor.config);
    } finally { await session.close(); }
}
const imported = await importLivesnap(quendor,{...quendor.config,historyLimit:3});
async function navigate(session, keys) {
    let result;
    for (const key of keys) result = await session.step(key);
    return result;
}
// A statue trap queues a monster for deletion. A free level teleport purges it in savelev.
for (const source of [baseRecord, quendor]) {
    const level = source.game.manifest.currentLevel, {session} = await importLivesnap(source);
    try {
        if (source === baseRecord) await session.step('l'); // Step off the stairs.
        await navigate(session,'\x17statue trap\n');
        const before = await session.exportLivesnap();
        const {id} = Object.values(before.game.parts[level].entities.monsters).find(m => m.placement === 'deleted');
        let arrival = await navigate(session,'\x162\n');
        while (arrival.phase === 'prompt') arrival = await session.step(' ');
        const after = await session.exportLivesnap(), departed = after.game.parts[level];
        assert.notEqual(after.game.manifest.currentLevel, level);
        assert.ok(!departed.ordering.monsters?.includes(id));
        assert.ok(!departed.entities.monsters?.[id]);
        const pending = await importLivesnap(before);
        try { assert.deepEqual(await pending.session.exportLivesnap(),before); }
        finally { await pending.session.close(); }
        await session.step(ctrlZ);
        assert.deepEqual(await session.exportLivesnap(), before);
        restored(await navigate(session,'#redo\n'), arrival);
        assert.deepEqual(await session.exportLivesnap(), after);
        const {session:copy} = await importLivesnap(after);
        try {
            assert.deepEqual(await copy.exportLivesnap(),after);
            let view;
            async function compare(key) {
                view = await session.step(key);
                assert.deepEqual(await copy.step(key),view);
            }
            // Quendor replaces Sokoban. Choose Colossal Cave from the dungeon menu.
            const route = source === baseRecord ? '1\n' : '?\n F';
            for (const key of 's\x12\x16'+route) await compare(key);
            for (let i=0; view.phase==='prompt' && i<12; i++) await compare(' ');
            assert.equal(view.phase,'command');
            const returned = await session.exportLivesnap();
            assert.equal(returned.game.manifest.currentLevel,level);
            assert.deepEqual((await copy.exportLivesnap()).game.parts,returned.game.parts);
            for (const key of 's\x1a#redo\n\x1a.') await compare(key);
            assert.deepEqual((await copy.exportLivesnap()).game.parts,(await session.exportLivesnap()).game.parts);
        } finally { await copy.close(); }
    } finally { await session.close(); }
}

// A long binding edit and two short menus span multiple retry checkpoints.
{
    const {session, observation} = await importLivesnap(baseRecord);
    try {
        await navigate(session, '#optionsfull\n:bind keys\n\naz:search\n \x1b');
        const tip = await navigate(session, 'Obb\x1bOba\x1b');
        const save = await session.exportLivesnap();
        restored(await navigate(session, '3' + ctrlZ), observation);
        restored(await navigate(session, '#redo 3\n'), tip);
        assert.deepEqual(await session.exportLivesnap(), save);
    } finally { await session.close(); }
}
// A branch can re-intern a Lua lookup before the first map tip runs again.
{
    const {session, observation} = await importLivesnap(baseRecord);
    const look = '/y. \x1b\x1b ';
    try {
        const initial = await session.exportLivesnap();
        await navigate(session, look);
        await session.exportLivesnap();
        restored(await navigate(session, '9'+ctrlZ), observation);
        await navigate(session, 'k');
        const branch = await session.exportLivesnap();
        const tip = await navigate(session, look);
        restored(await navigate(session, '#undo 9\n'), observation);
        restored(await navigate(session, '#redo 9\n'), tip);
        restored(await navigate(session, '4'+ctrlZ), observation);
        const start = await session.exportLivesnap();
        assert.deepEqual(start, initial);
        await navigate(session, '#redo\n');
        assert.deepEqual(await session.exportLivesnap(), branch);
    } finally { await session.close(); }
}
// The first map cursor tip invokes Lua after a long stretch of native checkpoints.
for (const prompt of [';  \x1b','/y  \x1b\x1b','/y   . ' + 'x'.repeat(20) + 'nn\x1b','\x14  \x1b']) {
    const {session} = await importLivesnap(baseRecord);
    try {
        // Glance lands 57 inputs after the periodic save at 128.
        const before = await navigate(session, '\x12'.repeat(prompt[0] === ';' ? 185 : 84));
        const after = await navigate(session, prompt);
        assert.equal(after.phase,'command');
        restored(await navigate(session,'1'+ctrlZ),before);
        restored(await navigate(session,'#redo\n'),after);
        const tips = async () => (await session.exportLivesnap()).game.parts.global.commandContext.tipsShown;
        assert.equal(await tips(),'8');
        restored(await session.step(ctrlZ),before);
        assert.equal(await tips(),'0');
        await session.step('s');
        assert.equal(await tips(),'0');
    } finally { await session.close(); }
}
// Partial and full Redo across multiple departures must match the uncached save from direct play.
for (const [record, padding] of [[quendor,'\x12'], [baseRecord,'#foo\n']]) {
    async function crossing(rewind) {
        const {session} = await importLivesnap(record,{...record.config,historyLimit:120});
        try {
            let anchor, target;
            for (const floor of [6,7,8,5,9,4,7,5,8]) {
                let view = await navigate(session,'\x16'+floor+'\n');
                while (view.phase === 'prompt') view = await session.step(' ');
                target = await navigate(session,padding.repeat(11));
                anchor ??= target;
            }
            if (rewind) {
                if (rewind === 'full') {
                    // Materialize a middle floor before rewinding again.
                    await navigate(session,'48'+ctrlZ);
                    await session.exportLivesnap();
                    restored(await navigate(session,'48'+ctrlZ),anchor);
                } else {
                    await navigate(session,'\x12'.repeat(12));
                    restored(await navigate(session,'108'+ctrlZ),anchor);
                }
                if (record === baseRecord) await session.exportLivesnap();
                restored(await navigate(session,'#redo 96\n'),target);
            }
            const save = await session.exportLivesnap();
            // Reconstructing the same levels can visit them in a different order.
            assert.deepEqual(Object.keys(save.game.parts).filter(id => id.startsWith('level:')),
                save.game.manifest.levels.map(row => row.levelId));
            return save;
        } finally { await session.close(); }
    }
    const direct = await crossing();
    assert.deepEqual(await crossing('partial'),direct);
    if (record === baseRecord) assert.deepEqual(await crossing('full'),direct);
}
// Only the floor change can capture an early checkpoint. Both discarded trips must leave the same branch.
{
    async function branch(trip) {
        const {session} = await importLivesnap(baseRecord, {...baseRecord.config, historyLimit:5});
        try {
            const start = await navigate(session, '\x162\ns\x163\ns');
            const tip = await navigate(session, trip + '#annotate\nabandoned route\ns');
            const tipSave = await session.exportLivesnap();
            const annotated = tipSave.game.manifest.currentLevel;
            assert.equal(tipSave.game.parts.global.knowledge.levelOverview[annotated].customName, 'abandoned route');
            restored(await navigate(session, '3' + ctrlZ), start);
            restored(await navigate(session, '#redo 3\n'), tip);
            assert.deepEqual(await session.exportLivesnap(), tipSave);
            restored(await navigate(session, '3' + ctrlZ), start);
            const branch = [await session.step('.'), await session.step('s')];
            branch.push(await navigate(session, '\x164\n'));
            const save = await session.exportLivesnap();
            assert.equal(save.game.parts.global.knowledge.levelOverview[annotated]?.customName, undefined);
            return [...branch, save];
        } finally { await session.close(); }
    }
    assert.deepEqual(await branch('\x164\n'), await branch('\x12'));
}
// No-op navigation must discard the command hook's private changes as well as api.state.
{
    const record = structuredClone(quendor), mod = record.config.jsModules[0];
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        const commands = [];
        api.on('cmd_before', name => {
            commands.push(name);
            api.state.set('commands', commands);
        });`);
    const {session, observation} = await importLivesnap(record, {...record.config, historyLimit:1});
    try {
        restored(await navigate(session, '#undo\n#redo\n'), observation);
        const redraw = await session.step('\x12');
        restored(await navigate(session, '#redo 3\n'), redraw);
        const search = await session.step('s');
        restored(await navigate(session, '#redo\n#redo\n'), search);
        const wait = await session.step('.');
        const tip = await session.step('\x12');
        for (const undo of ['3#undo\n', '#unx\bdo\n', '3#undo\n', '#unx\bdo\n']) {
            restored(await navigate(session, undo), wait);
            restored(await navigate(session, '#u\x1b\x1b'), wait);
            restored(await navigate(session, '#rex\bdo\n'), tip);
        }
        // Alternate counts with a shared prompt prefix and cancel between visits.
        for (const count of [99, 1, 2, 99, 1, 2]) {
            restored(await navigate(session, '#undo ' + count + '\n'), wait);
            restored(await navigate(session, '#\x1b#\x1b'), wait);
            restored(await navigate(session, '#redo ' + count + '\n'), tip);
        }
        await session.step('.');
        const {extensions} = (await session.exportLivesnap()).game.parts.global;
        assert.deepEqual(extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.quendor.commands,
            ['redraw', 'search', 'wait', 'redraw', 'wait']);
    } finally { await session.close(); }
}
// Several module builders can run within a single ordinary checkpoint interval.
{
    const {session} = await importLivesnap(quendor);
    try {
        const departure = await navigate(session, '\x12\x165\ns');
        const before = await session.exportLivesnap();
        // Rewind past a newer departure checkpoint and travel to a different floor.
        restored(await navigate(session, '.\x168\n2' + ctrlZ), departure);
        const arrival = await navigate(session, '\x166\n');
        const after = await session.exportLivesnap();
        assert.notEqual(before.game.manifest.currentLevel, after.game.manifest.currentLevel);
        assert.equal(after.game.parts.global.hero.conduct.reserved1, before.game.parts.global.hero.conduct.reserved1 + 1);
        restored(await navigate(session, '#redo\n'), arrival);
        const tip = await navigate(session, '\x167\n');
        restored(await navigate(session, '02' + ctrlZ), departure);
        restored(await navigate(session, '#redo 2\n'), tip);
        // An all-zero prefix at the restored tip passes Ctrl-Z to the game.
        const suspend = await navigate(session, '0' + ctrlZ);
        assert.match(suspend.screen.cells[0].map(cell => cell.ch).join(''), /Suspend command not available/);
        restored(await navigate(session, '3' + ctrlZ), departure);
        assert.deepEqual(await session.exportLivesnap(), before);
        restored(await navigate(session, '#redo\n'), arrival);
        assert.deepEqual(await session.exportLivesnap(), after);
    } finally { await session.close(); }
}
// Returning to the Oracle reloads a room with a subroom from the native level file.
{
    const {session} = await importLivesnap(quendor);
    try {
        await navigate(session,'\x16Oracle\n');
        const first = await session.exportLivesnap(), id = first.game.manifest.currentLevel;
        const rooms = first.game.parts[id].rooms;
        assert.deepEqual(rooms['room:0'].subrooms,['room:41']);
        assert.equal(rooms['room:41'].originalType,'Delphi');
        const away = await navigate(session,'\x162\n'), returned = await navigate(session,'\x16Oracle\n');
        const after = await session.exportLivesnap();
        assert.deepEqual(after.game.parts[id].rooms,rooms);
        restored(await session.step(ctrlZ),away);
        restored(await navigate(session,'#redo\n'),returned);
        assert.deepEqual(await session.exportLivesnap(),after);
    } finally { await session.close(); }
}
// A private checkpoint also keeps bindings temporarily hidden by native options.
{
    const record = structuredClone(quendor);
    Object.assign(record.game.parts.global.gameplayFlags, {directionKeyLayout:'numeric keypad',
        commandBindings:[{key:'h',command:'inventory'}, {key:'j',command:'nothing'},
            {key:'<space>',command:'search'}, {key:'v',command:'toggle(rest_on_space)'},
            {key:'~',command:'#'}, {key:'#',command:'nothing'}, {key:'{',command:'movewest'}]});
    const {session} = await importLivesnap(record), {session:control} = await importLivesnap(record);
    try {
        for (const game of [session,control]) {
            await navigate(game,'Oba\x1b');
            let option = await game.step('v');
            while (option.phase === 'prompt') option = await game.step(' ');
            await navigate(game,'\x12'.repeat(30));
        }
        await navigate(session,'\x165\n'+'\x12'.repeat(30)+'31'+ctrlZ);
        const prompt = await control.step('~');
        assert.equal(prompt.screen.cells[0][0].ch,'~');
        assert.deepEqual(await session.step('~'),prompt);
        for (const key of 'unknown\n;?\x1b\x1bObd\x1bvj ')
            assert.deepEqual(await session.step(key),await control.step(key));
        const bindings = async game => (await game.exportLivesnap()).game.parts.global.gameplayFlags.commandBindings;
        assert.deepEqual(await bindings(session),await bindings(control));
        assert.deepEqual(await session.step('h'),await control.step('h'));
    } finally { await session.close(); await control.close(); }
}
// Changing layouts can clear a binding's user flag while keeping its command.
{
    const record = structuredClone(quendor);
    Object.assign(record.game.parts.global.gameplayFlags, {directionKeyLayout:'numeric keypad',
        commandBindings:[{key:'h',command:'inventory'}]});
    const {session} = await importLivesnap(record), {session:control} = await importLivesnap(record);
    try {
        for (const game of [session,control]) await navigate(game,'Oba\x1bObc\x1b'+'\x12'.repeat(9));
        await navigate(session,'\x165\n'+'\x12'.repeat(16)+'n17'+ctrlZ);
        for (const key of '#optionsfull\n>>>>>>')
            assert.deepEqual(await session.step(key),await control.step(key));
    } finally { await session.close(); await control.close(); }
}
// A pending message with a raw byte can survive a portable departure checkpoint.
{
    const {session} = await importLivesnap(quendor), {session:control} = await importLivesnap(quendor);
    try {
        for (const game of [session,control]) await navigate(game,'#x\xe9\n'+'\x12'.repeat(8));
        const before = await control.exportLivesnap();
        assert.match(before.game.parts.global.history.pendingMessage.text,/\uFFFD/);
        const tip = await navigate(session,'\x165\n'+'\x12'.repeat(16));
        await navigate(session,'17'+ctrlZ);
        assert.deepEqual(await session.exportLivesnap(),before);
        restored(await navigate(session,'#redo 17\n'),tip);
        await navigate(session,'17'+ctrlZ);
        for (const key of '\x10\x1b#chronicle\n ') assert.deepEqual(await session.step(key),await control.step(key));
    } finally { await session.close(); await control.close(); }
}
// A raw tty byte in an item name must occupy the same cells after cross-level Undo.
{
    const {session} = await importLivesnap(quendor), {session:control} = await importLivesnap(quendor);
    try {
        for (const game of [session,control]) {
            let wish = await navigate(game,'\x17dagger named silver \xe9 marker\n');
            while (wish.phase === 'prompt') wish = await game.step(' ');
            await navigate(game,'\x12'.repeat(8));
        }
        const original = await session.exportLivesnap();
        assert.deepEqual(original.game.parts.global.history.wishHistory,['dagger named silver � marker']);
        await navigate(session,'\x165\n'+'\x12'.repeat(16)+'17'+ctrlZ);
        assert.equal((await session.exportLivesnap()).game.manifest.currentLevel,original.game.manifest.currentLevel);
        for (const key of 'i\x1b#chronicle\n m\x17')
            assert.deepEqual(await session.step(key),await control.step(key));
    } finally { await session.close(); await control.close(); }
}
// Naming and then clearing leaves extra blocks on objects and monsters.
{
    const record = structuredClone(quendor), g = record.game.parts.global;
    g.hero.position = g.hero.previousPosition = [7,5];
    g.hero.properties['monster detection'].intrinsic = '100';
    Object.assign(g.entities.objects['object:35'],{type:'sack',wornMask:'0'});
    delete g.entities.objects['object:35'].enchantment;
    delete g.hero.equipment.shield;
    const {session} = await importLivesnap(record);
    try {
        const monsters = async () => Object.values((await session.exportLivesnap()).game.parts[record.game.manifest.currentLevel].entities.monsters);
        await navigate(session,'\x07peaceful newt\n#name\nmh.Bob\n');
        assert.equal((await monsters()).find(m=>m.species==='newt').extra.givenName,'Bob');
        await navigate(session,'#name\nmh. \n\x07tame floating eye\n');
        for (const letter of ['a','d']) await navigate(session,'#name\ni'+letter+'Spike\n#name\ni'+letter+' \n');
        await navigate(session,'acsddc'); // stash the ration, then drop the sack
        const rows = async (game = session) => (await navigate(game,'#stats\n')).screen.cells.map(row=>row.map(c=>c.ch).join(''));
        const pet = (await monsters()).find(m=>m.species==='floating eye');
        assert.equal(pet.extra.pet.parentMonster,pet.id);
        const snapshot = await session.exportLivesnap();
        const {session:copy} = await importLivesnap(snapshot);
        const before = await rows();
        // A portable record carries no empty name blocks, so a reloaded copy
        // counts the same entities at their base sizes.
        const counts = lines => lines.map(row => row.replace(/\s+\d+\s*$/,''));
        try {
            const reloaded = await rows(copy);
            assert.deepEqual(counts(reloaded),counts(before));
            assert.ok(reloaded.some(row=>/contained\s+1\s+112/.test(row)));
        } finally { await copy.close(); }
        assert.ok(before.some(row=>/contained\s+1\s+144/.test(row)));
        await navigate(session,'   \x165\n'+'\x12'.repeat(20)+'21'+ctrlZ);
        assert.deepEqual((await monsters()).find(m=>m.id===pet.id).extra,pet.extra);
        assert.deepEqual(await rows(),before);
        // Keep the sack on level 9 while the next checkpoint is taken on level 5.
        await navigate(session,'   \x165\n'+'\x12'.repeat(110)+'\x166\n'+'\x12'.repeat(20)+'21'+ctrlZ+'\x169\n');
        const returned = await rows();
        assert.ok(returned.some(row=>/contained\s+1\s+144/.test(row)));
        assert.equal(returned.find(row=>row.startsWith('fmon')),before.find(row=>row.startsWith('fmon')));
    } finally { await session.close(); }
}
// A level's cemetery can be present before the overview allocates its own copy.
{
    const {segments} = JSON.parse(readFileSync(new URL('../tests/recordings/native/wizard-bones-pair.session.json',import.meta.url)));
    const files = new Map(), storage = {getItem:k=>files.get(k)??null,setItem:(k,v)=>files.set(k,v)};
    const manifest = {id:'bonesprobe',entry:'index.mjs',name:'Bones probe',version:1,description:'',defaultEnabled:true};
    const module = {id:manifest.id,entry:manifest.entry,files:{'module.json':JSON.stringify(manifest),'index.mjs':'export function install() {}'}};
    for (const [index,{moves,steps,...cfg}] of segments.entries()) {
        const {session} = await createSession({...cfg,tzOffset:0,nethackrc:cfg.nethackrc+'\nOPTIONS=mods:bonesprobe\n',jsModules:[module]},{storage});
        try {
            if (index===0) {
                for (const key of moves) if ((await session.step(key)).phase==='terminal') break;
                continue;
            }
            await navigate(session,moves.slice(0,20));
            const {game} = await session.exportLivesnap(), id = game.manifest.currentLevel;
            assert.ok(game.parts.global.knowledge.levelOverview[id].finalRestingPlaces.length);
            let arrival = await navigate(session,'\x166\n');
            while (arrival.phase==='prompt') arrival = await session.step(' ');
            const stats = await navigate(session,ctrlZ+'#stats\n');
            const rows = stats.screen.cells.map(row=>row.map(c=>c.ch).join(''));
            assert.ok(rows.some(line=>/Over total\s+2\s+768/.test(line)));
        } finally { await session.close(); }
    }
}
{
    const {session} = await importLivesnap(quendor);
    try {
        const before = await navigate(session, '#optionsfull\n>q\n');
        assert.match(before.screen.cells[0].map(c => c.ch).join(''), /debug_hunger.*toggled on/);
        await navigate(session, '\x165\n');
        restored(await session.step(ctrlZ), before);
        const restoredGame = await session.exportLivesnap();
        const page = await navigate(session, '#optionsfull\n>');
        assert.ok(page.screen.cells.some(row => /debug_hunger\s+\[true\]/.test(row.map(c => c.ch).join(''))));
        await navigate(session, '\x1b' + '.'.repeat(12));
        assert.deepEqual((await session.exportLivesnap()).game.parts.global.hero.hunger, restoredGame.game.parts.global.hero.hunger);
    } finally { await session.close(); }
}
{
    const {session} = await importLivesnap(quendor), {session:control} = await importLivesnap(quendor);
    try {
        const start = await navigate(control, '_.');
        assert.deepEqual(await navigate(session, '_.'), start);
        await navigate(session, '\x165\n');
        restored(await session.step(ctrlZ), start);
        const expected = await control.exportLivesnap(), copy = await session.exportLivesnap();
        assert.deepEqual(copy, expected);
        copy.game.parts.global.player.name = 'edited by caller';
        copy.game.parts[copy.game.manifest.currentLevel].map.columns.terrain.length = 0;
        copy.config.jsModules[0].files[copy.config.jsModules[0].entry] = '// edited by caller';
        assert.deepEqual(await session.exportLivesnap(), expected);
        const namespace = 'org.nethack.travel-cursor';
        assert.equal(expected.game.parts.global.extensions[namespace], undefined);
        assert.ok(!expected.game.manifest.requirements?.includes(namespace));
        const {session:imported} = await importLivesnap(expected);
        try {
            let view;
            for (const key of '\x14hhhhh') {
                view = await session.step(key);
                assert.deepEqual(view, await control.step(key));
                assert.deepEqual(view, await imported.step(key));
            }
            assert.match(view.screen.cells[0].map(c => c.ch).join(''), /wall \(no travel path\)/);
            await navigate(imported, '\x1b_\x1b');
            const cleared = await imported.exportLivesnap();
            assert.equal(cleared.game.parts.global.extensions[namespace], undefined);
            assert.ok(!cleared.game.manifest.requirements?.includes(namespace));
        } finally { await imported.close(); }
    } finally { await session.close(); await control.close(); }
}
const hideQuestion='MSGTYPE=hide "Where do you want"\n', hideAnswer='MSGTYPE=hide "You are already here"\n';
for (const [keys,filters,active=true,ambiguous=false,coords='',describe='autodescribe'] of [
    ['_._h.\x1a#redo\n',hideAnswer,false], ['_._h.\x1a#redo\n',hideQuestion,false],
    ['_.\x01\x1b',hideQuestion,false], ['_hl.\x01\x1b\x1a#redo\n',hideQuestion,false],
    ['_.\x01#\x1b\x1a#redo\n',hideQuestion,false], ['_.\x01#.\x1a#redo\n',hideQuestion],
    ['_.\x01h\x1b',hideQuestion,false], ['_.\x01.',hideQuestion],
    ['_.\x01\x1b','',false], ['_.\x01h.\x1a#redo\n','',false],
    ['_hh.\x01\x1b',hideAnswer,false], ['_hh.\x01.',hideAnswer],
    ['_hh.#retravel\n',hideAnswer,false],
    ['_hh.s\x1a#redo\n',hideAnswer,false], ['_hhll.s\x1a#redo\n',hideAnswer],
    ['_h.s\x1a#redo\n',hideAnswer,false], ['_h.@',hideAnswer,false], ['_l.s',hideAnswer,false],
    ['_.h@',hideAnswer,true,true], ['h_.s@',hideAnswer], ['_h._l.s',hideAnswer,false],
    ['_l.\x1a#redo\n',hideAnswer+hideQuestion,false], ['_l._.',hideAnswer+hideQuestion],
    ['h_.\x1a#redo\n',hideAnswer+hideQuestion], ['l_.',hideAnswer+hideQuestion],
    ['_h._.\x1a#redo\n',hideAnswer+hideQuestion], ['_h._lh.',hideAnswer+hideQuestion],
    ['_hl.\x1a#redo\n',hideAnswer+hideQuestion], ['_h._l.',hideAnswer+hideQuestion,false],
    // A cursor prompt survives a hidden confirmation, and sometimes a step.
    ...['_##.', '_h#l#.', '_? .', '_+.', '_$.', 'h_? .', '_h._##.']
        .map(keys=>[keys+'\x1a#redo\n',hideAnswer+hideQuestion]),
    ...['_h##.', '_h+.', '_? h.'].map(keys=>[keys+'\x1a#redo\n',hideAnswer+hideQuestion,false]),
    ['_#.\x1a#redo\n',hideAnswer+hideQuestion,true,false,'','!autodescribe'],
    ['_h#.\x1a#redo\n',hideAnswer+hideQuestion,false,false,'','!autodescribe'],
    ['_.\x01#\x1b\x1a#redo\n',hideAnswer+hideQuestion,false,false,'','!autodescribe'],
    ['_.\x01#.\x1a#redo\n',hideAnswer+hideQuestion,true,false,'','!autodescribe'],
    // The hero label can continue after the name, or disappear when invisible.
    ['\x17cursed scroll of punishment\nre \x12_hl.\x1a#redo\n',hideAnswer+hideQuestion],
    ['#polyself\ngiant mimic\n   \x1b\x1b\x12#monster\n   \x1b\x1b\x12_hl.',hideAnswer+hideQuestion],
    ['\x17potion of invisibility\nqe\x12_hl.',hideAnswer+hideQuestion],
    ['\x17potion of invisibility\nqe\x12_h.',hideAnswer+hideQuestion,false],
    ...[['map',' <2,5>'],['screen',' [07,02]'],['compass',' (2w)']]
        .map(([mode,suffix])=>['\x17potion of invisibility\nqe\x12_hl.\x1a#redo\n',
            hideAnswer+hideQuestion+'OPTIONS=whatis_coord:'+mode+'\n',true,false,suffix]),
    ['_h.\x1a#redo\n',hideAnswer+hideQuestion+'OPTIONS=whatis_coord:map\n',false,false,' <2,5>'],
    ...[['map',' <2,5>'],['screen',' [07,02]'],['compass',' (2w)'],['full compass',' (2west)']]
        .map(([mode,suffix])=>['_hl.\x1a#redo\n',hideAnswer+hideQuestion+'OPTIONS=whatis_coord:'+mode+'\n',true,false,suffix]),
    ['_.',hideAnswer], ['ss_.',hideAnswer+hideQuestion], ['#annotate\nHi\n_.',hideAnswer+hideQuestion],
    ['_.s',hideAnswer], ['_.\x12',hideQuestion], ['_.@',hideAnswer], ['_.@',hideQuestion]
]) {
    const {session}=await start({nethackrc:config.nethackrc+'\nOPTIONS=!tips,!verbose,'+describe+'\n'+filters});
    try {
        assert.equal(play(session,keys).phase,'command');
        const saved=await session.exportLivesnap();
        // A public record cannot tell which of two equal travel cursors was active.
        if (ambiguous) continue;
        const {session:copy}=await importLivesnap(saved);
        try {
            const look='\x14'+(saved.game.parts.global.gameplayFlags.autoDescribe?'':'#')+'h'.repeat(saved.game.parts.global.hero.position[0]-2), cursor=play(copy,look);
            assert.deepEqual(cursor,play(session,look));
            assert.equal(cursor.screen.cells[0].map(cell=>cell.ch).join('').trim(),'wall'+coords+(active?' (no travel path)':''));
        } finally { await copy.close(); }
    } finally { await session.close(); }
}
{
    const {session} = await importLivesnap(quendor), {session:control} = await importLivesnap(quendor);
    try {
        for (const game of [session, control]) {
            await navigate(game, '#optionsfull\n:statuslines\n\n3\ns');
            assert.equal((await game.exportLivesnap()).game.parts.presentation.displayOptions.statusLines,'three');
        }
        await navigate(session,'\x162\n'+'\x12'.repeat(29)+'30'+ctrlZ);
        for (const key of ';    '+'j'.repeat(20)+'\x1b')
            assert.deepEqual(await session.step(key),await control.step(key));
    } finally { await session.close(); await control.close(); }
}
{
    const record = structuredClone(quendor);
    const path = record.config.configfile_path = '/nethack/options.rc';
    let files;
    const storage = {getItem: () => null, setItem: (_, text) => { files = JSON.parse(text).files; }};
    const {session} = await importLivesnap(record, record.config, {storage});
    try {
        await navigate(session, '#saveoptions\n   yes\n');
        const arrival = await navigate(session, '\x165\n');
        restored(await navigate(session, ctrlZ + '#redo\n'), arrival);
    } finally { await session.close(); }
    assert.match(Buffer.from(files[path], 'base64').toString(), /OPTIONS=mods:quendor/);
}
for (const path of ['/home/rodney/.nethackrc','/nethack/options.2200']) {
    const record = structuredClone(quendor);
    record.config.configfile_path = path;
    const {session} = await importLivesnap(record);
    try {
        const written = await navigate(session, '#saveoptions\n   yes\n');
        restored(await navigate(session, ctrlZ + '#redo\n'), written);
        for (const destination of ['2','Oracle'])
            await navigate(session, '\x16' + destination + '\n' + '\x12'.repeat(13));
        await navigate(session, '16' + ctrlZ);
        await session.exportLivesnap();
        // Reading the rewritten rc as Lua exposes its leading comment on the error screen.
        const view = await navigate(session, '#wizloadlua\n' + path + '\n');
        assert.match(view.screen.cells[1].map(c => c.ch).join(''), /unexpected symbol near '#'/);
    } finally { await session.close(); }
    const {session:branch} = await importLivesnap(record);
    try {
        await navigate(branch, '#saveoptions\n   yes\n' + ctrlZ + '#redo\n' + ctrlZ);
        const original = await navigate(branch, '#wizloadlua\n' + path + '\n');
        assert.match(original.screen.cells[1].map(c => c.ch).join(''), /function arguments expected near ','/);
    } finally { await branch.close(); }
}
{
    const files = new Map(), storage = {getItem:key => files.get(key) ?? null, setItem:(key,value) => files.set(key,value)};
    const record = structuredClone(quendor), mod = record.config.jsModules[0];
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before', name => {
            if (name === 'search') {
                const {x,y} = api.hero();
                api.state.set('searchSquare', [x,y,api.map.getmap(x,y).typ_name]);
            }
        });`);
    const {session, observation} = await importLivesnap(record, {...record.config, historyLimit:250}, {storage});
    let control;
    try {
        await navigate(session, '\x12'.repeat(126));
        const before = await session.exportLivesnap();
        ({session:control} = await importLivesnap(before));
        const boundary = await session.step('\x12');
        assert.deepEqual(boundary, await control.step('\x12'));
        const departure = await navigate(session, '\x12\x12\x12');
        const arrival = await navigate(session, '\x165\n');
        assert.equal(arrival.phase, 'command');
        const one = await session.step('1'), thirteen = await session.step('3');
        await navigate(session, '0' + ctrlZ);
        await session.exportLivesnap();
        restored(await navigate(session, '#redo 130\n'), arrival);
        assert.deepEqual(await session.step('1'), one);
        assert.deepEqual(await session.step('3'), thirteen);
        restored(await navigate(session, '1' + ctrlZ), observation);
        restored(await navigate(session, '#redo 131\n'), arrival);
        await navigate(session, '129' + ctrlZ + '#red\x1b\x1b');
        restored(await navigate(session, '#redo 129\n'), arrival);
        const tip = (await importLivesnap(await session.exportLivesnap())).session;
        try {
            restored(await navigate(tip, '#redo\n'), arrival);
            assert.deepEqual(await session.step('s'), await tip.step('s'));
            const searched = await tip.exportLivesnap();
            assert.ok(searched.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.quendor.searchSquare);
            assert.deepEqual(await session.exportLivesnap(), searched);
            restored(await session.step(ctrlZ), arrival);
        } finally { tip.close(); }
        assert.notEqual((await session.exportLivesnap()).game.manifest.currentLevel, before.game.manifest.currentLevel);
        await navigate(session, '\x12'.repeat(128));
        assert.equal((await navigate(session, '\x166\n')).phase, 'command');
        restored(await navigate(session, '130' + ctrlZ), departure);
        assert.equal((await session.exportLivesnap()).game.manifest.currentLevel, before.game.manifest.currentLevel);
        restored(await navigate(session, '#redo\n'), arrival);
        restored(await navigate(session, '4' + ctrlZ), boundary);
        assert.deepEqual(await session.exportLivesnap(), await control.exportLivesnap());
        restored(await navigate(session, '#redo 4\n'), arrival);
        restored(await navigate(session, '4' + ctrlZ), boundary);
        const different = await session.step('s');
        assert.deepEqual(different, await control.step('s'));
        const expected = await control.exportLivesnap();
        expected.game.parts.global.hero.conduct.reserved1++;
        assert.deepEqual(await session.exportLivesnap(), expected);
        restored(await navigate(session, '#redo 9\n'), different);
    } finally { await session.close(); await control?.close(); }
}
try {
    const game = imported.session;
    restored(await game.step(ctrlZ),imported.observation);
    const oldest = await game.step('h');
    const lever = await navigate(game,'ly');
    const leverSave = await game.exportLivesnap();
    await game.step('h');
    const last = await navigate(game,'ly');
    const lastSave = await game.exportLivesnap();
    restored(await navigate(game,'99'+ctrlZ),oldest);
    restored(await navigate(game,'#redo\n'),lever);
    assert.deepEqual((await game.exportLivesnap()).game.parts,leverSave.game.parts);
    restored(await navigate(game,'#\x1b'),lever);
    restored(await navigate(game,'#redo 99\n'),last);
    assert.deepEqual((await game.exportLivesnap()).game.parts,lastSave.game.parts);
    restored(await navigate(game,'2'+ctrlZ),lever);
    const replacement = await game.step('.');
    restored(await navigate(game,'#redo 99\n'),replacement);
    const branched = await game.exportLivesnap();
    assert.equal(branched.game.parts.global.hero.conduct.reserved1,leverSave.game.parts.global.hero.conduct.reserved1+1);
    assert.equal(Object.hasOwn(branched.config,'historyLimit'),false);
    const handoff = await importLivesnap(branched);
    try {
        restored(await handoff.session.step(ctrlZ),handoff.observation);
        restored(await navigate(handoff.session,'#redo\n'),handoff.observation);
    } finally { handoff.session.close(); }
} finally { imported.session.close(); }
// The Mirror Box chooses its hallucinated lever prompt from the display stream.
{
    const record = structuredClone(quendor);
    record.game.parts.global.hero.properties.hallucination.intrinsic = '100';
    const {session:game} = await importLivesnap(record);
    let control;
    try {
        await navigate(game,'hln');
        ({session:control} = await importLivesnap(await game.exportLivesnap()));
        await navigate(game,'.\x1a#redo\n\x1a');
        const prompts = new Set();
        for (const key of 'lnlnlnlnlnln') {
            const observation = await game.step(key);
            assert.deepEqual(observation,await control.step(key));
            if (key === 'l') prompts.add(observation.screen.cells[0].map(cell => cell.ch).join(''));
        }
        assert.equal(prompts.size,2);
        assert.deepEqual((await game.exportLivesnap()).game.parts.global.rng,
            (await control.exportLivesnap()).game.parts.global.rng);
    } finally { control?.close(); game.close(); }
}
// Repeated navigation can use saved prompt frames all the way back to the fork.
// A typed Undo can be the first navigation at a new tip. Revisit its
// prefix after Redo, then erase it and execute an ordinary command.
for (const record of [baseRecord, quendor]) {
    const {session:game} = await importLivesnap(record);
    const {session:control} = await importLivesnap(record);
    try {
        await navigate(control, 'ss');
        const prior = await game.step('s'), tip = await game.step('s');
        for (let i=0; i<2; i++) {
            restored(await navigate(game, '#undo\n'), prior);
            restored(await navigate(game, '#redo\n'), tip);
        }
        for (const key of '#und\x15search\n')
            assert.deepEqual(await game.step(key), await control.step(key));
        assert.deepEqual(await game.exportLivesnap(), await control.exportLivesnap());
        restored(await game.step(ctrlZ), tip);
    } finally { await game.close(); await control.close(); }
}
// Leaving a cached Redo prefix must apply the selected state and only one branch mark.
for (const record of [baseRecord, quendor]) {
    const {session:game} = await importLivesnap(record);
    const {session:control} = await importLivesnap(record);
    try {
        const prefix = '\x12'.repeat(4);
        const start = await navigate(game,prefix);
        await navigate(control,prefix + 's' + ctrlZ);
        const tip = await navigate(game,'ss' + '\x12'.repeat(15));
        for (let i=0; i<4; i++) {
            restored(await navigate(game,'17'+ctrlZ),start);
            restored(await navigate(game,'#redo 17\n'),tip);
        }
        restored(await navigate(game,'17'+ctrlZ),start);
        for (const key of '#redX\x1b\x1bs#redo\n')
            assert.deepEqual(await game.step(key),await control.step(key));
        const branched = await game.exportLivesnap();
        assert.equal(branched.game.parts.global.hero.conduct.reserved1,1);
        assert.deepEqual(branched,await control.exportLivesnap());
    } finally { game.close(); control.close(); }
}
// Revisit a cached redo prompt after forward play evicts its exact command checkpoint.
{
    const config = {...quendor.config, historyLimit:18};
    const {session:game} = await importLivesnap(quendor,config);
    const {session:control} = await importLivesnap(quendor,config);
    try {
        for (const session of [game,control]) await navigate(session,'\x12'.repeat(5));
        await navigate(control,'.' + ctrlZ);
        await navigate(game,'\x12'.repeat(7) + '.8' + ctrlZ + '#redo 8\n');
        await navigate(game,'3' + ctrlZ + '#redo 3\n');
        await navigate(game,'\x12'.repeat(6) + '14' + ctrlZ);
        for (const key of '#reX\x1b\x1b')
            assert.deepEqual(await game.step(key),await control.step(key));
        assert.deepEqual(await game.exportLivesnap(),await control.exportLivesnap());
        assert.deepEqual(await game.step('s'),await control.step('s'));
    } finally { await game.close(); await control.close(); }
}
// A handled #? finishes the move before NetHack can re-open its help prompt.
const handledHelp = structuredClone(quendor);
const helpMod = handledHelp.config.jsModules[0];
helpMod.files[helpMod.entry] = helpMod.files[helpMod.entry].replace('export function install(api) {',
    `export function install(api) {
        let seen = 0, total = 0, answers = '';
        api.on('end_turn', () => {
            if (api.state.get('rollTotal') != null) {
                api.state.set('endRoll', api.rn2(103));
                api.state.set('displayRoll', api.displayRn2(31));
            }
        });
        api.on('cmd_before', async name => {
            api.state.set('commandCount', ++seen);
            if (name === 'search') {
                const prior = {answers:[answers]};
                api.state.set('priorAnswers', prior);
                prior.answers[0] = 'changed input';
                answers += await api.yn('Search this square?');
                api.state.get('priorAnswers').answers[0] = 'changed read';
                api.state.set('searchAnswers', answers);
            }
            if (name === 'redraw') {
                const step = api.step(999999, 1, 1);
                const flee = api.monster.flee(999999, 2);
                if (!(flee instanceof Promise) || await flee !== false) throw Error('Unexpected monster flee result');
                api.state.set('redrawMove', api.moves());
                api.state.set('guardianGear', api.monster.inventory(40).map(item => 'object:' + item.oid));
                total += api.rn2(19);
                if (!(step instanceof Promise) || await step) throw Error('Unexpected monster step');
                api.state.set('rollTotal', total);
            }
            if (name === '?') return 'handled';
        });`);
const helpGame = await importLivesnap(handledHelp);
try {
    const handled = await navigate(helpGame.session, '#?\n');
    assert.equal(handled.phase, 'command');
    assert.equal(handled.turn, helpGame.observation.turn + 1);
    restored(await helpGame.session.step(ctrlZ), helpGame.observation);
    restored(await navigate(helpGame.session, '#redo\n'), handled);
    const moduleState = async () => (await helpGame.session.exportLivesnap()).game.parts.global.extensions
        ['ai.mazesofmenace.phase2.modules.v1'].moduleState[helpMod.id];
    const before = (await moduleState()).commandCount;
    const first = await helpGame.session.step('\x12');
    const second = await helpGame.session.step('\x12');
    const forward = await moduleState();
    assert.ok(Number.isInteger(forward.displayRoll) && forward.displayRoll >= 0 && forward.displayRoll < 31);
    assert.equal(forward.redrawMove, second.turn);
    const mirror = quendor.game.parts[quendor.game.manifest.currentLevel];
    assert.deepEqual(forward.guardianGear, mirror.entities.monsters['monster:40'].inventory);
    assert.equal(forward.commandCount, before + 2);
    assert.deepEqual(second.rng.filter(draw => draw.startsWith('rn2(103)=')), ['rn2(103)=' + forward.endRoll]);
    assert.ok(Number.isInteger(forward.rollTotal) && second.rng.some(draw => draw.startsWith('rn2(19)=')));
    restored(await helpGame.session.step(ctrlZ), first);
    restored(await navigate(helpGame.session, '#\x1b'), first);
    assert.deepEqual(await helpGame.session.step('\x12'), second);
    assert.deepEqual(await moduleState(), forward);
    await navigate(helpGame.session, 'sy');
    const declined = await navigate(helpGame.session, 'sn');
    assert.equal((await moduleState()).searchAnswers, 'yn');
    await helpGame.session.step(ctrlZ);
    restored(await navigate(helpGame.session, '#redo\n'), declined);
    assert.deepEqual((await moduleState()).priorAnswers, {answers:['y']});
    await helpGame.session.step(ctrlZ);
    await navigate(helpGame.session, 'sy');
    assert.equal((await moduleState()).searchAnswers, 'yy');
    assert.deepEqual((await moduleState()).priorAnswers, {answers:['y']});
} finally { await helpGame.session.close(); }
console.log('Verified Quendor retained counts, redo and cancellation, restored game parts, branch conduct and empty imported history.');

// Escaping inventory leaves Ctrl-A available at the next ordinary More prompt.
{
    const {session}=await importLivesnap(baseRecord);
    try {
        const before=await navigate(session,'i\x1b');
        const first=await navigate(session,'\x16valley\n');
        const top=o=>o.screen.cells[0].map(c=>c.ch).join('');
        assert.match(top(first),/materialize.*--More--/);
        assert.match(top(await session.step('\x01')),/Valley of the Dead.*--More--/);
        const arrived=await session.step('\x1b');
        const saved=await session.exportLivesnap();
        restored(await session.step(ctrlZ),before);
        restored(await navigate(session,'#redo\n'),arrived);
        assert.deepEqual(await session.exportLivesnap(),saved);
    } finally { await session.close(); }
}

// The Valley's three arrival messages precede the module's level_travel callback.
for (const dismiss of ['\x1b', ' ']) {
    const record = structuredClone(quendor), mod = record.config.jsModules[0];
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('level_travel', () => api.state.set('arrivalCount', (api.state.get('arrivalCount') ?? 0) + 1));`);
    const {session, observation} = await importLivesnap(record);
    try {
        const first = await navigate(session, '\x16valley\n');
        assert.match(first.screen.cells[0].map(cell => cell.ch).join(''), /materialize.*--More--/);
        const rejected = await navigate(session, 'xx');
        assert.deepEqual(rejected.screen, first.screen);
        const next = await session.step('\r');
        assert.match(next.screen.cells[0].map(cell => cell.ch).join(''), /Valley of the Dead.*--More--/);
        let arrived = await session.step(dismiss);
        if (dismiss === ' ') {
            assert.match(arrived.screen.cells[0].map(cell => cell.ch).join(''), /odor of burnt flesh.*--More--/);
            arrived = await session.step(' ');
        }
        assert.equal(arrived.phase, 'command');
        const save = await session.exportLivesnap();
        assert.equal(save.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.quendor.arrivalCount, 1);
        restored(await session.step(ctrlZ), observation);
        restored(await navigate(session, '#redo\n'), arrived);
        assert.deepEqual(await session.exportLivesnap(), save);
        const questPage = await navigate(session, '\x16Val-strt\n ');
        assert.match(questPage.screen.cells[0].map(cell => cell.ch).join(''), /base of a snowy hill/);
        assert.equal((await session.step(dismiss)).phase, 'command');
        const quest = await session.exportLivesnap();
        assert.equal(quest.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.quendor.arrivalCount, 2);
    } finally { session.close(); }
}

const windowSave = structuredClone(quendor), windowModule = windowSave.config.jsModules[0];
windowModule.files[windowModule.entry] = windowModule.files[windowModule.entry].replace('export function install(api) {', `export function install(api) {
    api.on('end_turn', async () => {
        const turns = api.state.get('windowTurns') ?? 0;
        const changed = turns < 2
            ? await api.map.setDescription(34, 9, 'a silver marker', 'yellow', '!')
            : await api.map.setDescription(34, 9, null);
        api.state.set('windowTurns', turns + 1);
        api.state.set('windowChanged', changed);
        if (!changed) await api.pline('The marker is still there.');
    });`);
const windowGame = (await importLivesnap(windowSave)).session;
try {
    const saves = [];
    for (const [changed, glyph] of [[true, '!'], [false, '!'], [true, '·']]) {
        const view = await windowGame.step('s'), save = await windowGame.exportLivesnap();
        assert.equal(view.screen.cells[10][33].ch, glyph);
        if (!changed) assert.match(view.screen.cells[0].map(cell => cell.ch).join(''), /The marker is still there/);
        assert.equal(save.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.quendor.windowChanged, changed);
        saves.push(save);
    }
    await windowGame.step(ctrlZ);
    assert.deepEqual(await windowGame.exportLivesnap(), saves[1]);
    await navigate(windowGame, '#redo\n');
    assert.deepEqual(await windowGame.exportLivesnap(), saves[2]);
    const menu=await windowGame.step('i');
    assert.equal(menu.phase,'prompt');
    assert.doesNotMatch(menu.screen.cells[0].map(c=>c.ch).join(''),/The marker is still there/);
    const closed=await windowGame.step(' '), after=await windowGame.exportLivesnap();
    assert.match(closed.screen.cells[0].map(c=>c.ch).join(''),/The marker is still there/);
    assert.equal(after.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.quendor.windowTurns,4);
    await windowGame.step(ctrlZ);
    assert.deepEqual(await windowGame.exportLivesnap(),saves[2]);
    restored(await navigate(windowGame,'#redo\n'),closed);
    assert.deepEqual(await windowGame.exportLivesnap(),after);
} finally { await windowGame.close(); }

// The first callback saw the bat before moving it out of sight.
const sight = structuredClone(quendor);
sight.game.parts[sight.game.manifest.currentLevel].entities.monsters['monster:84'].position = [31,9];
const sightMod = sight.config.jsModules[0];
sightMod.files[sightMod.entry] = sightMod.files[sightMod.entry].replace('export function install(api) {', `export function install(api) {
    const sightings = [];
    api.on('cmd_before', async name => {
        if (name !== 'redraw' && name !== 'search') return;
        const square = api.monsterAt(31,9) ?? api.monsterAt(46,6);
        const visible = api.map.canSee(square.x,square.y);
        if (!(visible instanceof Promise)) throw Error('canSee must return a promise');
        sightings.push([name, api.monsters().map(monster => monster.mid), await visible]);
        if (sightings.length === 1) await api.shove(84,46,6);
        api.state.set('sightings', sightings);
    });`);
const scout = (await importLivesnap(sight)).session;
try {
    await navigate(scout, '\x12\x12\x1as');
    const branch = await scout.exportLivesnap();
    const state = branch.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.quendor;
    assert.deepEqual(state.sightings, [['redraw',[84],true], ['search',[],false]]);
    await navigate(scout, '\x1a#redo\n');
    assert.deepEqual(await scout.exportLivesnap(),branch);
} finally { await scout.close(); }

const corpseGame = await createSession({
    seed: 4600, datetime: '20260115120000', tzOffset: 300, unix_username: 'player',
    configfile_path: '/home/player/.nethackrc',
    nethackrc: 'OPTIONS=name:Zora,role:Valkyrie,race:human,gender:female,align:neutral\n'
        + 'OPTIONS=!tutorial,!legacy,pettype:none,playmode:debug\n',
});
try {
    const game = corpseGame.session;
    const before = play(game, ' \x1b\x17blessed human corpse\n');
    const firstBite = play(game, 'ee');
    assert.equal(firstBite.rng[0], 'rn2(20)=13');
    assert.equal(firstBite.rng.length, 127);
    play(game, ' yy   ');
    restored(play(game, '#undo 3\n'), before);
    const branchedBite = play(game, '\x12ee');
    assert.deepEqual(branchedBite, firstBite);
} finally { corpseGame.session.close(); }
console.log('Verified the first RNG draw after branching through a redraw and eating a corpse.');

// The first new turn rolls a change while Unchanging still has one turn left.
for (const kind of ['polymorph', 'lycanthropy']) {
    const record = JSON.parse(readFileSync(new URL('../phase2/example/base.livesnap.json', import.meta.url)));
    const {hero, rng} = record.game.parts.global;
    rng.core.results[214] = '0000000000000000'; // The shape-change roll in this fixture.
    hero.properties.unchanging.intrinsic = '2';
    hero.properties['polymorph control'].intrinsic = '268435456';
    if (kind === 'lycanthropy') hero.lycanthropeSpecies = 'werewolf (animal form)';
    else hero.properties.polymorph.intrinsic = '268435456';
    const live = (await importLivesnap(record)).session;
    let copy;
    try {
        const field = save => save.game.parts.global.history.pendingDelayedShapeChange;
        assert.equal(field(await live.exportLivesnap()), undefined);
        const deferred = await live.step('.');
        assert.ok(deferred.rng.includes(kind === 'lycanthropy' ? 'rn2(80)=0' : 'rn2(100)=0'));
        const saved = await live.exportLivesnap();
        assert.equal(field(saved), kind);
        copy = (await importLivesnap(saved)).session;
        const step = async key => {
            const view = await live.step(key);
            assert.deepEqual(await copy.step(key), view);
            return view;
        };
        let view = await step('.');
        const line = v => v.screen.cells[0].map(c => c.ch).join('');
        assert.match(line(view), kind === 'lycanthropy' ? /change into a wolf/ : /Become what kind of monster/);
        for (const key of kind === 'lycanthropy' ? 'y' : 'fox\n') view = await step(key);
        assert.match(line(view), /You turn into a (fox|werewolf)!/);
        while (view.phase === 'prompt') {
            assert.match(line(view), /--More--/);
            view = await step(' ');
        }
        assert.equal(field(await live.exportLivesnap()), undefined);
        restored(await live.step(ctrlZ), deferred);
        assert.equal(field(await live.exportLivesnap()), kind);
        restored(await navigate(live, '#redo\n'), view);
        assert.equal(field(await live.exportLivesnap()), undefined);
    } finally {
        live.close();
        copy?.close();
    }
}

// PAGER's first explanation has an extra physical acknowledgement.
const helpRecord = JSON.parse(readFileSync(new URL('../phase2/example/base.livesnap.json', import.meta.url)));
const help = await importLivesnap(helpRecord);
let helpCopy;
try {
    const game = help.session, top = view => view.screen.cells[0].map(cell => cell.ch).join('').trimEnd();
    assert.equal((await game.exportLivesnap()).game.parts.global.history.whatDoesIntroShown, undefined);
    const intro = await game.step('&');
    assert.match(top(intro), /Ask about '&' or '\?' to get more info\.--More--/);
    assert.equal(top(await game.step(' ')), 'What command?');
    const answer = await game.step('h');
    assert.match(top(answer), /move west/);
    const seen = await game.exportLivesnap();
    assert.equal(seen.game.parts.global.history.whatDoesIntroShown, true);
    helpCopy = (await importLivesnap(seen)).session;
    const second = await game.step('&');
    assert.equal(top(second), 'What command?');
    assert.deepEqual(await helpCopy.step('&'), second);
    assert.deepEqual(await helpCopy.step('h'), await game.step('h'));
    restored(await navigate(game, '2' + ctrlZ), help.observation);
    assert.equal((await game.exportLivesnap()).game.parts.global.history.whatDoesIntroShown, undefined);
    assert.deepEqual(await game.step('&'), intro);
} finally { help.session.close(); helpCopy?.close(); }

// A discarded level must also disappear from the level directory and saved queues.
{
    async function visit(game, depth) {
        let view = await navigate(game, '\x16' + depth + '\n');
        while (view.phase === 'prompt') {
            assert.match(view.screen.cells.map(row => row.map(c => c.ch).join('')).join('\n'), /--More--/);
            view = await game.step(' ');
        }
        assert.equal(view.phase, 'command');
        return view;
    }
    // On the first trip after import the current level has no file yet.
    // Redo must reattach it and the Lua serializer's first interned strings.
    for (const record of [baseRecord,quendor]) {
        const warm = await importLivesnap(record);
        let game;
        try {
            await visit(warm.session,2);
            await visit(warm.session,1);
            game = (await importLivesnap(await warm.session.exportLivesnap())).session;
            const before = await game.step('s');
            const after = await visit(game,2);
            const expected = await game.exportLivesnap();
            restored(await game.step(ctrlZ),before);
            restored(await navigate(game,'#redo\n'),after);
            restored(await game.step(ctrlZ),before);
            assert.deepEqual(await visit(game,2),after);
            expected.game.parts.global.hero.conduct.reserved1++;
            assert.deepEqual(await game.exportLivesnap(),expected);
            await visit(game,1);
        } finally {
            await warm.session.close();
            await game?.close();
        }
    }
    // Rewriting existing level files also serializes the core Lua variables.
    // Alternate both directions so a stale file or allocation survives into play.
    for (const record of [baseRecord,quendor]) {
        const {session} = await importLivesnap(record);
        try {
            for (const depth of [2,3,2]) await visit(session,depth);
            for (const depth of [3,2,3,2]) {
                const prior = await session.step('s');
                const arrival = await visit(session,depth);
                const expected = await session.exportLivesnap();
                assert.equal(expected.game.manifest.currentLevel,'level:'+depth);
                restored(await session.step(ctrlZ),prior);
                restored(await navigate(session,'#redo\n'),arrival);
                restored(await session.step(ctrlZ),prior);
                assert.deepEqual(await visit(session,depth),arrival);
                expected.game.parts.global.hero.conduct.reserved1++;
                assert.deepEqual(await session.exportLivesnap(),expected);
            }
        } finally { await session.close(); }
    }
    const direct = (await importLivesnap(baseRecord)).session;
    let reference, expected;
    try {
        reference = await visit(direct, 3);
        const exported = await direct.exportLivesnap();
        expected = structuredClone(exported);
        assert.equal(expected.game.manifest.currentLevel, 'level:3');
        // An inactive level shared by later Undo checkpoints remains private.
        exported.game.parts['level:1'].entities = {};
        await navigate(direct, '\x12'.repeat(126) + ctrlZ);
        assert.deepEqual((await direct.exportLivesnap()).game.parts['level:1'], expected.game.parts['level:1']);
    } finally { direct.close(); }
    const game = (await importLivesnap(baseRecord)).session;
    try {
        const second = await visit(game, 2);
        assert.equal((await game.exportLivesnap()).game.manifest.currentLevel, 'level:2');
        await game.step(ctrlZ);
        restored(await navigate(game, '#redo\n'), second);
        assert.equal((await game.step('s')).phase, 'command');
        restored(await game.step(ctrlZ), second);
        await game.step('\x12');
        // The shallow branch still shares the checkpoint preceding the visit to level 2.
        await navigate(game, '2' + ctrlZ);
        assert.equal((await game.exportLivesnap()).game.manifest.currentLevel, 'level:1');
        assert.deepEqual(await visit(game, 3), reference);
        expected.game.parts.global.hero.conduct.reserved1++;
        assert.deepEqual(await game.exportLivesnap(), expected);
        restored(await navigate(game, '#redo\n'), reference);
    } finally { game.close(); }
}

// Terrain placed after returning to a generated level inherits its ice origin.
{
    const record = structuredClone(quendor), mod = record.config.jsModules[0];
    const board = 'levels/boards_1_3.mjs';
    const init = "await api.des.level_init({ style:'solidfill', fg:' ' });";
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before', async cmd => {
            if (cmd === 'redraw') await api.des.terrain(31,10,'I');
        });`);
    for (const [route,origin] of [
        [[1],'moat'], [[2,16],undefined], [[2,25,27],'moat'],
        // The final replacement map skips level_init. The starting floor inherits it.
        [[5],undefined], [[5,1],undefined], [[6],'moat']
    ]) {
        const {session:live} = await importLivesnap(record);
        try {
            let prior;
            for (const depth of route) {
                prior = await navigate(live,'\x16'+depth+'\n');
                while (prior.phase === 'prompt') prior = await live.step(' ');
            }
            const arrival = await live.exportLivesnap();
            assert.ok(!arrival.game.manifest.requirements.includes('org.nethack.terrain-placement'));
            const {session:copy} = await importLivesnap(arrival);
            try {
                const after = await live.step('\x12'), save = await live.exportLivesnap();
                assert.equal(save.game.parts[save.game.manifest.currentLevel].map.columns.iceOrigin?.[831],origin);
                assert.deepEqual(await copy.step('\x12'),after);
                assert.deepEqual((await copy.exportLivesnap()).game.parts,save.game.parts);
                restored(await live.step(ctrlZ),prior);
                assert.deepEqual(await live.exportLivesnap(),arrival);
                restored(await navigate(live,'#redo\n'),after);
                assert.deepEqual(await live.exportLivesnap(),save);
            } finally { await copy.close(); }
        } finally { await live.close(); }
    }
    mod.files[board] = mod.files[board].replace(init,init+" await api.des.level_flags('icedpools');");
    const {session} = await importLivesnap(record);
    async function command(keys) {
        let o = await navigate(session,keys);
        while (o.phase === 'prompt') o = await session.step(' ');
        return o;
    }
    try {
        await command('\x168\n');
        // Cross the adapter's spacing interval for the next pre-departure checkpoint.
        await command('#'+'q'.repeat(100)+'\n');
        await command('\x162\n');
        for (let i=0;i<25;i++) await command('\x10');
        await command('26'+ctrlZ);
        const beforeIce=await session.exportLivesnap();
        // The original redraw forks history. The imported session starts with empty history.
        beforeIce.game.parts.global.hero.conduct.reserved1++;
        const {session:reopened}=await importLivesnap(beforeIce);
        try {
            assert.deepEqual(await navigate(reopened,'\x12'),await command('\x12'));
        } finally { await reopened.close(); }
        const {game} = await session.exportLivesnap();
        assert.equal(game.manifest.currentLevel,'level:71');
        assert.equal(game.parts['level:71'].map.columns.iceOrigin[10*80+31],'pool');

        // Rooms, minefill and the Valkyrie quest use different ice origins.
        for (const place of ['Oracle','minetn','3','Val-loca','4']) {
            await command('\x16'+place+'\n');
            const arrival = await session.exportLivesnap();
            assert.ok(!arrival.game.manifest.requirements.includes('org.nethack.terrain-placement'));
            const copy = (await importLivesnap(arrival)).session;
            try {
                assert.deepEqual(await copy.step('\x12'),await command('\x12'));
                assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
            } finally { await copy.close(); }
            await command(ctrlZ);
            assert.deepEqual(await session.exportLivesnap(),arrival);
        }
    } finally { await session.close(); }
}

// A portable checkpoint can redraw a status field that the original tty still has pending.
{
    const id = 'probe', entry = 'index.mjs';
    const game = await createSession({
        seed:5027, datetime:'20260502120000', tzOffset:0,
        nethackrc:'OPTIONS=name:wizard,role:Wizard,race:human,gender:male,align:neutral,playmode:debug\n'
            + 'OPTIONS=!autopickup,!legacy,!tutorial,symset:DECgraphics\nOPTIONS=disclose:-i -a -v -g -c -o\nOPTIONS=mods:probe\n',
        jsModules:[{id, entry, files:{
            'module.json':JSON.stringify({id, entry, version:1, name:'Probe', description:'', defaultEnabled:true}),
            [entry]:"export function install(api){api.on('level_leave',()=>api.state.set('left',true));}"
        }}]
    });
    const status = observation => observation.screen.cells.at(-1).map(cell => cell.ch).join('');
    try {
        let start = game.observation;
        while (start.phase === 'prompt') start = await game.session.step(' ');
        const before = await navigate(game.session, '#wizcast\n t');
        assert.match(status(before), /Pw:8\(8\)/);
        const castSave=await game.session.exportLivesnap();
        assert.equal(castSave.game.parts.global.hero.energy.current, 7);
        const fresh=await importLivesnap(castSave);
        try {
            restored(fresh.observation,before);
            const again=await fresh.session.exportLivesnap();
            assert.equal(again.game.parts.global.hero.energy.current,7);
            assert.deepEqual(again.game.parts.presentation,castSave.game.parts.presentation);
            assert.match(status(await navigate(fresh.session,'\x162\n')), /Pw:7\(8\)/);
        } finally { await fresh.session.close(); }
        assert.match(status(await navigate(game.session, '\x162\n')), /Pw:7\(8\)/);
        restored(await game.session.step(ctrlZ), before);
        for (const keys of ['#', '\x1b', 's', '#redo\n'])
            assert.equal(status(await navigate(game.session, keys)), status(before));
        assert.equal((await game.session.exportLivesnap()).game.parts.global.hero.energy.current, 7);
    } finally { await game.session.close(); }
}

// Combination-mode recall compares physical ring slots at the wrap boundary.
{
    const manifest = {id:'probe',entry:'index.mjs',version:1,name:'Probe',description:'',defaultEnabled:true};
    const game = await createSession({...config, historyLimit:250,
        nethackrc:config.nethackrc+'\nOPTIONS=mods:probe,msg_window:combination,msghistory:20\n',
        jsModules:[{id:manifest.id,entry:manifest.entry,files:{'module.json':JSON.stringify(manifest),
            'index.mjs':"export function install(api){api.on('level_leave',()=>{})}"}}]});
    const {session} = game;
    try {
        let view = game.observation;
        while (view.phase === 'prompt') view = await session.step(' ');
        await navigate(session, ('z\x1f').repeat(19)+'z');
        await session.exportLivesnap();
        view = await navigate(session, '\x162\n');
        while (view.phase === 'prompt') view = await session.step(' ');
        await navigate(session, '\x12'.repeat(20)+'21'+ctrlZ);
        assert.equal((await session.step('\x10')).phase, 'command');
        const recall = await session.step('\x10');
        assert.equal(recall.phase, 'prompt');
        assert.match(recall.screen.cells[0].map(c=>c.ch).join(''), /Message History/);
    } finally { await session.close(); }
}

// Redrawing for the first option toggle pauses for acknowledgement, even after Undo.
for (const toggled of [false,true]) {
    const manifest = {id:'probe',entry:'index.mjs',version:1,name:'Probe',description:'',defaultEnabled:true};
    const game = await createSession({...config, nethackrc:config.nethackrc+'\nOPTIONS=mods:probe\nBIND=~:toggle(verbose)\n',
        jsModules:[{id:manifest.id,entry:manifest.entry,files:{'module.json':JSON.stringify(manifest),
            'index.mjs':"export function install(api){api.on('level_leave',()=>{})}"}}]});
    const {session} = game;
    try {
        let view = game.observation;
        while (view.phase === 'prompt') view = await session.step(' ');
        if (toggled) {
            assert.equal((await session.step('~')).phase, 'prompt');
            view = await session.step(' ');
        }
        await session.exportLivesnap();
        let arrival = await navigate(session,'\x162\n');
        while (arrival.phase === 'prompt') arrival = await session.step(' ');
        restored(await navigate(session,'\x12'.repeat(20)+'21'+ctrlZ), view);
        const branch = await session.step('~');
        const message = branch.screen.cells[0].map(cell=>cell.ch).join('').trimEnd();
        assert.equal(message, toggled ? "'verbose' option toggled on." : "'verbose' option toggled off.--More--");
        assert.equal(branch.phase, toggled ? 'command' : 'prompt');
    } finally { await session.close(); }
}

// Options toggled before a level departure still belong in the saved config after Undo.
{
    const record = structuredClone(quendor);
    const path = record.config.configfile_path = '/nethack/options.rc';
    let files;
    const storage = {getItem:()=>null, setItem:(_,text)=>{files=JSON.parse(text).files;}};
    const {session} = await importLivesnap(record, record.config, {storage});
    try {
        await navigate(session, '#optionsfull\na\n');
        for (const [key,value] of [['c','case@example.invalid'],['d','Explorer'],['e','123']])
            await navigate(session, '#optionsfull\n>>>>>'+key+'\n\x15'+value+'\n');
        await navigate(session, '\x165\n'+ctrlZ+'#saveoptions\n   yes\n');
    } finally { await session.close(); }
    const lines = Buffer.from(files[path],'base64').toString().split('\n');
    for (const option of ['accessiblemsg','crash_email:case@example.invalid','crash_name:Explorer','crash_urlmax:123'])
        assert.ok(lines.includes('OPTIONS='+option), option);
}

// A giant eel on dry land loses HP. Reload must compare against the displayed health.
{
    const { session } = await start({ nethackrc: config.nethackrc +
        '\nOPTIONS=statushilites:3,hilite_status:hitpoints/up/green/down/red\n' });
    let copy;
    try {
        const before = play(session, 'ss#polyself\ngiant eel\n ');
        ({ session: copy } = await importLivesnap(await session.exportLivesnap()));
        const loss = session.step('s');
        assert.equal(loss.screen.cells.at(-1).find(cell => cell.ch === 'H').color, 1);
        assert.deepEqual(copy.step('s'), loss);
        restored(copy.step(ctrlZ), before);
        restored(play(copy, '#redo\n'), loss);
        for (const key of 'ss\x12ss') assert.deepEqual(copy.step(key), session.step(key));
        assert.deepEqual(await copy.exportLivesnap(), await session.exportLivesnap());
    } finally {
        await session.close();
        await copy?.close();
    }
}

// Undoing a symbol change must not suppress the next gold increase highlight.
{
    const { session } = await start({ nethackrc: config.nethackrc +
        '\nOPTIONS=statushilites:4,hilite_status:gold/up/blue\n' });
    try {
        const before = session.step('s');
        play(session, '#optionsfull\n:symset\n\nac\x12');
        restored(play(session, '2' + ctrlZ), before);
        const gold = play(session, '\x17100 gold pieces\n');
        assert.equal(gold.screen.cells[23].find(cell => cell.ch === '$').color, 4);
        restored(session.step(ctrlZ), before);
        restored(play(session, '#redo\n'), gold);
    } finally { await session.close(); }
}

// A wish can change gold without advancing the clock after a reload.
{
    const { session } = await start({ nethackrc: config.nethackrc +
        '\nOPTIONS=statushilites:4,hilite_status:gold/up/blue\n' });
    let copy;
    try {
        play(session, 'ss');
        ({ session: copy } = await importLivesnap(await session.exportLivesnap()));
        for (const keys of ['\x17100 gold pieces\n', ctrlZ, '#redo\n', '.....']) {
            assert.deepEqual(play(copy, keys), play(session, keys));
            assert.deepEqual(await copy.exportLivesnap(), await session.exportLivesnap());
        }
    } finally {
        await session.close();
        await copy?.close();
    }
}

// A temporary status color must expire on the same move after a level-crossing Undo.
{
    const record = structuredClone(quendor);
    Object.assign(record.game.parts.presentation.displayOptions, {
        statusLines:'three', statusHighlightTurns:3, statusHighlightRules:['gold/up/yellow&bold/down/red&underline']
    });
    const {session} = await importLivesnap(record);
    try {
        async function command(keys) {
            let view = await navigate(session,keys);
            while (view.phase === 'prompt') view = await session.step(' ');
            return view;
        }
        function goldStyle(view) {
            for (const row of view.screen.cells.slice(-3)) {
                const col = row.map(cell=>cell.ch).join('').indexOf('$:');
                if (col>=0) return [row[col].color,row[col].attr];
            }
            assert.fail('Missing gold status');
        }
        assert.deepEqual(goldStyle(await command('\x17300 gold pieces\n')), [11,2]);
        const dropped=await command('d$');
        assert.deepEqual(goldStyle(dropped), [1,4]);
        const save=await session.exportLivesnap(), fresh=await importLivesnap(save);
        try {
            restored(fresh.observation,dropped);
            assert.deepEqual((await fresh.session.exportLivesnap()).game.parts.presentation,save.game.parts.presentation);
            for (const key of 's..') assert.deepEqual(goldStyle(await fresh.session.step(key)), [1,4]);
            assert.deepEqual(goldStyle(await fresh.session.step('.')), ['default',0]);
        } finally { await fresh.session.close(); }
        await command('\x165\n');
        await command('\x12'.repeat(20)+'21'+ctrlZ);
        for (const key of 's..') assert.deepEqual(goldStyle(await session.step(key)), [1,4]);
        assert.deepEqual(goldStyle(await session.step('.')), ['default',0]);
    } finally { await session.close(); }
}

// A grid bug interrupts trap placement. A deep Undo can resume it.
{
    const {session}=await createSession({...config,historyLimit:250,nethackrc:
        'OPTIONS=name:Zora,role:Valkyrie,race:human,gender:female,align:neutral\nOPTIONS=!tutorial,!legacy,pettype:none,playmode:debug\n'});
    try {
        await navigate(session,'\x17uncursed beartrap\nl\x07hostile grid bug\nae');
        await navigate(session,'\x12'.repeat(130)+'\x162\n');
        await navigate(session,'\x12'.repeat(124)+'125'+ctrlZ);
        const resumed=await navigate(session,'ae');
        assert.match(resumed.screen.cells[0].map(c=>c.ch).join(''),/You resume setting your bear trap/);
    } finally { await session.close(); }
}

// Revisit a branch after both alternatives have outgrown the recent command cache.
for (const record of [baseRecord,quendor]) {
    const {session}=await importLivesnap(record,{...record.config,historyLimit:100});
    try {
        const start=await navigate(session,'\x12'.repeat(19));
        await navigate(session,'\x12'.repeat(35));
        let first;
        for (const key of ['s','.','s']) {
            restored(await navigate(session,'35'+ctrlZ),start);
            const action=await session.step(key);
            const tip=await navigate(session,'\x12'.repeat(34));
            restored(await navigate(session,'#redo\n'),tip);
            const save=await session.exportLivesnap();
            assert.equal(save.game.parts.global.hero.conduct.reserved1,1);
            if (first && key==='s') assert.deepEqual([action,tip,save],first);
            first??=[action,tip,save];
        }
    } finally { await session.close(); }
}

// The oldest retained move can precede both departures and land between portable checkpoints.
{
    const {session} = await importLivesnap(baseRecord, {...baseRecord.config, historyLimit:17});
    const {session:control} = await importLivesnap(baseRecord);
    try {
        const prefix = '\x12'.repeat(250);
        const start = play(session, prefix);
        play(control, prefix);
        const mid = play(session, '\x12'.repeat(14) + '\x168\n');
        assert.equal(mid.phase, 'command');
        assert.equal(play(session, '\x169\ns').phase, 'command');
        restored(play(session, '99' + ctrlZ), start);
        restored(play(session, '#redo 15\n'), mid);
        restored(play(session, '15' + ctrlZ), start);
        assert.deepEqual(session.step('s'), control.step('s'));
        const expected = await control.exportLivesnap();
        expected.game.parts.global.hero.conduct.reserved1++;
        assert.deepEqual(await session.exportLivesnap(), expected);
    } finally { await session.close(); await control.close(); }
}

// Redo across levels, then rewind one command farther and branch at the history floor.
for (const record of [baseRecord, quendor]) {
    const {session} = await importLivesnap(record, {...record.config, historyLimit:4});
    const {session:control} = await importLivesnap(record);
    try {
        const prefix = '\x12'.repeat(251) + '\x162\ns';
        const start = await navigate(session, prefix);
        await navigate(control, prefix + 'i ' + ctrlZ);
        const fork = await navigate(session, 'i ');
        const tip = await navigate(session, '\x162\n\x169\n\x1611\n');
        restored(await navigate(session, '3' + ctrlZ), fork);
        // Enter returns the cached tip even if an earlier prompt used the wrong turn.
        for (const key of '#redo 3') {
            const prompt = await session.step(key);
            assert.equal(prompt.phase, 'prompt');
            assert.equal(prompt.turn, fork.turn);
        }
        restored(await session.step('\n'), tip);
        restored(await navigate(session, '4' + ctrlZ), start);
        assert.deepEqual(await session.step('s'), await control.step('s'));
        assert.deepEqual((await session.exportLivesnap()).game.parts, (await control.exportLivesnap()).game.parts);
    } finally { await session.close(); await control.close(); }
}

// An export can supply the next departure checkpoint. The caller owns only the parsed copy.
for (const record of [baseRecord, quendor]) {
    const {session} = await importLivesnap(record);
    try {
        await navigate(session,'s');
        await session.exportLivesnap();
        const before = await navigate(session,'\x12'.repeat(127));
        const save = await session.exportLivesnap(), expected = structuredClone(save);
        save.game.parts.global.hero.conduct.reserved1++;
        save.config.nethackrc = '';
        save.game.parts[save.game.manifest.currentLevel].map.columns = {};
        let tip = await navigate(session,'\x162\n');
        for (let i=0; tip.phase==='prompt' && i<8; i++) tip = await session.step(' ');
        assert.equal(tip.phase,'command');
        restored(await session.step(ctrlZ),before);
        assert.deepEqual(await session.exportLivesnap(),expected);
        restored(await navigate(session,'#redo\n'),tip);
        restored(await session.step(ctrlZ),before);
        await session.step('s');
        assert.equal((await session.exportLivesnap()).game.parts.global.hero.conduct.reserved1,1);
    } finally { await session.close(); }
}

// A prompt on the old level and a count on the new one need both native
// games on ordinary levels. Also cross into a module-built level.
// The abandoned arrival must not change the next move or its save.
for (const [historyLimit, floor] of [[1, 2], [2, 2], [2, 5]]) {
    const config = {...quendor.config, historyLimit};
    const {session} = await importLivesnap(quendor,config);
    const {session:direct} = await importLivesnap(quendor,config);
    try {
        const before = await session.step('s');
        await direct.step('s');
        let arrival = await navigate(session,'\x16'+floor+'\n');
        while (arrival.phase === 'prompt') arrival = await session.step(' ');
        assert.equal(arrival.phase,'command');
        const tip = historyLimit === 2 ? await session.step('s') : arrival;
        if (historyLimit === 2) restored(await session.step(ctrlZ),arrival);
        restored(await session.step(ctrlZ),before);
        restored(await navigate(session,'#\x1b'),before);
        restored(await navigate(session,'#redo '+historyLimit+'\n'),tip);
        restored(await navigate(session,historyLimit+ctrlZ),before);
        if (historyLimit === 2) {
            restored(await navigate(session,'#redo\n'),arrival);
            restored(await navigate(session,'#\x1b'),arrival);
            restored(await navigate(session,'#redo\n'),tip);
            restored(await navigate(session,'2'+ctrlZ),before);
        }
        const branch = await session.step('.');
        assert.deepEqual(branch,await direct.step('.'));
        restored(await navigate(session,'#redo\n'),branch);
        const expected = await direct.exportLivesnap();
        expected.game.parts.global.hero.conduct.reserved1++;
        assert.deepEqual(await session.exportLivesnap(),expected);
    } finally { await session.close(); await direct.close(); }
}

// Reusing the abandoned level's rectangle array can overwrite the new overview.
{
    const {session} = await importLivesnap(baseRecord,baseRecord.config);
    const {session:direct} = await importLivesnap(baseRecord,baseRecord.config);
    try {
        const before = await session.step('s');
        await direct.step('s');
        let arrival = await navigate(session,'\x1634\n');
        while (arrival.phase === 'prompt') arrival = await session.step(' ');
        restored(await session.step(ctrlZ),before);
        for (const key of '\x169\n') assert.deepEqual(await session.step(key),await direct.step(key));
        const expected = await direct.exportLivesnap();
        expected.game.parts.global.hero.conduct.reserved1++;
        assert.deepEqual(await session.exportLivesnap(),expected);
    } finally { await session.close(); await direct.close(); }
}

// Partial Redo can return to different commands on either side of a level change.
for (const record of [baseRecord, quendor]) for (const exporting of [false, true]) {
    const {session} = await importLivesnap(record, {...record.config, historyLimit:16});
    try {
        const before = await navigate(session,'\x12'.repeat(7));
        let arrival = await navigate(session,'\x162\n');
        while (arrival.phase === 'prompt') arrival = await session.step(' ');
        assert.equal(arrival.phase,'command');
        const early = await session.step('s');
        const middle = await navigate(session,'\x12\x12s');
        const expected = exporting && await session.exportLivesnap();
        // Keep navigating after a burst of exports. Caller mutations must
        // never affect a nearby checkpoint chosen for a later replay.
        for (let i=0; i<9; i++) {
            await session.step('\x12');
            if (!exporting) continue;
            const copy = await session.exportLivesnap();
            copy.game.parts.global.hero.health.current = -1;
        }
        restored(await navigate(session,'14'+ctrlZ),before);
        for (const [count,point] of [[2,early],[5,middle],[1,arrival]]) {
            restored(await navigate(session,'#redo '+count+'\n'),point);
            restored(await navigate(session,'#\x1b'),point);
            if (exporting && point === middle) assert.deepEqual(await session.exportLivesnap(), expected);
            restored(await navigate(session,count+ctrlZ),before);
        }
        restored(await navigate(session,'#redo 2\n'),early);
        const branch = await session.step('s');
        restored(await navigate(session,'#redo 99\n'),branch);
        const save = await session.exportLivesnap();
        assert.equal(save.game.parts.global.hero.conduct.reserved1,1);
        restored(await navigate(session,'2'+ctrlZ),arrival);
        restored(await navigate(session,'#redo 2\n'),branch);
        assert.deepEqual(await session.exportLivesnap(),save);
    } finally { await session.close(); }
}

// Let the departure expire while the arrival is still the oldest reachable move.
for (const record of [baseRecord, quendor]) {
    const {session} = await importLivesnap(record, {...record.config, historyLimit:4});
    try {
        const departure = await navigate(session,'\x12\x12');
        let arrival = await navigate(session,'\x162\n');
        while (arrival.phase === 'prompt') arrival = await session.step(' ');
        const search = await session.step('s');
        restored(await navigate(session,'2'+ctrlZ),departure);
        restored(await navigate(session,'#redo 2\n'),search);
        const tip = await navigate(session,'\x12'.repeat(3));
        const save = await session.exportLivesnap();
        restored(await navigate(session,'99'+ctrlZ),arrival);
        restored(await navigate(session,'#redo 99\n'),tip);
        assert.deepEqual(await session.exportLivesnap(),save);
        restored(await navigate(session,'4'+ctrlZ),arrival);
        assert.deepEqual(await session.step('s'),search);
        restored(await navigate(session,'#redo\n'),search);
        assert.equal((await session.exportLivesnap()).game.parts.global.hero.conduct.reserved1,1);
    } finally { await session.close(); }
}

// Passing several exported levels must leave the oldest retained save usable for a new branch.
for (const record of [baseRecord, quendor]) {
    const {session} = await importLivesnap(record, {...record.config,historyLimit:6});
    let control;
    try {
        let floor, tip;
        for (let depth=2; depth<=9; depth++) {
            let view=await navigate(session,'\x16'+depth+'\n');
            while (view.phase==='prompt') view=await session.step(' ');
            assert.equal(view.phase,'command');
            tip={view:await session.step('s'), save:await session.exportLivesnap()};
            if (depth===6) floor=tip;
        }
        restored(await navigate(session,'99'+ctrlZ),floor.view);
        assert.deepEqual(await session.exportLivesnap(),floor.save);
        restored(await navigate(session,'#redo 99\n'),tip.view);
        assert.deepEqual(await session.exportLivesnap(),tip.save);
        restored(await navigate(session,'6'+ctrlZ),floor.view);
        ({session:control}=await importLivesnap(floor.save));
        // An exported inactive level must not alias the private replay document.
        const copy=await session.exportLivesnap();
        copy.game.parts['level:1'].map.columns={};
        copy.game.parts['level:1'].entities={};
        assert.deepEqual(await session.exportLivesnap(),floor.save);
        const branch=await session.step('s');
        assert.deepEqual(branch,await control.step('s'));
        restored(await navigate(session,'#redo\n'),branch);
        const expected=await control.exportLivesnap();
        expected.game.parts.global.hero.conduct.reserved1++;
        assert.deepEqual(await session.exportLivesnap(),expected);
    } finally { await session.close(); await control?.close(); }
}

// Repeated short branches can keep an older departure within the history window.
{
    async function revisit(travel) {
        const {session} = await importLivesnap(quendor, {...quendor.config, historyLimit:23});
        try {
            async function trip() {
                let view;
                for (const level of [2,3,1]) {
                    view = await navigate(session,'\x16'+level+'\n');
                    while (view.phase === 'prompt') view = await session.step(' ');
                }
                return view;
            }
            // A long prefix can force portable replay before the first branch.
            await navigate(session,'\x12'.repeat(251));
            await trip();
            for (let i=0; i<3; i++) {
                const start = await session.step('s');
                const tip = travel ? await trip() : await session.step('\x12');
                const count = travel ? '3' : '1';
                restored(await navigate(session,count+ctrlZ),start);
                restored(await navigate(session,'#abc\x1b\x1b'),start);
                restored(await navigate(session,'#redo '+count+'\n'),tip);
                restored(await navigate(session,count+ctrlZ),start);
                await session.step('s');
            }
            return (await session.exportLivesnap()).game.parts;
        } finally { await session.close(); }
    }
    assert.deepEqual(await revisit(true),await revisit(false));
}

// A newly formed cloud behind another cloud need not trigger a full
// vision recalculation. Rebuilding the view can reveal it a move early.
{
    const create = name => '\x07'+name+'\n', wish = item => '\x17'+item+'\n', visit = n => '\x16'+n+'\n';
    // Reproduce the monster movements and RNG leading to the first cloud on level 24.
    const route = [
        create('tame cockatrice'), create('tame dog'), '#overview\n s',
        wish('blessed figurine of a dog'), '#wizmap\n', create('peaceful priest'), ' ', visit('1'),
        's \x1b', create('shopkeeper'), ' ssl \x1b#overview\n 10s \x1b', create('tame dog'),
        create('peaceful priest'), ' ', wish('blessed scroll of teleportation'), visit('8'),
        create('tame dog'), '#wizdetect\nh \x1b', create('tame vampire'), '10s \x1b',
        wish('blessed magic lamp'), wish('blessed scroll of teleportation'),
        wish('blessed figurine of a dog'), 's', create('tame tiger'), visit('15'), ' \x1bl',
        create('tame vampire'), create('shopkeeper'), ' ', wish('blessed figurine of a dog'),
        wish('blessed scroll of teleportation'), 's#overview\n #wizdetect\n', create('tame tiger'),
        wish('blessed scroll of teleportation'), visit('22'), ' ', create('tame dog'), 's ',
        wish('blessed magic lamp'), create('tame red dragon'), 'k \x1b', create('tame red dragon'),
        '#overview\n 10s \x1b', wish('blessed scroll of teleportation'), create('tame purple worm'),
        visit('29'), create('tame long worm'), '#overview\n 10s \x1bs', create('tame purple worm'),
        create('tame long worm'), create('shopkeeper'), ' ', create('tame cockatrice'), 's#overview\n ',
        visit('36'), ' \x1b', create('tame pony'), 's:s', create('tame pony'), '#wizdetect\nsh \x1b',
        wish('blessed magic lamp'), 'l \x1b', visit('3'), wish('blessed magic lamp'),
        create('tame red dragon'), ':', wish('blessed figurine of a dog'), create('tame dog'), 'j \x1b',
        create('tame red dragon'), 'l', wish('blessed figurine of a dog'), create('tame purple worm'),
        visit('10'), create('shopkeeper'), ' ', create('tame mimic'), 'j. \x1b',
        create('peaceful priest'), ' ', create('tame vampire'), wish('blessed wand of digging'),
        'j \x1b#wizmap\n', create('tame mimic'), visit('17'), 'l \x1b', create('peaceful priest'),
        ' sh ', create('tame pony'), '10s \x1b', wish('blessed figurine of a dog'), '#wizmap\n.s',
        visit('24'), '.s',
    ].join('');
    const start = await importLivesnap(baseRecord);
    let first;
    try {
        await navigate(start.session,route);
        first = await start.session.exportLivesnap();
    } finally { await start.session.close(); }
    async function search(detour) {
        const {session} = await importLivesnap(first);
        try {
            const before = await navigate(session,'10s');
            const save = await session.exportLivesnap();
            assert.equal(save.game.parts['level:24'].ordering.regions.length,2);
            if (detour) {
                for (const depth of [2,3]) {
                    let x = await navigate(session,visit(depth));
                    while (x.phase === 'prompt') x = await session.step(' ');
                }
                restored(await navigate(session,'2'+ctrlZ),before);
            }
            return await session.step('s');
        } finally { await session.close(); }
    }
    assert.deepEqual(await search(true),await search(false));
}
// A cancelled extended command joins the previous move, so twelve Undo keys
// after '#q', two Backspaces and Esc reach turn 344, as in three other ports.
{
    const [segment] = JSON.parse(readFileSync(new URL('../sessions/seed0002-healer-reflection-drummer.session.json',import.meta.url))).segments;
    const keys = segment.steps.slice(1).map(step=>step.key);
    const {session} = await createSession({seed:segment.seed,datetime:segment.datetime,nethackrc:segment.nethackrc});
    try {
        for (const key of keys.slice(0,321)) await session.step(key);
        const turns = [];
        let undone;
        for (let i = 0; i < 12; i++) turns.push((undone = await session.step(ctrlZ)).turn);
        assert.deepEqual(turns,[368,367,366,364,363,362,359,358,347,346,346,344]);
        assert.equal(undone.screen.cells[0].map(cell=>cell.ch).join('').trimEnd(),'You miss the fox.  The fox bites!  The fox bites!');
    } finally { await session.close(); }
}
console.log('Verified that a cancelled extended command is not a move.');
