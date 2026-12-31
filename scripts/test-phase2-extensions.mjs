import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { buildExtensionImports, createExtensionCatalogue } from '../js/nethack/extensions.js';
import { installExtensions } from '../js/nethack/extension-state.js';
import { argumentDepth, canReplayEffect, callbackArguments, callbackPlayback, createCallbackHistory } from '../js/nethack/extension-callback-history.js';

{
    const key = (name, args) => callbackArguments(args, argumentDepth(name));
    // A square key must distinguish both axes, including zero, from every other argument list.
    for (let y = 0; y < 21; y++) for (let x = 0; x < 80; x++)
        assert.equal(key('objects_at', [x,y]), 80*y + x);
    for (const args of [[80,0],[-1,1],[0,21],[0,-1],[0],[0,0,0],['0',0],[null,0]])
        assert.equal(key('objects_at',args),JSON.stringify(args));
    assert.equal(key('unknown', [0,4]), undefined);
    assert.equal(key('objects_at', [-0,4]), undefined);
    assert.equal(key('objects_at', [0,NaN]), undefined);
    assert.equal(key('monster.create', [{id:'cat', peaceful:true}]), '[{"id":"cat","peaceful":true}]');
    assert.equal(key('monster.create', [{id:'cat', x:-0}]), undefined);
    // Optional positional arguments can be passed explicitly. Preserve their
    // count and position, including optional fields inside a creation spec.
    const variants = [[], [null], [undefined], ['undefined'], [undefined,null], [null,undefined]];
    assert.equal(new Set(variants.map(args => key('hero',args))).size, variants.length);
    const specs = [{id:'rock'}, ...[undefined,null,'undefined',0].map(spe=>({id:'rock',spe}))];
    for (const method of ['createObject','monster.create']) {
        const keys = specs.map(spec => key(method, [method === 'createObject' ? spec : {id:'cat',inventory:[spec]}]));
        assert.ok(keys.every(k=>typeof k === 'string'));
        assert.equal(new Set(keys).size, specs.length);
    }
    for (const bad of [{get spe(){throw Error('getter');}}, {set spe(v){}}, {spe:Symbol()}, {items:[,]}])
        assert.equal(key('createObject',[bad]),undefined);
    // Reject non-data arguments without calling getters or a custom array method.
    const altered = [1];
    Object.defineProperty(altered, 'map', {get(){assert.fail('read array method');}});
    assert.equal(key('hero',altered),undefined);
    assert.equal(key('hero',Array(1)),undefined);
    assert.equal(key('monster.create',[{inventory:[{id:'rock',spe:undefined}]}]),
        '[{"inventory":[{"id":"rock","spe":undefined}]}]');
    assert.equal(key('createObject',[{inventory:[{id:'rock'}]}]),undefined);
    const optional = createCallbackHistory(), event = {}, replay = callbackPlayback();
    const spec = {id:'rock',spe:undefined};
    optional.begin(event,{});
    optional.note('one','hero',[undefined],{x:4,inventory:[]});
    optional.note('one','createObject',[spec,undefined,undefined],null);
    optional.note('one','setLock',[7,'locked',undefined],true);
    optional.end(event);
    replay.start(event);
    assert.equal(replay.consume('one','hero',key('hero',[undefined])).x,4);
    assert.equal(replay.consume('one','createObject',key('createObject',[spec,undefined,undefined])),null);
    assert.equal(replay.consume('one','setLock',key('setLock',[7,'locked',undefined])),true);
    replay.finish();
    replay.start(event);
    assert.throws(() => replay.consume('one','hero',key('hero',[null])), /native replay/);
    const plaque = {x:34, y:9, text:'silver marker', color:null, glyph:'!'};
    const method = 'des.map_description';
    assert.equal(key(method, [plaque]), JSON.stringify([plaque]));
    assert.ok(canReplayEffect({name:'map_description'}));
    assert.equal(canReplayEffect({name:'map_description', failed:true}), false);
    assert.equal(canReplayEffect({name:'runtimeDes'}), false);
    assert.notEqual(key(method,[{...plaque,glyph:undefined}]),key(method,[{...plaque,glyph:null}]));
    for (const bad of [-0, NaN, 2n, new Date(0), [,], {get text(){ throw Error('unexpected read'); }}])
        assert.equal(key(method, [{...plaque, text:bad}]), undefined);
    const markers = createCallbackHistory(), mark = {}, player = callbackPlayback();
    markers.begin(mark, {});
    markers.note('one', method, [plaque], undefined);
    markers.end(mark);
    player.start(mark);
    assert.equal(player.consume('one', method, key(method, [plaque])), undefined);
    player.finish();
    player.start(mark);
    assert.throws(() => player.consume('one', method, key(method, [{...plaque,x:35}])), /native replay/);
    const history = createCallbackHistory(), entry = {};
    history.begin(entry, {});
    history.note('one', 'objects_at', [0,4], []);
    history.end(entry);
    for (const [owner, name, args] of [
        ['one','objects_at',[-0,4]], ['one','objects_at',[1,4]],
        ['two','objects_at',[0,4]], ['one','monsterAt',[0,4]]
    ]) {
        const replay = callbackPlayback();
        replay.start(entry);
        assert.throws(() => replay.consume(owner, name, key(name, args)), /native replay/);
    }
}

{
    const history = createCallbackHistory(), playback = callbackPlayback(), entry = {};
    playback.finish(); // A fresh install has no recorded calls.
    const square = [17, 4], custom = Object.assign([...square], {toJSON: () => 'custom'});
    const indexed = Object.assign([23,7], {[Symbol.iterator]() { throw Error('JSON reads by index'); }});
    for (const args of [square, custom, indexed, [79,20], [0,0], [-0,0], [-1,4], [80,4], [17,21], [null,4], [1], []])
        assert.equal(callbackArguments(args), args.length ? JSON.stringify(args) : '');
    history.begin(entry, {});
    for (const result of [[], [], [{contents:[1]}], [{contents:[1]}], null, undefined])
        history.note('fixture', 'objects_at', square, result);
    // Equal answers on the same square still belong to distinct modules and methods.
    history.note('constructor', 'objects_at', square, []);
    history.note('fixture', 'objects_at', square, []);
    history.note('fixture', 'monsterAt', square, {id: 7});
    history.note('fixture', 'map.getmap', square, {id: 7});
    history.note('fixture', 'map.getmap', square, {mapchr: '.'});
    const hero = {x: 2, inventory: [{oid: 1, called: 'egg'}]};
    history.note('fixture', 'hero', [], hero);
    history.note('fixture', 'hero', [], hero);
    history.end(entry);
    playback.start(entry);
    const at = callbackArguments(square, 0);
    const next = () => playback.consume('fixture', 'objects_at', at);
    next().push('changed');
    assert.deepEqual(next(), []);
    next()[0].contents.push(2);
    assert.deepEqual(next(), [{contents:[1]}]);
    assert.equal(next(), null);
    assert.equal(next(), undefined);
    assert.deepEqual(playback.consume('constructor', 'objects_at', at), []);
    assert.deepEqual(next(), []);
    assert.deepEqual(playback.consume('fixture', 'monsterAt', at), {id: 7});
    assert.deepEqual(playback.consume('fixture', 'map.getmap', at), {id: 7});
    assert.deepEqual(playback.consume('fixture', 'map.getmap', at), {mapchr: '.'});
    const seen = playback.consume('fixture', 'hero', '');
    seen.x = 9;
    seen.inventory[0].called = null;
    seen.inventory.push({});
    assert.deepEqual(playback.consume('fixture', 'hero', ''), hero);
    playback.finish();
}

{
    const history = createCallbackHistory(), entry = {};
    history.begin(entry, {});
    for (const method of ['get','set']) history.note('fixture', method, 'items', []);
    history.note('fixture', 'objects_at', [], [], true);
    history.end(entry);
    const playback = callbackPlayback();
    playback.start(entry);
    for (const method of ['get','set']) playback.consume('fixture', method, 'items', []);
    const result = playback.consume('fixture', 'objects_at', '');
    assert.ok(result instanceof Promise);
    assert.deepEqual(await result, []);
    playback.finish();
    for (const method of ['get','set']) {
        for (const changed of [[0], '[]', {}, null, undefined]) {
            const replay = callbackPlayback();
            replay.start(entry);
            if (method === 'set') replay.consume('fixture', 'get', 'items', []);
            assert.throws(() => replay.consume('fixture', method, 'items', changed), /native replay/);
        }
    }
}

{
    const history = createCallbackHistory();
    // Scalar states and strings containing JSON must never share a replay entry.
    const values = [undefined, null, 'null', false, 'false', 0, '0', [], '[]', {}, '{}', ':{}', [1], '[1]'];
    const entry = {}, historyKeys = ['monsterAt','map.isLit','moves','yn'];
    history.begin(entry, {});
    for (const name of historyKeys) for (const value of values) history.note('fixture', name, [], value);
    history.end(entry);
    const playback = callbackPlayback();
    playback.start(entry);
    for (const name of historyKeys) for (const value of values)
        assert.deepEqual(playback.consume('fixture',name,''),value);
    playback.finish();
    for (const method of ['get', 'set']) {
        const entry = {};
        history.begin(entry, {});
        for (const value of values) history.note('fixture', method, 'same', value);
        history.end(entry);
        assert.equal(new Set(entry.callback.calls).size, values.length);
        const replay = callbackPlayback();
        replay.start(entry);
        for (const value of values) replay.consume('fixture', method, 'same', structuredClone(value));
        replay.finish();
    }
}

{
    const history = createCallbackHistory();
    const scan = Array.from({length:260}, (_, i) => 'square' + i);
    const full = Array.from({length:1024}, (_, i) => 'map' + i);
    function record(keys, key = 'event:end_turn') {
        const entry = {key};
        history.begin(entry, {});
        for (const name of keys) history.note('fixture', 'get', name, name);
        history.end(entry);
        return entry;
    }
    function replay(entry, keys) {
        const playback = callbackPlayback();
        playback.start(entry);
        for (const name of keys) playback.consume('fixture', 'get', name, name);
        playback.finish();
    }
    const unusual = ['__proto__', 'constructor', 'toString', '__proto__'];
    const paused = {};
    history.begin(paused, {});
    history.pause();
    history.note('fixture', 'objects_at', [1, 2], []);
    history.note('fixture', 'get', 'ignored', 0);
    history.resume(paused);
    for (const name of unusual) history.note('fixture', 'get', name, name);
    history.end(paused);
    replay(paused, unusual);
    assert.equal(paused.callback.calls[0], paused.callback.calls[3]);
    record(scan);
    const keys = ['changed', ...scan.slice(4)], entry = record(keys);
    record(scan.map(name => 'different' + name));
    replay(entry, keys);
    for (const wrong of [keys.slice(0,1), keys.slice(0,-1), [...keys,'extra'], ['changed','different',...keys.slice(2)]])
        assert.throws(() => replay(entry, wrong), /native replay/);
    // Aligned, shifted in both directions, isolated, and aligned again.
    const mixed = [...scan.slice(0,50),'added',...scan.slice(50,100),scan[173],
        ...scan.slice(105,150),'a','b','c',...scan.slice(150)];
    const combined = record(mixed);
    assert.ok(combined.callback.shared);
    replay(combined, mixed);
    for (const n of [49,50,51,101,102,146,149,150,mixed.length-1])
        assert.throws(() => replay(combined, mixed.slice(0,n)), /native replay/);
    // A full scan and a local scan share the event but visit different squares.
    for (let i = 0; i < 4500; i++) {
        const squares = i % 2 ? scan : full;
        const recorded = record(squares);
        assert.ok(recorded.callback);
        if (i >= 4498) replay(recorded, squares);
    }
    // Fork before exhaustion, then restore the other branch's budget.
    const large = Array.from({length:1200}, (_,i) => 'x'.repeat(2048) + i);
    const future = record(large);
    assert.ok(future.callback);
    history.resumeBudget([entry]);
    const fork = record(keys);
    assert.ok(fork.callback.bytes < future.callback.bytes);
    history.resumeBudget([entry, future]);
    assert.ok(record(full).callback.bytes > future.callback.bytes);
    replay(fork, keys);
    replay(future, large);
    // Distinct long event names retain separate samples under the same journal budget.
    let exhausted = false;
    for (let i = 0; i < 2400 && !exhausted; i++)
        exhausted = !record(scan, 'x'.repeat(4096) + i).callback;
    assert.ok(exhausted);
    assert.equal(record(scan).callback, undefined);
    history.resumeBudget([entry]);
    const branch = record(full);
    assert.ok(branch.callback.bytes > entry.callback.bytes);
    replay(branch, full);
    replay(entry, keys);
}

// Rewinding a large suffix must release its slots from every retained
// checkpoint. A still-redoable entry keeps the original table.
{
    const history = createCallbackHistory(), replay = callbackPlayback();
    function record(value) {
        const entry = {};
        history.begin(entry, {});
        history.note('fixture', 'get', 'item', value);
        history.end(entry);
        return entry;
    }
    const first = record(1), second = record(2), payload = 'x'.repeat(4800000), future = record(payload);
    history.resumeBudget([first,second]);
    const fork = record(3);
    assert.equal(first.callback.pool, second.callback.pool);
    assert.equal(first.callback.pool.length, 2);
    assert.notEqual(first.callback.pool, future.callback.pool);
    for (const [entry,value] of [[future,payload],[fork,3],[second,2],[first,1]]) {
        replay.start(entry);
        replay.consume('fixture','get','item',value);
        replay.finish();
    }
}

{
    // A repeated scan fits even when its unshared list would exceed the journal.
    const history = createCallbackHistory(), replay = callbackPlayback();
    function record(length, payload = '') {
        const entry = {key:'event:end_turn'};
        history.begin(entry, payload);
        for (let i = 0; i < length; i++) history.note('fixture','get','square',1);
        history.end(entry);
        return entry;
    }
    const first = record(1600);
    record(0, 'a'.repeat((16 * 1024 * 1024 - first.callback.bytes - 512) / 2));
    const repeat = record(1600);
    assert.equal(repeat.callback.calls, first.callback.calls);
    replay.start(repeat);
    for (let i = 0; i < 1600; i++) replay.consume('fixture','get','square',1);
    replay.finish();
    assert.equal(record(0, 'x'.repeat(256)).callback, undefined);
}

{
    // Retain twenty separately recorded floor scans in the callback journal.
    // Most squares have the same answer. Each query still has a distinct owner and position.
    const history = createCallbackHistory(), playback = callbackPlayback();
    for (let i = 0; i < 20; i++) {
        const id = 'fixture' + i, entry = {key:'event:end_turn'};
        history.begin(entry, {});
        for (let x = 1; x < 80; x++) for (let y = 0; y < 21; y++)
            history.note(id, 'objects_at', [x,y], x === 2 && y === i ? [{oid:i}] : []);
        history.end(entry);
        assert.ok(entry.callback, 'lost floor scan for ' + id);
        playback.start(entry);
        for (let x = 1; x < 80; x++) for (let y = 0; y < 21; y++) {
            const items = playback.consume(id, 'objects_at', callbackArguments([x,y],0));
            assert.deepEqual(items, x === 2 && y === i ? [{oid:i}] : []);
        }
        playback.finish();
    }
}

{
    // A pile of named objects can move through many squares. Each callback still owns its exact query.
    const history = createCallbackHistory(), replay = callbackPlayback(), entries = [];
    const pile = Array.from({length:6}, (_,i) => ({oid:i+1, called:'supplies'.repeat(30)}));
    for (let i = 0; i < 1659; i++) {
        const entry = {key:'event:end_turn'}, square = [1 + i % 79, Math.floor(i / 79)];
        history.begin(entry, {});
        history.note('fixture', 'objects_at', square, pile);
        history.end(entry);
        assert.ok(entry.callback);
        entries.push([entry,callbackArguments(square,0)]);
    }
    for (const [entry,key] of entries) {
        replay.start(entry);
        const answer = replay.consume('fixture','objects_at',key);
        assert.deepEqual(answer,pile);
        answer[0].called = null;
        replay.finish();
    }
    replay.start(entries[0][0]);
    assert.throws(() => replay.consume('fixture','objects_at',entries[1][1]), /native replay/);
}

// A lossy answer must force native replay even after a valid tile in the same scan.
for (const quantity of [undefined, -0, NaN, Infinity, -Infinity]) {
    const history = createCallbackHistory(), entry = {};
    history.begin(entry, {});
    history.note('fixture', 'map.getmap', [1,2], {typ:24, flags:{}});
    history.note('fixture', 'objects_at', [1,2], [{quantity}]);
    history.end(entry);
    assert.equal(entry.callback, undefined);
}

{
    // Changing map scans can share tile values, never the module's mutable results.
    const history = createCallbackHistory(), replay = callbackPlayback(), entries = [];
    const tile = {typ:24, typ_name:'room', mapchr:'.', glyph:2521, seenv:255, horizontal:false,
        lit:false, waslit:true, edge:false, candig:true, has_trap:false, flags:{open:false}};
    for (let turn = 0; turn < 10; turn++) {
        const entry = {key:'event:end_turn'};
        history.begin(entry, {turn});
        for (let y = 0; y < 21; y++) for (let x = 1; x < 80; x++) {
            const view = {...tile, roomno:(x + turn) % 5, flags:{...tile.flags}};
            history.note('fixture','map.getmap',[x,y],view);
            view.flags.open = true;
        }
        history.end(entry);
        assert.ok(entry.callback, 'lost map scan at turn ' + turn);
        entries.push(entry);
    }
    for (const [turn, entry] of entries.entries()) {
        replay.start(entry);
        for (let y = 0; y < 21; y++) for (let x = 1; x < 80; x++) {
            const view = replay.consume('fixture','map.getmap',callbackArguments([x,y],0));
            assert.deepEqual(view,{...tile, roomno:(x + turn) % 5});
            view.roomno = -1;
            view.flags.open = true;
        }
        replay.finish();
    }
}

{
    // Walking back and forth should retain both hero views across hundreds of callbacks.
    const history = createCallbackHistory(), playback = callbackPlayback(), entries = [];
    const inventory = Array.from({length:32}, (_, oid) => ({oid, called:'a stack of arrows', quantity:10}));
    for (let turn = 0; turn < 1500; turn++) {
        const entry = {key:'event:end_turn'};
        history.begin(entry, {turn});
        history.note('fixture', 'hero', [], {x:10 + turn % 2, inventory});
        history.end(entry);
        assert.ok(entry.callback, 'lost callback at turn ' + turn);
        entries.push(entry);
    }
    for (const [turn, entry] of entries.entries()) {
        playback.start(entry);
        const view = playback.consume('fixture', 'hero', '');
        assert.equal(view.x, 10 + turn % 2);
        assert.equal(view.inventory[0].quantity, 10);
        view.inventory[0].quantity = 0;
        playback.finish();
    }
}

// A changing position should not charge the whole pack on every move.
{
    const history = createCallbackHistory(), playback = callbackPlayback(), entries = [];
    const inventory = Array.from({length:52}, (_, oid) => ({oid, quantity:1, called:'a stack of arrows'}));
    for (let turn = 0; turn < 1500; turn++) {
        const entry = {key:'event:cmd_before'}, x = turn % 79 + 1, y = Math.floor(turn / 79);
        inventory[0].quantity = turn % 5;
        history.begin(entry, 'move');
        history.note('fixture', 'hero', [turn % 3], {x, y, inventory});
        history.end(entry);
        assert.ok(entry.callback, 'lost moving hero at turn ' + turn);
        entries.push(entry);
    }
    for (const [turn, entry] of entries.entries()) {
        playback.start(entry);
        const hero = playback.consume('fixture', 'hero', JSON.stringify([turn % 3]));
        assert.equal(hero.x, turn % 79 + 1);
        assert.equal(hero.inventory[0].quantity, turn % 5);
        hero.inventory[0].quantity = -1;
        playback.finish();
    }
}

// Two listeners alternate forward, reverse and column scans of the same
// map. A changing state write must not be shared with a prior turn.
{
    const history = createCallbackHistory(), replay = callbackPlayback();
    for (let turn = 0; turn < 1500; turn++) {
        const entry = {key:'event:end_turn'}, owner = 'module' + turn % 2;
        const order = Math.floor(turn / 2) % 3;
        const square = i => String(order === 2 ? i % 21 * 79 + Math.floor(i / 21) : order ? 1658 - i : i);
        history.begin(entry, {turn});
        for (let i = 0; i < 1659; i++) history.note(owner,'objects_at',square(i),[]);
        history.note(owner,'set','turn',turn);
        history.end(entry);
        assert.ok(entry.callback, 'lost alternating scan at turn ' + turn);
        if (turn < 1494) continue;
        replay.start(entry);
        for (let i = 0; i < 1659; i++) assert.deepEqual(replay.consume(owner,'objects_at',square(i)),[]);
        replay.consume(owner,'set','turn',turn);
        replay.finish();
    }
}

// Conditional state reads in the middle of a map scan shift later queries.
for (const period of [1659, 5]) {
    const history = createCallbackHistory(), entries = [];
    function scan(turn, square, read) {
        for (let i = 0; i < 1659; i++) {
            square(String(i % period));
            // Repeated changes must still share the rest of each row after eight misses.
            if (i % 79 === 78 && turn % 2) read('seen');
            if (i === 1155 && turn % 3) read('late');
        }
    }
    for (let turn = 0; turn < 1500; turn++) {
        const entry = {key:'event:end_turn'};
        history.begin(entry, {turn});
        scan(turn, key => history.note('fixture','objects_at',key,[]),
            key => history.note('fixture','get',key,true));
        history.end(entry);
        assert.ok(entry.callback, 'lost shifted scan at turn ' + turn);
        entries.push(entry);
    }
    for (const turn of [0, 1, 2, 3, 1499]) {
        const replay = callbackPlayback();
        replay.start(entries[turn]);
        scan(turn, key => assert.deepEqual(replay.consume('fixture','objects_at',key),[]),
            key => replay.consume('fixture','get',key,true));
        replay.finish();
    }
    for (const wrong of [0, 2, 3]) {
        const replay = callbackPlayback();
        replay.start(entries[1]);
        assert.throws(() => scan(wrong, key => replay.consume('fixture','objects_at',key),
            key => replay.consume('fixture','get',key,true)), /native replay/);
    }
}

// Two adjacent changed squares per row leave every later position aligned.
{
    const history = createCallbackHistory();
    for (let turn = 0; turn < 360; turn++) {
        const entry = {key:'event:end_turn'};
        history.begin(entry, {});
        for (let i = 0; i < 1659; i++)
            history.note('fixture', 'objects_at', String(i), turn % 2 && i % 79 < 2 ? [1] : []);
        history.end(entry);
        assert.ok(entry.callback, 'lost adjacent changes at turn ' + turn);
    }
}

// Both ends grow when the middle square changes. A repeated row also has
// multiple possible matches for its midpoint, including the correct one.
for (const repeated of [false, true]) {
    const history = createCallbackHistory();
    const key = i => String(repeated ? i % 79 : i);
    for (let turn = 0; turn < 355; turn++) {
        const entry = {key:'event:end_turn'}, shifted = !repeated && turn % 2;
        history.begin(entry, {});
        if (shifted) history.note('probe','get','hits',turn);
        for (let i = 0; i < 1659; i++)
            history.note('probe','objects_at',key(i), i === 829 && shifted ? [1] : []);
        if (shifted) history.note('probe','get','hits',turn);
        history.end(entry);
        assert.ok(entry.callback, 'lost scan at turn ' + turn);
        if (turn !== 353) continue;
        const replay = callbackPlayback();
        replay.start(entry);
        if (shifted) replay.consume('probe','get','hits',turn);
        for (let i = 0; i < 1659; i++)
            assert.deepEqual(replay.consume('probe','objects_at',key(i)), i === 829 && shifted ? [1] : []);
        if (shifted) replay.consume('probe','get','hits',turn);
        replay.finish();
    }
}

{
    // A changing prefix and suffix must not force a complete copy of each scan.
    const history = createCallbackHistory();
    // An object appears halfway through the map and stays there.
    // A second object moves between two stable stretches of the scan.
    const square = (x, turn) => x === 254 || x === 133 + turn % 51 ? [turn] : x === 127 && turn >= 3 ? [3] : [];
    function scan(turn) {
        const entry = {key:'event:end_turn'};
        history.begin(entry, {});
        for (let i = 0; i < turn % 3; i++) history.note('fixture', 'get', 'prefix', i);
        for (let x = 0; x < 256; x++)
            history.note('fixture', 'objects_at', String(x), square(x, turn));
        history.note('fixture', 'set', 'turn', turn);
        history.end(entry);
        return entry;
    }
    function replay(entry, turn) {
        const playback = callbackPlayback();
        playback.start(entry);
        for (let i = 0; i < turn % 3; i++) playback.consume('fixture', 'get', 'prefix', i);
        for (let x = 0; x < 256; x++)
            assert.deepEqual(playback.consume('fixture', 'objects_at', String(x)), square(x, turn));
        playback.consume('fixture', 'set', 'turn', turn);
        playback.finish();
    }
    const first = scan(0), second = scan(1);
    for (let i = 2; i < 3300; i++) {
        const entry = scan(i);
        assert.ok(entry.callback);
        if (i % 103 === 0) replay(entry, i);
    }
    replay(first, 0);
    replay(second, 1);
    replay(scan(3301), 3301);
}

// One changing square per row cycles through all 79 playable columns.
// A 4 MiB history used to run out before the last turn.
{
    const history = createCallbackHistory(), entries = [];
    function scan(turn) {
        const entry = {key:'event:end_turn'};
        history.begin(entry, {turn});
        for (let i = 0; i < 1659; i++)
            history.note('fixture', 'objects_at', String(i), (i + turn) % 79 ? [] : [1]);
        history.end(entry);
        assert.ok(entry.callback, 'lost rotating scan at turn ' + turn);
        return entry;
    }
    for (let turn = 0; turn < 4000; turn++) entries.push(scan(turn));
    assert.equal(entries[1].callback.calls, entries[80].callback.calls);
    assert.notEqual(entries[1].callback.calls, entries[2].callback.calls);
    for (const turn of [0, 1, 2, 79, 80, 3999]) {
        const replay = callbackPlayback();
        replay.start(entries[turn]);
        for (let i = 0; i < 1659; i++)
            assert.deepEqual(replay.consume('fixture', 'objects_at', String(i)), (i + turn) % 79 ? [] : [1]);
        replay.finish();
    }
}

// A long game records more than 65,536 distinct calls. Scans after that still find theirs.
{
    const history = createCallbackHistory();
    function scan(first, count) {
        const entry = {key:'event:end_turn'};
        history.begin(entry, {});
        for (let i = 0; i < count; i++) history.note('fixture', 'objects_at', String(first + i), []);
        history.end(entry);
        assert.ok(entry.callback, 'lost scan at call ' + first);
        return entry;
    }
    for (let i = 0; i < 70; i++) scan(i * 1000, 1000);
    const late = scan(70000, 40), replay = callbackPlayback();
    assert.ok(late.callback.calls[0] > 65535);
    replay.start(late);
    for (let i = 0; i < 40; i++) assert.deepEqual(replay.consume('fixture', 'objects_at', String(70000 + i)), []);
    replay.finish();
}

// Four listeners query the same squares. Preserve the owner and async result.
{
    const history = createCallbackHistory(), replay = callbackPlayback();
    const entry = {key:'event:end_turn'};
    function visit(check) {
        for (const id of ['a','b','c','d'])
            for (let x = 1; x < 80; x++) for (let y = 0; y < 21; y++) {
                const key = callbackArguments([x,y],0);
                check(id, 'map.isLit', key, x > y);
                check(id, 'map.canSee', key, y === x, true);
                check(id, 'monsterAt', key, null);
            }
    }
    history.begin(entry, {});
    visit(history.note.bind(history));
    history.end(entry);
    assert.ok(entry.callback);
    replay.start(entry);
    const pending = [];
    visit((id, method, key, expected, asyncResult) => {
        const result = replay.consume(id, method, key);
        if (asyncResult) pending.push(result.then(value => assert.equal(value, expected)));
        else assert.equal(result, expected);
    });
    await Promise.all(pending);
    replay.finish();
}

// A scan which revisits a different square once every eleven queries
// previously lost its callback on turn 320. Rewind across the sample limit.
{
    const history = createCallbackHistory(), replay = callbackPlayback(), entries = [];
    function scan(turn, visit) {
        for (let i = 0; i < 1659; i++) {
            const square = i % 11 ? i : (i + turn) % 1659;
            visit(callbackArguments([1 + square % 79, Math.floor(square / 79)], 0));
        }
    }
    for (let turn = 0; turn < 1100; turn++) {
        const entry = {key:'event:end_turn'};
        history.begin(entry, {turn});
        scan(turn, key => history.note('fixture', 'map.isLit', key, Boolean(key % 2)));
        history.end(entry);
        assert.ok(entry.callback, 'lost shifted square at turn ' + turn);
        entries.push(entry);
    }
    for (const turn of [1099,320,319,1,0]) {
        replay.start(entries[turn]);
        scan(turn, key => assert.equal(replay.consume('fixture', 'map.isLit', key), Boolean(key % 2)));
        replay.finish();
    }
}

// Two listeners scan changing lighting over a full Undo window. With the
// quarter-size cutoff, turn 129 exhausted the journal and forced native replay.
// A permanent lighting change followed by sparse updates needs a second
// baseline. A fixed half-size cutoff lost the callback at turn 318.
// Alternating scenes need the closer of the two references. First-fit
// dropped the callback at turn 138 when every fourth tile changed by scene.
for (const [period, last, alternating] of [[5,250],[53,600],[5,250,true]]) {
    const history = createCallbackHistory(), entries = [], replay = callbackPlayback();
    function scan(turn, visit) {
        let seed = turn;
        for (const id of ['east','west']) for (let y = 0; y < 21; y++) for (let x = 1; x < 80; x++) {
            const key = callbackArguments([x,y], 0);
            if (key % period === 0) seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
            const fixed = period === 53 && key % 5 === 0;
            const changed = key % period === Math.floor(seed * period / 2 ** 32);
            const inverted = alternating && turn % 2 && key % 4 === 0;
            visit(id, key, turn > 0 && (fixed || (inverted ? !changed : changed)));
        }
    }
    for (let t = 0; t <= last; t++) {
        const entry = {key:'event:end_turn'};
        history.begin(entry, {t});
        scan(t, (id, key, lit) => history.note(id, 'map.isLit', key, lit));
        history.end(entry);
        assert.ok(entry.callback, 'lost two-listener scan at turn ' + t);
        entries.push(entry);
    }
    for (let t = last; t >= 0; t--) {
        replay.start(entries[t]);
        scan(t, (id, key, lit) => assert.equal(replay.consume(id, 'map.isLit', key), lit));
        replay.finish();
    }
}

// Three scenes with frequent changes previously lost callbacks after
// 134–244 checkpoints. Replay each listener across the entire Undo window.
for (const period of [3,4,5,7,10]) {
    const history = createCallbackHistory(), entries = [], replay = callbackPlayback();
    function scan(turn, visit) {
        let seed = turn;
        for (const id of ['east','west']) for (let y = 0; y < 21; y++) for (let x = 1; x < 80; x++) {
            const key = callbackArguments([x,y], 0);
            if (key % 4 === 0) seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
            const scene = turn % 3 && key % period === turn % 3;
            visit(id, key, turn > 0 && (!!scene !== (key % 4 === seed >>> 30)));
        }
    }
    for (let t = 0; t <= 250; t++) {
        const entry = {key:'event:end_turn'};
        history.begin(entry, {t});
        scan(t, (id, key, lit) => history.note(id, 'map.isLit', key, lit));
        history.end(entry);
        assert.ok(entry.callback, 'lost three-scene scan at turn ' + t);
        entries.push(entry);
    }
    for (let t = 250; t >= 0; t--) {
        replay.start(entries[t]);
        scan(t, (id, key, lit) => assert.equal(replay.consume(id, 'map.isLit', key), lit));
        replay.finish();
    }
}

// One changing query in each group of eleven leaves short aligned runs.
// Check both sides of the journal's sample limit and replay older entries.
{
    const history = createCallbackHistory(), replay = callbackPlayback(), entries = [];
    function scan(turn, visit) {
        let seed = turn;
        for (let i = 0; i < 1659; i++) {
            if (i % 11 === 0) seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
            visit(String(i), turn > 0 && i % 11 === Math.floor(11 * seed / 2 ** 32));
        }
    }
    for (let turn = 0; turn < 1100; turn++) {
        const entry = {key:'event:end_turn'};
        history.begin(entry, {turn});
        scan(turn, (key, lit) => history.note('fixture', 'map.isLit', key, lit));
        history.end(entry);
        assert.ok(entry.callback, 'lost lighting scan at turn ' + turn);
        entries.push(entry);
    }
    for (const turn of [0, 1, 252, 1099]) {
        replay.start(entries[turn]);
        scan(turn, (key, lit) => assert.equal(replay.consume('fixture', 'map.isLit', key), lit));
        replay.finish();
    }
}

// Evicting a lookup candidate must not change old branches or their payloads.
{
    const history = createCallbackHistory(), entries = [];
    for (let turn = 0; turn < 160; turn++) {
        const entry = {key:'event:end_turn'};
        history.begin(entry, {turn});
        for (let i = 0; i < 40; i++) history.note('fixture', 'get', String(i), i === 20 ? turn : i);
        history.end(entry);
        entries.push(entry);
    }
    for (const turn of [1, 159, 2, 129]) {
        const replay = callbackPlayback();
        replay.start(entries[turn]);
        for (let i = 0; i < 40; i++) replay.consume('fixture', 'get', String(i), i === 20 ? turn : i);
        replay.finish();
    }
}

const source = new URL('../phase2/extensions/quendor/', import.meta.url);
const files = Object.fromEntries(readdirSync(source, { recursive: true })
    .filter(name => name === 'module.json' || name.endsWith('.mjs'))
    .map(name => [name, readFileSync(new URL(name, source), 'utf8')]));
const quendor = { id: 'quendor', entry: 'index.mjs', files };
const simple = { id: 'simple', entry: 'start.mjs', files: {
    'module.json': JSON.stringify({id:'simple',name:'Simple',version:2,description:'',defaultEnabled:true,entry:'start.mjs'}),
    'start.mjs': "import { value } from './lib/init.mjs'; export function install(api) { " +
        "api.state.set('base',value); api.on('cmd_before', cmd => cmd === 'foo' ? 'handled' : undefined); }",
    'lib/init.mjs': 'export const value = {nested:[1,2]};'
} };
// Manifest labels allow printable ASCII including space and tilde.
{
    const probe = structuredClone(simple);
    const manifest = JSON.parse(probe.files['module.json']);
    function load(overrides) {
        probe.files['module.json'] = JSON.stringify({...manifest, ...overrides});
        return createExtensionCatalogue([probe]);
    }
    load({name:' ~'.repeat(30), description:'x'.repeat(160)});
    for (const name of ['', 'x'.repeat(61), 'a\n', 123])
        assert.throws(() => load({name}), /invalid name/);
    for (const description of ['x'.repeat(161), 'é', null])
        assert.throws(() => load({description}), /invalid description/);
}
// A caller can edit either copy without changing later replay imports.
{
    const input = structuredClone(simple);
    const catalogue = createExtensionCatalogue([input]);
    input.id = 'changed';
    input.files['start.mjs'] = '';
    const [selected] = catalogue.enabledConfig();
    assert.deepEqual(selected, simple);
    selected.entry = 'other.mjs';
    delete selected.files['module.json'];
    assert.deepEqual(catalogue.enabledConfig(), [simple]);
    assert.throws(() => createExtensionCatalogue([{...simple, files:{...simple.files, 'x.mjs':{}}}]), /UTF-8 text/);
}
const catalog = createExtensionCatalogue([quendor, simple]);
assert.equal(catalog.optionValue(), 'simple');
const errors = [];
catalog.parseOption('mods:simple + QUENDOR simple missing MISSING', e => errors.push(e));
assert.equal(catalog.optionValue(), 'quendor simple');
assert.deepEqual(errors, ["mods: no extension named 'missing'"]);
catalog.parseOption('!mods');
assert.equal(catalog.optionValue(), 'simple');
catalog.parseOption('mods:none + NONE', e => assert.fail(e));
assert.equal(catalog.optionValue(), 'none');
{
    const other = structuredClone(quendor);
    other.id = 'second';
    other.files['module.json'] = JSON.stringify({...JSON.parse(other.files['module.json']), id:other.id});
    const both = createExtensionCatalogue([quendor, other]), conflicts = [];
    both.parseOption('mods:second QUENDOR+Second quendor', e => conflicts.push(e));
    assert.equal(both.optionValue(), 'second');
    assert.deepEqual(conflicts, ["mods: 'quendor' replaces the same branch as 'second'"]);
    both.selectFromMenu(['second', 'quendor']);
    assert.equal(both.optionValue(), 'quendor');
}
catalog.selectFromMenu(['quendor','simple']);
const namespaces = await buildExtensionImports(catalog.enabledConfig());
const installed = catalog.install(namespaces,{});
assert.deepEqual(installed.notices.map(n => n.title), ['The Zork license (MIT).', 'The Adventure license (BSD 2-Clause).']);
for (const namespace of [undefined, null, true, ['fixture']]) {
    const invalid = new Map([['simple', {...namespaces.get('simple'), content:{namespace, objects:[], monsters:[]}}]]);
    assert.throws(() => createExtensionCatalogue([simple]).install(invalid, {}), /namespace/);
}
for (const group of ['objects','monsters','artifacts']) {
    const content = {namespace:'fixture', [group]:[{id:['fixture:sample']}]};
    const invalid = new Map([['simple', {...namespaces.get('simple'), content}]]);
    assert.throws(() => createExtensionCatalogue([simple]).install(invalid, {}), /invalid or duplicate .* id/);
}
for (const notices of [null, [{title:'', text:''}], [{title:'License', text:'x'.repeat(80)}],
    [{title:'License', text:'ok\nnot printable\t'}]]) {
    const invalid = new Map([['simple', {...namespaces.get('simple'), notices}]]);
    assert.throws(() => createExtensionCatalogue([simple]).install(invalid, {}), /notice/);
}
for (const levels of [null, [], {'../oracle'() {}}, {oracle: 1}]) {
    const invalid = new Map([['simple', {...namespaces.get('simple'), levels}]]);
    assert.throws(() => createExtensionCatalogue([simple]).install(invalid, {}), /level/);
}
const state = catalog.exportState();
{
    const floor = {id:'first', completionState:'solved', build() {}};
    function installFloors(first, second, conducts, branch) {
        const definition = {id:'test', displayName:'Test', nativeRole:'sokoban', direction:'up', conducts, levels:[
            {...floor, ...first}, {...floor, id:'second', completionState:'second_solved', ...second}
        ], ...branch};
        return createExtensionCatalogue([simple]).install(new Map([['simple',
            {...namespaces.get('simple'), definition}]]), {});
    }
    for (const branch of [{extra:true}, {id:'Bad'}, {displayName:''}, {rulesName:'bad\tname'}])
        assert.throws(() => installFloors({}, {}, undefined, branch), /definition/);
    for (const level of [{extra:true}, {displayName:'x'.repeat(41)}])
        assert.throws(() => installFloors(level, {}), /level/);
    for (const waterNames of [[], [{name:' sea'}], [{name:'sea',area:[0,0,80,20]}], [{name:'sea',area:[1,8,2,7]}]])
        assert.throws(() => installFloors({waterNames}, {}), /waterNames/);
    installFloors({waterNames:[{name:'shallow sea',area:[0,0,79,20]}, {name:'sea'}]}, {});
    for (const completionState of [undefined, null, '!', 12])
        assert.throws(() => installFloors({completionState}, {}), /completionState/);
    assert.throws(() => installFloors({}, {completionState:'solved'}), /completionState/);
    const conduct = {state:'used_raft', text:'raftless'};
    installFloors({}, {}, [conduct]);
    assert.throws(() => installFloors({}, {}, [conduct, conduct]), /conduct state/);
    assert.throws(() => installFloors({}, {}, [{...conduct, state:'solved'}]), /completionState/);
    assert.throws(() => installFloors({}, {}, [{...conduct, text:''}]), /conduct text/);
    assert.throws(() => installFloors({}, {}, Array(5).fill(conduct)), /conducts/);
    for (const id of ['oracle','rogue','medusa','medusa-1','soko3-2','minetn-7'])
        assert.throws(() => installFloors({id}, {}), /invalid level/);
    installFloors({id:'medusa-5'}, {id:'quarry-1'});
    for (const field of ['floatState','reflectionState','stashState']) {
        assert.throws(() => installFloors({[field]:'A'}, {}), new RegExp(field));
        assert.throws(() => installFloors({[field]:'shared'}, {[field]:'shared'}), new RegExp(field));
        installFloors({[field]:'first_key'}, {[field]:'second_key'});
    }
}
assert.deepEqual(state.modules.map(m=>m.id),['quendor','simple']);
assert.deepEqual([state.objectTypes.length,state.monsterTypes.length,state.artifactTypes.length],[6,5,1]);
assert.equal(state.moduleState.quendor.schema_version,5);
assert.deepEqual(state.moduleState.simple.base,{nested:[1,2]});
assert.equal(installed.definitions.get('quendor').levels.length,5);
state.moduleState.simple.base.nested[0]=42;
assert.equal(catalog.exportState().moduleState.simple.base.nested[0],1);
const reordered = structuredClone(state);
reordered.modules = reordered.modules.map(row => Object.fromEntries(Object.entries(row).reverse()));
catalog.restoreState(reordered);
reordered.modules.reverse();
assert.throws(() => catalog.restoreState(reordered), /extension identities/);
catalog.restoreState(state);
assert.equal(catalog.exportState().moduleState.simple.base.nested[0],42);
const restoreCommand=installed.captureCommand(), sampleState=installed.apis.get('simple').state;
{
    const rebuilt = createExtensionCatalogue([quendor]);
    rebuilt.selectFromMenu(['quendor']);
    const other = rebuilt.install(namespaces, {});
    installed.shareCommandState(other);
    assert.equal(other.captureCommand(), restoreCommand);
    other.writeState('quendor', 'marker', 7);
    const labeled = installed.captureCommand();
    assert.notEqual(labeled, restoreCommand);
    other.writeState('simple', 'branch', 1);
    const restoreFirst = other.captureCommand();
    assert.notEqual(labeled, restoreFirst);
    other.writeState('simple', 'branch', 1);
    assert.equal(installed.captureCommand(), restoreFirst);
    installed.writeState('quendor', 'marker', 8);
    sampleState.set('branch', 2);
    sampleState.set('branch', 3);
    const restoreSecond = installed.captureCommand();
    for (const [restore, marker, branch] of [[restoreFirst, 7, 1], [restoreCommand, undefined, undefined], [restoreSecond, 8, 3]]) {
        restore();
        assert.equal(other.captureCommand(), restore);
        assert.equal(other.readState('quendor', 'marker'), marker);
        assert.equal(installed.readState('quendor', 'marker'), marker);
        assert.equal(other.readState('simple', 'branch'), branch);
        assert.equal(sampleState.get('branch'), branch);
    }
    restoreCommand();
}
const original=sampleState.get('base');
sampleState.set('__host_enabled',false);
sampleState.set('otherFalse',false);
const marked = catalog.exportState();
assert.equal(marked.moduleState.simple.__host_enabled,true);
assert.equal(sampleState.get('__host_enabled'),false);
catalog.restoreState(marked);
assert.equal(sampleState.get('otherFalse'),false);
assert.equal(sampleState.get('__host_enabled'),true);
sampleState.set('base',{nested:[3]});
original.nested[0]=5;
restoreCommand();
assert.deepEqual(sampleState.get('base'),{nested:[42,2]});
sampleState.set('base',[]);
restoreCommand();
assert.deepEqual(sampleState.get('base'),{nested:[42,2]});
state.moduleState.quendor.schema_version=99;
assert.throws(()=>catalog.restoreState(state),/99.*5/);
const single=createExtensionCatalogue([simple]);
single.install(namespaces,{});
assert.equal(await single.installed.dispatch('cmd_before','foo'),'handled');
assert.equal(await single.installed.dispatch('cmd_before','bar'),undefined);
assert.throws(()=>createExtensionCatalogue([{...simple,invalid:true}]),/expected id, entry and files/);
{
    const entry='lib/.mjs', manifest={...JSON.parse(simple.files['module.json']),entry};
    const record={id:simple.id,entry,files:{'module.json':JSON.stringify(manifest),
        [entry]:"import { value } from '../.mjs'; export function install(api){api.state.set('answer',value);}",
        '.mjs':'export const value=42;'}};
    for(let load=0;load<2;load++){
        const catalog=createExtensionCatalogue([record]);
        catalog.install(await buildExtensionImports(catalog.enabledConfig()),{});
        assert.equal(catalog.installed.apis.get(simple.id).state.get('answer'),42);
    }
}
// A shared dependency runs once per game. Named and side-effect imports
// must run in source order on the first native load and on every replay.
{
    const record = {id:'ordered',entry:'entry.mjs',files:{
        'log.mjs': "export const events = ['log'];",
        'first.mjs': "import {events} from './log.mjs'; events.push('first');",
        'second.mjs': "import {events} from './log.mjs'; events.push('second'); export const list = events;",
        'last.mjs': "import {events} from './log.mjs'; events.push('last');",
        'entry.mjs': `import './first.mjs';
            import {list as items} from './second.mjs';
            import {} from './last.mjs';
            import './first.mjs';
            items.push('entry');
            export const order = items;`
    }};
    for (let i=0;i<4;i++) {
        const {order} = (await buildExtensionImports([record])).get(record.id);
        assert.deepEqual(order,['log','first','second','last','entry']);
        order.push('previous game');
    }
}
// Only literal module requests are rewritten, even with comments or attributes.
{
    const tree = source => ({id:'test',entry:'index.mjs',files:{
        'index.mjs':source, 'lib.mjs':'export const x=17;'
    }});
    for (const source of [
        "import { x /* 'ignored' */ } from './lib.mjs'; export const get=()=>({x})",
        "export const get=()=>import( './lib.mjs' )",
        "const o={import(x){return x},return:34}; export const get=async()=>({x:o.import(o.return / 2)})",
        "export const get=async()=>({x:Number(`before${`${(await import('./lib.mjs')).x}`}`.slice(6))})",
        "export default /[/']import('ignored')/; export const get=()=>import('./lib.mjs')",
        "export * as ns from './lib.mjs'; export const get=()=>import('./lib.mjs')",
        "import\u2028{ x } from './lib.mjs'; export const get=()=>({x})",
        "export const get=()=>import(/* before */ './li\\x62.mjs' /* after */, {with:{}})",
        "export { x as getValue } from './lib.mjs'; export const get=()=>import('./lib.mjs')"
    ]) {
        const record = tree(source);
        for (let i=0;i<3;i++) {
            const module = (await buildExtensionImports([record])).get(record.id);
            assert.equal((await module.get()).x,17);
            if (source.includes('getValue')) assert.equal(module.getValue,17);
        }
    }
    await assert.rejects(buildExtensionImports([tree("const path='./lib.mjs'; const promise=import(path)\n{}")]), /relative/);
    for (const request of ["'./lib' + '.mjs'", "'..\\x2foutside.mjs'", "'./missing.mjs'"])
        await assert.rejects(buildExtensionImports([tree("export const get=()=>import( "+request+" )")]),
            /relative|leaves module tree|missing import/);
}
for(const request of ['node:fs','../escape.mjs','./absent.mjs']){
    const invalid={...simple,files:{...simple.files,'start.mjs':`import ${JSON.stringify(request)};`}};
    await assert.rejects(buildExtensionImports([invalid]),/relative|leaves module tree|missing import/);
}

// The saved state and the callback replay must both use JSON property names.
{
    const history = createCallbackHistory(), replay = callbackPlayback(), entry = {};
    const id = 'numeric', namespaces = new Map([[id,{install(){}}]]);
    const open = observer => installExtensions([{id}], namespaces, undefined, undefined, observer)
        .apis.get(id).state;
    const state = open(history.note.bind(history));
    history.begin(entry,{});
    state.set(17, [1]);
    assert.deepEqual(state.get(17), [1]);
    assert.equal(state.get(18), undefined);
    history.end(entry);
    assert.ok(entry.callback);
    const restored = open(replay.consume.bind(replay));
    replay.start(entry);
    restored.set('17', [1]);
    assert.deepEqual(restored.get('17'), [1]);
    assert.equal(restored.get('18'), undefined);
    replay.finish();
}

// A listener registered during play still belongs to its module's dispatch slot.
{
    const calls = [], choices = [{id:'first'}, {id:'second'}];
    const namespaces = new Map(choices.map(({id}) => [id, {install(api) {
        api.on('cmd_before', () => { calls.push(id); });
    }}]));
    const store = installExtensions(choices, namespaces);
    const {state} = store.apis.get('first');
    const limit = '😀'.repeat(1048575) + '\ud800';
    state.set('text', limit);
    assert.throws(() => state.set('text', limit + 'x'), /string too long/);
    assert.equal(state.get('text'), limit);
    let nested = 1;
    const wrap = child => ({ get next() { return child; } });
    for (let i = 0; i < 251; i++) nested = wrap(nested);
    const shared = [{x: 1}];
    state.set('siblings', {deep: [[shared]], shared, alias: {toJSON: () => shared}});
    assert.deepEqual(state.get('siblings'), {deep: [[[{x: 1}]]], shared, alias: shared});
    state.set('depth', nested);
    const boundary = state.get('depth');
    assert.throws(() => state.set('depth', wrap(nested)), TypeError);
    for (let i = 0; i < 8192; i++) nested = wrap(nested);
    assert.throws(() => state.set('depth', nested), TypeError);
    assert.deepEqual(state.get('depth'), boundary);
    store.apis.get('first').on('cmd_before', () => { calls.push('late'); return false; });
    assert.equal(await store.dispatch('cmd_before', 'search'), false);
    assert.deepEqual(calls, ['first', 'late']);
    for (const [event, payload] of [['end_turn', {timeSpent:false}], ['pick_lock', {tool:{id:7}}]]) {
        const expected = structuredClone(payload);
        store.apis.get('first').on(event, data => {
            if (data.tool) data.tool.id++;
            else data.timeSpent = true;
        });
        store.apis.get('second').on(event, data => assert.deepEqual(data, expected));
        await store.dispatch(event, payload);
        assert.deepEqual(payload, expected);
    }
}

// Repeated loads run the same dependency order but own their module variables.
const tree = {id:'scope',entry:'index.mjs',files:{
    'index.mjs':"import { mark as first } from './a.mjs'; import { mark as second } from './b.mjs'; " +
        "import { trace } from './common.mjs'; export const order = trace; export function next() { return first() + second(); }",
    'a.mjs':"import { trace } from './common.mjs'; trace.push('a'); let n=0; export function mark(){return ++n;}",
    'b.mjs':"import { trace } from './common.mjs'; trace.push('b'); export function mark(){return 10;}",
    'common.mjs':"export const trace=[];"
}};
const open = async record => (await buildExtensionImports([record])).get(record.id);
const native = await open(tree), fresh = await open(structuredClone(tree)), another = await open(tree);
for (const mod of [native,fresh,another]) {
    assert.deepEqual(mod.order,['a','b']);
    assert.equal(mod.next(),11);
    assert.equal(Reflect.set(mod,'next',null),false);
}
assert.notEqual(native.next,fresh.next);
assert.notEqual(fresh.order,another.order);
assert.equal(fresh.next(),12);
assert.equal(another.next(),12);

// Native requests nest inside both kinds of quotes. URL decoding must preserve
// literal escapes, percent sequences, control bytes, non-ASCII text and line ends.
{
    const text = "a#?%'\"\\%20%0a +,; 🚪雪\u2028\u2029\u007f";
    const files = {
        'index.mjs': "import {value} from './1.mjs'; export const get=()=>value;",
        '1.mjs': 'import {s} from "./2.mjs"; export const value=s;',
        '2.mjs': "export const s=" + JSON.stringify(text) + "+'\x00\t';// comment\r\n"
    };
    for(let i=0;i<3;i++)assert.equal((await open({...tree,files})).get(),text+'\x00\t');
    files['index.mjs']="export const get=async()=>(await import('./1.mjs')).value";
    assert.equal(await (await open({...tree,files})).get(),text+'\x00\t');
}

await assert.rejects(open({...tree, files:{...tree.files, 'common.mjs':"import './index.mjs';"}}),
    /cyclic import at index.mjs/);

// A cache hit requires the same own files as a fresh load.
const inherited = Object.assign(Object.create(tree.files), tree.files);
delete inherited['common.mjs'];
inherited['unrelated.mjs'] = '';
await assert.rejects(open({...tree, files:inherited}), /missing import common.mjs/);

// A semicolonless import separates the expressions on either side.
const separated = {id:'scope',entry:'index.mjs',files:{
    'index.mjs':"export const order=[]; order.push(1)\nimport { n } from './a.mjs'\n[2].forEach(x => order.push(x+n));",
    'a.mjs':"export const n=3;"
}};
for(let i=0;i<2;i++) assert.deepEqual((await open(separated)).order,[1,5]);
// Alternating trees with the same module ID must still get fresh declarations.
fresh.order.push('changed');
const returned = await open(structuredClone(tree));
assert.deepEqual(returned.order,['a','b']);
assert.equal(returned.next(),11);
assert.deepEqual((await open(separated)).order,[1,5]);

// A pending import runs the tree it received. A later load sees the edited file.
const edited = {id:'editing',entry:'index.mjs',files:{'index.mjs':'export const original = 1;'}};
const pending = buildExtensionImports([tree, edited]);
edited.files['index.mjs'] = 'export const changed = 2; const original = 3;';
assert.deepEqual(Object.keys((await pending).get('editing')), ['original']);
for (let i = 0; i < 2; i++) {
    const loaded = await open(edited);
    assert.deepEqual(Object.keys(loaded), ['changed']);
    assert.equal(loaded.changed, 2);
}

// Overlapping restores can share compilation but must each run the declarations.
const concurrent = {id:'parallel',entry:'index.mjs',files:{'index.mjs':'let n=0; export function next(){return ++n;}'}};
const copies = await Promise.all(Array.from({length:4}, () => open(concurrent)));
assert.deepEqual(copies.map(m => m.next()), [1,1,1,1]);

// A destructuring write to an exported function must update live imports.
const changing = {id:'scope',entry:'index.mjs',files:{
    'index.mjs':"import { value, change } from './lib.mjs'; export function run(){ const a=value();change();return [a,value()]; }",
    'lib.mjs':"export function value(){return 1;} export function change(){[value]=[()=>2];}"
}};
for(let i=0;i<2;i++) assert.deepEqual((await open(changing)).run(),[1,2]);
console.log('Extension selection, fresh module scopes, live imports, hook order and portable state checks passed.');
