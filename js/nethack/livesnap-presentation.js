import { createNativeRecordViews } from './native/record-views.js';
import { nativeStateFor } from './native/state-bridge.js';
import { enums, gameGlobals } from './livesnap-state.js';
import { glyphRecord, glyphNumber } from './livesnap-glyph.js';

function tty(env) {
    const V=createNativeRecordViews(env), m=env.memory, addr=name=>env.requireGlobal(name);
    const pointer=p=>Number(m.view.getBigUint64(p,true));
    const id=m.view.getInt32(addr('WIN_MESSAGE'),true);
    const window=V.record('struct WinDesc',pointer(addr('wins')+id*8));
    const display=V.record('struct DisplayDesc',pointer(addr('ttyDisplay')));
    return {window,display,pointer};
}

export function readHistory(env) {
    const G=gameGlobals(env), owner=nativeStateFor(env), {window:w,pointer}=tty(env);
    const moves=owner.toplHistory.moves, capacity=Number(w.rows), cursor=Number(w.maxrow);
    const messages=[],indices=[];
    for(let i=0;i<capacity;i++) {
        const slot=(cursor+i)%capacity, addr=pointer(Number(w.data)+8*slot);
        if(!addr) continue;
        const text=env.memory.readString(addr);
        if(text){messages.push({text,...moves[slot]!=null&&{move:moves[slot]}});indices.push(slot);}
    }
    const out={messages,gameLog:owner.chronicle.map(entry=>({
        move:String(entry.turn),text:entry.text,attributes:enums.gameLogAttribute.filter(a=>BigInt(a.cValue)&entry.flags).map(a=>a.key)
    }))};
    if(indices[0]===cursor)out.oldestAtNextWrite=true;
    const offset=(cursor-Number(w.maxcol)+capacity)%capacity;
    if(offset)out.messageRecallOffset=Math.min(offset,messages.length);
    const pending=env.memory.readString(G('gt').toplines.address), move=owner.toplHistory.pendingMove;
    if(pending)out.pendingMessage={text:pending,...move!=null&&{move}};
    const prev=env.memory.readString(G('gp').prevmsg.address);
    if(prev)out.repeatSuppressionMessage=prev;
    return out;
}

export function readPresentation(env,history,screen) {
    const G=gameGlobals(env),{display,window}=tty(env), gb=G('gg').gbuf, map=G('svl').level.locations;
    const drawnGlyphs=[];
    for(let y=0;y<21;y++)for(let x=1;x<80;x++){
        const glyph=gb[y][x].glyphinfo.glyph;
        if(glyph!==map[x][y].glyph)drawnGlyphs.push({x,y,glyph:glyphRecord(glyph)});
    }
    const messageWindow={};
    if(history.pendingMessage){
        const staged=[history.pendingMessage.text];
        messageWindow.stagedMessages=staged;
        if(display.toplin)messageWindow.currentMessages=screen?.cells?
            [screen.cells.slice(0,Number(window.cury)+1).map(row=>row.map(cell=>cell.ch).join('').trimEnd()).join('\n')]:staged.slice();
        if(display.toplin===1)messageWindow.requiresAcknowledgement=true;
    }
    const displayOptions={};
    const names=G('gs').symset;
    if(names[0].name)displayOptions.primarySymbolSet=env.memory.readString(names[0].name);
    if(names[1].name)displayOptions.rogueSymbolSet=env.memory.readString(names[1].name);
    return {format:'nethack-livesnap-presentation-1',schemaVersion:1,partId:'presentation',
        terminal:{columns:display.cols,rows:display.rows},messageWindow,drawnGlyphs,displayOptions};
}

export function writePresentation(env, presentation, global) {
    const G=gameGlobals(env), owner=nativeStateFor(env), m=env.memory;
    const {window:w,display,pointer}=tty(env), h=global.history;
    const cap=Number(w.rows), ring=h.messages??[];
    if(ring.length>cap)throw Error('Message history exceeds tty capacity');
    const storage=owner.toplHistory;
    const first=ring.length===cap?0:h.oldestAtNextWrite?cap-ring.length+1:0;
    for(let slot=0;slot<cap;slot++){
        const at=Number(w.data)+8*slot,p=pointer(at);
        if(p)m.view.setUint8(p,0);
        storage.moves[slot]=null;
    }
    // When the next write replaces the oldest entry, that entry sits at
    // the cursor followed by the unused slots, then the remaining history.
    const cursor=h.oldestAtNextWrite?0:ring.length%cap;
    for(const [i,entry] of ring.entries()){
        const slot=h.oldestAtNextWrite&&i===0?cursor:(first+i-(h.oldestAtNextWrite&&ring.length!==cap?1:0))%cap;
        const bytes=new TextEncoder().encode(entry.text).length+1, addr=storage.slot(slot,bytes);
        m.writeString(addr,entry.text);
        m.view.setBigUint64(Number(w.data)+8*slot,BigInt(addr),true);
        m.view.setInt16(Number(w.datlen)+2*slot,bytes,true);
        storage.moves[slot]=entry.move??null;
    }
    w.maxrow=BigInt(cursor);
    w.maxcol=BigInt((cursor-(h.messageRecallOffset??0)+cap)%cap);
    m.writeString(G('gt').toplines.address,h.pendingMessage?.text??'');
    storage.pendingMove=h.pendingMessage?.move??null;
    m.writeString(G('gp').prevmsg.address,h.repeatSuppressionMessage??'');
    owner.chronicle.splice(0,owner.chronicle.length,...(h.gameLog??[]).map(e=>({
        turn:BigInt(e.move),text:e.text,flags:e.attributes.reduce((bits,key)=>bits|BigInt(enums.gameLogAttribute.find(a=>a.key===key).cValue),0n)})));
    const call=(name,...args)=>env.resolve(name)(...args);
    call('docrt');
    if(presentation?.drawnGlyphs){
        const overlay=new Map(presentation.drawnGlyphs.map(({x,y,glyph})=>[80*y+x,glyphNumber(glyph)]));
        const locations=G('svl').level.locations;
        for(let y=0;y<21;y++)for(let x=1;x<80;x++)call('show_glyph',x,y,overlay.get(80*y+x)??locations[x][y].glyph);
    }
    call('flush_screen',1);
    const id=m.view.getInt32(env.requireGlobal('WIN_MESSAGE'),true);
    call('tty_clear_nhwindow',id);
    w.curx=w.cury=0n;
    const lines=presentation?.messageWindow?.currentMessages??[];
    if(lines.length)call('addtopl',env.services.literal(lines.join('\n')));
    display.toplin=!lines.length?0:presentation.messageWindow.requiresAcknowledgement?1:2;
    call('curs_on_u');
}
