import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as adapter from '../phase2-adapter.mjs';
const {createSession, importLivesnap} = adapter;

const base=JSON.parse(await readFile(new URL('../phase2/example/base.livesnap.json',import.meta.url)));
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
// Force an unambiguous fallback once the TTY drops the confirmation.
async function forgetToggle(session,key) {
    const save=await session.exportLivesnap();
    assert.equal(save.game.parts.global.extensions[key],undefined);
    for(const k of 'z\x1f'.repeat(12))await session.step(k);
    const {history}= (await session.exportLivesnap()).game.parts.global;
    assert.ok(!history.messages.some(m=>m.text.includes(' option toggled ')));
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
        assert.deepEqual(save.game.manifest.requirements ?? [],[]);
        ({session:copy}=await importLivesnap(save,config,context(1)));
        if (keys.startsWith('#optionsfull\n:'))
            for (const key of '~\x1a') assert.deepEqual(await copy.step(key),await session.step(key));
        for(const key of '#saveoptions\n   yes\n')
            assert.deepEqual(await copy.step(key),await session.step(key));
    } finally { await session.close();await copy?.close(); }
    assert.match(Buffer.from(files[0],'base64').toString(),expected);
    assert.equal(files[1],files[0]);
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
        const delayed=await importLivesnap(later);
        try{assert.deepEqual(delayed.session.step('~'),session.step('~'));}
        finally{await delayed.session.close();}
    }finally{await session.close();}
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




// Reinserted keys and rebuilt movement bindings retain their menu positions across reload.
const bindMenu='#optionsfull\n:bind keys\n\n';

