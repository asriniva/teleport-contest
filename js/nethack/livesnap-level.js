import { enumIndex, enumKey, gameGlobals } from './livesnap-state.js';
import { glyphRecord, glyphNumber } from './livesnap-glyph.js';
import { createNativeRecordViews } from './native/record-views.js';

export function readMap(level, lastSeen) {
    const width=80,height=21, columns={},memory={};
    for(let y=0;y<height;y++)for(let x=0;x<width;x++) {
        const tile=level.locations[x][y], i=y*width+x, typ=tile.typ, flags=tile.flags;
        const wall=typ>=1&&typ<=12, secret=typ===14, door=typ===23, bridge=typ===19||typ===34;
        let used=0;
        function column(key,value,zero,group=columns){
            if(value===zero)return;
            (group[key]??=new Array(width*height).fill(zero))[i]=value;
        }
        function bit(key,mask){used|=mask;column(key,!!(flags&mask),false);}
        column('terrain',enumKey('terrain',typ),'stone');
        if(wall||secret||door||typ===22||bridge)column('orientation',tile.horizontal?'horizontal':'vertical',null);
        else if(typ===28)column('fountainBlessed',!!tile.horizontal,false);
        else if(typ===31)column('graveDisturbed',!!tile.horizontal,false);
        else if(tile.horizontal)column('orientation','horizontal',null);
        if(wall||secret){used|=7;column('wallMode',flags&7,null);}
        if(typ===0||wall||typ===13||typ===22){bit('wallNonDiggable',8);bit('wallNonPassable',16);}
        if(door||secret){
            if(door) {
                const kinds={0:'doorway',1:'broken',2:'open',4:'closed',8:'locked'};
                used|=15;column('doorState',kinds[flags&15],null);
            } else {used|=8;if(flags&8)column('doorState','locked',null);}
            bit('doorTrapped',16);
        }
        if(bridge){used|=31;column('drawbridgeDirection',enumKey('drawbridgeDirection',flags&3),null);
            column('drawbridgeSubstrate',enumKey('drawbridgeSubstrate',flags&28),null);}
        if(typ===28){bit('fountainLooted',1);bit('fountainWarned',2);}
        if(typ===30){bit('sinkLootedPudding',1);bit('sinkLootedDishwasher',2);bit('sinkLootedRing',4);}
        if(typ===13){bit('treeLooted',1);bit('treeSwarmReleased',2);}
        if(typ===29)bit('throneLooted',1);
        if(typ===31)bit('graveEmpty',1);
        if(typ===27){used|=3;if(flags&3)column('ladderDirection',enumKey('ladderDirection',flags&3),null);}
        if(typ===33){used|=24;if(flags&24)column('iceOrigin',enumKey('iceOrigin',flags&24),null);}
        if(typ===32){
            const align=['unaligned','chaotic','neutral',null,'lawful'][flags&7];
            if(!align)throw Error('Unsupported altar alignment '+flags);
            used|=7;column('altarAlignment',align,null);bit('altarShrine',8);bit('altarSanctum',16);
        }
        column('terrainTransitionResidue',flags&~used,0);
        column(secret?'arborealSecretDoor':'digDownAllowed',!!tile.candig,false);
        column('lit',!!tile.lit,false);column('wasLit',!!tile.waslit,false);
        column('seenDirections',tile.seenv,0);column('roomEdge',!!tile.edge,false);
        if(tile.roomno>=3)column('room','room:'+(tile.roomno-3),null);
        else if(tile.roomno)column('roomMembershipSearch',enumKey('roomMembershipSearch',tile.roomno),null);
        const last=lastSeen[x][y];
        column('lastSeenTerrain',last<0?'stone':enumKey('terrain',last),'stone',memory);
        (memory.rememberedGlyph??=[]).push(glyphRecord(tile.glyph));
    }
    return {width,height,cellOrder:'row-major-yx',columns,memory};
}

export function writeMap(level, lastSeen, map) {
    if (map.width !== 80 || map.height !== 21 || map.cellOrder !== 'row-major-yx')
        throw Error('Unsupported NetHack map dimensions or cell order');
    const bits={wallNonDiggable:8,wallNonPassable:16,doorTrapped:16,fountainLooted:1,fountainWarned:2,
        sinkLootedPudding:1,sinkLootedDishwasher:2,sinkLootedRing:4,treeLooted:1,treeSwarmReleased:2,
        throneLooted:1,graveEmpty:1,altarShrine:8,altarSanctum:16};
    const doors={doorway:0,broken:1,open:2,closed:4,locked:8};
    for(let y=0;y<21;y++)for(let x=0;x<80;x++){
        const j=80*y+x,tile=level.locations[x][y];
        const val=(key,zero)=>map.columns[key]?.[j]??zero;
        tile.typ=enumIndex('terrain',val('terrain','stone'));
        tile.horizontal=Number(val('orientation')==='horizontal'||val('fountainBlessed',false)||val('graveDisturbed',false));
        let flags=val('terrainTransitionResidue',0)|val('wallMode',0);
        for(const [key,mask] of Object.entries(bits))if(val(key,false))flags|=mask;
        if(val('doorState'))flags|=doors[val('doorState')];
        for(const key of ['drawbridgeDirection','drawbridgeSubstrate','ladderDirection','iceOrigin'])
            if(val(key))flags|=enumIndex(key,val(key));
        if(val('altarAlignment'))flags|={unaligned:0,chaotic:1,neutral:2,lawful:4}[val('altarAlignment')];
        tile.flags=flags;
        tile.candig=Number(val(tile.typ===14?'arborealSecretDoor':'digDownAllowed',false));
        tile.lit=Number(val('lit',false));tile.waslit=Number(val('wasLit',false));
        tile.seenv=val('seenDirections',0);tile.edge=Number(val('roomEdge',false));
        tile.roomno=val('room')?Number(val('room').slice(5))+3:
            val('roomMembershipSearch')?enumIndex('roomMembershipSearch',val('roomMembershipSearch')):0;
        lastSeen[x][y]=enumIndex('terrain',map.memory.lastSeenTerrain?.[j]??'stone');
        tile.glyph=glyphNumber(map.memory.rememberedGlyph?.[j]??{kind:'unexplored'});
    }
}

export const levelFlags={hasShop:'has_shop',hasVault:'has_vault',hasZoo:'has_zoo',hasCourt:'has_court',
    hasMorgue:'has_morgue',hasBeehive:'has_beehive',hasBarracks:'has_barracks',hasTemple:'has_temple',
    hasSwamp:'has_swamp',noTeleport:'noteleport',hardFloor:'hardfloor',noMagicMapping:'nommap',
    heroMemory:'hero_memory',shortSightedMonsters:'shortsighted',graveyard:'graveyard',sokobanRules:'sokoban_rules',
    maze:'is_maze_lev',cavernous:'is_cavernous_lev',arboreal:'arboreal',hasTown:'has_town',wizardBones:'wizard_bones',
    corridorMaze:'corrmaze',randomMonsterGeneration:'rndmongen',deathDrops:'deathdrops',noAutoSearch:'noautosearch',
    fumaroles:'fumaroles',stormy:'stormy'};
const rect=(c,prefix='')=>({lowX:c[prefix+'lx'],lowY:c[prefix+'ly'],highX:c[prefix+'hx'],highY:c[prefix+'hy']});
const dest=c=>({area:rect(c),exclusionArea:rect(c,'n')});

export function readCurrentLevel(env, ruleset, identity) {
    const G=gameGlobals(env), V=createNativeRecordViews(env);
    const locations=G('svl'), level=locations.level, f=level.flags;
    const g=G('gd'), gd=G('svd'), r=G('svr').rooms;
    const flags={fountainCount:f.nfountains,sinkCount:f.nsinks,temperature:f.temperature,stasisUntilMove:String(f.stasis_until)};
    for(const [key,field] of Object.entries(levelFlags))if(f[field])flags[key]=true;
    const doors=Array.from({length:g.doorindex},(_,i)=>{
        const p=V.record('struct nhcoord',gd.doors.address+i*env.ctypes.size('coord'));return [p.x,p.y];
    });
    const rooms={},roomOrder=[];
    function addRoom(index){
        const c=r[index],id='room:'+index;
        const room={id,roomNumberIndex:c.roomnoidx,type:enumKey('roomType',c.rtype),originalType:enumKey('roomType',c.orig_rtype),
            bounds:rect(c),firstDoorIndex:c.fdoor,doorCount:c.doorct};
        for(const [key,source] of [['lit','rlit'],['needsFilling','needfill'],['needsJoining','needjoining'],['irregular','irregular']])if(c[source])room[key]=true;
        if(c.needfill===2)room.fillingMode='level flags only';
        if(c.nsubrooms)room.subrooms=Array.from({length:c.nsubrooms},(_,n)=>'room:'+c.sbrooms[n].roomnoidx);
        if(c.resident)room.resident={$ref:'#/entities/monsters/monster:'+c.resident.m_id};
        rooms[id]=room;roomOrder.push(id);
    }
    for(let i=0;i<G('svn').nroom;i++)addRoom(i);
    for(let i=0;i<G('gn').nsubroom;i++)addRoom(41+i);
    const track=env.state('track');
    const slots=track.utrack.slice(0,-1).map(c=>[c.x,c.y]);
    const entities={},ordering={};
    for(let p=G('gf').ftrap;p;p=p.ntrap){
        const id='trap:'+p.tx+':'+p.ty,type=enumKey('trap',p.ttyp);
        const trap={id,position:[p.tx,p.ty],type};
        if(p.tseen)trap.seen=true;
        if(p.once)trap.triggeredOnce=true;
        if(p.madeby_u)trap.madeByHero=true;
        if(['level teleporter','magic portal','trap door','hole'].includes(type)&&p.dst.dlevel>0)
            trap.destinationLevel='level:'+env.resolve('ledger_no')(p.dst.address);
        if(type==='teleportation trap'&&p.launch.x>=0)trap.destinationPosition=[p.launch.x,p.launch.y];
        if(type==='rolling boulder trap'){
            trap.launchPosition=[p.launch.x,p.launch.y];
            trap.secondaryLaunchPosition=[p.vl.v_launch2.x,p.vl.v_launch2.y];
        }
        if((type==='pit'||type==='spiked pit')&&p.vl.v_conjoined)trap.adjacentPitMask=p.vl.v_conjoined;
        if(type==='squeaky board'&&p.vl.v_tnote)trap.noteIndex=p.vl.v_tnote;
        (entities.traps??={})[id]=trap;
        (ordering.traps??=[]).push(id);
    }
    const engrTypes=['none','dust','engraving','burn','mark','blood','headstone'];
    const engrAddr=Number(env.memory.view.getBigUint64(env.requireGlobal('head_engr'),true));
    for(let p=V.record('struct engr',engrAddr);p;p=p.nxt_engr){
        const id='engraving:'+p.engr_x+':'+p.engr_y;
        const row={id,position:[p.engr_x,p.engr_y],type:engrTypes[p.engr_type],completionMove:String(p.engr_time)};
        const base=p.address+env.ctypes.size('struct engr');
        for(const [i,key] of ['actualText','rememberedText','pristineText'].entries()){
            row[key]=env.memory.readString(p.engr_txt[i]);
            if(i<2){
                const whole=env.memory.readString(base+i*p.engr_szeach);
                if(whole!==row[key])row[i?'recoverableRememberedText':'recoverableText']=whole;
            }
        }
        if(p.guardobjects)row.guardsObjects=true;
        if(p.nowipeout)row.wipeproof=true;
        if(p.eread)row.read=true;
        if(p.erevealed)row.revealed=true;
        (entities.engravings??={})[id]=row;
        (ordering.engravings??=[]).push(id);
    }
    for(let p=G('gs').stairs;p;p=p.next){
        const id='stair:'+p.sx+':'+p.sy;
        (entities.stairs??={})[id]={id,position:[p.sx,p.sy],destinationLevel:'level:'+env.resolve('ledger_no')(p.tolev.address),
            ...p.up&&{up:true},...p.isladder&&{ladder:true},...p.u_traversed&&{traversedByHero:true}};
        (ordering.stairs??=[]).push(id);
    }
    return {format:'nethack-livesnap-level-1',schemaVersion:1,ruleset,identity,levelId:identity.levelId,partId:identity.levelId,
        lastActiveMove:String(G('svm').moves),regionAllocationCapacity:G('gm').max_regions,flags,
        arrival:{upDestination:dest(G('svu').updest),downDestination:dest(gd.dndest)},
        map:readMap(level,locations.lastseentyp),doors,rooms,roomOrder,entities,ordering,
        heroTrack:{capacity:slots.length,count:track.utcnt,nextIndex:track.utpnt,slots},specialState:{kind:'none',data:{}}};
}
