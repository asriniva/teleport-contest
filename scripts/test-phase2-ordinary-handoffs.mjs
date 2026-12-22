// Compare real ordinary-game handoffs to independent C recorder episodes.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { importLivesnap } from '../phase2-adapter.mjs';
import { prepareRecorderLaunch, recorderKey } from '../js/standalone-recorder-adapter.js';
import { phase2RecordingProfile } from '../js/recording-profile.js';
import { decodeFrame } from '../js/phase2-observation.js';
import { canonicalRng } from './phase2-recorder-rng.mjs';
import { enableLevelCapture, exportLivesnap } from '../js/nethack/livesnap-export.js';
import { DEFAULT_RECORDING_EPOCH } from '../js/wasm-replay-support.js';

async function compare(filename, boundary, end, check, recording) {
    const path = recording ?? new URL('../sessions/' + filename + '.session.json', import.meta.url);
    const [episode] = JSON.parse(await readFile(path)).segments;
    const config = {seed:episode.seed, datetime:episode.datetime, tzOffset:240, nethackrc:episode.nethackrc};
    const launch = await prepareRecorderLaunch(config, phase2RecordingProfile(config), DEFAULT_RECORDING_EPOCH);
    const exhausted = {};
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
    const {session, observation} = await importLivesnap(record);
    try {
        assert.deepEqual(observation.screen, screen);
        assert.deepEqual(observation.rng, []);
        check(record);
        check(await session.exportLivesnap());
        for (let i = boundary; i < end; i++) {
            const expected = episode.steps[i+1];
            const result = await session.step(episode.moves[i]);
            assert.deepEqual(result.screen, decodeFrame(expected));
            assert.deepEqual(result.animationFrames, (expected.animation_frames ?? []).map(decodeFrame));
            assert.deepEqual(result.rng, canonicalRng(expected.rng.join('\n')));
        }
        console.log(filename + ': matched ' + (end-boundary) + ' C input boundaries after import.');
    } finally {
        await session.close();
    }
}

const level = record => record.game.parts[record.game.manifest.currentLevel];
// The archived vault recording shows a different More prompt on its last key.
// Supply a freshly recorded Phase II C episode to check that last key as well.
await compare('seed0012-monk-vault-escort', 276, process.argv[2] ? 307 : 306, record => {
    const guard = Object.values(level(record).entities.monsters).find(m => m.extra.vaultGuard);
    const escort = guard.extra.vaultGuard;
    assert.equal(escort.parentMonster, guard.id);
    assert.equal(escort.constructedLength, 1);
    assert.deepEqual(escort.fakeCorridor, [{position:[71,13], state:{terrain:'vertical wall',wallMode:1}}]);
}, process.argv[2]);

await compare('seed0006-wizard-water-demon', 71, 80, record => {
    const flags = record.game.parts.global.gameplayFlags;
    assert.ok(flags.showExperience && flags.showTime);
});

await compare('seed0360-wizard-world-tour', 160, 168, record => {
    const {entities, ordering} = level(record);
    assert.deepEqual(ordering.worms, ['worm:1']);
    const worm = entities.worms['worm:1'];
    assert.deepEqual(worm.segments, [[6,17], [7,17]]);
    assert.equal(worm.nextGrowthMove, '0');
    const mon = entities.monsters[worm.monster.$ref.split('/').at(-1)];
    assert.equal(mon.wormState.wormId, worm.id);
});

await compare('seed0360-wizard-world-tour', 278, 291, record => {
    const {commandContext,time}=record.game.parts.global;
    assert.equal(commandContext.monsterAlignmentCacheMove,time.moves);
    assert.equal(commandContext.monsterAlignmentCacheSpecialLevel,'level:69');
});
