// Only the generated address kernels for these ports ship in the runtime.
export const compiledPorts = new Set(['cmd', 'detect', 'mkobj', 'sp_lev', 'display', 'dungeon', 'pickup', 'dothrow', 'invent', 'shk']);
export const addressSource = name => (compiledPorts.has(name) ? 'src' : 'js') + '/ported/' + name + '.js';
