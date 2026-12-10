import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {importLivesnap} from '../phase2-adapter.mjs';

const fixture = JSON.parse(await readFile(new URL('../phase2/example/quendor.livesnap.json',import.meta.url)));
async function exercisePrize(artifact) {
    const save = structuredClone(fixture), mod = save.config.jsModules[0];
    if (!artifact) save.game.parts.global.hero.conduct.sokobanCheats = 4;
    const spec = {id:'quendor:jeweled_egg'};
    if (artifact) spec.artifact = 'quendor:egg_artifact';
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {',
        `export function install(api) {
        const get = api.state.get;
        api.state.get = key => {
            if (key === 'xyzzy_used' || key === 'mirror_complete') throw Error('Disclosure invoked module code');
            return get(key);
        };
        api.on('pickup', item => api.state.set('test_picked_up', item));
        api.on('hero_climb', async ({at}) => {
            if (${!artifact}) api.state.set('xyzzy_used', true);
            if (api.state.get('test_marked_oid')) {
                if (api.markPrize(api.hero().inventory[0].oid)) throw Error('Marked second prize');
            } else {
                const egg = await api.createObject(${JSON.stringify(spec)}${artifact?',at.x,at.y':''});
                if (api.markPrize(0) || !api.markPrize(egg.oid) || api.markPrize(egg.oid))
                    throw Error('Invalid marking result');
                api.state.set('test_marked_oid',egg.oid);
            }
            return false;
        });`);
    let {session} = await importLivesnap(save);
    const global = async () => (await session.exportLivesnap()).game.parts.global;
    try {
        let overview;
        for (const key of '#overview\n') overview = await session.step(key);
        assert.match(overview.screen.cells.map(r=>r.map(c=>c.ch).join('')).join('\n'), /Unsolved\./);
        while (overview.phase === 'prompt') overview = await session.step(' ');
        let attributes = await session.step('\x18');
        assert.match(attributes.screen.cells.map(r=>r.map(c=>c.ch).join('')).join('\n'), /You are in Quendor, on level 9\./);
        while (attributes.phase === 'prompt') attributes = await session.step(' ');
        await session.step('<');
        const handoff = await session.exportLivesnap();
        const tracking = handoff.game.parts.global.commandContext.achievementTracking;
        assert.equal(tracking.sokobanPrizeType,'mod:quendor:jeweled_egg');
        await session.close();
        ({session} = await importLivesnap(handoff));
        const restored = await global();
        assert.deepEqual(restored.commandContext.achievementTracking,tracking);
        assert.ok(!restored.hero.achievements.some(a=>a.achievement==='acquired the Sokoban prize'));
        if (!artifact) {
            await session.step('d');
            await session.step(restored.entities.objects[tracking.sokobanPrize].inventoryLetter);
        }
        await session.step(',');
        const after = await global();
        const picked = Object.values(after.extensions)[0].moduleState.quendor.test_picked_up;
        assert.equal(picked.oid, Number(tracking.sokobanPrize.split(':')[1]));
        assert.equal(picked.quantity, 1);
        assert.equal(picked.artifact, artifact ? 'quendor:egg_artifact' : null);
        assert.ok(!after.commandContext.achievementTracking.sokobanPrize);
        const log = h => h.history.gameLog.filter(row=>row.text==='acquired the jeweled egg of Quendor');
        assert.equal(log(after).length,1);
        assert.deepEqual(log(after)[0].attributes,['achievement','spoiler']);
        assert.equal(after.hero.achievements.filter(a=>a.achievement==='acquired the Sokoban prize').length,1);
        await session.step('<');
        if (!artifact) {
            await session.step('d');
            await session.step(after.entities.objects[tracking.sokobanPrize].inventoryLetter);
            await session.step(',');
            assert.deepEqual(log(await global()),log(after));
        }
        let page;
        for(const k of '#conduct\n') page=await session.step(k);
        const pages=[];
        while(page.phase==='prompt' && pages.length<10) {
            pages.push(page.screen.cells.map(row=>row.map(cell=>cell.ch).join('')).join('\n'));
            page=await session.step(' ');
        }
        const text = pages.join('\n');
        assert.match(text,/You have completed Quendor\./);
        assert.match(text,/You have entered Quendor\./);
        if (artifact) {
            assert.match(text,/You haven't violated any Quendor rules\./);
            assert.match(text,/You have been xyzzyless/);
        } else {
            assert.match(text,/You have violated the Quendor rules 4 times\./);
            assert.doesNotMatch(text,/xyzzyless/);
        }
    } finally {
        await session.close();
    }
}
await exercisePrize(true);
await exercisePrize(false);
console.log('Module branch prize, handoff, pickup, conduct and repeat pickup passed.');

// A known branch staircase lowers the article. The death and score printers
// use the destination's name verbatim, as they do for native dungeon names.
const namedBranch = structuredClone(fixture), module = namedBranch.config.jsModules[0];
module.files[module.entry] = module.files[module.entry].replace("displayName: 'Quendor'", "displayName: 'The Quiet Vault'");
const stairSave = structuredClone(namedBranch);
stairSave.game.parts.global.hero.position = [5,10];
const stairs = await importLivesnap(stairSave);
try {
    let page = await stairs.session.step('>');
    while (page.phase === 'prompt') page = await stairs.session.step(' ');
    page = await stairs.session.step(':');
    assert.match(page.screen.cells[0].map(c=>c.ch).join(''), /branch staircase up to the Quiet Vault here/);
} finally { await stairs.session.close(); }

namedBranch.config.nethackrc = namedBranch.config.nethackrc.replace('playmode:debug','playmode:normal');
namedBranch.game.parts.global.gameplayFlags.debugMode = false;
namedBranch.game.parts.global.hero.properties.petrification.intrinsic = '1';
const dying = await importLivesnap(namedBranch);
try {
    let page = await dying.session.step('h'), pages = [];
    for (let i = 0; i < 20; i++) {
        const text = page.screen.cells.map(r=>r.map(c=>c.ch).join('')).join('\n');
        pages.push(text);
        if (page.phase === 'terminal') break;
        page = await dying.session.step(/\[ynq?\]/.test(text) ? 'n' : ' ');
    }
    assert.equal(page.phase,'terminal');
    assert.match(pages.join('\n'), /You turned to stone in The Quiet Vault on dungeon level 9/);
    assert.match(pages.at(-1), /died in The Quiet Vault on\s+level 9/);
} finally { await dying.session.close(); }
console.log('Replacement branch names passed stair lookup, death and score display.');
