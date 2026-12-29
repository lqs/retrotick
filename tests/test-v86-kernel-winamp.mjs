// winamp.exe on the ring3 kernel ("v86 kernel" path).
//
// Progress / status:
//  - winamp creates ALL its windows under the kernel WITHOUT crashing (the
//    simple V86Runtime path in test-v86-winamp.mjs #GPs instead). Main player
//    0x1003 is 275x116 and shaped (borderless skin).
//  - Its first-run registration wizard is gated by winamp.ini [WinampReg]
//    NeedReg (read at 0x41fee9: `je skip` when 0). Seeding NeedReg=0 makes the
//    wizard not appear — important under the kernel, where a modal DialogBox
//    opened inside WM_CREATE (single-threaded, can't suspend the synchronous
//    callback's wasm _mainLoop) can't block and the bridge returns IDOK, which
//    leaves the app wedged.
//  - With NeedReg=0 the kernel reaches winamp's main message loop: GetMessage
//    runs, the SetTimer timers fire and WM_TIMER is delivered, no crash.
//
// Remaining gap: winamp ShowWindow(SW_HIDE)'s the player during init and only
// later calls its "show main window" routine (0x41cfa0, which ShowWindow's
// 0x1003 with nCmdShow). Under the kernel WinMain diverges before that routine
// (own-backend reaches it and the player becomes visible), so the player stays
// hidden. Finding that WinMain divergence is the next step.
import { installSoftCanvas } from './soft-canvas.mjs';
installSoftCanvas(800, 600);
import fs from 'node:fs';
import { parsePE } from '../src/lib/pe/parse.ts';
import { bootstrapKernelPE } from '../src/lib/emu/v86/kernel-bootstrap.ts';
import { ProfileStore } from '../src/lib/profile-store.ts';

const wasmBytes = fs.readFileSync(new URL('../node_modules/v86/build/v86.wasm', import.meta.url));
const b = fs.readFileSync(new URL('../examples/winamp.exe', import.meta.url));
const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

const { emu, rt } = await bootstrapKernelPE(ab, parsePE(ab), { wasmBytes, exeName: 'winamp.exe' });
emu.canvas = new globalThis.OffscreenCanvas(800, 600); emu.canvas.style = {}; emu.canvasCtx = emu.canvas.getContext('2d');
emu.exePath = 'D:\\WINAMP\\WINAMP.EXE';
emu.showMessageBox = (c, t, ty, cb) => { console.log('[MSGBOX]', t); cb?.(1); };
// Returning user's config: skip the first-run registration wizard.
emu.profileStore = emu.profileStore ?? new ProfileStore();
emu.profileStore.writeString('winamp.ini', 'WinampReg', 'NeedReg', '0');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const finish = (ok, msg) => { console.log(`\n[RESULT] kernel winamp: ${ok ? 'PASS' : 'FAIL'} ${msg}`); process.exit(ok ? 0 : 1); };
const player = () => emu.handles.get(0x1003);

(async () => {
  let timers = 0;
  const op = emu.postMessage.bind(emu);
  emu.postMessage = (h, m, w, l) => { if (m === 0x113) timers++; return op(h, m, w, l); };
  for (let i = 0; i < 40 && !emu.halted && !player()?.visible; i++) await sleep(250);
  const p = player();
  const wizard = !!(emu.dialogState && !emu.dialogState.ended);
  console.log(`[kw] no-crash=${!emu.halted} player=${p ? p.width + 'x' + p.height + ' shaped=' + !!p.shaped + ' vis=' + p.visible : 'none'} wizardSkipped=${!wizard} timersFired=${timers > 0}`);
  const ok = !emu.halted && !!p && p.visible && p.width === 275;
  finish(ok, `(player visible=${p?.visible}; reaches message loop but WinMain show-divergence keeps the player hidden)`);
})();
setTimeout(() => finish(false, '(timeout)'), 14000);
rt.run().catch(e => { console.error('threw', String(e).slice(0, 200)); finish(false, '(threw)'); });
