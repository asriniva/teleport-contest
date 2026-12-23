import './pure-js-probes/deny-wasm.mjs';
import fs from 'node:fs';import assert from 'node:assert/strict';import crypto from 'node:crypto';
import {loadGameAssets} from '../js/nethack/game-assets.js';
import bundle from '../js/nethack/game-assets.json' with {type:'json'};
import updates from '../js/nethack/game-asset-updates.json' with {type:'json'};
const manifest=JSON.parse(fs.readFileSync('js/nethack/game-assets-manifest.json')),sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
assert.equal(sha(fs.readFileSync('js/nethack/game-assets.json')),manifest.bundleSha256);
assert.equal(sha(fs.readFileSync('js/nethack/game-assets.js')),manifest.provenance.loaderSha256);
const reference=process.env.STANDALONE_ASSET_REFERENCE ?? '.cache/full-original-c-v1/assets';
const first=loadGameAssets(),second=loadGameAssets();assert.equal(Object.keys(first).length,157);let bytes=0;
for(const row of manifest.files){
 const key='/nethack/'+row.path,a=first[key],b=second[key];assert.ok(a&&b);assert.equal(a.mode,row.mode);assert.equal(a.bytes.length,row.bytes);assert.equal(sha(a.bytes),row.sha256);
 const base=bundle.entries.find(entry=>entry.path===row.path);
 assert.deepEqual(Buffer.from(base.base64,'base64'),fs.readFileSync(reference+'/'+row.path),'exact sealed base asset '+row.path);
 assert.equal(fs.statSync(reference+'/'+row.path).mode&0o777,row.mode,'original-C asset mode '+row.path);
 assert.notEqual(a.bytes,b.bytes);assert.deepEqual(a.bytes,b.bytes);bytes+=a.bytes.length;
}
assert.equal(bytes,manifest.totalBytes);first['/nethack/cmdhelp'].bytes[0]^=255;
assert.equal(sha(second['/nethack/cmdhelp'].bytes),manifest.files.find(row=>row.path==='cmdhelp').sha256);
assert.deepEqual(Buffer.from(first['/nethack/license'].bytes),fs.readFileSync('js/nethack/game-assets.LICENSE'));
// Explicit malformed-JS-bundle contracts. The sealed C data remains untouched.
const version=bundle.version,root=bundle.root;
try{bundle.version=-1;assert.throws(()=>loadGameAssets(),/Unknown bundled game asset format/);bundle.version=version;bundle.root='/invalid';assert.throws(()=>loadGameAssets(),/Unknown bundled game asset format/);}
finally{bundle.version=version;bundle.root=root;}
const edits=updates['Mon-loca.lua'], original=edits[0];
const invalidEdits=[
    [-1,0,''],[0,-1,''],[0,Number.MAX_SAFE_INTEGER,''],[0.5,0,''],[0,1,null],[0,edits[1][0]+1,''],
    [0,1],[0,1,-1],[0,1,0.5],[0,1,'prefix',updates.$fragments.length]
];
try {
    for (const invalid of invalidEdits) {
        edits[0]=invalid;
        assert.throws(()=>loadGameAssets(),/Invalid asset edit at Mon-loca\.lua:/);
    }
} finally { edits[0]=original; }
const fragments=updates.$fragments;
try {
    delete updates.$fragments;
    assert.throws(()=>loadGameAssets(),/Invalid asset edit/);
} finally { updates.$fragments=fragments; }
// Offsets count UTF-16 code units in the original source, regardless of replacement length.
const entry=bundle.entries.find(row=>row.path==='Mon-loca.lua'), base64=entry.base64;
try {
    entry.base64=Buffer.from('a🌵bcé').toString('base64');
    // Literal strings, successive fragment references and a repeated reference.
    updates[entry.path]=[[0,1,'0',0,1,'🐈',0]];
    assert.equal(Buffer.from(loadGameAssets()['/nethack/'+entry.path].bytes).toString(),
        '0'+updates.$fragments[0]+updates.$fragments[1]+'🐈'+updates.$fragments[0]+'🌵bcé');
    updates[entry.path]=[[0,1,'new'],[3,1,''],[5,1,'🐈']];
    assert.equal(Buffer.from(loadGameAssets()['/nethack/'+entry.path].bytes).toString(),'new🌵c🐈');
} finally {entry.base64=base64;updates[entry.path]=edits;}
assert.equal(Object.keys(loadGameAssets()).length,157);
console.log('PASS 157 assets and modes, independent buffers, license, two malformed bundles, '
    +invalidEdits.length+' invalid edits, missing fragments and UTF-16 offsets with Wasm and network unavailable.');
