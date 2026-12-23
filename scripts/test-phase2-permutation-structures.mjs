import {importLivesnap} from '../phase2-adapter.mjs';
import {permuteRectangles} from '../js/nethack/extension-permute.js';
import {gameGlobals, enumIndex} from '../js/nethack/livesnap-state.js';
import {decodeFrame} from '../js/phase2-observation.js';
import {setMapDescription} from '../js/nethack/map-descriptions.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildExtensionImports, createExtensionCatalogue} from '../js/nethack/extensions.js';
import {restoreLivesnap, validateLivesnap} from '../js/nethack/livesnap-import.js';
import {exportLivesnap} from '../js/nethack/livesnap-export.js';
import {prepareRecorderLaunch} from '../js/standalone-recorder-adapter.js';
import {phase2RecordingProfile} from '../js/recording-profile.js';
import {DEFAULT_RECORDING_EPOCH} from '../js/wasm-replay-support.js';

const fixture = JSON.parse(readFileSync(new URL('../phase2/example/quendor.livesnap.json',import.meta.url)));
const {config} = fixture;
const modules = await buildExtensionImports(config.jsModules);
const content = modules.get('quendor').content;
const counts = Object.fromEntries(['object','monster','artifact'].map(k=>[k,content[k+'s'].length]));
const launch = await prepareRecorderLaunch(config,phase2RecordingProfile(config),DEFAULT_RECORDING_EPOCH);
const rect = (x,width) => ({x,y:5,width,height:1});

for (const [kind,reason] of [['boulder','split_trap'],['pits','split_pit'],['worm','split_worm'],['bridge','split_drawbridge']]) {
    const save = structuredClone(fixture);
    const level = save.game.parts['level:72'];
    function add(x,type,fields) {
        const id = 'trap:'+x+':5';
        (level.ordering.traps ??= []).push(id);
        (level.entities.traps ??= {})[id] = {id,type,position:[x,5],...fields};
    }
    const descriptions = 'ai.mazesofmenace.phase2.map-descriptions.v1';
    if (kind === 'boulder') {
        level.exclusions.unshift({type:'monster generation',rectangle:{lowX:18,highX:22,lowY:4,highY:5}});
        add(20,'rolling boulder trap',{launchPosition:[19,5],secondaryLaunchPosition:[21,5]});
        const rows = level.extensions[descriptions].descriptions;
        for (const [x,color] of [[19,'red'],[36,'RED']])
            rows.push({position:[x,5],text:'a stone panel',color});
        rows.sort((a,b) => a.position[1]-b.position[1] || a.position[0]-b.position[0]);
    }
    else if (kind === 'pits') {
        add(19,'squeaky board',{noteIndex:11});
        add(20,'pit',{adjacentPitMask:16});
        add(21,'spiked pit',{adjacentPitMask:1});
    }
    if (kind === 'worm') {
        const mon = level.entities.monsters['monster:76'];
        mon.species = 'long worm';
        mon.position = [21,5];
        mon.wormState = {kind:'level worm',wormId:'worm:1'};
        level.ordering.worms = ['worm:1'];
        level.entities.worms = {'worm:1':{id:'worm:1',monster:{$ref:'#/entities/monsters/'+mon.id},
            segments:[[19,5],[20,5],[21,5]],nextGrowthMove:'30'}};
    }
    if (kind === 'bridge') {
        const cols = level.map.columns;
        cols.terrain[5*80+20] = 'drawbridge up';
        cols.terrain[5*80+21] = 'drawbridge wall';
        cols.orientation[5*80+20] = 'horizontal';
        cols.orientation[5*80+21] = 'vertical';
        cols.wallMode[5*80+21] = 0;
        (cols.wallNonDiggable ??= Array(80*21).fill(false))[5*80+21] = true;
        (cols.drawbridgeSubstrate ??= Array(80*21).fill(null))[5*80+20] = 'moat';
        (cols.drawbridgeDirection ??= Array(80*21).fill(null))[5*80+20] = 'east';
    }
    const {program} = launch(()=>32,undefined,false,counts);
    const env = program.environment;
    env.extensions = createExtensionCatalogue(config.jsModules);
    env.prepareExtensions = () => env.extensions.install(modules,env);
    restoreLivesnap(program,validateLivesnap(save),save);
    const before = exportLivesnap(program,config);
    const frames = program.terminal.frames.length;
    if (kind === 'boulder') {
        assert.throws(()=>permuteRectangles(env,[rect(19,3),rect(36,3)],[,1]),/Invalid rectangle permutation/);
        for (const malformed of [Object.assign([],rect(19,1)), {'height width':1,x:19,y:5}, {height:1,'width x':1,y:5}])
            assert.throws(()=>permuteRectangles(env,[malformed],[1]),TypeError);
        for (const options of [false,1,[],{animationWeights:null},{animationWeights:0},{animationWeights:Array(1)},
                               {animationStep:null},{animationStep:1,animationWeights:[1]}])
            assert.throws(()=>permuteRectangles(env,[rect(19,3),rect(36,3)],[2,1],options),TypeError);
    }
    assert.deepEqual(permuteRectangles(env,[rect(21,1),rect(38,1)],[2,1]),
        {ok:false,reason});
    assert.equal(program.terminal.frames.length, frames);
    assert.deepEqual(exportLivesnap(program,config), before);
    assert.deepEqual(permuteRectangles(env,[rect(19,3),rect(36,3)],[2,1]), {ok:true});
    const moved = exportLivesnap(program,config).game.parts['level:72'];
    const traps = moved.entities.traps;
    if (kind === 'boulder') {
        const zone=(lowX,highX,y)=>({type:'monster generation',rectangle:{lowX,highX,lowY:y,highY:y}});
        assert.deepEqual(moved.exclusions,[
            zone(18,22,4),zone(18,18,5),zone(22,22,5),zone(36,38,5),
            ...fixture.game.parts['level:72'].exclusions
        ]);
        const panels = moved.extensions[descriptions].descriptions.filter(row => row.text === 'a stone panel');
        assert.deepEqual(panels.map(row => [row.position,row.color]), [[[19,5],'RED'],[[36,5],'red']]);
        assert.deepEqual(traps['trap:37:5'].launchPosition,[36,5]);
        assert.deepEqual(traps['trap:37:5'].secondaryLaunchPosition,[38,5]);
        const tiles=gameGlobals(env)('svl').level.locations;
        for(const [x,terrain] of [[10,'vertical wall'],[14,'stone']]){
            const tile=tiles[x][5];
            tile.typ=enumIndex('terrain',terrain);
            tile.glyph=env.resolve('back_to_glyph')(x,5);
            env.resolve('show_glyph')(x,5,tile.glyph);
        }
        for(const x of [11,12]){
            const tile=tiles[x][5];
            tile.typ=enumIndex('terrain','room');
            tile.glyph=x===11?tiles[10][5].glyph:env.resolve('back_to_glyph')(x,5);
            setMapDescription(env,{x,y:5,text:'Marked floor',glyph:'!'},{replace:true});
            env.resolve('show_glyph')(x,5,tile.glyph);
        }
        program.terminal.frames.length=0;
        assert.deepEqual(permuteRectangles(env,[rect(10,1),rect(14,1)],[2,1]),{ok:true});
        const slide=program.terminal.frames.filter(f=>f.animation);
        assert.equal(slide.length,4);
        for(const [i,frame] of slide.entries()){
            const row=decodeFrame(frame).cells[6];
            assert.equal(row[9].ch,' ');
            assert.equal(row[10+i].ch,'│');
            if(i>=1)assert.equal(row[10].ch,'│');
            if(i>=2)assert.equal(row[11].ch,'!');
        }
    } else if (kind === 'pits') {
        assert.equal(traps['trap:36:5'].noteIndex,11);
        assert.equal(traps['trap:37:5'].adjacentPitMask,16);
        assert.equal(traps['trap:38:5'].adjacentPitMask,1);
    } else if (kind === 'worm') {
        assert.deepEqual(moved.entities.worms['worm:1'].segments,[[36,5],[37,5],[38,5]]);
        assert.deepEqual(moved.entities.monsters['monster:76'].position,[38,5]);
    } else {
        assert.equal(moved.map.columns.terrain[5*80+37],'drawbridge up');
        assert.equal(moved.map.columns.terrain[5*80+38],'drawbridge wall');
    }
}
console.log('Rectangle permutations preserve boulder paths, linked pits, worm segments and drawbridges.');
// Two room glyphs exchange their landmarks. The reflected square is painted
// once to clear it, twice for the two open images and once on flush.
{
    const save = structuredClone(fixture);
    save.game.parts.global.hero.properties.hallucination.intrinsic = '100';
    const {program} = launch(()=>32,undefined,false,counts);
    const env = program.environment;
    env.extensions = createExtensionCatalogue(config.jsModules);
    env.prepareExtensions = () => env.extensions.install(modules,env);
    restoreLivesnap(program,validateLivesnap(save),save);
    const G=gameGlobals(env), tiles=G('svl').level.locations, hero=G('u','struct you');
    for(const x of [10,14]){
        const tile=tiles[x][5];
        tile.typ=enumIndex('terrain','room');
        tile.glyph=env.resolve('back_to_glyph')(x,5);
        setMapDescription(env,{x,y:5,text:'Label '+x,glyph:x===10?'!':'$'},{replace:true});
        env.resolve('show_glyph')(x,5,tile.glyph);
    }
    env.resolve('flush_screen')(1);
    env.restoreReflections(new Map([[5*80+14,[hero.ux,hero.uy,tiles[14][5].glyph]]]));
    const mirrors=env.captureReflections();
    const original=structuredClone(mirrors);
    for (let i=1;i<=2;i++) {
        env.extensionReflection(14,5,tiles[14][5].glyph+i);
        assert.deepEqual(mirrors,original);
        env.restoreReflections(mirrors);
        assert.deepEqual(env.captureReflections(),original);
    }
    const roll=env.services.rn2_on_display_rng;
    let draws=0;
    env.services.rn2_on_display_rng=n=>{
        if(env.extensionFrameLandmarks)draws++;
        return roll(n);
    };
    program.terminal.frames.length=0;
    assert.deepEqual(permuteRectangles(env,[rect(10,1),rect(14,1)],[2,1],{animationWeights:[1]}),{ok:true});
    assert.equal(draws,4);
    const slide=program.terminal.frames.filter(f=>f.animation);
    assert.equal(slide.length,1);
    assert.equal(decodeFrame(slide[0]).cells[6][9].ch,'$');
}

// Slide four images through a complete cycle. Replaying an undone slide
// must reproduce its frames, while navigating to it must emit none.
{
    const saved=structuredClone(fixture), mod=saved.config.jsModules[0];
    mod.files[mod.entry]=mod.files[mod.entry].replace('export function install(api) {', `export function install(api) {
        api.on('cmd_before',async cmd=>{
            if(cmd!=='search')return;
            const slots=[19,27,35,43].map(x=>({x,y:5,width:3,height:2}));
            const result=await api.map.permuteRectangles(slots,[2,3,4,1],{animationWeights:[1,2,3,2,1]});
            if(!result.ok)throw Error(result.reason);
            return true;
        });`);
    const {session}=await importLivesnap(saved);
    try{
        for(let i=0;i<4;i++){
            const copy=await importLivesnap(await session.exportLivesnap());
            try{
                const slide=await session.step('s');
                assert.equal(slide.animationFrames.length,5);
                assert.deepEqual(slide,await copy.session.step('s'));
                const after=await session.exportLivesnap();
                assert.deepEqual(after,await copy.session.exportLivesnap());
                let restored;
                for(const key of '\x1a#redo\n')restored=await session.step(key);
                assert.deepEqual(restored,{...slide,animationFrames:[],rng:[]});
                assert.deepEqual(await session.exportLivesnap(),after);
                await session.step('\x1a');
                assert.deepEqual(await session.step('s'),slide);
                after.game.parts.global.hero.conduct.reserved1++;
                assert.deepEqual(await session.exportLivesnap(),after);
            }finally{await copy.session.close();}
        }
    }finally{await session.close();}
}
