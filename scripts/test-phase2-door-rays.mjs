// Real wand zaps through the White House window, with a listener recording
// the native lines before the shipped module replaces them.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {importLivesnap} from '../phase2-adapter.mjs';

const fixture = JSON.parse(await readFile(new URL('../phase2/example/quendor.livesnap.json', import.meta.url)));
const mod = fixture.config.jsModules[0];
mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
    api.on('door_message', event => {
        const log = api.state.get('door_ray_test') || [];
        api.state.set('door_ray_test', [...log, [event.x, event.y, event.command, event.action, event.message]]);
    });`);
const arrival = await importLivesnap(fixture);
let house;
try {
    let view;
    for (const key of '\x165\n') view = await arrival.session.step(key);
    while (view.phase === 'prompt') view = await arrival.session.step(' ');
    house = await arrival.session.exportLivesnap();
} finally { await arrival.session.close(); }

for (const [wand, state, action, text, variant] of [
    ['fire', 'doorway', 'burned', 'The door is consumed in flames!'],
    ['cold', 'doorway', 'shattered', 'The door freezes and shatters!'],
    ['lightning', 'broken', 'splintered', 'The door splinters!'],
    ['magic missile', 'closed', 'absorbed', 'The door absorbs your bolt!'],
    ['striking', 'broken', 'crashed_open', 'The door crashes open!', 'snap'],
    ['undead turning', 'closed', 'absorbed', 'The door remains intact.', 'snap'],
    [null, 'doorway', 'disintegrated', 'The door disintegrates!', 'dragon'],
    ['probing', 'closed', 'revealed', 'Probing reveals a secret door.', 'secret'],
    ['fire', 'doorway', 'revealed', 'Your bolt reveals a secret door.', 'secret'],
    ['fire', 'doorway', 'burned', 'The door is consumed in flames!', 'ordinary'],
    ['fire', 'doorway', 'burned', 'You smell smoke.', 'blind'],
    ['magic missile', 'closed', 'absorbed', 'You feel vibrations.', 'blind'],
    ['cold', 'doorway', 'shattered', 'You hear a deep cracking sound.', 'blind'],
    ['cold', 'doorway', null, null, 'blind and deaf'],
]) {
    const save = structuredClone(house), global = save.game.parts.global;
    const level = save.game.parts[save.game.manifest.currentLevel], x = variant === 'ordinary' ? 44 : 52;
    const square = level.map.width * 10 + x;
    global.hero.position = [x + 1, 10];
    if (variant === 'secret') {
        level.map.columns.terrain[square] = 'secret door';
        level.map.columns.doorState[square] = null;
        level.map.columns.wallMode[square] = 0;
    }
    if (variant?.includes('blind')) global.hero.properties.blindness.intrinsic = '100';
    if (variant?.includes('deaf')) global.hero.properties.deafness.intrinsic = '100';
    if (variant === 'dragon') {
        Object.assign(global.hero.polymorph, {currentSpecies:'black dragon', currentHp:120, maximumHp:120, remainingTurns:50});
    } else {
        const item = Object.values(global.entities.objects).find(o => o.inventoryLetter === 'd');
        item.type = 'wand of ' + wand;
        item.charges = 1;
    }

    const {session} = await importLivesnap(save);
    try {
        let view;
        const lines = [], command = variant === 'dragon' ? '#monster\nh' : variant === 'snap' ? 'ady' : 'zdh';
        for (const key of command) view = await session.step(key);
        for (;;) {
            lines.push(view.screen.cells[0].map(c => c.ch).join(''));
            if (view.phase !== 'prompt') break;
            assert.match(lines.at(-1), /--More--/);
            view = await session.step(' ');
        }
        const after = await session.exportLivesnap();
        const events = Object.values(after.game.parts.global.extensions)[0].moduleState.quendor.door_ray_test || [];
        const hits = events.filter(([tx,ty]) => tx === x && ty === 10);
        const expected = text ? [[x, 10, 'magic', action, text]] : [];
        if (variant === 'secret' && wand === 'fire')
            expected.push([x, 10, 'magic', 'burned', 'The door is consumed in flames!']);
        assert.deepEqual(hits, expected);
        for (const [, , , , message] of expected)
            assert.ok(lines.some(line => line.includes(x === 52 ? message.replace('door', 'window') : message)));
        assert.equal(after.game.parts[level.partId].map.columns.doorState[square], state);
    } finally { await session.close(); }
}
console.log('White House ray, probing and sensory door messages passed.');
