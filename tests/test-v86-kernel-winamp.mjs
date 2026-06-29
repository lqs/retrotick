// winamp.exe on the ring3 kernel ("v86 kernel" path).
//
// Status: under the kernel winamp creates ALL its windows without crashing
// (the simple V86Runtime path in test-v86-winamp.mjs #GPs instead) — main
// player 0x1003 is 275x116 and shaped (borderless skin). It then opens its
// first-run setup wizard via DialogBoxParam and gets stuck.
//
// Root cause (fully diagnosed): the wizard's DialogBoxParam is called from
// inside the player window's WM_CREATE (wndProcDepth > 0), and at that point
// winamp is single-threaded (its worker thread isn't spawned yet), so
// rt.canBlock() is false. The kernel can't suspend a synchronous callback's
// nested _mainLoop and yield to the JS event loop to await the user's dismiss,
// so the kernel-bootstrap bridge returns IDOK immediately instead of blocking
// the modal dialog. winamp proceeds as if the wizard returned, but the wizard
// window stays up and the player-show path never fires correctly — the player
// is left hidden (winamp ShowWindow(SW_HIDE)'s it during init).
//
// Fix needed: let a modal dialog opened inside a synchronous callback block
// under the kernel (run WM_CREATE-triggered modals via the top-level redirect /
// suspend the callback and resume on EndDialog), so the wizard truly blocks and
// the user's dismiss drives winamp forward. Substantial kernel work.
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
  const noCrash = !emu.halted;
  const windowsCreated = !!player();
  const shaped = !!player()?.shaped;
  console.log(`[kw] no-crash=${noCrash} windowsCreated=${windowsCreated} player=${player() ? player().width + 'x' + player().height + ' shaped=' + shaped : 'none'} wizard=${!!(emu.dialogState && !emu.dialogState.ended)}`);
  const p = player();
  const ok = noCrash && !!p && p.visible && p.width === 275;
  finish(ok, `(player visible=${p?.visible}; needs modal-dialog-in-callback blocking under the kernel)`);
})();
setTimeout(() => finish(false, '(timeout)'), 12000);
rt.run().catch(e => { console.error('threw', String(e).slice(0, 200)); finish(false, '(threw)'); });
