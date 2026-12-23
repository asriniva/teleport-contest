import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSession, importLivesnap } from '../phase2-adapter.mjs';

const base=JSON.parse(await readFile(new URL('../phase2/example/base.livesnap.json',import.meta.url)));
{
    // The deferred config reread selects an empty section after startup clears opt_initial.
    const config={...base.config,seed:2027,nethackrc:'CHOOSE=play,skip\n[play]\n'
        +'OPTIONS=name:Explorer,role:Valkyrie,race:human,gender:female,align:neutral,playmode:debug,!tutorial\n[skip]\n'};
    const {session}=await createSession(config);
    let copy;
    try {
        await session.step(' ');
        const saved=await session.exportLivesnap();
        assert.equal(saved.game.parts.global.extensions['org.nethack.config-options'].initial,false);
        const restored=await importLivesnap(saved);
        copy=restored.session;
        assert.deepEqual(restored.observation.rng,[]);
        assert.deepEqual(await copy.exportLivesnap(),saved);
        let observation;
        for (const key of '#optionsfull\n>>>>>>p\ng\n') {
            observation=await session.step(key);
            assert.deepEqual(await copy.step(key),observation);
        }
        assert.match(observation.screen.cells[0].map(cell=>cell.ch).join(''),/versinfo.*--More--/);
        for (const key of ' s\x1a#redo\n') assert.deepEqual(await copy.step(key),await session.step(key));
        assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
    } finally { await session.close(); await copy?.close(); }
}
{
    const {session}=await createSession({...base.config,seed:2026,
        nethackrc:base.config.nethackrc+'\nOPTIONS=pettype:cat,color,petattr:inverse\n'});
    let copy;
    try {
        let observation;
        for (const key of ' #optionsfull\n>>>>>>b\na') observation=await session.step(key);
        assert.ok(observation.screen.cells.some(row=>row.some(cell=>cell.ch==='f' && cell.attr===1)));
        const restored=await importLivesnap(await session.exportLivesnap());
        copy=restored.session;
        assert.deepEqual(restored.observation.screen,observation.screen);
        for (const key of '\x12s\x1a#redo\n') assert.deepEqual(await copy.step(key),await session.step(key));
    } finally { await session.close(); await copy?.close(); }
}
{
    const config={...base.config,seed:2026,nethackrc:'OPTIONS=name:Explorer,role:Wizard,race:elf,gender:female,align:chaotic\n'
        +'OPTIONS=playmode:debug,tutorial,!autopickup,pettype:horse\nOPTIONS=suppress_alert:3.4.3\nOPTIONS=symset:DECgraphics\n'
        +'CHOOSE=room,hall\n[room]\nOPTIONS=mention_decor\n[hall]\nOPTIONS=!mention_decor\n'};
    const {session}=await createSession(config);
    let copy;
    try {
        for (const key of ' y       ...') await session.step(key);
        ({session:copy}=await importLivesnap(await session.exportLivesnap()));
        async function compare(keys) {
            let observation;
            for (const key of keys) {
                observation=await session.step(key);
                assert.deepEqual(await copy.step(key),observation);
            }
            return observation;
        }
        const toggle=await compare('#optionsfull\n>>o\n');
        assert.match(toggle.screen.cells[0].map(cell=>cell.ch).join(''),/mention_decor' option toggled off/);
        const exit=await compare('   #quit\ny');
        assert.deepEqual(exit.rng,['rn2(2)=0']);
    } finally { await session.close(); await copy?.close(); }
}
for(const option of ['fruit','autopickup']){
    const record=JSON.parse(await readFile(new URL('../phase2/example/quendor.livesnap.json',import.meta.url)));
    const path=record.config.configfile_path='/nethack/options.rc', mod=record.config.jsModules[0];
    const message="'"+option+"' option toggled off.";
    mod.files[mod.entry]=mod.files[mod.entry].replace('export function install(api) {',
        'export function install(api) {api.on("hero_climb",async()=>{await api.pline('+JSON.stringify(message)+');return false;});');
    const files=[], context=i=>({storage:{getItem:()=>null,setItem(_,s){files[i]=JSON.parse(s).files[path];}}});
    const {session}=await importLivesnap(record,record.config,context(0));
    let copy;
    try {
        await session.step('<');
        const save=await session.exportLivesnap();
        assert.equal(save.game.parts.global.history.pendingMessage.text,message);
        ({session:copy}=await importLivesnap(save,save.config,context(1)));
        assert.deepEqual(await copy.exportLivesnap(),save);
        if(option==='autopickup'){
            let live;
            for(const key of '#optionsfull\n>>>>>>p\ng\n'){
                live=await session.step(key);
                assert.deepEqual(await copy.step(key),live);
            }
            assert.equal(live.phase,'command');
        }
        for(const key of '#saveoptions\n   yes\n')
            assert.deepEqual(await copy.step(key),await session.step(key));
    } finally { await session.close(); await copy?.close(); }
    assert.doesNotMatch(Buffer.from(files[0],'base64').toString(),/^OPTIONS=fruit:/m);
    assert.equal(files[1],files[0]);
}
{
    const config={...base.config,nethackrc:base.config.nethackrc+'\nOPTIONS=crash_name:Launch,crash_urlmax:75\n'};
    const {session}=await createSession(config), key='org.nethack.crash-options', menu='#optionsfull\n>>>>>';
    async function play(s,keys) { let o; for (const k of keys) o=await s.step(k); return o; }
    try {
        await play(session,' ');
        assert.equal((await session.exportLivesnap()).game.parts.global.extensions[key],undefined);
        for (const [item,value] of [['c','runner@example.invalid'],['d','Rowan'],['e','180']])
            await play(session,menu+item+'\n'+value+'\n');
        await play(session,'s');
        const saved=await session.exportLivesnap(), copy=await importLivesnap(saved);
        try {
            assert.deepEqual(saved.game.parts.global.extensions[key],{crash_email:'runner@example.invalid',crash_name:'Rowan',crash_urlmax:180});
            for (const k of menu+'\x1b\x1a#redo\n') assert.deepEqual(await copy.session.step(k),await session.step(k));
            assert.deepEqual(await copy.session.exportLivesnap(),await session.exportLivesnap());
        } finally { await copy.session.close(); }
        saved.game.parts.global.extensions[key].crash_urlmax=74;
        await assert.rejects(importLivesnap(saved),/Invalid Livesnap crash options/);
    } finally { await session.close(); }
}
{
    const config={...base.config,nethackrc:base.config.nethackrc+'OPTIONS=eight_bit_tty\n'};
    const {session}=await createSession(config), key='org.nethack.menu-pattern-bytes';
    try {
        // Wish for the named dagger, then add a red rule through the menu.
        for(const k of ' \x17dagger named silver \xe9 marker\n#optionsfull\n>>>>>>>a\nasilver \xe9 marker\nbax')await session.step(k);
        const record=await session.exportLivesnap(), copy=await importLivesnap(record);
        try {
            const inventory=await session.step('i');
            const item=inventory.screen.cells.find(row=>row.map(cell=>cell.ch).join('').includes('silver'));
            assert.equal(item.find(cell=>cell.ch==='s').color,1);
            assert.deepEqual(await copy.session.step('i'),inventory);
            for(const k of '\x1b\x1ai\x1b#redo\n')
                assert.deepEqual(await copy.session.step(k),await session.step(k));
        } finally { await copy.session.close(); }
        record.game.parts.presentation.extensions[key][0]=[65];
        await assert.rejects(importLivesnap(record),/Invalid rule pattern bytes/);
    } finally { await session.close(); }
}
for(const [option,editor,response,suffix,capability] of [
    [',!dropped_nopick,pickup_types:)','>>>>>>t','>silver \xe9 marker\nxkde@','jki\x1b','org.nethack.pickup-pattern-bytes'],
    ['','>>>>>>>b','silver \xe9 marker\nbx','de','org.nethack.message-pattern-bytes']
]){
    const config={...base.config,nethackrc:base.config.nethackrc+'OPTIONS=eight_bit_tty'+option+'\n'};
    const {session}=await createSession(config);
    try {
        for(const key of ' \x17dagger named silver \xe9 marker\n#optionsfull\n'+editor+'\na'+response)await session.step(key);
        const save=await session.exportLivesnap(), copy=await importLivesnap(save);
        try {
            assert.ok(save.game.manifest.requirements.includes(capability));
            for(const key of suffix)assert.deepEqual(await copy.session.step(key),await session.step(key));
            assert.deepEqual(await copy.session.exportLivesnap(),await session.exportLivesnap());
        } finally { await copy.session.close(); }
        save.game.parts.global.extensions[capability][0]=[0];
        await assert.rejects(importLivesnap(save),/Invalid rule pattern bytes/);
    } finally { await session.close(); }
}
// Force an unambiguous fallback once the TTY drops the confirmation.
// Older exports put terminal options on the global document. Import them
// once, reject conflicting owners and emit the same current presentation.
async function checkLegacyDisplay(save,key) {
    const legacy=structuredClone(save), {manifest,parts}=legacy.game;
    assert.ok(!manifest.requirements?.includes(key));
    assert.ok(!Object.hasOwn(parts.global.extensions,key));
    (manifest.requirements??=[]).push(key);
    manifest.requirements.sort();
    parts.global.extensions[key]=structuredClone(parts.presentation.extensions[key]);
    const field=key.endsWith('tty-options')?'nullPadding':'backgroundColors';
    parts.presentation.extensions[key][field]=!parts.global.extensions[key][field];
    await assert.rejects(importLivesnap(legacy),/duplicate display option/);
    delete parts.presentation.extensions[key];
    const {session}=await importLivesnap(legacy);
    try { assert.deepEqual(await session.exportLivesnap(),save); }
    finally { await session.close(); }
}

async function forgetToggle(session,key) {
    const save=await session.exportLivesnap();
    assert.equal(save.game.parts.global.extensions[key],undefined);
    for(const k of 'z\x1f'.repeat(12))await session.step(k);
    const {history}= (await session.exportLivesnap()).game.parts.global;
    assert.ok(!history.messages.some(m=>m.text.includes(' option toggled ')));
}

// Full options can leave confirmations disabled until the compact menu closes.
for(const [choice,after] of [['c',''],['i',''],['i','O\x1b'],['i','mO\x1b'],['i','z\x1f'.repeat(12)]]){
    const config={...base.config,nethackrc:base.config.nethackrc+'\nBIND=~:toggle(bgcolors)\n'};
    const {session}=await createSession(config);
    let copy;
    try {
        for(const k of ' #optionsfull\n>>'+choice+'\n   s'+after)await session.step(k);
        const save=await session.exportLivesnap();
        if(after.length>3){
            const state=save.game.parts.global.extensions['org.nethack.config-options'];
            assert.equal(state.messages,false);
            state.messages=0;
            await assert.rejects(importLivesnap(save),/Invalid Livesnap configured options/);
            state.messages=false;
        } else assert.deepEqual(save.game.manifest.requirements??[],[]);
        ({session:copy}=await importLivesnap(save));
        assert.deepEqual(await copy.exportLivesnap(),save);
        const next=await session.step('~');
        assert.equal(next.phase,'command');
        assert.equal(next.screen.cells[0].map(c=>c.ch).join('').trim(),
            choice==='c'||after==='O\x1b' ? "'bgcolors' option toggled off." : '');
        assert.deepEqual(await copy.step('~'),next);
        for(const k of '\x1a#redo\ns')assert.deepEqual(await copy.step(k),await session.step(k));
    } finally {await copy?.close();await session.close();}
}

// A typed answer can contain text resembling a toggle confirmation.
for(const input of [" Oga>ruby  'bgcolors' option toggled off.\n\x1b\x1b   s",
                    " #annotate\nfoo  'bgcolors' option toggled off.\ns"]){
    const config={...base.config,nethackrc:base.config.nethackrc+'\nBIND=~:toggle(bgcolors)\n'};
    const {session}=await createSession(config);
    let copy;
    try {
        for(const k of input)await session.step(k);
        const save=await session.exportLivesnap();
        assert.deepEqual(save.game.manifest.requirements??[],[]);
        ({session:copy}=await importLivesnap(save));
        for(const k of '~   s')assert.deepEqual(await copy.step(k),await session.step(k));
    } finally {await copy?.close();await session.close();}
}

for (const setting of ['mention_decor','!mention_decor']) {
    const {session}=await createSession({...base.config,nethackrc:base.config.nethackrc+'OPTIONS='+setting+'\n'});
    let copy;
    try {
        await session.step(' ');
        const saved=await session.exportLivesnap(), g=saved.game.parts.global;
        assert.equal(!!g.gameplayFlags.mentionDecor,setting==='mention_decor');
        assert.equal(g.extensions['org.nethack.config-options'],undefined);
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
    } finally {await copy?.close();await session.close();}
}

// A deferred OPTIONS read keeps the first handler-only menu from redrawing.
{
    const {session}=await createSession(base.config);
    let copy;
    try {
        await session.step(' ');
        ({session:copy}=await importLivesnap(await session.exportLivesnap()));
        for (const key of '#optionsfull\n>>>>>>p\n') assert.deepEqual(await copy.step(key),await session.step(key));
        const selected=await session.step('g');
        assert.deepEqual(await copy.step('g'),selected);
        assert.match(selected.screen.cells[4].map(c=>c.ch).join(''),/b - \(not available\)/);
        const done=await session.step('\n');
        assert.equal(done.phase,'command');
        assert.deepEqual(await copy.step('\n'),done);
    } finally {await copy?.close();await session.close();}
}
{
    const {session}=await createSession(base.config);
    let copy;
    try {
        let obs;
        for (const key of ' #optionsfull\n>>>>>>b\nb') obs=await session.step(key);
        assert.equal(obs.screen.cells[6][4].attr,0);
        const resumed=await importLivesnap(await session.exportLivesnap());
        copy=resumed.session;
        assert.deepEqual(resumed.observation.screen,obs.screen);
        const redraw=await session.step('\x12');
        assert.equal(redraw.screen.cells[6][4].attr,2);
        assert.deepEqual(await copy.step('\x12'),redraw);
    } finally {await copy?.close();await session.close();}
}

// Empty input may look like Escape in recall, even though parseoptions ran.
for(const answer of ['h\ng\n','h\n\n','n\n\n','n\n\x1b']){
    const {session}=await createSession(base.config);
    let copy;
    try {
        for(const key of ' #optionsfull\n>>>>>>'+answer+'s')await session.step(key);
        const save=await session.exportLivesnap();
        ({session:copy}=await importLivesnap(save));
        assert.deepEqual(await copy.exportLivesnap(),save);
        for(const key of '#optionsfull\n>>>>>>p\ng\n')
            assert.deepEqual(await copy.step(key),await session.step(key));
    } finally {await copy?.close();await session.close();}
}

// Remember interactive parsing after the confirmation leaves message history.
for(const [option,keys] of [['pile_limit',' #optionsfull\n>>>>>>e\n7\n'],['pickup_types',' Ooac\n\x1bs'],['undo',' ~ '],['showdamage',' v '],['autopickup',' Ofn\x1b'],
    ['mention_decor',' V '],['menucolors',' x '],['scores',' #optionsfull\n>>>>>>h\n7top/2around/own\n'],['statushilites',' #optionsfull\n>>>>>>l\n8\n']]){
    const config={...base.config,nethackrc:base.config.nethackrc+'\nOPTIONS=pile_limit:7\nBIND=~:toggle(undo)\nBIND=v:toggle(showdamage)\nBIND=V:toggle(mention_decor)\nBIND=x:toggle(menucolors)\n'};
    if(option==='autopickup')config.nethackrc=config.nethackrc.replace('!autopickup,','');
    const {session}=await createSession(config);
    let copy;
    try {
        for(const k of keys)await session.step(k);
        for(let i=0;i<25;i++)for(const k of '#junk'+i+'\n')await session.step(k);
        const save=await session.exportLivesnap();
        if(option!=='pile_limit'){
            if(option==='undo')assert.equal(save.settings.historyEnabled,false);
            else if(option==='mention_decor')assert.equal(save.game.parts.global.gameplayFlags.mentionDecor,true);
            else if(option==='menucolors')assert.equal(save.game.parts.presentation.displayOptions.useMenuColor,true);
            else if(option==='scores')assert.equal(save.game.parts.global.gameplayFlags.scoreListTop,7);
            else if(option==='statushilites')assert.equal(save.game.parts.presentation.displayOptions.statusHighlightTurns,8);
            else if(option==='autopickup')assert.equal(save.game.parts.global.gameplayFlags.pickup,true);
            else if(option==='showdamage')assert.equal(save.game.parts.global.gameplayFlags.showDamageMessages,true);
            else assert.deepEqual(save.game.parts.global.gameplayFlags.pickupClasses,['coin','weapon']);
            assert.deepEqual(save.game.manifest.requirements??[],[]);
        } else assert.deepEqual(save.game.parts.global.extensions['org.nethack.config-options'],{names:[],parsed:true});
        ({session:copy}=await importLivesnap(save));
        assert.deepEqual(await copy.exportLivesnap(),save);
        let observation;
        for(const k of '\x12\x1a#redo\n#optionsfull\n>>>>>>p\ng\n'){
            observation=await session.step(k);
            assert.deepEqual(await copy.step(k),observation);
        }
        assert.match(observation.screen.cells[0].map(c=>c.ch).join(''),/versinfo.*--More--/);
        assert.deepEqual(await copy.step(' '),await session.step(' '));
        if(option!=='pile_limit')continue;
        save.game.parts.global.extensions['org.nethack.config-options'].parsed=false;
        await assert.rejects(importLivesnap(save),/Invalid Livesnap configured options/);
    } finally {await copy?.close();await session.close();}
}

// The boundary alternatives cover every cursor. Expanding them separately used
// to exhaust the transition budget before the first command was available.
{
    const pattern="^a{0,10000}(^|$|\\b|\\B)("+[..."abcdefghijklmnopqrstuvwxyz'"].join('|')+")autopickup' option toggled";
    const {session}=await createSession({...base.config,nethackrc:base.config.nethackrc+
        '\nBIND=v:toggle(autopickup)\nMSGTYPE=hide "'+pattern+'"\n'});
    let copy;
    try {
        const first=await session.step(' ');
        assert.equal(first.phase,'command');
        const toggled=await session.step('v');
        assert.equal(toggled.screen.cells[0].map(c=>c.ch).join('').trim(),'');
        const save=await session.exportLivesnap();
        assert.ok(save.game.parts.global.gameplayFlags.messageRules.some(rule=>rule.pattern===pattern && rule.action==='hide'));
        assert.deepEqual((await session.step('\x1a')).screen,first.screen);
        let redone;
        for(const key of '#redo\n')redone=await session.step(key);
        assert.deepEqual(redone.screen,toggled.screen);
        ({session:copy}=await importLivesnap(save));
        for(const key of 'v\x1a#redo\nv')assert.deepEqual(await copy.step(key),await session.step(key));
    } finally {await copy?.close();await session.close();}
}

// A filtered bound toggle clears pending redraws. Ordinary @ and a bare #toggle do not.
for (const [name,keys] of [['autopickup','v'],['autodescribe','v'],['whatis_menu','v'],
    ['whatis_moveskip','v'],['perm_invent','v'],['autopickup','@'],['autopickup','@#toggle\n'],['time','@v']]) {
    const pattern=keys==='@v'?'option toggled':name+"' option toggled";
    const {session}=await createSession({...base.config,nethackrc:base.config.nethackrc.replace('!autopickup,','')+
        `\nBIND=v:toggle(${name})\nBIND=~:toggle(undo)\nMSGTYPE=hide "${pattern}"\n`});
    let copy;
    try {
        for (const key of ' '+keys+'\x1a#redo\n') await session.step(key);
        const save=await session.exportLivesnap();
        assert.deepEqual(save.game.manifest.requirements??[],[]);
        ({session:copy}=await importLivesnap(save));
        assert.deepEqual(await copy.step('~'),await session.step('~'));
    } finally { await copy?.close();await session.close(); }
}
// Editing launch completions clears pending redraws, even when the override count stays fixed.
for (const keys of [' s', ...['a','ab'].map(edit=>' #optionsfull\n:autocompletions\n\n'+edit+'\n\x1a#redo\ns')]) {
    const {session}=await createSession({...base.config,nethackrc:base.config.nethackrc+
        '\nAUTOCOMPLETE=!adjust\nBIND=~:toggle(undo)\n'});
    let copy;
    try {
        for (const key of keys) await session.step(key);
        const save=await session.exportLivesnap();
        assert.deepEqual(save.game.manifest.requirements??[],[]);
        ({session:copy}=await importLivesnap(save));
        assert.deepEqual(await copy.step('~'),await session.step('~'));
    } finally { await copy?.close();await session.close(); }
}
// Silent changes survive after search replaces the menu in repeat history.
for(const [keys,expected] of [['~',/^OPTIONS=!bgcolors$/m],['Obb\x1bs',/^OPTIONS=number_pad:1$/m],['Obf\x1bs',/^OPTIONS=number_pad:-1$/m],
    ['#optionsfull\n:autocompletions\n\na\n\x1a#redo\ns',/^AUTOCOMPLETE=!adjust$/m],
    ['#optionsfull\n:bind keys\n\nav:search\n \x1b\x1a#redo\ns',/^BIND=v:search$/m],
    ['#optionsfull\n:status condition fields\n\na\n\x1a#redo\ns',/^OPTIONS=cond_barehanded$/m],
    ['#optionsfull\n:status highlight rules\n\njab\n \x1b\x1b\x1a#redo\ns',/^OPTIONS=hilite_status: gold\/always\/red/m],
    ['#optionsfull\n>>>>>a\nu\ns',/^OPTIONS=autounlock:/m],
    ['#optionsfull\n>>>>>q\nC\ns',/^OPTIONS=paranoid_confirmation:/m],
    ['#optionsfull\n>>>>>p\n$!)\ns',/^OPTIONS=packorder:/m],
    ['#optionsfull\n>>>>>f\ni\nas',/^OPTIONS=disclose:/m],
    ['#optionsfull\n>>>>>k\n0s',/^OPTIONS=menu_objsyms:none$/m],
    ['#optionsfull\n>>>>>j\nb\nbs',/^OPTIONS=menu_headings:red/m],
    ['O>c\x1bs',/^OPTIONS=!customcolors$/m],['O>d\x1bs',/^OPTIONS=!customsymbols$/m],
    ['O>e\x1bs',/^OPTIONS=hilite_pet$/m],['O>f\x1bs',/^OPTIONS=hilite_pile$/m],
    ['O>g\x1bs',/^OPTIONS=showrace$/m],['O>h\x1bs',/^OPTIONS=!sparkle$/m],
    ['O>j\x1bs',/^OPTIONS=hitpointbar$/m],
    ['#optionsfull\n>>>>>>a\nf s',/^OPTIONS=perminv_mode:full$/m],
    ['#optionsfull\n>>>>>>b\nbs',/^OPTIONS=petattr:bold$/m],
    ['#optionsfull\n>>>>>>h\n7top/2around/own\ns',/^OPTIONS=scores:7 top/m],
    ['#optionsfull\n>>>>>>h\n7top\n s#optionsfull\n>>>>>>h\ng\ns',/^OPTIONS=scores:none$/m],
    ['#optionsfull\n>>>>>>h\ng\ns',/^(?![\s\S]*OPTIONS=scores:)/],
    ['#optionsfull\n>>>>>>p\ng\ns',/^OPTIONS=versinfo:3$/m],
    ['#optionsfull\n>>>>>>k\nds',/^OPTIONS=sortvanquished:d$/m],
    ['#optionsfull\n>>>>>>l\n8\ns',/^OPTIONS=statushilites:8$/m],
    ['#optionsfull\n>>>>>>l\noff\ns',/^OPTIONS=statushilites:0$/m],
    ['#optionsfull\n>>>>>>l\n\ns',/^OPTIONS=statushilites:3$/m],
    ['#optionsfull\n>>>>>>l\n\x1bs',/^(?![\s\S]*OPTIONS=statushilites:)/],
    ['#optionsfull\n>>>>>>e\n5\ns',/^OPTIONS=pile_limit:5$/m],
    ['#optionsfull\n>>>>>>h\n \ns',/^(?![\s\S]*OPTIONS=scores:)/],
    ['#optionsfull\n>>>>>>m\n3\ns',/^OPTIONS=statuslines:3$/m],
    ['#optionsfull\n>>>>>m\nts',/^OPTIONS=menustyle:/m],
    ['#optionsfull\n>>>>>n\ncs',/^OPTIONS=msg_window:/m],
    ['#optionsfull\n>>>>>>g\nws',/^OPTIONS=runmode:/m],
    ['#optionsfull\n>>>>>>j\nfs',/^OPTIONS=sortloot:/m],
    ['#optionsfull\n>>>>>l\n2\ns',/^OPTIONS=menuinvertmode:/m],
    ['#optionsfull\n>>>>>>e\n8\ns',/^OPTIONS=pile_limit:/m],
    ['#optionsfull\n>>>>>>q\nms',/^OPTIONS=whatis_coord:/m],
    ['Oamango\ndehoac\n\x1bs',/^OPTIONS=pickup_types:/m]]){
    const path='/nethack/options.rc', files=[];
    const config={...base.config,configfile_path:path,nethackrc:base.config.nethackrc+'\nBIND=~:toggle(bgcolors)\n'};
    const context=index=>({storage:{getItem:()=>null,setItem(_,value){files[index]=JSON.parse(value).files[path];}}});
    const {session}=await createSession(config,context(0));
    let copy;
    try {
        await session.step(' ');
        let observation;
        for(const k of keys)observation=await session.step(k);
        while(observation.phase==='prompt')observation=await session.step(' ');
        if(keys==='~')for(const k of ':~:~:')await session.step(k);
        const save=await session.exportLivesnap();
        if(keys==='~'){
            const messages=save.game.parts.global.history.messages.map(m=>m.text);
            assert.ok(messages.includes("'bgcolors' option toggled on."));
            assert.ok(messages.includes("'bgcolors' option toggled off."));
        }
        assert.deepEqual(save.game.manifest.requirements ?? [],keys.startsWith('Ob')?['org.nethack.binding-order']:[]);
        ({session:copy}=await importLivesnap(save,config,context(1)));
        if (keys.startsWith('#optionsfull\n:'))
            for (const key of '~\x1a') assert.deepEqual(await copy.step(key),await session.step(key));
        for(const key of '#saveoptions\n   yes\n')
            assert.deepEqual(await copy.step(key),await session.step(key));
    } finally { await session.close();await copy?.close(); }
    assert.match(Buffer.from(files[0],'base64').toString(),expected);
    assert.equal(files[1],files[0]);
}
// Both toggles leave the same map display, but #saveoptions records the
// selected option. The choice must outlive the confirmation in the ring.
{
    const path='/nethack/options.rc';
    const config={...base.config,configfile_path:path,
        nethackrc:base.config.nethackrc+'\nBIND=~:toggle(ascii_map),@:toggle(tiled_map)\n'};
    const maps=[];
    for (const [key,line] of [['~','OPTIONS=!ascii_map'],['@','OPTIONS=tiled_map']]) {
        const files=[];
        const context=i=>({storage:{getItem:()=>null,setItem(_,v){files[i]=JSON.parse(v).files[path];}}});
        const {session}=await createSession(config,context(0));
        let copy;
        try {
            await session.step(' ');
            let view=await session.step(key);
            while(view.phase==='prompt')view=await session.step(' ');
            for (const k of 'z\x1f'.repeat(12)) await session.step(k);
            const save=await session.exportLivesnap();
            maps.push(save.game.parts.presentation.extensions['org.nethack.map-options']);
            ({session:copy}=await importLivesnap(save,config,context(1)));
            for (const k of '#saveoptions\n   yes\n')
                assert.deepEqual(await copy.step(k),await session.step(k));
        } finally { await session.close(); await copy?.close(); }
        assert.equal(files[1],files[0]);
        assert.ok(Buffer.from(files[0],'base64').toString().split('\n').includes(line));
    }
    assert.deepEqual(maps[0],maps[1]);
}
for (const [first,next] of [['guicolor','guicolor'],['wraptext','wraptext'],['ascii_map','tiled_map'],['tiled_map','ascii_map']]) {
    const config={...base.config,nethackrc:base.config.nethackrc+'\nBIND=~:toggle('+first+'),@:toggle('+next+')\n'};
    const {session}=await createSession(config);
    try {
        for(const key of ' ~') {
            let observed=await session.step(key);
            while(observed.phase==='prompt') observed=await session.step(' ');
        }
        for(const forget of [false,true]) {
            if(forget) await forgetToggle(session,'org.nethack.map-options');
            const saved=await session.exportLivesnap();
            if(forget) {
                const malformed=structuredClone(saved);
                malformed.game.parts.presentation.extensions['org.nethack.map-options'].guiColor=1;
                await assert.rejects(importLivesnap(malformed),/Invalid Livesnap map options/);
            }
            const {session:copy}=await importLivesnap(saved);
            try {
                let changed=await session.step('@');
                assert.deepEqual(await copy.step('@'),changed);
                assert.ok(changed.screen.cells[0].map(c=>c.ch).join('').includes("'"+next+"' option toggled "));
                while(changed.phase==='prompt') {
                    changed=await session.step(' ');
                    assert.deepEqual(await copy.step(' '),changed);
                }
                for(const key of '\x1a#redo\n')
                    assert.deepEqual(await copy.step(key),await session.step(key));
                assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
            } finally {await copy.close();}
            await session.step('\x1a');
        }
    } finally {await session.close();}
}
for(const enabled of [true,false]){
    const config={...base.config,nethackrc:base.config.nethackrc+'OPTIONS='+(enabled?'':'!')+'sounds\nBIND=v:toggle(sounds)\n'};
    const {session}=await createSession(config), key='org.nethack.sound-option';
    try {
        await session.step(' ');
        let toggled=await session.step('v');
        while(toggled.phase==='prompt')toggled=await session.step(' ');
        const legacy=await session.exportLivesnap();
        assert.equal(legacy.game.parts.global.extensions[key],undefined);
        assert.equal(legacy.game.parts.global.extensions['org.nethack.config-options'],undefined);
        const recovered=await importLivesnap(legacy);
        try {
            assert.deepEqual(await recovered.session.step('s'),await session.step('s'));
            assert.deepEqual(await recovered.session.exportLivesnap(),await session.exportLivesnap());
        } finally { await recovered.session.close(); }
        await forgetToggle(session,key);
        const saved=await session.exportLivesnap(),copy=await importLivesnap(saved);
        assert.deepEqual(saved.game.parts.global.extensions[key],{enabled:!enabled});
        try {
            for(const k of '#optionsfull\n>>>\x1b\x1a#redo\nv'){
                toggled=await session.step(k);
                assert.deepEqual(await copy.session.step(k),toggled);
            }
            while(toggled.phase==='prompt'){
                toggled=await session.step(' ');
                assert.deepEqual(await copy.session.step(' '),toggled);
            }
            assert.equal((await copy.session.exportLivesnap()).game.parts.global.extensions[key],undefined);
        } finally { await copy.session.close(); }
        saved.game.parts.global.extensions[key].enabled=0;
        await assert.rejects(importLivesnap(saved),/Invalid Livesnap sound option/);
    } finally { await session.close(); }
}
for (const enabled of [true,false]) {
    const config={...base.config,nethackrc:base.config.nethackrc+'\nOPTIONS='+(enabled?'':'!')+'null\nBIND=~:toggle(null)\n'};
    const {session}=await createSession(config), key='org.nethack.tty-options';
    try {
        await session.step(' ');
        assert.equal((await session.exportLivesnap()).game.parts.presentation.extensions?.[key],undefined);
        let toggle=await session.step('~');
        while (toggle.phase==='prompt') toggle=await session.step(' ');
        const legacy=await session.exportLivesnap();
        assert.equal(legacy.game.parts.presentation.extensions?.[key],undefined);
        assert.equal(legacy.game.parts.global.extensions['org.nethack.config-options'],undefined);
        const recovered=await importLivesnap(legacy);
        try {
            assert.deepEqual(await recovered.session.step('s'),await session.step('s'));
            assert.deepEqual(await recovered.session.exportLivesnap(),await session.exportLivesnap());
        } finally { await recovered.session.close(); }
        await forgetToggle(session,key);
        const saved=await session.exportLivesnap(), copy=await importLivesnap(saved);
        assert.deepEqual(saved.game.parts.presentation.extensions?.[key],{nullPadding:!enabled});
        try {
            for (const k of '#optionsfull\n>>>\x1b\x1a#redo\n~')
                assert.deepEqual(await copy.session.step(k),await session.step(k));
            assert.equal((await copy.session.exportLivesnap()).game.parts.presentation.extensions?.[key],undefined);
        } finally { await copy.session.close(); }
        await checkLegacyDisplay(saved,key);
        saved.game.parts.presentation.extensions[key].nullPadding=1;
        await assert.rejects(importLivesnap(saved),/Invalid Livesnap tty options/);
    } finally { await session.close(); }
}
for (const binding of ['', 'BIND=~:toggle(undo)']) {
    const {session}=await createSession({...base.config,nethackrc:base.config.nethackrc+'\n'+binding+'\n'});
    let copy;
    try {
        for (const k of ' O\x1bs') await session.step(k);
        const saved=await session.exportLivesnap();
        assert.ok(saved.game.parts.presentation.extensions?.['org.nethack.map-options']);
        assert.ok(!saved.game.manifest.requirements?.includes('org.nethack.map-options'));
        copy=(await importLivesnap(saved)).session;
        assert.deepEqual(await copy.exportLivesnap(),saved);
        for (const k of binding ? '~' : 'O\x1b\x1a#redo\n')
            assert.deepEqual(await copy.step(k),await session.step(k));
    } finally { await copy?.close(); await session.close(); }
}
for(const enabled of [true,false]){
    const config={...base.config,nethackrc:base.config.nethackrc+'\nOPTIONS='+(enabled?'':'!')+'bgcolors\nBIND=~:toggle(bgcolors)\n'};
    const {session}=await createSession(config);
    const key='org.nethack.map-options';
    try{
        let o=session.step(' ');
        while(o.phase==='prompt')o=session.step(' ');
        assert.equal((await session.exportLivesnap()).game.parts.presentation.extensions?.[key],undefined);
        o=session.step('~');
        while(o.phase==='prompt')o=session.step(' ');
        const legacy=await session.exportLivesnap();
        assert.equal(legacy.game.parts.presentation.extensions?.[key],undefined);
        const copy=await importLivesnap(legacy);
        try{
            assert.deepEqual(copy.session.step('.'),session.step('.'));
            assert.deepEqual(await copy.session.exportLivesnap(),await session.exportLivesnap());
        } finally {await copy.session.close();}
        await forgetToggle(session,key);
        const later=await session.exportLivesnap();
        assert.equal(later.game.parts.presentation.extensions[key].backgroundColors,!enabled);
        assert.equal(later.game.parts.presentation.extensions[key].pendingRedraw,false);
        assert.equal(later.game.parts.presentation.extensions[key].pendingGlyphReset,false);
        await checkLegacyDisplay(later,key);
        const invalid=structuredClone(later);
        delete invalid.game.parts.presentation.extensions[key].pendingRedraw;
        await assert.rejects(importLivesnap(invalid),/Invalid Livesnap map options/);
        const delayed=await importLivesnap(later);
        try{assert.deepEqual(delayed.session.step('~'),session.step('~'));}
        finally{await delayed.session.close();}
    }finally{await session.close();}
}
{
    const {session} = await createSession(base.config);
    let copy;
    try {
        for (const key of ' #optionsfull\n>qr\n') await session.step(key);
        const save = await session.exportLivesnap();
        assert.equal(save.game.parts.global.history.pendingMessage.text,
            "'debug_hunger' option toggled on.  'debug_mongen' option toggled on.");
        // Reference saves can identify these options only through the pending confirmation.
        const key = 'org.nethack.wizard-options';
        assert.equal(save.game.parts.global.extensions[key],undefined);
        assert.equal(save.game.parts.global.extensions['org.nethack.config-options'],undefined);
        // A newer explicit value can supersede one of two retained confirmations.
        const mixed=structuredClone(save);
        mixed.game.parts.global.extensions[key]={debug_mongen:false};
        mixed.game.manifest.requirements=[key];
        const override=await importLivesnap(mixed);
        try {
            await override.session.step('s');
            const state=async()=> (await override.session.exportLivesnap()).game.parts.global.extensions[key];
            assert.deepEqual(await state(),{debug_mongen:false});
            for(const k of 'z\x1f'.repeat(12))await override.session.step(k);
            assert.deepEqual(await state(),{debug_hunger:true});
        } finally {await override.session.close();}
        ({session:copy} = await importLivesnap(save));
        for (const key of '...') assert.deepEqual(await copy.step(key),await session.step(key));
        const hunger = save.game.parts.global.hero.hunger;
        for (const game of [session,copy]) assert.deepEqual((await game.exportLivesnap()).game.parts.global.hero.hunger,hunger);
        for(const game of [session,copy])await forgetToggle(game,key);
        const later = await session.exportLivesnap();
        assert.deepEqual(later.game.parts.global.extensions[key],{debug_hunger:true, debug_mongen:true});
        assert.deepEqual(await copy.exportLivesnap(),later);
        const invalid = structuredClone(later);
        invalid.game.parts.global.extensions[key].debug_hunger = 'on';
        await assert.rejects(importLivesnap(invalid),/Invalid Livesnap wizard options/);
        const resumed = await importLivesnap(later);
        try {
            const waited = await resumed.session.step('.');
            assert.deepEqual(waited,await session.step('.'));
            assert.deepEqual((await resumed.session.exportLivesnap()).game.parts.global.hero.hunger,hunger);
            await resumed.session.step('\x1a');
            assert.deepEqual(await resumed.session.exportLivesnap(),later);
        } finally { await resumed.session.close(); }
    } finally { await session.close(); await copy?.close(); }
}
// Compare private replay, public reload and uninterrupted play after a
// silent menu cancellation or after wizard confirmations leave the ring.
for (const [binding,setup,branchKeys] of [
    ['', ' O\x1bs', 'O\x1bs\x12'],
    ['BIND=~:toggle(time)', ' O\x1bs', '~ s\x12'],
    ['OPTIONS=msghistory:20', ' #optionsfull\n>qr\n'+'z\x1f'.repeat(14), '.s\x12']
]){
    const config={...base.config,nethackrc:base.config.nethackrc+'\n'+binding+'\n'};
    const {session}=await createSession(config);
    const {session:direct}=await createSession(config);
    let copy;
    try {
        for(const key of setup)assert.deepEqual(await session.step(key),await direct.step(key));
        const saved=await session.exportLivesnap();
        if(binding.startsWith('OPTIONS'))assert.deepEqual(saved.game.parts.global.extensions['org.nethack.wizard-options'],
            {debug_hunger:true,debug_mongen:true});
        copy=await importLivesnap(saved);
        for(const depth of [2,3,4]){
            let view;
            for(const key of '\x16'+depth+'\n')view=await session.step(key);
            for(let n=0;n<20 && view.phase==='prompt';n++)view=await session.step(' ');
            assert.equal(view.phase,'command');
            for(let i=0;i<14;i++)assert.equal((await session.step('\x12')).phase,'command');
        }
        let restored;
        for(const key of '45\x1a')restored=await session.step(key);
        assert.deepEqual(restored,copy.observation);
        for(const key of branchKeys){
            const expected=await direct.step(key);
            assert.deepEqual(await session.step(key),expected);
            assert.deepEqual(await copy.session.step(key),expected);
        }
        const branch=await session.exportLivesnap();
        assert.equal(branch.game.parts.global.hero.conduct.reserved1,1);
        branch.game.parts.global.hero.conduct.reserved1=0;
        assert.deepEqual(branch,await copy.session.exportLivesnap());
        assert.deepEqual(branch,await direct.exportLivesnap());
    } finally { await direct.close(); await copy?.session.close(); await session.close(); }
}
for (const enabled of [true,false]) {
    const {session} = await createSession({...base.config,
        nethackrc:base.config.nethackrc+'\nOPTIONS='+(enabled?'wizweight':'!wizweight')+'\n'});
    let copy;
    try {
        for (const key of ' #optionsfull\n>>>>n\n') await session.step(key);
        const save = await session.exportLivesnap();
        assert.equal(save.game.parts.global.history.pendingMessage.text,
            "'wizweight' option toggled "+(enabled?'off':'on')+'.');
        assert.equal(save.game.parts.global.extensions['org.nethack.wizard-options'],undefined);
        ({session:copy} = await importLivesnap(save));
        assert.deepEqual(await copy.step('i'),await session.step('i'));
    } finally { await session.close(); await copy?.close(); }
}
const rules=[{pattern:'spear|dagger|☾',colorSpec:'red'},{pattern:'spear',colorSpec:'light blue&bold'}];
const rc='\nOPTIONS=menu_objsyms:3,menu_headings:light green&underline\n'+
    'MENUCOLOR="spear|dagger|☾"=red\nMENUCOLOR="spear"=bright blue&bold\n'+
    'MSGTYPE=hide "silver ☾ marker"\nAUTOPICKUP_EXCEPTION="<silver ☾ marker"\n';
for(const enabled of [true,false]){
    const original=await createSession({...base.config,nethackrc:base.config.nethackrc+rc+
        (enabled?'':'OPTIONS=!menucolors\n')});
    let copy;
    try {
        const first=await original.session.step(' ');
        const record=await original.session.exportLivesnap();
        const display=record.game.parts.presentation.displayOptions;
        assert.equal(display.menuHeadingColor,'light green');
        assert.equal(display.menuObjectSymbols,'headers and entries');
        assert.equal(display.menuHeadingAttribute,'underline');
        assert.equal(!!display.useMenuColor,enabled);
        assert.deepEqual(display.menuColorRules,rules);
        record.config.nethackrc=base.config.nethackrc+'\nOPTIONS=!color,!menu_headings\nMENUCOLOR="spear"=yellow\n';
        copy=await importLivesnap(record);
        assert.deepEqual(copy.observation.screen,first.screen);
        const parts=(await copy.session.exportLivesnap()).game.parts;
        assert.deepEqual(parts.presentation.displayOptions,display);
        for(const field of ['messageRules','autopickupExceptions']){
            assert.equal(parts.global.gameplayFlags[field][0].pattern,'silver ☾ marker');
            assert.deepEqual(parts.global.gameplayFlags[field],record.game.parts.global.gameplayFlags[field]);
        }
        const inventory=await original.session.step('i');
        assert.deepEqual(await copy.session.step('i'),inventory);
        const at=text=>{
            for(const row of inventory.screen.cells){
                const col=row.map(c=>c.ch).join('').indexOf(text);
                if(col>=0)return row[col];
            }
            throw Error('Missing inventory text '+text);
        };
        assert.equal(at('spear').color,enabled?12:'default');
        assert.equal(at('dagger').color,enabled?1:'default');
        assert.equal(at('spear').attr,enabled?2:0);
        assert.equal(at('Weapons').color,10);
        assert.equal(at('Weapons').attr,4);
        for(const key of '\x1bd?\x1b.O\x1b'){
            const observed=await copy.session.step(key);
            assert.deepEqual(observed,await original.session.step(key));
            if(key==='?')assert.ok(observed.screen.cells.some(row=>
                row.map(cell=>cell.ch).join('').includes("Weapons  (')')")));
        }
    } finally {
        await original.session.close();
        await copy?.session.close();
    }
}
const plain=structuredClone(base);
plain.config.nethackrc+=rc;
const plainCopy=await importLivesnap(plain);
try {
    const restored=(await plainCopy.session.exportLivesnap()).game.parts.presentation.displayOptions;
    assert.deepEqual(restored,base.game.parts.presentation.displayOptions);
} finally {await plainCopy.session.close();}
for(const [field,action] of [['messageRules','hide'],['autopickupExceptions','never pick up']]){
    const invalid=structuredClone(base);
    invalid.game.parts.global.gameplayFlags[field]=[{pattern:'.*\0[',action}];
    await assert.rejects(()=>importLivesnap(invalid),new RegExp('Invalid '+field+' expression'));
}
for(const rule of [{pattern:'[',colorSpec:'red'},{pattern:'.*\0[',colorSpec:'red'},{pattern:'spear',colorSpec:'no such color'}]){
    const invalid=structuredClone(base);
    invalid.game.parts.presentation.displayOptions.menuColorRules=[rule];
    await assert.rejects(()=>importLivesnap(invalid),/Invalid menu/);
}
console.log('Restored inventory symbols, heading styles and overlapping active or disabled menu color rules.');

const floorBags=await createSession({...base.config,nethackrc:base.config.nethackrc+'\nOPTIONS=menu_objsyms:entries\n'});
try {
    let destination;
    for(const key of ' \x17empty sack\n\x17empty oilskin sack\n#tip\ne')destination=await floorBags.session.step(key);
    assert.ok(destination.screen.cells.some(row=>row.map(cell=>cell.ch).join('').trimEnd().endsWith('f ( a bag')));
    for(const key of '\x1bdedf')await floorBags.session.step(key);
    for(const chooser of ['loot','tip']){
        let result;
        for(const key of '#'+chooser+'\n')result=await floorBags.session.step(key);
        const rows=result.screen.cells.map(row=>row.map(cell=>cell.ch).join('').trim());
        assert.ok(rows.includes('a ( a bag') && rows.includes('b ( a bag'));
        await floorBags.session.step('\x1b');
    }
} finally {await floorBags.session.close();}


for(const [paranoia,field,hint] of [
    ['none','autoSelectHintWithoutConfirmationCount','ignored unless some other choices'],
    ['autoall','autoSelectHintWithConfirmationCount','if no other choices are picked'],
]){
    const config={...base.config,nethackrc:base.config.nethackrc+
        '\nOPTIONS=menustyle:full,!cmdassist,paranoid_confirmation:'+paranoia+'\n'};
    const {session}=await createSession(config);
    let copy;
    try {
        await session.step(' ');
        for(let i=0;i<3;i++){
            const menu=await session.step('D');
            assert.equal(menu.screen.cells.some(row=>row.map(cell=>cell.ch).join('').includes(hint)),i===0);
            await session.step('\x1b');
        }
        const saved=await session.exportLivesnap();
        assert.equal(saved.game.parts.global.history[field],3);
        copy=(await importLivesnap(saved)).session;
        assert.deepEqual(await copy.step('D'),await session.step('D'));
        await copy.step('\x1b');
        assert.equal((await copy.exportLivesnap()).game.parts.global.history[field],4);
    } finally {await session.close();await copy?.close();}
}
console.log('Verified both multiple-drop Auto-select hint counters across a live handoff.');

const unsafe=structuredClone(base);
Object.assign(unsafe.game.parts.global.gameplayFlags,{commandAssistance:false,safeWait:true});
unsafe.game.parts['level:1'].entities.monsters['monster:14'].position=[5,5];
const {session}=await importLivesnap(unsafe);
let resumed;
try {
    for(const key of '.s'){
        const first=await session.step(key);
        assert.match(first.screen.cells[0].map(cell=>cell.ch).join(''),/prefix to force/);
    }
    const saved=await session.exportLivesnap(), context=saved.game.parts.global.commandContext;
    assert.deepEqual([context.unsafeWaitWarningCount,context.unsafeSearchWarningCount],[1,1]);
    resumed=(await importLivesnap(saved)).session;
    for(const key of '.s'){
        const repeat=await session.step(key);
        assert.doesNotMatch(repeat.screen.cells[0].map(cell=>cell.ch).join(''),/prefix to force/);
        assert.deepEqual(await resumed.step(key),repeat);
    }
    const after=(await resumed.exportLivesnap()).game.parts.global.commandContext;
    assert.deepEqual([after.unsafeWaitWarningCount,after.unsafeSearchWarningCount],[2,2]);
} finally {await session.close();await resumed?.close();}

{
    // The full-moon welcome message and 19 unknown commands wrap the 20-entry history.
    const config={seed:5015,datetime:'20260502120000',tzOffset:0,
        nethackrc:'OPTIONS=name:wizard,role:Wizard,race:human,gender:male,align:neutral,playmode:debug\n'
        +'OPTIONS=!autopickup,!legacy,!tutorial,msghistory:20,msg_window:combination\n'};
    const {session}=await createSession(config);
    let copy;
    try {
        for (const key of ' '+'#foo\n#bar\n'.repeat(9)+'#foo\n\x10') await session.step(key);
        const saved=await session.exportLivesnap();
        ({session:copy}=await importLivesnap(saved));
        const menu=await session.step('\x10');
        assert.match(menu.screen.cells.flat().map(cell=>cell.ch).join(''),/Message History/);
        assert.deepEqual(await copy.step('\x10'),menu);
    } finally {await session.close();await copy?.close();}
}

for(const [limit,lines] of [[40,3],[20,2]]){
    const config={...base.config,nethackrc:base.config.nethackrc+'\nOPTIONS=msg_window:combination,msghistory:'+limit+',statuslines:'+lines+'\n'};
    const {session}=await createSession(config);
    let copy;
    try {
        let observation;
        for(const key of ' '+'z\x1f'.repeat(19)+'\x10')observation=await session.step(key);
        const saved=await session.exportLivesnap();
        assert.equal(saved.game.parts.global.history.messages.length,Math.min(39,limit));
        saved.config.nethackrc=base.config.nethackrc+'\nOPTIONS=msghistory:'+(60-limit)+',statuslines:'+(5-lines)+'\n';
        const restored=await importLivesnap(saved);
        copy=restored.session;
        assert.deepEqual(restored.observation.screen,observation.screen);
        assert.deepEqual(await copy.step('\x10'),await session.step('\x10'));
        for(const key of 'z\x1f'.repeat(12)+'\x10\x10\x1a#redo\n')
            assert.deepEqual(await copy.step(key),await session.step(key));
        assert.deepEqual((await copy.exportLivesnap()).game.parts.global.history,(await session.exportLivesnap()).game.parts.global.history);
    } finally {await session.close();await copy?.close();}
}


{
    const saved=structuredClone(base);
    Object.assign(saved.game.parts.global.gameplayFlags,{directionKeyLayout:'numeric keypad',
        commandBindings:[{key:'y',command:'toggle(autopickup)'},{key:'z',command:'toggle(verbose)'}]});
    const {session}=await importLivesnap(saved);
    let copy;
    try {
        for(const key of 'Obf\x1b')await session.step(key);
        const swapped=await session.exportLivesnap();
        ({session:copy}=await importLivesnap(swapped));
        const keys=swapped.game.parts.global.extensions['org.nethack.binding-order'].keys;
        keys[1]=keys[0];
        await assert.rejects(importLivesnap(swapped),/Invalid Livesnap binding order/);
        let observation;
        async function compare(key){
            observation=await session.step(key);
            assert.deepEqual(await copy.step(key),observation);
        }
        for(const key of 'Obb\x1b#optionsfull\n:bind keys\n\nay:search\n')await compare(key);
        for(let i=0;i<25 && observation.phase==='prompt';i++)
            await compare(observation.screen.cells[0].map(cell=>cell.ch).join('').includes('--More--')?' ':'\x1b');
        assert.equal(observation.phase,'command');
        for(const key of '#optionsfull\n:bind keys\n\nc')await compare(key);
    } finally {await session.close();await copy?.close();}
}


// Reinserted keys and rebuilt movement bindings retain their menu positions across reload.
const bindMenu='#optionsfull\n:bind keys\n\n';
for(const [setup,rebind,expected] of [
    ['Obb\x1bOba\x1b'+bindMenu+'a\xb2:search\n \x1b','a\xce:wait',['BIND=M-2:search','BIND=M-N:wait']],
    // Leaving swapped vi changes the list order before either key is rebound.
    ['Obf\x1bOba\x1b','az:search\n \x1b'+bindMenu+'a-:wait',['BIND=z:search','BIND=-:wait']],
    ['Obf\x1bObb\x1b','az:search\n \x1b'+bindMenu+'ah:wait',['BIND=z:search','BIND=h:wait']],
    [bindMenu+'aa:nothing: unbind\n \x1b'+bindMenu+'aa:wait\n \x1b','ai:search',['BIND=a:wait','BIND=i:search']],
    [bindMenu+'a~:search\n \x1bObb\x1bOba\x1b','ah:wait',['BIND=h:wait','BIND=~:search']]
]){
    const {session}=await importLivesnap(base);
    let copy;
    try {
        for(const key of setup)await session.step(key);
        const saved=await session.exportLivesnap();
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        const invalid=structuredClone(saved);
        invalid.game.parts.global.extensions['org.nethack.binding-order'].moved=[97,97];
        await assert.rejects(importLivesnap(invalid),/Invalid Livesnap binding order/);
        let menu;
        for(const key of bindMenu+rebind+'\n \x1b'+bindMenu+'c'){
            menu=await session.step(key);
            assert.deepEqual(await copy.step(key),menu);
        }
        const rows=menu.screen.cells.map(row=>row.map(cell=>cell.ch).join('').trim());
        assert.deepEqual(rows.filter(row=>row.startsWith('BIND=')),expected);
    } finally {await session.close();await copy?.close();}
}

// Restoring a stock command can leave its key ahead of another binding in C's list.
{
    const config={...base.config,nethackrc:base.config.nethackrc+'\nBIND=~:search\n'};
    const {session}=await createSession(config);
    let copy;
    try {
        const bind='#optionsfull\n:bind keys\n\n';
        for(const key of ' '+bind+'as:nothing: unbind\n \x1b'+bind+'as:search\n \x1b')await session.step(key);
        const saved=await session.exportLivesnap();
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        const invalid=structuredClone(saved);
        invalid.game.parts.global.extensions['org.nethack.binding-order'].stock=['~'.charCodeAt(0)];
        await assert.rejects(importLivesnap(invalid),/Invalid stock binding/);
        // Explicit order must describe all and only the saved binding nodes.
        for(const edit of [
            order=>order.keys.push(255),
            order=>{ order.keys=order.keys.filter(key=>key!==105); },
            order=>{ order.moved=[105]; }
        ]){
            const edited=structuredClone(saved);
            edit(edited.game.parts.global.extensions['org.nethack.binding-order']);
            await assert.rejects(importLivesnap(edited),/Invalid Livesnap (binding order|moved binding)/);
        }
        let menu;
        for(const key of bind+'as:wait\n \x1b'+bind+'c'){
            menu=await session.step(key);
            assert.deepEqual(await copy.step(key),menu);
        }
        const rows=menu.screen.cells.map(row=>row.map(cell=>cell.ch).join('').trim());
        assert.deepEqual(rows.filter(row=>row.startsWith('BIND=')),['BIND=s:wait','BIND=~:search']);
    } finally {await session.close();await copy?.close();}
}
