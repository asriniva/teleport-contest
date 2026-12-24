// The saved command arrays replace rc ordinary commands; special and menu keys still use rc.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {captureCommand} from '../js/nethack/command-checkpoint.js';
import {restoreLivesnap, validateLivesnap} from '../js/nethack/livesnap-import.js';
import {readOptions, writeOptions, undoKeyBindings} from '../js/nethack/livesnap-options.js';
import {gameGlobals} from '../js/nethack/livesnap-state.js';
import {phase2RecordingProfile} from '../js/recording-profile.js';
import {prepareRecorderLaunch} from '../js/standalone-recorder-adapter.js';
import {DEFAULT_RECORDING_EPOCH} from '../js/wasm-replay-support.js';
import * as adapter from '../phase2-adapter.mjs';
// These checks read the full replay-point record. The public export omits port-private extensions.
const full = opened => (opened.session.exportLivesnap = opened.session[adapter.fullExport], opened);
const createSession = async (...args) => full(await adapter.createSession(...args));
const importLivesnap = async (...args) => full(await adapter.importLivesnap(...args));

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
// A layout can change which key owns a backup without changing the command pointer.
{
    const saved=undoKeyBindings(env);
    const key=env.requireGlobal('cmd.reset_commands.back_dir_key');
    env.memory.HEAPU8[key]^=1;
    assert.throws(()=>undoKeyBindings(env,saved),/changed command binding/);
    assert.ok(old());
    undoKeyBindings(env,saved);
}
// Undo compares the full native address, even when the low word still matches.
for(const name of ['cmd.reset_commands.back_dir_cmd','cmd.update_rest_on_space.unrestonspace']){
    const saved=undoKeyBindings(env), slot=env.requireGlobal(name);
    env.memory.HEAPU8[slot+4]^=1;
    assert.throws(()=>undoKeyBindings(env,saved),/changed command binding/);
    assert.ok(old());
    undoKeyBindings(env,saved);
}
// A stale address before extcmdlist must not alias a special binding.
for (const [pointer, distance] of [[0, 2], [env.requireGlobal('cmd.update_rest_on_space.restonspace'), 1]]) {
    const slot = env.requireGlobal('cmd.reset_commands.back_dir_cmd');
    env.transport.storePointer(slot, pointer);
    const saved = undoKeyBindings(env);
    env.transport.storePointer(slot, saved.base - distance * env.ctypes.size('struct ext_func_tab'));
    assert.throws(() => undoKeyBindings(env, saved), /changed command binding/);
    assert.ok(old());
}
// An occupied slot can change commands or parameters without moving in the list.
for(const command of ['search','toggle(showexp)']){
    bind(126,'toggle(time)');
    const saved=undoKeyBindings(env);
    undoKeyBindings(env,saved);
    bind(126,command);
    assert.throws(()=>undoKeyBindings(env,saved),/changed command binding/);
    assert.ok(old());
}
// Swapping back can return an alias to a Meta key with the same command.
// Its assignment must survive the first save, even after clearing its partner.
for (const [y,z] of [[153,154],[217,218],[249,250]]) for (const [key,partner] of [[y,z],[z,y]]) {
    const layout = (num_pad,num_pad_mode) => {
        Object.assign(env.globals.iflags,{num_pad,num_pad_mode});
        env.resolve('reset_commands')(0);
    };
    bind(partner,'inventory');
    layout(0,1);
    bind(key,'search');
    layout(1,2);
    bind(key,'inventory');
    bind(partner,'nothing');
    const before=undoKeyBindings(env), extensions={}, saved=readOptions(env,extensions);
    assert.ok(old());
    writeOptions(env,saved,extensions);
    const restored={};
    assert.deepEqual(readOptions(env,restored),saved);
    assert.deepEqual(restored,extensions);
    undoKeyBindings(env,before);
    assert.ok(old());
}
// Two identical aliases can belong to different layouts even when the visible commands match.
for(const [key,partner,pad,mode] of [['M-1',183,1,2],['M-y',250,0,1]]){
    writeOptions(env,{...flags,directionKeyLayout:'vi',commandBindings:[binding(key,'search')]});
    const layout=(num_pad,num_pad_mode)=>{
        Object.assign(env.globals.iflags,{num_pad,num_pad_mode});
        env.resolve('reset_commands')(0);
    };
    layout(pad,mode);
    bind(partner,'search');
    layout(0,0);
    const extensions={}, saved=readOptions(env,extensions), history=new Map(env.commandBindingChanges);
    assert.ok(old());
    writeOptions(env,saved,extensions);
    assert.deepEqual(env.commandBindingChanges,history);
    assert.ok(old());
}
// Only the two monster lists have a sorting menu.
for(const [n,key] of ['inventory','attributes','vanquished','genocided','conduct','overview'].entries()){
    for(const [code,policy] of [['?','prompt choose order'],['#','always choose order']]){
        const input={...flags,disclosurePolicy:{...flags.disclosurePolicy,[key]:policy}};
        if(key==='vanquished'||key==='genocided'){
            writeOptions(env,input);
            assert.equal(options().disclosurePolicy[key],policy);
        }else{
            assert.throws(()=>writeOptions(env,input),/Invalid Livesnap disclosure policy/);
            gameGlobals(env)('flags','struct flag').end_disclose[n]=code.charCodeAt(0);
            assert.throws(options,/Invalid Livesnap disclosure policy/);
        }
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
// Updating again removes the empty slot. Its absence requires explicit order.
env.resolve('update_rest_on_space')();
const order={};
readOptions(env,order);
assert.equal(order['org.nethack.binding-order'].keys[0],76);
assert.ok(!order['org.nethack.binding-order'].keys.includes(32));
assert.ok(old());
// A lone stock command still needs its userbind flag for an Undo checkpoint.
{
    for(let key=1;key<256;key++)if(key!==115)bind(key,'nothing');
    bind(115,'search');
    const extensions={}, snapshot=readOptions(env,extensions), saved=undoKeyBindings(env);
    assert.deepEqual(extensions['org.nethack.binding-order'],{keys:[115],stock:[115]});
    assert.ok(old());
    writeOptions(env,snapshot,extensions);
    undoKeyBindings(env,saved);
    assert.ok(old());
}
// Even the only remaining binding can have a missing parameter.
for(let key=1;key<256;key++)if(key!==126)bind(key,'nothing');
bind(126,'toggle()');
const lone={};
readOptions(env,lone);
assert.deepEqual(lone['org.nethack.binding-order'],{missing:[126]});
assert.ok(old());
// Missing and literal "(null)" parameters can coexist. Check both native slots
// and the order of movement backups after a layout change.
for (const [pad,mode] of [[0,0],[0,1],[1,0],[1,1],[1,2],[1,3]]) {
    bind(126,'toggle()');
    bind(33,'toggle((null))');
    bind(121,'search');
    bind(55,'nothing');
    Object.assign(env.globals.iflags,{num_pad:pad,num_pad_mode:mode});
    env.resolve('reset_commands')(0);
    const extensions={}, saved=readOptions(env,extensions), state=undoKeyBindings(env);
    assert.deepEqual(extensions['org.nethack.binding-order'].missing,[126]);
    assert.ok(old());
    writeOptions(env,saved,extensions);
    // Meta-O never changes with the keypad, even after the visible alias is removed.
    assert.deepEqual(env.commandBindingChanges.get(207),new Map(state.changes).get(207));
    undoKeyBindings(env,state);
    assert.ok(old());
}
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
for(const [list,rows] of [
    ['commandBindings',[binding('^ ','inventory')]],
    ['commandBindings',[binding('M-^ ','inventory')]],
    ['commandBindings',[binding('999','inventory')]],
    ['commandBindings',[binding('v','inventoree')]],
    ['commandBindings',[binding('v','clicklook')]],
    ['commandBindings',[binding('v','toggle')]],
    ['commandBindings',[binding('v','inventory(foo)')]],
    ['commandBindings',[binding('v','toggle()')]],
    ['commandBindings',[binding('v','toggle('+ 'é'.repeat(16) +')')]],
    ['commandBindings',[binding('<esc>','inventory'),binding('^[','nothing')]],
    ['commandAutocompletions',[{command:'whatever'}]],
    ...['undo','redo','version'].map(command=>['commandAutocompletions',[{command,enabled:true}]]),
    ['commandAutocompletions',[{command:'search'}]],
    ['commandAutocompletions',[{command:'version'},{command:'version',enabled:true}]]
]){
    assert.throws(()=>writeOptions(env,{...flags,[list]:rows}),/Invalid command/);
}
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
assert.throws(options,/toggle has lost its parameter/);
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
        if(rc!==bindPrompt)continue;
        // Returning to the original layout still leaves the tilde cached.
        for(const key of 'Oba\x1b')await alias.session.step(key);
        const reverted=await alias.session.exportLivesnap();
        const prompt=reverted.game.parts.global.extensions['org.nethack.extended-prompt-key'];
        assert.equal(prompt.byte,126);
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
const forbidden=structuredClone(ordered);
forbidden.game.parts.global.gameplayFlags.commandBindings.unshift(binding('v','clicklook'));
await assert.rejects(importLivesnap(forbidden),/Invalid command binding v/);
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
// C uses unparameterized commands when it uncovers a movement key.
const publicRecord=structuredClone(record);
publicRecord.game.parts.global.gameplayFlags={...keypad,commandBindings:[
    binding('h','inventory'),binding('j','nothing'),binding('k','toggle(time)'),binding('l','moveeast')]};
const {session:control}=await importLivesnap(publicRecord);
const play=(session,keys)=>{let last;for(const key of keys)last=session.step(key);return last;};
try {
    play(control,'Oba\x1b');
    const hidden=await control.exportLivesnap(), {session:loaded}=await importLivesnap(hidden);
    try {
        const extension='org.nethack.covered-bindings', malformed=structuredClone(hidden);
        const state=malformed.game.parts.global.extensions[extension];
        assert.ok(state.covered.length);
        state.covered[0].command='unknown saved command';
        await assert.rejects(importLivesnap(malformed),/Invalid saved command binding/);
        assert.deepEqual(await loaded.exportLivesnap(),hidden);
        for(const key of 'Obd\x1b')assert.deepEqual(loaded.step(key),control.step(key));
        const active=await control.exportLivesnap();
        assert.deepEqual(await loaded.exportLivesnap(),active);
        const {session:again}=await importLivesnap(active);
        try {
            assert.deepEqual(await again.exportLivesnap(),active);
            for(const key of 'kljh'){
                const expected=control.step(key);
                if(key==='k')assert.match(expected.screen.cells[0].map(c=>c.ch).join(''),/Use #optionsfull/);
                assert.deepEqual(loaded.step(key),expected);
                assert.deepEqual(again.step(key),expected);
            }
        } finally {again.close();}
    } finally {loaded.close();}
} finally {control.close();}
// Rebinding a direction leaves the old command underneath it.
for(const [layout,enter,leave,key,command] of [['vi','b','a','7','inventory'],
    ['numeric keypad','a','b','h','inventory'],['numeric keypad','a','b','h','nothing']]){
    const input=structuredClone(record), menu='#optionsfull\n:bind keys\n\n';
    Object.assign(input.game.parts.global.gameplayFlags,{directionKeyLayout:layout,commandBindings:[binding(key,command)]});
    const {session}=await importLivesnap(input);
    let copy;
    try {
        play(session,'Ob'+enter+'\x1b'+menu+'a'+key+':search\n \x1b');
        ({session:copy}=await importLivesnap(await session.exportLivesnap()));
        for(const k of 'Ob'+leave+'\x1b')assert.deepEqual(copy.step(k),session.step(k));
        assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
        if(command==='nothing'){
            const response=session.step(key);
            assert.deepEqual(copy.step(key),response);
            assert.match(response.screen.cells[0].map(c=>c.ch).join(''),/Unknown command 'h'/);
        }
        const shown=play(session,menu+'a'+key);
        assert.deepEqual(play(copy,menu+'a'+key),shown);
        const expected=command==='nothing'?'not bound to anything':'bound to "inventory"';
        assert.ok(shown.screen.cells.some(row=>row.map(c=>c.ch).join('').includes(expected)));
    } finally { await session.close();await copy?.close(); }
}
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
// Empty input and literal "(null)" have the same printed binding but dispatch differently.
for(const param of ['', '(null)']){
    const {session}=await importLivesnap(record);
    let copy;
    try {
        play(session,bindMenu+'~:toggle: toggle\n'+param+'\n \x1b');
        const saved=await session.exportLivesnap();
        if(!param)assert.deepEqual(saved.game.parts.global.extensions['org.nethack.binding-order'],{missing:[126]});
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        for(const k of 's\x1a#redo\n~')assert.deepEqual(copy.step(k),session.step(k));
    } finally {await session.close();await copy?.close();}
}
for(const [layout,key,command,edits,next,released] of [
    ['vi','z','nothing','Obf\x1b'+bindMenu+'z:search\n \x1bObd\x1b'+bindMenu+'z:nothing: unbind\n \x1b','a'],
    ['numeric keypad','h','nothing','Oba\x1b'+bindMenu+'h:cast\n \x1bObb\x1b'+bindMenu+'h:nothing: unbind\n \x1b','a'],
    ['numeric keypad','l','search','Oba\x1b'+bindMenu+'l:cast\n \x1bObb\x1b'+bindMenu+'l:search\n \x1b','a'],
    ['vi','7','search','Obb\x1b'+bindMenu+'7:nothing: unbind\n \x1bOba\x1b'+bindMenu+'7:search\n \x1b','b\x1bOba',true],
    ['numeric keypad','4','nothing','Oba\x1b','b'],
    ['vi','z','wait','Obf\x1b'+bindMenu+'z:search\n \x1bObb\x1b'+bindMenu+'z:wait:\n \x1b','a'],
    ['vi with y-z swap','y','search','Obb\x1b'+bindMenu+'y:zap:\n \x1b','f'],
    ['phone keypad','M-2','nothing',bindMenu+'\xb2:search\n \x1bObe\x1b','e\x1b'+bindMenu+'\xb2:inventory\n '],
    ['numeric keypad','N','nothing','Oba\x1b'+bindMenu+'N:search\n \x1bObb\x1b','a'],
    ['numeric keypad','h','cast','Oba\x1b'+bindMenu+'h:wait\n \x1bObb\x1b'+bindMenu+'h:search\n \x1b','a'],
    ['numeric keypad with pc compatibility','M-0','nothing','Oba\x1b','a\x1b'+bindMenu+'\xb0:wait\n '],
    ['numeric keypad','M-7','nothing',bindMenu+'\xb7:nothing: unbind\n \x1bObd\x1bOba\x1b'+bindMenu+'\xb7:zap\n \x1bObb\x1b','f\x1b'+bindMenu+'\xb7:search\n '],
    ['phone keypad','M-7','nothing',bindMenu+'\xb7:search\n \x1bObe\x1b','e\x1b'+bindMenu+'\xb7:inventory\n '],
    ['vi','H','nothing','Obe\x1b'+bindMenu+'H:cast\n \x1b','f'],
    ['vi','H','nothing','Oba\x1b','b\x1b'+bindMenu+'H:zap\n '],
    ['phone keypad with pc compatibility','h','nothing','Oba\x1b'+bindMenu+'h:nothing: unbind\n \x1bObe\x1b','e\x1b'+bindMenu+'h:help\n \x1bObf\x1bObc'],
    ['numeric keypad','M-1','nothing','Oba\x1b','a\x1b'+bindMenu+'\xb1:search\n '],
    ['numeric keypad','4','nothing','Obb\x1b','a\x1b'+bindMenu+'4:search\n '],
    ['numeric keypad','M-1','cast','Oba\x1b','d\x1b'+bindMenu+'\xb7:cast\n '],
    ['numeric keypad with pc compatibility','H','cast','Obf\x1b'+unbindH+'Obe\x1b'+unbindH+'Oba\x1b','c\x1b'+bindMenu+'H:cast\n \x1bObf\x1bObc'],
    ['numeric keypad with pc compatibility','H','cast','Obf\x1b'+unbindH+'Obe\x1b'+unbindH+bindMenu+'H:cast\n \x1b','f\x1bObc'],
    ['vi','Z','nothing','Obf\x1b'+bindMenu+'Y:wait\n \x1bOba\x1b'+bindMenu+'Z:search\n \x1bObf\x1b','d'],
    ['vi','M-^Y','search','Obf\x1b'+bindMenu+'\x9a:inventory\n \x1bOba\x1b'+bindMenu+'\x9a:cast\n \x1b','f'],
    ['vi','M-^Y','search','Obb\x1b'+bindMenu+'\x9a:inventory\n \x1bObf\x1b'+bindMenu+'\x99:search\n \x1b','b'],
    ['vi','h','help','Obe\x1b#optionsfull\n:bind keys\n\nah:help\n \x1b','f\x1bObc'],
    ['vi','Z','nothing','Obf\x1b'+bindMenu+'Z:nothing: unbind\n \x1bOba\x1b'+bindMenu+'z:nothing: unbind\n \x1b','b'],
    ['vi','z','nothing','Obf\x1b#optionsfull\n:bind keys\n\nay:search\n \x1b','b'],
    ['vi','z','nothing','Obf\x1b#optionsfull\n:bind keys\n\naz:search\n \x1bObb\x1b#optionsfull\n:bind keys\n\nay:wait\n \x1b','a'],
    ['vi with y-z swap','Y','wait','Obe\x1b#optionsfull\n:bind keys\n\naY:cast\n \x1b#optionsfull\n:bind keys\n\naZ:nothing: unbind\n \x1b','a']
]){
    const input=structuredClone(record);
    Object.assign(input.game.parts.global.gameplayFlags,{directionKeyLayout:layout,commandBindings:[binding(key,command)]});
    const {session}=await importLivesnap(input);
    let copy;
    try{
        play(session,edits);
        const saved=await session.exportLivesnap();
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        for(const k of 'Ob'+next+'\x1b')assert.deepEqual(copy.step(k),session.step(k));
        const before=await session.exportLivesnap();
        if(released)assert.ok(before.game.parts.global.gameplayFlags.commandBindings.some(b=>b.key===key && b.command===command));
        const undo=before.game.parts.global.gameplayFlags.directionKeyLayout==='vi with y-z swap'?'\x19':'\x1a';
        for(const k of 's'+undo)assert.deepEqual(copy.step(k),session.step(k));
        assert.deepEqual(await copy.exportLivesnap(),before);
        for(const k of '#redo\n')assert.deepEqual(copy.step(k),session.step(k));
        assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
    }finally{await session.close();await copy?.close();}
}
// Releasing a vi direction can restore a different command from its keypad default.
const bindN=command=>bindMenu+'N:'+command+'\n \x1b';
for(const [setup,after] of [
    [bindN('nothing: unbind')+bindN('#')+'Obd\x1b'+bindN('help')+'Oba\x1b'+bindN('wait')+'Obe\x1b',
        bindN('help')+'Obf\x1bObd\x1b'],
    [bindN('nothing: unbind')+bindN('help')+'Obc\x1b'+bindN('cast')+'Oba\x1b'+bindN('help')+'Obb\x1b'+bindN('cast')+'Oba\x1bObe\x1b','']
]){
    const {session}=await importLivesnap(record);
    let copy;
    try{
        play(session,setup);
        const saved=await session.exportLivesnap();
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        for(const k of after+'N\x1b\x1a#redo\n')assert.deepEqual(copy.step(k),session.step(k));
        assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
    }finally{await session.close();await copy?.close();}
}
// Empty Meta-digit nodes keep their place after returning from keypad to vi.
{
    const {session}=await importLivesnap(record);
    let copy;
    try{
        play(session,'Obb\x1bOba\x1b'+bindMenu+'\xb1:cast\n \x1b');
        ({session:copy}=await importLivesnap(await session.exportLivesnap()));
        for(const key of bindMenu+'\xb7:search\n \x1bs\x1a#redo\n')assert.deepEqual(copy.step(key),session.step(key));
        const saved=await session.exportLivesnap();
        assert.deepEqual(saved.game.parts.global.gameplayFlags.commandBindings.slice(0,2),[binding('M-1','cast'),binding('M-7','search')]);
        assert.deepEqual(await copy.exportLivesnap(),saved);
    }finally{await session.close();await copy?.close();}
}
// Releasing a keypad direction in vi mode can expose the earlier assignment.
{
    const {session}=await importLivesnap(record), bind9=command=>bindMenu+'9:'+command+'\n \x1b';
    let copy;
    try{
        play(session,'Obb\x1b'+bind9('nothing: unbind')+'Obb\x1bOba\x1b'+bind9('search')+'Obc\x1b'
            +bind9('zap')+'Oba\x1b'+bind9('search')+'Obe\x1bObf\x1b');
        const saved=await session.exportLivesnap();
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        for(const key of bindMenu+'9\x1b\x1b\x1bs\x1a#redo\n')assert.deepEqual(copy.step(key),session.step(key));
    }finally{await session.close();await copy?.close();}
}
// An unbound member of a reassigned pair keeps its history through later layout switches.
{
    const input=structuredClone(record), menu='#optionsfull\n:bind keys\n\n';
    Object.assign(input.game.parts.global.gameplayFlags,{directionKeyLayout:'numeric keypad',
        commandBindings:[binding('y','inventory'),binding('z','search')]});
    const {session}=await importLivesnap(input);
    let copy;
    try{
        play(session,'Obf\x1b'+menu+'ay:nothing: unbind\n \x1b'+menu+'az:search\n \x1b');
        const saved=await session.exportLivesnap();
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        for(const layout of ['a','b','f']){
            for(const k of 'Ob'+layout+'\x1bs')assert.deepEqual(copy.step(k),session.step(k));
            assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
        }
    }finally{await session.close();await copy?.close();}
}
// reset_commands swaps both existing digit bindings, and may put the stock
// zap command under the vi y key when leaving a swapped layout.
for(const [initial,enter,leave,bindings,probe] of [
    ['vi','d','a',[binding('1','inventory'),binding('7','search')],'#optionsfull\n>>>>>>u\na1\x1ba7'],
    ['vi with y-z swap','a','f',[binding('y','inventory'),binding('1','inventory')],'y'],
    ['vi with y-z swap','b','f',[binding('y','inventory'),binding('z','search'),binding('<space>','look')],'y'],
]){
    const input=structuredClone(record);
    Object.assign(input.game.parts.global.gameplayFlags,{directionKeyLayout:initial,commandBindings:bindings});
    const {session:a}=await importLivesnap(input);
    try {
        play(a,'Ob'+enter+'\x1b');
        const hidden=await a.exportLivesnap(), {session:b}=await importLivesnap(hidden);
        try {
            assert.deepEqual(await b.exportLivesnap(),hidden);
            for(const k of 'Ob'+leave+'\x1b')assert.deepEqual(b.step(k),a.step(k));
            assert.deepEqual(await b.exportLivesnap(),await a.exportLivesnap());
            const last=play(a,probe);
            assert.deepEqual(play(b,probe),last);
            const lines=last.screen.cells.map(row=>row.map(c=>c.ch).join(''));
            assert.ok(lines.some(line=>line.includes(initial==='vi' ? "Key '7' is currently bound to \"search\"." : 'Weapons')));
        } finally {b.close();}
    } finally {a.close();}
}
// Changing layouts can move a user assignment underneath the paired key
// and release the default on the original byte at the same time.
for(const [initial,enter,leave,bindings] of [
    ['vi','f','a',['y','Y','^Y'].map(key=>binding(key,'nothing'))],
    ['numeric keypad','f','b',[binding('y','inventory')]],
    ['numeric keypad','f','b',[binding('y','toggle(autopickup)'),binding('z','toggle(verbose)')]],
    ['vi with y-z swap','a','f',[binding('y','search'),binding('z','inventory')]],
    ['phone keypad with pc compatibility','f','a',[binding('M-y','search'),binding('M-z','inventory')]],
    ...['a','b'].map(layout=>['vi with y-z swap',layout,'c',[binding('y','zap'),binding('z','inventory')]]),
    ['vi','b','a',[binding('b','nothing'),binding('i','nothing')]],
    ['numeric keypad','a','b',[binding('1','nothing')]],
    ['numeric keypad with pc compatibility','a','c',[binding('M-0','nothing')]],
]){
    const input=structuredClone(record);
    Object.assign(input.game.parts.global.gameplayFlags,{directionKeyLayout:initial,commandBindings:bindings});
    const {session:a}=await importLivesnap(input);
    try {
        play(a,'Ob'+enter+'\x1b');
        const saved=await a.exportLivesnap(), {session:b}=await importLivesnap(saved);
        try {
            assert.deepEqual(await b.exportLivesnap(),saved);
            if(bindings.some(row=>row.key==='i'))
                assert.deepEqual(saved.game.parts.global.gameplayFlags.commandBindings,[binding('i','nothing')]);
            const compare=async keys=>{
                let observation;
                for(const key of keys){
                    observation=await a.step(key);
                    assert.deepEqual(await b.step(key),observation);
                }
                return observation;
            };
            const start=await compare('Ob'+leave+'\x1b');
            const searched=await compare('s');
            assert.ok(searched.turn>start.turn);
            const undo=leave==='f'?'\x19':'\x1a';
            assert.equal((await compare(undo)).turn,start.turn);
            assert.equal((await compare('#redo\n')).turn,searched.turn);
            await compare(undo+'.');
            assert.deepEqual(await b.exportLivesnap(),await a.exportLivesnap());
            if(leave==='f'){
                const {session:again}=await importLivesnap(await b.exportLivesnap());
                try {
                    const menu='#optionsfull\n:bind keys\n\n', keys=menu+'ah:wait\n \x1b'+menu+'c';
                    const shown=play(a,keys);
                    assert.deepEqual(play(again,keys),shown);
                    const rows=shown.screen.cells.map(row=>row.map(cell=>cell.ch).join('').trim());
                    assert.deepEqual(rows.filter(row=>row.startsWith('BIND=')),['BIND=h:wait','BIND=y:search']);
                } finally {await again.close();}
            }
        } finally {b.close();}
    } finally {a.close();}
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
// A cleared vi key keeps its place in #saveoptions after a keypad handoff.
for(const [key,other,expected] of [['H','1',['BIND=1:cast','BIND=H:search']],['h','j',['BIND=h:search','BIND=j:cast']]]){
    const path='/nethack/options.rc', config={...record.config,configfile_path:path};
    const storage=()=>({getItem:()=>null,setItem(key,value){this.files=JSON.parse(value).files;}});
    const direct=storage(), restored=storage(), {session}=await createSession(config,{storage:direct});
    let copy;
    try {
        play(session,' '+bindMenu+key+':nothing: unbind\n \x1bObd\x1b');
        const saved=await session.exportLivesnap();
        ({session:copy}=await importLivesnap(saved,config,{storage:restored}));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        for(const input of 'Obe\x1b'+bindMenu+key+':search\n \x1b'+bindMenu+other+':cast\n \x1b#saveoptions\n   yes\n\x1a#redo\n')
            assert.deepEqual(copy.step(input),session.step(input));
        assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
    } finally {await session.close();await copy?.close();}
    assert.deepEqual(Buffer.from(direct.files[path],'base64').toString().split('\n').filter(line=>expected.includes(line)),expected);
    assert.equal(restored.files[path],direct.files[path]);
}
// Saving options exposes native truncation of toggle parameters and status title text.
{
    const prefix='a'.repeat(29), title='b'.repeat(78), path='/nethack/options.rc';
    const config={...record.config,configfile_path:path,nethackrc:record.config.nethackrc+
        'BIND=v:toggle('+prefix+'é),x:search\nOPTIONS=hilite_status:title/'+title+'é/red\n'};
    const game=await createSession(config);
    try {
        play(game.session,' ');
        const saved=await game.session.exportLivesnap(), capability='org.nethack.binding-bytes';
        let files;
        const storage={getItem:()=>null,setItem(key,value){files=JSON.parse(value).files;}};
        const copy=await importLivesnap(saved,config,{storage});
        try {
            assert.deepEqual(await copy.session.exportLivesnap(),saved);
            for(const key of '#saveoptions\n   yes\n\x1a#redo\n')
                assert.deepEqual(copy.session.step(key),game.session.step(key));
        } finally {copy.session.close();}
        assert.ok(Buffer.from(files[path],'base64').includes(Buffer.from('BIND=v:toggle('+prefix+'\xc3)\n','latin1')));
        assert.ok(Buffer.from(files[path],'base64').includes(Buffer.from('title/'+title+'\xc3/red\n','latin1')));
        const malformed=structuredClone(saved);
        malformed.game.parts.presentation.extensions['org.nethack.status-rule-bytes'][0]=[97];
        await assert.rejects(importLivesnap(malformed),/Invalid rule pattern bytes/);
        const bytes=Object.values(saved.game.parts.global.extensions[capability])[0];
        bytes[bytes.length-2]=97;
        await assert.rejects(importLivesnap(saved),/Invalid rule pattern bytes/);
    } finally {game.session.close();}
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

// A layout can restore an earlier command after the visible key was unbound or replaced.
{
    const menu='#optionsfull\n:bind keys\n\n', unbind=key=>menu+'a'+key+':nothing: unbind\n \x1b';
    const rest='#optionsfull\n:rest_on_space\n\n\x1b';
    // Explicit vi initializes Space even though vi is the default layout.
    for(const route of [' ', ' Oba\x1b']){
        const {session}=await createSession({...record.config,nethackrc:record.config.nethackrc+'OPTIONS=number_pad:0\n'});
        let copy;
        try {
            play(session,route);
            const saved=await session.exportLivesnap();
            assert.equal(!!saved.game.parts.global.extensions['org.nethack.binding-order'],route!==' ');
            ({session:copy}=await importLivesnap(saved));
            for(const k of unbind(' ')+'\x1a#redo\n')assert.deepEqual(copy.step(k),session.step(k));
            assert.deepEqual(await copy.exportLivesnap(),await session.exportLivesnap());
        } finally { session.close(); copy?.close(); }
    }
    for(const [layout,key,route,resume,command='search'] of [
        ['numeric keypad','h','Oba\x1b'+bindMenu+'h:help\n \x1b','Obb\x1b','movewest'],
        ['vi','4','Obe\x1b'+bindMenu+'4:search\n \x1b','Oba\x1b','movewest'],
        ['vi','6','Obb\x1b'+bindMenu+'6:search\n \x1b','Oba\x1b','moveeast'],
        ['vi',null,menu+'a :wait:\n \x1bOba\x1b',menu+'a :search\n \x1b'],
        ['vi',null,menu+'a :toggle: toggle\ntime\n \x1bOba\x1b',menu+'a :search\n \x1b'],
        ['vi',null,'Oba\x1b',unbind(' ')],
        ['vi',null,rest+menu+'a :search\n \x1bObc\x1b'+unbind(' ')+rest+menu+'a :search\n \x1b','Obd\x1b'+rest],
        ['vi',null,'Oba\x1bObb\x1b',unbind(' ')],
        ['vi',null,'Obb\x1b'+unbind(' ')+menu+'a0:search\n \x1b',menu+'a :search\n \x1b'],
        ['vi',null,'Obb\x1bOba\x1b'+unbind(' ')+'Obb\x1b'+menu+'aB:search\n \x1b',rest+menu+'a :retravel:\n \x1b'],
        ['vi',null,rest+'Obb\x1b',menu+'a :search\n \x1b'+menu+'a1:search\n \x1b'],
        ['vi',null,'Obd\x1bObf\x1b',menu+'a :search\n \x1b'+menu+'ab:search\n \x1b'],
        ['vi','<space>',rest+unbind(' '),' '],
        ['vi','<space>',rest+menu+'a :wait:\n \x1b',rest+' '],
        ['vi','<space>',rest+unbind(' ')+menu+'a :search\n \x1b'+rest,menu+'a :wait:\n \x1b '],
        ['vi','H',unbind('H')+'Obc\x1b'+unbind('H'),'s'],
        ['vi with y-z swap','Y','Obc\x1b'+menu+'aZ:cast\n \x1b','s'],
        ['numeric keypad with pc compatibility','M-2','Oba\x1b'+menu+'a\xb8:help\n \x1b','s'],
        ['numeric keypad','M-8','Oba\x1b'+menu+'a\xb2:search\n \x1bObb\x1bOba\x1b','\xb2'],
        ['numeric keypad','h','Oba\x1b'+unbind('h')+menu+'ah:inventory\n \x1bObb\x1b','h'],
        ['vi with y-z swap','y','Obb\x1b'+menu+'ay:wait\n \x1b','z'],
        ['vi','<space>','Obb\x1b'+unbind(' '),'Oba\x1b '],
        ['vi','<space>','Obb\x1b'+unbind(' ')+'Oba\x1b',' ']
    ]) {
        const input=structuredClone(record);
        if(key)Object.assign(input.game.parts.global.gameplayFlags,{directionKeyLayout:layout,commandBindings:[binding(key,command)]});
        const {session}=await importLivesnap(input);
        let copy;
        try {
            play(session,route);
            const saved=await session.exportLivesnap();
            for(let i=0;i<2;i++) {
                const snapshot=copy ? await copy.exportLivesnap() : saved;
                assert.deepEqual(snapshot,saved);
                await copy?.close();
                ({session:copy}=await importLivesnap(snapshot));
            }
            for(const k of resume+(saved.game.parts.global.gameplayFlags.directionKeyLayout==='vi with y-z swap'?'\x19':'\x1a')+'#redo\n') assert.deepEqual(copy.step(k),session.step(k));
            const end=await copy.exportLivesnap();
            assert.equal(end.game.parts.global.hero.conduct.reserved1, saved.game.parts.global.hero.conduct.reserved1);
            assert.deepEqual(end,await session.exportLivesnap());
        } finally { await session.close(); await copy?.close(); }
    }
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
// A cleared northwest binding still participates in the next Y/Z swap.
for(const [key,partner,press] of [['y','z','y'],['Y','Z','Y'],['^Y','^Z','\x19']]) {
    const input=structuredClone(record);
    input.settings.historyEnabled=false;
    Object.assign(input.game.parts.global.gameplayFlags,{directionKeyLayout:'vi',
        commandBindings:[binding(key,'nothing'),binding(partner,'inventory')]});
    const {session}=await importLivesnap(input);
    let copy;
    try {
        play(session,'Obd\x1b');
        const saved=await session.exportLivesnap();
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        for(const k of 'Obf\x1b')assert.deepEqual(copy.step(k),session.step(k));
        const inventory=session.step(press);
        assert.equal(inventory.phase,'prompt');
        assert.deepEqual(copy.step(press),inventory);
    } finally { await session.close(); await copy?.close(); }
}
// Even with both keys cleared, swapped vi retains an empty Y entry for the next swap.
{
    const input=structuredClone(record);
    input.game.parts.global.gameplayFlags.commandBindings=[binding('Y','nothing'),binding('Z','nothing')];
    const {session}=await importLivesnap(input);
    let copy;
    try {
        play(session,'Obf\x1b');
        const saved=await session.exportLivesnap();
        ({session:copy}=await importLivesnap(saved));
        assert.deepEqual(await copy.exportLivesnap(),saved);
        const edit='Obd\x1b#optionsfull\n:bind keys\n\naZ:search\n \x1bObf\x1b';
        for(const key of edit+'Y\x19#redo\n')assert.deepEqual(copy.step(key),session.step(key));
        const after=await copy.exportLivesnap();
        assert.ok(after.game.parts.global.gameplayFlags.commandBindings.some(b=>b.key==='Y' && b.command==='search'));
        assert.deepEqual(after,await session.exportLivesnap());
    } finally { await session.close(); await copy?.close(); }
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
// Switching to phone keys swaps 1 and 7 only when both keyboard entries exist.
{
    const input=structuredClone(record), menu='#optionsfull\n:bind keys\n\n';
    Object.assign(input.game.parts.global.gameplayFlags,{directionKeyLayout:'numeric keypad',commandBindings:[binding('7','nothing')]});
    const {session}=await importLivesnap(input);
    let copy;
    try {
        play(session,'Oba\x1b'+menu+'a1:adjust\n \x1b');
        const before=await session.exportLivesnap();
        ({session:copy}=await importLivesnap(before));
        assert.deepEqual(await copy.exportLivesnap(),before);
        for(const k of 'Obd\x1bOba\x1b')assert.deepEqual(copy.step(k),session.step(k));
        const displayed=play(session,menu+'a7');
        assert.deepEqual(play(copy,menu+'a7'),displayed);
        assert.ok(displayed.screen.cells.some(row=>row.map(c=>c.ch).join('').includes("Key '7' is currently bound")));
    } finally { await session.close(); await copy?.close(); }
}
