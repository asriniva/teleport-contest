import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {importLivesnap} from '../phase2-adapter.mjs';

const fixture = JSON.parse(await readFile(new URL('../phase2/example/quendor.livesnap.json',import.meta.url)));
async function exercisePrize(artifact) {
    const save = structuredClone(fixture), mod = save.config.jsModules[0];
    const spec = {id:'quendor:jeweled_egg'};
    if (artifact) spec.artifact = 'quendor:egg_artifact';
    mod.files[mod.entry] = mod.files[mod.entry].replace('export function install(api) {',
        `export function install(api) {
        api.on('hero_climb', async ({at}) => {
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
        assert.match(pages.join('\n'),/You have completed Quendor\./);
    } finally {
        await session.close();
    }
}
await exercisePrize(true);
await exercisePrize(false);
console.log('Module branch prize, handoff, pickup, conduct and repeat pickup passed.');
