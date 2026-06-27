// winamp.exe on the ring3 kernel ("v86 kernel" path).
//
// Status: winamp creates all its windows under the kernel WITHOUT crashing
// (unlike the simple V86Runtime path in test-v86-winamp.mjs, which #GPs). It
// then opens its first-run setup wizard (DialogBoxParam) and blocks there. The
// shared modal-dialog machinery (the setInterval _dialogPumpTimer +
// waitingForMessage/_dialogResolve, written for the own backend) does not mesh
// with the kernel's cooperative scheduler: the process stays 'running' (the
// pump keeps un-parking it) rather than 'blocked', so dismissing the wizard —
// whose resume goes through resumeParkedThunk, which only wakes a 'blocked'
// thread — is a no-op and winamp never proceeds to un-hide its player window.
// Making modal dialogs park/resume correctly under the kernel scheduler is the
// remaining work for v86 winamp.
import { installSoftCanvas } from './soft-canvas.mjs';
installSoftCanvas(800, 600);
import fs from 'node:fs';
import { parsePE } from '../src/lib/pe/parse.ts';
import { bootstrapKernelPE } from '../src/lib/emu/v86/kernel-bootstrap.ts';

const wasmBytes = fs.readFileSync(new URL('../node_modules/v86/build/v86.wasm', import.meta.url));
const b = fs.readFileSync(new URL('../examples/winamp.exe', import.meta.url));
const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

const { emu, rt } = await bootstrapKernelPE(ab, parsePE(ab), { wasmBytes, exeName: 'winamp.exe' });
emu.canvas = new globalThis.OffscreenCanvas(800, 600); emu.canvas.style = {}; emu.canvasCtx = emu.canvas.getContext('2d');
emu.exePath = 'D:\\WINAMP\\WINAMP.EXE';
emu.showMessageBox = (c, t, ty, cb) => { console.log('[MSGBOX]', t); cb?.(1); };

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const finish = (ok, msg) => { console.log(`\n[RESULT] kernel winamp: ${ok ? 'PASS' : 'FAIL'} ${msg}`); process.exit(ok ? 0 : 1); };
const player = () => emu.handles.get(0x1003);

(async () => {
  for (let i = 0; i < 40 && !emu.halted && !(emu.dialogState && !emu.dialogState.ended); i++) await sleep(150);
  const wizard = !!(emu.dialogState && !emu.dialogState.ended);
  const windowsCreated = !!player();
  console.log(`[kw] no-crash=${!emu.halted} windowsCreated=${windowsCreated} wizard=${wizard} player=${player() ? player().width + 'x' + player().height + ' shaped=' + !!player().shaped : 'none'}`);
  if (wizard) { emu.dismissDialog(1211, new Map()); await sleep(600); }
  const p = player();
  const ok = !emu.halted && !!p && p.visible && p.width === 275;
  finish(ok, `(player visible=${p?.visible}; modal-dialog/scheduler integration still needed)`);
})();
setTimeout(() => finish(false, '(timeout)'), 15000);
rt.run().catch(e => { console.error('threw', String(e).slice(0, 200)); finish(false, '(threw)'); });
