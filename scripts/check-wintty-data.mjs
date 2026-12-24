// Development-only configured WINTTY source/catalogue guard; not game code.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import core from '../js/nethack/native-bound/wintty.js';
const source=fs.readFileSync('.cache/wasm64-build/tree/win/tty/wintty.c','utf8');
const js=fs.readFileSync('js/nethack/native/wintty.js','utf8');
const expected=[{"name":"bail","params":["mesg"]},{"name":"winch_handler","params":["sig_unused"]},{"name":"resize_tty","params":[]},{"name":"newclipping","params":["x","y"]},{"name":"new_status_window","params":[]},{"name":"tty_init_nhwindows","params":["argcp","argv"]},{"name":"tty_preference_update","params":["pref"]},{"name":"tty_player_selection","params":[]},{"name":"tty_askname","params":[]},{"name":"tty_get_nh_event","params":[]},{"name":"getret","params":[]},{"name":"tty_suspend_nhwindows","params":["str"]},{"name":"tty_resume_nhwindows","params":[]},{"name":"tty_exit_nhwindows","params":["str"]},{"name":"tty_create_nhwindow","params":["type"]},{"name":"erase_menu_or_text","params":["window","cw","clear"]},{"name":"free_window_info","params":["cw","free_data"]},{"name":"tty_clear_nhwindow","params":["window"]},{"name":"toggle_menu_curr","params":["window","curr","lineno","in_view","counting","count"]},{"name":"dmore","params":["cw","s"]},{"name":"set_item_state","params":["window","lineno","item"]},{"name":"set_all_on_page","params":["window","page_start","page_end"]},{"name":"unset_all_on_page","params":["window","page_start","page_end"]},{"name":"invert_all_on_page","params":["window","page_start","page_end","acc","count"]},{"name":"invert_all","params":["window","page_start","page_end","acc","count"]},{"name":"toggle_menu_attr","params":["on","color","attr"]},{"name":"process_menu_window","params":["window","cw"]},{"name":"process_text_window","params":["window","cw"]},{"name":"tty_display_nhwindow","params":["window","blocking"]},{"name":"tty_dismiss_nhwindow","params":["window"]},{"name":"tty_destroy_nhwindow","params":["window"]},{"name":"erase_tty_screen","params":[]},{"name":"tty_curs","params":["window","x","y"]},{"name":"compress_str","params":["str"]},{"name":"tty_putstr","params":["window","attr","str"]},{"name":"tty_display_file","params":["fname","complain"]},{"name":"tty_start_menu","params":["window","mbehavior"]},{"name":"tty_add_menu","params":["window","glyphinfo","identifier","ch","gch","attr","clr","str","itemflags"]},{"name":"reverse","params":["curr"]},{"name":"tty_end_menu","params":["window","prompt"]},{"name":"tty_select_menu","params":["window","how","menu_list"]},{"name":"tty_message_menu","params":["let","how","mesg"]},{"name":"tty_ctrl_nhwindow","params":["window","request","wri"]},{"name":"tty_update_inventory","params":["arg"]},{"name":"tty_mark_synch","params":[]},{"name":"tty_wait_synch","params":[]},{"name":"docorner","params":["xmin","ymax","ystart_between_menu_pages"]},{"name":"end_glyphout","params":[]},{"name":"g_putch","params":["in_ch"]},{"name":"g_pututf8","params":["utf8str"]},{"name":"setclipped","params":[]},{"name":"tty_cliparound","params":["x","y"]},{"name":"tty_print_glyph","params":["window","x","y","glyphinfo","bkglyphinfo"]},{"name":"tty_raw_print","params":["str"]},{"name":"tty_raw_print_bold","params":["str"]},{"name":"tty_nhgetch","params":[]},{"name":"tty_nh_poskey","params":["x","y","mod"]},{"name":"win_tty_init","params":["dir"]},{"name":"tty_putmixed","params":["window","attr","str"]},{"name":"tty_status_init","params":[]},{"name":"tty_status_enablefield","params":["fieldidx","nm","fmt","enable"]},{"name":"tty_status_update","params":["fldidx","ptr","chg","percent","color","colormasks"]},{"name":"make_things_fit","params":["force_update"]},{"name":"check_fields","params":["forcefields","sz"]},{"name":"tty_putstatusfield","params":["text","x","y"]},{"name":"set_condition_length","params":[]},{"name":"shrink_enc","params":["lvl"]},{"name":"shrink_dlvl","params":["lvl"]},{"name":"check_windowdata","params":[]},{"name":"condcolor","params":["bm","bmarray"]},{"name":"condattr","params":["bm","bmarray"]},{"name":"render_status","params":[]}];
const mask=s=>s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,v=>v.replace(/[^\n]/g,' '));
const comments=s=>s.match(/\/\*[\s\S]*?\*\//g)??[];
assert.equal(comments(source).length,589);assert.deepEqual(comments(js),comments(source),'Every prepared comment retained exactly and in order');
const j=mask(js),c=mask(source);
const formals=s=>s.split(',').map(x=>x.trim()).filter(x=>x&&x!=='void').map(x=>x.replace(/\bUNUSED\b/g,'').replace(/\[[^\]]*\]/g,'').trim().match(/\w+$/)[0]);
assert.deepEqual([...j.matchAll(/^function (\w+)\(/gm)].map(m=>m[1]),expected.map(f=>f.name));
// The adapter adds continuation arguments and optional native display inputs.
const internal = {
    tty_askname: 'saved', process_menu_window: 'resume',
    tty_curs: 'glyphDisplay = undefined', tty_print_glyph: 'frameColor = undefined'
};
for(const f of expected){
    const params=f.params.map(p=>f.name==='tty_message_menu'&&p==='let'?'let_':p);
    if(internal[f.name])params.push(internal[f.name]);
    const m=j.match(new RegExp('function '+f.name+'\\(([^)]*)\\)'));
    const parameters=m[1].split(',').map(s=>s.trim()).filter(Boolean);
    assert.deepEqual(parameters,params,f.name+' formal names');
    assert.equal(core[f.name].length,params.filter(p=>!p.includes('=')).length,f.name+' portable arity');
    const native=c.match(new RegExp('^'+f.name+'\\(([^)]*)\\)','m'));
    assert.ok(native,f.name+' source definition');
    assert.deepEqual(formals(native[1]),f.params,f.name+' actual source formals');
}
assert.equal((c.match(/\bgoto\s+\w+;/g)??[]).length,1);assert.ok(!/\bgoto\s+\w+;/.test(j));
assert.match(js,/menu_dispatch: for/);assert.match(js,/group_entry = true; continue menu_dispatch/);
assert.equal(Object.keys(core.tty_procs_initial).filter(n=>n.startsWith('win_')).length,46);
assert.equal(core.tty_procs_initial.name,'tty');assert.equal(core.tty_procs_initial.wp_id,'wp_tty');
assert.equal(core.tty_procs_initial.has_color.length,16);
assert.deepEqual(core.default_menu_cmds_initial,['MENU_FIRST_PAGE','MENU_LAST_PAGE','MENU_NEXT_PAGE','MENU_PREVIOUS_PAGE','MENU_SELECT_ALL','MENU_UNSELECT_ALL','MENU_INVERT_ALL','MENU_SELECT_PAGE','MENU_UNSELECT_PAGE','MENU_INVERT_PAGE','MENU_SEARCH',0]);
assert.deepEqual(core.encvals_initial,[['','Burdened','Stressed','Strained','Overtaxed','Overloaded'],['','Burden','Stress','Strain','Overtax','Overload'],['','Brd','Strs','Strn','Ovtx','Ovld']]);
assert.ok(core.twolineorder_initial.length===3&&core.twolineorder_initial.every(r=>r.length===19));
assert.deepEqual(core.twolineorder_initial[2],[...Array(16).fill('BL_FLUSH'),0,0,0],'Original partial row has trailing implicit C zeros');
assert.ok(core.threelineorder_initial.length===3&&core.threelineorder_initial.every(r=>r.length===19));
assert.equal(core.defmorestr_initial,'--More--');assert.equal(core.winpanicstr_initial,'Bad window Id %d (%s)');
const support=fs.readFileSync('nethack-c/wasm/tu-wintty-support.inc','utf8');
assert.ok(!/\b(?:for|while)\s*\(/.test(mask(support)),'Native support is ABI-only without policy loops');
for(const f of expected)assert.ok(!new RegExp('\\b'+f.name+'\\s*\\([^;{}]*\\)\\s*\\{').test(mask(support)),f.name+' source body absent native ABI support');
const storage=fs.readFileSync('nethack-c/wasm/tu-wintty-storage.c','utf8');assert.match(storage,/#ifndef TELEPORT_REFERENCE_WINTTY/);
assert.match(storage,/struct window_procs tty_procs;/);assert.match(storage,/char defmorestr\[9\];/);
assert.ok(!/^.*\b(?:tty_procs|defmorestr|teleport_wintty_data_\w+)\b[^;]*=/m.test(mask(storage)),'Native source storage has no catalogue initializer');
const binding=fs.readFileSync('nethack-c/wasm/tu-libraries/wintty.js','utf8');
assert.match(binding,/\$teleportWinttyInit__deps:[^\n]*\$addOnInit/);
assert.match(binding,/teleport_wintty_callback_winch_handler:/);
assert.match(js,/C\.literal\("\.\.\/win\/tty\/wintty\.c"\)/,'Actual production diagnostic source path');
console.log('WINTTY source/data: 72 configured boundaries/formals, 589 exact ordered comments, original catalogue shapes, one goto lowering and zero-only native data pass.');
