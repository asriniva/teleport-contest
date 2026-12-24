import assert from 'node:assert/strict';
import { C, withCEnvironment } from '../js/c-runtime/context.js';
import tty from '../js/nethack/native-bound/wintty.js';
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

// Text windows increment curx before testing the right margin. Ordinary
// characters use the previous column in the shadow, while g_putch uses curx.
function textRow(first, handling, cols) {
    const display = {curx:0, cury:0, rows:24, cols, color:8};
    const window = {maxrow:1n, rows:24n, cols:80n, offx:0, offy:0, data:100};
    const cells = [], done = new Error('end of row');
    const env = {
        ttyDisplay:display, program_state:{}, windowAt:()=>window,
        argument:v=>v, int:Number, long:BigInt, short:Number,
        ptrAdd:(p,n)=>p+n, deref:p=>p===100 ? 200 : [1,first,66,67,0][p-200],
        TRUE:1, FALSE:0, H_UTF8:1, H_DEC:2, NO_COLOR:8, iflags:{},
        currentGraphicsHandling:()=>handling, cl_end(){}, putchar(){},
        graph_on(){}, graph_off(){}, nomux_putch:ch=>cells.push([display.curx,ch]),
        term_start_attr:attr=>assert.equal(attr,0), term_end_attr(){ throw done; }
    };
    assert.throws(()=>withCEnvironment(env,tty.process_text_window,1,window),e=>e===done);
    return [cells,display.curx];
}
assert.deepEqual(textRow(65,2,3),[[[0,65],[1,66]],3]);
assert.deepEqual(textRow(65,2,1),[[],1]);
assert.deepEqual(textRow(65,1,4),[[[1,65],[1,66],[2,67]],3]);
assert.deepEqual(textRow(-63,2,4),[[[1,65],[1,66],[2,67]],3]);
