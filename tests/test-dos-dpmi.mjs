// A DOS program starts the DPMI host that comes with the emulated PC, enters protected
// mode through it and calls DOS from there.
import { gunzipSync } from 'node:zlib';
import { Emulator } from '../src/lib/emu/emulator.ts';
import { parseCOM } from '../src/lib/pe/index.ts';

/* Source of the program (exit code 0, or the number of the step that failed):
org 100h
%macro step 1
 mov byte [stepno],%1
%endmacro
start:
 mov sp,stack_top
 mov ah,4Ah          ; keep only this program's own memory
 mov bx,(stack_top-start+100h+15)/16
 int 21h
 step 1              ; a write behind the end extends the file
 mov ah,3Ch
 xor cx,cx
 mov dx,fname
 int 21h
 jc fail
 mov bx,ax
 mov ax,4200h
 mov cx,1
 xor dx,dx
 int 21h
 mov ah,40h
 mov cx,1
 mov dx,fname
 int 21h
 mov ax,4202h
 xor cx,cx
 xor dx,dx
 int 21h
 cmp dx,1
 jne fail
 cmp ax,1
 jne fail
 mov ah,3Eh
 int 21h
 step 2              ; the lead byte table does not damage the memory chain
 push ds
 mov ax,6300h
 int 21h
 pop ds
 mov ah,48h
 mov bx,10h
 int 21h
 jc fail
 mov es,ax
 mov ah,49h
 int 21h
 step 3              ; the DPMI host stays resident
 push cs
 pop es
 mov [params+4],cs
 mov ax,4B00h
 mov bx,params
 mov dx,host
 int 21h
 jc fail
 mov ah,4Dh
 int 21h
 cmp ax,0300h
 jne fail
 step 4
 mov ax,1687h
 int 2Fh
 or ax,ax
 jnz fail
 test bl,1           ; 32-bit programs are supported
 jz fail
 mov [entry],di
 mov [entry+2],es
 step 5              ; enter protected mode
 mov bx,si
 or bx,bx
 jnz .alloc
 inc bx
.alloc:
 mov ah,48h
 int 21h
 jc fail
 mov es,ax
 mov ax,1
 call far [entry]
 jc fail
 step 6              ; extended memory
 mov ax,0501h
 mov bx,10h
 xor cx,cx
 int 31h
 jc fail
 step 7              ; DOS calls are passed on to real mode
 mov ah,30h
 int 21h
 cmp al,3
 jb fail
 mov ax,4C00h
 int 21h
fail:
 mov al,[stepno]
 mov ah,4Ch
 int 21h
stepno db 0
fname db 'SPARSE.TMP',0
host db 'C:\CWSDPMI.EXE',0
tail db 0,13
params dw 0,tail,0,0,0,0,0
entry dd 0
 align 16
 times 512 db 0
stack_top:
*/
const PROGRAM =
  'H4sIAAAAAAAC/9ujwLLFa7cTw1nFY2xvGRm32Bie3PWO8awif9Mphs7DOxicdjIyGF46q7jFAcgAy+xgcjI8CRJq/sXI37qEofkH' +
  'kJrLsMUOYgST3A6G5LOK8ls8dgswgMxpYug7sMUTIsnMx97Dx8e0g8F7NxfTrp9A04pStvieVbRlYC6NBilg2dEudlaf80Cp77fD' +
  'jCUenXYSTD1sUkwgKdbOz5y3Sxmdt3gAden1HdjByPBfToKpSBkkybaDkRVon+HJs4ZFQiAB9i0GZxVtmItYdzD4nFVc8JZxC5Bi' +
  'CA5wDAp21QvxDWBwtopxDg92CfD11HONcGVg4GVg4GBiQAETgIBhFIxoAABFdAtFIAMAAA==';

const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
const canvas = () => ({ width: 640, height: 480, getContext: () => ctx, style: {}, addEventListener() {} });
globalThis.document = { createElement: canvas, title: '' };
globalThis.OffscreenCanvas = class { constructor() { Object.assign(this, canvas()); } };
globalThis.requestAnimationFrame = cb => setTimeout(cb, 1);

const program = new Uint8Array(gunzipSync(Buffer.from(PROGRAM, 'base64'))).buffer;
const emu = new Emulator();
emu.exeName = 'HOST.COM';
emu.exePath = 'D:\\HOST.COM';
await emu.load(program, parseCOM(program), canvas());
emu.run();
emu.tick();
const start = Date.now();
while (!emu.halted && Date.now() - start < 5000) await new Promise(r => setTimeout(r, 20));

const pass = emu.halted && emu.haltReason === 'terminated with code 0';
console.log(`[TEST] ${pass ? 'PASS' : 'FAIL'}: ${emu.haltReason || 'still running'}`);
process.exit(pass ? 0 : 1);
