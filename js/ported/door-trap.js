// The native trap ABI is shared by doors and tins. Only door commands supply
// a square and command for the extension's explosion message.
export function triggerDoorTrap(c, x, y, command, bodypart) {
    const env = 'moduleKey' in c && c.moduleKey;
    if (!env?.extensionDoorMessage) return c.b_trapped('door', bodypart);

    const previous = env.doorTrapMessage;
    env.doorTrapMessage = () => {
        env.doorTrapMessage = undefined;
        return env.extensionDoorMessage(x, y, command, 'trapped', 'KABOOM!!  The door was booby-trapped!');
    };
    try {
        return c.b_trapped('door', bodypart);
    } finally {
        env.doorTrapMessage = previous;
    }
}
