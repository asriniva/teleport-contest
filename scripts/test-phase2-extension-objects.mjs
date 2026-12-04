import assert from 'node:assert/strict';
import fs from 'node:fs';
import { importLivesnap } from '../phase2-adapter.mjs';
const saved=JSON.parse(fs.readFileSync('phase2/example/quendor.livesnap.json'));
const mod=saved.config.jsModules[0];mod.files[mod.entry]=mod.files[mod.entry].replace('export function install(api) {',`export function install(api) {
api.on('hero_climb', async ({at})=>{
 const spec={id:'quendor:jeweled_egg',artifact:'quendor:egg_artifact'};
 const egg=await api.createObject(spec,at.x,at.y);
 if(!egg)throw Error('First egg unavailable');
 if(!await api.setLock(egg.oid,'locked',false))throw Error('Lock not accepted');
 if(await api.createObject(spec,at.x,at.y)!==null)throw Error('Duplicate artifact');
 if(!await api.consume(egg.oid))throw Error('Already missing egg');
 if(await api.consume(egg.oid))throw Error('Consumed twice');
 const replacement=await api.createObject(spec);
 if(!replacement || replacement.oid===egg.oid || !api.hero().inventory.some(i=>i.oid===replacement.oid))throw Error('Reclaim failed');
 if(!await api.setLock(replacement.oid,'locked',true))throw Error('Carried lock failed');
 api.state.set('test_object_id',replacement.oid);
 return false;
});`);
const {session}=await importLivesnap(saved);
try {
    const observation = await session.step('<');
    assert.match(observation.screen.cells[0].map(cell => cell.ch).join(''), /the unlocked Jewel-Encrusted Egg\./);
    const result = await session.exportLivesnap();
    const egg = Object.values(result.game.parts.global.entities.objects)
        .find(row => row.artifact === 'mod:quendor:egg_artifact');
    assert.equal(egg.placement.kind, 'hero-inventory');
    assert.equal(egg.condition.locked, true);
    assert.equal(egg.knownLock, true);
    assert.equal(egg.nameSource, 'artifact');
} finally {
    session.close();
}
