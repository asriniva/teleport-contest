#!/usr/bin/env python3
"""Package exact sealed original-C game data, without executable/oracle artifacts."""
import argparse,base64,difflib,hashlib,json,stat
from pathlib import Path
root=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser()
parser.add_argument('--builder', type=Path, help='Original builder matching the sealed receipt, if relocated')
parser.add_argument('--reference',type=Path,default=root/'.cache/full-original-c-v1');parser.add_argument('--phase2-assets', type=Path, default=root/'nethack-c/recorder/install/games/lib/nethackdir');parser.add_argument('--check',action='store_true');args=parser.parse_args();reference=args.reference.resolve();receipt_path=reference/'receipt.json';receipt=json.loads(receipt_path.read_text());assets=reference/'assets';sha=lambda b:hashlib.sha256(b).hexdigest()
assert receipt['gameTranslationUnits']==140 and receipt['luaTranslationUnits']==32 and not receipt['syntheticGameGlobals'] and not receipt['abortBoundaries'] and not receipt['portedTranslationUnits'],'Require full sealed original-C recipe'
sealed={p.split('/assets/',1)[1]:h for p,h in receipt['sourceSha256'].items()if '/assets/'in p}
files=sorted(p for p in assets.rglob('*')if p.is_file());assert len(files)==len(sealed)==157,'Review source asset manifest'
assert {p.relative_to(assets).as_posix()for p in files}==set(sealed),'Exact sealed asset names'
entries=[];manifest=[]
for p in files:
 name=p.relative_to(assets).as_posix();assert not p.is_symlink() and not name.startswith('/') and '..'not in p.relative_to(assets).parts
 assert p.suffix.lower()not in {'.wasm','.mjs','.js','.json','.so','.dylib','.dll','.exe','.o','.a'},'No runtime/oracle/session artifacts'
 data=p.read_bytes();digest=sha(data);assert digest==sealed[name],f'Changed original asset {name}'
 mode=stat.S_IMODE(p.stat().st_mode);assert mode in [0o600,0o644],f'Review asset mode {name}'
 entries.append({'path':name,'mode':mode,'base64':base64.b64encode(data).decode('ascii')});manifest.append({'path':name,'mode':mode,'bytes':len(data),'sha256':digest})
assert next(e for e in entries if e['path']=='license')['base64']==base64.b64encode((assets/'license').read_bytes()).decode()
for name in ['record','perm','livelog','logfile','xlogfile']:assert (assets/name).stat().st_size==0,'Baseline writable game files only; no recording state'
difference=reference/'prepared-pristine-differences.json';difference_hash=next(h for p,h in receipt['sourceSha256'].items()if p.endswith('/prepared-pristine-differences.json'));assert sha(difference.read_bytes())==difference_hash
builder, builder_hash = next((Path(p), h) for p, h in receipt['sourceSha256'].items() if p.endswith('/scripts/build-full-original-c.py'))
if args.builder:
    builder = args.builder
elif not builder.is_file():
    builder = root/'scripts/build-full-original-c.py'
assert sha(builder.read_bytes()) == builder_hash, 'Original sealed builder changed'
bundle={'version':1,'root':'/nethack','entries':entries};bundle_bytes=(json.dumps(bundle,separators=(',',':'),ensure_ascii=True)+'\n').encode()
# Only these installed resources differ from the prepared Phase I distribution.
# The two Lua callback files keep their prepared headers, as in the Base bug-fix revision.
changed = {
    'Mon-loca.lua', 'Tou-fila.lua', 'Tou-loca.lua', 'Tou-strt.lua', 'data',
    'history', 'knox.lua', 'medusa-1.lua', 'nhcore.lua', 'nhlib.lua',
    'options', 'quest.lua', 'themerms.lua', 'tut-1.lua',
}
def text_edits(before, after):
    # Anchor on matching lines, then retain common text within changed hunks.
    # String.slice uses UTF-16 code units, even for supplementary characters.
    def units(text):
        return len(text.encode('utf-16-le')) // 2
    edits = []
    offsets = [0]
    for line in before:
        offsets.append(offsets[-1] + units(line))
    for op, i, j, k, l in difflib.SequenceMatcher(None, before, after, autojunk=False).get_opcodes():
        if op == 'equal':
            continue
        old = ''.join(before[i:j])
        new = ''.join(after[k:l])
        start = end = 0
        for a, b, size in difflib.SequenceMatcher(None, old, new, autojunk=False).get_matching_blocks():
            # Avoid splitting one replacement into many edits over tiny matches.
            if 0 < size < 16 and a and b and a + size < len(old) and b + size < len(new):
                continue
            if a != start or b != end:
                offset = offsets[i] + units(old[:start])
                edits.append([offset, units(old[start:a]), new[end:b]])
            start, end = a + size, b + size
    return edits

updates = {}
for row in manifest:
    name = row['path']
    if name not in changed:
        continue
    before = (assets/name).read_bytes().decode('utf-8').splitlines(keepends=True)
    after = (args.phase2_assets/name).read_bytes().decode('utf-8').splitlines(keepends=True)
    if name in ('nhcore.lua', 'nhlib.lua'):
        after[0] = before[0]
    updates[name] = text_edits(before, after)
    assert updates[name], 'Review empty Phase II change: ' + name
    data = ''.join(after).encode('utf-8')
    row.update(bytes=len(data), sha256=sha(data))
assert updates.keys() == changed
update_bytes = (json.dumps(updates, indent=2, ensure_ascii=False) + '\n').encode('utf-8')
metadata={'version':1,'files':manifest,'fileCount':len(entries),'totalBytes':sum(e['bytes']for e in manifest),'bundleSha256':sha(bundle_bytes),'updatesSha256':sha(update_bytes),'provenance':{'source':'Sealed prepared Phase I assets with the Phase II resource updates. The file manifest describes the loaded bytes.','upstream':receipt['upstream'],'profile':receipt['profile'],'buildEnvironment':receipt['buildEnvironment'],'referenceReceiptSha256':sha(receipt_path.read_bytes()),'preparedPristineDifferencesSha256':difference_hash,'exporterSha256':sha(Path(__file__).read_bytes()),'originalCBuilderSha256':builder_hash,'loaderSha256':sha((root/'js/nethack/game-assets.js').read_bytes()),'phase2':'Text changes from the f08b2abe3 recorder install; nhcore.lua and nhlib.lua retain their prepared Phase I header lines.'},'licenses':{'NetHack':'Verbatim original game license is both the /nethack/license bundle member and game-assets.LICENSE.','terminfo':'Pinned compiled xterm-256color entry; nethack-c/wasm/terminfo/README.md and LICENSE.ncurses remain unchanged.'},'scope':'Game data only: exact157 filenames/bytes/source modes, including five empty600 baseline files. No Wasm, compiled runtime, expected session output, saved games or engine policies. Loader/default selection is a separate gated change.'}
outputs={root/'js/nethack/game-assets.json':bundle_bytes,root/'js/nethack/game-asset-updates.json':update_bytes,root/'js/nethack/game-assets-manifest.json':(json.dumps(metadata,indent=2)+'\n').encode(),root/'js/nethack/game-assets.LICENSE':(assets/'license').read_bytes()}
for p,data in outputs.items():
 if args.check:assert p.read_bytes()==data,f'Regenerate {p.relative_to(root)}'
 else:p.write_bytes(data)
print(('Checked'if args.check else'Packaged')+f' {len(entries)} sealed game assets, {metadata["totalBytes"]} logical bytes; {len(bundle_bytes)} bundle bytes.')
