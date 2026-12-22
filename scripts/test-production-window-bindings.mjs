// Exercise production adapter services, rather than fixture callback substitutes.
import './pure-js-probes/deny-wasm.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createStandaloneProgram} from '../js/nethack/program.js';
import {createDisplayEnvironment,initializeDisplay} from '../js/nethack/bindings/display.js';
import {winttyState} from '../js/nethack/bindings/wintty.js';
const layouts=JSON.parse(fs.readFileSync('js/wasm/tu-layouts.json'));
const {environment:env}=createStandaloneProgram({layouts,readKey(){throw Error('Unexpected input');}});
const owners=[
 ['HACK',env.enableMovement(layouts),['create_nhwindow','destroy_nhwindow','display_nhwindow','putstr','start_menu','end_menu','nh_delay_output','raw_print']],
 ['UHITM',env.enableUhitm(layouts),['display_nhwindow','nh_delay_output']],
 ['APPLY',env.enableApply(layouts),['create_nhwindow','start_menu','end_menu','destroy_nhwindow']],
 ['ENGRAVE',env.enableEngrave(layouts),['getlin']],
 ['LIGHT',env.enableLight(layouts),['create_nhwindow','putstr','display_nhwindow','destroy_nhwindow']],
 ['COLORATT',env.enableColorAttributes(layouts),['create_nhwindow','start_menu','end_menu','destroy_nhwindow']],
 ['SHKNAM',env.enableShknam(layouts),['display_nhwindow']],
 ['O_INIT',{services:env.start('object-state').environment},['wait_synch']],
];
const pointer=env.services.literal('production binding probe'),output=env.memory.calloc(128,1);
const contracts={
 raw_print:{field:'win_raw_print',signature:'vp',values:mode=>({args:[mode?pointer:0],expected:[mode?pointer:0]})},
 create_nhwindow:{field:'win_create_nhwindow',signature:'ii',values:mode=>({args:[mode?4294967299:0],expected:[mode?3:0]})},
 destroy_nhwindow:{field:'win_destroy_nhwindow',signature:'vi',values:mode=>({args:[mode?-1:0],expected:[mode?-1:0]})},
 display_nhwindow:{field:'win_display_nhwindow',signature:'vii',values:mode=>({args:[mode?4294967313:0,mode?257:0],expected:[mode?17:0,mode?1:0]})},
 nh_delay_output:{field:'win_delay_output',signature:'v',values:()=>({args:[],expected:[]})},
 wait_synch:{field:'win_wait_synch',signature:'v',values:()=>({args:[],expected:[]})},
 start_menu:{field:'win_start_menu',signature:'vij',values:mode=>({args:[17,mode?(1n<<63n)|7n:0n],expected:[17,mode?(1n<<63n)|7n:0n]})},
 end_menu:{field:'win_end_menu',signature:'vip',values:mode=>({args:[17,mode?pointer:0],expected:[17,mode?pointer:0]})},
 putstr:{field:'win_putstr',signature:'viip',values:mode=>({args:[17,2,mode?pointer:0],expected:[17,2,mode?pointer:0]})},
 getlin:{field:'win_getlin',signature:'vpp',values:mode=>({args:[mode?pointer:0,output],expected:[mode?pointer:0,output]})},
};
let bindings=0,dispatches=0,rejections=0,growths=0;
for(const [name,owner,methods]of owners)for(const method of methods){
 const contract=contracts[method],at=env.ctypes.locate('struct window_procs',env.requireGlobal('windowprocs'),contract.field).at;
 const original=env.memory.view.getBigUint64(at,true),stack=env.transport.stackSave(),position=env.transport.stackPosition();assert.notEqual(position,undefined);
 try{
  for(const mode of [0,1]){
   const {args,expected}=contract.values(mode),seen=[];
   const result=phase=>contract.signature[0]==='v'?undefined:7+phase;
   const second=env.functions.functionPointer((...values)=>{seen.push(['second',values]);return result(1);},contract.signature);
   const first=env.functions.functionPointer((...values)=>{
    seen.push(['first',values]);
    if(!growths&&mode===1){const buffer=env.memory.buffer,previousBytes=buffer.byteLength;assert.equal(env.memory.grow(buffer.byteLength+16),true,'verified callback-time growth');assert.ok(env.memory.buffer.byteLength>previousBytes);assert.equal(env.memory.buffer===buffer,env.memory.stableBuffer);growths++;}
    env.memory.view.setBigUint64(at,second,true);return result(0);
   },contract.signature);
   env.memory.view.setBigUint64(at,first,true);
   assert.equal(owner.services[method](...args),result(0),name+'.'+method+' first return');
   assert.equal(owner.services[method](...args),result(1),name+'.'+method+' replacement return');
   assert.deepEqual(seen,[['first',expected],['second',expected]],name+'.'+method+' measured arguments and live replacement');
   const after=env.transport.stackSave();
   assert.equal(env.transport.stackPosition(),position,name+'.'+method+' stack depth');env.transport.stackRestore(after);dispatches+=2;
  }
  const {args}=contract.values(1);
  const incompatible=env.functions.functionPointer(()=>0,contract.signature==='v'?'i':'v');
  for(const pointer of [0n,incompatible]){
   env.memory.view.setBigUint64(at,pointer,true);
   assert.throws(()=>owner.services[method](...args),/Unknown or incompatible C callback/,name+'.'+method+' rejects invalid live pointer');rejections++;
  }
 }finally{env.memory.view.setBigUint64(at,original,true);env.transport.stackRestore(stack);}
 bindings++;
}
assert.equal(bindings,25);assert.equal(dispatches,100);assert.equal(rejections,50);assert.equal(growths,1);

// A failed frame must release its C locals before the next glyph.
{
    const entry = winttyState({moduleKey:env}).environments.get(layouts.wintty);
    const token = entry.services.callbackPointer('tty_print_glyph');
    // Keep a wrapped array address exact until pointer arithmetic returns it to the heap.
    const {ptrAdd}=entry.environment;
    for (const type of ['int[2]', 'struct tty_status_fields[27]']) {
        const stride = entry.environment.sizeof(type);
        const wrapped = ptrAdd(0,-1,type);
        assert.equal(wrapped, (1n<<64n)-BigInt(stride));
        assert.equal(ptrAdd(wrapped,1,type),0);
        assert.equal(ptrAdd(2*stride,-1,type),stride);
    }
    const {nativeNamespace, nativeState} = entry.environment;
    const original = nativeNamespace.tty_print_glyph;
    const depth = env.transport.stackPosition(), level = nativeState.depth;
    const glyph = () => env.nativeWindowCallbacks.printGlyphFrame(token, 3, 12, 5, 24, 2);
    let invoked = 0;
    try {
        nativeNamespace.tty_print_glyph = (...args) => {
            assert.equal(nativeState.depth, level + (invoked ? 2 : 1));
            assert.deepEqual(args, [3, 12, 5, 24, 0, 2]);
            env.transport.stackAlloc(64);
            if (++invoked === 1) throw Error('interrupted glyph');
        };
        assert.throws(glyph, /interrupted glyph/);
        assert.equal(env.transport.stackPosition(), depth);
        assert.equal(nativeState.depth, level);
        // A replacement can allocate even when called from an active display frame.
        nativeState.enter();
        try {
            assert.equal(glyph(), true);
            assert.equal(invoked, 2);
            assert.equal(env.transport.stackPosition(), depth);
            assert.equal(nativeState.depth, level + 1);
        } finally { nativeState.leave(); }
    } finally {
        nativeNamespace.tty_print_glyph = original;
    }
    assert.equal(env.transport.stackPosition(), depth);
    assert.equal(nativeState.depth, level);
}

// A supplied engraving callback can return a different value on the second lookup.
{
    const services=Object.create(env.start('display').environment);
    let calls=0;
    const engr_at=()=>++calls;
    engr_at.nativeAddress=true;
    Object.defineProperty(services,'engr_at',{value:engr_at,configurable:true});
    const display=createDisplayEnvironment(services);
    display.display_read_rm_typ=()=>display.ROOM;
    assert.equal(Number(display.floorEngraving(40,10,0)),1);
    assert.equal(Number(display.floorEngraving(40,10,1)),2);
    display.display_read_rm_typ=()=>display.STONE;
    assert.equal(display.floorEngraving(40,10,1),0);
    assert.equal(calls,2);
}

// Cached blanks still pass through the game's coordinate check on a full redraw.
{
    const services=Object.create(env.start('display').environment);
    const visited=new Set();
    const isok=(x,y)=>{visited.add(y*80+x);return true;};
    isok.nativeAddress=true;
    Object.defineProperty(services,'isok',{value:isok});
    const display=createDisplayEnvironment(services);
    const redraw={cleared:true};
    display.redrawMemory(redraw,(x,y,glyph)=>{
        display.isok(x,y);
        redraw[glyph]=0;
    });
    assert.equal(visited.size,79*21);
}

// Redraw must see changes to a later square even when a callback grows memory.
{
    const display=createDisplayEnvironment(env.start('display').environment);
    const {memory,ctypes}=env;
    const size=ctypes.size('struct rm');
    assert.equal(ctypes.record('struct rm').fields.glyph.offset,0);
    assert.equal(size%4,0);
    const map=display.display_address_dlevel_t_locations(display.display_address_instance_globals_saved_l_level(display.svl));
    const next=map+22*size; // x=1, y=1
    const original=display.display_read_rm_glyph(next);
    let seen;
    try {
        display.redrawMemory({},(x,y,glyph)=>{
            if (x===1 && y===0) {
                assert.ok(memory.grow(memory.buffer.byteLength+16));
                memory.view.setInt32(next,-123,true);
            }
            if (x===1 && y===1) seen=glyph;
        });
        assert.equal(seen,-123);
    } finally { memory.view.setInt32(next,original,true); }
}

// Grow the heap on a cached cell. Copy from the live source after isok returns.
{
    const services=Object.create(env.start('display').environment);
    const {memory,ctypes}=env, stride=ctypes.size('gbuf_entry');
    const source=memory.malloc(stride);
    const isok=(x,y)=>{
        if(x===1 && y===1){
            assert.ok(memory.grow(memory.buffer.byteLength+16));
            memory.HEAPU8.fill(73,source,source+stride);
        }
        return true;
    };
    isok.nativeAddress=true;
    Object.defineProperty(services,'isok',{value:isok});
    const display=createDisplayEnvironment(services);
    const buffer=display.display_address_instance_globals_g_gbuf(display.gg), target=buffer+81*stride;
    const original=memory.HEAPU8.slice(buffer,buffer+80*21*stride);
    try {
        const redraw={cleared:true};
        display.redrawMemory(redraw,(x,y,glyph)=>{redraw[glyph]=source;});
        assert.deepEqual(memory.HEAPU8.slice(target,target+stride),new Uint8Array(stride).fill(73));
    } finally {
        memory.HEAPU8.set(original,buffer);
        memory.free(source);
    }
}

// A native glyph callback may change the map window and frame color during a single row.
{
    const {environment:game}=createStandaloneProgram({layouts,readKey(){throw Error('Unexpected input');}});
    const display=initializeDisplay(game.start('display').environment);
    const tty=winttyState({moduleKey:game}).environments.get(layouts.wintty);
    const {ctypes,memory}=game;
    const address=(name,field)=>ctypes.fieldAddress('struct instance_globals_'+name,game.requireGlobal('g'+name),field);
    const frame=ctypes.fieldAddress('struct win_settings',address('w','wsettings'),'map_frame_color');
    const slot=ctypes.locate('struct window_procs',game.requireGlobal('windowprocs'),'win_print_glyph').at;
    memory.view.setBigUint64(slot,tty.services.callbackPointer('tty_print_glyph'),true);
    memory.view.setUint32(frame,8,true);
    ctypes.setField('struct instance_flags',game.requireGlobal('iflags'),'bgcolors','boolean',1);
    const winMap=game.requireGlobal("WIN_MAP");
    memory.view.setInt32(winMap,3,true);
    const seen=[];
    tty.environment.nativeNamespace.tty_print_glyph=(win,x,y,fg,bg,color)=>{
        seen.push([win,color]);
        memory.view.setInt32(winMap,win+1,true);
        memory.view.setUint32(frame,x===1?2:8,true);
    };
    Object.defineProperty(display,'mapxy_valid',{value:()=>true});
    display.indirect=site=>assert.equal(site,9); // Only the final window refresh.
    const buffer=address('g','gbuf'), stride=ctypes.size('gbuf_entry');
    for(let y=0;y<21;y++){
        memory.view.setInt16(address('g','gbuf_start')+y*2,1,true);
        memory.view.setInt16(address('g','gbuf_stop')+y*2,y?0:4,true);
    }
    // Only the frame change after x=1 draws x=2. The reset after x=2 skips x=4.
    for(const x of [1,3])display.field(buffer+x*stride,'gbuf_entry','gnew').value=1;
    display.nativeNamespace.flush_screen(0);
    assert.deepEqual(seen,[[3,8],[4,2],[5,8]]);
}
console.log('PASS: '+bindings+' production window bindings across8 owners, '+dispatches+' live dispatches, '+rejections+' invalid-pointer/signature rejections, verified callback-time growth, replacement, integer/boolean narrowing, full-width menu flags, pointers and stack preservation.');
