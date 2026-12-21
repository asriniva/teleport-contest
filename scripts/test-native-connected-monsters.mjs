import {enableDoName} from '../js/nethack/do-name.js';
import armorAbi from '../js/nethack/armor-abi.json' with {type:'json'};
import {callDoWear} from '../js/nethack/bindings/do_wear.js';
import commandSource from '../js/ported/cmd.js';
import commandAbi from '../js/nethack/command-abi.json' with {type:'json'};
import {initializeCmd} from '../js/nethack/bindings/cmd.js';
import {callDo} from '../js/nethack/bindings/do.js';
import {connectNativeMakemon} from '../js/nethack/native/makemon-state.js';
// Live-main ownership and direct-dispatch checks, beyond isolated provider tests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {runStandaloneProgram} from './run-standalone-program.mjs';
import {enableMonsterLifecycle} from '../js/nethack/monster-lifecycle.js';
import {nativeStateFor} from '../js/nethack/native/state-bridge.js';
import {callBotl} from '../js/nethack/bindings/botl.js';
import {eatContext} from '../js/nethack/bindings/eat.js';
import {createHackEnvironment} from '../js/nethack/bindings/hack.js';
import {callVision} from '../js/nethack/bindings/vision.js';
import {C,withCEnvironment,activeContext} from '../js/c-runtime/context.js';
const reference='.cache/full-original-c-v1';
const input=JSON.parse(fs.readFileSync(reference+'/scenarios/death.json'));
const layouts=JSON.parse(fs.readFileSync('js/wasm/tu-layouts.json'));
let runtime;
const result=runStandaloneProgram(reference+'/assets',{...input,keys:input.keys.slice(0,256),observeRuntime:r=>{runtime=r;}});
assert.deepEqual(result.status,{kind:'input-exhausted'});
const {environment}=runtime,owner=nativeStateFor(environment);
const glyphs=environment.enableGlyphs(layouts),glyphContext=glyphs.context;
assert.ok(environment.enableGlyphs(layouts)===glyphs,'glyph initialization has one game owner');assert.ok(glyphs.context===glyphContext,'glyph calls retain one native context');
const glyphAbi=JSON.parse(fs.readFileSync('js/nethack/glyph-abi.json'));for(const g of [-2147483648,-2,-1,0,layouts.glyphs.GLYPH_CMAP_MAIN_OFF,layouts.glyphs.MAX_GLYPH,2147483647])for(const [i,name]of glyphAbi.headers.entries())assert.equal(glyphContext.env[name](g),glyphs.services.header(i,g),'native header wiring '+name);
for(const name of ['glyph_to_cmap','fill_glyphid_cache','glyphid_cache_status'])assert.ok(environment.services[name].nativeEntry===owner.functions.get(name),name+' has direct native dispatch');
const glyphMap=glyphContext.env.glyphmap[0];assert.ok(glyphMap===owner.nativeRecords.record('glyph_map',glyphMap.address),'glyph model and display share a native glyph map record');
assert.ok(glyphContext.env.mons[0]===owner.nativeRecords.record('struct permonst',environment.requireGlobal('mons')),'glyph lookup uses canonical monster species');
const unicodeAt=environment.memory.calloc(1,layouts.glyphs.unicodeSize),unicode=owner.nativeRecords.record('struct unicode_representation',unicodeAt),priorUnicode=glyphMap.u;
try{glyphMap.u=unicode;assert.ok(glyphContext.env.glyphmap[0].u===unicode);unicode.utf32ch=0x2603;assert.equal(glyphMap.u.utf32ch,0x2603);}finally{glyphMap.u=priorUnicode;environment.memory.free(unicodeAt);}
const find=glyphContext.env.glyphsState.to_custom_symbol_find,priorGlyphCallback=find.callback;
try{find.callback=glyphContext.native.to_custom_symset_entry_callback;assert.ok(find.callback===glyphContext.native.to_custom_symset_entry_callback);assert.equal(Number(glyphs.services.get(0,7,glyphs.finds+layouts.glyphs.findSize)),Number(glyphs.services.callbackAddress()));}finally{find.callback=priorGlyphCallback;}
const glyphMarker={nativeGlyphCaller:true},oldHeader=glyphContext.env.glyph_is_cmap_main,liveBeforeGlyph=environment.memory.live.size;
try{glyphContext.env.glyph_is_cmap_main=g=>{assert.equal(C,glyphMarker);return oldHeader(g);};withCEnvironment(glyphMarker,()=>assert.equal(environment.services.glyph_to_cmap(layouts.glyphs.GLYPH_CMAP_MAIN_OFF),layouts.glyphs.S_vwall));
 glyphContext.env.glyph_is_cmap_main=()=>{assert.equal(C,glyphMarker);environment.transport.stackAlloc(24);throw Error('native glyph cleanup');};withCEnvironment(glyphMarker,()=>assert.throws(()=>environment.services.glyph_to_cmap(layouts.glyphs.GLYPH_CMAP_MAIN_OFF),/native glyph cleanup/));
}finally{glyphContext.env.glyph_is_cmap_main=oldHeader;}
assert.equal(environment.memory.live.size,liveBeforeGlyph);assert.equal(owner.depth,0);
withCEnvironment(glyphMarker,()=>glyphContext.env.callFindCallback(()=>{assert.ok(C===glyphContext.env,'foreign glyph callbacks retain their C context');assert.equal(owner.depth,0);},0,find));

// Actual terminal owner publishes direct execution and consumes the canonical
// cursor record, rather than only proving a standalone source factory.
const terminal=runtime.program.terminal;
for(const name of ['xputc','nomux_putch','term_curs_set','nomux_capture_write_input_boundary'])assert.ok(environment.services[name].nativeEntry===owner.functions.get(name),name+' is connected native terminal execution');
const display=owner.nativeRecords.record('struct DisplayDesc',environment.ctypes.load('struct DisplayDesc *',terminal.global('ttyDisplay'))),displayXY=[display.curx,display.cury],cellAt=terminal.global('nomux_buf')+(4*80+3)*4,cellBefore=environment.memory.readBytes(cellAt,4);
try{display.curx=3;display.cury=4;environment.services.nomux_putch(65);assert.equal(environment.memory.HEAPU8[cellAt],65,'native cursor/character state reaches actual capture cells');environment.memory.grow(environment.memory.buffer.byteLength+1);environment.services.nomux_putch(66);assert.equal(environment.memory.HEAPU8[cellAt],66,'terminal state survives actual memory growth');}finally{display.curx=displayXY[0];display.cury=displayXY[1];environment.memory.HEAPU8.set(cellBefore,cellAt);}
const oldPutchar=Object.getOwnPropertyDescriptor(terminal.services,'putchar'),terminalMarker={nativeTerminalCaller:true},liveBeforeTerminal=environment.memory.live.size;
try{terminal.services.putchar=value=>{assert.equal(C,terminalMarker,'native terminal retains its caller scope');environment.transport.stackAlloc(24);if(value===67)throw Error('native terminal cleanup');return value;};withCEnvironment(terminalMarker,()=>{assert.equal(environment.services.xputc(65),65);assert.throws(()=>environment.services.xputc(67),/native terminal cleanup/);assert.equal(C,terminalMarker);});}finally{if(oldPutchar)Object.defineProperty(terminal.services,'putchar',oldPutchar);else delete terminal.services.putchar;}
assert.equal(environment.memory.live.size,liveBeforeTerminal,'native terminal frees callback temporaries on normal and exceptional exit');

const messages=environment.start('messages').environment;
for(const [name,type]of [['u','struct you'],['gy','struct instance_globals_y'],['gp','struct instance_globals_p']])assert.equal(messages[name],owner.nativeRecords.record(type,environment.requireGlobal(name)),'messages shares '+name);
for(const name of ['pline','You','set_msg_xy','gamelog_add'])assert.equal(environment.services[name].nativeEntry,owner.functions.get(name),name+' has direct message execution');
const messageMonster=messages.gy.youmonst;assert.equal(messages.monster(messageMonster),messageMonster,'message monster arguments keep their shared identity');
const oldMessageSet=messages.nativeNamespace.set_msg_xy,messageMarker={nativeMessageCaller:true},liveBeforeMessages=environment.memory.live.size;
try{messages.nativeNamespace.set_msg_xy=()=>{assert.equal(C,messageMarker);environment.transport.stackAlloc(24);throw Error('native message cleanup');};withCEnvironment(messageMarker,()=>assert.throws(()=>environment.services.set_msg_xy(1,2),/native message cleanup/));}finally{messages.nativeNamespace.set_msg_xy=oldMessageSet;}
assert.equal(environment.memory.live.size,liveBeforeMessages,'message exceptions restore their temporary bytes');

const actions=callDo(environment.start('do-lifecycle').environment,layouts.do,'environment');
for (const hook of ['extensionClimb', 'extensionLevelEvent', 'retainEndgameStashes', 'finishExtensionTransfer', 'queueMonsterTerrain'])
    assert.equal(typeof actions[hook], 'function', hook);
withCEnvironment(actions, () => {
    for (const key of ['any_obj_ok','allow_all','allow_category','do_reqmenu','reset_hostility','rn2','rn2_on_display_rng']) {
        assert.ok(Object.hasOwn(actions[key], 'address'), key);
        assert.equal(activeContext[key], actions[key], key);
    }
});
assert.equal(actions.u,messages.u,'waiting and item/level actions share the message and movement hero');
assert.equal(actions.view('monst',messages.gy.youmonst),messages.gy.youmonst,'action monster arguments retain identity');
for(const name of ['donull','cmd_safety_prevention','dodown','revive_corpse'])assert.equal(environment.services[name].nativeEntry,owner.functions.get(name),name+' connects native action execution');
const oldWait=actions.nativeNamespace.donull,actionMarker={nativeActionCaller:true},liveBeforeActions=environment.memory.live.size;
try{actions.nativeNamespace.donull=()=>{assert.equal(C,actionMarker);environment.transport.stackAlloc(24);throw Error('native action cleanup');};withCEnvironment(actionMarker,()=>assert.throws(()=>environment.services.donull(),/native action cleanup/));}finally{actions.nativeNamespace.donull=oldWait;}
assert.equal(environment.memory.live.size,liveBeforeActions,'native action exceptions free temporaries');
const commandContext=initializeCmd(environment.start('cmd').environment,layouts.cmd,commandSource);
const commandFields=Object.entries(commandAbi.schema.schema).flatMap(([kind,row])=>row.fields.map(f=>({kind,name:f.name})));
const commandFunctionIndex=commandFields.findIndex(f=>f.kind==='ext_func_tab'&&f.name==='ef_funct');assert.ok(commandFunctionIndex>=0);
const commandRow=environment.memory.calloc(1,commandContext.sizes.ext_func_tab),commandSlot=commandContext.nativeFields.addresses[commandFunctionIndex](commandRow),readCommand=()=>commandContext.nativeFields.readers[commandFunctionIndex](commandRow);
try{const first=()=>123,second=()=>127;for(const fn of [first,second])Object.assign(fn,{nativeState:owner,nativeDirect:true});
 const firstToken=environment.functions.functionPointer(first,'i'),secondToken=environment.functions.functionPointer(second,'i');
 environment.memory.view.setBigUint64(commandSlot,firstToken,true);const held=readCommand();assert.equal(BigInt(held),firstToken);assert.equal(readCommand(),held);assert.equal(commandContext.callProc(held,'int (void)'),123);
 environment.memory.view.setBigUint64(commandSlot,secondToken,true);assert.notEqual(readCommand(),held);assert.equal(commandContext.callProc(readCommand(),'int (void)'),127);assert.equal(commandContext.callProc(held,'int (void)'),123,'captured command function retains its identity after byte replacement');
 environment.memory.grow(environment.memory.buffer.byteLength+1);assert.equal(commandContext.callProc(readCommand(),'int (void)'),127,'command state survives growth');
}finally{environment.memory.free(commandRow);}

const weaponServices=environment.start('hero-weapons').environment,weaponContext=weaponServices.nativeContext;
assert.equal(weaponServices.nativeContext,weaponContext,'weapon execution caches one context per game');
assert.equal(weaponContext.doname,weaponContext.doname,'equipment naming callbacks retain identity');
assert.equal(weaponContext.spec_abon,owner.functions.get('spec_abon'),'weapon calls native artifact calculations without a forwarding packet');
assert.equal(weaponContext.u,messages.u,'weapon and skill execution share the movement hero');
assert.equal(weaponContext.monster(messages.gy.youmonst),messages.gy.youmonst,'weapon routines retain monster identity');
for(const name of ['abon','dbon','hitval','dmgval','weapon_hit_bonus','weapon_dam_bonus','use_skill'])assert.equal(environment.services[name].nativeEntry,owner.functions.get(name),name+' has direct weapon execution');
const weaponClass=weaponContext.objects[layouts.weapon.DAGGER],oldHitBonus=weaponClass.oc_oc1;
try{weaponClass.oc_hitbon=oldHitBonus===7?8:7;assert.equal(weaponContext.objects[layouts.weapon.DAGGER],weaponClass);assert.equal(weaponClass.oc_hitbon,weaponClass.oc_oc1,'weapon hit bonus alias uses the underlying native field');}finally{weaponClass.oc_hitbon=oldHitBonus;}
const weaponCarrierAt=environment.memory.calloc(1,environment.ctypes.size('struct monst')),weaponItemAt=environment.memory.calloc(1,environment.ctypes.size('struct obj'));
try{const carrier=weaponContext.monster(weaponCarrierAt),item=weaponContext.object(weaponItemAt);item.ocarry=carrier;
 assert.equal(item.v.v_ocarry,carrier);assert.equal(weaponContext.object(weaponItemAt).ocarry,carrier,'native item carrier header alias retains monster identity');
 assert.equal(owner.nativeArena.pointer(weaponItemAt+layouts.weapon.obj_ocarry),weaponCarrierAt,'carrier alias writes compiler-measured bytes');
 item.ocarry=0;assert.equal(item.v.v_ocarry,0);
 item.otyp=layouts.weapon.AKLYS;
 const nativeReturn=environment.services.autoreturn_weapon(item);assert.equal(nativeReturn,weaponContext.nativeNamespace.autoreturn_weapon(item),'native weapon records cross engine calls without pointer reboxing');assert.equal(nativeReturn.tethered,1);

}finally{environment.memory.free(weaponItemAt);environment.memory.free(weaponCarrierAt);}
const namingDescriptor=Object.getOwnPropertyDescriptor(weaponServices,'distant_name');
try{weaponServices.distant_name=value=>value;const item=weaponContext.object(environment.requireGlobal('hands_obj'));assert.equal(weaponContext.distant_name(item,weaponContext.doname),item,'actual weapon naming guard accepts its stable callback identity');}finally{if(namingDescriptor)Object.defineProperty(weaponServices,'distant_name',namingDescriptor);else delete weaponServices.distant_name;}
const oldWeaponAbon=weaponContext.nativeNamespace.abon,weaponMarker={nativeWeaponCaller:true},liveBeforeWeapons=environment.memory.live.size;
try{weaponContext.nativeNamespace.abon=()=>{assert.equal(C,weaponMarker);environment.transport.stackAlloc(24);throw Error('native weapon cleanup');};withCEnvironment(weaponMarker,()=>assert.throws(()=>environment.services.abon(),/native weapon cleanup/));}finally{weaponContext.nativeNamespace.abon=oldWeaponAbon;}
assert.equal(environment.memory.live.size,liveBeforeWeapons,'native weapon exceptions restore temporary storage');assert.equal(weaponServices.nativeContext,weaponContext,'weapon failure retains its real game owner');

const armorServices=environment.start('hero-armor').environment,armorContext=callDoWear(armorServices,layouts.do_wear,'environment');
assert.equal(armorContext.u,messages.u,'armor maintenance consumes the shared hero');
assert.equal(armorContext.view('monst',messages.gy.youmonst),messages.gy.youmonst,'armor callbacks retain monster identity');
for(const name of ['find_ac','reset_remarm','dowear','dotakeoff'])assert.equal(environment.services[name].nativeEntry,owner.functions.get(name),name+' has connected native armor execution');
const armorPriorAfterMove=armorContext.ga.afternmv;
try{let checkedAfterMove=0;for(const [index,name]of armorAbi.callbacks.entries()){
 if(!/^int\s*\(\s*void\s*\)$/.test(armorAbi.callbackTypes[name])||typeof armorContext.nativeNamespace[name]!=='function')continue;
 armorContext.ga.afternmv=armorContext.nativeNamespace[name];assert.equal(armorContext.ga.afternmv,armorContext.nativeNamespace[name],'delayed equipment callback identity '+name);
 const token=owner.nativeArena.pointer(environment.ctypes.locate('struct instance_globals_a',environment.requireGlobal('ga'),'afternmv').at);assert.equal(BigInt(token),BigInt(armorServices.callbackPointer(index)),'measured callback token '+name);checkedAfterMove++;
 }assert.equal(checkedAfterMove,15,'all fourteen native on/off callbacks and take_off exercised');
}finally{armorContext.ga.afternmv=armorPriorAfterMove;}
const priorFindAc=armorContext.nativeNamespace.find_ac,armorMarker={nativeArmorCaller:true},liveBeforeArmor=environment.memory.live.size;
try{armorContext.nativeNamespace.find_ac=()=>{assert.equal(C,armorMarker);environment.transport.stackAlloc(24);throw Error('native armor cleanup');};withCEnvironment(armorMarker,()=>assert.throws(()=>environment.services.find_ac(),/native armor cleanup/));}finally{armorContext.nativeNamespace.find_ac=priorFindAc;}
assert.equal(environment.memory.live.size,liveBeforeArmor,'native armor failures free temporary storage');
for(const name of ['closed_door','accessible'])assert.equal(environment.services[name].nativeEntry,owner.functions.get(name),name+' upgrades the earlier movement access owner');

const namingServices=environment.start('japanese-item-names').environment,namingContext=namingServices.nativeContext;
assert.ok(namingContext?.nativeNamespace,'actual naming owner holds native execution');assert.equal(namingServices.nativeContext,namingContext,'naming context remains stable');
for(const name of ['xname','cxname','obj_is_pname','vtense','readobjnam'])assert.equal(environment.services[name].nativeEntry,owner.functions.get(name),name+' has direct naming execution');
const oldNamedTest=namingContext.nativeNamespace.obj_is_pname,namingMarker={nativeNamingCaller:true},liveBeforeNaming=environment.memory.live.size;
try{namingContext.nativeNamespace.obj_is_pname=value=>{assert.equal(C,namingMarker);assert.equal(namingContext.u,messages.u,'naming uses the same hero during an active call');assert.equal(namingContext.object(value),weaponContext.object(value),'naming and weapon calculations share item identities');return oldNamedTest(value);};withCEnvironment(namingMarker,()=>environment.services.obj_is_pname(environment.requireGlobal('hands_obj')));
 namingContext.nativeNamespace.obj_is_pname=()=>{assert.equal(C,namingMarker);environment.transport.stackAlloc(24);throw Error('native naming cleanup');};withCEnvironment(namingMarker,()=>assert.throws(()=>environment.services.obj_is_pname(environment.requireGlobal('hands_obj')),/native naming cleanup/));
}finally{namingContext.nativeNamespace.obj_is_pname=oldNamedTest;}
assert.equal(environment.memory.live.size,liveBeforeNaming,'native naming failures restore temporary storage');
const formatterItem=weaponContext.object(environment.requireGlobal('hands_obj')),oldXname=namingContext.nativeNamespace.xname;
try{namingContext.nativeNamespace.xname=value=>{assert.equal(namingContext.object(value),formatterItem);return 71;};assert.equal(namingServices.callFormatter(environment.functionPointer('xname','pp'),formatterItem),71,'named native formatter receives the shared item');}finally{namingContext.nativeNamespace.xname=oldXname;}
let foreignFormatterCalls=0;const foreignFormatter=environment.functions.functionPointer(value=>{assert.equal(value,formatterItem.address);foreignFormatterCalls++;return 73;},'pp');
assert.equal(namingServices.callFormatter(foreignFormatter,formatterItem),73);assert.equal(foreignFormatterCalls,1,'foreign formatter retains pointer arguments');
assert.throws(()=>namingServices.callFormatter(environment.functions.functionPointer(()=>0,'ip'),formatterItem),/Unknown or incompatible C callback/,'formatter signatures remain checked');


assert.equal(owner.depth,0,'input exhaustion publishes the entire connected native graph');
assert.equal(owner.dirty.size,0);
for(const name of ['movemon','mcalcdistress','healmon','mfndpos','dochugw','m_move','domove','lookaround','test_move','vision_recalc','clear_path','does_block','moveloop','moveloop_core','moveloop_preamble','stop_occupation','timet_to_seconds','timet_delta','dog_move','dog_eat','mattacku','magic_negation','getmattk']){
 assert.ok(owner.functions.has(name),name+' has native dispatch');
 assert.equal(owner.functions.get(name).nativeState,owner,name+' uses the common native owner');
}
const lifecycle=enableMonsterLifecycle(environment,layouts);
const vision=callVision({moduleKey:environment},layouts.vision,'environment');
const hero=owner.records.get('struct you:'+environment.requireGlobal('u'));assert.ok(hero);
const attributes=environment.start('hero-attributes').environment;
assert.ok(attributes.u===hero,'attribute policy consumes the same native hero as movement and combat');
assert.ok(Array.isArray(attributes.ABASE)&&Array.isArray(attributes.ABON)&&Array.isArray(attributes.ATEMP),'attribute arrays are stable plain JS arrays');
for(const name of ['acurr','acurrstr','exerchk','adjattrib'])assert.ok(environment.services[name].nativeEntry===owner.functions.get(name),name+' is connected directly');
const attributeMarker={nativeAttributeCaller:true},priorAttributeAssert=Object.getOwnPropertyDescriptor(attributes,'assert'),liveBeforeAttributes=environment.memory.live.size;
try{attributes.assert=valid=>{assert.ok(valid);assert.equal(C,attributeMarker);};withCEnvironment(attributeMarker,()=>assert.ok(environment.services.acurr(layouts.attrib.A_STR)>=3));
 attributes.assert=()=>{assert.equal(C,attributeMarker);environment.transport.stackAlloc(24);throw Error('native attribute cleanup');};withCEnvironment(attributeMarker,()=>assert.throws(()=>environment.services.acurr(layouts.attrib.A_STR),/native attribute cleanup/));
}finally{if(priorAttributeAssert)Object.defineProperty(attributes,'assert',priorAttributeAssert);else delete attributes.assert;}
assert.equal(environment.memory.live.size,liveBeforeAttributes,'attribute callback temporaries are freed after exceptions');
const oldStrength=attributes.ABASE[layouts.attrib.A_STR];
try{attributes.ABASE[layouts.attrib.A_STR]=oldStrength===18?17:18;assert.equal(hero.acurr.a[layouts.attrib.A_STR],attributes.ABASE[layouts.attrib.A_STR]);environment.memory.grow(environment.memory.buffer.byteLength+1);assert.equal(hero.acurr.a[layouts.attrib.A_STR],attributes.ABASE[layouts.attrib.A_STR],'canonical attributes remain connected after growth');}finally{attributes.ABASE[layouts.attrib.A_STR]=oldStrength;}
const eatingServices=environment.start('hero-hunger').environment,eating=eatContext(eatingServices,layouts.eat);
assert.ok(eating.u===hero,'eating consumes the shared native hero');
for(const name of ['gethungry','morehungry','doeat','is_edible','food_disappears','obj_nutrition','eaten_stat'])assert.ok(environment.services[name].nativeEntry===owner.functions.get(name),name+' uses connected native eating execution');
const priorOccupation=eating.go.occupation,priorAfterMove=eating.ga.afternmv;
try{eating.go.occupation=eating.nativeNamespace.eatfood;eating.ga.afternmv=eating.nativeNamespace.Hear_again;
 assert.equal(eating.go.occupation,eating.nativeNamespace.eatfood,'occupation reads return the game-owned function identity');
 assert.equal(eating.ga.afternmv,eating.nativeNamespace.Hear_again,'after-move reads return the game-owned function identity');
 assert.equal(BigInt(owner.nativeArena.pointer(environment.ctypes.locate('struct instance_globals_o',environment.requireGlobal('go'),'occupation').at)),BigInt(eatingServices.callbackPointer(1)),'native occupation writes use the real typed callback token');
}finally{eating.go.occupation=priorOccupation;eating.ga.afternmv=priorAfterMove;}
const eatingObjectAt=environment.memory.calloc(1,layouts.eat.objSize),eatingObject=eating.object(eatingObjectAt),priorEatingInt=eating.int,eatingMarker={nativeEatingCaller:true};
assert.equal(eatingObject,owner.nativeRecords.record('struct obj',eatingObjectAt),'eating and movement share item identities');
try{eatingObject.otyp=layouts.eat.FOOD_RATION;eatingObject.oclass=layouts.eat.FOOD_CLASS;
 const before=environment.memory.live.size;eating.int=value=>{assert.equal(C,eatingMarker);return priorEatingInt(value);};withCEnvironment(eatingMarker,()=>assert.equal(environment.services.is_edible(eatingObject),1));
 eating.int=()=>{assert.equal(C,eatingMarker);environment.transport.stackAlloc(24);throw Error('native eating cleanup');};withCEnvironment(eatingMarker,()=>assert.throws(()=>environment.services.is_edible(eatingObject),/native eating cleanup/));
 assert.equal(environment.memory.live.size,before,'eating callback temporaries are freed after exceptions');
}finally{eating.int=priorEatingInt;environment.memory.free(eatingObjectAt);}
const status=callBotl({moduleKey:environment},layouts.botl,'environment');
assert.ok(status.u===hero,'status reads the same native hero as movement and combat');
for(const name of ['bot','do_statusline1','weapon_status','max_rank_sz'])assert.ok(environment.services[name].nativeEntry===owner.functions.get(name),name+' is connected native status execution');
const statA=status.initblstats[1],statB=status.initblstats[2];
assert.equal(Object.getOwnPropertyDescriptor(statA,'fld').get,Object.getOwnPropertyDescriptor(statB,'fld').get,'status records share their compiled field accessors');
const swordClass=status.objects[layouts.botl.TWO_HANDED_SWORD];
assert.ok(Object.hasOwn(swordClass,'oc_subtyp'),'native status fields preserve header ownership checks');assert.equal(swordClass.oc_skill,swordClass.oc_subtyp,'weapon skill alias remains connected');
const statusWeaponAt=environment.memory.calloc(1,layouts.botl.objSize),statusWeapon=status.view('obj',statusWeaponAt),statusOutput=environment.memory.calloc(1,64),weaponSlot=environment.requireGlobal('uwep'),oldWeapon=owner.nativeArena.pointer(weaponSlot),oldTwoWeapon=hero.twoweap;
try{statusWeapon.otyp=layouts.botl.TWO_HANDED_SWORD;statusWeapon.oclass=layouts.botl.WEAPON_CLASS;hero.twoweap=0;owner.nativeArena.storePointer(weaponSlot,statusWeaponAt);environment.services.weapon_status(statusOutput);assert.equal(environment.memory.readString(statusOutput),'2H-Sword','actual status rendering retains two-handed sword description');}finally{owner.nativeArena.storePointer(weaponSlot,oldWeapon);hero.twoweap=oldTwoWeapon;environment.memory.free(statusWeaponAt);environment.memory.free(statusOutput);}
const statusInt=status.int,statusMarker={nativeStatusCaller:true},liveBeforeStatus=environment.memory.live.size;
try{status.int=()=>{assert.equal(C,statusMarker);environment.transport.stackAlloc(24);throw Error('native status cleanup');};withCEnvironment(statusMarker,()=>assert.throws(()=>environment.services.get_strength_str(),/native status cleanup/));}finally{status.int=statusInt;}
assert.equal(environment.memory.live.size,liveBeforeStatus,'native status frees temporaries after throwing dependencies');
const monsterData=environment.enableMondata(layouts);
assert.ok(monsterData.context.u===hero,'monster biology shares the native hero');
for(const name of ['attacktype_fordmg','mon_hates_silver','passes_bars','Resists_Elem'])assert.ok(environment.services[name].nativeEntry===owner.functions.get(name),name+' executes native monster biology directly');
const recordSize=environment.ctypes.size('struct obj'),recordPair=environment.memory.calloc(2,recordSize),firstRecord=owner.nativeRecords.record('struct obj',recordPair);
try{assert.equal(owner.nativeRecords.record('struct obj',firstRecord),firstRecord,'a typed native argument keeps its identity');assert.notEqual(owner.nativeRecords.record('struct permonst',firstRecord),firstRecord,'a cast to another record type is still honored');firstRecord.address=recordPair+recordSize;assert.equal(owner.nativeRecords.record('struct obj',firstRecord),owner.nativeRecords.record('struct obj',recordPair+recordSize),'an altered address cannot bypass record validation');}finally{firstRecord.address=recordPair;environment.memory.free(recordPair);}
const stairs=environment.start('stairs').environment;
assert.equal(stairs.u,hero,'stairs and movement share the native hero');
for(const name of ['stairway_at','stairway_find','known_branch_stairs','On_stairs'])assert.ok(environment.services[name].nativeEntry===owner.functions.get(name),name+' is connected native stair execution');
const firstStair=stairs.gs.stairs;assert.ok(firstStair,'live level contains stair nodes');assert.equal(environment.services.stairway_at(firstStair.sx,firstStair.sy),firstStair,'movement queries return the canonical stair node');
const stairGlobal=Object.getOwnPropertyDescriptor(stairs,'gs'),stairGlobals=stairs.gs,stairMarker={nativeStairCaller:true},liveBeforeStairs=environment.memory.live.size;
try{Object.defineProperty(stairs,'gs',{configurable:true,get(){assert.equal(C,stairMarker);return stairGlobals;}});withCEnvironment(stairMarker,()=>assert.equal(environment.services.stairway_at(firstStair.sx,firstStair.sy),firstStair));
 Object.defineProperty(stairs,'gs',{configurable:true,get(){assert.equal(C,stairMarker);environment.transport.stackAlloc(24);throw Error('native stairs cleanup');}});withCEnvironment(stairMarker,()=>assert.throws(()=>environment.services.stairway_at(1,1),/native stairs cleanup/));
}finally{Object.defineProperty(stairs,'gs',stairGlobal);}
assert.equal(environment.memory.live.size,liveBeforeStairs,'native stairs frees callback temporaries after exceptions');
const pets=environment.enableDogmove(layouts),attacks=environment.enableMhitu(layouts);
assert.equal(pets.context.u,hero);assert.equal(attacks.context.u,hero);
const combat=environment.enableMhitm(layouts);assert.equal(combat.context.u,hero);assert.equal(combat.context.levl[hero.ux][hero.uy],pets.context.levl[hero.ux][hero.uy],'combat and pets share canonical map cells across their array interfaces');
assert.ok(combat.services.healmon===owner.functions.get('healmon'),'combat calls native healing directly');
for(const name of ['mattackm','fightm','mdisplacem','sleep_monst'])assert.ok(environment.services[name].nativeEntry===owner.functions.get(name),name+' is published directly');
const combatActor=[...owner.records].find(([key])=>key.startsWith('struct monst:'))?.[1];assert.ok(combatActor);assert.equal(combat.context.monster(combatActor.address),combatActor);
assert.equal(combat.context.permonst(combatActor.data.address),combatActor.data);
const allActors=[...owner.records].filter(([key])=>key.startsWith('struct monst:')).map(([,value])=>value);assert.ok(allActors.length>1);
for(const field of ['mhp','mx','mcan']){const first=Object.getOwnPropertyDescriptor(allActors[0],field).get;assert.ok(allActors.every(actor=>Object.getOwnPropertyDescriptor(actor,field).get===first),'live monsters share '+field+' accessors');}

const priorKilled=owner.functions.get('monkilled'),stringMarker={nativeStringCaller:true};let stringChecks=0;
const killedProbe=(actor,why,how)=>{assert.ok(actor===combatActor);assert.ok(why,'an empty C string remains a non-null pointer');assert.equal(environment.memory.readString(why),'');assert.equal(how,7);assert.equal(C,stringMarker);stringChecks++;};killedProbe.nativeState=owner;
try{owner.functions.set('monkilled',killedProbe);withCEnvironment(stringMarker,()=>combat.services.monkilled(combatActor,'',7));assert.equal(stringChecks,1);}
finally{owner.functions.set('monkilled',priorKilled);}
const combatScopeCount=environment.memory.live.size,priorDistance=combat.context.mdistu;
try{combat.context.mdistu=()=>{environment.transport.stackAlloc(16);throw Error('native combat cleanup');};withCEnvironment(stringMarker,()=>assert.throws(()=>combat.call('noises',combatActor,0),/native combat cleanup/));}
finally{combat.context.mdistu=priorDistance;}
assert.equal(environment.memory.live.size,combatScopeCount);assert.equal(owner.depth,0);
assert.equal(pets.services.mfndpos,owner.functions.get('mfndpos'),'pet movement calls native candidate search directly');
const candidateAt=environment.memory.calloc(1,environment.ctypes.size('struct mfndposdata'));
try{const candidates=pets.context.view('mfndposdata',candidateAt);assert.equal(candidates.info.length,9);assert.equal(candidates.poss.length,9);}
finally{environment.memory.free(candidateAt);}
const petMarker={nativePetCaller:true};
withCEnvironment(petMarker,()=>{
 let distance=0;pets.context.do_clear_area(hero.ux,hero.uy,1,pets.native.wantdoor,{reference:true,type:'int',get:()=>distance,set:v=>{distance=v;}});
 assert.equal(distance,0);assert.equal(C,petMarker,'native search callbacks retain caller context');
 const object=[...owner.records].find(([key])=>key.startsWith('struct obj:'))?.[1];assert.ok(object);
 const previous=attacks.context.mon_currwep;
 try{attacks.context.mon_currwep=object;assert.equal(attacks.context.mon_currwep,object);}
 finally{attacks.context.mon_currwep=previous;}
 assert.equal(C,petMarker);
});
assert.equal(environment.transport.scoped(()=>hero),hero,'canonical records remain synchronous values across legacy scopes');
assert.equal(hero.table,undefined,'legacy table probes observe ordinary missing JS properties on complete records');
assert.equal(hero.then,undefined,'complete records are not promises');
// A complete native record has no legacy guard to toggle. Exercise a partial
// HACK projection with its own module and storage, leaving the live hero intact.
{
    const heap=new Uint8Array(65536);
    const hack=createHackEnvironment({moduleKey:{},heap:()=>heap,inRoomsBuffer:()=>32},layouts.hack);
    const partial=hack.view('you',128);
    assert.throws(()=>partial.table,/Unknown HACK record field you\.table/);
    assert.throws(()=>{partial.table=1;},/Unknown HACK record field you\.table/);
}
const turn=environment.state('game-startup-context');
const savedNativeTurn=turn.nativeTurn,dispatchMarker={nativeLinkerCaller:true};
turn.nativeTurn=fn=>{assert.equal(C,dispatchMarker,'published native calls do not switch the caller environment');return savedNativeTurn(fn);};
try{withCEnvironment(dispatchMarker,()=>{
 assert.equal(environment.services.timet_delta(10n,4n),6n);
 assert.equal(environment.resolve('timet_to_seconds')(10n),10n);
 assert.equal(environment.call('game-startup','timet_delta',10n,4n),6n);
});}finally{turn.nativeTurn=savedNativeTurn;}
assert.equal(environment.services.m_move.nativeEntry,owner.functions.get('m_move'));
for(const name of ['domove','lookaround','test_move','money_cnt'])assert.ok(environment.services[name].nativeEntry===owner.functions.get(name),name+' is published as direct native movement');
const movementMarker={nativeMovementCaller:true},priorStackSave=environment.transport.stackSave;let movementStackChecks=0;
try{environment.transport.stackSave=()=>{assert.equal(C,movementMarker,'published native movement retains the caller environment');movementStackChecks++;return priorStackSave();};withCEnvironment(movementMarker,()=>assert.equal(environment.services.money_cnt(0),0n));assert.ok(movementStackChecks>0);}
finally{environment.transport.stackSave=priorStackSave;}

assert.equal(environment.services.movemon.nativeEntry,owner.functions.get('movemon'));
assert.equal(turn.u,hero,'turn loop consumes the canonical hero');
assert.equal(turn.movemon,lifecycle.context.nativeLifecycle.movemon,'turn dependencies call the native engine directly');
assert.equal(environment.services.moveloop_core.nativeEntry,owner.functions.get('moveloop_core'));
assert.equal(turn.u.uprops[1],owner.records.get('struct prop:'+turn.u.uprops[1].address));
const temporaryCount=environment.memory.live.size,scopeMarker={nativeTurnCaller:true};
withCEnvironment(scopeMarker,()=>{
 assert.throws(()=>turn.nativeTurn(()=>{assert.equal(C,scopeMarker,'native turn scopes do not switch the C environment');assert.equal(owner.depth,1);environment.transport.stackAlloc(32);throw Error('native turn cleanup');}),/native turn cleanup/);
 assert.equal(C,scopeMarker);
});
assert.equal(owner.depth,0);assert.equal(environment.memory.live.size,temporaryCount,'a completed or throwing turn frees its temporaries');
assert.equal(lifecycle.context.u,hero,'hero has one identity across native providers');
assert.equal(vision.u,hero,'visibility consumes the canonical hero');
assert.equal(vision.levl[hero.ux][hero.uy],lifecycle.context.levl[hero.ux][hero.uy],'visibility and movement use the same map cell');
const marker={nativeVisibilityCaller:true};
withCEnvironment(marker,()=>{owner.functions.get('get_viz_clear')(1,1);assert.equal(C,marker,'native visibility retains caller context');});
for(const provider of owner.providers){const read=provider.get('struct you');if(read)assert.equal(read(hero.address),hero);}
const recalc=vision.gv.vision_full_recalc;
owner.enter();
assert.equal(lifecycle.context.gv.vision_full_recalc,recalc);
vision.gv.vision_full_recalc=recalc?0:1;
assert.equal(lifecycle.context.gv.vision_full_recalc,recalc?0:1,'different global projections observe a native visibility write immediately');
lifecycle.context.gv.vision_full_recalc=recalc;
assert.equal(vision.gv.vision_full_recalc,recalc,'visibility sees a pending write through another native projection');
owner.leave();
let monsters=0;
for(const[key,monster]of owner.records){
 if(!key.startsWith('struct monst:'))continue;
 assert.equal(lifecycle.context.monster(monster.address),monster,'lifecycle keeps the shared identity');
 assert.equal(vision.view('monst',monster.address),monster,'visibility keeps the canonical monster');
 for(const provider of owner.providers){const read=provider.get('struct monst');if(read)assert.equal(read(monster.address),monster,'movement and lifecycle retain the same object');}
 // Includes retained dead/freed records: live fields must still read their byte
 // backing outside native execution, matching the established view contract.
 const hp=environment.memory.view.getInt32(Number(monster.address)+layouts.mon.mon_mhp,true);
 assert.equal(monster.mhp,hp);monsters++;
}
assert.ok(monsters>0);assert.ok(owner.nativeArena||owner.hits>0);

const artifacts=environment.start('artifact-properties').environment;
assert.equal(artifacts.u,hero,'artifact combat consumes the canonical native hero');
assert.equal(artifacts.gy.youmonst,owner.nativeRecords.record('struct monst',environment.requireGlobal('gy')+environment.ctypes.record('struct instance_globals_y').fields.youmonst.offset),'artifact combat shares the hero monster record');
const artifactItem=[...owner.records].find(([key])=>key.startsWith('struct obj:'))?.[1];assert.ok(artifactItem);
assert.equal(artifacts.view('obj',artifactItem),artifactItem,'artifact inventory shares canonical item identity');
for(const name of ['is_art','artifact_hit','spec_dbon','touch_artifact','retouch_object','mkot_trap_warn'])assert.ok(environment.services[name].nativeEntry===owner.functions.get(name),name+' connects native artifact execution');
assert.equal(Object.keys(artifacts.nativeNamespace).length,77,'all artifact source exports are bound');
const fireProp=hero.uprops[layouts.artifact.FIRE_RES],firePointer=artifacts.fieldPointer(fireProp,'extrinsic');
assert.equal(firePointer.address,hero.address+environment.ctypes.record('struct you').fields.uprops.offset+layouts.artifact.FIRE_RES*environment.ctypes.size('struct prop')+environment.ctypes.record('struct prop').fields.extrinsic.offset,'field pointers resolve canonical nested records without a descriptor wrapper');
const artifactMarker={nativeArtifactCaller:true},artifactView=artifacts.view,liveBeforeArtifact=environment.memory.live.size;
try{artifacts.view=(kind,value)=>{assert.equal(C,artifactMarker);return artifactView(kind,value);};withCEnvironment(artifactMarker,()=>assert.equal(environment.services.is_art(artifactItem,artifactItem.oartifact),1));
 artifacts.view=()=>{assert.equal(C,artifactMarker);environment.transport.stackAlloc(24);throw Error('native artifact cleanup');};withCEnvironment(artifactMarker,()=>assert.throws(()=>environment.services.is_art(artifactItem,0),/native artifact cleanup/));
}finally{artifacts.view=artifactView;}
assert.equal(environment.memory.live.size,liveBeforeArtifact,'native artifact callback exceptions restore the C stack');


const mainCombat=environment.enableUhitm(layouts),combatContext=mainCombat.context;
assert.equal(combatContext.u,hero,'main combat consumes the canonical hero');
assert.equal(combatContext.record('struct obj',artifactItem),artifactItem,'main combat shares artifact item identity');
assert.equal(combatContext.gy.youmonst,artifacts.gy.youmonst,'main combat and artifact damage share the hero monster');
assert.equal(Object.keys(combatContext.nativeNamespace).length,102,'all combat source bodies are bound');
for(const name of ['do_attack','shade_miss','mhitm_adtyping','mhitm_knockback'])assert.ok(environment.services[name].nativeEntry===owner.functions.get(name),name+' connects direct native combat');
assert.equal(combatContext.record('struct attack',combatContext.gy.youmonst.data.mattk),combatContext.gy.youmonst.data.mattk[0],'native attack arrays decay to the canonical first attack record');
const savedCombatStack=environment.transport.stackSave(),combatLive=environment.memory.live.size;
try{const ordinary=combatContext.localScalar('int',-1);assert.equal(ordinary.value,-1);assert.equal(environment.memory.live.size,combatLive,'ordinary combat scalar references allocate no C bytes');ordinary.value=2147483648;assert.equal(ordinary.value,-2147483648);
 const buffer=combatContext.localRecord('struct _hitmon_data').saved_oname;assert.equal(buffer+3,buffer.address+3,'char arrays expose addresses only for explicit pointer arithmetic');combatContext.byte(buffer+3).value=65;assert.equal(buffer[3],65,'byte addressing preserves native char-buffer aliases');
}finally{environment.transport.stackRestore(savedCombatStack);}
assert.equal(environment.memory.live.size,combatLive,'combat local verification restores temporary records');
const combatRecord=combatContext.record,combatMarker={nativeCombatCaller:true};
try{combatContext.record=(type,value)=>{assert.equal(C,combatMarker);return combatRecord(type,value);};withCEnvironment(combatMarker,()=>environment.services.m_is_steadfast(combatContext.gy.youmonst));
 combatContext.record=()=>{assert.equal(C,combatMarker);environment.transport.stackAlloc(24);throw Error('native combat cleanup');};withCEnvironment(combatMarker,()=>assert.throws(()=>environment.services.do_attack(combatContext.gy.youmonst),/native combat cleanup/));
}finally{combatContext.record=combatRecord;}
assert.equal(environment.memory.live.size,combatLive,'combat entry exceptions restore temporary C bytes');

const nativeSelection=connectNativeMakemon(environment,'monster-selection',[]),nativeCreation=connectNativeMakemon(environment,'monster-creation',[]);
assert.equal(Object.keys(nativeSelection.namespace).length,42,'selection binds all 41 source routines and the original symbol table');
assert.equal(Object.keys(nativeCreation.namespace).length,42,'creation binds the complete source policy');
const selectionEnvironment=environment.start('monster-selection').environment,creationEnvironment=environment.start('monster-creation').environment;
assert.equal(selectionEnvironment.u,hero,'species selection shares the canonical hero');assert.equal(creationEnvironment.u,hero,'creation shares the canonical hero');
assert.equal(creationEnvironment.mons[0],selectionEnvironment.mons[0],'selection and creation share species identity');
for(const group of ['monster-selection','monster-creation'])for(const name of Object.keys(environment.start(group).namespace))assert.ok(environment.services[name].nativeEntry===owner.functions.get(name),group+'.'+name+' has direct native execution');
assert.equal(environment.services.makemon_rnd_goodpos.nativeEntry,owner.functions.get('makemon_rnd_goodpos'),'late-added random positions retain native dispatch');
const sourceElemental=nativeSelection.namespace.is_home_elemental,selectionMarker={nativeSelectionCaller:true},liveBeforeSelection=environment.memory.live.size;
try{nativeSelection.namespace.is_home_elemental=()=>{assert.equal(C,selectionMarker);return 0;};withCEnvironment(selectionMarker,()=>assert.equal(environment.services.is_home_elemental(selectionEnvironment.mons[0]),0));
 nativeSelection.namespace.is_home_elemental=()=>{assert.equal(C,selectionMarker);environment.transport.stackAlloc(24);throw Error('native selection cleanup');};withCEnvironment(selectionMarker,()=>assert.throws(()=>environment.services.is_home_elemental(selectionEnvironment.mons[0]),/native selection cleanup/));
}finally{nativeSelection.namespace.is_home_elemental=sourceElemental;}
assert.equal(environment.memory.live.size,liveBeforeSelection,'selection callback exceptions restore temporary C bytes');

const utility=environment.start('hacklib').environment;
assert.equal(Object.keys(utility.nativeNamespace).length,51,'all 50 utility bodies and the data-model table are bound');
for(const name of ['digit','eos','highc','strcasecpy','strncmpi','strNsubst','nh_snprintf'])assert.equal(environment.start('hacklib').namespace[name],owner.functions.get(name),name+' has direct native utility execution');
assert.equal(utility.HEAP8,owner.nativeArena.Int8,'byte scans reuse the native signed arena view');
const previousUtilityView=utility.HEAP8;environment.memory.grow(environment.memory.buffer.byteLength+1);assert.notEqual(utility.HEAP8,previousUtilityView);assert.equal(utility.HEAP8,owner.nativeArena.Int8,'byte view follows actual memory growth');
assert.equal(utility.ptrAdd(1024,-3),1021);assert.equal(utility.ptrAdd(0,-1),(1n<<64n)-1n,'opaque wrapping pointers retain C64 semantics');
assert.equal(utility.char(255),-1);assert.equal(utility.char(255n),-1);assert.equal(utility.coordxy(65536),0);
const utilityMarker={nativeUtilityCaller:true},utilityLoad=utility.loadChar,liveBeforeUtility=environment.memory.live.size;
try{utility.loadChar=()=>{assert.equal(C,utilityMarker);environment.transport.stackAlloc(24);throw Error('native utility cleanup');};withCEnvironment(utilityMarker,()=>assert.throws(()=>environment.services.eos(1024),/native utility cleanup/));
}finally{utility.loadChar=utilityLoad;}
assert.equal(environment.memory.live.size,liveBeforeUtility,'utility exceptions restore temporary C bytes');

const ttyPacket=environment.start('wintty').environment,ttyContext=ttyPacket.nativeContext;
assert.ok(ttyContext.nativeNamespace,'actual window owner holds the native TTY context');
for(const name of ['tty_nhgetch','tty_curs','tty_print_glyph','tty_putstr'])assert.equal(environment.services[name].nativeEntry,owner.functions.get(name),name+' connects native TTY execution');
assert.equal(environment.services.teleport_getch.nativeEntry,owner.functions.get('teleport_getch'),'host key input has direct native dispatch');
const displayAt=owner.nativeArena.pointer(environment.requireGlobal('ttyDisplay'));
assert.equal(ttyContext.deref(displayAt,'struct DisplayDesc'),owner.nativeRecords.record('struct DisplayDesc',displayAt),'terminal rendering uses the canonical display record');
const ttyFlags=ttyContext.deref(environment.requireGlobal('iflags'),'struct instance_flags');
for(const [alias,field]of Object.entries({eight_bit_tty:'wc_eight_bit_input',use_color:'wc_color',hilite_pet:'wc_hilite_pet',use_inverse:'wc_inverse'}))assert.equal(ttyFlags[alias],ttyFlags[field],'native TTY alias '+alias);
const ttyEvent=ttyContext.nativeNamespace.tty_get_nh_event,ttyMarker={nativeTtyCaller:true},liveBeforeTty=environment.memory.live.size;
try{ttyContext.nativeNamespace.tty_get_nh_event=()=>{assert.equal(C,ttyMarker);environment.transport.stackAlloc(24);throw Error('native TTY cleanup');};withCEnvironment(ttyMarker,()=>assert.throws(()=>environment.services.tty_get_nh_event(),/native TTY cleanup/));
}finally{ttyContext.nativeNamespace.tty_get_nh_event=ttyEvent;}
assert.equal(environment.memory.live.size,liveBeforeTty,'TTY entry exceptions restore temporary C bytes');
const monsterNaming=enableDoName(environment,layouts),monsterNamingContext=monsterNaming.context;
assert.equal(Object.keys(monsterNamingContext.nativeNamespace).filter(k=>typeof monsterNamingContext.nativeNamespace[k]==='function').length,55,'all monster naming bodies are connected');
assert.equal(monsterNamingContext.u,hero,'monster naming shares the hero');
assert.equal(monsterNamingContext.genders.length,4,'native naming includes the hallucination group row');assert.equal(environment.memory.readString(monsterNamingContext.genders[3].he),'they');assert.equal(environment.memory.readString(monsterNamingContext.genders[3].him),'them');
assert.equal(monsterNamingContext.gy.youmonst,owner.nativeRecords.record('struct monst',environment.requireGlobal('gy')+environment.ctypes.record('struct instance_globals_y').fields.youmonst.offset),'monster naming shares youmonst');
for(const name of ['Monnam','mon_nam','mon_nam_too','x_monnam','docallcmd','oname'])assert.equal(environment.services[name].nativeEntry,owner.functions.get(name),name+' dispatches to native naming');
const originalMonsterNamer=monsterNamingContext.nativeNamespace.mon_nam,monsterNamingMarker={nativeMonsterNamingCaller:true},liveBeforeMonsterNaming=environment.memory.live.size;
try{monsterNamingContext.nativeNamespace.mon_nam=mon=>{assert.equal(C,monsterNamingMarker);assert.equal(mon,monsterNamingContext.gy.youmonst);return monsterNamingContext.bufs[0];};withCEnvironment(monsterNamingMarker,()=>environment.services.mon_nam(monsterNamingContext.gy.youmonst));
 monsterNamingContext.nativeNamespace.mon_nam=()=>{assert.equal(C,monsterNamingMarker);environment.transport.stackAlloc(24);throw Error('native monster naming cleanup');};withCEnvironment(monsterNamingMarker,()=>assert.throws(()=>environment.services.mon_nam(monsterNamingContext.gy.youmonst),/native monster naming cleanup/));
}finally{monsterNamingContext.nativeNamespace.mon_nam=originalMonsterNamer;}
assert.equal(environment.memory.live.size,liveBeforeMonsterNaming,'monster naming exceptions restore temporary bytes');

console.log(JSON.stringify({passed:true,monsters,nativeFunctions:owner.functions.size,nativeFields:owner.fields,nativeStorage:owner.nativeArena?'typed-arrays':'cached-fields',cachedReads:owner.hits,legacyBoundaries:owner.boundaries,moves:result.state.moves}));
