// The saved command arrays replace rc ordinary commands; special and menu keys still use rc.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {captureCommand} from '../js/nethack/command-checkpoint.js';
import {restoreLivesnap, validateLivesnap} from '../js/nethack/livesnap-import.js';
import {readOptions, writeOptions} from '../js/nethack/livesnap-options.js';
import {gameGlobals} from '../js/nethack/livesnap-state.js';
import {phase2RecordingProfile} from '../js/recording-profile.js';
import {prepareRecorderLaunch} from '../js/standalone-recorder-adapter.js';
import {DEFAULT_RECORDING_EPOCH} from '../js/wasm-replay-support.js';
import * as adapter from '../phase2-adapter.mjs';
const {createSession, importLivesnap} = adapter;

const record=JSON.parse(await readFile(new URL('../phase2/example/base.livesnap.json',import.meta.url)));
record.config.nethackrc+='\nBIND=v:inventory,x:getdir.self\nBIND=~:menu_next_page\nAUTOCOMPLETE=inventory\n';
const flags=record.game.parts.global.gameplayFlags, binding=(key,command)=>({key,command});
const alternate=binding('M-O','nothing');
flags.commandBindings=[alternate];
flags.commandAutocompletions=[{command:'version'}];
const launch=await prepareRecorderLaunch(record.config,phase2RecordingProfile(record.config),DEFAULT_RECORDING_EPOCH);
const {program}=launch(()=>32);
restoreLivesnap(program,validateLivesnap(record),record);
const env=program.environment, options=()=>readOptions(env);
assert.deepEqual(options().commandBindings,[alternate]);
assert.deepEqual(options().commandAutocompletions,[{command:'version'}]);
assert.equal(gameGlobals(env)('gc').Cmd.spkeys[1],120);
assert.equal(env.resolve('map_menu_cmd')(126),62);
const old=captureCommand(program), bind=(key,command)=>env.resolve('bind_key')(key,env.services.literal(command),1);
// Only the two monster lists have a sorting menu.
for(const key of ['inventory','attributes','vanquished','genocided','conduct','overview']){
    for(const [,policy] of [['?','prompt choose order'],['#','always choose order']]){
        const input={...flags,disclosurePolicy:{...flags.disclosurePolicy,[key]:policy}};
        if(key!=='vanquished' && key!=='genocided')continue;
        writeOptions(env,input);
        assert.equal(options().disclosurePolicy[key],policy);
        assert.ok(old());
    }
}
for(const [byte,key] of [[58,':'],[186,'M-:']]){
    bind(byte,'inventory');
    const saved=options();
    assert.ok(saved.commandBindings.some(b=>b.key===key&&b.command==='inventory'));
    writeOptions(env,saved);
    assert.deepEqual(options().commandBindings,saved.commandBindings);
    assert.ok(old());
}
for(const param of ['time\n','time)\nBIND=x:toggle(foo','show(time)','time)','(time','café','☾','é'.repeat(15),'a'.repeat(29)+'�']){
    const entry=binding('v','toggle('+param+')');
    writeOptions(env,{...flags,commandBindings:[entry]});
    assert.ok(options().commandBindings.some(b=>b.key===entry.key&&b.command===entry.command));
    assert.ok(old());
}
// A layout reset can leave an empty Space slot ahead of a new alias.
writeOptions(env,{...flags,directionKeyLayout:'numeric keypad',commandBindings:[binding('L','search')]});
const head=env.globals.gc.Cmd.cmdbinds;
assert.deepEqual([head.key,head.next.key],[32,76]);
assert.ok(old());
bind(254,'nothing');
assert.deepEqual(options().commandBindings,[alternate]);
bind(254,'inventory');
bind(254,'nothing');
assert.deepEqual(options().commandBindings,[alternate]);
bind(207,'inventory');
const rebound=captureCommand(program);
assert.deepEqual(options().commandBindings,[binding('M-O','inventory')]);
assert.ok(old());
assert.deepEqual(options().commandBindings,[alternate]);
assert.ok(rebound());
assert.deepEqual(options().commandBindings,[binding('M-O','inventory')]);
assert.ok(old());
writeOptions(env,{...flags,commandBindings:[binding('M- ','inventory')]});
assert.ok(options().commandBindings.some(b=>b.key==='M- '&&b.command==='inventory'));
assert.ok(old());
const keypad={...flags,directionKeyLayout:'numeric keypad',commandBindings:[binding('4','nothing')]};
bind(32,'inventory');
writeOptions(env,{...keypad,commandBindings:[]});
assert.ok(options().commandBindings.some(b=>b.key==='<space>'&&b.command==='inventory'));
assert.ok(old());
writeOptions(env,keypad);
assert.ok(options().commandBindings.some(b=>b.key==='4'&&b.command==='nothing'));
assert.ok(old());
const swapped={...flags,directionKeyLayout:'vi with y-z swap',commandBindings:[binding('z','zap')]};
for(const [byte,key,command] of [[25,'^Y','suspend'],[89,'Y','cast'],[121,'y','zap']]){
    assert.ok(old());
    bind(byte,'nothing');
    writeOptions(env,{...swapped,commandBindings:[]});
    const saved=options();
    assert.ok(saved.commandBindings.some(b=>b.key===key&&b.command===command));
    assert.ok(old());
    writeOptions(env,saved);
    assert.deepEqual(options().commandBindings,saved.commandBindings);
}
assert.ok(old());
bind(122,'inventory');
writeOptions(env,swapped);
const withZap=captureCommand(program);
assert.deepEqual(options().commandBindings,[swapped.commandBindings[0],alternate]);
assert.ok(old());
assert.deepEqual(options().commandBindings,[alternate]);
assert.ok(withZap());
assert.deepEqual(options().commandBindings,[swapped.commandBindings[0],alternate]);
assert.ok(old());
writeOptions(env,{...keypad,commandBindings:[binding('h','toggle(time)')]});
writeOptions(env,flags);
writeOptions(env,{...keypad,commandBindings:[]});
assert.ok(old());
// Internal commands participate in AUTOCOMPLETE even though BIND rejects them.
{
    const internal=['clicklook','mouseaction','altadjust','altdip','altbuy','alttakeoff','altunwield'];
    const {session}=await createSession({...record.config,nethackrc:record.config.nethackrc
        +'AUTOCOMPLETE='+internal.join(',')+',!version,undo,redo\n'});
    let copy;
    try {
        await session.step(' ');
        const saved=await session.exportLivesnap();
        const entries=saved.game.parts.global.gameplayFlags.commandAutocompletions;
        assert.deepEqual(entries,[bindingAutocomplete('inventory'),{command:'version'},...internal.map(bindingAutocomplete)]);
        function bindingAutocomplete(command){return {command,enabled:true};}
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        for(const key of 's\x1a#redo\n#cl\x1b\x1b')assert.deepEqual(await copy.step(key),await session.step(key));
    } finally {await session.close();await copy?.close();}
}
const bindPrompt='BIND=~:#,#:nothing\n', viReset='OPTIONS=number_pad:0\n';
for(const [rc,keys,promptChar] of [[bindPrompt,' Obb\x1b','~'],[bindPrompt+viReset,' ','~'],[viReset+bindPrompt,' ','#']]){
    const alias=await createSession({...record.config,nethackrc:record.config.nethackrc+rc});
    try {
        for(const key of keys)await alias.session.step(key);
        const saved=await alias.session.exportLivesnap(),copy=await importLivesnap(saved);
        try {
            assert.equal(saved.game.parts.global.extensions['org.nethack.extended-prompt-key'],undefined);
            for(const key of 's.~undo\n~\x1b~redo\n'){
                const original=await alias.session.step(key);
                if(key==='~')assert.equal(original.screen.cells[0][0].ch,promptChar);
                assert.deepEqual(await copy.session.step(key),original);
            }
        } finally { await copy.session.close(); }
    } finally { await alias.session.close(); }
}
const ordered=structuredClone(record);
ordered.game.parts.global.gameplayFlags.directionKeyLayout='vi with y-z swap';
ordered.game.parts.global.gameplayFlags.commandBindings=[binding('y','inventory'),binding('1','inventory')];
// Repeat retains internal entries and distinct names for the same handler.
const repeat=['name','call','clicklook','name'].map(command=>({kind:'command',command}));
repeat.push({kind:'key',character:'ÿ'}, {kind:'direction',direction:{dx:-128,dy:127,dz:0}},
    {kind:'user input'}, {kind:'integer',value:-2147483648});
ordered.game.parts.global.commandContext.repeatCommand=repeat;
// The same internal command is legal in autocomplete and repeat but never as a binding.
const completions=ordered.game.parts.global.gameplayFlags.commandAutocompletions;
completions.push({command:'clicklook',enabled:true});
const {session:listed}=await importLivesnap(ordered);
try {
    for(const keys of ['', 's\x19']){
        for(const key of keys)await listed.step(key);
        const {global}=(await listed.exportLivesnap()).game.parts;
        assert.deepEqual(global.commandContext.repeatCommand,repeat);
        assert.deepEqual(global.gameplayFlags.commandAutocompletions,completions);
    }
    for(const k of 'Oba\x1b')await listed.step(k);
    const saved=await listed.exportLivesnap(),copy=await importLivesnap(saved);
    try {
        let menu;
        for(const k of '#optionsfull\n>>>>>>u\nc'){
            menu=await listed.step(k);
            assert.deepEqual(await copy.session.step(k),menu);
        }
        assert.deepEqual(menu.screen.cells.slice(0,2).map(row=>row.map(c=>c.ch).join('').trim()),['BIND=z:inventory','BIND=1:inventory']);
    } finally { await copy.session.close(); }
} finally { await listed.close(); }
// Changing layouts drops the vi run key when the keypad has no assignment for it.
const runKey=structuredClone(record);
runKey.game.parts.global.gameplayFlags.commandBindings=[binding('H','inventory')];
const {session:runner}=await importLivesnap(runKey);
try {
    for(const k of 'Obd\x1b')await runner.step(k);
    const save=await runner.exportLivesnap();
    assert.ok(!save.game.parts.global.gameplayFlags.commandBindings?.some(b=>b.key==='H'));
    const fresh=await importLivesnap(save);
    try { assert.deepEqual(await fresh.session.exportLivesnap(),save); }
    finally { await fresh.session.close(); }
} finally { await runner.close(); }
const play=(session,keys)=>{let last;for(const key of keys)last=session.step(key);return last;};
// A layout swap can cover an unbinding and later expose its assignment history.
const bindMenu='#optionsfull\n:bind keys\n\na', unbindH=bindMenu+'H:nothing: unbind\n \x1b';
// The C recorder reports an unknown command for both keys after this layout change.
for(const [y,z,layout] of [['Y','Z','a'],['y','z','d']]){
    const {session}=await importLivesnap(record);
    let copy;
    const clear=key=>bindMenu+key+':nothing: unbind\n \x1b';
    try{
        play(session,'Oba\x1b'+clear(y)+clear(z)+'Obf\x1b'+clear(z)+'Ob'+layout+'\x1b');
        ({session:copy}=await importLivesnap(await session.exportLivesnap()));
        const observation=session.step(z);
        assert.equal(observation.screen.cells[0].map(cell=>cell.ch).join('').trim(),`Unknown command '${z}'.`);
        assert.deepEqual(copy.step(z),observation);
    }finally{await session.close();await copy?.close();}
}
// A second layout switch releases a custom command even when its original
// layout differs. The digit 9 is unrelated to the vi Y/Z swap.
for(const [key,command,route] of [['z','inventory','fb'],['Z','search','fd'],['9','search','df']]){
    const input=structuredClone(record);
    input.game.parts.global.gameplayFlags.commandBindings=[binding(key,command)];
    const {session:a}=await importLivesnap(input);
    try {
        for(const layout of route)play(a,'Ob'+layout+'\x1b');
        const saved=await a.exportLivesnap();
        assert.ok(saved.game.parts.global.gameplayFlags.commandBindings?.some(b=>b.key===key && b.command===command));
        const {session:b}=await importLivesnap(saved);
        try {
            assert.deepEqual(await b.exportLivesnap(),saved);
            const actual=a.step(key);
            assert.deepEqual(b.step(key),actual);
            if(key==='z')assert.match(actual.screen.cells[0].map(c=>c.ch).join(''),/Weapons/);
        } finally {b.close();}
    } finally {a.close();}
}
// A layout can uncover a saved command after the user has rebound its movement key.
{
    const config={...record.config,nethackrc:record.config.nethackrc+'OPTIONS=number_pad:1\nBIND=y:nothing,z:search\n'};
    const {session}=await createSession(config);
    let copy;
    try {
        play(session,' Obf\x1bObb\x1bObf\x1b#optionsfull\n:bind keys\n\naz:adjust\n \x1bObb\x1b');
        const saved=await session.exportLivesnap();
        assert.ok(saved.game.parts.global.gameplayFlags.commandBindings.some(b=>b.key==='z' && b.command==='search'));
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        for(const key of '?j'+' '.repeat(9)+'&z z\x12')assert.deepEqual(copy.step(key),session.step(key));
    } finally {await session.close();await copy?.close();}
}
console.log('Livesnap command overrides, menu and special keys, unbinding, checkpoints and validation passed.');
// The default Space wait precedes an alias when rest_on_space is switched on.
{
    const input=structuredClone(record);
    input.game.parts.global.gameplayFlags.commandBindings=[binding('~','toggle(rest_on_space)')];
    const {session}=await importLivesnap(input);
    let copy;
    try {
        play(session,'~ ');
        const saved=await session.exportLivesnap();
        assert.equal(saved.game.parts.global.gameplayFlags.restOnSpace,true);
        assert.equal(saved.game.parts.global.extensions['org.nethack.binding-order'],undefined);
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        for(const key of ' \x1a#redo\n~   ~ ')assert.deepEqual(copy.step(key),session.step(key));
        assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
    } finally {session.close();copy?.close();}
}
// A layout reset leaves an empty Space ahead of the alias. Rebinding it must reuse that slot.
{
    const {config}=JSON.parse(await readFile(new URL('../phase2/example/base.livesnap.json',import.meta.url)));
    config.nethackrc+='\nOPTIONS=number_pad:1\nBIND=~:toggle(undo)\n';
    const {session}=await createSession(config);
    let copy;
    try {
        session.step(' ');
        const saved=await session.exportLivesnap();
        assert.equal(saved.game.parts.global.extensions?.['org.nethack.binding-order'],undefined);
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        const edits=['v:nothing: unbind','v:search',' :inventory'].map(edit=>bindMenu+edit+'\n \x1b').join('');
        for(const key of edits+'#optionsfull\n:bind keys\n\nc\x1b\x1b\x1b\x1a#redo\ns')
            assert.deepEqual(copy.step(key),session.step(key));
        assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
    } finally {session.close();copy?.close();}
}

// A second keypad reload must keep the live Ctrl-Y command after a Y/Z swap.
{
    const {session}=await importLivesnap(record);
    const edit=(key,command)=>bindMenu+key+':'+command+'\n \x1b';
    let copy,again;
    try {
        play(session,'Obc\x1b'+edit('\x19','wait')+edit('\x1a','adjust')+'Obf\x1b'
            +edit('\x19','nothing: unbind')+'Obc\x1b'+edit('\x19','adjust'));
        ({session:copy}=await importLivesnap(await session.exportLivesnap()));
        for(const key of 'Obf\x1bObe\x1b')assert.deepEqual(copy.step(key),session.step(key));
        ({session:again}=await importLivesnap(await copy.exportLivesnap()));
        const prompt=session.step('\x19');
        assert.equal(prompt.phase,'prompt');
        assert.deepEqual(again.step('\x19'),prompt);
    } finally {await session.close();await copy?.close();await again?.close();}
}
// With Undo off a released Ctrl-Z must still search after reloading.
{
    const input=structuredClone(record);
    input.settings.historyEnabled=false;
    Object.assign(input.game.parts.global.gameplayFlags,{directionKeyLayout:'vi with y-z swap',commandBindings:[binding('^Y','search')]});
    const {session}=await importLivesnap(input);
    let copy;
    try {
        play(session,'Obb\x1b'+bindMenu+'\x1a:wait:\n \x1b'+bindMenu+'\x19:nothing: unbind\n \x1b'+bindMenu+'\x1a:search\n \x1bObf\x1bObb\x1b');
        const saved=await session.exportLivesnap();
        assert.deepEqual(saved.game.parts.global.gameplayFlags.commandBindings,[binding('^Z','search')]);
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(copy.step('\x1a'),session.step('\x1a'));
    } finally { await session.close();await copy?.close(); }
}
// Clearing a reassigned digit in vi must not export the old keypad movement as an unbinding.
{
    const input=structuredClone(record), menu='#optionsfull\n:bind keys\n\n';
    Object.assign(input.game.parts.global.gameplayFlags,{directionKeyLayout:'numeric keypad',
        commandBindings:[binding('1','nothing'),binding('7','inventory')]});
    const {session}=await importLivesnap(input);
    let copy;
    try {
        play(session,'Oba\x1b'+menu+'a1:search\n \x1b');
        const saved=await session.exportLivesnap();
        const digit=snap=>snap.game.parts.global.gameplayFlags.commandBindings?.find(b=>b.key==='1')?.command;
        assert.equal(digit(saved),'search');
        ({session:copy}=await importLivesnap(saved));
        for(const [keys,expected] of [[menu+'a1:nothing: unbind\n \x1b',undefined],['\x1a','search'],['#redo\n',undefined]]){
            for(const key of keys)assert.deepEqual(copy.step(key),session.step(key));
            const after=await session.exportLivesnap();
            assert.equal(digit(after),expected);
            assert.deepEqual(await copy.exportLivesnap(),after);
        }
    } finally { await session.close(); await copy?.close(); }
}