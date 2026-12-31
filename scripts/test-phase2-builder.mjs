import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createSession, importLivesnap} from '../phase2-adapter.mjs';

const fixture = JSON.parse(await readFile(new URL('../phase2/example/quendor.livesnap.json', import.meta.url)));
async function generate(depth) {
    let files;
    const storage = {
        getItem: () => null,
        setItem: (_, value) => { files = JSON.parse(value).files; }
    };
    const {session} = await importLivesnap(fixture, fixture.config, {storage});
    try {
        let observation;
        for (const key of '\x16' + depth + '\n') observation = await session.step(key);
        for (let i=0; i<16 && observation.phase === 'prompt'; i++) observation = await session.step(' ');
        assert.equal(observation.phase, 'command');
        const save = await session.exportLivesnap();
        const level = save.game.parts[save.game.manifest.currentLevel];
        assert.equal(level.identity.depth, depth);
        return level.entities;
    } finally {
        await session.close();
        assert.equal(files['/nethack/paniclog'], undefined, 'level generation wrote a paniclog');
    }
}
const house = await generate(5);
const objectByType = type => Object.values(house.objects).find(object => object.type === type);
const mailbox = objectByType('mod:quendor:mailbox'), leaflet = objectByType('mod:quendor:leaflet');
assert.deepEqual(mailbox.contents, [leaflet.id]);
assert.equal(leaflet.placement.container.$ref, '#/entities/objects/' + mailbox.id);
const sack = objectByType('sack');
assert.deepEqual(sack.contents.map(id => house.objects[id].type).sort(), ['clove of garlic','food ration']);
const maze = await generate(6);
const troll = Object.values(maze.monsters).find(monster => monster.species === 'rock troll');
assert.ok(troll);
assert.deepEqual(troll.inventory.map(id => maze.objects[id].type), ['axe']);
console.log('Quendor container contents and monster inventory passed.');

// The module checks native species names while looking for its Guardians.
const cave = structuredClone(fixture);
const monsters = cave.game.parts[cave.game.manifest.currentLevel].entities.monsters;
Object.values(monsters).find(mon => mon.species === 'cave spider').position = [65, 7];
delete cave.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.quendor.guardian_mids;
const {session} = await importLivesnap(cave);
try {
    assert.equal((await session.step('.')).phase, 'command');
} finally { await session.close(); }

// A named builder can replace a native special level without replacing its dungeon.
const config = JSON.parse(await readFile(new URL('../phase2/example/base.livesnap.json', import.meta.url))).config;
const id = 'forge', entry = 'index.mjs';
config.nethackrc = config.nethackrc.replace('mods:none', 'mods:forge');
config.jsModules = [{id, entry, files:{
    'module.json': JSON.stringify({id, entry, version:1, name:'Forge', description:'', defaultEnabled:true}),
}}];
async function checkBuilderHistory(lateListener) {
    config.jsModules[0].files[entry] = `let fingerprint;
        export function install(api) {
            api.on('cmd_before', name => {
                if (name === 'redraw') api.state.set('recalled', fingerprint);
            });
        }
        export const levels = {oracle: async api => {
            await api.des.level_init({style:'solidfill', fg:'.', lit:1});
            await api.des.level_flags('noflip');
            await api.des.stair('up', 3, 3);
            await api.des.stair('down', 5, 5);
            const outside = api.selection.area(9, 8, 9, 8);
            let roomSquare;
            await api.des.region({region:[18, 5, 21, 7], lit:1, arrival_room:true,
                contents:async room => {
                    roomSquare = api.selection.area(1, 1, 1, 1);
                    await api.des.region(outside, 'unlit');
                    const apple = await api.des.object({id:'apple', x:1, y:1});
                    await api.des.map_description({x:1, y:1, text:'orchard floor'});
                    api.state.set('regionProbe', {room, apple:apple.oid});
                }});
            await api.des.region(roomSquare, 'unlit');
            await api.des.map_description({x:1, y:1, text:'hall floor'});
            await api.des.region({region:[24, 5, 26, 7], lit:0,
                contents:() => { throw Error('Lighting a rectangle ran its contents'); }});
            const roll = api.rn2(101);
            let child;
            const sack = await api.des.object({id:'sack', x:10, y:8, contents:async () => {
                child = (await api.des.object({id:'carrot'})).oid;
            }});
            const blob = await api.des.monster({id:'acid blob', x:12, y:8, asleep:true, inventory:async () => {
                const first = await api.des.object({id:'gold piece',quantity:11});
                const second = await api.des.object({id:'gold piece',quantity:13});
                api.state.set('coins',[first.quantity,second.oid,second.quantity]);
            }});
            fingerprint = [roll, sack.oid, child, blob.mid];
            api.state.set('built', fingerprint);
            api.state.set('visits', (api.state.get('visits') ?? 0) + 1);
            ${lateListener ? `api.on('cmd_before', name => {
                if (name === 'redraw') api.state.set('lateCalls', (api.state.get('lateCalls') ?? 0) + 1);
            });` : ''}
        }};`;
    const forge = await createSession(config);
    try {
        let view = forge.observation;
        while (view.phase === 'prompt') view = await forge.session.step(' ');
        const start = await forge.session.exportLivesnap();
        const oracle = Object.values(start.game.parts.global.dungeon.specialLevels).find(row => row.key === 'oracle');
        for (const key of '\x16' + oracle.level.slice(6) + '\n') view = await forge.session.step(key);
        while (view.phase === 'prompt') view = await forge.session.step(' ');
        const built = await forge.session.exportLivesnap();
        assert.equal(built.game.manifest.currentLevel, oracle.level);
        const state = save => save.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.forge;
        const [roll, sack, carrot, blob] = state(built).built;
        const {objects, monsters} = built.game.parts[oracle.level].entities;
        const {room, apple} = state(built).regionProbe;
        assert.deepEqual(room, {width:4, height:3, region:{x1:19, y1:5, x2:22, y2:7},
            lit:true, irregular:false, needjoining:true, type:'ordinary'});
        assert.deepEqual(objects['object:' + apple].position, [20, 6]);
        const landmarks = built.game.parts[oracle.level].extensions['ai.mazesofmenace.phase2.map-descriptions.v1'];
        assert.deepEqual(landmarks.descriptions, [
            {position:[2, 1], text:'hall floor'}, {position:[20, 6], text:'orchard floor'}
        ]);
        const {lit} = built.game.parts[oracle.level].map.columns;
        assert.equal(lit[6 * 80 + 20], false);
        assert.equal(lit[8 * 80 + 10], false);
        assert.equal(lit[1 * 80 + 2], true);
        assert.equal(state(built).visits, 1);
        assert.ok(roll >= 0 && roll < 101);
        assert.deepEqual(objects['object:' + sack].contents, ['object:' + carrot]);
        assert.equal(monsters['monster:' + blob].species, 'acid blob');
        const [first, second, count] = state(built).coins;
        assert.equal(first, 11);
        assert.deepEqual(monsters['monster:' + blob].inventory, ['object:' + second]);
        assert.equal(count, 24);
        assert.equal(objects[monsters['monster:' + blob].inventory[0]].quantity, '24');
        await forge.session.step('\x1a');
        assert.deepEqual(await forge.session.exportLivesnap(), start);
        for (const key of '#redo\n') await forge.session.step(key);
        assert.deepEqual(await forge.session.exportLivesnap(), built);
        await forge.session.step('.');
        await forge.session.step('\x1a');
        await forge.session.step('\x12');
        const branched = state(await forge.session.exportLivesnap());
        assert.deepEqual(branched.recalled, state(built).built);
        assert.equal(branched.lateCalls, lateListener ? 1 : undefined);
    } finally { await forge.session.close(); }
}
await checkBuilderHistory(false);
await checkBuilderHistory(true);

// Levels with a shared 15-byte prefix still have distinct builders and portable IDs.
{
    const config=structuredClone(fixture.config), mod=config.jsModules[0];
    const prefix='shared-prefix--', first=prefix+'1'.repeat(17), second=prefix+'2'.repeat(16);
    for(const [file,source] of Object.entries(mod.files))if(file.endsWith('.mjs'))
        mod.files[file]=source.replaceAll("'colossal-cave'",JSON.stringify(first)).replaceAll("'quarry'",JSON.stringify(second));
    mod.files[mod.entry] += `\nexport const levels = { ${JSON.stringify(second)}: async api => {
        api.state.set('named_builder_called', true);
        await definition.levels[1].build(api);
    }};`;
    const {session}=await createSession(config);
    try {
        async function play(keys) {
            let o;
            for(const key of keys)o=await session.step(key);
            for(let i=0;i<16 && o.phase==='prompt';i++)o=await session.step(' ');
            assert.equal(o.phase,'command');
        }
        await play(' ');
        await play('\x16?\n>F');
        const start=await session.exportLivesnap();
        const levels=Object.values(start.game.parts.global.dungeon.specialLevels);
        assert.equal(levels.find(row=>row.key===first).level,start.game.manifest.currentLevel);
        await play('\x16'+second.toUpperCase()+'\n');
        const end=await session.exportLivesnap();
        assert.equal(end.game.parts.global.extensions['ai.mazesofmenace.phase2.modules.v1'].moduleState.quendor.named_builder_called, true);
        assert.equal(levels.find(row=>row.key===second).level,end.game.manifest.currentLevel);
        assert.ok(end.game.parts[end.game.manifest.currentLevel].extensions['ai.mazesofmenace.phase2.map-descriptions.v1'].descriptions.some(row=>row.text.includes('golden foliage')));
        const legacy=structuredClone(end);
        for(const row of Object.values(legacy.game.parts.global.dungeon.specialLevels))
            if(row.key===first || row.key===second)row.key=prefix;
        const {session:restored}=await importLivesnap(legacy);
        try { assert.deepEqual(await restored.exportLivesnap(),end); } finally { await restored.close(); }
        await play('\x1a');assert.deepEqual(await session.exportLivesnap(),start);
        await play('#redo\n');assert.deepEqual(await session.exportLivesnap(),end);
    } finally { await session.close(); }
}

// Direct des.* arguments must reach Lua exactly as their literals would.
{
    const {createLuaCState} = await import('../js/lua/lapi.js');
    const {createLuaBytecodeVM} = await import('../js/lua/bytecode-vm.js');
    const state = createLuaCState({vmFactory:createLuaBytecodeVM, libraries:true}), run = (source, results = 0) => {
        const status = state.luaL_loadstring(source) || state.lua_pcall(0, results);
        assert.equal(status, 0, status ? String(state.lua_tostring(-1)) : undefined);
    };
    run(`des = {}; shown = {}
        local function show(v)
            if type(v) ~= 'table' then return math.type(v) or type(v), tostring(v) end
            local out = {}
            for k, item in pairs(v) do out[#out+1] = table.concat({show(k)}, ':')..'='..table.concat({show(item)}, ':') end
            table.sort(out)
            return '#'..#v..'{'..table.concat(out, ',')..'}'
        end
        des.probe = function(...)
            local out = {select('#', ...)}
            for i = 1, out[1] do out[#out+1] = table.concat({show((select(i, ...)))}, ':') end
            shown[#shown+1] = table.concat(out, '|')
        end`);
    const cases = [
        [[], ''],
        [['plain', '"\\\n\t\x7f', 'caf\u00e9 \u2192', 'a\0b'], '"plain","\\"\\\\\\n\\t\\127","caf\\195\\169 \\226\\134\\146","a\\0b"'],
        [[5, -7, -0, 1.5, 1e21, 2 ** 60], '5,-7,0,1.5,1e+21,1152921504606846976'],
        [[true, false, null, 3], 'true,false,nil,3'],
        [[[3, 4], [[1, 2], 'x']], '{3,4},{{1,2},"x"}'],
        [[[1, null, 3], [1, null]], '{1,nil,3},{1,nil}'],
        [[{x:1, 'odd key':[2], '7':'text', gone:null}], '{x=1,["odd key"]={2},["7"]="text",gone=nil}']
    ];
    for (const [args, source] of cases) {
        run('des.probe(' + source + ')');
        state.pushCall('des', 'probe', args);
        assert.equal(state.lua_pcall(args.length, 0), 0);
        run('local literal, direct = shown[1], shown[2]; shown = {}; return literal, direct', 2);
        assert.match(String(state.lua_tostring(-1)), new RegExp('^' + args.length));
        assert.equal(String(state.lua_tostring(-1)), String(state.lua_tostring(-2)));
        state.lua_settop(0);
        assert.equal(state.lua_gettop(), 0);
    }
    // A callable table and a missing function behave as they do in a Lua call.
    run('callable = {}; des.callable = callable; return callable, {__call = function(_, v) got = v end}', 2);
    state.lua_setmetatable(-2);
    state.lua_settop(0);
    state.pushCall('des', 'callable', [9]);
    assert.equal(state.lua_pcall(1, 0), 0);
    run('return got', 1);
    assert.equal(state.lua_tointegerx(-1, {}), 9n);
    state.lua_settop(0);
    state.pushCall('des', 'missing', []);
    assert.notEqual(state.lua_pcall(0, 0), 0);
    state.lua_settop(0);
}

// Terrain operations outside a room skip Lua. Inside a room they still use it.
{
    async function build(insideRoom) {
        const probe = structuredClone(config);
        probe.jsModules[0].files[entry] = `export function install() {}
            export const levels = {oracle: async api => {
                const {des, selection} = api, rows = Array(21).fill(' '.repeat(76));
                rows[3] = ' '.repeat(8) + '-'.repeat(40) + ' '.repeat(28);
                await des.level_init({style:'solidfill', fg:' '});
                await des.level_flags('noflip');
                await des.map({x:1, y:0, map:rows.join('\\n')});
                const inRoom = ${insideRoom}, area = (x1, y1, x2, y2) => inRoom
                    ? selection.area(x1, y1, x2, y2) : selection.area(x1 + 9, y1 + 5, x2 + 9, y2 + 5);
                const paint = async () => {
                    for (const [i, symbol] of [...'.-|#}TFLZIAC PWH{\\\\'].entries())
                        await des.terrain(inRoom ? i : i + 9, inRoom ? 1 : 6, symbol);
                    await des.region(area(3, 3, 7, 4), 'unlit');
                    await des.region(area(5, 3, 5, 3), 'lit');
                    await des.region(area(6, 0, 12, 2), 'unlit');
                    await des.non_diggable(area(0, 1, 4, 1));
                    await des.non_passwall(area(3, 0, 9, 2));
                };
                await des.region({region:[9, 5, 39, 14], lit:1, arrival_room:true,
                    contents:async () => { if (inRoom) await paint(); }});
                if (!inRoom) await paint();
                await des.stair('up', 12, 12);
                await des.stair('down', 15, 12);
            }};`;
        const {session, observation} = await createSession(probe);
        try {
            let view = observation;
            const settle = async () => { while (view.phase === 'prompt') view = await session.step(' '); };
            await settle();
            const start = (await session.exportLivesnap()).game;
            const oracle = Object.values(start.parts.global.dungeon.specialLevels).find(row => row.key === 'oracle');
            for (const key of '\x16' + oracle.level.slice(6) + '\n') view = await session.step(key);
            await settle();
            const {parts, manifest} = (await session.exportLivesnap()).game;
            return {level:parts[manifest.currentLevel], screen:view.screen};
        } finally { await session.close(); }
    }
    assert.deepEqual(await build(false), await build(true));
}

// Level operations are not interned, so a long construction history keeps every Undo checkpoint.
{
    const probe = structuredClone(config);
    probe.jsModules[0].files[entry] = `export function install() {}
        export const levels = {oracle: async api => {
            await api.des.level_init({style:'solidfill', fg:'.', lit:1});
            await api.des.stair('up', 3, 3);
            await api.des.stair('down', 5, 5);
            for (let i = 0; i < 700; i++)
                await api.des.engraving({coord:[10 + i % 50, 6 + i % 9], type:'engrave', text:'mark ' + i + '-'.repeat(120)});
        }};`;
    const {session, observation} = await createSession(probe);
    const games = new Set(), resize = ArrayBuffer.prototype.resize;
    ArrayBuffer.prototype.resize = function(size) { if (!size) games.add(this); return resize.call(this, size); };
    try {
        let view = observation;
        while (view.phase === 'prompt') view = await session.step(' ');
        const start = view, save = await session.exportLivesnap();
        const oracle = Object.values(save.game.parts.global.dungeon.specialLevels).find(row => row.key === 'oracle');
        for (let round = 0; round < 2; round++) {
            for (const key of '\x16' + oracle.level.slice(6) + '\n') view = await session.step(key);
            while (view.phase === 'prompt') view = await session.step(' ');
            view = await session.step('\x1a');
            assert.deepEqual(view.screen, start.screen);
            await session.step('\x12');
            await session.step('\x1a');
        }
        assert.equal(games.size, 0, 'building a large level relaunched the game');
    } finally {
        ArrayBuffer.prototype.resize = resize;
        await session.close();
    }
}
console.log('Direct level arguments match Lua literals and large levels keep their Undo checkpoints.');
