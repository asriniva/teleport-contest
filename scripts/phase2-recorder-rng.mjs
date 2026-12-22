// Decode diagnostic output independently of the session draw collector.
export function canonicalRng(rawLogText) {
    const calls = /^(?:\d+[ \t]+)?((?:rn2|rnd|rn1|rnl|rne|rnz|d)\(-?\d+(?:,-?\d+)?\))[ \t]*=[ \t]*(-?\d+)(?=\s|$)/gm;
    return Array.from(rawLogText.matchAll(calls), ([, call, result]) => call + '=' + result);
}
