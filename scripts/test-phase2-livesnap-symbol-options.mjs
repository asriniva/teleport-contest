import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mock } from 'node:test';
import { Terminfo } from '../js/libraries/terminfo/index.js';
import { createSession, importLivesnap } from '../phase2-adapter.mjs';

const base=JSON.parse(await readFile(new URL('../phase2/example/base.livesnap.json',import.meta.url)));
// A space with a color or attribute can be the last visible cell of a closed menu.
{
    const record=structuredClone(base), name='org.nethack.tty-inactive-message-row';
    const bytes=[32,5,0,0,32,7,1,0];
    record.game.parts.presentation.extensions={[name]:{bytes}};
    const {session}=await importLivesnap(record);
    try {
        assert.deepEqual((await session.exportLivesnap()).game.parts.presentation.extensions[name].bytes,bytes);
    } finally { await session.close(); }
    bytes.length=4;
    const colored=await importLivesnap(record);
    try {
        assert.deepEqual((await colored.session.exportLivesnap()).game.parts.presentation.extensions[name].bytes,bytes);
    } finally { await colored.session.close(); }
}
// A reload must rebuild the glyph map before menus or a redraw expose it.
async function checkGlyphToggle(session, edit, field, enabled) {
    const keys='#optionsfull\n:'+edit+'\n\n\x1b'+(edit==='color'?' \x1b\x1b':'');
    let copy;
    try {
        let tip;
        for (const key of keys) tip=await session.step(key);
        const save=await session.exportLivesnap();
        assert.equal(save.game.parts.presentation.displayOptions[field]??true,enabled);
        const loaded=await importLivesnap(save);
        copy=loaded.session;
        assert.deepEqual(loaded.observation.screen,tip.screen);
        for (const key of keys+'\x1a#redo\ns\x12')
            assert.deepEqual(await copy.step(key),await session.step(key));
        assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
    } finally { await copy?.close(); await session.close(); }
}

for (const edit of ['customcolors','color']) {
    const record=JSON.parse(await readFile(new URL('../phase2/example/quendor.livesnap.json',import.meta.url)));
    await checkGlyphToggle((await importLivesnap(record)).session,edit,'customColors',false);
}
for (const set of ['Enhanced1','Enhanced2']) for (const disabled of [false,true]) {
    const {session}=await createSession({...base.config,seed:5068,
        nethackrc:'OPTIONS=name:wizard,role:Wizard,race:human,gender:male,align:neutral,playmode:debug\n'
            +'OPTIONS=!autopickup,!legacy,!tutorial,symset:'+set+'\nOPTIONS=color'+(disabled?',!customsymbols':'')+'\n'});
    await session.step(' ');
    await checkGlyphToggle(session,'customsymbols','customSymbols',disabled);
}

// Preserve explicit false values alongside flags whose default is false.
{
    const options='!status_updates,!color,!use_inverse,!customcolors,!customsymbols,!menu_overlay,hilite_pet,hilite_pile,hitpointbar';
    const {session}=await createSession({...base.config,nethackrc:base.config.nethackrc+'\nOPTIONS='+options+'\n'});
    let copy;
    try {
        await session.step(' ');
        const save=await session.exportLivesnap(), {global,presentation}=save.game.parts;
        assert.equal(global.gameplayFlags.statusUpdates,false);
        for (const field of ['useColor','useInverse','customColors','customSymbols','menuOverlay'])
            assert.equal(presentation.displayOptions[field],false);
        assert.equal(presentation.displayOptions.hitPointBar,true);
        assert.equal(presentation.mapWindow.highlightPets,true);
        assert.equal(presentation.mapWindow.highlightObjectPiles,true);
        copy=(await importLivesnap(save)).session;
        assert.deepEqual(await copy.exportLivesnap(),save);
        for (const key of 's\x1a#redo\n\x12') assert.deepEqual(await copy.step(key),await session.step(key));
        assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
    } finally { await copy?.close();await session.close(); }
}
// RogueEpyx uses a control byte for coins. The status line displays a dollar sign.
{
    const save=structuredClone(base);
    save.game.parts.presentation.displayOptions.rogueSymbolSet='RogueEpyx';
    const {session}=await importLivesnap(save);
    let copy;
    try {
        let view;
        for (const key of '\x16rogue\n') view=await session.step(key);
        while (view.phase==='prompt') view=await session.step(' ');
        copy=(await importLivesnap(await session.exportLivesnap())).session;
        const redraw=await session.step('\x12');
        assert.match(redraw.screen.cells[23].map(cell=>cell.ch).join(''),/\$:\d/);
        assert.deepEqual(await copy.step('\x12'),redraw);
    } finally { await session.close(); await copy?.close(); }
}

// Farlook writes one DEC byte before the description. The record spells it as Latin-1.
// Recall uses it even after --More--.
for(const keys of [';  hh.',';  hh.s',';  kk.',';  kk.i\x1b',';  l. ']){
    const {session}=await importLivesnap(base);
    let copy;
    try{
        for(const key of keys)await session.step(key);
        const save=await session.exportLivesnap();
        assert.match(save.game.parts.global.history.pendingMessage.text,/^[\x80-\xff] {8}/);
        assert.equal(save.game.parts.global.extensions['org.nethack.message-history-bytes'],undefined);
        ({session:copy}=await importLivesnap(save));
        assert.deepEqual(await copy.exportLivesnap(),save);
        for(const key of '\x10 \x1a#redo\ns\x10\x10  \x1b\x12')
            assert.deepEqual(await copy.step(key),await session.step(key));
        assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
    }finally{await copy?.close();await session.close();}
}

// A farlook entry in the message ring no longer has a visible line to supply the DEC byte.
{
    const {session}=await createSession({...base.config,seed:65102,nethackrc:base.config.nethackrc+
        'OPTIONS=catname:Snow0,!tips,showexp,time,hilite_pet,!verbose,pettype:cat\n'});
    let copy;
    try {
        for(const key of ' s\x16medusa\n ;h.  ')await session.step(key);
        const saved=await session.exportLivesnap(), {global}=saved.game.parts;
        assert.ok(global.history.messages.some(m=>/^[\x80-\xff] {8}pool or shallow sea/.test(m.text)));
        assert.equal(global.extensions?.['org.nethack.message-history-bytes'],undefined);
        ({session:copy}=await importLivesnap(saved));
        for(const key of '\x10\x10  \x1b\x12\x10  \x1b\x1a#redo\ns')
            assert.deepEqual(await copy.step(key),await session.step(key));
        assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
    } finally {await copy?.close();await session.close();}
}

// NetHack uses basic glyph colors even on terminals without a 256-color palette.
{
    const original=Terminfo.prototype.tgetnum;
    const capability=mock.method(Terminfo.prototype,'tgetnum',function(id) {
        return id==='Co' ? 8 : original.call(this,id);
    });
    let session;
    try {
        ({session}=await createSession({...base.config,nethackrc:base.config.nethackrc+
            '\nOPTIONS=color,glyph:G_hwall_main/blue,glyph:G_vwall_main/green\n'}));
        let observation;
        for(const key of ' \x06   \x12') observation=await session.step(key);
        const map=observation.screen.cells.slice(1,22).flat();
        assert.ok(map.some(cell=>cell.ch==='─' && cell.color===4));
        assert.ok(map.some(cell=>cell.ch==='│' && cell.color===2));
    } finally { capability.mock.restore(); await session?.close(); }
}
const options='\nOPTIONS=boulder:0\nSYMBOLS=S_room:!,S_sink:;\nROGUESYMBOLS=S_room:?,S_altar:%\n';
const config={...base.config,nethackrc:base.config.nethackrc+options};
for(const split of [false,true]){
    const original=await createSession({...config,nethackrc:config.nethackrc+(split?'ROGUESYMBOLS=S_boulder:~\n':'')});
    let copy;
    try{
        await original.session.step(' ');
        const record=await original.session.exportLivesnap(), d=record.game.parts.presentation.displayOptions;
        assert.deepEqual(d.primarySymbolOverrides,[{symbol:'S_room',codePoint:33},{symbol:'S_sink',codePoint:59},
            ...split?[{symbol:'S_boulder',codePoint:48}]:[]]);
        assert.deepEqual(d.rogueSymbolOverrides,[{symbol:'S_room',codePoint:63},{symbol:'S_altar',codePoint:37},
            ...split?[{symbol:'S_boulder',codePoint:126}]:[]]);
        assert.equal(d.boulderCodePoint,split?undefined:48);
        record.config.nethackrc=base.config.nethackrc+'\nSYMBOLS=S_room:*,S_fountain:%\nROGUESYMBOLS=S_room:&\n';
        copy=await importLivesnap(record);
        assert.deepEqual((await copy.session.exportLivesnap()).game.parts.presentation.displayOptions,d);
        for(const key of ':i\x1b..')assert.deepEqual(await copy.session.step(key),await original.session.step(key));
        // Without the arrays, the launch options in the saved config still apply.
        await copy.session.close();
        record.config.nethackrc=config.nethackrc;
        delete d.primarySymbolOverrides;
        delete d.rogueSymbolOverrides;
        copy=await importLivesnap(record);
        const kept=(await copy.session.exportLivesnap()).game.parts.presentation.displayOptions;
        assert.ok(kept.primarySymbolOverrides.some(({symbol,codePoint})=>symbol==='S_sink' && codePoint===59));
        assert.ok(kept.rogueSymbolOverrides.some(({symbol,codePoint})=>symbol==='S_altar' && codePoint===37));
    }finally{
        await original.session.close();
        await copy?.session.close();
    }
}
console.log('Ordinary primary, rogue and boulder overrides survive conflicting startup symbols.');

const glyphConfig={...base.config,nethackrc:base.config.nethackrc+
    '\nOPTIONS=glyph:G_room/17-34-51\nOPTIONS=glyph:G_sink:U+2603/black\n'+
    'OPTIONS=glyph:G_swallow_air_elemental_top_left:U+250C\n'+
    'OPTIONS=glyph:G_swallow_air_elemental_bottom_right:U+2518\n'+
    'OPTIONS=glyph:G_hwall_sokoban:U+1234/blue\n'+
    'OPTIONS=glyph:G_generic_weapon:U+2602\nOPTIONS=glyph:G_piletop_generic_weapon:U+2603\n'+
    'OPTIONS=glyph:G_piletop_generic_venom:U+2604/#0x00ff\n'};
const glyphGame=await createSession(glyphConfig);
let glyphCopy;
try{
    await glyphGame.session.step(' ');
    const record=await glyphGame.session.exportLivesnap(),display=record.game.parts.presentation.displayOptions;
    assert.deepEqual(display.primaryCustomGlyphOverrides,[
        {symbolSet:'DECgraphics',glyph:'g_generic_weapon',codePoint:0x2602},
        {symbolSet:'DECgraphics',glyph:'g_hwall_sokoban',codePoint:0x1234},
        {symbolSet:'DECgraphics',glyph:'g_piletop_generic_venom',codePoint:0x2604,color:'#0000ff'},
        {symbolSet:'DECgraphics',glyph:'g_piletop_generic_weapon',codePoint:0x2603},
        {symbolSet:'DECgraphics',glyph:'g_room',color:'#112233'},
        {symbolSet:'DECgraphics',glyph:'g_sink',codePoint:0x2603,color:'black'},
        {symbolSet:'DECgraphics',glyph:'g_swallow_air_elemental_bottom_right',codePoint:0x2518},
        {symbolSet:'DECgraphics',glyph:'g_swallow_air_elemental_top_left',codePoint:0x250c}]);
    record.config.nethackrc=base.config.nethackrc+'\nOPTIONS=glyph:G_sink:U+2666/green\n';
    glyphCopy=await importLivesnap(record);
    assert.deepEqual((await glyphCopy.session.exportLivesnap()).game.parts.presentation.displayOptions,display);
    for(const key of '\x06   \x12:i\x1b..')assert.deepEqual(await glyphCopy.session.step(key),await glyphGame.session.step(key));
}finally{
    await glyphGame.session.close();
    await glyphCopy?.session.close();
}
console.log('Custom glyphs retain exact RGB, Unicode and named-set defaults.');

const inactive=structuredClone(base);
const pending=[{symbolSet:'plain',glyph:'g_sink',codePoint:0x2603,color:'#112233'}];
const partial={symbolSet:'IBMgraphics',glyph:'g_hwall_sokoban',codePoint:0x2603};
inactive.game.parts.presentation.displayOptions.primaryCustomGlyphOverrides=[
    ...pending,{...partial,color:'blue'},
    {symbolSet:'Enhanced2',glyph:'g_room',codePoint:0xb7},
    {symbolSet:'Enhanced2',glyph:'g_fountain',codePoint:0x2320,color:'#0096ff'}
];
inactive.game.parts.presentation.displayOptions.rogueCustomGlyphOverrides=[{...pending[0],symbolSet:'RogueIBM',color:'#000000'}];
// Active and deferred overrides must survive navigation and branching,
// even when the two launches install different glyphs before restore.
{
    const saved=structuredClone(inactive);
    saved.game.parts.presentation.displayOptions.primaryCustomGlyphOverrides.push(
        {symbolSet:'DECgraphics',glyph:'g_sink',color:'blue'});
    const control=await importLivesnap(saved);
    let altered;
    try{
        saved.config.nethackrc+='\nOPTIONS=glyph:G_room:U+2666/green,glyph:G_sink:U+2603/white\n';
        altered=await importLivesnap(saved);
        for(const key of '\x12s\x1a#redo\n\x1a.'){
            const observation=await control.session.step(key);
            assert.deepEqual(await altered.session.step(key),observation);
            if(observation.phase==='command')assert.deepEqual(
                (await altered.session.exportLivesnap()).game,(await control.session.exportLivesnap()).game);
        }
    }finally{
        await control.session.close();
        await altered?.session.close();
    }
}
const inactiveCopy=await importLivesnap(inactive);
try{
    await inactiveCopy.session.step('\x12');
    const display=(await inactiveCopy.session.exportLivesnap()).game.parts.presentation.displayOptions;
    assert.deepEqual(display.primaryCustomGlyphOverrides,[partial,...pending]);
    assert.deepEqual(display.rogueCustomGlyphOverrides,[{...pending[0],symbolSet:'RogueIBM',color:'black'}]);
}finally{await inactiveCopy.session.close();}

const boulderSave=structuredClone(base);
boulderSave.game.parts.presentation.drawnGlyphs.push({
    x:14,y:11,glyph:{kind:'object',detail:{kind:'object',object:'boulder'}}});
const reference=await importLivesnap(boulderSave);
try{
    const altered=structuredClone(boulderSave);
    altered.config.nethackrc=altered.config.nethackrc.replace('OPTIONS=symset:DECgraphics','OPTIONS=boulder:0');
    const transferred=await importLivesnap(altered);
    try{
        assert.equal(reference.observation.screen.cells[12][13].ch,'`');
        assert.deepEqual(transferred.observation,reference.observation);
    }finally{await transferred.session.close();}
}finally{await reference.session.close();}

// A boulder override the new game already has must not reload the symbol set
// and repaint a screen whose colors came from the running terminal.
{
    const config={...base.config,seed:7020,datetime:'20260702170000',nethackrc:
        'OPTIONS=name:Explorer,role:Samurai,race:human,gender:female,align:lawful\n'+
        'OPTIONS=playmode:debug,!tutorial,!autopickup,mods:none\nOPTIONS=suppress_alert:3.4.3\n'+
        'OPTIONS=symset:DECgraphics\nOPTIONS=boulder:0\nOPTIONS=fruit:mango\n'};
    const live=await createSession(config);
    let copy;
    try{
        let observation;
        for(const key of ' khjbjhi\x1bylnj10shynbbnnhkldt::\x07chickatrice\r#polyself\rwerewolf\r10sU'+
            '\x17Candelabrum of Invocation\r :10sblkhyn\x07chickatrice\r\x07green slime\r\x16?\r>w')
            observation=await live.session.step(key);
        assert.equal(observation.screen.cells[14][26].color,3);
        const record=await live.session.exportLivesnap();
        assert.equal(record.game.parts.presentation.displayOptions.boulderCodePoint,48);
        copy=await importLivesnap(record);
        assert.deepEqual(copy.observation.screen,observation.screen);
    }finally{
        await live.session.close();
        await copy?.session.close();
    }
}
console.log('A matching boulder override keeps the imported screen as the running game drew it.');
