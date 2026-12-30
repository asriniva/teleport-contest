// FIELDS.md 10.4: each worn object's mask, the slots that refer to it, and each monster's total must agree.
import { entityLink, refId, ruleset, invalid } from './livesnap-state.js';

const {objectWornMask, heroEquipmentSlots, punishmentSlots, monsterAggregateFlags} = ruleset.bitsets;
const maskFor = names => objectWornMask.flags.reduce((mask, flag) =>
    names.includes(flag.key) ? mask | BigInt(flag.value) : mask, 0n);
const knownMask = maskFor(objectWornMask.flags.map(flag => flag.key));
const weaponMask = maskFor(['primary weapon']), monsterMask = maskFor(monsterAggregateFlags);
const heroSlots = new Map(Object.entries(heroEquipmentSlots).map(([slot,names]) => [maskFor(names),slot]));
const equipmentMask = [...heroSlots.keys()].reduce((mask,bits) => mask | bits, monsterMask);

// Rebuild the hero's slots from the masks alone.
export function equipmentFor(inventory,objects) {
    const equipment = {};
    let used = 0n;
    for (const id of inventory ?? []) {
        if (!objects?.[id]) invalid('inventory object '+id);
        const mask = BigInt(objects[id].wornMask) & equipmentMask;
        if (!mask) continue;
        const slot = heroSlots.get(mask);
        if (!slot) invalid('hero equipment mask for '+id);
        if (used & mask) throw TypeError('Competing Livesnap hero equipment for '+slot);
        used |= mask;
        equipment[slot] = entityLink('objects',id);
    }
    return equipment;
}

export function checkWornMasks(global, levels) {
    const {inventory, equipment, punishment} = global.hero, worn = equipmentFor(inventory, global.entities.objects);
    for (const slot of heroSlots.values())
        if (refId(worn[slot]) !== refId(equipment[slot])) invalid('worn mask for ' + slot);
    const parts = [global, ...levels];
    for (const slot in punishmentSlots) {
        // The ball can be carried. Otherwise both pieces are in a level part.
        const id = refId(punishment?.[slot]), piece = parts.map(({entities}) => entities.objects?.[id]).find(Boolean);
        if (id && !(BigInt(piece?.wornMask ?? 0) & maskFor(punishmentSlots[slot]))) invalid('worn mask for ' + slot);
    }
    for (const {entities:{objects, monsters}} of parts) {
        const maskOf = id => BigInt(objects?.[id]?.wornMask ?? 0);
        for (const id in objects) if (maskOf(id) & ~knownMask) invalid('worn mask for ' + id);
        for (const id in monsters) {
            const {inventory:carried, wornMask, wielded} = monsters[id];
            const total = (carried ?? []).reduce((mask, item) => mask | maskOf(item), 0n) & monsterMask;
            if (total !== BigInt(wornMask) || (wielded && !(maskOf(refId(wielded)) & weaponMask)))
                invalid('worn mask for ' + id);
        }
    }
}
