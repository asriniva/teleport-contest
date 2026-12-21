// Compare the portable CMD entry points with the editable translation using
// real services and game storage, without native field plans or window dispatch.
import assert from 'node:assert/strict';
import {runStandaloneProgram} from './run-standalone-program.mjs';
import {createCmdEnvironment} from '../js/nethack/bindings/cmd.js';
import {withCEnvironment} from '../js/c-runtime/context.js';
import cmd from '../js/ported/cmd.js';
import * as translated from '../src/ported/cmd.js';
import layouts from '../js/wasm/tu-layouts.json' with {type:'json'};
import abi from '../js/nethack/command-abi.json' with {type:'json'};

let runtime;
const result = runStandaloneProgram(process.env.STANDALONE_ORIGINAL_ASSETS ?? '.cache/full-original-c-v1/assets', {
    seed:1, timezone:'UTC', options:'OPTIONS=!news\n', keys:'  nl.Fyy ',
    observeRuntime:r => runtime = r
});
assert.equal(result.status.kind, 'input-exhausted');
const env = runtime.environment, services = env.start('cmd').environment;
const calls = [], callback = 'call' + abi.schema.callbackTypes.indexOf('int (void)');
const portable = Object.assign(Object.create(services), {
    nativeOwner:undefined, nativeFieldPlans:undefined, nativeCommandWindowDispatch:undefined,
    referenceData:true, [callback]:fn => calls.push(fn)
});
const context = createCmdEnvironment(portable, layouts.cmd, cmd);
assert.equal(context.nativeNamespace, undefined);
function compare(name, ...args) {
    assert.equal(withCEnvironment(context, cmd[name], ...args),
        withCEnvironment(context, translated[name], ...args), name + '(' + args + ')');
}
for (let x = -2; x < 82; x++) for (let y = -2; y < 23; y++) {
    compare('isok', x, y);
    compare('xytodir', x, y);
}
const ptr = env.memory.calloc(1, 8);
try {
    function coordinates(namespace, dir) {
        env.memory.view.setBigUint64(ptr, 0n);
        withCEnvironment(context, namespace.dirtocoord, ptr, dir);
        return env.memory.view.getBigUint64(ptr);
    }
    for (let dir = 0; dir < 10; dir++)
        assert.equal(coordinates(cmd, dir), coordinates(translated, dir));
} finally { env.memory.free(ptr); }
for (let i = -1; i <= 174; i++) compare('extcmds_getentry', i);
compare('doprev_message');
assert.equal(calls.length, 2);
assert.equal(calls[0], calls[1]);
console.log('Verified portable command table, coordinates, direction codes and window callback.');
