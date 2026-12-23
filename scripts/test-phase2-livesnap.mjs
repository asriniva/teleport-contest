import { documentChecks } from '../js/nethack/livesnap-validation.js';
import { validateLivesnap } from '../js/nethack/livesnap-import.js';
// Compare a freshly imported game against a running game across a real level change.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { transferSpells } from '../js/nethack/livesnap-hero.js';
import { defs, scalarFields, scalars } from '../js/nethack/livesnap-state.js';

// Native names follow the pinned v1 property order. A dash reserves a
// separately handled value. Variants share only their common fields.
function schemaFields(name, fields, numbers = true) {
    const {properties, oneOf} = defs[name];
    const names = fields.match(/\S+/g) ?? [], groups = {};
    let i = 0;
    for (const [key, spec] of Object.entries(properties ?? oneOf[0].properties)) {
        let mode;
        if (spec.type === 'boolean') mode = spec.default ? '!' : '?';
        else if (numbers && spec.type === 'integer') mode = '';
        else if (numbers && spec.$ref === '#/$defs/int64') mode = '$';
        else continue;
        if (oneOf && !oneOf.every(row => Object.hasOwn(row.properties,key))) continue;
        const native = names[i++];
        if (!native || native === '-') continue;
        const [field, owner = 'main'] = native.split('.').reverse();
        (groups[owner] ??= []).push(key + ':' + mode + field);
    }
    if (i !== names.length) throw Error('Review fields for ' + name);
    for (const owner in groups) groups[owner] = groups[owner].join(' ');
    return groups;
}
const flagFields = (name, fields) => schemaFields(name, fields, false);
const recordFields = (name, fields) => schemaFields(name, fields).main;
import { glyphRecord, glyphNumber } from '../js/nethack/livesnap-glyph.js';
import layouts from '../js/wasm/tu-layouts.json' with { type: 'json' };
import { createSession, importLivesnap } from '../phase2-adapter.mjs';

const load = async path => JSON.parse(await readFile(new URL('../phase2/example/'+path, import.meta.url)));
const example = await load('session.json');
const base = await load('base.livesnap.json');
// Validate the whole dungeon directory before startup, even for unvisited branches.
{
    const record=structuredClone(base), dungeon=record.game.parts.global.dungeon;
    const names=Object.keys(dungeon.dungeons).sort((a,b)=>dungeon.dungeons[a].ledgerStart-dungeon.dungeons[b].ledgerStart);
    dungeon.dungeons=Object.fromEntries(Object.entries(dungeon.dungeons).reverse());
    const branch=dungeon.dungeons['Fort Ludios'];
    for(const [key,value] of [['levelCount',33], ['entryLevelNumber',2], ['reachedLevelNumber',2],
        ['ledgerStart',branch.ledgerStart-1], ['depthStart',2147483648]]){
        const original=branch[key];
        branch[key]=value;
        assert.throws(()=>validateLivesnap(record),/dungeon bounds/);
        branch[key]=original;
    }
    assert.deepEqual(validateLivesnap(record).dungeonKeys,names);
}
// The ID alphabet is ASCII. The jingle schema counts Unicode code points.
{
    const global = structuredClone(base.game.parts.global);
    const {manifest, globalDocument} = documentChecks(global);
    const valid = gameId => manifest({...base.game.manifest, gameId});
    assert.equal(valid(''), false);
    assert.equal(valid('x'.repeat(255)), true);
    assert.equal(valid('x'.repeat(256)), false);
    global.commandContext.jingle = '😀'.repeat(4) + '\ud800';
    assert.equal(globalDocument(global), true);
    global.commandContext.jingle += 'a';
    assert.equal(globalDocument(global), false);
}
// Validate the actual tty capacity and C flag widths before starting a game.
{
    const record=structuredClone(base), global=record.game.parts.global;
    const flags=global.gameplayFlags, {globalDocument}=documentChecks(global);
    for(const [keys,min,max,encode] of [
        [['messageHistoryLimit'],20,layouts.wintty.MAX_MSG_HISTORY,Number],
        [['pileLimit','scoreListAround','scoreListTop'],-2147483648,2147483647,Number],
        [['autoUnlockActions','versionComponents','paranoidConfirmations'],0,4294967295,String]
    ]) for(const key of keys) {
        const original=flags[key];
        for(const value of [min,max,min-1,max+1]){
            flags[key]=encode(value);
            assert.equal(globalDocument(global),value>=min && value<=max,key+' '+value);
        }
        flags[key]=original;
    }
    flags.messageHistoryLimit=layouts.wintty.MAX_MSG_HISTORY+1;
    assert.throws(()=>validateLivesnap(record),/schema for global/);
}
// Message turns are nullable signed longs. The timer sequence is unsigned.
{
    const record = structuredClone(base);
    const {identity,history} = record.game.parts.global;
    identity.nextTimer = '18446744073709551615';
    const message = history.messages[0];
    for (const move of [null, '-9223372036854775808', '9223372036854775807']) {
        message.move = move;
        validateLivesnap(record);
    }
    for (const move of ['9223372036854775808', '-9223372036854775809']) {
        for (const [owner,key] of [[record.game.parts.global.hero,'sleepStartMove'],
            [record.game.parts.global.commandContext.digging,'lastDigMove']]) {
            const old = owner[key];
            owner[key] = move;
            assert.throws(() => validateLivesnap(record), new RegExp(key+' outside native range'));
            owner[key] = old;
        }
        message.move = move;
        assert.throws(() => validateLivesnap(record), /turn counter outside native range/);
    }
}
// Native snake_case, explicit exceptions and both flag defaults share one mapping.
{
    const fields = 'pileLimit ?hasShop !menuOverlay autoDig:?autodig';
    const native = {pile_limit:5, has_shop:1, menu_overlay:0, autodig:1}, saved = {};
    scalars(native, saved, fields, false);
    assert.deepEqual(saved, {pileLimit:5, hasShop:true, menuOverlay:false, autoDig:true});
    scalars(native, {pileLimit:8}, fields, true);
    assert.deepEqual(native, {pile_limit:8, has_shop:0, menu_overlay:1, autodig:0});
    const explicit = {pileLimit:0};
    scalars(explicit, saved, 'pileLimit:pileLimit', true);
    assert.equal(explicit.pileLimit, 5);
}
// Exercise the entire remembered and drawn glyph vocabulary, including
// all eight swallowed views for every species. Zap and explosion frames
// are transient and have no descriptor in the portable schema.
{
    const {detect, glyphs} = layouts;
    const reverse = row => Object.fromEntries(Object.entries(row).reverse());
    assert.equal(glyphNumber(glyphRecord(-1)), detect.GLYPH_UNEXPLORED_OFF);
    for (let i = 0; i <= detect.GLYPH_NOTHING_OFF; i++) {
        if ((i >= glyphs.GLYPH_ZAP_OFF && i < detect.GLYPH_CMAP_C_OFF) ||
            (i >= glyphs.GLYPH_EXPLODE_OFF && i < detect.GLYPH_WARNING_OFF)) {
            assert.throws(() => glyphRecord(i), /Unrepresentable remembered glyph/);
            continue;
        }
        const record = reverse(glyphRecord(i));
        if (record.kind === 'terrain') {
            record.wallSet ??= null;
            record.altarAlignment ??= null;
        } else if (record.kind === 'object') {
            record.pileTop ??= false;
            record.detail = reverse(record.detail);
        }
        assert.equal(glyphNumber(record), i);
    }
}
// The native flag lists follow the bundled schema, never the order of keys
// in a player's save. Pin that correspondence even if the kit is reordered.
{
    const expected = {
        mapWindowPresentation: '?highlightPets ?highlightObjectPiles ?useLocationMenus ?skipSimilarTerrain',
        displayOptionsPresentation: `!useColor !useInverse !customColors !customSymbols ?hitPointBar ?persistentInventory
            !menuOverlay ?useMenuColor ?topScoresWindow`,
        levelFlags: `?hasShop ?hasVault ?hasZoo ?hasCourt ?hasMorgue ?hasBeehive ?hasBarracks ?hasTemple ?hasSwamp
            ?noTeleport ?hardFloor ?noMagicMapping ?heroMemory ?shortSightedMonsters ?graveyard
            ?sokobanRules ?maze ?cavernous ?arboreal ?hasTown ?wizardBones ?corridorMaze
            ?randomMonsterGeneration ?deathDrops ?noAutoSearch ?fumaroles ?stormy`,
        levelMemoryFlags: `?notReachable ?forgotten ?knownBones ?oracle ?sokobanSolved ?bigRoom ?castle ?castleTuneKnown
            ?valley ?sanctum ?ludios ?rogueLevel ?questSummons ?questing ?vibratingSquare`,
        monsterStatuses: `?female ?invisible ?invisibilityBlocked ?intrinsicallyInvisible ?cancelled ?buried ?undetected
            ?canSee ?revived ?cloned ?vengeful ?fleeing ?sleeping ?stunned ?canMove ?confused ?peaceful
            ?trapped ?leashed ?shopkeeper ?minion ?vaultGuard ?priest ?wizard ?temporarilyLit ?everSeen
            ?currentlySpotted ?wandExperienced ?generatedWithLevel`,
        questState: `?firstHomeReached ?metLeader ?leaderAngry ?questAssigned ?leaderKilled ?firstLocateReached
            ?metIntermediary ?finalQuestAssigned ?metNemesis ?nemesisKilled ?fightingNemesis
            ?cheatingDetected ?touchedArtifact ?offeredArtifact ?receivedThanks ?leaderDead`,
        heroEventState: `?minorOracle ?majorOracle ?readTribute ?questCalled ?questExpelled ?questCompleted
            ?openedCastleDrawbridge ?invoked ?enteredGehennom ?demigod ?vibratingSquare ?ascended
            ?amuletWish`,
    };
    for (const [name, layout] of Object.entries(expected)) {
        const flags = layout.split(/\s+/);
        const fields = flags.map((_,i) => 'field'+i);
        const mapping = flagFields(name,fields.join(' '));
        assert.deepEqual(scalarFields(mapping.main).map(([key,field,mode]) => [mode+key,field]),
            flags.map((key,i) => [key,fields[i]]), name);
    }
}
// Include only shared scalar fields of object and monster variants. The
// pinned columns distinguish decimal strings, numbers and both flag defaults.
{
    const layouts = {
        gameplayFlags: `?acoustics ?autoDig ?autoQuiver ?autoOpen ?beginner ?mailEnabled ?bonesEnabled
            ?confirmTameAttack ?debugMode ?exploreMode ?helpEnabled ?tipsEnabled ?tutorialEnabled
            ?ignoreInterrupts ?insuranceCheckpoint ?constantInventoryLetters ?mentionDecor ?mentionWalls
            ?timedDelay ?pickupDropped ?pickup ?pickupStolen ?pickupThrown ?pushOldWeapon ?quickFarsight
            ?restOnSpace ?safePet ?safeWait ?armorStatus ?darkRoom ?goldUsesUnknownClass ?implicitUncursed
            ?litCorridor ?showOwnScores ?showExperience ?showScore ?showVersion ?silentBell ?sortInventory
            ?sparkleEffects ?standoutMore ?terrainStatus ?showTime ?tombstone ?verboseCombat ?weaponStatus
            ?showHeroAsRace ?travelCommandEnabled ?fruitCreated ?commandAssistance ?fireAssist
            ?autoDescribe ?accessibleMessages ?combineMetaEscape ?eightBitInput ?extendedCommandMenu
            ?inventorySelectionMenus ?locationCommandMenu ?queryMenus ?popupDialogs ?showDamageMessages
            ?showPriceQuotes ?announceMonsterSpots ?announceMonsterMovement ?announceMapChanges
            !statusUpdates $paranoidConfirmations $versionComponents $autoUnlockActions
            pileLimit scoreListTop scoreListAround messageHistoryLimit`,
        historyState: `messageRecallOffset ?oldestAtNextWrite ?whatDoesIntroShown ?versionInformationInitialized
            ?simpleOptionsHelpEnabled warningArtifactVisibleMonsterCount autoSelectHintWithoutConfirmationCount
            autoSelectHintWithConfirmationCount $returningWeaponMessageCooldownMove $elementalSiegeMessageCooldownMove
            $lastCannibalismCheckMove`,
        object: `$quantity weight $age $wornMask $propertiesMask nutritionRemaining timersAttached ?blessed
            ?cursed ?knownExact ?knownDescription ?knownBuc ?knownErosionProof ?knownContents
            ?knownLock ?knownTrap ?unpaid ?noCharge ?lit ?greased ?globby ?pickedUpPreviously
            ?ghostly`,
        monster: `hitPoints maximumHitPoints level alignmentValue movement $lastMove specialCooldown eatingTurns
            tameness fleeTurns blindTurns frozenTurns $strategy $trapKnowledge
            $intrinsicResistances $extrinsicResistances $observedHeroResistances $wornMask
            ?gearRecheckPending ?speciesLeftovers`,
        petExtra: `$lastDropMove lastDropDistance apport $lastWhistleMove $hungryAtMove abuse revivals
            maximumHpPenalty ?heroTriedToKill`,
        objectCondition: `primaryDamage secondaryDamage ?damageProof rechargeCount ?onIce ?locked ?broken ?hazardActive`,
        vaultGuardExtra: `restoreCursor constructedLength warningCount dropGoldDemandCount ?released $witnessFlags`,
        priestExtra: `cheapskateCount $lastIntoneMove $lastEnterMove $lastHostileMove $lastPeacefulMove`,
        shopkeeperExtra: `$robbed $credit $debit $loan ?following ?surcharge ?dismissKops ?occupancyRecheckPending
            breakSequence ?sequenceWasPeaceful visitCount`,
        hero: `?moved corridorTurnBias movementPoints mortality $moneyAtStart vaultTurns $sleepStartMove
            confuseMonsterCharges creamBlindnessTurns ?inWater ?canSenseUnsafeFood
            $lastCleansedMove ?buried ?undetected`,
        direction3: 'dx dy dz',
        heroHealth: 'current maximum peakMaximum',
        heroEnergy: 'current maximum peakMaximum',
        visionRanges: 'night xray unblindTelepathy',
        luckState: 'base carriedBonus',
        hungerState: 'nutrition',
        alignmentState: 'record abuse',
        heroEventState: `?minorOracle ?majorOracle ?readTribute ?questCalled ?questExpelled ?questCompleted
            castleTuneKnowledge ?openedCastleDrawbridge ?invoked ?enteredGehennom handOfElbereth
            ?demigod ?vibratingSquare ?ascended ?amuletWish`,
        uniquePossessions: '?amulet ?bell ?book ?candelabrum ?questArtifact',
        heroPolymorph: 'currentHp maximumHp remainingTurns',
        skillState: 'slots advances ?twoWeaponing',
        heroTrapState: 'remainingTurns',
        ridingState: 'gallopTurns $totalRidingTurns',
        swallowState: '?active swallowedTurns',
        punishmentState: 'feltMask',
        heroExperience: `currentLevel highestRecoverableLevel highestLevelEver $experiencePoints $scoreExperience`,
        combatBonuses: `toHit damage armorClass spellProtection spellProtectionRemaining spellProtectionInterval`,
        prayerState: `godAnger artifactGifts blessing blessingCooldown ?invulnerable demigodTurns`,
        roleplayState: `?blind ?nudist ?deaf ?pauper ?rerollEnabled bonesFilesLoaded rerollsUsed`,
        conductState: `animalFood animalProduct food gnostic weaponHits kills literate objectPolymorphs
            selfPolymorphs wishes artifactWishes historicElbereth sokobanCheats petsObtained
            reserved1 reserved2 reserved3 reserved4`,
        levelMemoryFeatures: `fountains sinks altars thrones graves trees water lava ice shops temples`,
        room: `?lit ?needsFilling ?needsJoining firstDoorIndex doorCount ?irregular roomNumberIndex`,
        engraving: `$completionMove ?guardsObjects ?wipeproof ?read ?revealed`,
        commandContextState: `wizardCount mysteriousForceCounter randomizedEscapeIntroducer warningLevel
            $nextAttributeCheckMove $nextClairvoyanceMove $lastSnickersneeMove
            $lastStethoscopeMove makeObjectTrapWarningCount $tipsShown
            $lastBoulderPushMessageMove $lastMonsterCombatNoiseMove
            ?lastMonsterCombatNoiseWasFar $lastWarningWailMove
            $lastShopkeeperFollowMessageMove $lastShopkeeperPickComplaintMove
            ?deferredDecorPending $monsterAlignmentCacheMove inventoryLetterCursor
            unsafeWaitWarningCount unsafeSearchWarningCount ?lastMonsterCorpseDestroyed
            ?travel ?firstTravelStep ?forceFight ?suppressPickup ?madeAmulet ?monstersMoving
            ?heroMovesThisCycle ?movementInProgress ?objectBypassesPresent
            ?doorOpenedThisMonsterTurn ?resumeWish`,
        mealContext: `usedTurns requiredTurns nutritionPerTurnCode ?couldChoke ?fullWarningGiven ?eating
            ?resetAtTurnEnd`,
        tinContext: 'usedTurns requiredTurns',
        spellbookContext: 'remainingDelay',
        takeoffContext: '$remainingMask $currentMask remainingDelay ?cancelledPuttingOn',
        engravingContext: 'nextCharacterIndex actionCount',
        tributeContext: '?enabled ?bookStocked ?deathNoticed',
        lifeListsContext: '$seenUpClose $photographed',
        diggingContext: `effort $lastDigMove ?down ?chewing ?warned ?quiet`,
        levelFlags: `fountainCount sinkCount temperature $stasisUntilMove ?hasShop ?hasVault ?hasZoo ?hasCourt
            ?hasMorgue ?hasBeehive ?hasBarracks ?hasTemple ?hasSwamp ?noTeleport ?hardFloor
            ?noMagicMapping ?heroMemory ?shortSightedMonsters ?graveyard ?sokobanRules ?maze
            ?cavernous ?arboreal ?hasTown ?wizardBones ?corridorMaze ?randomMonsterGeneration
            ?deathDrops ?noAutoSearch ?fumaroles ?stormy`,
    };
    for (const [name, layout] of Object.entries(layouts)) {
        const columns = layout.split(/\s+/);
        const fields = columns.map((_, i) => 'slot' + i);
        const {main} = schemaFields(name, fields.join(' '));
        const row = {}, input = {}, restored = {};
        columns.forEach((column, i) => {
            const mode = column[0], key = column.replace(/^[?!$]/, '');
            input[fields[i]] = mode === '?' ? 1 : mode === '!' ? 0 : mode === '$' ? 9007199254740993n + BigInt(i) : i + 1;
            restored[fields[i]] = mode === '$' ? 0n : 0;
            row[key] = mode === '?' || mode === '!' ? mode === '?' : mode === '$' ? String(input[fields[i]]) : i + 1;
        });
        const saved = {};
        scalars(input, saved, main, false);
        assert.deepEqual(saved, row, name);
        scalars(restored, Object.fromEntries(Object.entries(saved).reverse()), main, true);
        assert.deepEqual(restored, input, name);
        assert.throws(() => schemaFields(name, fields.slice(1).join(' ')), /Review fields/);
    }
}
// Round-trip every enum value, including defaults, character codes and gaps in native numbering.
{
    const { $defs } = await load('../state/livesnap.schema.json');
    const groups = [
        ['global','gameplayFlags',['vanquishedSort','lootLetterStyle','discoverySort','lootSort',
            'menuInvertBehavior','previousMessageDisplay','pickupBurden','selectedPantheon','menuStyle','runDisplayMode']],
        ['global','commandContext',['lastReportedBurden','runMode']],
        ['global','history',['lastMessageKind','nextCleaverSweepDirection','pendingDelayedShapeChange']],
        ['presentation','displayOptions',['persistentInventoryMode','statusLines',
            'menuHeadingColor','menuHeadingAttribute','menuObjectSymbols','statusConditionSort']],
        ['presentation','mapWindow',['coordinateDisplay','locationFilter','petHighlightAttribute']]
    ];
    const choices = groups.flatMap(([part,group,keys]) => keys.map(key => {
        const suffix = part === 'presentation' ? 'Presentation' : ['commandContext','history'].includes(group) ? 'State' : '';
        const field = $defs[group + suffix].properties[key];
        return {part,group,key,values:field.enum ?? $defs[field.$ref.split('/').at(-1)].enum, fallback:field.default};
    }));
    // Exercise the inverted pickup bit and each native owner, including a default-true flag.
    for (const key of ['pickupDropped','autoQuiver','statusUpdates','accessibleMessages'])
        choices.push({part:'global', group:'gameplayFlags', key, values:[true,false],
            fallback:$defs.gameplayFlags.properties[key].default});
    for (let i = 0; i < Math.max(...choices.map(c => c.values.length)); i++) {
        const record = structuredClone(base);
        for (const {part,group,key,values} of choices)
            (record.game.parts[part][group] ??= {})[key] = values[i % values.length];
        const {session} = await importLivesnap(record);
        try {
            const {game} = await session.exportLivesnap();
            for (const {part,group,key,values,fallback} of choices)
                assert.equal(game.parts[part][group]?.[key] ?? fallback, values[i % values.length], key);
        } finally { await session.close(); }
    }
}
// Resolve each part against its own schema, even if the reference and document agree.
for (const corrupt of [
    ({manifest}) => manifest.profile = 'other',
    ({manifest}) => manifest.checkpoint.kind = 'prompt',
    ({manifest}) => manifest.ruleset.version = '0',
    ({parts}) => parts.global.schemaVersion = 2,
    ({parts}) => parts.presentation.schemaVersion = 2,
    ({parts}) => parts['level:1'].map.width = 79,
    ({parts}) => parts['level:1'].map.cellOrder = 'column-major',
    // Map cells are schema-checked before the entity reference walk.
    ({parts}) => parts['level:1'].map.memory.rememberedGlyph[0] = {kind:'unexplored',$ref:'#/entities/monsters/monster:14'},
    ({parts}) => parts['level:1'].map.memory.rememberedGlyph[0] = {kind:'unexplored',extensions:{}},
    ({parts}) => delete parts.global.hero.properties['acid resistance'],
    ({parts}) => parts.global.hero.properties.unknown = parts.global.hero.properties.adornment,
    ({parts}) => {
        const props = parts.global.hero.properties;
        props.unknown = props.adornment;
        delete props.adornment;
    },
    ({parts}) => delete parts.global.hero.skills.skills.axe,
    ({parts}) => delete parts.global.progress.monsterVitality[Object.keys(parts.global.progress.monsterVitality)[0]],
    ({parts}) => parts.global.knowledge.eggKnowledge['unknown species'] = true,
    ({manifest,parts}) => manifest.global.format = parts.global.format = 'other',
    ({manifest}) => manifest.levels[0].part.format = 'other',
]) {
    const record = structuredClone(base);
    corrupt(record.game);
    await assert.rejects(importLivesnap(record), /Invalid Livesnap/);
}
// JSON record equality for uniqueItems ignores property insertion order.
for (const [key,row] of [
    ['primarySymbolOverrides',{symbol:'S_room',codePoint:37}],
    ['rogueCustomGlyphOverrides',{symbolSet:'foo',glyph:'g_room',codePoint:123,color:'red'}],
]) {
    const record = structuredClone(base);
    record.game.parts.presentation.displayOptions[key] = [row,Object.fromEntries(Object.entries(row).reverse())];
    await assert.rejects(importLivesnap(record), /Invalid Livesnap schema/);
}
// Monster and pet goals can be off-map, but must fit the native coordinate fields.
{
    const record=structuredClone(base);
    const pet=save=>Object.values(save.game.parts['level:1'].entities.monsters).find(m=>m.extra.pet);
    const m=pet(record);
    for(const point of [m.goal,m.track[0],m.believedHeroPosition,m.extra.pet.previousGoal]){
        point[0]=65537;
        await assert.rejects(importLivesnap(record), /outside native range/);
        point[0]=-32768;
        point[1]=32767;
    }
    const {session}=await importLivesnap(record);
    try { assert.deepEqual(pet(await session.exportLivesnap()),m); }
    finally { await session.close(); }
    const last=m.track.pop();
    await assert.rejects(importLivesnap(record), /monster track length/);
    m.track.push(last);
    m.placement='following';
    await assert.rejects(importLivesnap(record), /Invalid monster owner/);
    m.placement='floor';
    m.track.push([0,0]);
    await assert.rejects(importLivesnap(record), /monster track length/);
}
// A partially filled imported trail can wrap before it fills the ring.
{
    const record = structuredClone(base);
    const track = record.game.parts['level:1'].heroTrack;
    track.count = 3;
    track.nextIndex = 1;
    track.slots = Array.from({length:track.capacity}, () => [0,0]);
    track.slots[98] = [6,7];
    track.slots[99] = [5,7];
    track.slots[0] = [4,7];
    const {session} = await importLivesnap(record);
    try {
        for (const keys of ['\x162\n','\x161\n','\x1a','#redo\n']) {
            for (const key of keys) await session.step(key);
            const saved = await session.exportLivesnap();
            assert.deepEqual(saved.game.parts['level:1'].heroTrack, track);
        }
    } finally { await session.close(); }
}
// A magic trap can clear FROMFORM while the hero remains a stalker.
{
    const {session} = await createSession({
        seed:17, datetime:'20260115120000', tzOffset:0,
        nethackrc:'OPTIONS=name:Explorer,role:Valkyrie,race:human,gender:female,align:neutral\nOPTIONS=playmode:debug,!tutorial,!autopickup,pettype:none,!tips,!verbose\n'
    });
    let resumed;
    try {
        let step;
        for (const key of ' #polyself\nstalker\nl\x17magic trap\n#sit\n') step = await session.step(key);
        assert.equal(step.phase, 'command');
        assert.match(step.screen.cells[0].map(cell=>cell.ch).join(''), /a little more obvious/);
        const saved = await session.exportLivesnap();
        assert.equal(saved.game.parts.global.hero.properties.invisibility.intrinsic, '0');
        resumed = (await importLivesnap(saved)).session;
        assert.deepEqual(await resumed.exportLivesnap(), saved);
        assert.deepEqual(await resumed.step('s'), await session.step('s'));
        await resumed.step('\x1a');
        assert.deepEqual(await resumed.exportLivesnap(), saved);
    } finally { await session.close(); await resumed?.close(); }
}
// Equipping protection after turning into a vampire retains the original shape.
{
    const {session} = await importLivesnap(base);
    let resumed;
    try {
        for (const key of '\x17uncursed ring of protection from shape changers\n#polyself\nvampire\nPel')
            await session.step(key);
        const worn = await session.exportLivesnap();
        assert.equal(worn.game.parts.global.hero.polymorph.chameleonBaseSpecies, 'vampire');
        assert.ok(worn.game.parts.global.hero.equipment.leftRing);
        resumed = (await importLivesnap(worn)).session;
        assert.deepEqual(await resumed.exportLivesnap(), worn);
        let step;
        for (const key of 'R#monster\n') {
            step = await session.step(key);
            assert.deepEqual(await resumed.step(key), step);
        }
        for (let i = 0; i < 10 && step.phase === 'prompt'; i++) {
            step = await session.step(' ');
            assert.deepEqual(await resumed.step(' '), step);
        }
        const changed = await session.exportLivesnap();
        assert.notEqual(changed.game.parts.global.hero.polymorph.currentSpecies, 'vampire');
        const copy = await importLivesnap(changed);
        try { assert.deepEqual(await copy.session.exportLivesnap(), changed); }
        finally { await copy.session.close(); }
        for (const key of '2\x1a') await resumed.step(key);
        assert.deepEqual(await resumed.exportLivesnap(), worn);
        for (const key of '#redo 2\n') await resumed.step(key);
        assert.deepEqual(await resumed.exportLivesnap(), changed);
    } finally { await session.close(); await resumed?.close(); }
}
// Property-less rings share slot zero, which is absent from the portable property table.
{
    const {session} = await importLivesnap(base);
    let resumed;
    try {
        for (const key of '\x17uncursed ring of gain strength\nPel\x17uncursed ring of increase accuracy\nPf')
            await session.step(key);
        const worn = await session.exportLivesnap();
        const {leftRing, rightRing} = worn.game.parts.global.hero.equipment;
        assert.ok(leftRing && rightRing);
        resumed = (await importLivesnap(worn)).session;
        for (const key of 'ReR') assert.deepEqual(await resumed.step(key), await session.step(key));
        const removed = await session.exportLivesnap();
        assert.equal(removed.game.parts.global.hero.equipment.rightRing, undefined);
        assert.deepEqual(await resumed.exportLivesnap(), removed);
        for (const key of '2\x1a') await resumed.step(key);
        assert.deepEqual(await resumed.exportLivesnap(), worn);
        for (const key of '#redo 2\n') await resumed.step(key);
        assert.deepEqual(await resumed.exportLivesnap(), removed);
    } finally { await session.close(); await resumed?.close(); }
}
// Escape at the inventory prompt leaves Ctrl-A available on the next text page.
{
    const {session} = await importLivesnap(base);
    let resumed;
    try {
        await session.step('i');
        await session.step('\x1b');
        resumed = (await importLivesnap(await session.exportLivesnap())).session;
        let page;
        for (const key of '?n\x01') {
            page = await resumed.step(key);
            assert.deepEqual(page, await session.step(key));
        }
        assert.match(page.screen.cells[0].map(cell => cell.ch).join(''), /^deprive anyone else/);
    } finally { await session.close(); await resumed?.close(); }
}
for (const [datetime, birth, tzOffset=240] of [
    ['19691231195959','1969-12-31T23:59:59Z'], ['19691231200000','1970-01-01T00:00:00Z'],
    ['20260101010000','2025-12-31T19:15:00Z',-345]
]) {
    const {session, observation} = await createSession({...example.segments[0].config, datetime, tzOffset});
    try {
        let start = observation;
        while (start.phase === 'prompt') start = await session.step(' ');
        const saved = await session.exportLivesnap();
        assert.equal(saved.game.parts.global.time.birthDatetime, birth);
        const copy = await importLivesnap(saved);
        try {
            assert.deepEqual(await copy.session.step('s'), await session.step('s'));
            await copy.session.step('\x1a');
            assert.deepEqual(await copy.session.exportLivesnap(), saved);
        } finally { await copy.session.close(); }
    } finally { await session.close(); }
}

// Own appearances have no redirection, even on slots with no named object.
for (const [table,key] of [['objectDefinitions','Amulet of Yendor'],['appearanceDefinitions','scroll appearance: EIRIS SAZUN IDISI']]) {
    const record = structuredClone(base);
    const entry = record.game.parts.global.staticOverlays[table][key];
    assert.equal(entry.descriptionSource, undefined);
    entry.descriptionSource = key;
    await assert.rejects(importLivesnap(record), /Invalid Livesnap appearance/);
    entry.descriptionSource = null;
    const {session} = await importLivesnap(record);
    try {
        assert.deepEqual((await session.exportLivesnap()).game.parts.global.staticOverlays[table][key], base.game.parts.global.staticOverlays[table][key]);
    } finally { await session.close(); }
}
for (const [table,key,phrase] of [
    ['objectDefinitions','aklys','silver bell'],
    ['appearanceDefinitions','scroll appearance: ABRA KA DABRA','thonged club'],
]) {
    const record = structuredClone(base);
    record.game.parts.global.staticOverlays[table][key].unidentifiedDescription = phrase;
    await assert.rejects(importLivesnap(record), /Invalid Livesnap appearance/);
}
{
    const record = structuredClone(base);
    const parts = [record.game.parts.global, record.game.parts[record.game.manifest.currentLevel]];
    for (const part of parts) {
        part.ruleset.revision = 'different';
        await assert.rejects(importLivesnap(record), /ruleset mismatch/);
        delete part.ruleset.revision;
    }
    for (const document of [record.game.manifest, ...parts]) {
        document.ruleset.tableDigests = {};
        const {session} = await importLivesnap(record);
        await session.close();
        delete document.ruleset.tableDigests;
    }
    record.game.manifest.ruleset.tableDigests = {objects:'abc', monsters:'def'};
    for (const part of parts) part.ruleset.tableDigests = {monsters:'def', objects:'abc'};
    const {session} = await importLivesnap(record);
    const exported = (await session.exportLivesnap()).game;
    for (const part of [exported.manifest, exported.parts.global, exported.parts[exported.manifest.currentLevel]])
        assert.deepEqual(part.ruleset, record.game.manifest.ruleset);
    await session.close();
    parts[1].ruleset.tableDigests.objects = 'xyz';
    await assert.rejects(importLivesnap(record), /ruleset mismatch/);
}
{
    const record = structuredClone(base);
    record.game.parts[record.game.manifest.currentLevel].lastActiveMove = String(BigInt(record.game.parts.global.time.moves) + 1n);
    await assert.rejects(importLivesnap(record), /current level last active move/);
}
{
    const record = structuredClone(base);
    const memory = record.game.parts['level:1'].map.memory;
    for (const explicit of [false,true]) {
        if (explicit) memory.rememberedGlyph = Array.from({length:1680},()=>({kind:'unexplored'}));
        else delete memory.rememberedGlyph;
        const {session} = await importLivesnap(record);
        try {
            const saved = (await session.exportLivesnap()).game.parts['level:1'].map.memory;
            assert.equal(saved.rememberedGlyph, undefined);
            assert.deepEqual(saved.lastSeenTerrain, memory.lastSeenTerrain);
        } finally { await session.close(); }
    }
}
{
    const record = structuredClone(base);
    const glyphs = record.game.parts['level:1'].map.memory.rememberedGlyph;
    const gold = {kind:'object', detail:{kind:'object', object:'gold piece'}};
    glyphs.splice(0, 5, {kind:'unexplored'}, {kind:'nothing'}, {kind:'unexplored'}, gold, structuredClone(gold));
    const {session} = await importLivesnap(record);
    try {
        const saved = (await session.exportLivesnap()).game.parts['level:1'].map.memory.rememberedGlyph;
        assert.deepEqual(saved, glyphs);
        assert.notEqual(glyphs[0],glyphs[2]);
        assert.ok(!Object.isFrozen(glyphs[0]));
        await session.step('s');
        await session.step('\x1a');
        assert.deepEqual((await session.exportLivesnap()).game.parts['level:1'].map.memory.rememberedGlyph, glyphs);
        saved[0].kind = 'nothing';
        assert.equal(saved[2].kind, 'unexplored');
        saved[3].detail.object = 'cream pie';
        assert.deepEqual(saved[4], gold);
        assert.deepEqual((await session.exportLivesnap()).game.parts['level:1'].map.memory.rememberedGlyph, glyphs);
    } finally { await session.close(); }
}
{
    const log = base.game.parts.global.history.gameLog;
    const entry = {move:log[0].move, text:'An unflagged entry'};
    for (const variant of [entry, {...entry, attributes:[]}]) {
        const record = structuredClone(base);
        record.game.parts.global.history.gameLog.push(variant);
        const {session} = await importLivesnap(record);
        try {
            const saved = await session.exportLivesnap();
            assert.deepEqual(saved.game.parts.global.history.gameLog, [...log, entry]);
        } finally { await session.close(); }
    }
    // The log uses all sixteen low bits. Warning masks use sparse monster traits.
    {
        const record = structuredClone(base);
        const {gameLogAttribute, migrationTrait} = (await load('../state/nethack-5.0.0.json')).enums;
        const target = record.game.parts.global.commandContext.warningTarget;
        target.objectTraits = migrationTrait.map(t => t.key);
        target.polymorphedTraits = ['undead', 'giant'];
        const event = {...entry, attributes:gameLogAttribute.map(t => t.key)};
        const invalid = structuredClone(record);
        invalid.game.parts.global.history.gameLog.push({...entry, attributes:['debug','wish']});
        await assert.rejects(importLivesnap(invalid), /game log attributes/);
        record.game.parts.global.history.gameLog.push(event);
        const {session} = await importLivesnap(record);
        try {
            for (const key of 's\x1a') await session.step(key);
            const {history, commandContext} = (await session.exportLivesnap()).game.parts.global;
            assert.deepEqual(history.gameLog.at(-1), event);
            assert.deepEqual(commandContext.warningTarget, target);
        } finally { await session.close(); }
    }
    // This fits the save budget but exceeds the engine's argument limit for splice.
    const record = structuredClone(base);
    const entries = record.game.parts.global.history.gameLog =
        Array.from({length:135000}, (_,i) => ({...entry,text:String(i)}));
    const {session} = await importLivesnap(record);
    try {
        for (const key of 's\x1a') assert.equal((await session.step(key)).phase,'command');
        const saved = await session.exportLivesnap();
        assert.deepEqual(saved.game.parts.global.history.gameLog,entries);
    } finally { await session.close(); }
}
{
    const id = 'probe', entry = 'index.mjs';
    const files = {'module.json':JSON.stringify({id,entry,name:'Probe',version:1,description:'',defaultEnabled:true}),
        [entry]:`export const content = {namespace:'probe',objects:[
            {id:'probe:boulder',like:'boulder',name:'probe boulder'},
            {id:'probe:fruit',like:'slime mold',name:'probe fruit'},
            {id:'probe:leash',like:'leash',name:'probe leash'},
            {id:'probe:corpse',like:'corpse',name:'probe corpse'}]};
            export function install(api) {
                api.on('cmd_before', async () => {
                    for (const {id} of content.objects) await api.createObject({id},12,12);
                });
            }`};
    const plain={...files,[entry]:`export const content={namespace:'probe',
        objects:[{id:'probe:leash',like:'leash',name:'probe leash'}]};
        export function install() {}`};
    const game=await createSession({...base.config,jsModules:[{id,entry,files:plain}],
        nethackrc:base.config.nethackrc+'\nOPTIONS=mods:probe\n'});
    try {
        let obs=game.observation;
        for(let i=0;i<12 && obs.phase==='prompt';i++)obs=await game.session.step(' ');
        await advance(game.session,'\x162\n.....');
        await checkCachedLeash(await game.session.exportLivesnap(),'mod:probe:leash');
    } finally {await game.session.close();}
    const start = await createSession({...base.config,jsModules:[{id,entry,files}],
        nethackrc:base.config.nethackrc+'\nOPTIONS=mods:probe\n'});
    let save;
    try {
        let obs = start.observation;
        for (let i=0; i<12 && obs.phase==='prompt'; i++) obs = await start.session.step(' ');
        const before = await start.session.exportLivesnap();
        await start.session.step('s');
        save = await start.session.exportLivesnap();
        await start.session.step('\x1a');
        assert.deepEqual(await start.session.exportLivesnap(),before);
        for (const key of '#redo\n') await start.session.step(key);
        assert.deepEqual(await start.session.exportLivesnap(),save);
    } finally { await start.session.close(); }
    const objects = Object.values(save.game.parts['level:1'].entities.objects);
    // A module corpse is a valid object type and appearance, but the glyph kind stays 'corpse'.
    const badGlyph = structuredClone(save);
    badGlyph.game.parts['level:1'].map.memory.rememberedGlyph[0] = {
        kind:'object', detail:{kind:'mod:probe:corpse',species:'kitten'}
    };
    await assert.rejects(importLivesnap(badGlyph), /schema for level:1/);
    const residue = type => objects.find(o=>o.type==='mod:probe:'+type).unmodeledState;
    assert.equal(residue('boulder')?.corpsenm,undefined);
    assert.equal(residue('fruit').spe,0);
    for (const type of ['corpse','leash']) assert.equal(residue(type).corpsenm,-1);
    const global = save.game.parts.global;
    for (const appearance of [{kind:'object',value:'mod:probe:corpse',objectSpecies:'kitten'},
        {kind:'object',value:'mod:probe:fruit',fruit:global.staticOverlays.fruits[0].id}]) {
        global.hero.polymorph.appearance = appearance;
        const {session} = await importLivesnap(save);
        try {
            assert.deepEqual(await session.exportLivesnap(),save);
        } finally { await session.close(); }
    }
}
{
    const {session} = await createSession({seed:2026,datetime:'20260115120000',tzOffset:0,
        nethackrc:'OPTIONS=name:Explorer,role:Valkyrie,race:human,gender:female,align:neutral\n'
            +'OPTIONS=playmode:debug,!tutorial,!autopickup,suppress_alert:3.4.3,symset:DECgraphics,msg_window:combination,msghistory:20\n'});
    try {
        await session.step(' ');
        const copy = await importLivesnap(await session.exportLivesnap());
        try {
            let obs;
            for (const key of '\x17Excalibur\n   ') {
                obs = await session.step(key);
                assert.deepEqual(await copy.session.step(key),obs);
            }
            assert.equal(obs.phase,'command');
            assert.match(obs.screen.cells[0].map(c=>c.ch).join(''),/e - a long sword named Excalibur/);
        } finally { await copy.session.close(); }
    } finally { await session.close(); }
}
for (const [place,level] of [['Fort Ludios','level:20'],['Rogue','level:16']]) {
    const {session} = await importLivesnap(base);
    try {
        assert.equal((await advance(session,'\x16'+place+'\n ')).phase,'command');
        const arrived = await session.exportLivesnap();
        assert.equal(arrived.game.manifest.currentLevel,level);
        assert.ok(!arrived.game.manifest.requirements?.includes('org.nethack.terrain-placement'));
        await session.step('\x1a');
        assert.deepEqual(await session.exportLivesnap(),base);
        await advance(session,'#redo\n');
        assert.deepEqual(await session.exportLivesnap(),arrived);
    } finally { await session.close(); }
}
{
    const {session}=await createSession({seed:5068, datetime:'20260502120000', tzOffset:0,
        nethackrc:'OPTIONS=name:wizard,role:Wizard,race:human,gender:male,align:neutral,playmode:debug\n'
            +'OPTIONS=!autopickup,!legacy,!tutorial,symset:Enhanced1\nOPTIONS=disclose:-i -a -v -g -c -o\nOPTIONS=color\n'});
    const ns='org.nethack.tty-map';
    try {
        let last;
        for(const key of ' #optionsfull\n:statuslines\n\n3\n\x17blessed scroll of magic mapping\n   '
            +'\x17potion of hallucination\n   i  ro      \x12      qp ') last=await session.step(key);
        for(const keys of ['', ';    '+'j'.repeat(20)+'\x1bs']) {
            for(const key of keys) last=await session.step(key);
            const record=await session.exportLivesnap(), tty=record.game.parts.presentation.extensions[ns];
            assert.equal(tty.viewport.clipy,keys?1:0);
            assert.ok(tty.cells.length);
            const copy=await importLivesnap(record);
            try {
                assert.deepEqual(copy.observation.screen,last.screen);
                assert.deepEqual(await copy.session.exportLivesnap(),record);
            } finally { await copy.session.close(); }
            if (!keys) {
                // Return past both retained level runtimes and branch on the clipped UTF-8 map.
                for (const level of [2,3,4]) {
                    let arrival=await advance(session,'\x16'+level+'\n');
                    for(let n=0;n<20 && arrival.phase==='prompt';n++)arrival=await session.step(' ');
                    assert.equal(arrival.phase,'command');
                    assert.equal((await advance(session,'\x12'.repeat(19))).phase,'command');
                }
                assert.deepEqual(await advance(session,'60\x1a'),{...last,rng:[],animationFrames:[]});
                assert.deepEqual(await session.exportLivesnap(),record);
                const cell=tty.cells[0], p=record.game.parts.presentation;
                assert.deepEqual(last.screen.cells[cell.row][cell.col],{ch:'H',color:5,attr:0});
                p.messageWindow.currentMessages=[Array(cell.row+1).fill('X'.repeat(cell.col+1)).join('\n')];
                delete tty.cells;
                const covered=await importLivesnap(record);
                try {
                    assert.equal(covered.observation.screen.cells[cell.row][cell.col].ch,'X');
                    assert.equal((await covered.session.exportLivesnap()).game.parts.presentation.extensions[ns].cells,undefined);
                } finally { await covered.session.close(); }
            }
        }
    } finally { await session.close(); }
}
// The status line can still show coins the hero has lost.
{
    const record=structuredClone(base), name='org.nethack.tty-displayed-gold';
    const presentation=record.game.parts.presentation, inventory=record.game.parts.global.hero.inventory;
    assert.ok(inventory.every(id=>record.game.parts.global.entities.objects[id].type!=='gold piece'));
    (presentation.extensions??={})[name]={current:'36'};
    const power='org.nethack.tty-displayed-power';
    presentation.extensions[power]={current:1};
    const {session,observation}=await importLivesnap(record);
    const status=o=>o.screen.cells.slice(-2).map(row=>row.map(cell=>cell.ch).join('')).join('');
    try {
        assert.match(status(observation),/\$:36\b/);
        assert.match(status(observation),/Pw:1\(2\)/);
        const saved=await session.exportLivesnap();
        assert.deepEqual(saved.game.parts.global.hero.inventory,inventory);
        assert.deepEqual(saved.game.parts.global.hero.energy,record.game.parts.global.hero.energy);
        assert.deepEqual(saved.game.parts.presentation.extensions[power],{current:1});
        assert.deepEqual(saved.game.parts.presentation.extensions[name],{current:'36'});
        const redraw=await session.step('\x12');
        assert.match(status(redraw),/\$:0\b/);
        assert.match(status(redraw),/Pw:2\(2\)/);
        const fresh=await session.exportLivesnap();
        for(const key of [name,power])assert.equal(fresh.game.parts.presentation.extensions?.[key],undefined);
        assert.deepEqual(await session.step('\x1a'),observation);
        assert.deepEqual(await session.exportLivesnap(),saved);
        let redo;
        for(const key of '#redo\n')redo=await session.step(key);
        assert.deepEqual(redo,{...redraw,rng:[],animationFrames:[]});
        assert.deepEqual(await session.exportLivesnap(),fresh);
    } finally { await session.close(); }
    for (const current of ['0','-1','-0','036','+36','9223372036854775808',36]) {
        presentation.extensions[name]={current};
        await assert.rejects(importLivesnap(record),/Invalid Livesnap displayed gold/);
    }
}
// Dismissing the floor-object list leaves part of row zero on screen with an empty message window.
{
    const {session}=await createSession({...example.segments[0].config,seed:2026,
        nethackrc:'OPTIONS=name:Zora,role:Valkyrie,race:human,gender:female,align:neutral\n'
            +'OPTIONS=!tutorial,!legacy,pettype:none,playmode:debug,!verbose,!autopickup\n'});
    try {
        const before=await advance(session,'dbdd\x14   >. ');
        const saved=await session.exportLivesnap(), cap='org.nethack.tty-inactive-message-row';
        assert.equal(before.screen.cells[0].map(c=>c.ch).join('').trimEnd(),"Can't find dungeon feature '>");
        assert.equal(saved.game.parts.presentation.messageWindow.currentMessages,undefined);
        const copy=await importLivesnap(saved);
        try {
            assert.deepEqual(copy.observation.screen,before.screen);
            assert.deepEqual(await copy.session.exportLivesnap(),saved);
            for(const key of 's\x12')assert.deepEqual(await copy.session.step(key),await session.step(key));
            assert.equal((await copy.session.exportLivesnap()).game.parts.presentation.extensions?.[cap],undefined);
        } finally {await copy.session.close();}
    } finally {await session.close();}
}

// On an unclipped map, closing inventory can repaint the status over its last row.
{
    const config={seed:241301,datetime:'20000110090000',tzOffset:300,
        nethackrc:'OPTIONS=name:Cloud,role:Wizard,race:human,gender:male,align:neutral,playmode:debug,!legacy,!tutorial,!autopickup,symset:plain,statuslines:3\n'};
    const {session}=await createSession(config);
    try {
        const cleared=await advance(session,'  \x06   \x12');
        const row=o=>o.screen.cells[21].map(cell=>cell.ch).join('');
        assert.equal(row(cleared).trim(),'');
        const closed=await advance(session,'i\x1b');
        assert.match(row(closed),/Wizard the Evoker/);
        const save=await session.exportLivesnap(), copy=await importLivesnap(save);
        try {
            assert.deepEqual(copy.observation.screen,closed.screen);
            assert.deepEqual(await copy.session.exportLivesnap(),save);
            for(const key of ' \x12.')assert.deepEqual(await copy.session.step(key),await session.step(key));
        } finally {await copy.session.close();}
        save.config.nethackrc=config.nethackrc.replace('statuslines:3','statuslines:2');
        const alternate=await importLivesnap(save);
        try {
            assert.deepEqual(alternate.observation.screen,closed.screen);
            assert.equal((await alternate.session.exportLivesnap()).game.parts.presentation.extensions['org.nethack.tty-map']?.viewport,undefined);
        } finally {await alternate.session.close();}
        const cap='org.nethack.tty-overlapping-status-row';
        save.game.parts.presentation.extensions[cap].bytes.pop();
        await assert.rejects(()=>importLivesnap(save),/overlapping tty status row/);
    } finally {await session.close();}
}

// Stock records carry the number of status lines, but omit the map viewport.
{
    const ns='org.nethack.tty-map', setThree='#optionsfull\n:statuslines\n\n3\n';
    for(const [seed,lines,setup,origin] of [[14,3,' ',undefined],[14,2,' '+setThree,0],[5064,2,' '+setThree,0],
        [8,2,' \x17uncursed wand of digging\nzojj'+setThree,1]]) {
        const {session}=await createSession({seed,datetime:'20260502120000',tzOffset:0,
            nethackrc:'OPTIONS=name:wizard,role:Wizard,race:human,gender:male,align:neutral,playmode:debug\n'
                +'OPTIONS=!autopickup,!legacy,!tutorial,symset:DECgraphics\nOPTIONS=disclose:-i -a -v -g -c -o\n'
                +'OPTIONS=whatis_filter:view,statuslines:'+lines+'\n'});
        let resumed;
        try {
            let last;
            for(const key of setup) last=await session.step(key);
            const record=await session.exportLivesnap(), extensions=record.game.parts.presentation.extensions;
            assert.equal(extensions?.[ns]?.viewport.clipy,origin);
            if (extensions) {
                delete extensions[ns];
                if (!Object.keys(extensions).length) delete record.game.parts.presentation.extensions;
            }
            const reopened=await importLivesnap(record);
            resumed=reopened.session;
            assert.deepEqual(reopened.observation.screen,last.screen);
            assert.deepEqual((await resumed.exportLivesnap()).game.parts.presentation,record.game.parts.presentation);
            for(const key of ';    '+(origin===1?'k':'j').repeat(20)+'\x1b')
                assert.deepEqual(await resumed.step(key),await session.step(key));
            const scrolled=await resumed.exportLivesnap();
            assert.equal(scrolled.game.parts.presentation.extensions?.[ns]?.viewport.clipy,seed===5064?1:origin);
            if (seed===5064) {
                const copy=await importLivesnap(scrolled);
                try {
                    assert.deepEqual(await copy.session.exportLivesnap(),scrolled);
                    for (const key of ';    '+'k'.repeat(20)+'\x1b')
                        assert.deepEqual(await copy.session.step(key),await resumed.step(key));
                    const returned=await resumed.exportLivesnap();
                    assert.equal(returned.game.parts.presentation.extensions[ns].viewport.clipy,0);
                    assert.deepEqual(await copy.session.exportLivesnap(),returned);
                } finally { await copy.session.close(); }
            }
        } finally { await resumed?.close(); await session.close(); }
    }
}
{
    const record = structuredClone(base), level = record.game.parts['level:1'];
    const rectangle = {lowX:-32768,lowY:0,highX:65537,highY:20};
    level.exclusions = [{type:'teleport',rectangle}];
    await assert.rejects(importLivesnap(record), /rectangle coordinate outside native range/);
    rectangle.highX = 32767;
    const {session} = await importLivesnap(record);
    try { assert.deepEqual((await session.exportLivesnap()).game.parts['level:1'].exclusions, level.exclusions); }
    finally { await session.close(); }
}
{
    const record = structuredClone(base), flags = record.game.parts['level:1'].flags;
    for (const [key, invalid, valid] of [['fountainCount',256,255], ['sinkCount',256,255],
        ['temperature',128,127], ['temperature',-129,-128],
        ['stasisUntilMove','9223372036854775808','9223372036854775807'],
        ['stasisUntilMove','-9223372036854775809','-9223372036854775808']]) {
        flags[key] = invalid;
        await assert.rejects(importLivesnap(record), /level (flags outside native byte range|stasis deadline outside native range)/);
        flags[key] = valid;
        const {session} = await importLivesnap(record);
        try { assert.equal((await session.exportLivesnap()).game.parts['level:1'].flags[key], valid); }
        finally { await session.close(); }
    }
}
{
    const config = {seed:5101, datetime:'20260502120000', tzOffset:0,
        nethackrc:'OPTIONS=name:wizard,role:Wizard,race:human,gender:male,align:neutral\n'
            + 'OPTIONS=!autopickup,!legacy,!tutorial,symset:DECgraphics\n'
            + 'OPTIONS=disclose:-i -a -v -g -c -o\nOPTIONS=!tips\nBIND=t:toggle(time)\n'};
    for (const menu of ['', 'O\x1b', '#optionsfull\n\x1b', 'mO\x1b']) {
        const {session} = await createSession(config);
        let restored;
        try {
            for (const key of ' '+menu) await session.step(key);
            restored = (await importLivesnap(await session.exportLivesnap())).session;
            const expected = await session.step('t');
            assert.equal(expected.phase, menu ? 'command' : 'prompt');
            assert.deepEqual(await restored.step('t'), expected);
        } finally {
            await restored?.close();
            await session.close();
        }
    }
}
{
    const record = structuredClone(base), dungeon = record.game.parts.global.dungeon;
    for (const position of [[0,0],[65543,5],[7,21],[7,-1]]) {
        dungeon.invocationPosition = position;
        await assert.rejects(importLivesnap(record), /invocation position outside the map/);
    }
    for (const position of [null,[7,5]]) {
        dungeon.invocationPosition = position;
        const {session} = await importLivesnap(record);
        try { assert.deepEqual((await session.exportLivesnap()).game.parts.global.dungeon.invocationPosition ?? null,position); }
        finally { await session.close(); }
    }
}
for (const key of ['levelHpGains','levelEnergyGains']) {
    const record = structuredClone(base), xp = record.game.parts.global.hero.experience;
    xp[key].pop();
    await assert.rejects(importLivesnap(record),new RegExp(key+' length'));
    xp[key].push(0,1);
    await assert.rejects(importLivesnap(record),new RegExp(key+' length'));
}
{
    const record = structuredClone(base);
    record.game.parts.global.hero.previousPosition[0] += 65536;
    await assert.rejects(importLivesnap(record),/previousPosition outside native range/);
}
{
    const record = structuredClone(base), rooms = record.game.parts.global.hero.rooms;
    for (const ids of [['trap:2'],['room:01'],['room:125'],['room:253'],Array(5).fill('room:0')]) {
        rooms.leftShops = ids;
        await assert.rejects(importLivesnap(record),/room membership/);
    }
    rooms.leftShops = ['room:124','room:3','room:1','room:0'];
    const {session} = await importLivesnap(record);
    try { assert.deepEqual((await session.exportLivesnap()).game.parts.global.hero.rooms.leftShops,rooms.leftShops); }
    finally { await session.close(); }
}
{
    const record = structuredClone(base);
    const words = record.game.parts.global.rng.lua.results;
    words[255] = words[255] === '0000000000000000' ? '0000000000000001' : '0000000000000000';
    await assert.rejects(() => importLivesnap(record), /reserved Lua RNG stream/);
}
{
    const record = structuredClone(base), {progress, knowledge} = record.game.parts.global;
    for (const [row,key,value] of [[progress.monsterVitality.kitten,'born',256],
        [progress.quest,'goalVisits',8], [knowledge.levelOverview['level:1'].features,'fountains',4]]) {
        const original = row[key];
        row[key] = value;
        await assert.rejects(() => importLivesnap(record), new RegExp(key + ' outside native range'));
        row[key] = original;
    }
}
{
    const record = structuredClone(base), g = record.game.parts.global;
    const fruit = g.staticOverlays.fruits[0];
    for (const id of ['fruit:128', 'pear:13', 'fruit:01']) {
        fruit.id = id;
        await assert.rejects(importLivesnap(record), /fruit identity/);
    }
    fruit.id = g.commandContext.currentFruit;
    g.staticOverlays.fruits.push({...fruit});
    await assert.rejects(importLivesnap(record), /fruit identity/);
    delete g.staticOverlays.fruits;
    await assert.rejects(importLivesnap(record), /Unknown Livesnap fruit/);
    delete g.commandContext.currentFruit;
    const {session} = await importLivesnap(record);
    try { assert.deepEqual((await session.exportLivesnap()).game.parts.global.staticOverlays.fruits, []); }
    finally { await session.close(); }
}
for (const n of [-2147483649,2147483648]) {
    const record = structuredClone(base), context = record.game.parts.global.commandContext;
    context.lockAttempt = {usedTurns:1,successChance:n,method:{kind:'forcing',force:'blunt'}};
    await assert.rejects(importLivesnap(record), /successChance outside native range/);
    delete context.lockAttempt;
    context.makeObjectTrapWarningCount = n;
    await assert.rejects(importLivesnap(record), /makeObjectTrapWarningCount outside native range/);
}
{
    const record = structuredClone(base);
    record.game.parts.global.hero.conduct.reserved1 = -1;
    await assert.rejects(() => importLivesnap(record), /negative undo count/);
}
for (const field of ['reserved2', 'reserved3', 'reserved4']) {
    const record = structuredClone(base);
    record.game.parts.global.hero.conduct[field] = 17;
    await assert.rejects(() => importLivesnap(record), /reserved conduct counter/);
}
// A remembered meal can be global without being in the hero inventory.
// Dropping the free object used to export an unresolved level reference.
{
    const record = structuredClone(base), global = record.game.parts.global;
    const id = global.hero.inventory.pop();
    global.entities.objects[id].placement = {kind:'free'};
    global.commandContext.meal.object = {$ref:'#/entities/objects/'+id};
    const {session} = await importLivesnap(record);
    try {
        await advance(session, 's\x1a#redo\n\x1a\x12');
        const saved = await session.exportLivesnap();
        assert.deepEqual(saved.game.parts.global.commandContext.meal.object, global.commandContext.meal.object);
        const copy = await importLivesnap(saved);
        try { assert.deepEqual(await copy.session.exportLivesnap(), saved); }
        finally { await copy.session.close(); }
    } finally { await session.close(); }
}
// Free objects have no ownership index. Their contents still belong to them.
{
    const record = structuredClone(base), global = record.game.parts.global;
    const item = global.entities.objects['object:51'], id = 'object:' + global.identity.nextEntity;
    global.identity.nextEntity = global.identity.nextLightSource = String(Number(global.identity.nextEntity) + 1);
    global.hero.inventory = global.hero.inventory.filter(key => key !== item.id);
    const box = global.entities.objects[id] = { ...item, id, type:'sack', inventoryLetter:'',
        placement:{kind:'free'}, contents:[item.id] };
    item.placement = {kind:'contained',container:{$ref:'#/entities/objects/'+id}};
    const {session} = await importLivesnap(record);
    try {
        for (const keys of ['', '\x12', '\x1a', '#redo\n']) {
            await advance(session, keys);
            const objects = (await session.exportLivesnap()).game.parts.global.entities.objects;
            assert.deepEqual(objects[id], box);
            assert.deepEqual(objects[item.id], item);
        }
    } finally { await session.close(); }
    for (const kind of ['free','deleted']) {
        box.placement = {kind};
        box.wornMask = '8';
        await assert.rejects(importLivesnap(record), /Uncarried Livesnap equipment/);
    }
}
// Level storage has no queue for free or deferred-deletion roots.
for (const kind of ['free','deleted']) {
    const record = structuredClone(base), level = record.game.parts['level:1'];
    const [id] = level.ordering.piles.shift().objects;
    level.ordering.floorObjects = level.ordering.floorObjects.filter(key => key !== id);
    level.entities.objects[id].placement = {kind};
    delete level.entities.objects[id].position;
    await assert.rejects(importLivesnap(record), /unlinked object/);
}
// Deferred object deletion survives a save until the next command cleans up the queue.
{
    const record = structuredClone(base), global = record.game.parts.global;
    const id = 'object:' + global.identity.nextEntity;
    global.identity.nextEntity = global.identity.nextLightSource = String(Number(global.identity.nextEntity) + 1);
    const row = { ...global.entities.objects['object:51'], id, placement:{kind:'deleted'}, inventoryLetter:'' };
    global.entities.objects[id] = row;
    const ref = {$ref:'#/entities/objects/'+id};
    for (const [name, target] of [
        ['lockAttempt', {box:ref,usedTurns:1,successChance:15,method:{kind:'forcing',force:'blade'}}],
        ['tin', {object:ref}], ['meal', {object:ref}], ['spellbook', {object:ref}],
    ]) {
        const invalid = structuredClone(record), context = invalid.game.parts.global.commandContext;
        context[name] = {...context[name], ...target};
        await assert.rejects(importLivesnap(invalid), /Deleted object in Livesnap command context/);
    }
    const {session} = await importLivesnap(record);
    const savedObject = async () => (await session.exportLivesnap()).game.parts.global.entities.objects[id];
    try {
        assert.deepEqual(await savedObject(), row);
        await session.step('\x12');
        assert.equal(await savedObject(), undefined);
        await session.step('\x1a');
        assert.deepEqual(await savedObject(), row);
        for (const key of '#redo\n') await session.step(key);
        assert.equal(await savedObject(), undefined);
        for (const [wish, type, failure] of [
            ['newt corpse', 'corpse', /Invalid Livesnap timer object/],
            ['lit magic lamp', 'magic lamp', /Invalid Livesnap light target/],
        ]) {
            await advance(session, '\x17' + wish + '\n');
            const invalid = await session.exportLivesnap(), g = invalid.game.parts.global;
            const object = Object.values(g.entities.objects).find(o => o.type === type);
            g.hero.inventory = g.hero.inventory.filter(id => id !== object.id);
            object.placement = {kind:'deleted'};
            await assert.rejects(importLivesnap(invalid), failure);
            // A free object is still live and owns its timer or light.
            object.placement = {kind:'free'};
            const loose = await importLivesnap(invalid);
            try {
                const saved = (await loose.session.exportLivesnap()).game.parts.global;
                assert.deepEqual(saved.entities.objects[object.id], object);
                assert.deepEqual(saved.entities.timers, g.entities.timers);
                assert.deepEqual(saved.entities.lightSources, g.entities.lightSources);
            } finally { await loose.session.close(); }
        }
    } finally { await session.close(); }
}
// C stores a leashed pet's unsigned monster ID in a signed object field.
{
    const id = 'monster:2147483648';
    const record = JSON.parse(JSON.stringify(base).replaceAll('"monster:46"', JSON.stringify(id)));
    const global = record.game.parts.global, level = record.game.parts['level:1'];
    global.identity.nextEntity = global.identity.nextLightSource = '2147483649';
    level.entities.monsters[id].statuses.leashed = true;
    const leash = global.entities.objects['object:51'];
    Object.assign(leash, {type:'leash', weight:12, leashedMonster:{$ref:'level:1#/entities/monsters/'+id}});
    // A raw signed value must not attach an otherwise loose leash to a live pet.
    const loose = structuredClone(record);
    const item = loose.game.parts.global.entities.objects[leash.id];
    delete item.leashedMonster;
    item.unmodeledState = {corpsenm:-2147483648};
    await assert.rejects(importLivesnap(loose), /unlinked leash target/);
    const {session} = await importLivesnap(record);
    try {
        const save = await session.exportLivesnap();
        assert.deepEqual(save.game.parts.global.entities.objects[leash.id].leashedMonster,leash.leashedMonster);
    } finally { await session.close(); }
}
{
    const record = structuredClone(base), limit = '18446744073709551615';
    const streams = {derivation:'level-streams-v1', masterSeed:limit,
        levels:[{dungeonNumber:0, levelNumber:1, state:limit}]};
    const events = 'spawn hero-melee monster-melee monster-vs-monster hero-missile missile-at-hero monster-move pet search teleport upkeep sounds prayer engrave eat'.split(' ');
    streams.keyed = {arrivalSeed:'1', arrivalTurn:0, labelTurn:0,
        keys:events.map(key=>({key,state:'1',births:0})), labels:[{label:'spawn|a',state:'2',births:0}],
        counts:[{label:'a',count:1}], monsters:[{monsterId:1,label:'a'}]};
    const minimal = structuredClone(streams);
    delete minimal.levels;
    for (const name of ['counts','labels','monsters']) delete minimal.keyed[name];
    record.game.parts.global.rng.boundaryReseeding = minimal;
    const sparse = await importLivesnap(record);
    try {
        assert.deepEqual((await sparse.session.exportLivesnap()).game.parts.global.rng.boundaryReseeding, minimal);
    } finally { await sparse.session.close(); }
    record.game.parts.global.rng.boundaryReseeding = streams;
    const {session} = await importLivesnap(record);
    try {
        for (const command of ['\x12', '\x1a', '#redo\n']) {
            let observation;
            for (const key of command) observation = await session.step(key);
            assert.deepEqual(observation.rng, []);
            const save = await session.exportLivesnap();
            assert.deepEqual(save.game.parts.global.rng.boundaryReseeding, streams);
            const fork = await importLivesnap(save);
            try {
                save.game.parts.global.rng.boundaryReseeding.levels.length = 0;
                await fork.session.step('\x12');
                assert.deepEqual((await fork.session.exportLivesnap()).game.parts.global.rng.boundaryReseeding, streams);
            } finally { await fork.session.close(); }
        }
    } finally { await session.close(); }
    for (const [row, key] of [[streams, 'masterSeed'], [streams.levels[0], 'state']]) {
        row[key] = '18446744073709551616';
        await assert.rejects(importLivesnap(record), /Invalid Livesnap schema/);
        row[key] = limit;
    }
    for (const damage of [
        s => s.levels.push(s.levels[0]), s => s.keyed.keys.reverse(),
        s => s.keyed.labels[0].label = 'unknown|a', s => s.keyed.counts.push(s.keyed.counts[0]),
        s => s.keyed.monsters.push(s.keyed.monsters[0])
    ]) {
        const invalid = structuredClone(record);
        damage(invalid.game.parts.global.rng.boundaryReseeding);
        await assert.rejects(importLivesnap(invalid), /Invalid Livesnap .*stream/);
    }
}
{
    const record = structuredClone(base);
    Object.assign(record.game.parts.global.gameplayFlags,{showVersion:true,versionComponents:'3'});
    const {session} = await importLivesnap(record);
    try {
        const status = (await session.step('\x12')).screen.cells.slice(-2).flat().map(cell => cell.ch).join('');
        assert.match(status, /nethack/i);
    } finally { await session.close(); }
}
{
    const record = structuredClone(base), room = record.game.parts['level:1'].rooms['room:0'];
    room.resident = {$ref:'global#/entities/objects/object:51'};
    await assert.rejects(importLivesnap(record), /Invalid Livesnap schema/);
    room.resident = {$ref:'#/entities/monsters/monster:14'};
    const context = record.game.parts.global.commandContext;
    for (const id of ['object:51', 'monster:4294967296', 'monster:0', 'monster:099']) {
        context.startingPet = id;
        await assert.rejects(importLivesnap(record), /Invalid Livesnap schema/);
    }
    context.startingPet = 'monster:99';
    for (const field of ['startingPet', 'startingPetSpecies']) {
        const invalid = structuredClone(record);
        invalid.game.parts.global.commandContext[field] = null;
        await assert.rejects(importLivesnap(invalid), /incomplete starting pet/);
    }
    const {session} = await importLivesnap(record);
    try {
        const {parts} = (await session.exportLivesnap()).game;
        assert.deepEqual(parts['level:1'].rooms['room:0'].resident, room.resident);
        assert.equal(parts.global.commandContext.startingPet, context.startingPet);
    }
    finally { await session.close(); }
}
{
    const record = structuredClone(base);
    record.game.parts.presentation.statusTimeShown = '18446744073709551618';
    await assert.rejects(importLivesnap(record), /statusTimeShown outside native range/);
}
{
    const spell = {spell: 'spellbook of force bolt', level: 1, knowledge: 20000};
    // Empty native slots are skipped, including a gap before a learned entry.
    const book=Array.from({length:4},()=>({sp_id:0,sp_lev:0,sp_know:0})), hero={};
    const learned=[spell,{spell:'spellbook of dig',level:5,knowledge:1234}];
    transferSpells(book,{spells:learned},true);
    [book[1],book[2]]=[book[2],book[1]];
    transferSpells(book,hero,false);
    assert.deepEqual(hero.spells,learned);
    transferSpells(book,hero,true);
    assert.deepEqual(book[2],{sp_id:0,sp_lev:0,sp_know:0});
    for (const [spells, error] of [
        [[{...spell, knowledge: 4294967297}], /spell knowledge outside native range/],
        [[{...spell, level: 65537}], /spell level outside native range/],
        [[{...spell, spell: 'strange object'}, spell], /empty learned spell/],
        ...['long sword', 'spellbook of blank paper', 'novel', 'spellbook of Book of the Dead'].map(type =>
            [[{...spell, spell:type}], /learned spell type/]),
        [Array(43).fill(spell), /spell list length/],
    ]) {
        const record = structuredClone(base);
        record.game.parts.global.hero.spells = spells;
        await assert.rejects(importLivesnap(record), error);
    }
}
for (const [advances, history] of [[1, []], [0, ['dagger']], [61, Array(61).fill('dagger')]]) {
    const record = structuredClone(base);
    Object.assign(record.game.parts.global.hero.skills, {advances, advancementHistory: history});
    await assert.rejects(importLivesnap(record), /skill advancement history/);
}
for (const [group, field, value] of [
    ['polymorph', 'remainingTurns', 4294967297],
    ['savedHumanCurrentAttributes', 'strength', 261],
]) {
    const record = structuredClone(base), hero = record.game.parts.global.hero;
    (hero[group] ?? hero.polymorph[group])[field] = value;
    await assert.rejects(importLivesnap(record), /outside native range/);
}
{
    const record = structuredClone(base), context = record.game.parts.global.commandContext;
    context.lockAttempt = {usedTurns:0,successChance:17,method:{kind:'picking',tool:'lock pick'}};
    await assert.rejects(importLivesnap(record), /empty lock attempt/);
    for (const target of [{door:[0,0]}, {target:{kind:'door',position:[0,20]}}]) {
        const invalid = structuredClone(record);
        Object.assign(invalid.game.parts.global.commandContext.lockAttempt,target);
        await assert.rejects(importLivesnap(invalid), /lock door position/);
    }
    delete context.lockAttempt;
    context.lastHitPosition = [65537,8];
    await assert.rejects(importLivesnap(record), /outside native range/);
    context.lastHitPosition = [-1,8];
    context.rememberedTravelTarget = [0,8];
    await assert.rejects(importLivesnap(record), /remembered travel target/);
    context.rememberedTravelTarget = [79,20];
    context.jingle = 'A\0BCD';
    await assert.rejects(importLivesnap(record), /Invalid Livesnap jingle/);
    context.jingle = 'ABCDE';
    context.takeoff.verb = 'wear';
    await assert.rejects(importLivesnap(record), /takeoff verb/);
    context.takeoff.verb = 'disarming';
    context.spellbook.remainingDelay = 4294967299;
    await assert.rejects(importLivesnap(record), /remainingDelay outside native range/);
    context.spellbook.remainingDelay = 1;
    await assert.rejects(importLivesnap(record), /positive spellbook delay/);
    context.spellbook.remainingDelay = -128;
    context.lastStethoscopeMove = '9223372036854775808';
    await assert.rejects(importLivesnap(record), /lastStethoscopeMove outside native range/);
    context.lastStethoscopeMove = '9223372036854775807';
    const {session} = await importLivesnap(record);
    try {
        const saved = (await session.exportLivesnap()).game.parts.global.commandContext;
        assert.deepEqual(saved.lastHitPosition, context.lastHitPosition);
        assert.deepEqual(saved.rememberedTravelTarget, context.rememberedTravelTarget);
        assert.equal(saved.jingle, context.jingle);
        assert.equal(saved.takeoff.verb, context.takeoff.verb);
        assert.equal(saved.spellbook.remainingDelay, context.spellbook.remainingDelay);
        assert.equal(saved.lastStethoscopeMove, context.lastStethoscopeMove);
    } finally { await session.close(); }
}
{
    const record = structuredClone(base), novel = record.game.parts.global.commandContext.novel;
    for (const [count, indices] of [[3,[1,2]], [1,[1,2]], [31,Array(31).fill(1)], [1,[65537]]]) {
        novel.passageCount = count;
        novel.passageIndices = indices;
        await assert.rejects(importLivesnap(record), /novel passage/);
    }
}
{
    const record = structuredClone(base), level = record.game.parts['level:1'];
    const monster = level.entities.monsters['monster:14'], id = 'worm:2';
    monster.species = 'long worm';
    monster.wormState = {kind:'level worm',wormId:id};
    const body = [monster.position[0]-1,monster.position[1]];
    const worm = {id,monster:{$ref:'#/entities/monsters/monster:14'},segments:[body,monster.position],nextGrowthMove:'19'};
    level.entities.worms = {[id]:worm};
    level.ordering.worms = [id];
    const {session} = await importLivesnap(record);
    try { assert.deepEqual((await session.exportLivesnap()).game.parts['level:1'].entities.worms[id],worm); }
    finally { await session.close(); }
    const detached=structuredClone(record), offMap=detached.game.parts['level:1'].entities.monsters[monster.id];
    offMap.placement='detached';
    offMap.transitState.stillArriving=true;
    // remove_worm clears each wx, including the head helper, but leaves wy.
    const tail=detached.game.parts['level:1'].entities.worms[id];
    tail.segments=tail.segments.map(([,y])=>[0,y]);
    // Detached body and head coordinates bypass floor occupancy checks.
    for (const [slot,axis,value] of [[0,0,65536],[1,1,65537],[0,1,-65533],[1,0,-65536]]) {
        const point=tail.segments[slot], previous=point[axis];
        point[axis]=value;
        await assert.rejects(importLivesnap(detached),/wormSegment outside native range/);
        point[axis]=previous;
    }
    tail.segments.unshift([-32768,32767],[32767,-32768]);
    const restored=await importLivesnap(detached);
    try {
        for(const keys of ['', '\x12', '\x1a', '#redo\n']){
            for(const key of keys)await restored.session.step(key);
            const saved=(await restored.session.exportLivesnap()).game.parts['level:1'];
            assert.deepEqual(saved.entities.worms[id],tail);
            assert.equal(saved.entities.monsters[monster.id].placement,'detached');
        }
    } finally { await restored.session.close(); }
    for (const slot of [31,32]) {
        const test = structuredClone(record), part = test.game.parts['level:1'], key = 'worm:'+slot;
        part.entities.monsters[monster.id].wormState.wormId = key;
        part.entities.worms = {[key]:{...worm,id:key}};
        part.ordering.worms = [key];
        if (slot===31) validateLivesnap(test);
        else assert.throws(()=>validateLivesnap(test), /worm slot/);
    }
    const twoWorms=structuredClone(record), floor=twoWorms.game.parts['level:1'], other=floor.entities.monsters['monster:46'];
    other.species='long worm';
    other.wormState={kind:'level worm',wormId:'worm:10'};
    floor.entities.worms['worm:10']={id:'worm:10',monster:{$ref:'#/entities/monsters/monster:46'},segments:[other.position],nextGrowthMove:'19'};
    floor.ordering.worms.push('worm:10');
    const pair=await importLivesnap(twoWorms);
    try { assert.deepEqual((await pair.session.exportLivesnap()).game.parts['level:1'].ordering.worms,floor.ordering.worms); }
    finally { await pair.session.close(); }
    other.wormState.wormId=id;
    await assert.rejects(importLivesnap(twoWorms), /worm owner/);
    other.wormState.wormId='worm:10';
    floor.ordering.worms.reverse();
    await assert.rejects(importLivesnap(twoWorms), /worm slot order/);
    for(const segments of [[body,body], [body,body,monster.position], [level.entities.monsters['monster:46'].position,monster.position]]){
        worm.segments = segments;
        await assert.rejects(importLivesnap(record), /Livesnap (worm head|monster position)/);
    }
    worm.segments = [monster.position];
    worm.nextGrowthMove = '9223372036854775808';
    await assert.rejects(importLivesnap(record), /worm growth deadline/);
    const global = record.game.parts.global;
    delete level.entities.worms;
    delete level.ordering.worms;
    delete level.entities.monsters[monster.id];
    level.ordering.monsters = level.ordering.monsters.filter(id=>id!==monster.id);
    (global.entities.monsters??={})[monster.id] = monster;
    global.ordering.followersInTransit = [monster.id];
    monster.placement = 'following';
    monster.wormState = {kind:'detached segments',segmentCount:33};
    assert.throws(()=>validateLivesnap(record), /detached worm length/);
    await assert.rejects(importLivesnap(record), /detached worm length/);
    // Both representations use native wormno 0. Preserve the selected wire arm.
    for (const placement of ['following','migrating']) {
        if(placement==='migrating'){
            delete global.ordering.followersInTransit;
            global.ordering.migratingMonsters=[monster.id];
            Object.assign(monster,{placement,track:[],believedHeroPosition:[0,0],arrivalMode:'exact coordinates',
                originLevel:level.identity,destinationLevel:level.levelId,preferredPosition:[2,3]});
        }
        for (const state of [{kind:'detached segments',segmentCount:0},{kind:'none'}]) {
            monster.wormState=state;
            const {session}=await importLivesnap(record);
            try {
                for(const keys of ['', '\x12','\x1a','#redo\n']){
                    await advance(session,keys);
                    const saved=await session.exportLivesnap();
                    assert.deepEqual(saved.game.parts.global.entities.monsters[monster.id].wormState,state);
                }
            } finally { await session.close(); }
        }
    }
}
{
    const record=structuredClone(base);
    for(const reason of ['used','sold','migrated']){
        record.game.parts.global.entities.objects['object:51'].lossReason=reason;
        await assert.rejects(importLivesnap(record),new RegExp('lossReason '+reason));
    }
}
// A non-swallowing hold can name a monster in the global follower list.
// A level-scoped link here would leave the exported document unresolved.
{
    const record=structuredClone(base), {global,'level:1':level}=record.game.parts;
    const id='monster:14', follower=level.entities.monsters[id];
    delete level.entities.monsters[id];
    level.ordering.monsters=level.ordering.monsters.filter(key=>key!==id);
    follower.placement='following';
    (global.entities.monsters??={})[id]=follower;
    global.ordering.followersInTransit=[id];
    const link=global.hero.swallowing.stuckTo={$ref:'#/entities/monsters/'+id};
    const {session}=await importLivesnap(record);
    try {
        await session.step('\x12');
        await session.step('\x1a');
        const saved=await session.exportLivesnap();
        assert.deepEqual(saved.game.parts.global.hero.swallowing.stuckTo,link);
        const fresh=await importLivesnap(saved);
        try {
            let redo;
            for(const key of '#redo\n')redo=await session.step(key);
            assert.deepEqual(redo.screen,(await fresh.session.step('\x12')).screen);
            assert.deepEqual((await session.exportLivesnap()).game.parts.global.hero.swallowing.stuckTo,link);
        } finally { await fresh.session.close(); }
    } finally { await session.close(); }
}
// Objects with no species field can still carry a non-default native value.
{
    const record=structuredClone(base), objects=record.game.parts.global.entities.objects;
    const values=new Map([['spear',-2147483648],['dagger',2147483647],['food ration',777]]);
    const items=Object.values(objects).filter(o=>values.has(o.type));
    assert.equal(items.length,values.size);
    for(const item of items)item.unmodeledState={corpsenm:values.get(item.type)};
    // Some generated gems retain NON_PM even though initialized gems use zero.
    record.game.parts['level:1'].entities.objects['object:44'].unmodeledState={corpsenm:-1};
    const {session}=await importLivesnap(record);
    try {
        for(const keys of ['.','\x1a','#redo\n']){
            await advance(session,keys);
            const copy=await session.exportLivesnap();
            for(const item of items)
                assert.deepEqual(copy.game.parts.global.entities.objects[item.id].unmodeledState,item.unmodeledState);
            assert.equal(copy.game.parts['level:1'].entities.objects['object:44'].unmodeledState?.corpsenm,undefined);
            const reopened=await importLivesnap(copy);
            try { assert.deepEqual(await reopened.session.exportLivesnap(),copy); }
            finally { await reopened.session.close(); }
        }
    } finally { await session.close(); }
}
for (const fields of [
    {type:'egg', laidByHero:true, royalJellyUpgraded:true},
    {type:'tin', tinContents:'monster'}, {type:'tin', tinContents:'empty', species:'kitten'},
    {type:'tin', tinContents:'spinach', preparation:'deep fried'},
]) {
    const record = structuredClone(base);
    Object.assign(record.game.parts.global.entities.objects['object:51'], fields);
    await assert.rejects(importLivesnap(record), /egg provenance|tin contents or preparation/);
}
for (const fields of [
    {type:'spellbook of blank paper', studyCount:2 ** 31},
    {type:'novel', novelIndex:-(2 ** 31) - 1},
    {unmodeledState:{usecount:2 ** 31}}, {unmodeledState:{bypass:2}},
]) {
    const record = structuredClone(base);
    Object.assign(record.game.parts.global.entities.objects['object:51'], fields);
    await assert.rejects(importLivesnap(record), /outside native range/);
}
for (const [field, value] of Object.entries({hitPoints:4294967299, fleeTurns:128,
    intrinsicResistances:'65536', lastMove:'9223372036854775808'})) {
    const record = structuredClone(base);
    record.game.parts['level:1'].entities.monsters['monster:14'][field] = value;
    await assert.rejects(importLivesnap(record), new RegExp(field + ' outside native range'));
}
for (const field of ['weight', 'nutritionRemaining']) {
    const record = structuredClone(base), item = record.game.parts.global.entities.objects['object:51'];
    for (const value of [-1, 2 ** 32]) {
        item[field] = value;
        await assert.rejects(importLivesnap(record), new RegExp(field + ' outside native range'));
    }
    for (const value of [0, 2 ** 32 - 1]) {
        item[field] = value;
        const {session} = await importLivesnap(record);
        try { assert.equal((await session.exportLivesnap()).game.parts.global.entities.objects[item.id][field], value); }
        finally { await session.close(); }
    }
}
{
    const record = structuredClone(base), level = record.game.manifest.currentLevel;
    const monster = record.game.parts[level].entities.monsters['monster:14'];
    for (const residue of [{unknown:1}, {mstate:1024}, {mstate:2**32}, {mstate:0x10000010}]) {
        monster.unmodeledState = residue;
        await assert.rejects(importLivesnap(record), /monster state bits/);
    }
    for (const [placement, bits] of [['floor',1], ['floor',2], ['floor',4], ['floor',0x200], ['detached',0], ['deleted',0]]) {
        monster.placement = placement;
        monster.unmodeledState = {mstate:0x10000000 | bits};
        await assert.rejects(importLivesnap(record), /monster placement conflicts/);
    }
    delete monster.unmodeledState;
    await assert.rejects(importLivesnap(record), /monster placement conflicts/);
    monster.placement = 'detached';
    for (const mstate of [1,2,3]) {
        monster.unmodeledState = {mstate};
        const {session} = await importLivesnap(record);
        try {
            const saved = (await session.exportLivesnap()).game.parts[level].entities.monsters[monster.id];
            assert.equal(saved.placement,'detached');
            assert.deepEqual(saved.unmodeledState, mstate === 1 ? undefined : {mstate});
        } finally { await session.close(); }
    }
    delete monster.unmodeledState;
    monster.placement = 'floor';
    // place_monster parks a vault guard at (0,0), which exports without a position.
    const parked = structuredClone(record), guard = parked.game.parts[level].entities.monsters[monster.id];
    guard.species = 'guard';
    guard.statuses.vaultGuard = true;
    delete guard.position;
    const vault = guard.extra.vaultGuard = {parentMonster:guard.id, restoreCursor:0, constructedLength:0,
        vaultRoom:'trap:0', goal:[0,0], previousPosition:[0,0], homeLevel:level, warningCount:0,
        dropGoldDemandCount:0, witnessFlags:'0'};
    await assert.rejects(importLivesnap(parked), /vaultRoom outside native room IDs/);
    for (const id of ['room:-1','room:82','room:999']) {
        vault.vaultRoom = id;
        await assert.rejects(importLivesnap(parked), /vaultRoom outside native room IDs/);
    }
    vault.vaultRoom = 'room:0';
    for (const bits of [0,0x200]) {
        if (bits) guard.unmodeledState = {mstate:bits};
        const {session} = await importLivesnap(parked);
        try {
            const restored = (await session.exportLivesnap()).game.parts[level].entities.monsters[monster.id];
            assert.equal(restored.position, undefined);
            assert.equal(restored.statuses.vaultGuard, true);
            assert.deepEqual(restored.extra.vaultGuard, vault);
            assert.deepEqual(restored.unmodeledState, guard.unmodeledState);
        } finally { await session.close(); }
    }
    monster.unmodeledState = {mstate:0x10000000};
    const {session} = await importLivesnap(record);
    try {
        await session.step('s');
        await session.step('\x1a');
        const restored = (await session.exportLivesnap()).game.parts[level].entities.monsters[monster.id];
        assert.deepEqual(restored.unmodeledState, monster.unmodeledState);
        assert.deepEqual(restored.transitState, monster.transitState);
    } finally { await session.close(); }
}
// Named item fields and raw values must describe the same item.
for (const [type,fields,value,key="spe"] of [
    ['towel',{wetness:2},4], ['towel',{wetness:2},9],
    ['magic lamp',{djinniPresent:true},0], ['oil lamp',{},6],
    ['egg',{laidByHero:true},2], ['rock',{stackVariant:4},3],
    ['candy bar',{wrapper:'Moon Crunchy'},0], ['tin',{tinContents:'empty'},1],
    ['tin',{tinContents:'monster',species:'kitten'},-1],
    ['potion of healing',{fromSink:true},-1,'corpsenm'],
    ['potion of healing',{},1,'corpsenm'],
    ['egg',{},0,'corpsenm'],
    ['egg',{species:'kitten'},-1,'corpsenm'],
    ['corpse',{species:'kitten'},0,'corpsenm'],
    ['tin',{tinContents:'empty'},1,'corpsenm'],
    ['tin',{tinContents:'monster',species:'kitten'},1,'corpsenm'],
    ['statue',{species:'kitten'},-1,'corpsenm'],
    ['figurine',{species:'kitten'},0,'corpsenm']
]) {
    const record=structuredClone(base);
    Object.assign(record.game.parts.global.entities.objects['object:51'],{type,...fields,unmodeledState:{[key]:value}});
    await assert.rejects(importLivesnap(record), new RegExp('object residue '+key));
}
for (const [type,fields,value,key="spe"] of [
    ['towel',{},9], ['oil lamp',{transformedFromSpecialLight:true},6],
    ['candy bar',{wrapper:'Apollo'},0], ['tin',{tinContents:'empty'},-1],
    ['tin',{tinContents:'monster',species:'kitten'},-128],
    ['potion of healing',{},-1,'corpsenm'],
    ['potion of healing',{},2147483647,'corpsenm'],
    ['egg',{},-2,'corpsenm'],
    ['tin',{tinContents:'empty'},-2,'corpsenm']
]) {
    const record=structuredClone(base), item=record.game.parts.global.entities.objects['object:51'];
    Object.assign(item,{type,...fields,unmodeledState:{[key]:value}});
    const {session}=await importLivesnap(record);
    try {
        for(const keys of ['', '\x12', '\x1a', '#redo\n']){
            await advance(session,keys);
            assert.deepEqual((await session.exportLivesnap()).game.parts.global.entities.objects[item.id],item);
        }
    } finally { await session.close(); }
}
// Raw fields cannot replace a full-width value already stored by name.
for (const [type, field, raw] of [
    ['dagger','enchantment','spe'], ['wand of light','charges','spe'],
    ['novel','novelIndex','corpsenm'], ['novel','studyCount','usecount'],
    ['spellbook of blank paper','studyCount','usecount']
]) {
    const record = structuredClone(base), item = record.game.parts.global.entities.objects['object:51'];
    Object.assign(item, {type, [field]:3, unmodeledState:{[raw]:5}});
    await assert.rejects(importLivesnap(record), /object residue/);
}
// A raw index must resolve to the named fruit, with the current fruit as fallback.
{
    const record=structuredClone(base), g=record.game.parts.global;
    g.staticOverlays.fruits.push({id:'fruit:2',name:'banana split'});
    const item=g.entities.objects['object:51'];
    Object.assign(item,{type:'slime mold',fruit:'fruit:2',unmodeledState:{spe:1}});
    await assert.rejects(importLivesnap(record),/object residue spe/);
    item.unmodeledState.spe=-2;
    await assert.rejects(importLivesnap(record),/object residue spe/);
    item.fruit=g.commandContext.currentFruit;
    const {session}=await importLivesnap(record);
    try {
        for(const keys of ['', 's', '\x1a', '#redo\n']){
            await advance(session,keys);
            assert.deepEqual((await session.exportLivesnap()).game.parts.global.entities.objects[item.id],item);
        }
    } finally { await session.close(); }
}
for (const [type, field] of [['dagger','enchantment'], ['wand of light','charges'], ['food ration','spe']]) {
    const record = structuredClone(base), item = record.game.parts.global.entities.objects['object:51'];
    item.type = type;
    for (const value of [-129,128]) {
        if (field === 'spe') item.unmodeledState = {spe:value};
        else item[field] = value;
        await assert.rejects(importLivesnap(record), /Unsupported Livesnap object/);
    }
}
{
    for (const [id, name, bit] of [['object:49','locked','olocked'], ['object:49','broken','obroken'],
        ['object:50','hazardActive','otrapped']]) {
        const record = structuredClone(base), item = record.game.parts.global.entities.objects[id];
        const chest = structuredClone(base);
        Object.assign(chest.game.parts.global.entities.objects['object:51'], {type:'chest',unmodeledState:{[bit]:1}});
        await assert.rejects(importLivesnap(chest), /object residue/);
        item.condition[name] = true;
        await assert.rejects(importLivesnap(record), /object condition/);
        delete item.condition[name];
        item.unmodeledState = {[bit]:2};
        await assert.rejects(importLivesnap(record), /object residue/);
        item.unmodeledState[bit] = 1;
        const {session} = await importLivesnap(record);
        try { assert.deepEqual((await session.exportLivesnap()).game.parts.global.entities.objects[id], item); }
        finally { await session.close(); }
    }
}
{
    const record = structuredClone(base);
    const window = record.game.parts.presentation.messageWindow;
    window.requiresAcknowledgement = true;
    await assert.rejects(importLivesnap(record), /acknowledgement without a visible message/);
    delete window.requiresAcknowledgement;
    const line = 'Café ─ ☃ 😎\u00a0';
    window.currentMessages = [line];
    const {session, observation} = await importLivesnap(record);
    try {
        assert.equal(observation.screen.cells[0].map(c=>c.ch).join('').replace(/ +$/,''), line);
        await session.step('s');
        assert.deepEqual((await session.step('\x1a')).screen, observation.screen);
        assert.deepEqual((await session.exportLivesnap()).game.parts.presentation.messageWindow, window);
    } finally { await session.close(); }
    delete window.currentMessages;
    const text = 'left\0right';
    for (const fields of [{messages:[{text}]},{pendingMessage:{text}},{repeatSuppressionMessage:text},
        {wishHistory:[text]},{gameLog:[{...base.game.parts.global.history.gameLog[0],text}]}]) {
        record.game.parts.global.history = {...base.game.parts.global.history,...fields};
        await assert.rejects(importLivesnap(record), /NUL in history text/);
    }
}
{
    // Move counters must retain all 64 bits. Hint and warning counts are native ints.
    const record = structuredClone(base);
    const counters = {
        returningWeaponMessageCooldownMove: '9223372036854775807',
        elementalSiegeMessageCooldownMove: '9007199254740993',
        lastCannibalismCheckMove: '9007199254740995',
        autoSelectHintWithoutConfirmationCount: 2147483647,
        autoSelectHintWithConfirmationCount: 2,
        warningArtifactVisibleMonsterCount: 2147483647
    };
    const counts = {wizardCount:4294967295, makeObjectTrapWarningCount:-2147483648,
        unsafeWaitWarningCount:2147483647, unsafeSearchWarningCount:2147483647};
    Object.assign(record.game.parts.global.commandContext, counts);
    Object.assign(record.game.parts.global.history, counters);
    const {session} = await importLivesnap(record);
    const state = async () => {
        const {history, commandContext} = (await session.exportLivesnap()).game.parts.global;
        return {history, commandContext};
    };
    try {
        const before = await state();
        for (const [key, value] of Object.entries(counters)) assert.equal(before.history[key], value, key);
        for (const [key, value] of Object.entries(counts)) assert.equal(before.commandContext[key], value, key);
        await session.step('s');
        const after = await state();
        await session.step('\x1a');
        assert.deepEqual(await state(), before);
        for (const key of '#redo\n') await session.step(key);
        assert.deepEqual(await state(), after);
    } finally { await session.close(); }
}
{
    const record = structuredClone(base), pending = {text:'', move:'1'};
    record.game.parts.global.history.pendingMessage = pending;
    const {session} = await importLivesnap(record);
    const readPending = async () => (await session.exportLivesnap()).game.parts.global.history.pendingMessage;
    try {
        assert.deepEqual(await readPending(), pending);
        for (const key of '#quit\nn') await session.step(key);
        const answer = await readPending();
        assert.match(answer.text, /Really quit/);
        assert.equal(answer.move, undefined);
        await session.step('\x1a');
        assert.deepEqual(await readPending(), pending);
        for (const key of '#redo\n') await session.step(key);
        assert.deepEqual(await readPending(), answer);
    } finally { await session.close(); }
}
{
    const record = structuredClone(base), history = record.game.parts.global.history;
    history.messages = Array(record.game.parts.global.gameplayFlags.messageHistoryLimit).fill({text: 'hello'});
    delete history.oldestAtNextWrite;
    await assert.rejects(importLivesnap(record), /message history replacement flag/);
    history.messages = [];
    history.oldestAtNextWrite = true;
    await assert.rejects(importLivesnap(record), /message history replacement flag/);
}
{
    const record = structuredClone(base), history = record.game.parts.global.history;
    for (const size of [2, record.game.parts.global.gameplayFlags.messageHistoryLimit]) {
        const copy = structuredClone(record), ring = copy.game.parts.global.history;
        ring.messages = Array.from({length:size}, (_,i) => ({text:'Committed message '+i+'.'}));
        ring.messages[1].text = '';
        ring.oldestAtNextWrite = true;
        ring.messageRecallOffset = size;
        const {session:s} = await importLivesnap(copy);
        try {
            assert.deepEqual((await s.exportLivesnap()).game.parts.global.history, ring);
            const recalled = await s.step('\x10');
            assert.match(recalled.screen.cells[0].map(c=>c.ch).join(''), /^Committed message 0\./);
            await s.step('\x1a');
            assert.deepEqual((await s.exportLivesnap()).game.parts.global.history, ring);
            let redo;
            for (const key of '#redo\n') redo = await s.step(key);
            assert.deepEqual(redo.screen, recalled.screen);
            assert.equal((await s.exportLivesnap()).game.parts.global.history.messageRecallOffset, undefined);
        } finally { await s.close(); }
    }
    // A committed empty string occupies a slot. The next unused slot wraps to the live line.
    history.messages = [{text:''}, {text:'Newest.'}];
    const {session:short} = await importLivesnap(record);
    try {
        const read = async () => (await short.exportLivesnap()).game.parts.global.history;
        for (const offset of [1, 2]) {
            await short.step('\x10');
            assert.deepEqual(await read(), {...history, messageRecallOffset:offset});
        }
        const empty = await short.step('\x10');
        assert.deepEqual(await read(), history);
        await short.step('\x1a');
        assert.deepEqual(await read(), {...history, messageRecallOffset:2});
        let redo;
        for (const key of '#redo\n') redo = await short.step(key);
        assert.deepEqual(redo.screen, empty.screen);
        assert.deepEqual(await read(), history);
        const live = await short.step('\x10');
        assert.equal(live.screen.cells[0].map(c=>c.ch).join('').trimEnd(), history.pendingMessage.text);
    } finally { await short.close(); }
    history.messageRecallOffset = history.messages.length + 1;
    await assert.rejects(importLivesnap(record), /message recall offset/);
    history.messageRecallOffset = history.messages.length;
    const {session} = await importLivesnap(record);
    try { assert.equal((await session.exportLivesnap()).game.parts.global.history.messageRecallOffset, history.messageRecallOffset); }
    finally { await session.close(); }
}
{
    const record = structuredClone(base), flags = record.game.parts.global.gameplayFlags;
    for (const version of ['0.0.0', '3.256.1', '3.4', '3.4.3.1']) {
        flags.suppressAlertsBefore = version;
        await assert.rejects(importLivesnap(record), /alert version/);
    }
    flags.suppressAlertsBefore = '3.4.3';
    const {session} = await importLivesnap(record);
    try { assert.equal((await session.exportLivesnap()).game.parts.global.gameplayFlags.suppressAlertsBefore, '3.4.3'); }
    finally { await session.close(); }
}
{
    const record = structuredClone(base), row = record.game.parts.global.knowledge.levelOverview['level:1'];
    row.level = 'level:2';
    await assert.rejects(importLivesnap(record), /overview level/);
    row.level = 'level:1';
    for (const branch of ['branch:0', 'branch:1000']) {
        row.knownBranch = branch;
        await assert.rejects(importLivesnap(record), /overview branch/);
    }
    row.knownBranch = 'branch:6';
    row.features.altarAlignment = 'unaligned';
    await assert.rejects(importLivesnap(record), /overview altar alignment/);
    row.features.altarAlignment = 'lawful';
    for (const room of ['ordinary room','temple','anthole']) {
        row.features.shopType = room;
        await assert.rejects(importLivesnap(record), /overview shop type/);
    }
    row.features.shopType = 'armor shop';
    for (const room of ['door:0','room:00','room:1.5','room:82']) {
        row.rooms = [{room,seen:true}];
        await assert.rejects(importLivesnap(record), /overview room slot/);
    }
    row.rooms = [{room:'room:41',untended:true},{room:'room:81',seen:true},{room:'room:41',seen:true}];
    await assert.rejects(importLivesnap(record), /duplicate overview room slot/);
    row.rooms.pop();
    const {session} = await importLivesnap(record);
    try {
        await session.step('\x12');
        await session.step('\x1a');
        assert.deepEqual((await session.exportLivesnap()).game.parts.global.knowledge.levelOverview['level:1'], row);
    }
    finally { await session.close(); }
}
{
    const record = structuredClone(base), {player, time} = record.game.parts.global;
    for (const field of ['name','characterCode','catName','dogName','horseName','fruitName']) {
        player[field] += '\0suffix';
        await assert.rejects(importLivesnap(record), /player identity string contains NUL/);
        player[field] = base.game.parts.global.player[field];
    }
    player.gameSeed = String(record.config.seed + 1);
    await assert.rejects(importLivesnap(record), /player game seed/);
    player.gameSeed = String(record.config.seed);
    for (const date of ['2026-02-30T12:00:00Z', '2026-05-02T24:00:00Z']) {
        time.birthDatetime = date;
        await assert.rejects(importLivesnap(record), /birth datetime/);
    }
    // A restored character keeps its original birthday, independent of the relaunch clock.
    time.birthDatetime = '2025-10-13T09:00:00Z';
    {
        const {session} = await importLivesnap(record);
        try {
            assert.equal((await session.exportLivesnap()).game.parts.global.time.birthDatetime, time.birthDatetime);
        } finally { await session.close(); }
    }
    time.birthDatetime = base.game.parts.global.time.birthDatetime;
    for (const value of ['9223372036854775808', '-9223372036854775809']) {
        const invalid = structuredClone(record);
        const history = invalid.game.parts.global.history;
        for (const [entry, field] of [[history, 'returningWeaponMessageCooldownMove'], [history, 'elementalSiegeMessageCooldownMove'],
            [history, 'lastCannibalismCheckMove'], [history.messages[0], 'move'], [history.pendingMessage, 'move'], [history.gameLog[0], 'move']]) {
            const original = entry[field];
            entry[field] = value;
            await assert.rejects(importLivesnap(invalid), new RegExp((field === 'move' ? 'turn counter' : field) + ' outside native range'));
            if (original === undefined) delete entry[field];
            else entry[field] = original;
        }
        for (const field of ['nextAttributeCheckMove','nextClairvoyanceMove','lastSnickersneeMove','lastStethoscopeMove',
            'lastBoulderPushMessageMove','lastMonsterCombatNoiseMove','lastWarningWailMove',
            'lastShopkeeperFollowMessageMove','lastShopkeeperPickComplaintMove']) {
            const context = {...record.game.parts.global.commandContext, [field]:value};
            invalid.game.parts.global.commandContext = context;
            await assert.rejects(importLivesnap(invalid), new RegExp(field + ' outside native range'));
        }
        invalid.game.parts.global.commandContext = record.game.parts.global.commandContext;
        invalid.game.parts.global.identity.heroSequence = value;
        await assert.rejects(importLivesnap(invalid), /turn counter outside native range/);
        invalid.game.parts.global.identity.heroSequence = record.game.parts.global.identity.heroSequence;
        invalid.game.manifest.checkpoint.moves = invalid.game.parts.global.time.moves = value;
        await assert.rejects(importLivesnap(invalid), /turn counter outside native range/);
    }
    for (const field of ['elapsedSimulationSeconds', 'realTimeSeconds']) {
        for (const seconds of ['1', '-1', '18446744073709551616']) {
            time[field] = seconds;
            await assert.rejects(importLivesnap(record), /pinned clock counters/);
        }
        time[field] = '0';
    }
}
for (const [configured, saved, shown] of [
    ['dog', null, 'random'], ['horse', undefined, 'random'], ['none', null, 'none'], ['dog', 'kitten', 'cat'],
]) {
    const record = structuredClone(base);
    record.config.nethackrc += 'OPTIONS=pettype:' + configured + '\n';
    if (saved !== undefined) record.game.parts.global.player.preferredPet = saved;
    const {session} = await importLivesnap(record);
    try {
        assert.equal((await session.exportLivesnap()).game.parts.global.player.preferredPet ?? null, saved ?? null);
        let view;
        for (const key of '#optionsfull\n' + ' '.repeat(5)) view = await session.step(key);
        const rows = view.screen.cells.map(row => row.map(cell => cell.ch).join('').trim());
        assert.equal(rows.find(row => row.startsWith('pettype'))?.replace(/\s+/g, ' '), 'pettype [' + shown + ']');
    } finally { await session.close(); }
}
{
    const record = structuredClone(base), presentation = record.game.parts.presentation;
    delete record.game.parts.presentation;
    await assert.rejects(importLivesnap(record), /part presentation/);
    delete record.game.manifest.presentation;
    const game = await importLivesnap(record);
    try {
        record.game.parts.presentation = presentation;
        await assert.rejects(async () => importLivesnap(record), /unlisted parts/);
        record.game.manifest.presentation = base.game.manifest.presentation;
        delete presentation.drawnGlyphs;
        delete presentation.displayOptions;
        presentation.messageWindow = {};
        const control = await importLivesnap(record);
        try {
            assert.deepEqual(game.observation, control.observation);
            for (const key of 's\x1a#redo\n')
                assert.deepEqual(await game.session.step(key), await control.session.step(key));
            assert.deepEqual(await game.session.exportLivesnap(), await control.session.exportLivesnap());
        } finally { await control.session.close(); }
    } finally { await game.session.close(); }
}
{
    const empty = structuredClone(base);
    empty.game.parts['level:1'].ordering.piles.unshift({at:[1,0]});
    assert.doesNotThrow(() => validateLivesnap(empty));
    const duplicate = structuredClone(base), ids = duplicate.game.parts['level:1'].ordering.floorObjects;
    ids.push(ids[0]);
    assert.throws(() => validateLivesnap(duplicate), /duplicate floor object/);
    // Reject bad chains before allocating actors or staging inactive files.
    for (const damage of [
        g => g.hero.inventory.push(g.hero.inventory.at(-1)),
        g => g.entities.objects[g.hero.inventory.at(-1)].placement = {kind:'free'},
        (g,l) => l.buriedObjects.push(l.floorObjects[0]),
        (g,l) => l.buriedObjects.pop(),
        (g,l) => l.monsters.push(l.monsters[0]),
        (g,l) => l.monsters.pop(),
    ]) {
        const {game} = structuredClone(base);
        damage(game.parts.global, game.parts['level:1'].ordering);
        assert.throws(() => validateLivesnap({...base,game}), /owner|unlinked/);
    }
    const orphan = structuredClone(base);
    orphan.game.parts['level:1'].ordering.monsters.pop();
    await assert.rejects(importLivesnap(orphan), /unlinked object or monster/);
    for (const damage of [
        piles => piles.shift(),
        piles => piles[0].objects.push(...piles[0].objects),
        piles => piles[0].at[0]++,
        piles => delete piles[0].objects,
    ]) {
        const record = structuredClone(base);
        damage(record.game.parts['level:1'].ordering.piles);
        assert.throws(() => validateLivesnap(record), /pile/);
    }
    const record = structuredClone(base), level = record.game.parts['level:1'];
    const {piles,floorObjects} = level.ordering;
    // Stack the scroll above the gold at the hero's feet, opposite floor-chain order.
    const [gold,scroll] = piles.splice(0,2).map(pile=>pile.objects[0]);
    const at = record.game.parts.global.hero.position;
    assert.ok(floorObjects.indexOf(gold) < floorObjects.indexOf(scroll));
    for (const id of [scroll,gold]) level.entities.objects[id].position = [...at];
    piles.push({at:[...at],objects:[scroll,gold]});
    piles.sort((a,b)=>a.at[1]-b.at[1] || a.at[0]-b.at[0]);
    const {session} = await importLivesnap(record);
    try {
        const takeScroll = await advance(session,',a\n');
        async function checkStack(taken) {
            const parts = (await session.exportLivesnap()).game.parts;
            const restored = parts['level:1'].ordering;
            assert.deepEqual(restored.floorObjects,floorObjects.filter(id=>id!==taken));
            assert.deepEqual(restored.piles,piles.map(pile=>({...pile,objects:pile.objects.filter(id=>id!==taken)})));
            for (const id of [gold,scroll]) assert.equal(parts.global.hero.inventory.includes(id),id===taken);
        }
        await checkStack(scroll);
        await session.step('\x1a');
        await checkStack();
        assert.deepEqual((await advance(session,'#redo\n')).screen,takeScroll.screen);
        await checkStack(scroll);
        await advance(session,'\x1a,$\n');
        await checkStack(gold);
        await advance(session,'#redo\n');
        await checkStack(gold);
    } finally { await session.close(); }
}
{
    const record = structuredClone(base), level = record.game.parts['level:1'];
    const piles = level.ordering.piles;
    [piles[0], piles[1]] = [piles[1], piles[0]];
    await assert.rejects(async () => importLivesnap(record), /pile order/);
    piles[1].at = level.entities.objects[piles[1].objects[0]].position = piles[0].at;
    await assert.rejects(async () => importLivesnap(record), /pile order/);
}
{
    const {session}=await createSession({seed:5101,datetime:'20260502120000',tzOffset:0,
        nethackrc:'OPTIONS=name:wizard,role:Wizard,race:human,gender:male,align:neutral,playmode:debug\n'
            +'OPTIONS=!autopickup,!legacy,!tutorial,symset:DECgraphics,!tips\nOPTIONS=disclose:-i -a -v -g -c -o\n'});
    try{
        // Visit Inuvik's general store and drink an unpaid potion.
        for(const key of ' \x162\n\x163\n\x164\n\x165\n\x14'+'l'.repeat(53)+'j'.repeat(12)+'.  , qn')
            await session.step(key);
        const record=await session.exportLivesnap(),global=record.game.parts.global;
        const [id]=global.ordering.billObjects, ref=global.entities.objects[id].placement.shopkeeper;
        const [level,monster]=ref.$ref.split('#/entities/monsters/'),monsters=record.game.parts[level].entities.monsters;
        const copy=await importLivesnap(record);
        try{
            assert.deepEqual(await copy.session.exportLivesnap(),record);
            assert.deepEqual(await copy.session.step('s'),await session.step('s'));
        }finally{await copy.session.close();}
        // Give an inactive level its own used-up bill to exercise both batches.
        const twoLevels=structuredClone(record), parts=twoLevels.game.parts, secondGlobal=parts.global;
        const other=Object.values(parts['level:2'].entities.monsters)[0];
        const secondId='object:'+secondGlobal.identity.nextEntity;
        secondGlobal.identity.nextLightSource=secondGlobal.identity.nextEntity=String(Number(secondGlobal.identity.nextEntity)+1);
        other.statuses.shopkeeper=true;
        other.extra.shopkeeper={...structuredClone(monsters[monster].extra.shopkeeper),parentMonster:other.id,shopLevel:'level:2'};
        other.extra.shopkeeper.bill[0].objectId=secondId;
        secondGlobal.entities.objects[secondId]={...secondGlobal.entities.objects[id],id:secondId,
            placement:{kind:'shop-bill',shopkeeper:{$ref:'level:2#/entities/monsters/'+other.id}}};
        secondGlobal.entities.objects[secondId].id=id;
        await assert.rejects(importLivesnap(twoLevels),/Invalid object identity/);
        secondGlobal.entities.objects[secondId].id=secondId;
        const batch=secondGlobal.ordering.billObjects;
        batch.push(secondId);
        // A bill object without its directory entry and matching bill used to
        // survive validation until the engine tried to link the level.
        const unlisted=structuredClone(twoLevels);
        unlisted.game.parts.global.ordering.billObjects.pop();
        delete unlisted.game.parts['level:2'].entities.monsters[other.id].extra.shopkeeper.bill;
        assert.throws(()=>validateLivesnap(unlisted),/shop bill/);
        const orphan=structuredClone(twoLevels);
        delete orphan.game.parts['level:2'].entities.monsters[other.id].statuses.shopkeeper;
        assert.throws(()=>validateLivesnap(orphan),/shop bill/);
        // The billed container and its contents travel with the inactive shopkeeper.
        const item='object:'+secondGlobal.identity.nextEntity, objects=secondGlobal.entities.objects;
        secondGlobal.identity.nextLightSource=secondGlobal.identity.nextEntity=String(Number(secondGlobal.identity.nextEntity)+1);
        const template=base.game.parts.global.entities.objects['object:51'];
        objects[secondId]={...template,id:secondId,type:'sack',inventoryLetter:'',
            placement:objects[secondId].placement,contents:[item]};
        const inner='object:'+secondGlobal.identity.nextEntity;
        secondGlobal.identity.nextLightSource=secondGlobal.identity.nextEntity=String(Number(secondGlobal.identity.nextEntity)+1);
        objects[item]={...template,id:item,type:'sack',inventoryLetter:'',contents:[inner],
            placement:{kind:'contained',container:{$ref:'#/entities/objects/'+secondId}}};
        objects[inner]={...template,id:inner,inventoryLetter:'',
            placement:{kind:'contained',container:{$ref:'#/entities/objects/'+item}}};
        const groups=validateLivesnap(twoLevels).queues;
        for(const child of [item,inner]){
            assert.deepEqual(groups.get('level:2').billRecords[child],objects[child]);
            assert.ok(!groups.get(level).billRecords[child]);
        }
        const wrongParent=structuredClone(twoLevels);
        wrongParent.game.parts.global.entities.objects[inner].placement=objects[item].placement;
        assert.throws(()=>validateLivesnap(wrongParent),/object owner/);
        const ordered=await importLivesnap(twoLevels);
        try{
            for(const keys of ['', '\x12', '\x1a', '#redo\n']){
                for(const key of keys)await ordered.session.step(key);
                const saved=(await ordered.session.exportLivesnap()).game.parts.global;
                assert.deepEqual(saved.ordering.billObjects,batch);
                for(const key of [...batch,item,inner])assert.deepEqual(saved.entities.objects[key],objects[key]);
            }
        }finally{await ordered.session.close();}
        for (const index of [0,1]) {
            batch.splice(index,0,batch[index]);
            await assert.rejects(importLivesnap(twoLevels),/repeated shop bill object/);
            batch.splice(index,1);
        }
        batch.reverse();
        await assert.rejects(importLivesnap(twoLevels),/shop bill batch order/);
        const shop=monsters[monster].extra.shopkeeper;
        for (const [field,value] of [['shopRoom','trap:7'],['shopRoom','room:82'],['shopRoom','room:263'],
            ['homePosition',[65609,16]],['doorPosition',[73,-65521]]]) {
            const original=shop[field];
            shop[field]=value;
            await assert.rejects(importLivesnap(record),new RegExp(field+' outside native'));
            shop[field]=original;
        }
        for(const field of ['customerName','shopkeeperName']){
            const original=shop[field];
            shop[field]=original+'\0extra';
            await assert.rejects(importLivesnap(record),/Invalid Livesnap/);
            shop[field]=original;
        }
        ref.$ref=level+'#/entities/monsters/'+Object.keys(monsters).find(key=>key!==monster);
        await assert.rejects(async()=>importLivesnap(record),/shop bill/);
        ref.$ref=level+'#/entities/monsters/'+monster;
        delete monsters[monster].extra.shopkeeper.bill[0].usedUp;
        await assert.rejects(async()=>importLivesnap(record),/shop bill/);
    }finally{await session.close();}
}
{
    // The shop stores the hero's 31-byte name even when UTF-8 ends mid-character.
    const path = new URL('../tests/recordings/native/shop-billing.session.json',import.meta.url);
    const [{moves,steps,...config}] = JSON.parse(await readFile(path)).segments;
    const name = 'N'.repeat(30)+'é';
    const {session} = await createSession({...config,nethackrc:config.nethackrc+'OPTIONS=name:'+name+'\n'});
    try {
        const keys = moves.slice('David\r'.length);
        await advance(session,keys.slice(0,340));
        const record = await session.exportLivesnap(), level = record.game.parts[record.game.manifest.currentLevel];
        const keeper = Object.values(level.entities.monsters).find(mon => mon.extra.shopkeeper);
        assert.equal(keeper.extra.shopkeeper.customerName,'N'.repeat(30)+'\uFFFD');
        const copy = await importLivesnap(record);
        try {
            for (const key of keys.slice(340)) assert.deepEqual(await copy.session.step(key),await session.step(key));
        } finally { await copy.session.close(); }
        // A bones shop can still remember the previous customer.
        const key = 'org.nethack.shop-customer-name-bytes';
        record.config.nethackrc = record.config.nethackrc.replace(name,'Second');
        record.game.parts.global.player.name = 'Second';
        (keeper.extensions??={})[key] = {bytes:[...Buffer.from(name).subarray(0,31)]};
        (record.game.manifest.requirements??=[]).push(key);
        record.game.manifest.requirements.sort();
        const second = await importLivesnap(record);
        try {
            const saved = await second.session.exportLivesnap();
            assert.deepEqual(saved.game.parts[level.levelId].entities.monsters[keeper.id],keeper);
            assert.ok(saved.game.manifest.requirements.includes(key));
            await advance(second.session,'kj');
            const returned = await second.session.exportLivesnap();
            assert.equal(returned.game.parts[level.levelId].entities.monsters[keeper.id].extra.shopkeeper.customerName,'Second');
            assert.ok(!returned.game.manifest.requirements?.includes(key));
            await advance(second.session,'2\x1a');
            assert.deepEqual(await second.session.exportLivesnap(),saved);
            await advance(second.session,'#redo 2\n');
            assert.deepEqual(await second.session.exportLivesnap(),returned);
        } finally { await second.session.close(); }
        keeper.extensions[key].bytes[0] = 0;
        await assert.rejects(importLivesnap(record),/shop customer name bytes/);
    } finally { await session.close(); }
}
{
    // A second hero reads the first hero's bones in a depth-four armor shop.
    const files = new Map(), storage = {getItem:key=>files.get(key)??null,setItem:(key,value)=>files.set(key,value)};
    const config = {seed:1993,datetime:'20260502120000',tzOffset:0};
    const options = '!autopickup,!legacy,!tutorial,symset:DECgraphics';
    const first = await createSession({...config,nethackrc:'OPTIONS=name:'+'N'.repeat(30)+'é,role:Archeologist,'
        +'race:human,gender:male,align:lawful,'+options+'\nOPTIONS=disclose:-i -a -v -g -c -o,!paranoid_confirmation\n'},{storage});
    try {
        const dig = ' lae>   ae>ae>  ae>Fhae>ae>  ae>ae>  ';
        const enterShop = 'h'.repeat(22)+'jhjohohhhjjhjhjhhhjjjjjh ';
        assert.equal((await advance(first.session,dig+enterShop+'Fhy h    ')).phase,'terminal');
    } finally { await first.session.close(); }
    const next = await createSession({...config,nethackrc:'OPTIONS=name:bones-reader,role:Wizard,race:human,gender:male,'
        +'align:neutral,playmode:debug\nOPTIONS='+options+'\nOPTIONS=disclose:-i -a -v -g -c -o\nOPTIONS=!paranoid_confirmation\n'},{storage});
    try {
        await advance(next.session,' #wizlevelport\n4\nyy');
        const saved = await next.session.exportLivesnap(), level = saved.game.parts[saved.game.manifest.currentLevel];
        assert.equal(level.entities.cemetery[0].who,'N'.repeat(30)+'\uFFFD-Arc-Hum-Mal-Law');
        const copy = await importLivesnap(saved);
        try {
            assert.deepEqual(await copy.session.exportLivesnap(),saved);
            for (const key of 's\x12\x1a#redo\n#overview\n ') assert.deepEqual(await copy.session.step(key),await next.session.step(key));
            const overview = await copy.session.exportLivesnap(), spelling = 'org.nethack.cemetery-text-bytes';
            assert.deepEqual(overview,await next.session.exportLivesnap());
            assert.deepEqual(overview.game.parts.global.extensions[spelling],level.extensions[spelling]);
            const reopened = await importLivesnap(overview);
            try { assert.deepEqual(await reopened.session.exportLivesnap(),overview); }
            finally { await reopened.session.close(); }
        } finally { await copy.session.close(); }
    } finally { await next.session.close(); }
}
{
    const record = structuredClone(base), level = record.game.parts['level:1'], parent = level.rooms['room:0'];
    for (const [slot, creationIndex, x] of [[41,42,5], [42,41,10]]) {
        const id = 'room:' + slot;
        level.rooms[id] = {...parent, id, roomNumberIndex:creationIndex, doorCount:0,
            bounds:{lowX:x,highX:x+1,lowY:5,highY:5}};
        level.roomOrder.push(id);
    }
    parent.subrooms = ['room:42','room:41','room:42'];
    record.game.manifest.levels.find(row=>row.levelId===level.levelId).roomOrder = [...level.roomOrder];
    assert.throws(()=>validateLivesnap(record), /room subroom list/);
    await assert.rejects(importLivesnap(record), /room subroom list/);
    parent.subrooms.pop();
    level.rooms['room:1'].subrooms = ['room:41'];
    assert.throws(()=>validateLivesnap(record), /room subroom list/);
    await assert.rejects(importLivesnap(record), /room subroom list/);
    delete level.rooms['room:1'].subrooms;
    level.rooms['room:41'].subrooms = [parent.subrooms.pop()];
    assert.throws(()=>validateLivesnap(record), /room subroom detached/);
    await assert.rejects(importLivesnap(record), /room subroom detached/);
    delete level.rooms['room:41'].subrooms;
    parent.subrooms.push('room:41');
    const {session} = await importLivesnap(record);
    try {
        assert.deepEqual((await session.exportLivesnap()).game.parts[level.levelId].rooms,level.rooms);
    } finally { await session.close(); }
}
{
    // restore.c derives doorindex from the last main room, even if an earlier room ends later.
    const {session}=await importLivesnap(base);
    try {
        await advance(session,'\x166\n\x167\n\x168\ns\x165\n\x161\n\x165\n');
        const saved=await session.exportLivesnap(), level=saved.game.parts['level:5'];
        const room=level.rooms['room:7'];
        assert.ok(room.firstDoorIndex+room.doorCount > level.doors.length);
        const {session:copy}=await importLivesnap(saved);
        try { assert.deepEqual(await copy.exportLivesnap(),saved); }
        finally { await copy.close(); }
    } finally { await session.close(); }
}
{
    for(const change of [
        level=>{level.rooms['room:0'].roomNumberIndex=128;},
        level=>{level.rooms['room:0'].doorCount=128;},
        level=>{level.rooms['room:0'].firstDoorIndex=2147483648;},
        level=>level.roomOrder.pop(),
        level=>level.roomOrder.reverse(),
        level=>{level.rooms['room:0'].subrooms=['room:41'];},
        level=>{level.rooms['room:0'].fillingMode='level flags only'; delete level.rooms['room:0'].needsFilling;},
    ]){
        const record=structuredClone(base), level=record.game.parts['level:1'];
        change(level);
        record.game.manifest.levels.find(row=>row.levelId===level.levelId).roomOrder=[...level.roomOrder];
        await assert.rejects(()=>importLivesnap(record), /Invalid Livesnap: room (directory|filling mode|subroom|field outside native range)/);
    }
}
{
    for (const change of [
        level=>{level.rooms['room:0'].bounds.lowX=-32769;},
        level=>{level.arrival.upDestination.area.highY=32768;},
        level=>{level.arrival.downDestination.exclusionArea.lowX=65536;},
        level=>{level.doors[0][1]=-65529;},
    ]) {
        const record=structuredClone(base);
        change(record.game.parts['level:1']);
        await assert.rejects(importLivesnap(record), /coordinate outside native range/);
    }
    for (const change of [
        track => track.capacity--, track => track.slots.pop(),
        track => track.count++, track => track.nextIndex++,
        track => { track.slots[0] = [65543,3]; },
        track => { track.slots[0] = [7,-65533]; },
        track => { track.count = track.nextIndex = 0; track.slots[0] = [2,3]; },
    ]) {
        const record = structuredClone(base), track = record.game.parts['level:1'].heroTrack;
        track.count = track.nextIndex = track.capacity;
        change(track);
        await assert.rejects(importLivesnap(record), /hero track/);
    }
}
{
    // The level schema must reject malformed columns before a private replay can cache it.
    const {levelDocument}=documentChecks(base.game.parts.global);
    const level=structuredClone(base.game.parts['level:1']);
    for(const [group,def] of [['columns',defs.mapColumns],['memory',defs.cellMemoryColumns]]) {
        for(const [key,spec] of Object.entries(def.properties)) {
            const values=Array(1680).fill(spec['x-livesnap-columnDefault']);
            const doc={...level,map:{...level.map,[group]:{[key]:values}}};
            assert.ok(levelDocument(doc),key);
            values.pop();
            assert.throws(()=>levelDocument(doc),/level column length/,key);
            values.length=1681;
            assert.throws(()=>levelDocument(doc),/level column length/,key);
        }
    }
    const columns=base.game.parts['level:1'].map.columns;
    for (const [key, values] of [['rememberedGlyph', []], ['lastSeenTerrain', Array(1681).fill('stone')]]) {
        const record = structuredClone(base);
        record.game.parts['level:1'].map.memory[key] = values;
        await assert.rejects(() => importLivesnap(record), /level column length/);
    }
    const record = structuredClone(base), memory = record.game.parts['level:1'].map.memory;
    memory.objectColor = Array(1680).fill(null);
    memory.objectColor[1679] = 'red';
    await assert.rejects(importLivesnap(record), /object color without an object/);
    memory.object = Array(1680).fill(null);
    await assert.rejects(importLivesnap(record), /object color without an object/);
    const room=columns.terrain.findIndex((t,i)=>t==='room' && columns.room[i]);
    // A zero native flag still represents an explicit terrain choice.
    for(const [terrain,fields] of [
        ['altar',{altarAlignment:'unaligned'}],
        ['drawbridge up',{drawbridgeDirection:'north',drawbridgeSubstrate:'moat'}],
        ['drawbridge down',{drawbridgeDirection:'west',drawbridgeSubstrate:'lava'}],
    ]){
        const record=structuredClone(base), map=record.game.parts['level:1'].map;
        map.columns.terrain[room]=terrain;
        if(terrain!=='altar')map.columns.orientation[room]='horizontal';
        for(const [key,value] of Object.entries(fields))
            (map.columns[key]??=Array(map.width*map.height).fill(null))[room]=value;
        const {session}=await importLivesnap(record);
        try {
            const saved=(await session.exportLivesnap()).game.parts['level:1'].map.columns;
            for(const [key,value] of Object.entries(fields))assert.equal(saved[key][room],value);
        } finally { await session.close(); }
        for(const [key,value] of Object.entries(fields)){
            map.columns[key][room]=null;
            await assert.rejects(importLivesnap(record),new RegExp('Missing Livesnap '+key));
            map.columns[key][room]=value;
        }
    }
    const door=columns.terrain.indexOf('door');
    for(const [i,key,value,error] of [
        [room,'roomMembershipSearch','all neighbors',/room membership/],
        [room,'room','trap:0',/tile room ID/],
        [room,'room','room:8',/unresolved tile room ID/],
        [room,'room','room:61',/tile room ID/],
        [room,'orientation','vertical',/orientation/],
        [columns.terrain.indexOf('horizontal wall'),'orientation',null,/orientation/],
        [columns.terrain.indexOf('secret door'),'wallMode',null,/Missing Livesnap wallMode/],
        [room,'sinkLootedRing',true,/terrain field/],
        [room,'iceOrigin','pool',/terrain field/],
        [room,'arborealSecretDoor',true,/digging flag/],
        [columns.terrain.indexOf('secret door'),'digDownAllowed',true,/digging flag/],
        [door,'wallNonDiggable',true,/terrain field/],
        [room,'doorState','locked',/door state/],
        [door,'doorState',null,/Missing Livesnap doorState/],
    ]){
        const record=structuredClone(base), map=record.game.parts['level:1'].map;
        (map.columns[key]??=Array(map.width*map.height).fill(typeof value==='boolean'?false:null))[i]=value;
        await assert.rejects(()=>importLivesnap(record),error);
    }
}
for (const wall of [false, true]) {
    const record = structuredClone(base);
    const messages = record.game.parts.presentation.messageWindow;
    if (wall) {
        record.game.parts.global.history.pendingMessage = {text:'�        a wall', move:'6'};
        messages.stagedMessages = ['�        a wall'];
    }
    messages.currentMessages = [wall ? '─        a wall' : 'first\nsecond'];
    const plain = await importLivesnap(record);
    try {
        messages.currentMessages = wall ? ['─        a wall   '] : ['first'.padEnd(81), 'second   '];
        const padded = await importLivesnap(record);
        try {
            assert.deepEqual(padded.observation, plain.observation);
            assert.deepEqual(await padded.session.exportLivesnap(), await plain.session.exportLivesnap());
            const key = wall ? '\x10' : 's';
            assert.deepEqual(await padded.session.step(key), await plain.session.step(key));
        } finally { await padded.session.close(); }
    } finally { await plain.session.close(); }
}
{
    const record = structuredClone(base);
    record.game.parts.global.gameplayFlags.announceMapChanges = true;
    const plain = await importLivesnap(base);
    try {
        const restored = await importLivesnap(record);
        try {
            assert.deepEqual(restored.observation, plain.observation);
            const saved = await restored.session.exportLivesnap();
            assert.equal(saved.game.parts.global.gameplayFlags.announceMapChanges, true);
        } finally { await restored.session.close(); }
    } finally { await plain.session.close(); }
}
{
    // Rebuilding vision must not mark a monster spotted before the player sees it.
    const {session,observation}=await createSession({...base.config,nethackrc:base.config.nethackrc+'\nOPTIONS=spot_monsters,mention_map\n'});
    try {
        let first=observation;
        while (first.phase==='prompt') first=await session.step(' ');
        const save=await session.exportLivesnap();
        const {session:copy}=await importLivesnap(save);
        try {
            assert.deepEqual(await copy.exportLivesnap(),save);
            for (const key of 'sl\x1a#redo\n') assert.deepEqual(await copy.step(key),await session.step(key));
        } finally { await copy.close(); }
    } finally { await session.close(); }
}
{
    const record = structuredClone(base), sequence = 9007199254740993n;
    const moves = String(sequence / 8n), counter = String(sequence);
    Object.assign(record.game.parts.global.identity, {heroSequence:counter, nextTimer:counter, nextEntity:'4294967295', nextLightSource:'4294967295'});
    Object.assign(record.game.parts.global.time, {moves, turnSequence:moves});
    record.game.parts[record.game.manifest.currentLevel].lastActiveMove = moves;
    Object.assign(record.game.manifest.checkpoint, {moves, turnSequence:moves, inputSequence:counter});
    const {session} = await importLivesnap(record);
    try {
        const wish = '\x17newt corpse\n';
        const before = await session.exportLivesnap();
        assert.equal(before.game.parts.global.identity.heroSequence, counter);
        assert.equal(before.game.parts.global.identity.nextTimer, counter);
        await advance(session, wish);
        const after = await session.exportLivesnap();
        assert.ok(after.game.parts.global.entities.objects['object:4294967295']);
        for (const [id, count, onIce] of [
            ['object:49', 8, false], ['object:49', -1, false], ['object:49', 1, true],
            ['object:4294967295', 0, true], ['object:4294967295', 1, false],
        ]) {
            const invalid = structuredClone(after);
            Object.assign(invalid.game.parts.global.entities.objects[id].condition, {rechargeCount:count, onIce});
            await assert.rejects(importLivesnap(invalid), /rechargeCount outside native range|object recharge count or ice state/);
        }
        const inputs = sequence + BigInt(wish.length);
        assert.equal(after.game.manifest.checkpoint.inputSequence, String(inputs));
        assert.equal(after.game.manifest.generation, String(inputs + 1n));
        assert.equal(after.game.parts.global.entities.timers['timer:' + (sequence + 1n)].action, 'rot corpse');
        for(const damage of [
            g=>{g.identity.nextTimer='-1';},
            g=>{g.identity.nextTimer=String(1n<<64n);},
            g=>g.scheduler.timerQueue.pop(),
            g=>g.scheduler.timerQueue.push(g.scheduler.timerQueue[0]),
            g=>{Object.values(g.entities.timers)[0].action='melt ice';},
            g=>{Object.values(g.entities.objects).find(o=>o.timersAttached).timersAttached=0;},
        ]){
            const invalid=structuredClone(after);
            damage(invalid.game.parts.global);
            await assert.rejects(async()=>importLivesnap(invalid),/Invalid Livesnap timer/);
        }
        const selfScoped = structuredClone(after);
        selfScoped.game.parts.global.entities.timers['timer:' + (sequence + 1n)].target.$ref = 'global#/entities/objects/object:4294967295';
        await assert.rejects(importLivesnap(selfScoped), /same-part reference/);
        const bones = structuredClone(after);
        bones.game.parts.global.identity.nextTimer = '2';
        const resumed = await importLivesnap(bones);
        try { assert.deepEqual(await resumed.session.exportLivesnap(), bones); }
        finally { await resumed.session.close(); }
        await session.step('\x1a');
        assert.deepEqual(await session.exportLivesnap(), before);
        await advance(session, '#redo\n');
        assert.deepEqual(await session.exportLivesnap(), after);
    } finally { await session.close(); }
}
for (const [configured, portable] of [['Hero🌙', 'Hero🌙'], ['N'.repeat(30)+'é', 'N'.repeat(30)+'�'], ['N'.repeat(28)+'🌙Z', 'N'.repeat(28)+'�']]) {
    const config = {...base.config, nethackrc: 'OPTIONS=name:'+configured+',role:Rogue,race:human,gender:female,align:chaotic,!tutorial,!legacy\n'};
    const running = await createSession(config);
    try {
        let start = running.observation;
        if (start.phase === 'prompt') start = await running.session.step(' ');
        assert.equal(start.phase, 'command');
        const saved = await running.session.exportLivesnap();
        assert.equal(saved.game.parts.global.player.name, portable);
        assert.equal(saved.game.parts.global.extensions['org.nethack.message-history-bytes'],undefined);
        const fresh = await importLivesnap(saved);
        try {
            assert.deepEqual(fresh.observation.screen, start.screen);
            assert.deepEqual(await fresh.session.exportLivesnap(), saved);
            if (configured !== portable) {
                for (const key of '\x10\x10 \x1b#chronicle\n \x1bSy ') assert.deepEqual(await fresh.session.step(key), await running.session.step(key));
            }
        } finally { await fresh.session.close(); }
    } finally { await running.session.close(); }
}
{
    const config = {...base.config, seed:5101, datetime:'20260502120000',
        nethackrc:'OPTIONS=name:wizard,role:Wizard,race:human,gender:male,align:neutral\nOPTIONS=!autopickup,!legacy,!tutorial,symset:DECgraphics\nOPTIONS=eight_bit_tty,pettype:cat,catname:Snow☃\n'};
    const {session} = await createSession(config);
    try {
        await session.step(' ');
        const {session:copy} = await importLivesnap(await session.exportLivesnap());
        try {
            const original = await advance(session, '#chat\nj');
            assert.match(original.screen.cells[0].map(c => c.ch).join(''), /mews/);
            assert.deepEqual(await advance(copy, '#chat\nj'), original);
        } finally { await copy.close(); }
        await advance(session,'#name\nm  j.Br\xc3mble\n');
        const saved = await session.exportLivesnap();
        const fresh = await importLivesnap(saved);
        try {
            assert.deepEqual(await advance(fresh.session,'#chat\nj'),await advance(session,'#chat\nj'));
            const {entities}=saved.game.parts[saved.game.manifest.currentLevel];
            const pet=Object.values(entities.monsters).find(mon=>mon.extra.givenName==='Br\uFFFDmble');
            pet.extensions['org.nethack.monster-name-bytes'].bytes=[0];
            await assert.rejects(importLivesnap(saved), /monster name bytes/);
        } finally { await fresh.session.close(); }
    } finally { await session.close(); }
}
// A name sanitized at launch can already be recovered from the player's pet options.
{
    const config = {...base.config, seed:5101, datetime:'20260502120000',
        nethackrc:'OPTIONS=name:wizard,role:Wizard,race:human,gender:male,align:neutral\nOPTIONS=!autopickup,!legacy,!tutorial,symset:DECgraphics\nOPTIONS=eight_bit_tty\nOPTIONS=pettype:cat,catname:Snow☃\n'};
    const key='org.nethack.monster-name-bytes';
    const {session}=await createSession(config);
    try {
        await session.step(' ');
        const save=await session.exportLivesnap();
        const pet=record=>record.game.parts['level:1'].entities.monsters[record.game.parts.global.commandContext.startingPet];
        assert.equal(pet(save).extra.givenName,'Snow\uFFFD..');
        assert.equal(pet(save).extensions?.[key],undefined);
        assert.ok(!save.game.manifest.requirements?.includes(key));
        const legacy=structuredClone(save);
        (pet(legacy).extensions??={})[key]={bytes:[83,110,111,119,226,46,46]};
        (legacy.game.manifest.requirements??=[]).push(key);
        const chat=await advance(session,'#chat\nj');
        for(const record of [save,legacy]){
            const {session:copy}=await importLivesnap(record);
            try {
                assert.deepEqual(await copy.exportLivesnap(),save);
                assert.deepEqual(await advance(copy,'#chat\nj'),chat);
            } finally { await copy.close(); }
        }
        // Same decoded text after renaming, different bytes from the launch option.
        await advance(session,'#name\nm  j.Snow\xef\xbf\xbd..\n');
        const renamed=await session.exportLivesnap();
        assert.deepEqual(pet(renamed).extensions[key].bytes,[83,110,111,119,239,191,189,46,46]);
        const {session:copy}=await importLivesnap(renamed);
        try {
            assert.deepEqual(await copy.exportLivesnap(),renamed);
            assert.deepEqual(await advance(copy,'#chat\nj'),await advance(session,'#chat\nj'));
        } finally { await copy.close(); }
    } finally { await session.close(); }
}
for (const fruit of ['pâté', 'x'.repeat(30) + 'é']) {
    const bytes = Buffer.from(fruit).subarray(0, 31);
    const config = {...base.config, nethackrc: 'OPTIONS=eight_bit_tty\nOPTIONS=fruit:' + fruit + '\n' + base.config.nethackrc};
    const {session} = await createSession(config);
    let copy;
    try {
        await advance(session, ' ');
        const saved = await session.exportLivesnap();
        const rawFruit = 'org.nethack.fruit-name-bytes';
        assert.equal(saved.game.parts.global.extensions[rawFruit], undefined);
        assert.equal(saved.game.parts.global.staticOverlays.fruits[0].name, bytes.toString());
        copy = (await importLivesnap(saved)).session;
        const wish = '\x17' + bytes.toString('latin1') + '\n';
        for (const key of wish) assert.deepEqual(await copy.step(key), await session.step(key));
        assert.deepEqual(await copy.exportLivesnap(), await session.exportLivesnap());
        if (bytes.length === 31) {
            await advance(session, 'O:fruit\npear\n\x1b');
            const changed = await session.exportLivesnap();
            assert.equal(changed.game.parts.global.extensions[rawFruit], undefined);
            assert.equal(changed.game.parts.global.staticOverlays.fruits.length, 2);
            await copy.close();
            copy = (await importLivesnap(changed)).session;
            assert.deepEqual(await copy.exportLivesnap(), changed);
            assert.deepEqual(await copy.step('i'), await session.step('i'));
        } else {
            const spelling = 'x'.repeat(30) + '\xc3';
            await advance(session, 'O:fruit\n' + spelling + '\n\x1b');
            const preferred = await session.exportLivesnap();
            const nativeBytes = [...Buffer.from(spelling, 'latin1')];
            assert.deepEqual(preferred.game.parts.global.extensions[rawFruit], {preferred:nativeBytes});
            await copy.close();
            copy = (await importLivesnap(preferred)).session;
            for (const key of '\x17'+spelling+'\nO:fruit\npear\n\x1b')
                assert.deepEqual(await copy.step(key), await session.step(key));
            const historical = await session.exportLivesnap();
            assert.deepEqual(historical.game.parts.global.extensions[rawFruit], {'fruit:2':nativeBytes});
            await copy.close();
            copy = (await importLivesnap(historical)).session;
            assert.deepEqual(await copy.exportLivesnap(), historical);
            historical.game.parts.global.extensions[rawFruit]['fruit:2'] = [0];
            await assert.rejects(importLivesnap(historical), /fruit name bytes/);
        }
    } finally { await copy?.close(); await session.close(); }
}
const abused = structuredClone(base);
abused.game.parts.global.hero.alignment.abuse = 2;
const erinysGame = await importLivesnap(abused);
try {
    await advance(erinysGame.session, '\x07erinys\n');
    const saved = await erinysGame.session.exportLivesnap();
    const monsters = saved.game.parts[saved.game.manifest.currentLevel].entities.monsters;
    assert.equal(Object.values(monsters).find(mon => mon.species === 'erinys').level, 8);
} finally { await erinysGame.session.close(); }
// A monster can interrupt engraving while the native stylus still points at the hero's hands.
for (const tool of ['-', 'b']) {
    const record = structuredClone(base);
    record.config.nethackrc += '\nOPTIONS=eight_bit_tty\n';
    const {session} = await importLivesnap(record);
    try {
        await advance(session, '\x07hostile goblin\n');
        const before = await session.exportLivesnap();
        async function finish(keys) {
            let observation = await advance(session, keys);
            while (observation.phase === 'prompt') {
                assert.match(observation.screen.cells[0].map(c => c.ch).join(''), /--More--/);
                observation = await session.step(' ');
            }
        }
        const text = tool === '-' ? 'a'.repeat(20) + '\xe9'.repeat(30) : 'a'.repeat(55);
        await finish('E' + tool + ' ' + text + '\n');
        const saved = await session.exportLivesnap(), engraving = saved.game.parts.global.commandContext.engraving;
        assert.ok(engraving.nextCharacterIndex > 0);
        const bytes = saved.game.parts.global.extensions?.['org.nethack.engraving-command-bytes']?.bytes;
        if (tool === '-') {
            assert.equal(bytes.length, text.length);
            assert.ok(bytes.includes(0xe9));
        } else assert.equal(bytes, undefined);
        assert.equal(engraving.stylus?.$ref, tool === '-' ? undefined : '#/entities/objects/' + base.game.parts.global.hero.inventory[1]);
        const copy = await importLivesnap(saved);
        try {
            assert.deepEqual(await copy.session.exportLivesnap(), saved);
            await session.step('\x1a');
            assert.deepEqual(await session.exportLivesnap(), before);
            await advance(session, '#redo\n');
            assert.deepEqual(await session.exportLivesnap(), saved);
            if (tool === 'b') {
                await finish('db');
                const dropped = await session.exportLivesnap();
                assert.equal(dropped.game.parts.global.commandContext.engraving.stylus.$ref, 'level:1' + engraving.stylus.$ref);
                await finish('\x162\n');
                const departed = await session.exportLivesnap();
                assert.equal(departed.game.parts.global.commandContext.engraving.stylus, undefined);
                const next = await importLivesnap(departed);
                try { assert.deepEqual(await next.session.step('.'), await session.step('.')); }
                finally { await next.session.close(); }
            } else {
                for (const key of '.\x12') assert.deepEqual(await session.step(key), await copy.session.step(key));
            }
        } finally { await copy.session.close(); }
    } finally { await session.close(); }
}
const original = await createSession(base.config);
const fromBase = await importLivesnap(base);
const observations = [original.observation];
// A cached leash can gain a live target while the hero is on another level.
async function checkCachedLeash(saved,type) {
    const record=structuredClone(saved), id=Number(record.game.parts.global.identity.nextEntity);
    const leash=doc=>doc.game.parts['level:1'].entities.objects['object:4'];
    Object.assign(leash(record),{type,weight:12,unmodeledState:{corpsenm:id,usecount:1}});
    const {session}=await importLivesnap(record);
    try {
        await advance(session,'\x07giant rat\n');
        const live=await session.exportLivesnap();
        assert.deepEqual(leash(live).leashedMonster,{$ref:'level:2#/entities/monsters/monster:'+id});
        assert.deepEqual(leash(live).unmodeledState,{usecount:1});
        await (await importLivesnap(live)).session.close();
        await advance(session,'\x1a');
        assert.deepEqual(leash(await session.exportLivesnap()),leash(record));
        await advance(session,'#redo\n');
        assert.deepEqual(await session.exportLivesnap(),live);
    } finally { await session.close(); }
}

async function advance(session, keys) {
    let result;
    for (const key of keys) result = await session.step(key);
    return result;
}

for (const key of example.segments[0].keys) observations.push(await original.session.step(key));
assert.deepEqual(fromBase.observation, {...observations.at(-1), rng:[], animationFrames:[]});
observations.push(fromBase.observation);
for (const key of example.segments[1].keys) {
    const observed = await fromBase.session.step(key);
    assert.deepEqual(observed, await original.session.step(key));
    observations.push(observed);
}
const screens = observations.flatMap(obs => [...obs.animationFrames, obs.screen]);
assert.deepEqual(screens, example.reference.screens.slice(0, screens.length));
const draws = observations.flatMap(obs => obs.rng);
assert.deepEqual(draws, example.reference.rng.slice(0, draws.length));
await fromBase.session.close();

// Each overlay square must occur once in map order and differ from memory.
for (const change of [
    rows=>rows.reverse(),
    rows=>rows.splice(1,0,{...rows[0],glyph:{kind:'nothing'}}),
    rows=>rows.unshift({x:1,y:0,glyph:{kind:'unexplored'}}),
    rows=>rows[0].x=0,
    rows=>rows[0].x=80,
]) {
    const record=structuredClone(base);
    change(record.game.parts.presentation.drawnGlyphs);
    await assert.rejects(importLivesnap(record),/drawn glyph/);
}

// Older JS records represented class glyphs with their generic object type.
for (const detail of [{kind:'object class',objectClass:'potion'}, {kind:'object',object:'generic potion'}]) {
    const record = structuredClone(base);
    const tile = {x:7, y:3, glyph:{kind:'object', detail, pileTop:true}};
    record.game.parts.presentation.drawnGlyphs.unshift(tile);
    const {session} = await importLivesnap(record);
    try {
        const saved = await session.exportLivesnap();
        const drawn = saved.game.parts.presentation.drawnGlyphs.find(({x,y}) => x===tile.x && y===tile.y);
        assert.deepEqual(drawn.glyph, {kind:'object',detail:{kind:'object class',objectClass:'potion'},pileTop:true});
    } finally { await session.close(); }
}

// A missing glyph list requests a redraw. An empty one requests remembered terrain.
for (const drawn of [undefined, null, []]) {
    const record = structuredClone(base), presentation = record.game.parts.presentation;
    if (drawn === undefined) delete presentation.drawnGlyphs;
    else presentation.drawnGlyphs = drawn;
    if (drawn === null) record.game.parts.global.hero.properties.hallucination.intrinsic = '100';
    const {observation, session} = await importLivesnap(record);
    try {
        const [x,y] = record.game.parts.global.hero.position;
        assert.equal(observation.screen.cells[y+1][x-1].ch, drawn == null ? '@' : '<');
        assert.deepEqual(observation.rng, []);
        const {parts, manifest} = (await session.exportLivesnap()).game;
        assert.deepEqual(parts.global.rng,record.game.parts.global.rng);
        assert.deepEqual(parts[manifest.currentLevel].map,record.game.parts[manifest.currentLevel].map);
    } finally { await session.close(); }
}

{
    const record = structuredClone(base);
    const type = 'potion of sickness', name = 'silver ☾ label';
    record.game.parts.global.knowledge.objectTypeKnowledge[type].userName = name;
    const extension = 'org.nethack.object-type-name-bytes', raw = {'ring of hunger':[114,195,122]};
    record.game.parts.global.knowledge.objectTypeKnowledge['ring of hunger'].userName = 'r\uFFFDz';
    record.game.parts.global.extensions[extension] = raw;
    (record.game.manifest.requirements ??= []).push(extension);
    record.game.manifest.requirements.sort();
    const wand = record.game.parts.global.knowledge.objectTypeKnowledge['wand of light'];
    Object.assign(wand, {userName:'', buyPriceMinimumSeen:'7', buyPriceMaximumSeen:'9007199254740993'});
    const item = Object.values(record.game.parts.global.entities.objects).find(obj => !obj.artifact);
    Object.assign(item, {inventoryLetter:'ÿ', nameSource:'bones', ghostly:true});
    item.extra.givenName = '';
    const monster = Object.values(record.game.parts['level:1'].entities.monsters)[0];
    monster.extra.givenName = '';
    const {session} = await importLivesnap(record);
    try {
        const {parts} = (await session.exportLivesnap()).game;
        const {knowledge, entities} = parts.global;
        assert.equal(parts['level:1'].entities.monsters[monster.id].extra.givenName, '');
        assert.deepEqual(entities.objects[item.id], item);
        assert.deepEqual(parts.global.extensions[extension],raw);
        assert.equal(knowledge.objectTypeKnowledge[type].userName, name);
        assert.deepEqual(knowledge.objectTypeKnowledge['wand of light'], wand);
    } finally { await session.close(); }
}

// The tty receives one byte per key. The portable event stores the decoded wish.
{
    const {session} = await importLivesnap(base);
    let copy;
    try {
        const name = 'silver ☾ marker';
        let result = await advance(session, '\x17dagger named ' + Buffer.from(name).toString('latin1') + '\n');
        while (result.phase === 'prompt') result = await session.step(' ');
        const saved = await session.exportLivesnap(), history = saved.game.parts.global.history;
        assert.ok(history.gameLog.at(-1).text.includes(name));
        assert.ok(history.messages.some(entry => entry.text.includes(name)));
        assert.ok(history.pendingMessage.text.includes(name));
        assert.ok(history.repeatSuppressionMessage.includes(name));
        assert.deepEqual(history.wishHistory, ['dagger named ' + name]);
        assert.ok(Object.values(saved.game.parts.global.entities.objects).some(obj => obj.extra.givenName === name));
        copy = (await importLivesnap(saved)).session;
        assert.deepEqual((await copy.exportLivesnap()).game.parts.global.history, history);
        for (const key of '#chronicle\n m\x17') {
            result = await copy.step(key);
            assert.deepEqual(result, await session.step(key));
        }
        assert.ok(result.screen.cells.some(row => row.map(cell => cell.ch).join('').trim() === 'a - dagger named silver     marker'));
        for (const key of 'a\n') assert.deepEqual(await copy.step(key), await session.step(key));
    } finally { await copy?.close(); await session.close(); }
}

// NetHack compares the native wish bytes when suppressing duplicate prefixes.
{
    const {session} = await importLivesnap(base);
    let copy;
    try {
        async function wish(game, bytes) {
            let observation = await advance(game,'\x17dagger named r'+bytes+'z\n');
            while (observation.phase==='prompt') observation = await game.step(' ');
            return observation;
        }
        for (const spelling of ['\xc3','\xc2']) await wish(session,spelling);
        const saved = await session.exportLivesnap();
        copy = (await importLivesnap(saved)).session;
        for (const key of 'i\x1b\x10\x10\x10 \x1b#chronicle\n \x1b')
            assert.deepEqual(await copy.step(key), await session.step(key));
        assert.deepEqual(await wish(copy,'\xef\xbf\xbd'),await wish(session,'\xef\xbf\xbd'));
        const end = await copy.exportLivesnap();
        assert.deepEqual(end.game.parts.global.history.wishHistory,Array(3).fill('dagger named r\uFFFDz'));
        assert.deepEqual(end,await session.exportLivesnap());
        const named = Object.values(end.game.parts.global.entities.objects).find(o=>o.extensions?.['org.nethack.object-name-bytes']);
        named.extensions['org.nethack.object-name-bytes'].bytes = [0];
        await assert.rejects(importLivesnap(end), /object name bytes/);
        const malformed = structuredClone(saved);
        malformed.game.parts.global.extensions['org.nethack.message-history-bytes']['messages:999'] = [195];
        await assert.rejects(importLivesnap(malformed), /message history bytes/);
        saved.game.parts.global.extensions['org.nethack.wish-history-bytes'][0] = [0];
        await assert.rejects(importLivesnap(saved), /wish history bytes/);
    } finally { await copy?.close(); await session.close(); }
}

// A present, empty annotation is distinct from an unset name, even after Undo.
{
    const record = structuredClone(base), id = 'level:1', g = record.game.parts.global;
    g.knowledge.levelOverview[id].customName = g.dungeon.generatedLevels[id].annotation = '';
    const {session} = await importLivesnap(record);
    async function checkName(value) {
        const world = (await session.exportLivesnap()).game.parts.global;
        assert.equal(world.knowledge.levelOverview[id].customName, value);
        assert.equal(world.dungeon.generatedLevels[id].annotation, value);
    }
    try {
        await checkName('');
        await advance(session, '#annotate\nnew\n');
        await checkName('new');
        await session.step('\x1a');
        await checkName('');
        const prompt = await advance(session, '#annotate\n');
        assert.match(prompt.screen.cells[0].map(c => c.ch).join(''), /^Replace annotation "" with\?/);
        await advance(session, ' \n');
        await checkName(undefined);
        await session.step('\x1a');
        await checkName('');
        await advance(session, '#redo\n');
        await checkName(undefined);
    } finally {
        await session.close();
    }
}

// The overview and generated-level record share the player's annotation.
{
    const {session} = await importLivesnap(base);
    let copy;
    try {
        const name = 'silver ☾ marker';
        await advance(session, '#annotate\n' + Buffer.from(name).toString('latin1') + '\n');
        await advance(session, '\x1610\n#annotate\ntenth\xc3floor\n\x162\n#annotate\nsecond floor\n');
        const saved = await session.exportLivesnap(), world = saved.game.parts.global;
        assert.equal(world.knowledge.levelOverview['level:1'].customName, name);
        assert.equal(world.dungeon.generatedLevels['level:1'].annotation, name);
        const extension='org.nethack.level-annotation-bytes';
        assert.deepEqual(world.extensions[extension],{'level:10':[...Buffer.from('tenth\xc3floor','latin1')]});
        world.knowledge.levelOverview=Object.fromEntries(Object.entries(world.knowledge.levelOverview).reverse());
        copy = (await importLivesnap(saved)).session;
        for (const key of '#overview\n ') assert.deepEqual(await copy.step(key), await session.step(key));
        for (const id of ['level:2','level:1']) {
            const invalid = structuredClone(saved), g = invalid.game.parts.global;
            g.knowledge.levelOverview[id].customName = g.dungeon.generatedLevels[id].annotation = 'east\0vault';
            await assert.rejects(importLivesnap(invalid), /level annotation contains NUL/);
        }
    } finally { await copy?.close(); await session.close(); }
}

// A migrating egg uses the species slot for either the recipient's traits or the hatchling.
{
    const save = structuredClone(base), global = save.game.parts.global;
    const item = global.entities.objects['object:51'], origin = save.game.parts['level:1'].identity;
    global.hero.inventory = global.hero.inventory.filter(id => id !== item.id);
    global.ordering.migratingObjects = [item.id];
    item.type = 'egg';
    item.weight = 1;
    item.placement = {kind:'migrating', destination:null, migrationOrigin:origin, arrival:'random location',
        toSpecies:true, migrationTraits:['orc','giant']};
    async function roundTrip() {
        const {session} = await importLivesnap(save);
        try {
            for (const keys of ['\x12','\x1a','#redo\n']) {
                await advance(session,keys);
                assert.deepEqual((await session.exportLivesnap()).game.parts.global.entities.objects[item.id], item);
            }
        }
        finally { await session.close(); }
    }
    await roundTrip();
    Object.assign(item.placement,{doNotBreak:true,doNotScatter:true,leftovers:true});
    await roundTrip();
    item.wornMask = '256';
    await assert.rejects(() => importLivesnap(save), /migrating object has equipment bits/);
    item.wornMask = '0';
    for (const bad of [{toSpecies:true,migrationTraits:[]}, {toSpecies:false,migrationTraits:['orc']},
        {toSpecies:true,migrationTraits:['giant','orc']}]) {
        const invalid = structuredClone(save);
        Object.assign(invalid.game.parts.global.entities.objects[item.id].placement,bad);
        await assert.rejects(() => importLivesnap(invalid), /migration traits/);
    }
    item.species = 'cockatrice';
    await assert.rejects(() => importLivesnap(save), /species-targeted migration/);
    delete item.placement.toSpecies;
    delete item.placement.migrationTraits;
    item.placement.destination = origin;
    await roundTrip();
    item.type = 'saddle';
    item.weight = 200;
    delete item.species;
    item.unmodeledState = {corpsenm:777};
    await roundTrip();
}

// The drop refusal distinguishes a whole stack from a partial stack of cursed loadstones.
{
    const {session} = await importLivesnap(base);
    let copy;
    try {
        await advance(session, '\x173 cursed loadstones\n');
        const save = await session.exportLivesnap();
        const stone = Object.values(save.game.parts.global.entities.objects).find(o => o.type === 'loadstone');
        const letter = stone.inventoryLetter;
        copy = (await importLivesnap(save)).session;
        for (const command of ['d' + letter, 'd2' + letter]) {
            const expected = await advance(session, command);
            assert.deepEqual(await advance(copy, command), expected);
            const message = expected.screen.cells[0].map(cell => cell.ch).join('').trim();
            assert.equal(message, 'For some reason, you cannot drop ' + (command.length === 3 ? 'any of ' : '') + 'the stones!');
        }
        await copy.close();
        await advance(session, '#adjust\n2' + letter + '\x1b');
        const adjusted = await session.exportLivesnap();
        assert.equal(adjusted.game.parts.global.entities.objects[stone.id].unmodeledState.corpsenm, 2);
        copy = (await importLivesnap(adjusted)).session;
        assert.deepEqual(await advance(copy, 'd' + letter), await advance(session, 'd' + letter));
    } finally { await copy?.close(); await session.close(); }
}

// A floor boulder's temporary push flag must be clear at the next native sanity check.
{
    const config = {...base.config, nethackrc:base.config.nethackrc + 'OPTIONS=sanity_check,!legacy\n'};
    const {session} = await createSession(config);
    let copy;
    try {
        await advance(session, ' \x17boulder\n');
        const save = await session.exportLivesnap();
        const boulder = Object.values(save.game.parts['level:1'].entities.objects).find(o => o.type === 'boulder');
        copy = (await importLivesnap(save)).session;
        assert.deepEqual(await copy.step('s'), await session.step('s'));
        boulder.unmodeledState = {corpsenm:1};
        await assert.rejects(() => importLivesnap(save), /boulder push flag/);
    } finally { await copy?.close(); await session.close(); }
}

// Inventory merging compares spe even for potions whose wire fields describe only their origin.
{
    const {session} = await importLivesnap(base);
    let copy;
    try {
        await advance(session,'\x17uncursed +7 potion of fruit juice\n');
        const saved = await session.exportLivesnap();
        const potions = r => Object.values(r.game.parts.global.entities.objects).filter(o => o.type === 'potion of fruit juice');
        assert.equal(potions(saved)[0].unmodeledState.spe,7);
        copy = (await importLivesnap(saved)).session;
        for (const key of '\x17uncursed +0 potion of fruit juice\n')
            assert.deepEqual(await copy.step(key), await session.step(key));
        assert.equal(potions(await copy.exportLivesnap()).length,2);
    } finally { await copy?.close(); await session.close(); }
}

// A dropped lamp and a luminous monster share the level's light chain.
{
    const {session}=await importLivesnap(base);
    try{
        await advance(session,'\x17lit oil lamp\n');
        const carried=await session.exportLivesnap();
        const lamp=Object.values(carried.game.parts.global.entities.objects).find(o=>o.type==='oil lamp');
        const light=carried.game.parts.global.entities.lightSources['light:'+lamp.id];
        for (const radius of [16,65539]) {
            light.radius=radius;
            await assert.rejects(importLivesnap(carried),/Invalid Livesnap light radius/);
        }
        light.radius=15;
        const brightest=await importLivesnap(carried);
        try { assert.equal((await brightest.session.exportLivesnap()).game.parts.global.entities.lightSources[light.id].radius,15); }
        finally { await brightest.session.close(); }
        delete light.target;
        light.heroAttached=true;
        await assert.rejects(async()=>importLivesnap(carried),/Invalid Livesnap hero light/);
        await advance(session,'d'+lamp.inventoryLetter+'\x07tame yellow light\n');
        const saved=await session.exportLivesnap();
        for(const damage of [
            q=>q.pop(), q=>q.push(q[0]), (q,l)=>l.ordering.lightSources.reverse(),
            (q,l)=>{Object.values(l.entities.lightSources)[0].heroAttached=true;},
            (q,l)=>{
                const lights=Object.values(l.entities.lightSources);
                lights[0].target=lights[1].target;
            },
        ]){
            const invalid=structuredClone(saved);
            damage(invalid.game.parts.global.ordering.lightSources,invalid.game.parts['level:1']);
            await assert.rejects(async()=>importLivesnap(invalid),/Invalid Livesnap .*light/);
        }
    }finally{await session.close();}
}

// The monster species of a glob is implicit in its portable object type.
{
    const {session} = await importLivesnap(base);
    let copy;
    try {
        let result = await advance(session, '\x17glob of green slime\n');
        while (result.phase === 'prompt') result = await session.step(' ');
        const saved = await session.exportLivesnap();
        const glob = Object.values(saved.game.parts.global.entities.objects).find(o => o.type === 'glob of green slime');
        const ordinary = Object.values(saved.game.parts.global.entities.objects).find(o => !o.globby);
        for (const [object, fields] of [[ordinary,{billingWeight:31}], [glob,{associatedIdentity:'monster:11'}],
            ...[0,-1,2**32].map(billingWeight => [glob,{billingWeight}])]) {
            const invalid = structuredClone(saved);
            Object.assign(invalid.game.parts.global.entities.objects[object.id].extra,fields);
            await assert.rejects(() => importLivesnap(invalid), /Invalid Livesnap object billing/);
        }
        glob.extra.billingWeight = 23;
        copy = (await importLivesnap(saved)).session;
        assert.deepEqual(await copy.step('\x12'), await session.step('\x12'));
        assert.equal((await copy.exportLivesnap()).game.parts.global.entities.objects[glob.id].extra.billingWeight,23);
        for (const key of 'e' + glob.inventoryLetter) assert.deepEqual(await copy.step(key), await session.step(key));
    } finally { await copy?.close(); await session.close(); }
}

const entered = await advance(original.session, '\x162\n');
const record = await original.session.exportLivesnap();
assert.deepEqual(record.game.manifest.levels.map(level=>level.levelId), ['level:1','level:2']);
const invalidDeparture = structuredClone(record);
invalidDeparture.game.parts['level:1'].lastActiveMove = '18446744073709551616';
await assert.rejects(importLivesnap(invalidDeparture), /turn counter outside native range/);
invalidDeparture.game.parts['level:1'].lastActiveMove = String(BigInt(record.game.parts.global.time.moves) + 1n);
await assert.rejects(importLivesnap(invalidDeparture), /level last active move is in the future/);
const reversedLevels = structuredClone(record);
reversedLevels.game.manifest.levels.reverse();
await assert.rejects(importLivesnap(reversedLevels), /manifest level order/);
const nullableArrival = structuredClone(record);
nullableArrival.game.parts['level:1'].arrival = {upDestination:null};
nullableArrival.game.parts['level:2'].arrival = {downDestination:null};
const legacyMemory = nullableArrival.game.parts['level:1'].map.memory;
for (const [key,empty,value] of [['background','unexplored','tree'], ['object',null,'dagger'],
    ['objectColor',null,'red'], ['trap',null,'pit'], ['invisibleMonster',false,true]]) {
    legacyMemory[key] = Array(1680).fill(empty);
    legacyMemory[key][1679] = value;
}
const unseen = legacyMemory.lastSeenTerrain.indexOf('stone');
legacyMemory.lastSeenTerrain[unseen] = null;
const alternate = await importLivesnap(nullableArrival);
assert.equal(legacyMemory.lastSeenTerrain[unseen], null);
// The caller still owns its input, including the legacy columns normalized by import.
assert.equal(legacyMemory.object[1679], 'dagger');
legacyMemory.rememberedGlyph[0] = {kind:'warning',level:4};
assert.deepEqual((await alternate.session.exportLivesnap()).game.parts['level:1'].map.memory,
    record.game.parts['level:1'].map.memory);
const restored = await importLivesnap(record);
assert.deepEqual(restored.observation, {...entered, rng:[], animationFrames:[]});
for (const key of '.\x161\n.') {
    const expected = await original.session.step(key);
    assert.deepEqual(await restored.session.step(key),expected);
    assert.deepEqual(await alternate.session.step(key),expected);
}
const roundTrip = await alternate.session.exportLivesnap();
for (const id of ['level:1','level:2'])
    assert.deepEqual(roundTrip.game.parts[id].arrival,nullableArrival.game.parts[id].arrival);
await alternate.session.close();
await original.session.close();
await restored.session.close();

{
    const config = {seed:103, datetime:'20000110090000', tzOffset:300,
        nethackrc:'OPTIONS=name:Sir,role:Knight,race:human,gender:male,align:lawful\n'};
    const {session} = await createSession(config);
    const history = 'org.nethack.saddle-carrier-history';
    const saddle = save => Object.values(save.game.parts['level:1'].entities.objects).find(o => o.type === 'saddle');
    try {
        await advance(session,'  sn');
        const save = await session.exportLivesnap(), item = saddle(save);
        assert.deepEqual(item.extensions[history], {formerCarrier:item.placement.monster.$ref.split('/').at(-1)});
        assert.ok(!save.game.manifest.requirements?.includes(history));
        const copy = await importLivesnap(save);
        try { assert.deepEqual(saddle(await copy.session.exportLivesnap()), item); }
        finally { await copy.session.close(); }
        const listed = structuredClone(save);
        listed.game.manifest.requirements = [history];
        await (await importLivesnap(listed)).session.close();
        for (const edit of [
            obj => { obj.extensions[history].formerCarrier = 'monster:777'; },
            obj => { obj.extensions[history].ignored = true; },
            obj => { obj.unmodeledState = {corpsenm:777}; },
            (obj,record) => { record.game.parts.global.extensions = {...record.game.parts.global.extensions,...obj.extensions}; },
        ]) {
            const invalid = structuredClone(save);
            edit(saddle(invalid),invalid);
            await assert.rejects(importLivesnap(invalid),/saddle carrier/);
        }
        const bones = structuredClone(save);
        delete saddle(bones).extensions;
        saddle(bones).unmodeledState = {corpsenm:777};
        const recovered = await importLivesnap(bones);
        try {
            const before = await recovered.session.exportLivesnap();
            assert.deepEqual(saddle(before),saddle(bones));
            await advance(recovered.session,'\x12');
            const after = await recovered.session.exportLivesnap();
            await advance(recovered.session,'\x1a');
            assert.deepEqual(await recovered.session.exportLivesnap(),before);
            await advance(recovered.session,'#redo\n');
            assert.deepEqual(await recovered.session.exportLivesnap(),after);
        } finally { await recovered.session.close(); }
    } finally { await session.close(); }
}

const monk=await createSession({...base.config,nethackrc:base.config.nethackrc.replace('Valkyrie','Monk')});
try {
    await advance(monk.session,' \x17blessed leather armor\nTb...Wk....');
    const saved=await monk.session.exportLivesnap(), copy=await importLivesnap(saved);
    try {
        let lines='';
        for(const key of '\x18   '){
            const page=await copy.session.step(key);
            assert.deepEqual(page,await monk.session.step(key));
            lines+=page.screen.cells.map(row=>row.map(cell=>cell.ch).join('')).join('\n');
        }
        assert.match(lines,/penalty to hit \(-20\) due to your suit/);
    } finally {await copy.session.close();}
} finally {await monk.session.close();}

const traveler=await createSession({...base.config,nethackrc:base.config.nethackrc.replace('Valkyrie','Priest')});
try {
    await advance(traveler.session,' 2_  llllll.');
    const saved=await traveler.session.exportLivesnap(), {commandContext,hero}=saved.game.parts.global;
    assert.deepEqual(hero.position,[51,5]);
    assert.deepEqual(commandContext.rememberedTravelTarget,[55,5]);
    assert.equal(hero.travelTarget,undefined);
    const copy=await importLivesnap(saved);
    try {
        for(const key of '#retravel\n')assert.deepEqual(await copy.session.step(key),await traveler.session.step(key));
        assert.deepEqual((await copy.session.exportLivesnap()).game.parts.global.hero.position,[55,5]);
    } finally {await copy.session.close();}
} finally {await traveler.session.close();}

const withLeash=structuredClone(base);
Object.assign(withLeash.game.parts.global.entities.objects['object:51'], {type:'leash',weight:12});
const walking=await importLivesnap(withLeash);
try {
    await advance(walking.session,'adh');
    const attached=await walking.session.exportLivesnap();
    assert.equal(attached.game.parts.global.entities.objects['object:51'].leashedMonster.$ref,
        'level:1#/entities/monsters/monster:46');
    const resumed=await importLivesnap(attached);
    try {
        for (const key of 'adj') assert.deepEqual(await resumed.session.step(key),await walking.session.step(key));
        assert.equal((await resumed.session.exportLivesnap()).game.parts.global.entities.objects['object:51'].leashedMonster,undefined);
    } finally { await resumed.session.close(); }
} finally { await walking.session.close(); }

// A monster interrupts the meal. Leave the ration on level one and reload on level two.
{
    const {session}=await createSession({...example.segments[0].config,seed:2026,historyLimit:250,
        nethackrc:'OPTIONS=name:Zora,role:Valkyrie,race:human,gender:female,align:neutral\n'
            +'OPTIONS=!tutorial,!legacy,pettype:none,playmode:debug\n'});
    try {
        await advance(session,'\x07hostile grid bug\neddd \x162\n');
        const saved=await session.exportLivesnap(), meal=saved.game.parts.global.commandContext.meal;
        assert.equal(saved.game.manifest.currentLevel,'level:2');
        assert.equal(meal.object.$ref,'level:1#/entities/objects/object:50');
        const copy=await importLivesnap(saved);
        try {
            await advance(session,'\x12'.repeat(130)+'\x163\n'+'\x12'.repeat(124)+'125\x1a');
            for(const key of '\x161\n')assert.deepEqual(await copy.session.step(key),await session.step(key));
            assert.deepEqual((await session.exportLivesnap()).game.parts.global.commandContext.meal.object,meal.object);
            for(const key of '\x14  '+'h'.repeat(40)+'jjj.   , ed ')
                assert.deepEqual(await copy.session.step(key),await session.step(key));
            const resumed=(await copy.session.exportLivesnap()).game.parts.global.commandContext.meal;
            const branch=(await session.exportLivesnap()).game.parts.global;
            assert.equal(branch.hero.conduct.reserved1,1);
            assert.deepEqual(branch.commandContext.meal,resumed);
            assert.equal(resumed.usedTurns,3);
            assert.equal(resumed.requiredTurns,5);
        } finally {await copy.session.close();}
    } finally {await session.close();}
}

// A named cursed horn causes fatal sickness. Its original input bytes reach the tombstone.
{
    const {session}=await createSession({...example.segments[0].config,seed:2026,
        nethackrc:'OPTIONS=name:Zora,role:Valkyrie,race:human,gender:female,align:neutral\n'
            +'OPTIONS=!tutorial,!legacy,pettype:none,playmode:debug\nOPTIONS=!safe_wait\n'});
    try {
        await advance(session,'\x17cursed unicorn horn named Q'+'\xe9'.repeat(10)+'Z\naeaeaeae aeae');
        const saved=await session.exportLivesnap(), cap='org.nethack.killer-name-bytes';
        assert.ok(saved.game.parts.global.extensions[cap][0].includes(0xe9));
        const copy=await importLivesnap(saved);
        try {
            for(const key of '.'.repeat(22)+' ynnnnn  ')
                assert.deepEqual(await copy.session.step(key),await session.step(key));
        } finally {await copy.session.close();}
    } finally {await session.close();}
}

// Saving while away from a frozen level must preserve its absolute deadline.
const frozen=structuredClone(base);
frozen.game.parts['level:1'].flags.stasisUntilMove='100';
const files=new Map(), storage={getItem:key=>files.get(key),setItem:(key,value)=>files.set(key,value)};
const away=await importLivesnap(frozen,frozen.config,{storage});
let inactiveLevel;
try {
    await advance(away.session,'\x162\n.....');
    const saved=await away.session.exportLivesnap();
    assert.equal(saved.game.manifest.currentLevel,'level:2');
    inactiveLevel=saved.game.parts['level:1'];
    for (const [level,other] of [['level:1','level:2'],['level:2','level:1']]) {
        const record=structuredClone(saved), parts=record.game.parts;
        const id=Object.keys(parts[other].entities.monsters)[0];
        parts[level].rooms['room:0'].resident={$ref:other+'#/entities/monsters/'+id};
        await assert.rejects(importLivesnap(record), /nonlocal room resident/);
    }
    for(const [owner,item,target] of [['global','object:51','level:1'],['level:2','object:79','level:1'],['level:1','object:4','level:2']]){
        const record=structuredClone(saved), parts=record.game.parts;
        const pet=Object.values(parts[target].entities.monsters)[0];
        pet.statuses.leashed=true;
        const leashedMonster={$ref:target+'#/entities/monsters/'+pet.id};
        Object.assign(parts[owner].entities.objects[item],{type:'leash',weight:12,leashedMonster});
        const {session}=await importLivesnap(record);
        try {
            for(const keys of ['.', '\x1a', '#redo\n']){
                await advance(session,keys);
                const copy=await session.exportLivesnap();
                assert.deepEqual(copy.game.parts[owner].entities.objects[item].leashedMonster,leashedMonster);
                await (await importLivesnap(copy)).session.close();
            }
        } finally { await session.close(); }
    }
    await checkCachedLeash(saved,'leash');
    saved.game.manifest.levels.find(level=>level.levelId==='level:1').roomOrder.push('room:999');
    saved.game.manifest.ruleset.name='edited by caller';
    await away.session.step('\x12');
    const later=await away.session.exportLivesnap();
    assert.deepEqual(later.game.parts['level:1'],inactiveLevel);
    assert.equal(later.game.manifest.ruleset.name,'NetHack');
    // Public snapshots may share the encoded inactive level, never a caller's parsed copy.
    later.game.parts['level:1'].roomOrder.length=0;
    later.config.seed++;
    for (const keys of ['', '\x1a', '#redo 1\n']) {
        await advance(away.session,keys);
        const copy=await away.session.exportLivesnap();
        assert.deepEqual(copy.game.parts['level:1'],inactiveLevel);
        assert.deepEqual(copy.config,saved.config);
        copy.config.seed++;
        copy.game.parts['level:1'].map.columns.terrain[0]='edited by caller';
    }
    assert.equal((await advance(away.session,'Sy')).phase,'terminal');
} finally {await away.session.close();}
const resumed=await createSession(frozen.config,{storage});
try {
    let obs=resumed.observation;
    for(let i=0;i<10 && obs.phase==='prompt';i++)obs=await resumed.session.step(' ');
    assert.equal(obs.phase,'command');
    assert.deepEqual((await resumed.session.exportLivesnap()).game.parts['level:1'],inactiveLevel);
    await advance(resumed.session,'\x161\n');
    const returned=await resumed.session.exportLivesnap();
    assert.equal(returned.game.manifest.currentLevel,'level:1');
    assert.equal(returned.game.parts['level:1'].flags.stasisUntilMove,'100');
} finally {await resumed.session.close();}

// Change facts the engine must consume independently of the original inputs.
const changed = structuredClone(base);
const global = changed.game.parts.global;
global.progress.immediateKiller = {format:'killed by an',name:'fox called 雪'};
global.progress.delayedKillers = [{property:'petrification',format:'killed by',name:'cockatrice called Pêche ☾'}];
global.dungeon.dungeons['Fort Ludios'].prototype = 'café';
global.dungeon.specialLevels['special:1'].key = 'îlot';
global.dungeon.specialLevels['special:1'].bonesKey = 'ÿ';
global.dungeon.specialLevels['special:1'].variantCount = 255;
global.hero.health.current = 6;
global.gameplayFlags.terrainStatus = true;
for (const key of ['wand of light','spellbook of blank paper'])
    global.staticOverlays.objectDefinitions[key].directionBehavior='none';
global.rng.core.results[global.rng.core.remaining-1] = '0000000000000003';
const levelFacts = changed.game.parts['level:1'].entities;
const untracked = Object.values(levelFacts.monsters)[0];
delete untracked.track;
levelFacts.shopDamage = [
    {createdMove:'1',repairCost:'500',position:[14,6],originalTerrain:{terrain:'door',doorState:'locked',doorTrapped:true}},
    {createdMove:'1',repairCost:'7',position:[13,6],originalTerrain:{terrain:'room',terrainTransitionResidue:8}},
];
{
    const bad=structuredClone(changed);
    const damage=bad.game.parts['level:1'].entities.shopDamage[0];
    for(const position of [[65550,6],[14,65542],[0,6],[14,-1]]){
        damage.position=position;
        await assert.rejects(async()=>importLivesnap(bad),/shop damage position/);
    }
    damage.position=[14,6];
    for(const field of ['createdMove','repairCost']){
        for(const value of ['9223372036854775808','-9223372036854775809']){
            damage[field]=value;
            await assert.rejects(()=>importLivesnap(bad),/shop damage outside native range/);
        }
        damage[field]=levelFacts.shopDamage[0][field];
    }
    const savedDoor=damage.originalTerrain;
    savedDoor.terrainTransitionResidue=8;
    await assert.rejects(()=>importLivesnap(bad),/overlaps named terrain flags/);
    delete savedDoor.terrainTransitionResidue;
    delete savedDoor.doorState;
    await assert.rejects(()=>importLivesnap(bad),/Missing Livesnap doorState/);
}
levelFacts.cemetery = [
    {who:'Renée-Wiz-Elf-Mal-Cha',deathReason:'killed by a fox called Snow ☾',deathDatetime:'20260201000001',position:[7,5]},
    {who:'Other-Mon-Hum-Fem-Law',deathReason:'killed by a gnome',deathDatetime:'20260101000000',position:[3,11],known:true},
];
{
    // Same decoded text, distinct bytes per list, row and field.
    const record = structuredClone(base);
    const bytes = 'org.nethack.cemetery-text-bytes';
    const level = record.game.parts['level:1'], world = record.game.parts.global;
    const graves = [0,1].map(i => ({
        who:'\uFFFD', deathReason:'\uFFFD', deathDatetime:'20260201000001',
        position:[7+i,5], ...(i && {known:true})
    }));
    level.entities.cemetery = graves;
    world.knowledge.levelOverview['level:1'].finalRestingPlaces = structuredClone(graves);
    record.game.manifest.requirements = [bytes];
    for (const [i,part] of [level,world].entries()) {
        (part.extensions ??= {})[bytes] = {
            'level:1:0:who':[128+i], 'level:1:0:deathReason':[130+i],
            'level:1:1:who':[132+i], 'level:1:1:deathReason':[134+i]
        };
    }
    const {session} = await importLivesnap(record);
    try {
        const first = await session.exportLivesnap();
        for (const id of ['global','level:1'])
            assert.deepEqual(first.game.parts[id].extensions[bytes],record.game.parts[id].extensions[bytes]);
        await session.step('s');
        await session.step('\x1a');
        assert.deepEqual(await session.exportLivesnap(),first);
        const copy = await importLivesnap(first);
        try { assert.deepEqual(await copy.session.exportLivesnap(),first); }
        finally { await copy.session.close(); }
    } finally { await session.close(); }
}
{
    const arrival = structuredClone(base), key = 'org.nethack.overview-cemetery-fallback';
    for (const field of [{position:[65543,5]}, {who:'Ada\0other'}, {deathReason:'fox\0other'}, {deathDatetime:'2026'}]) {
        arrival.game.parts['level:1'].entities.cemetery = [{...levelFacts.cemetery[0], ...field}];
        await assert.rejects(async () => importLivesnap(arrival), /cemetery entry/);
    }
    arrival.game.parts['level:1'].entities.cemetery = structuredClone(levelFacts.cemetery);
    const {session} = await importLivesnap(arrival);
    try {
        const save = await session.exportLivesnap();
        // The overview copies the level cemetery, as FIELDS.md 11.2 specifies, without a private marker.
        assert.equal(save.game.parts.global.extensions?.[key], undefined);
        assert.deepEqual(save.game.parts.global.knowledge.levelOverview['level:1'].finalRestingPlaces,
            save.game.parts['level:1'].entities.cemetery);
        const copy = await importLivesnap(save);
        try { assert.deepEqual(await copy.session.exportLivesnap(), save); }
        finally { await copy.session.close(); }
    } finally { await session.close(); }
}
{
    const arrival = structuredClone(base);
    delete arrival.game.parts.global.knowledge.levelOverview;
    const {session} = await importLivesnap(arrival);
    try { assert.deepEqual((await session.exportLivesnap()).game.parts.global.knowledge.levelOverview ?? {}, {}); }
    finally { await session.close(); }
}
{
    const arrival = structuredClone(base), {dungeon,identity} = arrival.game.parts.global;
    for (const key of ['branches','branchOrder','specialLevels','specialLevelOrder']) delete dungeon[key];
    identity.nextDungeonBranch = '0';
    const {session} = await importLivesnap(arrival);
    try {
        const saved = (await session.exportLivesnap()).game.parts.global.dungeon;
        assert.deepEqual(saved.branchOrder ?? [], []);
        assert.deepEqual(saved.specialLevelOrder ?? [], []);
    } finally { await session.close(); }
}
const remembered = global.knowledge.levelOverview['level:1'].finalRestingPlaces = structuredClone(levelFacts.cemetery);
remembered[0].known = true;
// A cloud formed behind another one can block paths before it affects the view.
{
    const record = structuredClone(base), level = record.game.parts['level:1'];
    const key = 'org.nethack.pending-cloud-occlusion';
    record.game.manifest.requirements = [key];
    level.regionAllocationCapacity = 10;
    level.entities.regions = {};
    level.ordering.regions = ['region:1','region:2'];
    for (const [i,id] of level.ordering.regions.entries()) {
        level.entities.regions[id] = {id,kind:'gas cloud',attachment:{kind:'none'},damage:0,
            displaySymbol:'cloud',visible:true,monsterRosterCapacity:0,
            rectangles:[{lowX:5+i,highX:5+i,lowY:6,highY:6}]};
    }
    const pending = level.entities.regions['region:2'];
    // A second rectangle need not be adjacent to the first. Retain signed
    // native coordinates even when the rectangle falls outside the map.
    pending.rectangles.push({lowX:-32768,highX:-1,lowY:21,highY:32767});
    pending.extensions = {[key]:{pending:false}};
    await assert.rejects(importLivesnap(record), /pending cloud/);
    pending.extensions[key].pending = true;
    const {session} = await importLivesnap(record);
    const marked = async () => (await session.exportLivesnap()).game.parts['level:1']
        .entities.regions['region:2'].extensions?.[key];
    try {
        assert.deepEqual(await marked(), {pending:true});
        assert.deepEqual((await session.exportLivesnap()).game.parts['level:1']
            .entities.regions['region:2'].rectangles,pending.rectangles);
        const redraw = await session.step('\x12');
        assert.equal(await marked(), undefined);
        await session.step('\x1a');
        assert.deepEqual(await marked(), {pending:true});
        assert.deepEqual((await session.exportLivesnap()).game.parts['level:1']
            .entities.regions['region:2'].rectangles,pending.rectangles);
        let redo;
        for (const k of '#redo\n') redo = await session.step(k);
        assert.deepEqual(redo.screen, redraw.screen);
        assert.equal(await marked(), undefined);
    } finally { await session.close(); }
}
// A distant gas cloud expires on the first turn. Its roster still reserves
// five slots, and the answered targeting message has no pending history line.
const cloud = {id:'region:1', kind:'gas cloud', rectangles:[{lowX:68,lowY:8,highX:69,highY:10}],
    attachment:{kind:'none'}, displaySymbol:'poison cloud', damage:2, visible:true, blamedOnHero:true,
    enterMessage:'Entrée ☾', leaveMessage:'Sortie 雪', expirationMove:global.time.moves, monsterRosterCapacity:5};
const cloudLevel = changed.game.parts['level:1'];
cloudLevel.entities.regions = {[cloud.id]:cloud};
cloudLevel.ordering.regions = [cloud.id];
cloudLevel.regionAllocationCapacity = 10;
for (const patch of [{damage:2**32}, {monsterRosterCapacity:65536},
    {enterMessage:'before\0after'}, {leaveMessage:'\0'}, {monstersInside:['object:99']},
    {monstersInside:['monster:4294967300']}, {monstersInside:['monster:0']},
    {expirationMove:String(BigInt(global.time.moves)-1n)}, {expirationMove:'-9223372036854775808'},
    {rectangles:[{lowX:65540,lowY:8,highX:65542,highY:10}]}]) {
    const bad = structuredClone(changed);
    Object.assign(bad.game.parts['level:1'].entities.regions[cloud.id],patch);
    await assert.rejects(()=>importLivesnap(bad),/gas cloud|region roster capacity|region expiration/);
}
delete global.history.pendingMessage;
changed.game.parts.presentation.messageWindow = {currentMessages:['│        the interior of a monster or a wall (wall)\nMap symbols: └──┘ and ·']};
const edited = await importLivesnap(changed);
assert.match(edited.observation.screen.cells.at(-1).map(cell=>cell.ch).join(''), /Stairs/);
const reexport = await edited.session.exportLivesnap();
assert.equal(reexport.game.parts.global.dungeon.dungeons['Fort Ludios'].prototype, 'café');
assert.equal(reexport.game.parts.global.dungeon.specialLevels['special:1'].key, 'îlot');
assert.equal(reexport.game.parts.global.dungeon.specialLevels['special:1'].bonesKey, 'ÿ');
assert.equal(reexport.game.parts.global.dungeon.specialLevels['special:1'].variantCount, 255);
assert.deepEqual(reexport.game.parts.global.progress.immediateKiller,global.progress.immediateKiller);
assert.deepEqual(reexport.game.parts.global.progress.delayedKillers,global.progress.delayedKillers);
for (const key of ['wand of light','spellbook of blank paper'])
    assert.equal(reexport.game.parts.global.staticOverlays.objectDefinitions[key].directionBehavior,
        base.game.parts.global.staticOverlays.objectDefinitions[key].directionBehavior);
assert.deepEqual(reexport.game.parts['level:1'].entities.monsters[untracked.id].track, [[0,0],[0,0],[0,0],[0,0]]);
assert.deepEqual(reexport.game.parts['level:1'].entities.regions[cloud.id],cloud);
assert.deepEqual(reexport.game.parts.presentation.messageWindow,changed.game.parts.presentation.messageWindow);
assert.deepEqual(reexport.game.parts['level:1'].entities.shopDamage,levelFacts.shopDamage);
assert.deepEqual(reexport.game.parts['level:1'].entities.cemetery,levelFacts.cemetery);
assert.deepEqual(reexport.game.parts.global.knowledge.levelOverview['level:1'].finalRestingPlaces,remembered);
assert.match(edited.observation.screen.cells.at(-1).map(cell=>cell.ch).join(''), /HP:6\(16\)/);
assert.equal((await edited.session.step('l')).rng[0], 'rn2(5)=3');
assert.equal((await edited.session.exportLivesnap()).game.parts['level:1'].entities.regions,undefined);
assert.deepEqual((await edited.session.step('\x1a')).screen, edited.observation.screen);
assert.deepEqual((await edited.session.exportLivesnap()).game.parts['level:1'].entities.regions[cloud.id],cloud);
assert.equal((await edited.session.step('.')).turn, edited.observation.turn+1);
await edited.session.close();

const scripted = structuredClone(base);
const directory = scripted.game.parts.global.dungeon;
directory.dungeons[directory.mainDungeon].displayName = 'The Depths';
directory.dungeons[directory.minesDungeon].displayName = 'The Mines';
scripted.game.parts.global.commandContext.repeatCommand = [{kind:'command',command:'name'}];
const script = scripted.game.parts.global.scriptState.data;
script.callbacks = {commandBefore:['tutorial command filter'], levelEnter:['tutorial enter'],
    levelLeave:['tutorial leave'], endTurn:['tutorial turn']};
script.tutorialTransitionAvailable = false;
const resumedScript = await importLivesnap(scripted);
assert.deepEqual(resumedScript.observation.rng, []);
const restoredParts = (await resumedScript.session.exportLivesnap()).game.parts;
const savedScript = restoredParts.global;
assert.deepEqual(savedScript.dungeon, directory);
assert.equal(restoredParts[savedScript.hero.level].identity.dungeon, directory.mainDungeon);
assert.deepEqual(savedScript.commandContext.repeatCommand, scripted.game.parts.global.commandContext.repeatCommand);
assert.deepEqual(savedScript.scriptState.data, script);
assert.deepEqual(savedScript.rng, scripted.game.parts.global.rng);
await resumedScript.session.close();

// Keep feature directory order independent of insertion order, including after a rewind.
{
    const record = structuredClone(base), level = record.game.parts['level:1'];
    const {entities, ordering} = level;
    ordering.stairs.reverse();
    const traps = [
        {type:'teleportation trap',destinationPosition:[7,6]},
        {type:'hole',destinationLevel:'level:2'},
        {type:'squeaky board',noteIndex:11},
        {type:'rolling boulder trap',launchPosition:[10,5],secondaryLaunchPosition:[12,5]}
    ];
    const engravings = ['short','much longer'].map(actualText => ({
        type:'dust',completionMove:'1',actualText,recoverableText:'  '+actualText,
        rememberedText:'r',recoverableRememberedText:'  r',pristineText:actualText
    }));
    for (const [kind,rows,y] of [['trap',traps,5],['engraving',engravings,6]]) {
        const key=kind+'s';
        entities[key]={};
        for (const [i,row] of rows.entries()) {
            const position=[8+i,y], id=kind+':'+position.join(':');
            entities[key][id]={id,position,...row};
        }
        ordering[key]=Object.keys(entities[key]).reverse();
    }
    const {session,observation}=await importLivesnap(record);
    try {
        const redraw=await session.step('\x12');
        assert.deepEqual(await session.step('\x1a'),observation);
        const saved=(await session.exportLivesnap()).game.parts['level:1'];
        for(const key of ['traps','engravings','stairs']){
            assert.deepEqual(saved.ordering[key],ordering[key]);
            assert.deepEqual(saved.entities[key],entities[key]);
        }
        let redone;
        for(const key of '#redo\n')redone=await session.step(key);
        assert.deepEqual(redone,redraw);
    } finally { await session.close(); }
}

{
    const record = structuredClone(base), level = record.game.parts[record.game.manifest.currentLevel];
    const g = record.game.parts.global, id = 'trap:4:5', tid = 'timer:'+g.identity.nextTimer;
    const trap = {id, type:'rolling boulder trap', position:[4,5], launchPosition:[2,5], secondaryLaunchPosition:[6,5]};
    (level.entities.traps ??= {})[id] = trap;
    (level.ordering.traps ??= []).push(id);
    g.identity.nextTimer = String(BigInt(g.identity.nextTimer)+1n);
    const target = {level:level.levelId, position:[4,5]};
    (g.entities.timers ??= {})[tid] = {id:tid, deadline:'99999', kind:'level', action:'melt ice', target};
    (g.scheduler.timerQueue ??= []).push(tid);
    const {session} = await importLivesnap(record);
    try {
        const {parts} = (await session.exportLivesnap()).game;
        assert.deepEqual(parts[level.levelId].entities.traps[id], trap);
        assert.deepEqual(parts.global.entities.timers[tid].target, target);
    } finally { await session.close(); }
    // A bones timer can have the receiving game's next ID. Lighting a lamp then reuses it.
    const collision=structuredClone(record), globals=collision.game.parts.global;
    globals.identity.nextTimer=tid.slice(6);
    const highest='timer:18446744073709551615', alias='timer:18446744073709551614';
    globals.entities.timers[highest]={...globals.entities.timers[tid],id:highest,target:{...target,position:[5,5]}};
    globals.scheduler.timerQueue.push(highest);
    const running=await importLivesnap(collision), ext='org.nethack.timer-identities';
    try {
        await advance(running.session,'\x17oil lamp\n');
        const unlit=await running.session.exportLivesnap();
        const lamp=Object.values(unlit.game.parts.global.entities.objects).find(obj=>obj.type==='oil lamp');
        await advance(running.session,'a'+lamp.inventoryLetter);
        const lit=await running.session.exportLivesnap(), {global}=lit.game.parts;
        assert.ok(lit.game.manifest.requirements.includes(ext));
        assert.deepEqual(global.extensions[ext],{[alias]:tid});
        assert.deepEqual(global.scheduler.timerQueue,[tid,alias,highest]);
        assert.equal(global.entities.timers[alias].action,'melt ice');
        assert.equal(global.entities.timers[tid].action,'burn object');
        await running.session.step('\x1a');
        assert.deepEqual(await running.session.exportLivesnap(),unlit);
        await advance(running.session,'#redo\n');
        assert.deepEqual(await running.session.exportLivesnap(),lit);
        const copy=await importLivesnap(lit);
        try {
            assert.deepEqual(await copy.session.exportLivesnap(),lit);
            for(const key of '#timeout\n ')assert.deepEqual(await copy.session.step(key),await running.session.step(key));
        } finally { await copy.session.close(); }
        // The lamp travels with the hero while both ice timers stay on the first floor.
        for(const depth of [2,1]){
            let result=await advance(running.session,'\x16'+depth+'\n');
            for(let i=0;i<18&&result.phase==='prompt';i++)result=await running.session.step(i%2?'\x1b':' ');
            const saved=await running.session.exportLivesnap();
            assert.equal(saved.game.manifest.currentLevel,'level:'+depth);
            assert.deepEqual(saved.game.parts.global.entities.timers,global.entities.timers);
            const reloaded=await importLivesnap(saved);
            try { assert.deepEqual(await reloaded.session.exportLivesnap(),saved); }
            finally { await reloaded.session.close(); }
        }
        for(const invalid of [{[alias]:alias},{[alias]:'timer:999'},{}]){
            global.extensions[ext]=invalid;
            await assert.rejects(()=>importLivesnap(lit),/timer identity alias/);
        }
    } finally { await running.session.close(); }
    for(const [row,field] of [[trap,'launchPosition'],[trap,'secondaryLaunchPosition'],[target,'position']]){
        const before = row[field];
        row[field] = [before[0],65536+before[1]];
        await assert.rejects(async()=>importLivesnap(record), /Invalid Livesnap (trap destination|timer position)/);
        row[field] = before;
    }
    for(const deadline of ['-9223372036854775809','9223372036854775808']){
        g.entities.timers[tid].deadline = deadline;
        await assert.rejects(() => importLivesnap(record), /Invalid Livesnap timer deadline/);
    }
}

for (const alter of [
    (h) => h.destinationLevel = h.level,
    (h) => h.destinationType.deferred = true,
    (h) => h.destinationType.mechanism = 'stairs',
    (h) => h.travelTarget = [10,10],
    (_,c) => c.travel = true,
    (h) => h.corridorTurnBias = -3,
    (h) => h.corridorTurnBias = 3,
    (h) => h.swallowing.active = true,
]) {
    const save = structuredClone(base), {hero,commandContext} = save.game.parts.global;
    alter(hero,commandContext);
    await assert.rejects(()=>importLivesnap(save), /hero transition destination|hero travel target|corridor turn bias|missing swallower/);
}

// Active travel and the remembered cursor are separate map destinations.
{
    const save = structuredClone(base), {hero, commandContext} = save.game.parts.global;
    Object.assign(commandContext, {travel:true, runMode:'automatic travel', rememberedTravelTarget:[1,0]});
    for (const target of [[0,8], [80,1], [12,21], [1,-1]]) {
        hero.travelTarget = target;
        await assert.rejects(importLivesnap(save), /hero travel target/);
    }
    hero.travelTarget = [79,20];
    const {session} = await importLivesnap(save);
    try {
        const start = await session.exportLivesnap();
        assert.deepEqual(start.game.parts.global.hero.travelTarget, [79,20]);
        assert.deepEqual(start.game.parts.global.commandContext.rememberedTravelTarget, [1,0]);
        await session.step('\x12');
        const tip = await session.exportLivesnap();
        await session.step('\x1a');
        assert.deepEqual(await session.exportLivesnap(), start);
        await advance(session, '#redo\n');
        assert.deepEqual(await session.exportLivesnap(), tip);
    } finally { await session.close(); }
}

// A countdown requires a trap. An expired trap has no portable kind.
for (const [kind, remainingTurns] of [['pit',0], ['none',3]]) {
    const save = structuredClone(base);
    save.game.parts.global.hero.trap = {kind,remainingTurns};
    await assert.rejects(importLivesnap(save), /hero trap duration/);
}

// Merged scales and ordinary armor both occupy the body-armor bit.
{
    const save = structuredClone(base), {hero,entities} = save.game.parts.global;
    const equipment = hero.equipment, armor = equipment.shield, skin = equipment.secondaryWeapon;
    delete equipment.shield;
    delete equipment.secondaryWeapon;
    const suit = entities.objects['object:50'], scales = entities.objects['object:49'];
    Object.assign(suit,{type:'leather armor',wornMask:'1'});
    Object.assign(scales,{type:'red dragon scales',wornMask:'536870913'});
    Object.assign(equipment,{armor,skin});
    await assert.rejects(() => importLivesnap(save), /Competing Livesnap hero equipment/);
    for (const slot of ['armor','skin']) {
        const keepArmor = slot === 'armor';
        delete equipment[keepArmor ? 'skin' : 'armor'];
        equipment[slot] = keepArmor ? armor : skin;
        suit.wornMask = keepArmor ? '1' : '0';
        scales.wornMask = keepArmor ? '0' : '536870913';
        const {session} = await importLivesnap(save);
        try {
            await session.step('\x12');
            assert.deepEqual((await session.exportLivesnap()).game.parts.global.hero.equipment,equipment);
        } finally { await session.close(); }
    }
}

for (const damage of [
    record => {
        const monsters = record.game.parts['level:1'].entities.monsters;
        monsters['monster:46'].position = monsters['monster:14'].position;
    },
    record => { record.game.parts['level:1'].entities.objects['object:11'].placement.level = 'level:2'; },
    record => { delete record.game.parts['level:1'].entities.objects['object:39'].position; },
    record => { delete record.game.parts['level:1'].entities.monsters['monster:14'].position; },
    record => { record.game.parts['level:1'].entities.monsters['monster:14'].position = null; },
    record => {
        const g=record.game.parts.global, id=g.hero.inventory.pop(), bag=g.entities.objects[id];
        bag.type='sack';
        bag.contents=[id];
        bag.placement={kind:'contained',container:{$ref:'#/entities/objects/'+id}};
    },
    record => { record.game.parts.global.entities.objects['object:51'].position = [4,5]; },
    record => { Object.assign(record.game.parts.global.identity, {nextEntity:'4294967296', nextLightSource:'4294967296'}); },
    ...['mines','sokoban','castle'].map(key => record => {
        record.game.parts.global.commandContext.achievementTracking[key+'PrizeType'] = 'strange object';
    }),
    record => { record.game.parts.global.hero.achievements = [{achievement:'attained rank 2'}]; },
    record => { record.game.parts.global.hero.achievements = [{achievement:'entered Sokoban', gender:'female'}]; },
    record => { record.game.parts.global.hero.achievements = Array(2).fill({achievement:'entered a shop'}); },
    record => { record.game.parts.global.knowledge.objectDiscoveries = ['dagger','dagger']; },
    record => { record.game.parts.global.knowledge.objectDiscoveries = ['potion of blindness','dagger']; },
    record => { record.game.parts.global.knowledge.objectDiscoveries = ['strange object']; },
    record => { record.game.parts[record.game.manifest.currentLevel].ordering.stairs.pop(); },
    record => {
        const level=record.game.parts[record.game.manifest.currentLevel], id='trap:4:5';
        level.entities.traps={[id]:{id,type:'pit',position:[4,5],destinationLevel:level.levelId}};
        level.ordering.traps=[id];
    },
    record => { Object.values(record.game.parts[record.game.manifest.currentLevel].entities.stairs)[0].position=[0,0]; },
    record => { record.game.parts.global.progress.artifactDiscoveryOrder = ['Excalibur','Excalibur']; },
    record => { Object.values(record.game.parts['level:1'].entities.monsters)[0].extra.givenName = 'two\0names'; },
    record => { record.game.parts.global.knowledge.objectTypeKnowledge['wand of light'].userName = 'two\0names'; },
    record => { record.game.parts.global.knowledge.objectTypeKnowledge['wand of light'].buyPriceMinimumSeen = '7'; },
    record => { Object.assign(record.game.parts.global.knowledge.objectTypeKnowledge['wand of light'],
        {sellPriceMinimumSeen:'11', sellPriceMaximumSeen:'7'}); },
    record => { Object.assign(record.game.parts.global.knowledge.objectTypeKnowledge.dagger,
        {sellPriceMinimumSeen:'0', sellPriceMaximumSeen:'18446744073709551616'}); },
    record => { Object.assign(record.game.parts.global.knowledge.objectTypeKnowledge.dagger,
        {buyPriceMinimumSeen:'-1', buyPriceMaximumSeen:'0'}); },
    record => { Object.values(record.game.parts.global.entities.objects)[0].inventoryLetter = 'Ā'; },
    record => { Object.values(record.game.parts.global.entities.objects)[0].wornMask = '4294967296'; },
    record => { record.game.parts.global.entities.objects['object:47'].wornMask = '0'; },
    record => { delete record.game.parts.global.hero.equipment.shield; },
    record => { record.game.parts['level:1'].entities.objects['object:11'].wornMask = '256'; },
    record => { record.game.parts.global.entities.objects['object:51'].wornMask = '1048576'; },
    record => { record.game.parts.global.entities.objects['object:51'].wornMask = '8'; },
    record => { record.game.parts.global.hero.equipment.skin = record.game.parts.global.hero.equipment.shield; },
    record => { Object.values(record.game.parts['level:1'].entities.monsters)[0].wornMask = '536870912'; },
    record => { record.game.parts['level:1'].entities.monsters['monster:14'].wornMask = '4'; },
    record => { record.game.parts['level:1'].entities.monsters['monster:14'].wielded = {$ref:'#/entities/objects/object:11'}; },
    record => { Object.values(record.game.parts.global.entities.objects)[0].nameSource = 'bones'; },
    record => { record.game.parts.global.identity.nextLightSource = '1'; },
    record => { record.game.parts.global.identity.nextDungeonBranch = '8'; },
    ...['endpointA','endpointB'].map(key => record => { record.game.parts.global.dungeon.branches['branch:0'][key].position = [7,5]; }),
    record => { record.game.parts.global.commandContext.repeatCommand = [{kind:'key',character:'Ā'}]; },
    record => { record.game.parts.global.commandContext.repeatCommand = [{kind:'integer',value:2147483648}]; },
    record => { record.game.parts.global.commandContext.tipsShown = '-1'; },
    record => { record.game.parts.global.commandContext.tipsShown = '4294967296'; },
    ...['autoSelectHintWithoutConfirmationCount','autoSelectHintWithConfirmationCount','warningArtifactVisibleMonsterCount'].map(field =>
        record => { record.game.parts.global.history[field] = 2147483648; }),
    ...['pileLimit','scoreListTop','scoreListAround'].flatMap(field => [-2147483649,2147483648].map(value =>
        record => { record.game.parts.global.gameplayFlags[field] = value; })),
    ...['paranoidConfirmations','versionComponents','autoUnlockActions'].flatMap(field => ['-1','4294967296'].map(value =>
        record => { record.game.parts.global.gameplayFlags[field] = value; })),
    ...[19,129,4294967316].map(value => record => { record.game.parts.global.gameplayFlags.messageHistoryLimit = value; }),
    record => { record.game.parts.global.commandContext.wizardCount = 4294967296; },
    record => { record.game.parts.global.commandContext.unsafeWaitWarningCount = 2147483648; },
    record => { record.game.parts.global.commandContext.unsafeSearchWarningCount = 4294967296; },
    record => { record.game.parts.global.commandContext.repeatCommand = [{kind:'direction',direction:{dx:255,dy:0,dz:0}}]; },
    record => { record.game.parts.global.hero.riding.steed = {$ref:'level:1#/entities/monsters/monster:14'}; },
    record => { record.game.parts.global.hero.previousLevel = 'level:65537'; },
    record => { record.game.parts.global.dungeon.levelAnchors.oracle = 'other:1'; },
    record => { delete record.game.parts.global.dungeon.generatedLevels['level:1']; },
    record => { record.game.parts.global.dungeon.generatedLevels['level:1'].annotation = 'orphaned'; },
    record => { record.game.parts['level:1'].identity.depth++; },
    record => { record.game.parts['level:1'].identity.dungeon = 'Gehennom'; },
    record => { record.game.parts.global.dungeon.dungeons['Fort Ludios'].entryLevelNumber = 65537; },
    record => { record.game.parts.global.dungeon.dungeons['Fort Ludios'].ledgerStart--; },
    record => { record.game.parts.global.dungeon.mainDungeon = 'Sokoban'; },
    record => { record.game.parts.global.dungeon.dungeons['Fort Ludios'].prototype = 'room\0suffix'; },
    record => { record.game.parts.global.dungeon.dungeons['Fort Ludios'].bonesKey = 'AB'; },
    record => { record.game.parts.global.dungeon.specialLevels['special:1'].bonesKey = 'Ā'; },
    record => { record.game.parts.global.dungeon.branchOrder.pop(); },
    record => { record.game.parts.global.dungeon.specialLevels['special:1'].variantCount = 256; },
    record => { record.game.parts.global.dungeon.specialLevelOrder.pop(); },
    record => { record.game.parts.global.dungeon.specialLevelOrder.reverse(); },
    record => { record.game.parts.global.progress.castleTune='G'; },
    record => { record.game.parts.global.progress.castleTune='HABCD'; },
    record => { record.game.parts.global.progress.remainingOracles=['oracle 1']; },
    record => { record.game.parts.global.progress.remainingOracles=['scornful oracle','oracle 3','oracle 3']; },
    record => { record.game.parts.global.progress.immediateKiller={format:'no prefix',name:''}; },
    record => { record.game.parts.global.dungeon.branches['branch:0'].id = 'branch:77'; },
    record => { record.game.parts.global.hero.position = [400,4]; },
    record => { record.game.parts.global.unexpected = true; },
    record => { record.game.parts.global.rng.core.memory[7] = 'g'.repeat(16); },
    record => { record.game.parts.global.hero.equipment.primaryWeapon.$ref = '#/entities/objects/object:99999'; },
    record => { record.game.manifest.requirements = ['missing']; },
    record => { record.game.parts.global.gameplayFlags.inventoryClassOrder.pop(); },
    record => { const order=record.game.parts.global.gameplayFlags.inventoryClassOrder; order[0]=order[1]; },
    record => { record.game.parts.global.gameplayFlags.inventoryClassOrder[0]='venom'; },
    record => { record.game.parts.global.staticOverlays.objectDefinitions['wand of light'].directionBehavior='piercing'; },
    record => { record.game.parts.global.staticOverlays.objectDefinitions['wand of striking'].directionBehavior='none'; },
    record => { record.game.parts.global.staticOverlays.objectDefinitions['spellbook of fireball'].directionBehavior='none'; },
    record => { record.game.parts.global.staticOverlays.objectDefinitions['food ration'].directionBehavior='whacking'; },
    record => { record.game.parts.global.staticOverlays.objectDefinitions.quarterstaff.generationProbability=65536; },
    record => { const t=record.game.parts.global.staticOverlays.objectDefinitions; t.unknown=t.quarterstaff; },
    record => { const t=record.game.parts.global.staticOverlays.appearanceDefinitions; t.unknown=Object.values(t)[0]; },
    record => { const t=record.game.parts.global.staticOverlays.objectDefinitions; t.unknown=t.quarterstaff; delete t.quarterstaff; },
    record => { record.game.parts.global.knowledge.eggKnowledge={unknown:true}; },
    record => { delete record.game.parts.global.knowledge.objectTypeKnowledge.quarterstaff; },
    record => { const t=record.game.parts.global.progress.artifacts; t.unknown=Object.values(t)[0]; },
    record => { const t=record.game.parts.global.progress.monsterVitality; t.unknown=Object.values(t)[0]; },
]) {
    const invalid = structuredClone(base);
    damage(invalid);
    await assert.rejects(async () => importLivesnap(invalid), /Livesnap/);
}
// An imported landmark changes the native map display at its square while
// preserving the underlying memory glyph. Exercise the normal public adapter.
const quendor = await load('quendor.livesnap.json');
// Match the supplied sparse level directories, including levels without rooms or doors.
for (const source of [base, quendor]) {
    const {session} = await importLivesnap(source);
    try { assert.deepEqual(await session.exportLivesnap(),source); }
    finally { await session.close(); }
}
// Consultation fills a used slot with the last oracle. Keep that order across a branch.
{
    const record=structuredClone(base);
    const order=record.game.parts.global.progress.remainingOracles=['scornful oracle','oracle 20','oracle 2'];
    const {session}=await importLivesnap(record);
    try {
        for(const keys of ['', 's', '\x1a', '#redo\n','\x1as']) {
            for(const key of keys)await session.step(key);
            assert.deepEqual((await session.exportLivesnap()).game.parts.global.progress.remainingOracles,order);
        }
    } finally { await session.close(); }
    order[1]='oracle 21';
    await assert.rejects(importLivesnap(record),/oracle/);
}
// A full discovery table has no trailing zero, including the added egg artifact.
for (const source of [base, quendor]) {
    const record = structuredClone(source), progress = record.game.parts.global.progress;
    const order = progress.artifactDiscoveryOrder = Object.keys(progress.artifacts).reverse();
    const {session} = await importLivesnap(record);
    try {
        for (const command of ['', 's', '\x1a', '#redo\n']) {
            for (const key of command) await session.step(key);
            const saved = await session.exportLivesnap();
            assert.deepEqual(saved.game.parts.global.progress.artifactDiscoveryOrder, order);
        }
    } finally { await session.close(); }
}
// A limbo monster retains its migration origin even on an inactive level.
for (const source of [base, quendor]) {
    const record = structuredClone(source), level = record.game.parts['level:1'];
    const monster = Object.values(level.entities.monsters)[0];
    Object.assign(monster, {placement:'limbo', destinationLevel:'level:1', arrivalMode:'random location',
        preferredPosition:[0,0], originLevel:{...level.identity}, track:[], believedHeroPosition:[0,0],
        arrivingFromDeeperLevel:true, originWasWizardTower:true, transitState:{stillArriving:true}});
    const {session} = await importLivesnap(record);
    try {
        const saved = await session.exportLivesnap();
        const restored = saved.game.parts['level:1'].entities.monsters[monster.id];
        for (const key of ['originLevel','arrivingFromDeeperLevel','originWasWizardTower','transitState'])
            assert.deepEqual(restored[key],monster[key],key);
    } finally { await session.close(); }
    monster.originLevel.depth = 999;
    await assert.rejects(importLivesnap(record), /inconsistent level address/);
}
// Equal deadlines and a shared native timer ID across two level batches.
{
    const record = structuredClone(quendor);
    const parts = record.game.parts, g = parts.global;
    const alias = 'timer:18446744073709551615', key = 'org.nethack.timer-identities';
    g.identity.nextTimer = '100';
    g.extensions[key] = {[alias]:'timer:2'};
    record.game.manifest.requirements.push(key);
    g.scheduler.timerQueue = ['timer:90','timer:2','timer:4',alias];
    g.entities.timers = Object.fromEntries(g.scheduler.timerQueue.map((id,i) => [id,{
        id, deadline:'99999', kind:'level', action:'melt ice',
        target:{level:i<2?'level:72':'level:1',position:[5+i,5]}
    }]));
    g.ordering.lightSources = [];
    for (const name of ['level:72','level:1']) {
        const level = parts[name], monster = level.ordering.monsters[0], id = 'light:'+monster;
        level.entities.lightSources = {[id]:{id,target:{$ref:'#/entities/monsters/'+monster},radius:2}};
        level.ordering.lightSources = [id];
        g.ordering.lightSources.push({$ref:name+'#/entities/lightSources/'+id});
    }
    for (const [order,i] of [[g.scheduler.timerQueue,2],[g.ordering.lightSources,1]]) {
        [order[0],order[i]] = [order[i],order[0]];
        await assert.rejects(importLivesnap(record), /batch order/);
        [order[0],order[i]] = [order[i],order[0]];
    }
    // A second collision must use the next free identity in queue order.
    const second='timer:18446744073709551614';
    g.extensions[key][second]='timer:2';
    g.entities.timers[second]={...g.entities.timers[alias],id:second,target:{level:'level:1',position:[9,5]}};
    g.scheduler.timerQueue.push(second);
    const order=g.scheduler.timerQueue;
    [order[3],order[4]]=[second,alias];
    await assert.rejects(importLivesnap(record),/timer identity alias/);
    [order[3],order[4]]=[alias,second];
    g.extensions[key][second]=alias;
    await assert.rejects(importLivesnap(record),/timer identity alias/);
    g.extensions[key][second]='timer:2';
    const files=new Map(), storage={getItem:k=>files.get(k),setItem:(k,v)=>files.set(k,v)};
    const {session} = await importLivesnap(record,record.config,{storage});
    async function queueState(game) {
        const {game:{manifest,parts:{global}}}=await game.exportLivesnap();
        return [manifest.currentLevel,global.scheduler.timerQueue,global.entities.timers,
            global.ordering.lightSources,global.extensions[key]];
    }
    async function settle(game,obs) {
        for(let i=0;i<20 && obs.phase==='prompt';i++)obs=await game.step(' ');
        assert.equal(obs.phase,'command');
    }
    let tip;
    try {
        const saved = (await session.exportLivesnap()).game.parts.global;
        assert.deepEqual(saved.scheduler.timerQueue,g.scheduler.timerQueue);
        assert.deepEqual(saved.entities.timers,g.entities.timers);
        assert.deepEqual(saved.ordering.lightSources,g.ordering.lightSources);
        for(const command of ['\x12','\x1a','#redo\n']){
            await advance(session,command);
            const restored=(await session.exportLivesnap()).game.parts.global;
            assert.deepEqual(restored.scheduler.timerQueue,g.scheduler.timerQueue);
            assert.deepEqual(restored.extensions[key],g.extensions[key]);
        }
        // Move both queues off the active level. Undo must select the matching
        // timers and lights even after the native IDs have collided again.
        const start=await queueState(session);
        for(const n of [2,3,2])await settle(session,await advance(session,'\x16'+n+'\n'));
        tip=await queueState(session);
        assert.equal(tip[0],'level:2');
        assert.equal(tip[1].length,5);
        assert.equal(tip[3].length,2);
        await advance(session,'3\x1a');
        assert.deepEqual(await queueState(session),start);
        await advance(session,'#redo 3\n');
        assert.deepEqual(await queueState(session),tip);
        assert.equal((await advance(session,'Sy')).phase,'terminal');
    } finally { await session.close(); }
    // A revisited level lives in the native save. Its previous departure is obsolete.
    const stored=JSON.parse([...files.values()][0]).files;
    const path=Object.keys(stored).find(path=>path.startsWith('/nethack/.phase2-saves/'));
    const metadata=JSON.parse(Buffer.from(stored[path],'base64'));
    for(const rows of [metadata.frozen,metadata.queues])
        assert.deepEqual(rows.map(([id])=>id).sort(),['level:1','level:3','level:72']);
    const loaded=await createSession(record.config,{storage});
    try {
        await settle(loaded.session,loaded.observation);
        assert.deepEqual(await queueState(loaded.session),tip);
    } finally { await loaded.session.close(); }
}
{
    const record = structuredClone(quendor);
    const target = {$ref:'level:1#/entities/monsters/monster:14'};
    delete record.game.parts.global.dungeon.generatedLevels['level:1'].visited;
    record.game.parts.global.commandContext.polearm.lastTarget = target;
    const {session} = await importLivesnap(record);
    try {
        for (const [keys,level,expected] of [
            ['',72,target],['\x161\n',1,target],['\x1a',72,target],['#redo\n',1,target],
            ['\x162\n',2],['\x161\n',1]
        ]) {
            let obs = await advance(session,keys);
            for (let i=0; i<5 && obs?.phase==='prompt'; i++) obs = await session.step(' ');
            const {game} = await session.exportLivesnap();
            assert.equal(game.manifest.currentLevel,'level:'+level);
            // The arrival insurance checkpoint sets VISITED. Undo restores the earlier flag.
            assert.equal(!!game.parts.global.dungeon.generatedLevels['level:1'].visited,level!==72);
            assert.deepEqual(game.parts.global.commandContext.polearm.lastTarget,expected);
            if (keys==='#redo\n') {
                const copy = await session.exportLivesnap();
                const context = copy.game.parts.global.commandContext;
                context.digging.level = 'trap:1';
                await assert.rejects(importLivesnap(copy), /level ID/);
                context.digging.level = record.game.manifest.currentLevel;
                const {session:loaded} = await importLivesnap(copy);
                try {
                    await advance(loaded,'s\x1a');
                    assert.deepEqual((await loaded.exportLivesnap()).game.parts.global.commandContext.digging, context.digging);
                } finally { await loaded.close(); }
            }
        }
    } finally { await session.close(); }
}
// A monster can enter the Fort portal before its main-dungeon entrance is placed.
for(const seed of [2026,2020]){
    const {session}=await createSession({...base.config,seed,nethackrc:base.config.nethackrc.replace(',mods:none','')});
    let resumed;
    try {
        await advance(session,' \x16knox\n  ');
        resumed=(await importLivesnap(await session.exportLivesnap())).session;
        for(const key of ' \x1b\x1b\x12s.')
            assert.deepEqual(await resumed.step(key),await session.step(key));
        const after=await session.exportLivesnap();
        const {parts,manifest}=after.game;
        if(seed===2026) {
            const global=structuredClone(parts.global);
            assert.equal(global.ordering.migratingMonsters.length,1);
            const migrant=global.entities.monsters[global.ordering.migratingMonsters[0]];
            const save={...after,game:{...after.game,parts:{...parts,global}}};
            for(const [placement,bits] of [['migrating',0],['migrating',6],['limbo',9]]) {
                migrant.placement=placement;
                migrant.unmodeledState={mstate:bits};
                await assert.rejects(importLivesnap(save), /monster placement conflicts/);
            }
            // m_into_limbo retains MON_OFFMAP alongside MON_MIGRATING and MON_LIMBO.
            migrant.placement='limbo';
            migrant.unmodeledState={mstate:13};
            const {session:copy}=await importLivesnap(save);
            try {
                for(const keys of ['\x12','\x1a','#redo\n']) {
                    await advance(copy,keys);
                    assert.deepEqual((await copy.exportLivesnap()).game.parts.global.entities.monsters[migrant.id],migrant);
                }
            } finally { await copy.close(); }
        } else {
            // obfree gives the merged stack the ID of the 60 coins picked up.
            const id='object:572', gold=parts[manifest.currentLevel].entities.objects[id];
            assert.equal(gold.placement.kind,'monster-inventory');
            assert.equal(gold.quantity,'112');
            assert.equal(parts.global.entities.objects[id],undefined);
        }
        assert.deepEqual(await resumed.exportLivesnap(),after);
        assert.deepEqual(await advance(resumed,'\x1a.'),await advance(session,'\x1a.'));
        assert.deepEqual(await resumed.exportLivesnap(),await session.exportLivesnap());
    } finally { await resumed?.close(); await session.close(); }
}
{
    const {session} = await importLivesnap(quendor);
    let resumed;
    try {
        let obs = await advance(session,'\x16knox\n');
        for (let i=0; i<10 && obs.phase==='prompt'; i++) obs = await session.step(' ');
        assert.equal(obs.phase,'command');
        const fort = await session.exportLivesnap(), level = fort.game.parts[fort.game.manifest.currentLevel];
        const portal = Object.values(level.entities.traps).find(trap => trap.type==='magic portal');
        assert.equal(portal.destinationLevel,undefined);
        resumed = (await importLivesnap(fort)).session;
        for (const key of 'j        ') {
            obs = await session.step(key);
            assert.deepEqual(await resumed.step(key),obs);
            if (obs.phase==='terminal') break;
        }
        assert.equal(obs.phase,'terminal');
    } finally { await resumed?.close(); await session.close(); }
}
{
    const record = structuredClone(quendor);
    record.game.parts.global.progress.artifacts['mod:quendor:egg_artifact'] = {exists:true,found:true,wish:true,levelDefined:true};
    await assert.rejects(importLivesnap(record), /Conflicting Livesnap artifact origins/);
}
for (const field of ['nameKnown','encountered']) {
    const record = structuredClone(quendor);
    record.game.parts.global.knowledge.objectTypeKnowledge['mod:quendor:jeweled_egg'][field] = false;
    await assert.rejects(importLivesnap(record), /Invalid Livesnap added object knowledge/);
}
{
    const record = structuredClone(quendor);
    record.game.parts.global.progress.monsterVitality['mod:quendor:canary'].genocided = true;
    await assert.rejects(importLivesnap(record), /Invalid Livesnap genocide of mod:quendor:canary/);
}
for (const [source,target] of [['level:72','level:1'],['level:1','level:72']]) {
    const record = structuredClone(quendor), level = record.game.parts[source];
    const id = Object.keys(record.game.parts[target].entities.monsters)[0];
    const monster = {$ref:target+'#/entities/monsters/'+id};
    level.entities.regions = {[cloud.id]:{...cloud,expirationMove:null,attachment:{kind:'monster',monster}}};
    level.ordering.regions = [cloud.id];
    level.regionAllocationCapacity = 10;
    const {session} = await importLivesnap(record);
    try {
        const saved = await session.exportLivesnap(), part = saved.game.parts[source];
        const active = source === saved.game.manifest.currentLevel;
        assert.equal(part.regionAllocationCapacity, active ? 10 : 1);
        assert.equal(part.entities.regions[cloud.id].monsterRosterCapacity, active ? 5 : 0);
        assert.deepEqual(part.entities.regions[cloud.id].attachment.monster,monster);
        const copy = await importLivesnap(saved);
        await copy.session.close();
    } finally { await session.close(); }
}
{
    const record = structuredClone(quendor);
    const stateOf=save=>save.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState;
    const values = [1, 2, 3];
    delete values[1];
    values.extra = true;
    const state=Object.values(stateOf(record))[0];
    for (const invalid of [values, NaN, Infinity, -Infinity, new Date(0), new Map([['key',1]]),
        new Set([2]), Uint8Array.of(1), /pattern/, {nested:[new Map()]}]) {
        state.values = invalid;
        await assert.rejects(importLivesnap(record), /Invalid Livesnap schema/);
    }
    state.values = {nested:[null,false,{},[],1.25], constructor:'ordinary key'};
    const {session}=await importLivesnap(record);
    try { assert.deepEqual(stateOf(await session.exportLivesnap()),stateOf(record)); }
    finally { await session.close(); }
}
{
    const record = structuredClone(quendor);
    record.game.parts['level:1'].entities.cemetery = [];
    const key = 'org.nethack.overview-cemetery-fallback';
    record.game.parts.global.extensions[key] = {levels:['level:1']};
    record.game.parts.global.knowledge.levelOverview['level:1'].finalRestingPlaces = [];
    record.game.manifest.requirements.push(key);
    const {session} = await importLivesnap(record);
    try {
        const saved = await session.exportLivesnap();
        assert.deepEqual(saved.game.manifest.requirements, quendor.game.manifest.requirements);
        const copy = await importLivesnap(saved);
        await copy.session.close();
    } finally { await session.close(); }
}
for (const change of [{generationProbability:1}, {material:'plastic'}, {descriptionSource:'sack'}, {unidentifiedDescription:'bag'}]) {
    const record = structuredClone(quendor);
    Object.assign(record.game.parts.global.staticOverlays.objectDefinitions['mod:quendor:jeweled_egg'],change);
    await assert.rejects(importLivesnap(record), /Invalid Livesnap added object definition/);
}
{
    const record = structuredClone(quendor);
    const ghost = record.game.parts['level:72'].entities.monsters['monster:76'];
    ghost.species = 'ghost';
    ghost.extra.bones = {parentMonster:ghost.id,role:'valkyrie',race:'human',species:'mod:quendor:stone_guardian',
        oldAlignment:{type:'neutral',record:9,abuse:0},experienceLevelAtDeath:7,luck:3};
    const {session} = await importLivesnap(record);
    try {
        const saved = await session.exportLivesnap();
        assert.deepEqual(saved.game.parts['level:72'].entities.monsters[ghost.id].extra.bones,ghost.extra.bones);
    } finally { await session.close(); }
}
// Warm the validator, then withdraw a type that the saved level still uses.
for (const [group, suffix] of [['objectTypes', ':visitor_guide'], ['monsterTypes', ':stone_guardian']]) {
    const record = structuredClone(quendor);
    const {session} = await importLivesnap(record);
    await session.close();
    const types = record.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'];
    types[group] = types[group].filter(row => !row.key.endsWith(suffix));
    await assert.rejects(importLivesnap(record), /Invalid Livesnap schema/);
}
// Never accept a required capability and silently drop it on re-export.
for (const [key, target] of [
    ['org.example.needs-support', 'global'],
    ['org.nethack.fruit-name-bytes', 'object'],
    ['org.nethack.pending-level-regions', 'object'],
    ['org.nethack.object-name-bytes', 'manifest'],
]) {
    const record = structuredClone(base), {manifest, parts:{global}} = record.game;
    const owner = target === 'object' ? Object.values(global.entities.objects)[0] : target === 'global' ? global : manifest;
    (owner.extensions ??= {})[key] = {unexpected:true};
    if (owner !== manifest) manifest.requirements = [key];
    await assert.rejects(importLivesnap(record), /unsupported extension|extension owner/);
}
// Another port's optional extensions are opaque: accepted, ignored and not re-exported.
{
    const record = structuredClone(base), key = 'org.example.port-cache', {parts} = record.game;
    const object = Object.values(parts.global.entities.objects)[0];
    const owners = [parts.global, parts.presentation, parts[record.game.manifest.currentLevel], object];
    assert.ok(owners.every(Boolean));
    for (const owner of owners) (owner.extensions ??= {})[key] = {opaque:[1,2,3]};
    const {session} = await importLivesnap(record);
    try { assert.ok(!JSON.stringify(await session.exportLivesnap()).includes(key)); }
    finally { await session.close(); }
    record.game.manifest.requirements = [key];
    await assert.rejects(importLivesnap(record), /unsupported extension/);
}
const levelId = quendor.game.manifest.currentLevel;
const namespace = 'ai.mazesofmenace.phase2.map-descriptions.v1';
for (const key of ['ai.mazesofmenace.phase2.modules.v1',namespace]) {
    for (const inManifest of [false,true]) {
        const record = structuredClone(quendor), {global} = record.game.parts;
        const owner = inManifest ? record.game.manifest : Object.values(global.entities.objects)[0];
        (owner.extensions??={})[key] = global.extensions[key] ?? record.game.parts[levelId].extensions[key];
        await assert.rejects(importLivesnap(record), /extension owner/);
    }
}
for (const damage of [
    data => { data.descriptions[0].color = null; },
    data => { data.descriptions[0].glyph = null; },
    data => { data.descriptions = []; },
    data => { data.descriptions.reverse(); },
    data => { data.extra = 1; },
    data => { data.descriptions[0].extra = 1; },
    data => { data.descriptions[0].position.push(0); },
]) {
    const record = structuredClone(quendor);
    damage(record.game.parts[levelId].extensions[namespace]);
    await assert.rejects(async () => importLivesnap(record), /Invalid Livesnap: map description/);
}
{
    const record = structuredClone(quendor);
    record.game.parts.global.extensions[namespace] = record.game.parts[levelId].extensions[namespace];
    await assert.rejects(async () => importLivesnap(record), /Invalid Livesnap: map descriptions/);
}
{
    for (const edit of [{text:''}, {text:'x'.repeat(161)}, {text:'a\nb'}, {glyph:' '}, {glyph:'S_no_such_symbol'}]) {
        const record = structuredClone(quendor);
        Object.assign(record.game.parts[levelId].extensions[namespace].descriptions[0],edit);
        assert.throws(()=>validateLivesnap(record), /Invalid map description text|Invalid map glyph|Unknown map symbol/);
    }
    for(const color of ['not-a-color','4','red\0extra','blacK']){
        const record=structuredClone(quendor);
        record.game.parts[levelId].extensions[namespace].descriptions[0].color=color;
        assert.throws(()=>validateLivesnap(record), /Invalid map color/);
        await assert.rejects(importLivesnap(record), /Invalid map color/);
    }
    const badMap = structuredClone(quendor), module = badMap.config.jsModules[0];
    module.files[module.entry] = "throw Error('Module evaluated before map validation');";
    badMap.game.parts[levelId].extensions[namespace].descriptions[0].glyph = 'S_no_such_symbol';
    await assert.rejects(importLivesnap(badMap), /Unknown map symbol/);
    const oversized = structuredClone(quendor);
    const types = oversized.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'];
    types.artifactTypes = Array(94).fill(types.artifactTypes[0]);
    await assert.rejects(importLivesnap(oversized), /Invalid saved extension identities: artifactTypes/);
}
const imported = await importLivesnap(quendor);
const landmarks = quendor.game.parts[levelId].extensions[namespace];
const [heroX,heroY]=quendor.game.parts.global.hero.position;
for (const {position:[x,y]} of landmarks.descriptions.filter(row => row.glyph==='^'))
    assert.equal(imported.observation.screen.cells[y+1][x-1].ch,x===heroX&&y===heroY?'@':'^');
assert.deepEqual(imported.observation.rng,[]);
const exported = await imported.session.exportLivesnap();
assert.deepEqual(exported.game.parts[levelId].extensions[namespace],landmarks);
exported.game.parts[levelId].extensions[namespace].descriptions[0].position[0]=0;
assert.deepEqual((await imported.session.exportLivesnap()).game.parts[levelId].extensions[namespace],landmarks);
for(const [section, fields] of Object.entries({knowledge:['objectTypeKnowledge'],progress:['artifacts','monsterVitality'],staticOverlays:['objectDefinitions']}))
    for(const field of fields)
        assert.deepEqual(exported.game.parts.global[section][field],quendor.game.parts.global[section][field]);
for (const key of '\x14HHHhhh. ,') await imported.session.step(key);
const beforeRead = (await imported.session.exportLivesnap()).game.parts.global;
const guide = Object.values(beforeRead.entities.objects).find(obj =>
    obj.type === 'mod:quendor:visitor_guide' && beforeRead.hero.inventory.includes(obj.id));
assert.ok(guide);
await imported.session.step('r');
let page = await imported.session.step(guide.inventoryLetter);
const passage = [];
while (page.phase === 'prompt' && passage.length < 12) {
    passage.push(page.screen.cells.map(row => row.map(cell => cell.ch).join('')).join('\n'));
    page = await imported.session.step(' ');
}
assert.equal(page.phase, 'command');
assert.match(passage[0], /A VISITOR'S GUIDE TO THE COLOSSAL CAVE/);
assert.match(passage.join('\n'), /THE MIRROR BOX/);
const afterRead = (await imported.session.exportLivesnap()).game.parts.global;
assert.equal(BigInt(afterRead.time.moves), BigInt(beforeRead.time.moves) + 1n);
assert.equal(afterRead.hero.conduct.literate, beforeRead.hero.conduct.literate + 1);
assert.equal(afterRead.entities.objects[guide.id].quantity, guide.quantity);
assert.ok(afterRead.hero.inventory.includes(guide.id));
assert.doesNotMatch(JSON.stringify(afterRead.history), /THE MIRROR BOX/);
let form = await advance(imported.session, '#polyself\ngrue\n');
for (let i=0; i<8 && form.phase==='prompt'; i++) form = await imported.session.step(' ');
assert.equal(form.phase, 'command');
const grue = await imported.session.exportLivesnap();
assert.equal(grue.game.parts.global.hero.polymorph.currentSpecies, 'mod:quendor:grue');
const resumedGrue = await importLivesnap(grue);
try {
    assert.deepEqual(resumedGrue.observation, {...form, rng:[], animationFrames:[]});
    const [x,y]=grue.game.parts.global.hero.position;
    const redraw=await resumedGrue.session.step('\x12');
    assert.deepEqual(redraw,await imported.session.step('\x12'));
    assert.equal(redraw.screen.cells[y+1][x-1].ch,'g');
    assert.deepEqual(await resumedGrue.session.step('.'), await imported.session.step('.'));
} finally { await resumedGrue.session.close(); }
for (const appearance of [
    {kind:'map feature',value:'altar',altarAlignment:'lawful'},
    {kind:'object',value:'corpse',objectSpecies:'mod:quendor:grue'},
    {kind:'object',value:'mod:quendor:jeweled_egg'},
    {kind:'monster',value:'mod:quendor:grue'}
]) {
    grue.game.parts.global.hero.polymorph.appearance=appearance;
    const disguised=await importLivesnap(grue);
    try {
        const restored=await disguised.session.exportLivesnap();
        assert.deepEqual(restored.game.parts.global.hero.polymorph.appearance,appearance);
    } finally { await disguised.session.close(); }
}
imported.session.close();
console.log('Base reference, fresh two-level handoff, modified state, undo branch and invalid records passed.');

// Enter the Plane of Water via the wizard menu. The kitten swap steers the
// hero's current bubble; both engines must then move the same bubble chain.
const plane = await createSession(base.config);
try {
    await advance(plane.session, ' \x16?\n  K' + ' '.repeat(6) + 'nothing\n');
    const water = await plane.session.exportLivesnap();
    const part = record => record.game.parts[record.game.manifest.currentLevel];
    const bubbles = part(water).waterLevel;
    assert.equal(bubbles.kind,'water bubbles');
    assert(bubbles.bubbles[bubbles.heroSteeringBubble]);
    for (const [edge,value] of [['lowX',3],['highX',4294967373],['lowY',8],['highY',20]]) {
        const invalid = structuredClone(water);
        part(invalid).waterLevel.bounds[edge] = value;
        await assert.rejects(importLivesnap(invalid),/Invalid plane bubble bounds/);
    }
    const positioned = structuredClone(water);
    const bubble = part(positioned).waterLevel.bubbles[bubbles.order[0]];
    const {lowX,highX,lowY,highY} = bubbles.bounds;
    const right = highX - bubble.width + 1, bottom = highY - bubble.height + 1;
    for (const origin of [[lowX-1,lowY],[right+1,lowY],[lowX,lowY-1],[lowX,bottom+1],[lowX+65536,lowY]]) {
        bubble.origin = origin;
        await assert.rejects(importLivesnap(positioned),/outside movement bounds/);
    }
    for (const origin of [[lowX,lowY],[right,bottom]]) {
        bubble.origin = origin;
        const edge = await importLivesnap(positioned);
        try { assert.deepEqual(part(await edge.session.exportLivesnap()).waterLevel.bubbles[bubble.id].origin,origin); }
        finally { await edge.session.close(); }
    }
    const reordered = structuredClone(water);
    const order = part(reordered).waterLevel.order;
    [order[0],order[1]] = [order[1],order[0]];
    await assert.rejects(()=>importLivesnap(reordered),/Invalid plane bubble order/);
    const restored = await importLivesnap(water);
    try {
        assert.deepEqual(part(await restored.session.exportLivesnap()).waterLevel,bubbles);
        for (const key of 'nm.m.') assert.deepEqual(await restored.session.step(key),await plane.session.step(key));
    } finally { await restored.session.close(); }
    const leaving = await importLivesnap(water);
    try {
        await advance(leaving.session,'\x16-5\n  ');
        const astral = await leaving.session.exportLivesnap();
        assert.notEqual(astral.game.manifest.currentLevel,water.game.manifest.currentLevel);
        const departed = astral.game.parts[water.game.manifest.currentLevel].waterLevel;
        assert.equal(departed.heroSteeringBubble ?? null,null);
        const resumed = await importLivesnap(astral);
        try { assert.deepEqual(await resumed.session.step('s'),await leaving.session.step('s')); }
        finally { await resumed.session.close(); }
        departed.heroSteeringBubble = departed.order[0];
        await assert.rejects(importLivesnap(astral),/steering bubble on an inactive level/);
    } finally { await leaving.session.close(); }
} finally { await plane.session.close(); }
console.log('Water-plane bubble steering and timed movement survive a fresh import.');

// Save the kitten corpse created by normal play before reviving it with a wand.
const kitten = await createSession(base.config);
let corpseSave, corpseId;
try {
    await advance(kitten.session,' \x17wand of undead turning\nssssss');
    const live = await kitten.session.exportLivesnap(), floor = live.game.parts['level:1'];
    const pet = Object.values(floor.entities.monsters).find(mon => mon.species === 'kitten');
    const leash=floor.entities.objects['object:4'];
    Object.assign(leash,{type:'leash',weight:12,leashedMonster:{$ref:'#/entities/monsters/'+pet.id}});
    floor.entities.regions = {[cloud.id]:{...cloud,damage:0,displaySymbol:'cloud',expirationMove:null,
        attachment:{kind:'monster',monster:{$ref:'#/entities/monsters/'+pet.id}}}};
    floor.ordering.regions = [cloud.id];
    floor.regionAllocationCapacity = 10;
    const attached = await importLivesnap(live);
    try {
        await advance(attached.session,'#wizkill\n  m. \x1b');
        const dead = await attached.session.exportLivesnap(), level = dead.game.parts['level:1'];
        assert.equal(level.entities.objects[leash.id].unmodeledState.corpsenm,Number(pet.id.slice(8)));
        const absent = level.entities.regions[cloud.id];
        assert.deepEqual(absent.attachment,{kind:'none'});
        assert.deepEqual(absent.extensions['org.nethack.absent-region-monster'],{monster:pet.id});
        const reopened = await importLivesnap(dead);
        try {
            assert.deepEqual(await reopened.session.exportLivesnap(),dead);
            await advance(reopened.session,'zel');
            const alive = await reopened.session.exportLivesnap(), revived = alive.game.parts['level:1'];
            assert.ok(Object.values(revived.entities.monsters).some(mon=>mon.species==='kitten' && mon.id!==pet.id));
            assert.deepEqual(revived.entities.regions[cloud.id],absent);
            await advance(reopened.session,'\x1a');
            assert.deepEqual((await reopened.session.exportLivesnap()).game.parts,dead.game.parts);
            await advance(reopened.session,'#redo\n');
            assert.deepEqual((await reopened.session.exportLivesnap()).game.parts,alive.game.parts);
        } finally { await reopened.session.close(); }
        absent.extensions['org.nethack.absent-region-monster'].monster = level.ordering.monsters[0];
        await assert.rejects(importLivesnap(dead),/Invalid Livesnap absent region monster/);
    } finally { await attached.session.close(); }
    await advance(kitten.session,'#wizkill\n  m. \x1b');
    corpseSave = await kitten.session.exportLivesnap();
    const part = corpseSave.game.parts['level:1'];
    const corpse = Object.values(part.entities.objects).find(o => o.extra.attachedMonster);
    corpseId = corpse.id;
    const traits = corpse.extra.attachedMonster;
    assert.equal(traits.species,'kitten');
    assert.equal(traits.extra.pet.parentMonster,traits.id);
    assert(!part.ordering.monsters.includes(traits.id));
    const revived = await importLivesnap(corpseSave);
    try {
        for (const key of 'zel') assert.deepEqual(await revived.session.step(key),await kitten.session.step(key));
    } finally { await revived.session.close(); }
} finally { await kitten.session.close(); }

// Legacy empty extras can name entities on either side of the global part in
// document order. Exports omit the private extension, as reference records do.
{
    const record=structuredClone(base), {parts,manifest}=record.game;
    const key='org.nethack.empty-entity-extras';
    const entities=['monster:14','object:11','object:47'];
    manifest.requirements=[key];
    parts.global.extensions={[key]:{entities}};
    for(const names of [Object.keys(parts),Object.keys(parts).reverse()]){
        record.game.parts=Object.fromEntries(names.map(name=>[name,parts[name]]));
        const {session}=await importLivesnap(record);
        try{
            for(const keys of ['', '\x12\x1a', '#redo\n']){
                for(const key of keys)await session.step(key);
                const saved=(await session.exportLivesnap()).game;
                assert.equal(saved.parts.global.extensions?.[key],undefined);
                assert.ok(!saved.manifest.requirements?.includes(key));
            }
        }finally{await session.close();}
    }
    // The hero carries one item away. The other item and a monster stay behind.
    const {session}=await importLivesnap(record);
    let resumed;
    try {
        await advance(session,'\x162\n.....');
        const away=await session.exportLivesnap();
        assert.equal(away.game.manifest.currentLevel,'level:2');
        assert.equal(away.game.parts.global.extensions?.[key],undefined);
        ({session:resumed}=await importLivesnap(away));
        assert.deepEqual(await resumed.exportLivesnap(),away);
        for(const k of '\x161\n   \x12\x1a#redo\n')
            assert.deepEqual(await resumed.step(k),await session.step(k));
        assert.equal((await resumed.exportLivesnap()).game.manifest.currentLevel,'level:1');
        const stats=await advance(resumed,'#stats\n');
        assert.match(stats.screen.cells[0].map(c=>c.ch).join(''),/Current memory statistics/);
    } finally {await resumed?.close();await session.close();}
    for(const id of ['object:0','monster:014','monster:46','monster:4294967296','object:999']){
        entities[0]=id;
        assert.throws(()=>validateLivesnap(record), /empty extra owner/);
    }
}

// Repeated bones IDs are local to each corpse, even with byte-preserved pet names.
{
    const record=structuredClone(corpseSave), {parts,manifest}=record.game;
    const {objects}=parts.global.entities, key='org.nethack.monster-name-bytes';
    (manifest.requirements??=[]).push(key);
    manifest.requirements.sort();
    const corpse=parts['level:1'].entities.objects[corpseId];
    for(const id of ['object:700','object:701']){
        const row=objects[id]=structuredClone(corpse);
        Object.assign(row,{id,placement:{kind:'free'},timersAttached:0});
        delete row.position;
        const m=row.extra.attachedMonster;
        m.id=m.extra.pet.parentMonster='monster:0';
        m.extra.givenName='K\uFFFD';
        m.extensions={[key]:{bytes:[75,255]}};
    }
    validateLivesnap(record);
    const item=objects['object:700'];
    delete objects['object:700'];
    for(const id of ['object:0','object:0001','object:4294967296','monster:0']){
        objects[id]={...item,id};
        assert.throws(()=>validateLivesnap(record),/Invalid object identity/);
        delete objects[id];
    }
    objects['object:701'].extensions={[key]:{bytes:[75,255]}};
    assert.throws(()=>validateLivesnap(record),/monster name bytes owner/);
}

// Ghostly C restore clears the embedded m_id. Its pet owner remains the nested
// record until revival assigns a fresh live identity and reconnects the pet.
const traits = corpseSave.game.parts['level:1'].entities.objects[corpseId].extra.attachedMonster;
traits.id = traits.extra.pet.parentMonster = 'monster:0';
traits.extra.givenName = 'Snow ☾';
const bones = await importLivesnap(corpseSave);
try {
    const restored = (await bones.session.exportLivesnap()).game.parts['level:1'];
    assert.deepEqual(restored.entities.objects[corpseId].extra.attachedMonster,traits);
    await advance(bones.session,'zel');
    const level = (await bones.session.exportLivesnap()).game.parts['level:1'];
    const pet = Object.values(level.entities.monsters).find(mon => mon.extra.givenName === 'Snow ☾');
    assert.notEqual(pet.id,'monster:0');
    assert.equal(pet.extra.pet.parentMonster,pet.id);
} finally { await bones.session.close(); }
// A renamed corpse must retain its returning ghost's name and bones information.
const ghostLevel = corpseSave.game.parts['level:1'];
const ghost = Object.values(ghostLevel.entities.monsters).find(mon => mon.species === 'jackal');
ghost.species = 'ghost';
ghost.extra = {givenName:'Vera', bones:{parentMonster:ghost.id, role:'valkyrie', race:'human',
    species:'valkyrie', oldAlignment:{type:'neutral',record:9,abuse:0}, experienceLevelAtDeath:7,
    luck:3, female:true, crowned:true}};
ghostLevel.entities.objects[corpseId].nameSource = 'player';
Object.assign(ghostLevel.entities.objects[corpseId].extra, {givenName:'Mistaken', associatedIdentity:ghost.id});
const reunited = await importLivesnap(corpseSave);
try {
    const message = await advance(reunited.session,'zel');
    assert.match(message.screen.cells[0].map(cell=>cell.ch).join(''), /Vera is resurrected!/);
    const {monsters} = (await reunited.session.exportLivesnap()).game.parts['level:1'].entities;
    const pet = Object.values(monsters).find(mon=>mon.extra.givenName === 'Vera');
    assert.equal(pet.species,'kitten');
    assert.deepEqual(pet.extra.bones,{...ghost.extra.bones,parentMonster:pet.id});
    assert(!monsters[ghost.id]);
} finally { await reunited.session.close(); }
console.log('Corpse revival and zero-ID bones pet traits survive fresh imports.');

// Only the live pet moves. The original hero and equipment stay in the backup.
async function checkTutorialPetLoss(saved, selection, ref) {
    const [level,id]=ref.$ref.split('#/entities/monsters/');
    assert.equal(level,saved.game.manifest.currentLevel);
    const {session}=await importLivesnap(saved);
    try {
        await advance(session,'#wizkill\n  '+selection+'    \x1b\x1b\x12s');
        const dead=await session.exportLivesnap(), g=dead.game.parts.global;
        assert.equal(dead.game.parts[level].entities.monsters?.[id],undefined);
        assert.equal(g.hero.riding.steed,undefined);
        assert.equal(g.tutorial.suspension.hero.riding.steed,undefined);
        for(const item of Object.values(g.entities.objects)) assert.notEqual(item.leashedMonster?.$ref,ref.$ref);
        await advance(session,'99\x1a');
        assert.deepEqual(await session.exportLivesnap(),saved);
        await advance(session,'#redo 99\n');
        assert.deepEqual(await session.exportLivesnap(),dead);
        const {session:copy}=await importLivesnap(dead);
        try {
            assert.deepEqual(await copy.exportLivesnap(),dead);
            for (const key of '\x16?\na    \x12') assert.deepEqual(await copy.step(key),await session.step(key));
            const returned=(await copy.exportLivesnap()).game.parts.global;
            assert.equal(returned.tutorial?.suspension??null,null);
            assert.equal(returned.hero.riding.steed,undefined);
        } finally {await copy.close();}
    } finally {await session.close();}
}
{
    const {session}=await importLivesnap(withLeash);
    try {
        let obs=await advance(session,'adh\x16?\n  P');
        for(let i=0;obs.phase==='prompt' && i<16;i++) obs=await session.step(' ');
        const before=await session.exportLivesnap();
        await checkTutorialPetLoss(before,'hj.',before.game.parts.global.entities.objects['object:51'].leashedMonster);
    } finally {await session.close();}
}

// The tutorial saves the rider's original location, but takes the pony with it.
for (const route of ['P','Q']) {
    const {session} = await createSession({...base.config,seed:2026,
        nethackrc:'OPTIONS=name:Explorer,role:Knight,race:human,gender:female,align:lawful\n'
            +'OPTIONS=playmode:debug,!tutorial,!autopickup,suppress_alert:3.4.3,symset:DECgraphics\n'});
    try {
        await advance(session,' \x12#ride\nky');
        const origin = await session.exportLivesnap();
        assert.ok(origin.game.parts.global.hero.riding.steed);
        let obs = await advance(session,'\x16?\n  '+route);
        for (let i=0; obs.phase==='prompt' && i<16; i++) obs=await session.step(' ');
        if (route==='Q') await advance(session,'#ride\n    ');
        const saved = await session.exportLivesnap(), hero = saved.game.parts.global.hero;
        const backup = saved.game.parts.global.tutorial.suspension.hero;
        assert.equal(backup.level, origin.game.manifest.currentLevel);
        if (route==='Q') assert.equal(hero.riding.steed,undefined);
        else assert.deepEqual(backup.riding.steed,hero.riding.steed);
        assert.ok(backup.riding.steed.$ref.startsWith(hero.level+'#'));
        if (route==='P') await checkTutorialPetLoss(saved,'.y',hero.riding.steed);
        const {session:copy} = await importLivesnap(saved);
        try {
            assert.deepEqual(await copy.exportLivesnap(), saved);
            for (const key of '\x16?\na    \x12') assert.deepEqual(await copy.step(key),await session.step(key));
            const returned=await copy.exportLivesnap();
            assert.deepEqual(returned,await session.exportLivesnap());
            const reopened=await importLivesnap(returned);
            try {assert.deepEqual(await reopened.session.exportLivesnap(),returned);}
            finally {await reopened.session.close();}
            assert.deepEqual(returned.game.parts.global.hero.riding.steed,origin.game.parts.global.hero.riding.steed);
            await advance(copy,'99\x1a');
            assert.deepEqual(await copy.exportLivesnap(),saved);
            await advance(copy,'#redo 99\n');
            assert.deepEqual(await copy.exportLivesnap(),returned);
        } finally {await copy.close();}
    } finally {await session.close();}
}

{
    // The last custom species is beyond the stock tutorial backup.
    const species='mod:quendor:stone_guardian';
    const {session}=await importLivesnap(quendor);
    let copy;
    try {
        let observation=await advance(session,'\x16?\n  Q');
        for(let i=0;observation.phase==='prompt' && i<16;i++) observation=await session.step(' ');
        const saved=await session.exportLivesnap(), g=saved.game.parts.global;
        assert.deepEqual(g.tutorial.suspension.monsterVitality[species],quendor.game.parts.global.progress.monsterVitality[species]);
        g.tutorial.suspension.monsterVitality[species].born=7;
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        observation=await advance(copy,'\x16?\na');
        for(let i=0;observation.phase==='prompt' && i<16;i++) observation=await copy.step(' ');
        const returned=(await copy.exportLivesnap()).game.parts.global;
        assert.equal(returned.tutorial?.suspension??null,null);
        assert.equal(returned.progress.monsterVitality[species].born,7);
    } finally { await session.close(); await copy?.close(); }
}

// A tutorial handoff must also retain the character waiting on the original level.
const tutorial = await createSession({seed:2026,datetime:'20260115120000',tzOffset:0,
    nethackrc:'OPTIONS=name:Explorer,role:Wizard,race:elf,gender:female,align:chaotic\nOPTIONS=playmode:debug,tutorial,!autopickup,pettype:horse\nOPTIONS=suppress_alert:3.4.3\nOPTIONS=symset:DECgraphics\n'});
await advance(tutorial.session,' y       ...');
const tutorialRecord=await tutorial.session.exportLivesnap();
assert.equal(tutorialRecord.game.parts.global.player.preferredPet,'pony');
{
    const record=structuredClone(tutorialRecord);
    delete record.game.parts.global.tutorial.suspension.hero.properties.adornment;
    assert.throws(()=>validateLivesnap(record), /Invalid Livesnap schema for global/);
}
// Cancelling a replayed # must unwind before the one-time warning can request input.
const hungryRecord=structuredClone(tutorialRecord);
hungryRecord.game.parts.global.hero.hunger={nutrition:146,category:'hungry'};
const hungryTutorial=await importLivesnap(hungryRecord);
try {
    const game=hungryTutorial.session, start=await game.exportLivesnap();
    assert.equal((await advance(game,'4s  ')).phase,'command');
    const warned=await game.exportLivesnap();
    assert.equal(warned.game.parts.global.tutorial.hungerWarningCompleted,true);
    assert.deepEqual(await advance(game,'\x1a#redo\n\x1a#\x1b'),hungryTutorial.observation);
    assert.deepEqual(await game.exportLivesnap(),start);
    await advance(game,'#redo\n');
    assert.deepEqual(await game.exportLivesnap(),warned);
} finally { await hungryTutorial.session.close(); }
// At the history floor, dismissing the warning with Escape must not make cancellation a move.
const cancelledTutorial=await importLivesnap(hungryRecord);
try {
    const game=cancelledTutorial.session;
    assert.equal((await advance(game,'#\x1b\x1b')).phase,'command');
    const cancelled=await game.exportLivesnap();
    assert.equal(cancelled.game.parts.global.tutorial.hungerWarningCompleted,true);
    await game.step('\x1a');
    assert.deepEqual(await game.exportLivesnap(),cancelled);
    await game.step('s');
    assert.equal((await game.exportLivesnap()).game.parts.global.hero.conduct.reserved1,0);
} finally { await cancelledTutorial.session.close(); }
const suspended=tutorialRecord.game.parts.global.tutorial.suspension;
for (const changes of [{position:[0,3]}, {position:[80,3]}, {level:tutorialRecord.game.manifest.currentLevel}, {level:'level:2'}]) {
    const record=structuredClone(tutorialRecord);
    Object.assign(record.game.parts.global.tutorial.suspension.hero,changes);
    await assert.rejects(importLivesnap(record), /suspended hero location/);
}
{
    const record=structuredClone(tutorialRecord);
    delete record.game.parts.global.tutorial.suspension.hero.equipment.primaryWeapon;
    await assert.rejects(importLivesnap(record), /hero equipment/);
}
const undiscovered = structuredClone(tutorialRecord);
delete undiscovered.game.parts.global.tutorial.suspension.objectDiscoveries;
const blank = await importLivesnap(undiscovered);
try {
    assert.deepEqual((await blank.session.exportLivesnap()).game.parts.global.tutorial.suspension.objectDiscoveries, []);
} finally { await blank.session.close(); }
const invalidTutorial=structuredClone(tutorialRecord);
for (const moves of ['-9223372036854775809','9223372036854775808']) {
    invalidTutorial.game.parts.global.tutorial.suspension.moves = moves;
    await assert.rejects(importLivesnap(invalidTutorial), /turn counter outside native range/);
}
invalidTutorial.game.parts.global.tutorial.suspension.moves = suspended.moves;
invalidTutorial.game.parts.global.tutorial.suspension.objectDiscoveries=['generic weapon'];
await assert.rejects(async()=>importLivesnap(invalidTutorial),/Invalid Livesnap object discovery/);
assert.equal(suspended.hero.level,'level:1');
assert.ok(suspended.hero.inventory.length && suspended.hero.equipment.primaryWeapon && suspended.hero.spells.length);
for(const id of suspended.hero.inventory)assert.equal(tutorialRecord.game.parts.global.entities.objects[id].placement.kind,'free');
const tutorialCopy=await importLivesnap(tutorialRecord);
assert.deepEqual((await tutorialCopy.session.exportLivesnap()).game.parts.global.tutorial,tutorialRecord.game.parts.global.tutorial);
for(const key of '#optionsfull\n>>>>>>p\ng\n\x1a#quit\ny ')assert.deepEqual(await tutorialCopy.session.step(key),await tutorial.session.step(key));
// Returning to move 1 makes the tutorial's earlier monster alignment cache current again.
const returnedContext=async session=>(await session.exportLivesnap()).game.parts.global.commandContext;
assert.deepEqual(await returnedContext(tutorialCopy.session),await returnedContext(tutorial.session));
for(const key of '   i\x1b...')assert.deepEqual(await tutorialCopy.session.step(key),await tutorial.session.step(key));
const afterTutorial=await tutorialCopy.session.exportLivesnap();
assert.equal(afterTutorial.game.parts.global.player.preferredPet,'pony');
assert.deepEqual(afterTutorial.game.manifest.levels.map(level=>level.levelId),['level:1']);
assert.deepEqual(afterTutorial.game.parts.global.hero.inventory,[...suspended.hero.inventory].reverse());
assert.equal(afterTutorial.game.parts.global.tutorial?.suspension??null,null);
await tutorialCopy.session.close();
await tutorial.session.close();

// Use the canonical strings and condition order emitted by pinned NetHack.
const statusConfig={...base.config,nethackrc:base.config.nethackrc+
    '\nOPTIONS=statushilites:4,hilite_status:hitpoints/always/red\n'+
    'OPTIONS=hilite_status:title/café☾/red\n'+
    'OPTIONS=hilite_status:hitpoints/<50%/yellow&bold\n'+
    'OPTIONS=hilite_status:condition/stone+slime/green&inverse\n'+
    'OPTIONS=cond_barehanded,!cond_blind\nWARNINGS=97 98 99 100 101 102\n'+
    'OPTIONS=perminv_mode:in-use\nOPTIONS=!perm_invent\n'};
const highlighted=await createSession(statusConfig);
await advance(highlighted.session,' ');
const statusRecord=await highlighted.session.exportLivesnap();
const displayOptions=statusRecord.game.parts.presentation.displayOptions;
assert.equal(displayOptions.persistentInventoryMode,'items in use');
assert.deepEqual(displayOptions.warningCodePoints,[97,98,99,100,101,102]);
assert.deepEqual(displayOptions.statusHighlightRules,[
    'title/café☾/red','hitpoints/always/red','hitpoints/<50%/yellow&bold','condition/Slime+Stone/green&inverse']);
assert.deepEqual(displayOptions.statusConditions,['barehanded','conf','deaf','iron','fly','foodPois',
    'grab','hallucinat','lava','levitate','ride','slime','stone','strngl','stun','termIll']);
statusRecord.config.nethackrc=base.config.nethackrc.replace('DECgraphics','IBMgraphics')+
    '\nOPTIONS=hilite_status:condition/blind/yellow\nOPTIONS=hilite_status:hitpoints/always/blue\n';
const statusCopy=await importLivesnap(statusRecord);
try {
    assert.deepEqual((await statusCopy.session.exportLivesnap()).game.parts.presentation.displayOptions,displayOptions);
    for(const key of 'w-  .i\x1b..')
        assert.deepEqual(await statusCopy.session.step(key),await highlighted.session.step(key));
} finally {
    await highlighted.session.close();
    await statusCopy.session.close();
}

{
    const input=structuredClone(base);
    const rules=input.game.parts.presentation.displayOptions.statusHighlightRules=['title/abc\nxyz/red','hitpoints/always/blue'];
    const {session}=await importLivesnap(input);
    try {
        assert.deepEqual((await session.exportLivesnap()).game.parts.presentation.displayOptions.statusHighlightRules,rules);
    } finally { await session.close(); }
}

// Canonical output can group more conditions than one native option can parse.
{
    const {session}=await createSession({...base.config,nethackrc:base.config.nethackrc+
        '\nOPTIONS=statushilites:4,cond_barehanded\nOPTIONS=hilite_status:condition/stone/red\n'+
        'OPTIONS=hilite_status:condition/all/green&inverse\n'});
    let copy;
    try {
        await session.step(' ');
        const saved=await session.exportLivesnap();
        const rules=saved.game.parts.presentation.displayOptions.statusHighlightRules;
        assert.equal(rules[0].split('/')[1].split('+').length,29);
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        for(const key of 'w-  s\x1a#redo\n')assert.deepEqual(await copy.step(key),await session.step(key));
    } finally { await copy?.close(); await session.close(); }
}

const highlightMenu=await createSession(base.config);
try {
    const chosen=await advance(highlightMenu.session,' O n bab\n');
    assert.match(chosen.screen.cells[0].map(cell=>cell.ch).join(''),/Added hilite weapon\/always\/red&normal/);
    const listed=await highlightMenu.session.step('\x1b');
    assert.ok(listed.screen.cells.some(row=>row.map(cell=>cell.ch).join('').includes('a - weapon/always/red&normal')));
    await advance(highlightMenu.session,'\x1b\x1b\x1b');
    const saved=await highlightMenu.session.exportLivesnap();
    assert.deepEqual(saved.game.parts.presentation.displayOptions.statusHighlightRules,['weapon/always/red&normal']);
} finally { await highlightMenu.session.close(); }

// The title menu preserves rank spelling across reload, undo and redo.
{
    const {session}=await createSession(base.config);
    let copy;
    try {
        await advance(session,' O natab\n\x1b\x1b\x1b\x1b');
        const saved=await session.exportLivesnap();
        assert.deepEqual(saved.game.parts.presentation.displayOptions.statusHighlightRules,['title/"Stripling"/red&normal']);
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        for(const key of 's\x1a#redo\nO nb\x1b\x1b\x1b\x1b')
            assert.deepEqual(await copy.step(key),await session.step(key));
        await copy.close();
        saved.game.parts.presentation.displayOptions.statusHighlightRules=['title/"Stripling"/red&normal/"Skirmisher"/blue&normal'];
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual((await copy.exportLivesnap()).game.parts.presentation.displayOptions.statusHighlightRules,
            ['title/"Stripling"/red&normal','title/"Skirmisher"/blue&normal']);
    } finally { await copy?.close(); await session.close(); }
}

// Literal text typed in the menu can look like a threshold or a rule separator.
for(const [keys,rule] of [['tt1','dungeon-level/1'],[' btchanged','weapon/changed'],[' dt1/2','terrain/1/2']]){
    const {session}=await createSession(base.config);
    let copy;
    try {
        await advance(session,' O n'+keys+'\nb\n\x1b\x1b\x1b\x1b');
        const saved=await session.exportLivesnap();
        assert.deepEqual(saved.game.parts.presentation.displayOptions.statusHighlightRules,[rule+'/red&normal']);
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        for(const key of 's\x1a#redo\nO n\x1b\x1b\x1b\x1b')
            assert.deepEqual(await copy.step(key),await session.step(key));
    } finally { await copy?.close(); await session.close(); }
}
