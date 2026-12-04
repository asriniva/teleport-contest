import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSession } from '../phase2-adapter.mjs';

const { segments } = JSON.parse(readFileSync(new URL('../phase2/example/session.json', import.meta.url)));
for (const wand of ['teleportation', 'cancellation']) {
    const { session } = await createSession(segments[0].config);
    try {
        let observation;
        for (const key of ` \x17blessed ring of invisibility\nPel \x17wand of ${wand}\nlE- hello\nE`)
            observation = await session.step(key);
        assert.equal(observation.screen.cells[6][4].ch, '`');
        for (const key of 'f  bye') {
            observation = await session.step(key);
            assert.equal(observation.screen.cells[6][4].ch, '·');
        }
    } finally {
        await session.close();
    }
}
console.log('Floor engraving clears at the disappearance prompt for both wands.');
