// Export a real game during the vault escort and compare a fresh reader to C.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { importLivesnap } from '../phase2-adapter.mjs';
import { prepareRecorderLaunch, recorderKey } from '../js/standalone-recorder-adapter.js';
import { phase2RecordingProfile } from '../js/recording-profile.js';
import { canonicalRng, decodeFrame } from '../js/phase2-observation.js';
import { enableLevelCapture, exportLivesnap } from '../js/nethack/livesnap-export.js';
import { DEFAULT_RECORDING_EPOCH } from '../js/wasm-replay-support.js';

const historical = new URL('../sessions/seed0012-monk-vault-escort.session.json', import.meta.url);
const [episode] = JSON.parse(await readFile(process.argv[2] ?? historical)).segments;
const config = { seed: episode.seed, datetime: episode.datetime, tzOffset: 240, nethackrc: episode.nethackrc };
const launch = await prepareRecorderLaunch(config, phase2RecordingProfile(config), DEFAULT_RECORDING_EPOCH);
const boundary = 276, exhausted = {};
let consumed = 0;
const {program, name} = launch(command => {
    if (consumed === boundary) {
        assert.ok(command);
        throw exhausted;
    }
    return recorderKey(episode.moves.charCodeAt(consumed++));
});
enableLevelCapture(program.environment);
try {
    program.run(['-u', name], {programName:'nethack'});
} catch (error) {
    if (error !== exhausted) throw error;
}
const screen = decodeFrame(program.terminal.frames.at(-1));
assert.deepEqual(screen, decodeFrame(episode.steps[boundary]));
const record = exportLivesnap(program, config, {inputSequence:boundary, screen});
const level = record.game.parts[record.game.manifest.currentLevel];
const guard = Object.values(level.entities.monsters).find(m => m.extra.vaultGuard);
const escort = guard.extra.vaultGuard;
assert.equal(escort.parentMonster, guard.id);
assert.equal(escort.constructedLength, 1);
assert.deepEqual(escort.fakeCorridor[0], {position:[71,13], state:{terrain:'vertical wall',wallMode:1}});
const {session, observation} = await importLivesnap(record);
try {
    assert.deepEqual(observation.screen, screen);
    assert.deepEqual(observation.rng, []);
    const restored = await session.exportLivesnap();
    assert.deepEqual(restored.game.parts[level.levelId].entities.monsters[guard.id].extra.vaultGuard, escort);
    // The archived Phase I recording shows an additional More on its final
    // screen. A fresh Phase II C recording can validate that last key as well.
    const end = process.argv[2] ? episode.moves.length : episode.moves.length - 1;
    for (let i = boundary; i < end; i++) {
        const expected = episode.steps[i + 1];
        const result = await session.step(episode.moves[i]);
        assert.deepEqual(result.screen, decodeFrame(expected));
        assert.deepEqual(result.animationFrames, (expected.animation_frames ?? []).map(decodeFrame));
        assert.deepEqual(result.rng, canonicalRng(expected.rng.join('\n')));
    }
    console.log('Matched the restored vault escort against ' + (end-boundary) + ' C input boundaries.');
} finally {
    await session.close();
}
