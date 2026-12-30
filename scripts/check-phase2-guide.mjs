// Checks that every file path and identifier js/PHASE2.md cites still exists.
// Usage: node scripts/check-phase2-guide.mjs   (exit 1 lists stale references)
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const guide = readFileSync('js/PHASE2.md', 'utf8');
const spans = [...guide.matchAll(/`([^`\n]+)`/g)].map(m => m[1]);

const sources = new Map();
function walk(dir) {
    for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(m?js|json)$/.test(name)) sources.set(path, readFileSync(path, 'utf8'));
    }
}
walk('js');
sources.set('phase2-adapter.mjs', readFileSync('phase2-adapter.mjs', 'utf8'));
const corpus = [...sources.values()].join('\n');
// Record names from the kit's specifications, and the generic placeholders `createNativeX` and `transferX`.
const specs = ['phase2/state/FIELDS.md', 'phase2/extensions/API.md', 'phase2/UNDO.md']
    .map(path => readFileSync(path, 'utf8')).join('\n');
const known = name => corpus.includes(name) || specs.includes(name) || /^[a-z]\w*X$/.test(name);

const missing = [];
for (const span of new Set(spans)) {
    if (/^(js|phase2|scripts)\/[\w./<>-]+$/.test(span) || span === 'phase2-adapter.mjs') {
        if (!span.includes('<') && !span.includes('*') && !existsSync(span)) missing.push(`path ${span}`);
        continue;
    }
    if (span.includes('/')) continue;
    for (const [, name] of span.matchAll(/(?:^|[^\w$.'"])([A-Za-z_$][\w$]{3,})(?=\s*\()/g))
        if (!known(name)) missing.push(`call ${name} in \`${span}\``);
    if (/^[A-Za-z_$][\w$]{3,}$/.test(span) && !known(span))
        missing.push(`name ${span}`);
}
// A Phase I copy elsewhere can contain the same identifier as the live fix.
const fixes = [];
const table = guide.split('### 6.3 ')[1]?.split('\n---')[0] ?? '';
for (const row of table.matchAll(/^\| ([\d, ]+) \| [^|]+ \| ([^|]+) \| (.+) \|$/gm)) {
    const [, ids, paths, detail] = row;
    fixes.push(...ids.split(',').map(Number));
    const files = [...paths.matchAll(/`(js\/[^`]+)`/g)].map(m => m[1]);
    if (!files.length || files.some(path => !sources.has(path))) missing.push(`fix ${ids}: ${paths}`);
    for (const [, name] of detail.matchAll(/`([A-Za-z_]\w*)`/g)) {
        const symbol = new RegExp(`\\b${name}\\b`);
        if (!files.some(path => symbol.test(sources.get(path) ?? '')))
            missing.push(`fix ${ids}: ${name} in ${paths}`);
    }
}
if (fixes.length !== 45 || fixes.some((id, i) => id !== i + 1)) missing.push('expected fixes 1–45 in order');
if (missing.length) {
    console.error('js/PHASE2.md cites names that no longer exist:\n  ' + missing.join('\n  '));
    process.exit(1);
}
console.log(`js/PHASE2.md: ${new Set(spans).size} references checked, ${fixes.length} curated fixes`);
