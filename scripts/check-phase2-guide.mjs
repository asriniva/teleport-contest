// Check explicit paths and identifiers, plus the file-to-symbol tables in js/PHASE2.md.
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
const sourcePath = file => file.includes('/') || file === 'phase2-adapter.mjs' ? file : `js/nethack/${file}`;
const references = new Set();
for (const span of new Set(spans)) {
    if (/^[\w-]+\.m?js$/.test(span) || /^(js|phase2|scripts)\/[\w./-]+$/.test(span)) {
        const path = sourcePath(span);
        if (!existsSync(path)) missing.push(`path ${path}`);
        references.add(path);
        continue;
    }
    if (span.includes('/')) continue;
    for (const [, name] of span.matchAll(/(?:^|[^\w$.'"])([A-Za-z_$][\w$]{3,})(?=\s*\()/g)) {
        if (!known(name)) missing.push(`call ${name} in \`${span}\``);
        references.add(name);
    }
    if (/^[A-Za-z_$][\w$]{3,}$/.test(span)) {
        if (!known(span)) missing.push(`name ${span}`);
        references.add(span);
    }
}
// A Phase I copy elsewhere can contain the same identifier as the live fix.
function checkRow(label, paths, detail) {
    const files = [...paths.matchAll(/`([\w./-]+\.(?:m?js|json))`/g)].map(m => sourcePath(m[1]));
    if (!files.length || files.some(path => !sources.has(path))) missing.push(`${label}: ${paths}`);
    for (const [, name] of detail.matchAll(/`([A-Za-z_]\w*)`/g)) {
        const symbol = new RegExp(`\\b${name}\\b`);
        if (!files.some(path => symbol.test(sources.get(path) ?? '')))
            missing.push(`${label}: ${name} in ${paths}`);
        references.add(`${files.join(',')}:${name}`);
    }
}
for (const section of ['### 4.3 ', '## 5. ']) {
    const table = guide.split(section)[1]?.split(/\n(?:### |---)/)[0] ?? '';
    const rows = [...table.matchAll(/^\| ([^|]+) \| ([^|]+) \| (.+) \|$/gm)];
    if (rows.length < 2 || rows[0][2] !== 'File') missing.push(`table in ${section}`);
    for (const [, label, paths, detail] of rows.slice(1)) checkRow(label, paths, detail);
}
for (const path of sources.keys())
    if (/^js\/nethack\/(?:livesnap-|extension-|undo-)[\w-]+\.js$/.test(path) && !references.has(path))
        missing.push(`undocumented module ${path}`);
for (const section of ['### 4.4 ', '### 5.4 ', '### 6.4 ', '### 6.5 ']) {
    const table = guide.split(section)[1]?.split(/\n(?:##|---)/)[0] ?? '';
    const rows = [...table.matchAll(/^\| (.+) \| (`js\/[^|]+) \| ([^|]+) \|$/gm)];
    if (!rows.length) missing.push(`table in ${section}`);
    for (const [, label, paths, detail] of rows) checkRow(label, paths, detail);
}
const fixes = [];
const table = guide.split('### 6.3 ')[1]?.split('\n---')[0] ?? '';
for (const row of table.matchAll(/^\| ([\d, ]+) \| [^|]+ \| ([^|]+) \| (.+) \|$/gm)) {
    const [, ids, paths, detail] = row;
    fixes.push(...ids.split(',').map(Number));
    checkRow(`fix ${ids}`, paths, detail);
}
if (fixes.length !== 45 || fixes.some((id, i) => id !== i + 1)) missing.push('expected fixes 1–45 in order');
if (missing.length) {
    console.error('js/PHASE2.md cites names that no longer exist:\n  ' + missing.join('\n  '));
    process.exit(1);
}
console.log(`js/PHASE2.md: ${references.size} references checked, ${fixes.length} curated fixes`);
