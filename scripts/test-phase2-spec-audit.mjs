import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSession, importLivesnap } from '../phase2-adapter.mjs';
import { installExtensions } from '../js/nethack/extension-state.js';
import { snap } from '../js/nethack/livesnap-extensions.js';

const baseFixture = JSON.parse(await readFile(new URL('../phase2/example/base.livesnap.json', import.meta.url)));
const quendorFixture = JSON.parse(await readFile(new URL('../phase2/example/quendor.livesnap.json', import.meta.url)));

const rowText = (screen, row = 0) => screen.cells[row].map(c => c.ch).join('').trimEnd();
async function keys(session, input) {
    let obs;
    for (const key of input) obs = await session.step(key);
    return obs;
}
async function settle(session, obs) {
    for (let i = 0; i < 25 && obs.phase !== 'command'; i++)
        obs = rowText(obs.screen).includes('For what do you wish')
            ? await keys(session, 'nothing\n') : await session.step(' ');
    assert.equal(obs.phase, 'command', rowText(obs.screen));
    return obs;
}

// 1. Shared content.namespace across enabled modules (API.md 256-258):
// identical type specs share one type; conflicting specs or same-module duplicates fail.
{
    const coin = { id: 'shared:coin', like: 'rock', name: 'zorkmid' };
    const choices = [{ id: 'mod-a', version: '1.0.0' }, { id: 'mod-b', version: '1.0.0' }];
    const okNamespaces = new Map([
        ['mod-a', { content: { namespace: 'shared', objects: [coin] }, install() {} }],
        ['mod-b', { content: { namespace: 'shared', objects: [{ ...coin }] }, install() {} }],
    ]);
    const installed = installExtensions(choices, okNamespaces);
    assert.equal(installed.identities.objectTypes.length, 1);
    assert.equal(installed.identities.objectTypes[0].key, 'mod:shared:coin');

    const conflicting = new Map([
        ['mod-a', { content: { namespace: 'shared', objects: [coin] }, install() {} }],
        ['mod-b', { content: { namespace: 'shared', objects: [{ ...coin, name: 'kopek' }] }, install() {} }],
    ]);
    assert.throws(() => installExtensions(choices, conflicting), /conflicting objects id shared:coin/);

    const sameModuleDup = new Map([
        ['mod-a', { content: { namespace: 'shared', objects: [coin, { ...coin }] }, install() {} }],
    ]);
    assert.throws(() => installExtensions([{ id: 'mod-a', version: '1.0.0' }], sameModuleDup), /duplicate objects id shared:coin/);
}

// 2. setMapDescription repaints same-glyph color changes and clears via newsym + gbuf dirtying
// without leaking unexplored squares or calling row_refresh directly.
{
    const record = structuredClone(quendorFixture);
    const mod = record.config.jsModules[0];
    const [hx, hy] = record.game.parts.global.hero.position;
    const tx = hx + 1, ty = hy;
    const ux = 1, uy = 0; // unexplored stone corner
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before', async cmd => {
            if (cmd === 'search') {
                await api.map.setDescription(${tx}, ${ty}, 'a test button', 'red', '^');
                await api.map.setDescription(${ux}, ${uy}, 'hidden mark', 'magenta', '^');
                return true;
            }
            if (cmd === 'wait') {
                await api.map.setDescription(${tx}, ${ty}, 'a test button', 'green', '^');
                return true;
            }
            if (cmd === 'look') {
                await api.map.setDescription(${tx}, ${ty}, null);
                return true;
            }
        });`);
    const { session } = await importLivesnap(record);
    try {
        let obs = await session.step('s');
        assert.equal(obs.screen.cells[ty + 1][tx - 1].ch, '^');
        assert.equal(obs.screen.cells[ty + 1][tx - 1].color, 1); // red
        assert.equal(obs.screen.cells[uy + 1][ux - 1].ch, ' '); // unexplored stays blank
        obs = await session.step('.');
        assert.equal(obs.screen.cells[ty + 1][tx - 1].ch, '^');
        assert.equal(obs.screen.cells[ty + 1][tx - 1].color, 2); // green via dirtyDisplayedCell
        obs = await settle(session, await session.step(':'));
        assert.notEqual(obs.screen.cells[ty + 1][tx - 1].ch, '^'); // cleared back to floor
    } finally { await session.close(); }
}

// 3. H_UTF8 symset (Enhanced1) dispatches named map-symbol landmarks (e.g. S_tree) through g_pututf8
// just like native UTF-8 terrain glyphs, while 1-character ASCII landmarks ('^') stay on g_putch.
{
    const record = structuredClone(quendorFixture);
    record.config.nethackrc = record.config.nethackrc.replace('symset:DECgraphics', 'symset:Enhanced1');
    record.game.parts.presentation.displayOptions.primarySymbolSet = 'Enhanced1';
    delete record.game.parts.presentation.drawnGlyphs;
    const level = record.game.parts[record.game.manifest.currentLevel];
    const lever = level.extensions['ai.mazesofmenace.phase2.map-descriptions.v1'].descriptions
        .find(d => d.position[0] === 28 && d.position[1] === 9);
    assert.ok(lever);
    lever.glyph = 'S_tree';
    const { session, observation } = await importLivesnap(record);
    try {
        // Under H_UTF8 (Enhanced1), g_pututf8 bypasses nomux_putch (matching C 006-nomux-capture.patch),
        // so named S_tree must NOT fall back to ASCII '#' via g_putch.
        assert.equal(observation.screen.cells[10][27].ch, ' ');
        // A 1-char ASCII landmark ('^' at (28, 11)) still uses g_putch and renders '^'.
        assert.equal(observation.screen.cells[12][27].ch, '^');
    } finally { await session.close(); }
}

// 4. pickup in_container forbids putting a module box (holds !== false) into a sack.
{
    const record = structuredClone(quendorFixture);
    const g = record.game.parts.global;
    const sackItem = g.entities.objects['object:37'];
    const boxItem = { ...structuredClone(sackItem), id: 'object:99998', inventoryLetter: 'e',
        type: 'mod:quendor:mailbox', weight: 10, quantity: '1', wornMask: '0' };
    Object.assign(sackItem, { type: 'sack', weight: 15, quantity: '1', wornMask: '0' });
    g.entities.objects[boxItem.id] = boxItem;
    g.hero.inventory.push(boxItem.id);
    const { session } = await importLivesnap(record);
    try {
        let obs = await keys(session, `a${sackItem.inventoryLetter}`);
        // Pick "Put something into the sack" -> choose the mailbox letter.
        const putAnswer = rowText(obs.screen).includes('Put something into') ? 'y' : 'p';
        obs = await keys(session, `${putAnswer}${boxItem.inventoryLetter}`);
        obs = await settle(session, obs);
        const exported = await session.exportLivesnap();
        assert.ok(exported.game.parts.global.hero.inventory.includes(boxItem.id),
            'Module box with holds !== false must not be placed inside a container');
        assert.equal(exported.game.parts.global.entities.objects[sackItem.id].contents, undefined);
    } finally { await session.close(); }
}

// 5. extensionMonsterColor respects OPTIONS=!color (monochrome mode).
{
    const record = structuredClone(quendorFixture);
    record.config.nethackrc = 'OPTIONS=!color\n' + record.config.nethackrc;
    record.game.parts.presentation.displayOptions.useColor = false;
    delete record.game.parts.presentation.drawnGlyphs;
    const level = record.game.parts[record.game.manifest.currentLevel];
    const [hx, hy] = record.game.parts.global.hero.position;
    const cx = hx + 1, cy = hy;
    const canaryId = 'monster:99999';
    level.entities.monsters[canaryId] = {
        id: canaryId, species: 'mod:quendor:canary', placement: 'floor',
        position: [cx, cy], believedHeroPosition: [hx, hy], goal: [0, 0], track: [],
        speed: 'normal', intrinsicSpeed: 'normal', movementPoints: 0, lastMove: '0',
        experienceLevel: 1, hitPoints: 5, maxHitPoints: 5, armorClass: 7,
        alignment: 0, peacefulTurns: 0, fleeTimer: 0, blindedTimer: 0,
        frozenTimer: 0, sleepTimer: 0, weaponPreference: 'need weapon',
        extrinsicResistances: '0', observedHeroResistances: '0', wornMask: '0',
        appearance: { kind: 'self' }, wormState: { kind: 'none' },
        transitState: {}, statuses: { canSee: true, canMove: true, peaceful: true }, extra: {},
    };
    level.ordering.monsters.push(canaryId);
    const { session, observation } = await importLivesnap(record);
    try {
        const cell = observation.screen.cells[cy + 1][cx - 1];
        assert.equal(cell.color, 'default');
    } finally { await session.close(); }
}

// 6. Eye of the Aethiopica (invoke_create_portal) shows "Quendor" instead of "Sokoban",
// and wizard ^V find_branch accepts "quendor".
{
    const record = structuredClone(quendorFixture);
    const g = record.game.parts.global;
    const eye = g.hero.inventory.map(id => g.entities.objects[id]).find(o => (!o.wornMask || o.wornMask === '0') && !o.artifact);
    assert.ok(eye);
    Object.assign(eye, { type: 'amulet of ESP', artifact: 'The Eye of the Aethiopica', weight: 20, knownExact: true });
    g.progress.artifacts['The Eye of the Aethiopica'] = { exists: true, found: true };
    const { session } = await importLivesnap(record);
    try {
        // First verify #invoke on The Eye lists "Quendor", never "Sokoban".
        let obs = await keys(session, `#invoke\n${eye.inventoryLetter}`);
        while (rowText(obs.screen).includes('--More--')) obs = await session.step(' ');
        const menuText = obs.screen.cells.map(r => r.map(c => c.ch).join('')).join('\n');
        assert.match(menuText, /Quendor/);
        assert.doesNotMatch(menuText, /Sokoban/);
        obs = await settle(session, await keys(session, '\x1b'));

        // Travel to Dlvl 1, then ^V -> "quendor" must resolve Quendor via find_branch
        // (taking the hero to the Quendor branch entrance level in Dungeons of Doom, not staying on Dlvl 1).
        obs = await settle(session, await keys(session, '\x161\n'));
        const dlvl1 = await session.exportLivesnap();
        assert.equal(dlvl1.game.parts[dlvl1.game.manifest.currentLevel].identity.depth, 1);
        obs = await settle(session, await keys(session, '\x16quendor\n'));
        const arrived = await session.exportLivesnap();
        assert.ok(arrived.game.parts[arrived.game.manifest.currentLevel].identity.depth > 1,
            'Expected ^Vquendor to resolve the Quendor branch via find_branch');
    } finally { await session.close(); }
}

// 7. extension-stash holdsObjects rejects bag of tricks and holds:false module boxes (egg).
{
    let house;
    {
        const { session } = await importLivesnap(quendorFixture);
        try {
            await settle(session, await keys(session, '\x165\n'));
            house = await session.exportLivesnap();
        } finally { await session.close(); }
    }
    for (const type of ['bag of tricks', 'mod:quendor:jeweled_egg']) {
        const record = structuredClone(house);
        const level = record.game.parts[record.game.manifest.currentLevel];
        const floorObj = Object.values(level.entities.objects).find(o => o.placement.kind === 'floor' && !o.contents && !o.artifact);
        assert.ok(floorObj);
        Object.assign(floorObj, { type, weight: 15 });
        record.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.quendor.trophy_case =
            Number(floorObj.id.split(':')[1]);
        const { session } = await importLivesnap(record);
        try {
            await settle(session, await keys(session, '\x16?\n  O'));
            const earth = await session.exportLivesnap();
            assert.equal(earth.game.parts.global.entities.objects[floorObj.id], undefined,
                `${type} must not be retained as an endgame stash`);
        } finally { await session.close(); }
    }
}

// 8. Inactive-level departure capture clears priest visit timestamps (forget_temple_entry) and temporarilyLit (savemon).
{
    const record = structuredClone(quendorFixture);
    const levelId = record.game.manifest.currentLevel;
    const level = record.game.parts[levelId];
    const [hx, hy] = record.game.parts.global.hero.position;
    const priestId = 'monster:88888';
    level.entities.monsters[priestId] = {
        id: priestId, species: 'priest (aligned cleric)', placement: 'floor',
        position: [hx + 1, hy], believedHeroPosition: [hx, hy], goal: [0, 0], track: [],
        speed: 'normal', intrinsicSpeed: 'normal', movementPoints: 0, lastMove: '0',
        experienceLevel: 12, hitPoints: 50, maxHitPoints: 50, armorClass: 0,
        alignment: 0, peacefulTurns: 0, fleeTimer: 0, blindedTimer: 0,
        frozenTimer: 0, sleepTimer: 0, weaponPreference: 'need weapon',
        extrinsicResistances: '0', observedHeroResistances: '0', wornMask: '0',
        appearance: { kind: 'self' }, wormState: { kind: 'none' },
        transitState: {},
        statuses: { canSee: true, canMove: true, peaceful: true, priest: true, temporarilyLit: true },
        extra: {
            priest: {
                shrineAlignment: 'neutral', shrineRoom: 'room:0',
                shrineLevel: levelId, shrinePosition: [hx + 1, hy],
                lastIntoneMove: '42', lastEnterMove: '43', lastHostileMove: '44', lastPeacefulMove: '45',
                cheapskateCount: 0,
            }
        }
    };
    level.ordering.monsters.push(priestId);
    const { session } = await importLivesnap(record);
    try {
        await settle(session, await keys(session, '\x161\n'));
        const exported = await session.exportLivesnap();
        const inactivePriest = exported.game.parts[levelId].entities.monsters[priestId];
        assert.ok(inactivePriest);
        assert.equal(inactivePriest.statuses.temporarilyLit, undefined);
        assert.equal(inactivePriest.extra.priest.lastIntoneMove, '0');
        assert.equal(inactivePriest.extra.priest.lastEnterMove, '0');
        assert.equal(inactivePriest.extra.priest.lastHostileMove, '0');
        assert.equal(inactivePriest.extra.priest.lastPeacefulMove, '0');
    } finally { await session.close(); }
}

// 9. LiveSnap shop-bill validation rejects absent, non-shopkeeper, or unencoded-level shopkeeper refs (FIELDS.md 1937-1940).
{
    const baseLevelId = baseFixture.game.manifest.currentLevel;
    const anyMonId = Object.keys(baseFixture.game.parts[baseLevelId].entities.monsters)[0];
    assert.ok(anyMonId);
    for (const badRef of [
        `${baseLevelId}#/entities/monsters/monster:999999`,
        `${baseLevelId}#/entities/monsters/${anyMonId}`,
        `level:999#/entities/monsters/${anyMonId}`,
    ]) {
        const bad = structuredClone(baseFixture);
        const billId = 'object:77777';
        bad.game.parts.global.entities.objects[billId] = {
            id: billId, type: 'apple', placement: { kind: 'shop-bill', shopkeeper: { $ref: badRef } },
            inventoryLetter: '', lossReason: 'none', propertiesMask: '0',
            condition: { primaryDamage: 0, secondaryDamage: 0, rechargeCount: 0 }, extra: {},
            weight: 2, nutritionRemaining: 0, timersAttached: 0, quantity: '1', age: '0', wornMask: '0',
            nameSource: 'none',
        };
        (bad.game.parts.global.ordering.billObjects ??= []).push(billId);
        await assert.rejects(importLivesnap(bad), /Invalid Livesnap bill object shopkeeper/);
    }
}

// 10. Presentation-less LiveSnap import paints active reflectionState onto initial screen.
{
    const record = structuredClone(quendorFixture);
    const [hx, hy] = record.game.parts.global.hero.position;
    const rx = hx + 2, ry = hy;
    record.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1']
        .moduleState.quendor.mirror_targets = [[hx, hy, rx, ry]];
    delete record.game.manifest.presentation;
    delete record.game.parts.presentation;
    const { session, observation } = await importLivesnap(record);
    try {
        assert.equal(observation.screen.cells[ry + 1][rx - 1].ch, '@',
            'Presentation-less LiveSnap import must paint active reflectionState onto the initial screen');
    } finally { await session.close(); }
}

// 11. Stale displayed burden (org.nethack.tty-displayed-burden) round-trips in parts.presentation only.
{
    const record = structuredClone(baseFixture);
    (record.game.parts.presentation.extensions ??= {})[snap.displayedBurden] = { current: 1 }; // Burdened
    const { session, observation } = await importLivesnap(record);
    try {
        const statusText = rowText(observation.screen, 22) + ' ' + rowText(observation.screen, 23);
        assert.match(statusText, /\bBurdened\b/);
        const reexported = await session.exportLivesnap();
        assert.deepEqual(reexported.game.parts.presentation.extensions[snap.displayedBurden], { current: 1 });
        assert.equal(reexported.game.parts.global.extensions?.[snap.displayedBurden], undefined);
    } finally { await session.close(); }
}

// 12. Native boulder with non-zero unmodeledState.corpsenm is rejected (FIELDS.md 1407-1408).
{
    const bad = structuredClone(baseFixture);
    const food = Object.values(bad.game.parts.global.entities.objects).find(o => o.type === 'food ration');
    assert.ok(food);
    Object.assign(food, { type: 'boulder', unmodeledState: { corpsenm: 1 } });
    await assert.rejects(importLivesnap(bad), /boulder push flag/);
}

console.log('All 12 Phase II spec-audit regression checks passed.');
