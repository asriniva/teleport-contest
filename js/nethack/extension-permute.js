import { closed } from './extension-loader.js';
import { enumKey, enumIndex, inMap, distinct, writeList } from './livesnap-state.js';
import { getMapDescription, setMapDescription, ground, shownLandmark } from './map-descriptions.js';

const stone = ground('solid stone');
const openGround = new Set(['solid stone','floor of a room','dark corridor','lit corridor','dark part of a room'].map(ground));
const validSpan=n=>Number.isInteger(n)&&n>=1&&n<=79;

export function permuteRectangles(env,rectangles,order,options={}) {
    if(!Array.isArray(rectangles)||!rectangles.length||!Array.isArray(order)||order.length!==rectangles.length||
        !distinct(order)||![...order].every(i=>Number.isInteger(i)&&i>=1&&i<=order.length))
        throw TypeError('Invalid rectangle permutation');
    // The disjointness check also indexes the source of every covered square.
    const {width,height}=rectangles[0], positions=[];
    for(const [index,r] of rectangles.entries()){
        if(!closed(r,['x','y','width','height'])||r.width!==width||r.height!==height||
            !inMap(r.x,r.y)||!validSpan(width)||!validSpan(height)||r.x+width>80||r.y+height>21)
            throw TypeError('Invalid map rectangle');
        for(let x=r.x;x<r.x+width;x++)for(let y=r.y;y<r.y+height;y++){
            const column=positions[x]??=[];
            if(column[y]!=null)throw TypeError('Overlapping map rectangles');
            column[y]=index;
        }
    }
    if(!closed(options,[],['animationWeights','animationStep']))throw TypeError('Invalid map animation');
    const {animationWeights:weights,animationStep:step=1}=options;
    if(!validSpan(step)||(Object.hasOwn(options,'animationWeights')&&(Object.hasOwn(options,'animationStep')||!Array.isArray(weights)||
        !weights.length||weights.length>80||![...weights].every(validSpan))))
        throw TypeError('Invalid map animation');
    const G=env.globals, V=env.views, call=env.invoke;
    const level=G.svl.level, u=G.u;
    const bytes=env.ctypes.size('struct rm');
    const images=rectangles.map((r,i)=>{
        const dest=rectangles[order[i]-1], cells=[];
        for(let y=0;y<height;y++)for(let x=0;x<width;x++){
            const sx=r.x+x,sy=r.y+y,tile=level.locations[sx][sy],glyph=call('glyph_at',sx,sy);
            const landmark=getMapDescription(env,sx,sy);
            cells.push({x,y, bytes:env.memory.HEAPU8.slice(tile.address,tile.address+bytes),
                objects:level.objects[sx][sy],monster:level.monsters[sx][sy],
                terrain:tile.typ,glyph,landmark,shown:shownLandmark(env,sx,sy,glyph,landmark)});
        }
        return {...r,cells,destination:order[i]-1,dx:dest.x-r.x,dy:dest.y-r.y,hero:positions[u.ux]?.[u.uy]===i};
    });
    const imageAt=(x,y)=>images[positions[x]?.[y]];
    const shift=(x,y)=>{
        const image=imageAt(x,y);
        return image?[x+image.dx,y+image.dy]:[x,y];
    };
    const move=(o,x,y)=>{[o[x],o[y]]=shift(o[x],o[y]);};
    const shiftedSquares=(rect,prefix='')=>{
        const { [prefix+'lx']:lx,[prefix+'ly']:ly,[prefix+'hx']:hx,[prefix+'hy']:hy }=rect;
        const squares=[];
        for(let x=lx;x<=hx;x++)for(let y=ly;y<=hy;y++)squares.push(shift(x,y));
        return squares;
    };
    const area=(rect,prefix='')=>{
        if(!rect[prefix+'lx']&&!rect[prefix+'hx'])return ()=>{};
        const squares=shiftedSquares(rect,prefix);
        const xs=squares.map(s=>s[0]),ys=squares.map(s=>s[1]);
        const bounds=[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];
        if((bounds[2]-bounds[0]+1)*(bounds[3]-bounds[1]+1)!==squares.length)return null;
        return ()=>['lx','ly','hx','hy'].forEach((k,i)=>{rect[prefix+k]=bounds[i];});
    };
    const planned=[];
    for(let i=0;i<G.svn.nroom+G.gn.nsubroom;i++){
        const room=i<G.svn.nroom?G.svr.rooms[i]:G.svr.rooms[41+i-G.svn.nroom];
        const update=area(room);if(!update)return {ok:false,reason:'split_room'};planned.push(update);
    }
    for(const rect of [G.svu.updest,G.svd.dndest])for(const prefix of ['','n']){
        const update=area(rect,prefix);if(!update)return {ok:false,reason:'split_arrival'};planned.push(update);
    }
    const wormMoves=[];
    for(let mon=level.monlist;mon;mon=mon.nmon)if(mon.wormno){
        const connected=env.withWormSegments(w=>{
            let previous;
            for(let seg=w.wtails[mon.wormno];seg;seg=seg.nseg){
                if(!seg.wx)continue;
                const [x,y]=shift(seg.wx,seg.wy);
                if(previous && Math.max(Math.abs(x-previous[0]),Math.abs(y-previous[1]))>1)return false;
                if(x!==seg.wx||y!==seg.wy)wormMoves.push([seg.address,x,y]);
                previous=[x,y];
            }
            return true;
        });
        if(!connected)return {ok:false,reason:'split_worm'};
    }
    for(let trap=G.gf.ftrap;trap;trap=trap.ntrap){
        const {tx,ty}=trap, [nx,ny]=shift(tx,ty);
        const staysWithTrap=(x,y)=>{
            const [px,py]=shift(x,y);
            return px-nx===x-tx && py-ny===y-ty;
        };
        const type=enumKey('trap',trap.ttyp);
        if(type==='rolling boulder trap'){
            for(const end of [trap.launch,trap.vl.v_launch2])
                if(!staysWithTrap(end.x,end.y))return {ok:false,reason:'split_trap'};
        }else if((type==='pit'||type==='spiked pit') && trap.vl.v_conjoined){
            const xdir=env.requireGlobal('xdir'),ydir=env.requireGlobal('ydir');
            for(let dir=0;dir<8;dir++)if(trap.vl.v_conjoined & (1<<dir)){
                const x=tx+env.memory.view.getInt8(xdir+dir),y=ty+env.memory.view.getInt8(ydir+dir);
                if(!staysWithTrap(x,y))return {ok:false,reason:'split_pit'};
            }
        }
    }
    const bridgeUp=enumIndex('terrain','drawbridge up'),bridgeDown=enumIndex('terrain','drawbridge down');
    const gate=enumIndex('terrain','drawbridge wall'),door=enumIndex('terrain','door');
    const directions=[[0,-1],[0,1],[1,0],[-1,0]]; // DB_NORTH, SOUTH, EAST, WEST
    for(const image of images)if(image.dx||image.dy)for(const cell of image.cells){
        const x=image.x+cell.x,y=image.y+cell.y;
        const bridge=cell.terrain===bridgeUp||cell.terrain===bridgeDown;
        if(!bridge && cell.terrain!==gate && cell.terrain!==door)continue;
        const dir=bridge ? level.locations[x][y].flags & 3 : call('is_drawbridge_wall',x,y);
        if(dir<0)continue;
        const [dx,dy]=directions[dir],sign=bridge?1:-1;
        const ox=x+sign*dx,oy=y+sign*dy,[nx,ny]=shift(ox,oy);
        if(nx-ox!==image.dx||ny-oy!==image.dy)return {ok:false,reason:'split_drawbridge'};
    }
    const runs=[];
    for(let rect=G.sve.exclusion_zones;rect;rect=rect.next){
        // Keep each zone in list order, splitting its destination into horizontal runs.
        let run;
        for(const [x,y] of shiftedSquares(rect).sort(([a,b],[c,d])=>b-d||a-c)){
            if(run && run.ly===y && x===run.hx+1)run.hx=x;
            else runs.push(run={zonetype:rect.zonetype,lx:x,hx:x,ly:y,hy:y});
        }
    }
    const art=images.filter(r=>(r.dx||r.dy)&&r.cells.some(c=>c.terrain!==0));
    if(art.length){
        call('tty_display_nhwindow',env.memory.view.getInt32(env.requireGlobal('WIN_MESSAGE'),true),0);
        const n=weights?.length??Math.ceil(Math.max(...art.map(r=>Math.max(Math.abs(r.dx),Math.abs(r.dy))))/step);
        const total=weights?.reduce((a,b)=>a+b,0);
        const paint=(x,y,g,landmark)=>{
            if(!inMap(x,y))return;
            env.extensionFrameLandmarks.set(y*80+x,landmark??null);
            call('show_glyph',x,y,g);
        };
        // Each moving footprint has exactly one destination and at most one visible arrival.
        for(const r of art){
            r.visible=true;
            images[r.destination].landing=r.cells;
        }
        const groundImages=new Set(art.filter(r=>!r.hero&&r.cells.every(c=>openGround.has(c.glyph))));
        const moving=art.filter(r=>!groundImages.has(r)).sort((a,b)=>Number(a.hero)-Number(b.hero));
        let previous=art.flatMap(r=>r.cells.map(c=>[r.x+c.x,r.y+c.y])),cum=0;
        try{
            env.extensionFrameLandmarks=new Map();
            for(let k=1;k<=n;k++){
                if(weights)cum+=weights[k-1];
                const offset=d=>Math.sign(d)*(weights?Math.floor((2*Math.abs(d)*cum+total)/(2*total)):Math.min(Math.abs(d),k*step));
                for(const [x,y] of previous){
                    const original=imageAt(x,y);
                    if(original?.visible){
                        const c=original.landing?.[(y-original.y)*width+x-original.x];
                        if(c && openGround.has(c.glyph))paint(x,y,c.glyph,c.shown);
                        else paint(x,y,stone,null);
                    }
                    else if(inMap(x,y)){
                        const glyph=level.locations[x][y].glyph;
                        paint(x,y,glyph,shownLandmark(env,x,y,glyph,getMapDescription(env,x,y)));
                    }
                }
                previous=[];
                const draw=(r,dx,dy,pass)=>{for(const c of r.cells)if(pass===undefined||openGround.has(c.glyph)===pass){
                    const x=r.x+dx+c.x,y=r.y+dy+c.y;paint(x,y,c.glyph,c.shown);previous.push([x,y]);}};
                for(const r of groundImages){draw(r,0,0);draw(r,r.dx,r.dy);}
                for(const pass of [true,false])for(const r of moving)
                    draw(r,offset(r.dx),offset(r.dy),pass);
                call('flush_screen',1);call('tty_delay_output');
            }
        }finally{delete env.extensionFrameLandmarks;}
    }
    call('vision_recalc',2);
    for(const r of images)if(r.dx||r.dy)for(const c of r.cells){
        const x=r.x+r.dx+c.x,y=r.y+r.dy+c.y;
        env.memory.HEAPU8.set(c.bytes,level.locations[x][y].address);
        level.objects[x][y]=c.objects;level.monsters[x][y]=c.monster;
        const {text=null,glyph,color}=c.landmark??{};
        setMapDescription(env,{x,y,text,glyph,color},{replace:true});
    }
    if(wormMoves.length)env.withWormSegments(w=>{
        for(const [address,x,y] of wormMoves)Object.assign(w.segment(address),{wx:x,wy:y});
    });
    for(const fn of planned)fn();
    if(runs.length){
        call('free_exclusions');
        G.sve.exclusion_zones=writeList(V,'struct exclusion_zone',runs,(rect,row)=>Object.assign(rect,row));
    }
    for(let p=level.objlist;p;p=p.nobj)move(p,'ox','oy');
    for(let p=level.buriedobjlist;p;p=p.nobj)move(p,'ox','oy');
    for(let p=level.monlist;p;p=p.nmon)move(p,'mx','my');
    for(let p=G.gf.ftrap;p;p=p.ntrap){
        move(p,'tx','ty');
        const type=enumKey('trap',p.ttyp);
        if(type==='teleportation trap'||type==='rolling boulder trap')move(p.launch,'x','y');
        if(type==='rolling boulder trap')move(p.vl.v_launch2,'x','y');
    }
    for(let p=G.gs.stairs;p;p=p.next)move(p,'sx','sy');
    for(let p=V.record('struct engr',env.transport.pointer(env.requireGlobal('head_engr')));p;p=p.nxt_engr)move(p,'engr_x','engr_y');
    const doorCount=G.gd.doorindex, doors=G.svd.doors;
    for(let i=0;i<doorCount;i++)
        move(V.record('struct nhcoord',doors.address+i*env.ctypes.size('coord')),'x','y');
    for(let p=G.gt.timer_base;p;p=p.next)if(enumKey('timerKind',p.kind)==='level'){
        const v=p.arg.a_long,[x,y]=shift(Number(v>>16n),Number(v&65535n));p.arg.a_long=(BigInt(x)<<16n)|BigInt(y);
    }
    const [hx,hy]=shift(u.ux,u.uy);
    if(hx!==u.ux||hy!==u.uy){
        call('u_on_newpos',hx,hy);
        u.ux0=hx;u.uy0=hy;
    }
    call('fix_wall_spines',1,0,79,20);call('set_wall_state');call('vision_reset');call('docrt');
    return {ok:true};
}
