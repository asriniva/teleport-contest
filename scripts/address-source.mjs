// These ports ship only their generated address kernels. The readable source in
// js/ported/<name>.js is the generator input and default-exports the bound kernel.
export const compiledPorts = new Set(['cmd', 'detect', 'mkobj', 'sp_lev', 'display', 'dungeon', 'pickup', 'dothrow', 'invent', 'shk']);
export const addressSource = name => 'js/ported/' + name + '.js';
