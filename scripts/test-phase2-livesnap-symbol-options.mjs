import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSession, importLivesnap } from '../phase2-adapter.mjs';

const base=JSON.parse(await readFile(new URL('../phase2/example/base.livesnap.json',import.meta.url)));
const options='\nOPTIONS=boulder:0\nSYMBOLS=S_room:!,S_sink:;\nROGUESYMBOLS=S_room:?,S_altar:%\n';
const config={...base.config,nethackrc:base.config.nethackrc+options};
for(const split of [false,true]){
    const original=await createSession({...config,nethackrc:config.nethackrc+(split?'ROGUESYMBOLS=S_boulder:~\n':'')});
    let copy;
    try{
        await original.session.step(' ');
        const record=await original.session.exportLivesnap(), d=record.game.parts.presentation.displayOptions;
        assert.deepEqual(d.primarySymbolOverrides,[{symbol:'S_room',codePoint:33},{symbol:'S_sink',codePoint:59},
            ...split?[{symbol:'S_boulder',codePoint:48}]:[]]);
        assert.deepEqual(d.rogueSymbolOverrides,[{symbol:'S_room',codePoint:63},{symbol:'S_altar',codePoint:37},
            ...split?[{symbol:'S_boulder',codePoint:126}]:[]]);
        assert.equal(d.boulderCodePoint,split?undefined:48);
        record.config.nethackrc=base.config.nethackrc+'\nSYMBOLS=S_room:*,S_fountain:%\nROGUESYMBOLS=S_room:&\n';
        copy=await importLivesnap(record);
        assert.deepEqual((await copy.session.exportLivesnap()).game.parts.presentation.displayOptions,d);
        for(const key of ':i\x1b..')assert.deepEqual(await copy.session.step(key),await original.session.step(key));
    }finally{
        await original.session.close();
        await copy?.session.close();
    }
}
console.log('Ordinary primary, rogue and boulder overrides survive conflicting startup symbols.');
