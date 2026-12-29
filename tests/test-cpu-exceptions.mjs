// CPU exceptions reach structured exception handlers with their Win32 codes, and the
// program goes on where the handler told it to.
import { gunzipSync } from 'node:zlib';
import { Emulator } from '../src/lib/emu/emulator.ts';
import { parsePE } from '../src/lib/pe/index.ts';

/* Source of the program (exit code 0, or the number of the first wrong code):
start:
 push B+handler
 push dword [fs:0]
 mov [fs:0],esp
 xor ecx,ecx
 mov eax,1
 xor edx,edx
 mov dword [B+resume],B+r1
 div ecx
r1: mov dword [B+resume],B+r2
 ud2
r2: mov dword [B+resume],B+r3
 int3
r3: mov dword [B+resume],B+r4
 hlt
r4: mov dword [B+resume],B+r5
 mov eax,[0]
r5: xor ebx,ebx
.c: mov eax,[B+seen+ebx*4]
 inc ebx
 cmp eax,[B+want+ebx*4-4]
 jne .x
 cmp ebx,5
 jne .c
 xor ebx,ebx
.x: push ebx
 call [B+i_exit]
handler:
 mov eax,[esp+4]
 mov edx,[eax]
 mov ecx,[B+n]
 mov [B+seen+ecx*4],edx
 inc dword [B+n]
 mov edx,[esp+12]
 mov eax,[B+resume]
 mov [edx+0xB8],eax
 xor eax,eax
 ret
want: dd 0xC0000094,0xC000001D,0x80000003,0xC0000096,0xC0000005
*/
const PROGRAM =
  'H4sIAAAAAAAC//ONYiAbOABxgCsDgw8jI4r4AwZmRm6QkACSoAASBukE0UwMDCxQaRjNoAARBwFmmEYBZBrV2CdAjgYD/YFeSWpFCbK/WBDu' +
  'RvLKA4ZBDjKqBBwYUv6bgtgpnaogyvDkDlDkGV46zvoAKKkBxN8/QtgmQMzPDWHbA/EZCNMLiL9AmJFAvBBsyu1ulrkHgDxna5a5S4B0KXvz' +
  'b9bSV4a3g/+Ligg6MHS7qLB0C3Tz7gHKdYr0gpT+ZwVxukNUeBaCzOps2gEy6MDhCRMmTGFgOCALxMA00TANSLMCMbF+5BFEsGWAbBFB7Oo0' +
  'BVFpb9cgP1cfYyO9lJwcINe1IrMkoCg/ObW4mGEUjIJhAQCMIwvPAAYAAA==';

const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
const canvas = () => ({ width: 640, height: 480, getContext: () => ctx, style: {}, addEventListener() {} });
globalThis.document = { createElement: canvas, title: '' };
globalThis.OffscreenCanvas = class { constructor() { Object.assign(this, canvas()); } };
globalThis.requestAnimationFrame = cb => setTimeout(cb, 1);

const exe = new Uint8Array(gunzipSync(Buffer.from(PROGRAM, 'base64'))).buffer;
const emu = new Emulator();
emu.exeName = 'FAULTS.EXE';
emu.exePath = 'C:\\FAULTS.EXE';
await emu.load(exe, parsePE(exe), canvas());
emu.run();
const start = Date.now();
while (!emu.halted && Date.now() - start < 5000) await new Promise(r => setTimeout(r, 20));

const elapsed = Date.now() - start;
const pass = emu.halted && emu.exitedNormally && emu.exitCode === 0;
console.log(`[TEST] ${pass ? 'PASS' : 'FAIL'}: halted=${emu.halted} exitCode=${emu.exitCode} after ${elapsed}ms`);
process.exit(pass ? 0 : 1);
