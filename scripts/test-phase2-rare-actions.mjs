// Rare actions whose translated code once threw. An exception ends the session, so
// each case has to play past the action, and its save has to resume identically.
// Debug mode wishes for the item or creates the monster.
import assert from 'node:assert/strict';
import { CVFS } from '../js/c-runtime/vfs.js';
import { createSession, importLivesnap } from '../phase2-adapter.mjs';

const config = (seed, role, race = 'human', align = 'neutral') => ({
    seed, datetime: '20260113160000', tzOffset: 0,
    nethackrc: `OPTIONS=name:Explorer,role:${role},race:${race},gender:male,align:${align}\n`
        + 'OPTIONS=playmode:debug,!tutorial,!autopickup,mods:none\nOPTIONS=suppress_alert:3.4.3\n'
});
const topLines = obs => obs.screen.cells.slice(0, 2).map(row => row.map(c => c.ch).join('').trimEnd()).join(' ');

const wizard = '\r#levelchange\r25' + '\r'.repeat(25);

const cases = [
    ['a cursed towel puts gunk on the face', config(77, 'Wizard'),
        wizard + '\x17cursed towel\ranan\rananananananan\r',
        /Your face now has gunk on it!/],
    ['a cursed scroll of fire burns scrolls on the floor', config(77, 'Wizard'),
        wizard + '\x177 scrolls of light\rdn\x173 cursed scrolls of fire\rro\r\rro\r\rro\r',
        /The scroll erupts in a tower of flame!/],
    ['a werewolf drops its weapon when it changes form', config(32157, 'Caveman'),
        '\r#levelchang\r28\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\x17blessed amulet of l'
        + 'ife saving\r\x07tame displacer beast\r3\x07gnome\r5s\r\r5s\r5s5s5s\x17ring of polymorph control'
        + '\rPgr#polyself\rdisplacer beast\r\rFyFn\rFuFk\r4\x07newt\rFk\rFy\r\rF.3s\r\x17displacer beast co'
        + 'rpse\regy\r\r\x17tin of at\rei\x17statue of displacer beast\r\x17figurine of displacer beast\r\r'
        + 'akj\r\r2\x07hostile gremlin\rl2s\r\r\r\r\r\r\r\r2s\r\r\r2s\r\r\r\r\r\r\rFk\r\r\r\r2sl2ssk\x07tam'
        + 'e gremlin\r3\x07floating eye\r5ser\rjFnFjFbFu\r c\re of  ',
        /The werewolf drops a \+1 club\./],
    ['a monster dies in a gas cloud the hero did not make', config(42133, 'Caveman'),
        '\r#levelchang\r28\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\x17blessed amuletoflif'
        + 'esaving\r3\x07demilich\rl2s\r\r\r\r\ru\r\r\r\r\r\r\r2s\r\r\r\r\r4s\r\r\r\r\rk\r\r\r\r\r\r\r\r4s'
        + '\r\r\r\r\r\r\x07tame demilich\r3\x07gnome\r5s\r\rn\r\r\r\r\r\r\r5s\r\r\r\r\r\r\r\r5s\r\r\r\r\r\r'
        + '\r\r\r\r\r\r\r\x17ring \rPgr#polyself\rdemilich\rFb\r\r\r\r\r3s\r\r\r\r\r\r\r\r\rk\r\r\r\r\r\r\r'
        + '\r\r\r\r\r\r\r\rn\r\r\r\r\r\r4\x07newt\rFk\r\r\rn\r\r\r\r\r\r\r\r\r\rn\r\r\rFj\r\r',
        /(killed|destroyed) by the gas cloud!/],
    ['a mind blast that kills a monster in view says so', config(88, 'Knight', 'human', 'lawful'),
        wizard + '3\x07peaceful master mind flayer\r5\x07hostile floating eye\r20s' + '\r'.repeat(12),
        /locks on to the floating eye\.  The floating eye is killed!/],
    ['a forest level stores its trees as stone', config(77, 'Ranger', 'elf', 'chaotic'),
        wizard + '\x16?\r>y\r\r\r\rH\x04h', /Some eucalyptus leaves fall from the tree!/],
    ["a watchman sees the hero face the map's right edge", config(16, 'Wizard'),
        wizard + '\x16minetn\r\r\r\r#polyself\rxorn\r\r\r' + '20l\r'.repeat(6), / xorn!/],
    ["a watchman sees the hero face the map's top edge", config(5, 'Wizard'),
        wizard + '\x16minetn\r\r\r\r#polyself\rxorn\r\r\r' + '20k\r'.repeat(6), / xorn!/],
    ['#wizcustom closes its menu', config(77, 'Wizard'), wizard + '#wizcustom\r\r#wizcustom\r\r', /#wizcustom/]
];
for (const [name, options, keys, expected] of cases) {
    const { session } = await createSession(options);
    try {
        let obs, seen = '';
        const press = async key => {
            obs = await session.step(key);
            seen += topLines(obs) + '\n';
        };
        for (const key of keys) await press(key);
        for (let i = 0; i < 80 && obs.phase !== 'command'; i++) await press(i % 7 === 6 ? 'n' : '\r');
        assert.ok(expected.test(seen), name);
        assert.equal(obs.phase, 'command', name);
        const { session: resumed } = await importLivesnap(await session.exportLivesnap());
        try {
            for (const key of 'sss\r\r') assert.deepEqual(await resumed.step(key), await session.step(key), name);
        } finally { await resumed.close(); }
    } finally { await session.close(); }
}

// Align2amask(noncoalignment()) can store 3, an altar alignment that Amask2align() reads as lawful.
const { session: quest } = await createSession(config(701, 'Barbarian', 'orc', 'chaotic'));
try {
    for (const key of '\r#levelchange\r20\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\r\x17blessed amulet of life saving\r'
        + '\x16?\rf\r\r\r\r\r\x14\r\rLLLLLLLLLKuk.\x163\r\x166\r\x16?\r>A\r\r') await quest.step(key);
    const { parts, manifest } = (await quest.exportLivesnap()).game;
    assert.deepEqual(parts[manifest.currentLevel].map.columns.altarAlignment.filter(Boolean), ['lawful']);
} finally { await quest.close(); }

// Rocks from a broken statue keep its species in obj.corpsenm, which means nothing for a rock.
const { session: statue } = await createSession(config(77, 'Wizard'));
try {
    for (const key of wizard + '\x17statue of a newt\rdn\x17wand of striking\rzo>') await statue.step(key);
    const { parts, manifest } = (await statue.exportLivesnap()).game;
    const rocks = Object.values(parts[manifest.currentLevel].entities.objects).filter(o => o.type === 'rock');
    assert.equal(rocks.length, 1);
    assert.equal(rocks[0].unmodeledState, undefined);

    // Stacks that merge can leave a deleted object with the ID of the live one. Play frees the deleted object.
    const save = await statue.exportLivesnap(), { position, ...rock } = rocks[0];
    save.game.parts.global.entities.objects[rock.id] = { ...rock, placement: { kind: 'deleted' } };
    const { session: merged } = await importLivesnap(save);
    try {
        for (const key of 'ss:') assert.deepEqual(await merged.step(key), await statue.step(key));
    } finally { await merged.close(); }
} finally { await statue.close(); }

// The fire trap's message buffer is allocated at startup, so its --More-- does not replay the game.
const { session: trapped } = await createSession(config(2, 'Wizard')), change = CVFS.prototype._changed;
try {
    for (const key of wizard + '\x16orcus\r\r\r\r\r\x179 scrolls of light\r\x179 potions of booze\r\x17fire trap\r\r\rl') await trapped.step(key);
    const games = new Set();
    let seen = '';
    CVFS.prototype._changed = function (...args) {
        games.add(this);
        return change.apply(this, args);
    };
    for (const key of 'h\x1b\r') seen += topLines(await trapped.step(key));
    assert.match(seen, /tower of flame/);
    assert.equal(games.size, 0, 'a fire trap relaunched the game');
} finally {
    CVFS.prototype._changed = change;
    await trapped.close();
}
console.log('Rare actions passed: ' + (cases.length + 3));
