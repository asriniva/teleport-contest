import assert from 'node:assert/strict';
import { C, withCEnvironment } from '../js/c-runtime/context.js';
import tty from '../js/ported/wintty.js';
import { createNativeWintty } from '../js/nethack/native/wintty.js';

const bound = createNativeWintty({});
assert.ok(Object.isFrozen(tty));
assert.equal(Object.getPrototypeOf(tty), null);
assert.deepEqual(Object.keys(tty), Object.keys(bound).sort());
for (const [name, value] of Object.entries(bound)) {
    if (typeof value === 'function') assert.equal(tty[name].length, value.length, name);
    else assert.deepEqual(tty[name], value, name);
}

// Re-enter the portable exports in another game, including a nonlocal exit.
const events = [];
const inner = {program_state: {done_hup: true}, char: Number};
const outer = {
    program_state: {}, stdout: 42,
    fflush(fd) {
        assert.equal(this, outer);
        events.push(fd);
        withCEnvironment(inner, tty.tty_mark_synch);
        assert.equal(inner.morc, 27);
        assert.throws(() => withCEnvironment(inner, tty.process_menu_window, 0, 0,
            () => { throw Error('interrupted'); }), /interrupted/);
        assert.equal(C, outer);
    }
};
withCEnvironment(outer, tty.tty_mark_synch);
assert.deepEqual(events, [42]);
assert.equal(outer.morc, undefined);
assert.equal(C, undefined);
