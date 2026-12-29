// timeSetEvent callbacks must interrupt a program that busy-waits for them without
// calling any API, and must not disturb its registers or FPU state.
import { gunzipSync } from 'node:zlib';
import { Emulator } from '../src/lib/emu/emulator.ts';
import { parsePE } from '../src/lib/pe/index.ts';

/* Source of the program (exit code 0: 20 to 30 callbacks counted, state intact):
start:
 push 1
 push 0x1234
 push B+tproc
 push 0
 push 10
 call [B+i_set]
 mov ebx,eax
 fld1
 mov esi,1
.w: cmp dword [B+count],20
 jb .w
 fist dword [B+tmp]
 push ebx
 call [B+i_kill]
 mov eax,[B+count]
 cmp eax,30
 ja .bad
 cmp dword [B+tmp],1
 jne .bad
 cmp esi,1
 jne .bad
 push 0
 jmp .x
.bad: push 1
.x: call [B+i_exit]
tproc:
 cmp dword [esp+12],0x1234
 jne .n
 inc dword [B+count]
.n: fninit
 fldpi
 mov eax,-1
 mov ecx,-1
 ret 20
*/
const PROGRAM =
  'H4sIAAAAAAAC//ONYiAbOABxgCsDgw8jI4r4AwZ+Rm5GNgYGASRBAQYkvgOEzcTAwAIVgdEMChBxEGCGaRRAplGNbRFgGBCgV5Ja' +
  'UYLsLxaEu5G88oBhkIMsxgwTIQaGjEgBB4Yshiyu/6JXgKzOwzdf7ANFarNtDZArUvT9tmgDkBH8X/QGkFoIEmz+IVcu1GwLEmYs' +
  '5Wz+x1jKksXwmimL8b/oA6BYY40KD8jkUrb/rCDltx/ffL3jPxDsBBGHRBgmTIC54QBSHL4Asq8A8RkksU9A9gMc8fwfKM4nCGHL' +
  'CeIWC/f08/XVS8nJYfB2DfJz9TE2AnMYGEoyc1ODU0tcy1LzSqBc78ycHBjftSKzJKAoPzm1uJhhFIyC4QYAMz1iGQAGAAA=';

const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
const canvas = () => ({ width: 640, height: 480, getContext: () => ctx, style: {}, addEventListener() {} });
globalThis.document = { createElement: canvas, title: '' };
globalThis.OffscreenCanvas = class { constructor() { Object.assign(this, canvas()); } };
globalThis.requestAnimationFrame = cb => setTimeout(cb, 1);

const exe = new Uint8Array(gunzipSync(Buffer.from(PROGRAM, 'base64'))).buffer;
const emu = new Emulator();
emu.exeName = 'TIMER.EXE';
emu.exePath = 'C:\\TIMER.EXE';
await emu.load(exe, parsePE(exe), canvas());
emu.run();
const start = Date.now();
while (!emu.halted && Date.now() - start < 5000) await new Promise(r => setTimeout(r, 20));

const elapsed = Date.now() - start;
const pass = emu.halted && emu.exitedNormally && emu.exitCode === 0 && elapsed >= 150;
console.log(`[TEST] ${pass ? 'PASS' : 'FAIL'}: halted=${emu.halted} exitCode=${emu.exitCode} after ${elapsed}ms`);
process.exit(pass ? 0 : 1);
