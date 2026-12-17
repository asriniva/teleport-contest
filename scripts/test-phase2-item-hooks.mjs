// Exercise real item commands in separate branches from the public Quendor save.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {importLivesnap} from '../phase2-adapter.mjs';

const modulesKey = 'ai.mazesofmenace.phase2.modules.v1';
const fixture = JSON.parse(await readFile(new URL('../phase2/example/quendor.livesnap.json', import.meta.url)));
async function useItem(type, keys, configure) {
    const save = structuredClone(fixture);
    const global = save.game.parts.global, level = save.game.parts[save.game.manifest.currentLevel];
    const item = Object.values(global.entities.objects).find(obj => obj.inventoryLetter === 'd');
    if (type) item.type = type;
    configure?.(item, global, level);
    const {session} = await importLivesnap(save);
    try {
        let observation;
        const messages = [], rng = [];
        for (const key of keys) {
            observation = await session.step(key);
            rng.push(...observation.rng);
            messages.push(observation.screen.cells[0].map(cell => cell.ch).join('').trim());
        }
        assert.equal(observation.phase, 'command');
        const after = (await session.exportLivesnap()).game.parts.global;
        return {luck:after.hero.luck.base,rng,messages:messages.join('\n'), turns:Number(after.time.moves) - Number(global.time.moves),
            state:after.extensions[modulesKey].moduleState.quendor, position:global.hero.position};
    } finally {
        await session.close();
    }
}
for (const [type, knownContents, open, tip] of [
    ['large box', false, true, true],
    ['mod:quendor:jeweled_egg', false, true, true],
    ['mod:quendor:jeweled_egg', true, true, false],
    ['mod:quendor:folded_raft', false, false, false],
]) {
    const save = structuredClone(fixture);
    const item = Object.values(save.game.parts.global.entities.objects).find(obj => obj.inventoryLetter === 'd');
    Object.assign(item, {type, knownContents, quantity:'1'});
    const {session} = await importLivesnap(save);
    try {
        await session.step('i');
        const {screen} = await session.step('d');
        const rows = screen.cells.map(row => row.map(cell => cell.ch).join(''));
        assert.equal(rows.some(row => row.includes('Open this container')), open, type);
        assert.equal(rows.some(row => row.includes('Tip all the contents')), tip, type);
    } finally { await session.close(); }
}
for (const keys of ['ad', '#invoke\nd']) {
    const result = await useItem('mod:quendor:jeweled_egg', keys, (item, global) => {
        item.artifact = 'mod:quendor:egg_artifact';
        item.nameSource = 'artifact';
        item.extra.givenName = 'The Jewel-Encrusted Egg';
        item.condition.broken = true;
        global.progress.artifacts[item.artifact] = {exists:true,found:true};
    });
    assert.match(result.messages, /The broken clockwork will not stir\./);
    assert.equal(result.turns, 1);
}
const dip = await useItem('mod:quendor:folded_raft', '#dip\nd', (_, global, level) => {
    const [x, y] = global.hero.position;
    level.map.columns.terrain[y * level.map.width + x] = 'fountain';
});
assert.match(dip.messages, /There is no way to attach the valve to the fountain\./);
assert.equal(dip.turns, 1);

const blindRead = await useItem('mod:quendor:visitor_guide','rd',(_,global) => {
    global.hero.properties.blindness.intrinsic = '100';
});
assert.match(blindRead.messages, /Being blind, you cannot read the words\./);
assert.equal(blindRead.turns, 0);
assert.deepEqual(blindRead.rng, []);

const mirror = await useItem('mirror', 'ad.');
assert.match(mirror.messages, /In what direction\?/);
assert.deepEqual([mirror.state.beacon.x, mirror.state.beacon.y], mirror.position);
assert.equal(mirror.turns, 1);
const chat = await useItem(null, '#chat\nl', (_,global,level) => {
    const guardian = Object.values(level.entities.monsters).find(mon => mon.species === 'mod:quendor:stone_guardian');
    guardian.position = [global.hero.position[0]+1,global.hero.position[1]];
});
assert.match(chat.messages,/The stone Guardian maintains a stony silence/);
assert.equal(chat.turns,1);

function lockedEgg(_,global,level) {
    const egg = Object.values(level.entities.objects).find(obj => obj.type === 'mod:quendor:visitor_guide');
    global.hero.position = egg.position;
    delete egg.novelIndex;
    egg.type = 'mod:quendor:jeweled_egg';
    egg.artifact = 'mod:quendor:egg_artifact';
    egg.nameSource = 'artifact';
    egg.extra.givenName = 'The Jewel-Encrusted Egg';
    egg.condition.locked = true;
    global.progress.artifacts[egg.artifact] = {exists:true,found:true};
}
function placeMailbox(global, level) {
    const box = Object.values(level.entities.objects).find(obj => obj.type === 'mod:quendor:visitor_guide');
    box.type = 'mod:quendor:mailbox';
    delete box.novelIndex;
    box.condition.locked = true;
    global.hero.position = [5, 9];
    box.position = [...global.hero.position];
    level.ordering.piles.find(pile => pile.objects.includes(box.id)).at = box.position;
    return box;
}
const bell = await useItem('Bell of Opening', 'ad', (item, global, level) => {
    Object.assign(item, {charges:3, blessed:true});
    placeMailbox(global, level);
});
assert.match(bell.messages, /Something opens/);
const opened = await useItem('wand of opening', 'zd>', (wand, global, level) => {
    wand.charges = 2;
    placeMailbox(global, level);
});
assert.match(opened.messages, /Klick!/);
function fillMailbox(global, level, type) {
    const box = placeMailbox(global, level);
    const id = 'object:' + global.identity.nextEntity;
    global.identity.nextLightSource = global.identity.nextEntity = String(Number(global.identity.nextEntity) + 1);
    const item = {...structuredClone(box), id, type, placement:{kind:'contained', container:{$ref:'#/entities/objects/'+box.id}}};
    delete item.position;
    delete item.condition.locked;
    level.entities.objects[id] = item;
    box.contents = [id];
    return box;
}
const kickBox = type => useItem(null, '\x04h', (_,global,level) => {
    const box = fillMailbox(global,level,'mirror');
    box.type = type;
    box.weight = 5013; // Quendor mailbox and the mirror inside.
    global.hero.position = [box.position[0]+1,box.position[1]];
});
const boxKick = await kickBox('large box'), mailboxKick = await kickBox('mod:quendor:mailbox');
assert(boxKick.rng.some(draw => draw.startsWith('rn2(100)=')));
assert.deepEqual(mailboxKick.rng,boxKick.rng);
// A mailbox kick cracks two of the three hero-laid eggs in this save.
const kickEggs = species => useItem(null, '\x04h ', (_,global,level) => {
    const box = fillMailbox(global,level,'egg');
    const egg = level.entities.objects[box.contents[0]];
    Object.assign(egg,{species,laidByHero:true,weight:1});
    while (box.contents.length < 3) {
        const id = 'object:' + global.identity.nextEntity;
        global.identity.nextLightSource = global.identity.nextEntity = String(Number(global.identity.nextEntity)+1);
        level.entities.objects[id] = {...structuredClone(egg),id};
        box.contents.push(id);
    }
    box.weight = 5003;
    global.hero.position = [box.position[0]+1,box.position[1]];
});
const brokenEggs = await kickEggs('chickatrice');
assert.equal(brokenEggs.luck,-2);
assert.deepEqual(await kickEggs('mod:quendor:canary'),brokenEggs);
const probed = await useItem('wand of probing', 'zd> ', (wand, global, level) => {
    wand.charges = 2;
    const box = fillMailbox(global,level,'apple');
    box.knownTrap = box.condition.hazardActive = true;
});
assert.match(probed.messages, /Contents of a trapped locked mailbox containing 1 item/);
const identified = await useItem('mod:quendor:mailbox', '\t\t\n', item => {
    item.quantity = '1';
    item.condition.locked = true;
});
assert.match(identified.messages, /empty uncursed locked mailbox/);
const untrap = await useItem(null, '#untrap\n.q', (_, global, level) => placeMailbox(global, level));
assert.match(untrap.messages, /Check it for traps/);
assert.equal(untrap.turns, 0);
const pickedFromPile = await useItem(null, ',a\n', (item, global, level) => {
    lockedEgg(item, global, level);
    const bugle = Object.values(level.entities.objects).find(obj => obj.type === 'food ration' && obj.placement.kind === 'floor');
    const piles = level.ordering.piles;
    piles.splice(piles.findIndex(pile => pile.objects.includes(bugle.id)), 1);
    bugle.type = 'bugle';
    bugle.position = global.hero.position;
    piles.find(pile => pile.at.every((v, i) => v === bugle.position[i])).objects.push(bugle.id);
});
assert.match(pickedFromPile.messages, /Jewel-Encrusted Egg/);
const seated = await useItem(null, '#sit\n', lockedEgg);
assert.match(seated.messages, /You sit on the jeweled egg named the Jewel-Encrusted Egg\./);
assert.equal(seated.turns, 1);
const pick = await useItem('skeleton key','ad.y',lockedEgg);
assert.match(pick.messages,/unlock it\?/);
assert.match(pick.messages,/You have neither the tools nor the expertise/);
assert.equal(pick.turns,0);
assert.deepEqual(pick.rng,[]);
const declined = await useItem('skeleton key','ad.n',lockedEgg);
assert.doesNotMatch(declined.messages,/neither the tools nor the expertise/);
assert.equal(declined.turns,1);
const arrival = await importLivesnap(fixture);
let house;
try {
    let observation;
    for (const key of '\x165\n') observation = await arrival.session.step(key);
    while (observation.phase === 'prompt') observation = await arrival.session.step(' ');
    house = await arrival.session.exportLivesnap();
} finally { await arrival.session.close(); }

for (const [position, direction, description, detect] of [
    [[32,7], 'k', 'a window, freshly barred'], [[16,10], 'k', 'a mailbox'],
    [[36,12], 'j', 'a trophy case'], [[16,10], 'k', 'a mailbox', true],
]) {
    const save = structuredClone(house);
    const global = save.game.parts.global;
    global.hero.position = position;
    if (detect) {
        global.hero.properties.blindness.intrinsic = '100';
        const potion = Object.values(global.entities.objects).find(o => o.inventoryLetter === 'd');
        Object.assign(potion, {type:'potion of object detection', blessed:true});
    }
    const {session} = await importLivesnap(save);
    try {
        for (const key of detect ? '\x12qd' : '\x12;') await session.step(key);
        for (const key of detect ? [direction] : [direction,'.']) {
            const look = await session.step(key);
            assert.ok(look.screen.cells[0].map(c => c.ch).join('').includes(description));
            assert.deepEqual(look.rng, []);
        }
    } finally { await session.close(); }
}
{
    const save = structuredClone(house);
    const global = save.game.parts.global;
    global.hero.position = global.hero.previousPosition = [20,10];
    const item = Object.values(global.entities.objects).find(obj => obj.inventoryLetter === 'd');
    Object.assign(item, {type:'mod:quendor:folded_raft', quantity:'1', weight:40});
    const {session} = await importLivesnap(save);
    try {
        let thrown;
        for (const key of '\x12tdl') thrown = await session.step(key);
        assert.equal(thrown.animationFrames.length, 7);
        for (const [i, frame] of thrown.animationFrames.entries())
            assert.equal(frame.cells[11][20 + i].ch, '(');
        const after = (await session.exportLivesnap()).game;
        assert.deepEqual(after.parts[after.manifest.currentLevel].entities.objects[item.id].position, [27,10]);
    } finally { await session.close(); }
}
for (const [x, direction, wording] of [[53, 'h', 'entry'], [51, 'l', 'egress']]) {
    const save = structuredClone(house);
    save.game.parts.global.hero.position = [x, 10];
    const {session} = await importLivesnap(save);
    try {
        for (const [command, message, isOpen] of [
            ['c', 'This window is already closed.', false],
            ['o', 'With great effort, you open the window far enough to allow ' + wording + '.', true],
            ['o', 'This window is already open.', true],
            ['c', 'You close the window.', false],
        ]) {
            await session.step(command);
            const observation = await session.step(direction);
            assert.equal(observation.screen.cells[0].map(cell => cell.ch).join('').trimEnd(), message);
            const after = await session.exportLivesnap();
            const level = after.game.parts[after.game.manifest.currentLevel];
            assert.equal(level.map.columns.doorState[10 * level.map.width + 52], isOpen ? 'open' : 'closed');
            assert.equal(after.game.parts.global.extensions[modulesKey].moduleState.quendor.window_hero_opened, isOpen);
        }
    } finally { await session.close(); }
}
for (const [type, keys, initial, final, message] of [
    ['skeleton key', 'adh', 'closed', 'locked', 'You succeed in locking the window.'],
    ['skeleton key', 'adh', 'locked', 'closed', 'You succeed in unlocking the window.'],
    ['credit card', 'adh', 'closed', 'closed', "You can't lock a window with a credit card."],
    ['wand of opening', 'zdh', 'secret', 'closed', 'A window appears in the wall!'],
    ['wand of locking', 'zdh', 'pit', 'doorway', 'A cloud of dust springs up in the window frame, but quickly dissipates.'],
    ['wand of striking', 'zdh', 'trapped', 'doorway', 'KABOOM!!  You see a window explode.  The door crashes open!'],
    ['wand of digging', 'zdh', 'closed', 'doorway', 'The window is razed!'],
    ['wand of locking', 'zdh', 'closed', 'locked', 'The window locks!'],
    ['wand of opening', 'zdh', 'locked', 'closed', 'The window unlocks!'],
    ['wand of striking', 'zdh', 'closed', 'broken', 'The window crashes open!  The door crashes open!'],
    [null, '\x04h', 'closed', 'broken', 'As you kick the window, it crashes open!'],
]) {
    const save = structuredClone(house);
    const global = save.game.parts.global, level = save.game.parts[save.game.manifest.currentLevel];
    global.hero.position = [53, 10];
    const window = level.map.width * 10 + 52;
    const columns = level.map.columns;
    columns.doorState[window] = initial;
    if (initial === 'secret') {
        columns.terrain[window] = 'secret door';
        columns.doorState[window] = null;
        columns.wallMode[window] = 0;
    } else if (initial === 'trapped') {
        columns.doorState[window] = 'closed';
        columns.doorTrapped = Array(level.map.width * level.map.height).fill(false);
        columns.doorTrapped[window] = true;
    } else if (initial === 'pit') {
        columns.doorState[window] = 'doorway';
        level.entities.traps = {'trap:52:10': {id:'trap:52:10', type:'pit', position:[52,10]}};
        level.ordering.traps = ['trap:52:10'];
    }
    if (type) {
        const item = Object.values(global.entities.objects).find(o => o.inventoryLetter === 'd');
        item.type = type;
        if (keys === 'zdh') item.charges = 3;
    }
    const {session} = await importLivesnap(save);
    try {
        let observation;
        for (const key of keys) observation = await session.step(key);
        if (!type) {
            assert.equal(observation.screen.cells[0].map(c => c.ch).join('').trimEnd(), 'Whammm!!');
            for (const key of keys) observation = await session.step(key);
        }
        const top = () => observation.screen.cells[0].map(c => c.ch).join('').trimEnd();
        if (observation.phase === 'prompt' && !top().endsWith('--More--')) observation = await session.step('y');
        assert.equal(top().replace(/--More--$/, ''), message);
        while (observation.phase === 'prompt' && top().endsWith('--More--')) observation = await session.step(' ');
        const after = await session.exportLivesnap();
        assert.equal(after.game.parts[level.partId].map.columns.doorState[window], final);
    } finally { await session.close(); }
}
// A single native blast line is shared with ordinary traps. Check that it
// identifies this window only for the command and square that triggered it.
for (const [x, keys, tool] of [
    [52, 'oh'], [52, 'adhy', 'skeleton key'], [52, '\x04h\x04h'], [52, 'ad h', 'pick-axe'], [44, 'oh'],
]) {
    const save = structuredClone(house);
    const global = save.game.parts.global, level = save.game.parts[save.game.manifest.currentLevel];
    global.hero.position = [x + 1, 10];
    const i = level.map.width * 10 + x;
    level.map.columns.doorTrapped ??= Array(level.map.width * level.map.height).fill(false);
    level.map.columns.doorTrapped[i] = true;
    if (tool) {
        const item = Object.values(global.entities.objects).find(o => o.inventoryLetter === 'd');
        item.type = tool;
        if (tool === 'pick-axe') item.enchantment = 20;
    }
    const {session} = await importLivesnap(save);
    try {
        const lines = [];
        let observation;
        for (const key of keys) {
            observation = await session.step(key);
            lines.push(observation.screen.cells[0].map(c => c.ch).join(''));
        }
        while (observation.phase === 'prompt') {
            assert.match(lines.at(-1), /--More--/);
            observation = await session.step(' ');
            lines.push(observation.screen.cells[0].map(c => c.ch).join(''));
        }
        if (tool === 'pick-axe')
            assert.ok(lines.some(line => line.includes('You break through the window with your pick-axe.')));
        const target = x === 52 ? 'window' : 'door';
        assert.ok(lines.some(line => line.includes(`KABOOM!!  The ${target} was booby-trapped!`)));
        const after = await session.exportLivesnap();
        assert.equal(after.game.parts[level.partId].map.columns.doorState[i], 'doorway');
    } finally { await session.close(); }
}
console.log('Quendor item commands, chat, lock-picking admission and White House window passed.');
