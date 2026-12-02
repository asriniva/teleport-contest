import { createNativeRecordViews } from './native/record-views.js';
import { enums, enumIndex, enumKey, gameGlobals } from './livesnap-state.js';

const losses = ['none', 'other', 'dropped', 'stolen', 'destroyed'];
const speeds = ['normal', 'slowed', 'fast'];
const genders = ['unspecified', 'female', 'male', 'neuter'];
const equipmentSlots = {
    primaryWeapon:'uwep', secondaryWeapon:'uswapwep', quiver:'uquiver', armor:'uarm', cloak:'uarmc',
    helmet:'uarmh', shield:'uarms', gloves:'uarmg', boots:'uarmf', shirt:'uarmu', amulet:'uamul',
    leftRing:'uleft', rightRing:'uright', facewear:'ublindf', skin:'uskin'
};
const objectBools = {blessed:'blessed', cursed:'cursed', knownExact:'known', knownDescription:'dknown',
    knownBuc:'bknown', knownErosionProof:'rknown', knownContents:'cknown', knownLock:'lknown', knownTrap:'tknown',
    unpaid:'unpaid', noCharge:'no_charge', lit:'lamplit', greased:'greased', globby:'globby',
    pickedUpPreviously:'pickup_prev', ghostly:'ghostly'};
const monBools = {female:'female', invisible:'minvis', invisibilityBlocked:'invis_blkd', intrinsicallyInvisible:'perminvis',
    cancelled:'mcan', buried:'mburied', undetected:'mundetected', canSee:'mcansee', revived:'mrevived', cloned:'mcloned',
    vengeful:'mavenge', fleeing:'mflee', sleeping:'msleeping', stunned:'mstun', canMove:'mcanmove', confused:'mconf',
    peaceful:'mpeaceful', trapped:'mtrapped', leashed:'mleashed', shopkeeper:'isshk', minion:'isminion',
    vaultGuard:'isgd', priest:'ispriest', wizard:'iswiz', temporarilyLit:'mtemplit', everSeen:'meverseen',
    currentlySpotted:'mspotted', wandExperienced:'mwandexp', generatedWithLevel:'mgenmklev'};
const monInts = {hitPoints:'mhp', maximumHitPoints:'mhpmax', level:'m_lev', alignmentValue:'malign',
    movement:'movement', specialCooldown:'mspec_used', eatingTurns:'meating', tameness:'mtame',
    fleeTurns:'mfleetim', blindTurns:'mblinded', frozenTurns:'mfrozen'};
const monLongs = {lastMove:'mlstmv', strategy:'mstrategy', trapKnowledge:'mtrapseen', intrinsicResistances:'mintrinsics',
    extrinsicResistances:'mextrinsics', observedHeroResistances:'seen_resistance', wornMask:'misc_worn_check'};
const petInts = {abuse:'abuse', apport:'apport', lastDropDistance:'dropdist', maximumHpPenalty:'mhpmax_penalty', revivals:'revivals'};
const petLongs = {hungryAtMove:'hungrytime', lastDropMove:'droptime', lastWhistleMove:'whistletime'};
const objInts = {weight:'owt', nutritionRemaining:'oeaten', timersAttached:'timed'};
const objLongs = {quantity:'quan', age:'age', wornMask:'owornmask'};
const conditionInts = {primaryDamage:'oeroded', secondaryDamage:'oeroded2', rechargeCount:'recharged'};
const where = ['free','floor','contained','hero-inventory','monster-inventory','migrating','buried','shop-bill',null,'deleted'];
const equipmentRef = id => ({ $ref: '#/entities/objects/' + id });
const objId = node => 'object:' + node.o_id;
const monId = node => 'monster:' + node.m_id;
function numericId(id, prefix) {
    if (!new RegExp('^' + prefix + ':[1-9][0-9]*$').test(id)) throw Error('Invalid Livesnap entity ID ' + id);
    const number = Number(id.slice(prefix.length + 1));
    if (!Number.isSafeInteger(number) || number > 0xffffffff) throw Error('Out-of-range entity ID ' + id);
    return number;
}
function transfer(c, record, fields, writing, mode) {
    for (const [key, field] of Object.entries(fields)) {
        if (!(field in c)) throw Error('Unmapped native entity field ' + field);
        if (writing) {
            const value = record[key] ?? 0;
            c[field] = typeof c[field] === 'bigint' ? BigInt(value) : Number(value);
        } else if (mode === 'bool') {
            if (c[field]) record[key] = true;
        } else record[key] = mode === 'long' ? String(c[field]) : Number(c[field]);
    }
}
function label(labels, value) {
    if (labels[value] == null) throw Error('Unsupported native entity value ' + value);
    return labels[value];
}
function index(labels, value) {
    const i = labels.indexOf(value);
    if (i < 0) throw Error('Unsupported Livesnap entity value ' + value);
    return i;
}
function unsupported(name) { throw Error('Unsupported Livesnap ' + name); }
function objectState(c, row, placement, writing) {
    const def = writing ? enums.object.find(obj => obj.key === row.type) : enums.object.find(obj => obj.cIndex === c.otyp);
    if (!def) unsupported('object type');
    if (writing) {
        c.otyp = def.cIndex;
        c.oclass = enumIndex('objectClass', def.class);
        c.where = index(where, placement.kind);
        c.o_id = numericId(row.id, 'object');
        c.invlet = row.inventoryLetter.charCodeAt(0) || 0;
        c.how_lost = index(losses, row.lossReason);
        c.oartifact = row.artifact ? enumIndex('artifact',row.artifact) : 0;
        [c.ox,c.oy] = row.position ?? [0,0];
        if (row.propertiesMask !== '0' || row.nameSource !== 'none' || Object.keys(row.extra).length) unsupported('object properties/name/extra');
    } else {
        Object.assign(row,{id:objId(c), type:def.key, placement, inventoryLetter:c.invlet ? String.fromCharCode(c.invlet & 255) : '',
            lossReason:label(losses,c.how_lost), nameSource:'none', propertiesMask:'0', condition:{}, extra:{}});
        if (placement.kind === 'floor' || placement.kind === 'buried') row.position = [c.ox,c.oy];
        if (c.oartifact) row.artifact = enumKey('artifact',c.oartifact);
        if (c.oextra) unsupported('object extra');
    }
    transfer(c,row,objectBools,writing,'bool'); transfer(c,row,objInts,writing); transfer(c,row,objLongs,writing,'long');
    transfer(c,row.condition,conditionInts,writing);
    transfer(c,row.condition,{damageProof:'oerodeproof',locked:'olocked',broken:'obroken',hazardActive:'otrapped'},writing,'bool');
    const kind = def.stateKind;
    if (kind === 'enchantment' || kind === 'charges') {
        if (writing) c.spe = row[kind] ?? 0; else if (c.spe) row[kind] = c.spe;
    } else if (['corpse','statue','figurine','egg'].includes(kind)) {
        if (writing) c.corpsenm = row.species ? enumIndex('monster',row.species) : -1;
        else if (c.corpsenm >= 0) row.species = enumKey('monster',c.corpsenm);
        if (kind === 'egg') {
            if (writing) c.spe = row.laidByHero ? 1 : row.royalJellyUpgraded ? 2 : 0;
            else if (c.spe) row[c.spe === 1 ? 'laidByHero' : 'royalJellyUpgraded'] = true;
        } else if (writing) c.spe = index(genders,row.gender ?? 'unspecified') + (row.historic ? 4 : 0);
        else {
            if (c.spe & 3) row.gender = genders[c.spe & 3];
            if (kind === 'statue' && c.spe & 4) row.historic = true;
        }
        if (!writing && kind === 'corpse' && c.recharged) row.condition.onIce = true;
    } else if (kind === 'potion origin') {
        if (writing) c.corpsenm = Number(!!row.fromSink);
        else if (c.corpsenm === 1) row.fromSink = true;
    } else if (kind !== 'none') unsupported('object state ' + kind);
    if (writing) {
        const residue = row.unmodeledState ?? {};
        for (const key of Object.keys(residue)) {
            if (!['spe','otrapped','obroken','olocked','bypass','usecount','corpsenm'].includes(key)) unsupported('object residue ' + key);
            c[key] = residue[key];
        }
    }
}
function petState(c, row, writing, parent) {
    transfer(c,row,petInts,writing); transfer(c,row,petLongs,writing,'long');
    if (writing) {
        if (row.parentMonster !== parent) throw Error('Mismatched pet owner');
        c.parentmid = numericId(parent,'monster');
        [c.ogoal.x,c.ogoal.y] = row.previousGoal;
        c.killed_by_u = Number(!!row.killedByHero);
    } else {
        row.parentMonster = parent;
        row.previousGoal = [c.ogoal.x,c.ogoal.y];
        if (c.killed_by_u) row.killedByHero = true;
    }
}
function monsterState(env, c, row, writing) {
    const views = createNativeRecordViews(env);
    function allocate(type) {
        return views.record(type, env.memory.calloc(1,env.ctypes.size(type)));
    }
    if (writing) {
        c.m_id = numericId(row.id,'monster');
        c.mnum = enumIndex('monster',row.species);
        c.data = env.requireGlobal('mons') + c.mnum * env.ctypes.size('struct permonst');
        c.cham = row.originalShapechangerSpecies ? enumIndex('monster',row.originalShapechangerSpecies) : -1;
        c.mspeed = index(speeds,row.speed); c.permspeed = index(speeds,row.intrinsicSpeed);
        c.weapon_check = enumIndex('weaponCheck',row.weaponPreference);
        if (row.placement !== 'floor' || row.appearance.kind !== 'self' || row.wormState.kind !== 'none' ||
            Object.keys(row.transitState).length) unsupported('monster placement, appearance or transit');
        [c.mx,c.my] = row.position; [c.mux,c.muy] = row.believedHeroPosition;
        [c.mgoal.x,c.mgoal.y] = row.goal;
        row.track.forEach(([x,y],i) => { c.mtrack[i].x = x; c.mtrack[i].y = y; });
        if (Object.keys(row.extra).some(k => k !== 'pet')) unsupported('monster extra');
        if (row.extra.pet) {
            c.mextra = allocate('struct mextra');
            c.mextra.edog = allocate('struct edog');
            petState(c.mextra.edog,row.extra.pet,true,row.id);
        }
    } else {
        if (c.m_ap_type || c.wormno || c.mstate) unsupported('monster appearance, worm or transit state');
        Object.assign(row,{id:monId(c), species:enumKey('monster',c.mnum), placement:'floor', position:[c.mx,c.my],
            believedHeroPosition:[c.mux,c.muy], goal:[c.mgoal.x,c.mgoal.y], track:Array.from({length:4},(_,i)=>[c.mtrack[i].x,c.mtrack[i].y]),
            speed:label(speeds,c.mspeed), intrinsicSpeed:label(speeds,c.permspeed), weaponPreference:enumKey('weaponCheck',c.weapon_check),
            appearance:{kind:'self',value:null}, wormState:{kind:'none'}, transitState:{}, statuses:{}, extra:{}});
        if (c.cham >= 0) row.originalShapechangerSpecies = enumKey('monster',c.cham);
        if (c.mextra) {
            if (['mgivenname','egd','epri','eshk','emin','ebones'].some(k => c.mextra[k])) unsupported('monster extra');
            if (c.mextra.edog) { row.extra.pet = {}; petState(c.mextra.edog,row.extra.pet,false,row.id); }
        }
    }
    transfer(c,row,monInts,writing); transfer(c,row,monLongs,writing,'long'); transfer(c,row.statuses,monBools,writing,'bool');
}

function chain(head, link) {
    const nodes = [], seen = new Set();
    for (let node=head; node; node=link(node)) {
        const address = Number(node);
        if (seen.has(address)) throw Error('Cycle in native entity list');
        seen.add(address);
        nodes.push(node);
    }
    return nodes;
}
export function readEntities(env, levelId, {levelOnly=false}={}) {
    const globals = gameGlobals(env), views = createNativeRecordViews(env);
    const level = globals('svl').level, globalEntities = {}, levelEntities = {}, equipment = {};
    const globalOrdering = {}, levelOrdering = {};
    const seenObjects = new Set();
    function objects(head, placement, entities) {
        const nodes = chain(head, o=>o.nobj);
        for (const obj of nodes) {
            const id = objId(obj), row = {};
            if (seenObjects.has(id)) throw Error('Duplicate native object ' + id);
            seenObjects.add(id);
            (entities.objects ??= {})[id] = row;
            objectState(obj,row,placement,false);
            if (obj.cobj) row.contents = objects(obj.cobj,{kind:'contained',container:equipmentRef(id)},entities);
        }
        return nodes.map(objId);
    }
    const inventory = levelOnly ? [] : objects(globals('gi').invent,{kind:'hero-inventory'},globalEntities);
    for (const [slot,name] of levelOnly ? [] : Object.entries(equipmentSlots)) {
        const addr = env.transport.pointer(env.requireGlobal(name));
        if (addr) equipment[slot] = equipmentRef(objId(views.record('struct obj',addr)));
    }
    if (!levelOnly && globals('gu').unweapon) equipment.showBashingReminder = true;
    for (const [list, head, kind] of [['floorObjects',level.objlist,'floor'],['buriedObjects',level.buriedobjlist,'buried']]) {
        if (head) levelOrdering[list] = objects(head,{kind,level:levelId},levelEntities);
    }
    const mons = chain(level.monlist,m=>m.nmon);
    for (const mon of mons) {
        const row = {};
        monsterState(env,mon,row,false);
        (levelEntities.monsters ??= {})[row.id] = row;
        if (mon.minvent) row.inventory = objects(mon.minvent,{kind:'monster-inventory',monster:{$ref:'#/entities/monsters/'+row.id}},levelEntities);
        if (mon.mw) row.wielded = equipmentRef(objId(mon.mw));
    }
    if (mons.length) levelOrdering.monsters = mons.map(monId);
    for (let y=0;y<21;y++) for (let x=0;x<80;x++) {
        const head = level.objects[x][y];
        if (head) (levelOrdering.piles ??= []).push({at:[x,y],objects:chain(head,o=>o.v.v_nexthere).map(objId)});
    }
    if (!levelOnly && (globals('gm').migrating_mons || globals('gm').migrating_objs || globals('gm').mydogs || globals('gb').billobjs))
        unsupported('migrating or bill chains');
    return {inventory,equipment,globalEntities,globalOrdering,levelEntities,levelOrdering};
}

export function writeEntities(env, global, levelPart) {
    const globals = gameGlobals(env), views = createNativeRecordViews(env), level = globals('svl').level;
    const monsters = new Map(), objects = new Map(), owner = new Map();
    function make(type) { return views.record(type,env.memory.calloc(1,env.ctypes.size(type))); }
    for (const part of [global,levelPart]) {
        for (const [id,row] of Object.entries(part.entities?.objects ?? {})) {
            if (row.id !== id || objects.has(id)) throw Error('Invalid object identity ' + id);
            const obj = make('struct obj');
            objectState(obj,row,row.placement,true);
            objects.set(id,obj); owner.set(id, part);
        }
        for (const [id,row] of Object.entries(part.entities?.monsters ?? {})) {
            if (row.id !== id || monsters.has(id)) throw Error('Invalid monster identity ' + id);
            const mon = make('struct monst');
            monsterState(env,mon,row,true); monsters.set(id,mon);
        }
    }
    function lookup(registry,id) {
        if (!registry.has(id)) throw Error('Dangling Livesnap entity ' + id);
        return registry.get(id);
    }
    const ordered = new Set();
    function link(ids, registry, next, accept) {
        let head = 0;
        for (const id of (ids ?? []).toReversed()) {
            const node = lookup(registry,id);
            if (ordered.has(id)) throw Error('Competing Livesnap entity owners for ' + id);
            ordered.add(id); accept?.(node,id);
            node[next] = head; head = node;
        }
        return head;
    }
    function objectChain(ids,placement, expectedPart, parent, parentId) {
        return link(ids,objects,'nobj',(obj,id) => {
            const part = owner.get(id), saved = part.entities.objects[id].placement;
            if (saved.kind !== placement || part !== expectedPart) throw Error('Inconsistent placement for ' + id);
            if (placement === 'contained' || placement === 'monster-inventory') {
                const container = placement === 'contained';
                const ref = container ? saved.container : saved.monster;
                if (ref?.$ref !== '#/entities/'+(container?'objects/':'monsters/')+parentId)
                    throw Error('Incorrect owner reference for ' + id);
                obj.v[container?'v_ocontainer':'v_ocarry'] = parent;
            }
        });
    }
    globals('gi').invent = objectChain(global.hero.inventory,'hero-inventory',global);
    for (const part of [global,levelPart]) for (const row of Object.values(part.entities.objects ?? {}))
        lookup(objects,row.id).cobj = objectChain(row.contents,'contained',part,objects.get(row.id),row.id);
    level.objlist = objectChain(levelPart.ordering.floorObjects,'floor',levelPart);
    level.buriedobjlist = objectChain(levelPart.ordering.buriedObjects,'buried',levelPart);
    level.monlist = link(levelPart.ordering.monsters,monsters,'nmon',(mon,id) => {
        const row = levelPart.entities.monsters[id];
        if (!row) throw Error('Invalid level monster ' + id);
        mon.minvent = objectChain(row.inventory,'monster-inventory',levelPart,mon,id);
        if (row.wielded) mon.mw = lookup(objects,row.wielded.$ref.split('/').pop());
        level.monsters[mon.mx][mon.my] = mon;
    });
    const piled = new Set();
    for (const {at:[x,y],objects:ids} of levelPart.ordering.piles ?? []) {
        let head = 0;
        for (const id of ids.toReversed()) {
            const node = lookup(objects,id);
            if (node.where !== 1 || node.ox !== x || node.oy !== y || piled.has(id)) throw Error('Invalid pile ' + id);
            piled.add(id); node.v.v_nexthere = head; head = node;
        }
        level.objects[x][y] = head;
    }
    for (const [id,obj] of objects) {
        if (obj.where === 1 && !piled.has(id)) throw Error('Missing pile entry ' + id);
        if (!ordered.has(id) && obj.where !== 0 && obj.where !== 9) unsupported('unlinked object ' + id);
    }
    if (monsters.size !== (levelPart.ordering.monsters ?? []).length) unsupported('global monster chains');
    for (const [slot,name] of Object.entries(equipmentSlots)) {
        const ref = global.hero.equipment[slot];
        const id = ref?.$ref?.split('/').pop();
        if (ref && !global.hero.inventory.includes(id)) throw Error('Equipment not in inventory ' + slot);
        env.transport.storePointer(env.requireGlobal(name), id ? env.address(lookup(objects,id)) : 0);
    }
    globals('gu').unweapon = Number(!!global.hero.equipment.showBashingReminder);
    return {objects,monsters};
}
