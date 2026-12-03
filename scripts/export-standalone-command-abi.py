#!/usr/bin/env python3
"""Bind unchanged CMD descriptors and measure original private data/callbacks."""
import json,hashlib,os,re,shlex,subprocess
from pathlib import Path
root=Path(__file__).resolve().parents[1];ref=Path(os.environ['STANDALONE_REFERENCE_ROOT']).resolve();tree=ref/'.cache/wasm64-build/tree';runtime=root/'js/nethack/bindings/cmd.js';source=tree/'src/cmd.c'
# The checked-in descriptors are shared by the runtime and this private-record probe.
schema=json.loads((root/'js/nethack/command-abi.json').read_text())['schema'];schemas=schema['schema'];known=json.loads((root/'js/nethack/records.json').read_text())['records'];private={k:v for k,v in schemas.items()if v['ctype'].removeprefix('struct ').removeprefix('union ')not in known}
flags=['--target=wasm64-unknown-emscripten','--sysroot='+str(ref/'.cache/emsdk/upstream/emscripten/cache/sysroot'),'-include',str(ref/'nethack-c/wasm/native-terminal.h'),'-I'+str(tree/'include'),'-I'+str(ref/'.cache/ncurses-wasm64-build/include'),*['-D'+d for d in json.loads((root/'nethack-c/wasm/compile-defines.json').read_text())]];clang=ref/'.cache/emsdk/upstream/bin/clang'
# Both table owners execute the exported JS initializer directly.
command_table = schema['data']['extcmdlist']
command_table.pop('initializer', None)
command_table['initializerExport'] = 'extcmdlist'
probes=[]
for i,(name,row)in enumerate(private.items()):
 t=row['ctype'];probes+=['const unsigned long probe_'+str(i)+'_size=sizeof('+t+');','const unsigned long probe_'+str(i)+'_align=_Alignof('+t+');']
 for j,f in enumerate(row['fields']):
  if f['bit']:raise ValueError('Review CMD private bitfield')
  probes.append('const unsigned long probe_'+str(i)+'_'+str(j)+'=offsetof('+t+','+f['name']+');')
scratch=root/'.cache/command-abi.c';scratch.write_text('#include '+json.dumps(str(source))+'\ntypedef __typeof__(misc_keys[0]) cmd_misc_key;\ntypedef __typeof__(spkeys_binds[0]) cmd_spkey_bind;\n#include <stddef.h>\n'+'\n'.join(probes)+'\n');ir=subprocess.check_output([str(clang),*flags,'-S','-emit-llvm','-O0','-o','-',str(scratch)],text=True);value=lambda key:int(re.search(r'@probe_'+key+r' = .*?constant i64 (\d+)',ir)[1]);records={}
for i,(name,row)in enumerate(private.items()):records[row['ctype'].removeprefix('struct ')]={'size':value(str(i)+'_size'),'alignment':value(str(i)+'_align'),'fields':{f['name']:{'offset':value(str(i)+'_'+str(j)),'ctype':f['ctype']+' '+f['name']}for j,f in enumerate(row['fields'])}}
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();deps=subprocess.check_output([str(clang),*flags,'-M',str(scratch)],text=True);headers=sorted(set(Path(p).resolve()for p in shlex.split(deps.split(':',1)[1].replace('\\\n',''))))
inputs=[Path(__file__).resolve(),root/'js/nethack/commands.js',root/'nethack-c/wasm/tu-libraries/cmd.js',runtime,root/'js/ported/cmd.js',root/'nethack-c/wasm/compile-defines.json']
(root/'js/nethack/command-abi.json').write_text(json.dumps({'schema':schema,'records':records,'sourceSha256':{str(p.relative_to(root)):sha(p)for p in inputs},'referenceHeaderSha256':{str(p.relative_to(ref)):sha(p)for p in headers if p.is_relative_to(ref)}},indent=2)+'\n');print('Bound CMD descriptors/private records.')
