import { enumKey, enumIndex, enums, gameGlobals } from './livesnap-state.js';

function booleans(record, output, writing, mapping) {
    for (const [key,field] of Object.entries(mapping)) {
        if (!(field in record)) throw Error('Missing option '+field);
        if (writing) record[field]=Number(!!output[key]);
        else if (record[field]) output[key]=true;
    }
}

export function readOptions(env) {
    const G=gameGlobals(env), f=G('flags','struct flag'), i=G('iflags','struct instance_flags');
    const text=a=>env.memory.readString(a.address);
    const classes=a=>Array.from(text(a),c=>enumKey('objectClass',c.charCodeAt(0)));
    const order=(group,index)=>enums[group][index].key;
    const out={paranoidConfirmations:String(f.paranoia_bits),versionComponents:String(f.versinfo),
        autoUnlockActions:String(f.autounlock),pileLimit:f.pile_limit,scoreListTop:f.end_top,scoreListAround:f.end_around,
        messageHistoryLimit:i.msg_history,pickupBurden:enumKey('burden',f.pickup_burden),vanquishedSort:order('vanquishedSort',f.vanq_sortmode),
        selectedPantheon:enumKey('pantheon',f.pantheon),suppressAlertsBefore:f.suppress_alert?
            [24n,16n,8n].map(n=>String(f.suppress_alert>>n&255n)).join('.'):'',
        discoverySort:order('discoverySort','osca'.indexOf(String.fromCharCode(f.discosort))),
        lootSort:order('lootSort','nlf'.indexOf(String.fromCharCode(f.sortloot))),inventoryClassOrder:classes(f.inv_order),
        menuStyle:enumKey('menuStyle',f.menu_style),lootLetterStyle:order('lootLetterStyle',Number(!!f.lootabc)),
        runDisplayMode:enumKey('runDisplayMode',f.runmode),disclosurePolicy:{}};
    const policy={'n':'prompt no','y':'prompt yes','?':'prompt choose order','+':'always','-':'never','#':'always choose order'};
    ['inventory','attributes','vanquished','genocided','conduct','overview'].forEach((key,n)=>{
        out.disclosurePolicy[key]=policy[String.fromCharCode(f.end_disclose[n])];
    });
    optionBits(G,f,i,out,false);
    const layouts=['numeric keypad','numeric keypad with pc compatibility','phone keypad','phone keypad with pc compatibility'];
    if(i.num_pad)out.directionKeyLayout=layouts[i.num_pad_mode&3];
    else if(i.num_pad_mode&1)out.directionKeyLayout='vi with y-z swap';
    if(i.menuinvertmode!==1)out.menuInvertBehavior=['toggle every row','skip protected rows when selecting','never toggle protected rows'][i.menuinvertmode];
    if(i.prevmsg_window!==115)out.previousMessageDisplay={99:'combination',102:'full history',114:'reversed history'}[i.prevmsg_window];
    if(!f.nopick_dropped)out.pickupDropped=true;
    if(!i.status_updates)out.statusUpdates=false;
    if(i.altmeta)out.combineMetaEscape=true;
    if(f.pickup_types[0])out.pickupClasses=classes(f.pickup_types);
    return out;
}

function optionBits(G,f,i,out,writing) {
    booleans(f,out,writing,{acoustics:'acoustics',armorStatus:'armorstatus',autoDig:'autodig',autoQuiver:'autoquiver',autoOpen:'autoopen',
        beginner:'beginner',mailEnabled:'biff',bonesEnabled:'bones',confirmTameAttack:'confirm',darkRoom:'dark_room',debugMode:'debug',
        showOwnScores:'end_own',exploreMode:'explore',goldUsesUnknownClass:'goldX',helpEnabled:'help',tipsEnabled:'tips',tutorialEnabled:'tutorial',
        ignoreInterrupts:'ignintr',implicitUncursed:'implicit_uncursed',insuranceCheckpoint:'ins_chkpt',constantInventoryLetters:'invlet_constant',
        litCorridor:'lit_corridor',mentionDecor:'mention_decor',mentionWalls:'mention_walls',timedDelay:'nap',pickup:'pickup',pickupStolen:'pickup_stolen',
        pickupThrown:'pickup_thrown',pushOldWeapon:'pushweapon',quickFarsight:'quick_farsight',restOnSpace:'rest_on_space',safePet:'safe_dog',
        safeWait:'safe_wait',showExperience:'showexp',showScore:'showscore',showVersion:'showvers',silentBell:'silent',sortInventory:'sortpack',
        sparkleEffects:'sparkle',standoutMore:'standout',terrainStatus:'terrainstatus',showTime:'time',tombstone:'tombstone',verboseCombat:'verbose',
        weaponStatus:'weaponstatus',showHeroAsRace:'showrace',travelCommandEnabled:'travelcmd',fruitCreated:'made_fruit'});
    booleans(i,out,writing,{commandAssistance:'cmdassist',fireAssist:'fireassist',autoDescribe:'autodescribe',eightBitInput:'wc_eight_bit_input',
        inventorySelectionMenus:'force_invmenu',locationCommandMenu:'herecmd_menu',queryMenus:'query_menu',popupDialogs:'wc_popup_dialog',
        showDamageMessages:'showdamage',showPriceQuotes:'pricequotes',extendedCommandMenu:'extmenu'});
    booleans(G('a11y','struct accessibility_data'),out,writing,{accessibleMessages:'accessiblemsg',announceMonsterSpots:'mon_notices',
        announceMonsterMovement:'mon_movement',announceMapChanges:'glyph_updates'});
}

export function writeOptions(env,saved) {
    const G=gameGlobals(env), f=G('flags','struct flag'), i=G('iflags','struct instance_flags');
    optionBits(G,f,i,saved,true);
    const index=(group,key)=>enums[group].findIndex(row=>row.key===key);
    f.paranoia_bits=Number(saved.paranoidConfirmations);f.versinfo=Number(saved.versionComponents);
    f.autounlock=Number(saved.autoUnlockActions);f.pile_limit=saved.pileLimit;
    f.end_top=saved.scoreListTop;f.end_around=saved.scoreListAround;i.msg_history=saved.messageHistoryLimit;
    f.pickup_burden=enumIndex('burden',saved.pickupBurden);f.vanq_sortmode=index('vanquishedSort',saved.vanquishedSort);
    f.pantheon=enumIndex('pantheon',saved.selectedPantheon);f.suppress_alert=0n;
    if(saved.suppressAlertsBefore)f.suppress_alert=saved.suppressAlertsBefore.split('.').reduce((v,n,j)=>v|(BigInt(n)<<BigInt(24-j*8)),0n);
    f.discosort='osca'.charCodeAt(index('discoverySort',saved.discoverySort));
    f.sortloot='nlf'.charCodeAt(index('lootSort',saved.lootSort));f.menu_style=enumIndex('menuStyle',saved.menuStyle);
    f.lootabc=index('lootLetterStyle',saved.lootLetterStyle);f.runmode=enumIndex('runDisplayMode',saved.runDisplayMode);
    for(const [a,keys] of [[f.inv_order,saved.inventoryClassOrder],[f.pickup_types,saved.pickupClasses??[]]]) {
        keys.forEach((key,j)=>{a[j]=enumIndex('objectClass',key);});a[keys.length]=0;
    }
    const policy={'prompt no':'n','prompt yes':'y','prompt choose order':'?','always':'+','never':'-','always choose order':'#'};
    ['inventory','attributes','vanquished','genocided','conduct','overview'].forEach((key,n)=>{
        f.end_disclose[n]=policy[saved.disclosurePolicy[key]].charCodeAt(0);
    });
    const layouts=['numeric keypad','numeric keypad with pc compatibility','phone keypad','phone keypad with pc compatibility'];
    const layout=layouts.indexOf(saved.directionKeyLayout);
    i.num_pad=Number(layout>=0);i.num_pad_mode=layout>=0?layout:Number(saved.directionKeyLayout==='vi with y-z swap');
    i.menuinvertmode=['toggle every row','skip protected rows when selecting','never toggle protected rows'].indexOf(saved.menuInvertBehavior??'skip protected rows when selecting');
    i.prevmsg_window=({'single message':'s','combination':'c','full history':'f','reversed history':'r'}[saved.previousMessageDisplay??'single message']).charCodeAt(0);
    f.nopick_dropped=Number(!saved.pickupDropped);i.status_updates=Number(saved.statusUpdates!==false);
    if('altmeta' in i)i.altmeta=Number(!!saved.combineMetaEscape);
}
