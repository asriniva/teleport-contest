import assert from 'node:assert/strict';
import { C, withCEnvironment } from '../js/c-runtime/context.js';
import targeting from '../js/nethack/native-bound/getpos.js';
import naming from '../js/nethack/native-bound/objnam.js';
import { createNativeGetpos } from '../js/nethack/native/getpos.js';
import { createNativeObjnam } from '../js/nethack/native/objnam.js';

for (const [portable, factory] of [[targeting, createNativeGetpos], [naming, createNativeObjnam]]) {
    const bound = factory({});
    assert.ok(Object.isFrozen(portable));
    assert.equal(Object.getPrototypeOf(portable), null);
    assert.deepEqual(Object.keys(portable), Object.keys(bound).sort());
    for (const [name, value] of Object.entries(bound)) {
        if (typeof value === 'function') assert.equal(portable[name].length, value.length, name);
        else assert.deepEqual(portable[name], value, name);
    }
}

// Object naming tests for own properties before using native text helpers.
const inner = {
    NUMOBUF: 12, objnamState: {obufidx: 0}, int: Number,
    verbText: text => text, writeVerb: (slot, word) => [slot, word],
    ptrAdd: (_, index) => index, deref: index => index
};
const outer = {
    getpos_getvalid: 7,
    callValid(pointer, x, y) {
        assert.equal(this, outer);
        assert.deepEqual([pointer, x, y], [7, 3, 4]);
        assert.deepEqual(withCEnvironment(inner, naming.vtense, 'the dog', 'bite'), [1, 'bites']);
        assert.equal(C, outer);
        return 1;
    }
};
assert.equal(withCEnvironment(outer, targeting.mapxy_valid, 3, 4), 1);
assert.equal(C, undefined);
