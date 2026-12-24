import assert from 'node:assert/strict';
import {withCEnvironment} from '../js/c-runtime/context.js';
import status from '../js/nethack/native-bound/botl.js';
import glyphs from '../js/nethack/native-bound/glyphs.js';

for (const name of ['botl', 'uhitm', 'glyphs']) {
    const source = await import('../src/ported/' + name + '.js');
    const {default: api} = await import('../js/nethack/native-bound/' + name + '.js');
    assert.ok(Object.isFrozen(api));
    assert.deepEqual(Object.keys(api), Object.keys(source));
    for (const [key, value] of Object.entries(source)) {
        if (typeof value === 'function') {
            assert.equal(api[key].length, value.length, key);
            assert.equal(api[key].toString(), value.toString(), key);
        } else assert.deepEqual(api[key], value, key);
    }
    console.log(name, Object.keys(api).length, 'portable members matched');
}

// A synchronous nested call must use its own game and then restore the
// caller's context, including when the nested call exits through an error.
const outer = {
    GLYPH_CMAP_STONE_OFF: 5, S_stone: 10,
    intDiv(a, b) {
        assert.equal(this, outer);
        assert.throws(() => withCEnvironment({GLYPH_CMAP_STONE_OFF: 5, S_stone: 20}, () => {
            assert.equal(glyphs.glyph_to_cmap(5), 20);
            throw Error('unwind nested call');
        }), /unwind nested call/);
        assert.equal(glyphs.glyph_to_cmap(5), 10);
        return Math.trunc(a / b);
    }
};
assert.equal(withCEnvironment(outer, status.xlev_to_rank, 6), 2);
