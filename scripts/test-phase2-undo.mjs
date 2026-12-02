import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSession } from '../phase2-adapter.mjs';

const { segments } = JSON.parse(readFileSync(new URL('../phase2/example/session.json', import.meta.url)));
const config = segments[0].config;
const ctrlZ = '\x1a';

async function start(overrides) {
    const game = await createSession({ ...config, ...overrides });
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

const { session, first } = await start({ historyLimit: 2 });
try {
    restored(session.step(ctrlZ), first);
    const wait = session.step('.');
    assert.equal(session.step('F').phase, 'prompt');
    const fight = session.step('h');
    assert.equal(fight.phase, 'command');
    restored(session.step(ctrlZ), wait);
    restored(play(session, '#redo\n'), fight);
    restored(play(session, '99' + ctrlZ), first);
    restored(play(session, '#redo 99\n'), fight);
    const search = session.step('s');
    restored(play(session, '#undo 99\n'), wait);
    restored(play(session, '#redo 99\n'), search);
    restored(play(session, '2' + ctrlZ), wait);
    restored(play(session, '#\x1b'), wait);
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

for (const [setting, count, undo] of [['number_pad:1', 'n2', ctrlZ], ['number_pad:-1', '2', '\x19']]) {
    const game = await start({ nethackrc: config.nethackrc + '\nOPTIONS=' + setting + '\n' });
    try {
        play(game.session, '..');
        restored(play(game.session, count + undo), game.first);
    } finally { game.session.close(); }
}
const disabled = await start({ nethackrc: config.nethackrc + '\nOPTIONS=!undo\n' });
try {
    const suspended = disabled.session.step(ctrlZ);
    assert.match(suspended.screen.cells[0].map(cell => cell.ch).join(''), /Suspend command not available/);
    restored(play(disabled.session, '#redo\n'), suspended);
} finally { disabled.session.close(); }
console.log('Verified history limits, counted navigation, prompted moves, cancellation, branching, conduct and keypad modes.');

for (const redo of [false, true]) {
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
        assert.equal(writes, 0);
    } finally { game.session.close(); }
    assert.equal(writes, 1);
    assert.equal(Object.hasOwn(saved.files, path), redo);
}
console.log('Verified that close publishes only the restored file state.');
