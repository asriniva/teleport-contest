// Only the generated address kernels for these ports ship in the runtime.
export const compiledPorts = new Set(['display', 'dungeon', 'pickup', 'dothrow', 'invent', 'shk']);
export const addressSource = name => (compiledPorts.has(name) ? 'src' : 'js') + '/ported/' + name + '.js';
