// Verify winamp.exe loads, shows its first-run setup wizard, and after the
// wizard is dismissed reaches its skinned player window (275x116) which renders.
//
// This exercises a modal dialog opened from a window's WM_CREATE (the setup
// wizard) — the player window's CreateWindowExA must still return its HWND once
// that nested modal suspension resumes, otherwise the app aborts with
// "Error initializing".
import { readFileSync } from 'fs';
import { installSoftCanvas } from './soft-canvas.mjs';
import { Emulator } from '../src/lib/emu/emulator.ts';
import { parsePE } from '../src/lib/pe/index.ts';

const mainCanvas = installSoftCanvas(800, 600);

function readToArrayBuffer(path) {
  const b = readFileSync(path);
  const ab = new ArrayBuffer(b.byteLength);
  new Uint8Array(ab).set(b);
  return ab;
}

const ab = readToArrayBuffer('examples/winamp.exe');
const peInfo = parsePE(ab);

const emu = new Emulator();
emu.screenWidth = 800;
emu.screenHeight = 600;
emu.exeName = 'winamp.exe';
emu.exePath = 'C:\\Program Files\\Winamp\\winamp.exe';
if (process.env.TRACE) emu.traceApi = true;

await emu.load(ab, peInfo, mainCanvas);
console.log('[TEST] missingDlls:', emu.missingDlls);
emu.run();

// Initial run: tick until the first suspension. Winamp opens its setup wizard
// from the player window's WM_CREATE, so this lands inside the wizard's modal
// loop. Do NOT clear waitingForMessage here — that would tick through the wait.
const MAX = 2_000_000;
let ticks = 0;
while (!emu.waitingForMessage && !emu.halted && ticks < MAX) { emu.tick(); ticks++; }

if (!emu.waitingForMessage) {
  console.error(emu.halted ? `[TEST] HALTED after ${ticks}: ${emu.haltReason}` : `[TEST] TIMEOUT after ${MAX}`);
  process.exit(1);
}
console.log(`[TEST] reached message loop after ${ticks} ticks`);

// The player window must already exist (created before the wizard). It starts
// at 0x0 and is sized to the classic 275x116 only as WM_CREATE finishes.
const player = emu.handles.get(0x1003);
const playerOk = !!player && player.classInfo?.className === 'Winamp v1.x';
console.log(`[TEST] player window: ${player ? `class="${player.classInfo?.className}" ${player.width}x${player.height}` : 'MISSING'}`);

// Dismiss the setup wizard with "Later" (id 1211) — skips registration.
if (emu.dialogState && !emu.dialogState.ended) {
  const t = emu.handles.get(emu.dialogState.hwnd)?.title || '';
  console.log(`[TEST] dismissing wizard: "${t}"`);
  emu.dismissDialog(1211, new Map());
  await Promise.resolve();
  // Advance to the next suspension (the player's own message loop).
  emu.waitingForMessage = false;
  let n = 0;
  while (!emu.waitingForMessage && !emu.halted && n < 60_000) { emu.tick(); n++; }
}

if (emu.halted) {
  console.error(`[TEST] FAIL: crashed after wizard: ${emu.haltReason || emu.cpu.haltReason} eip=0x${emu.cpu.eip.toString(16)}`);
  process.exit(1);
}

// The player must now be a visible, properly-sized top-level window.
const playerVisible = player && player.visible && player.width === 275 && player.height === 116;
console.log(`[TEST] after wizard: player visible=${player?.visible} ${player?.width}x${player?.height} mainWindow=0x${emu.mainWindow.toString(16)}`);

// Paint the player and confirm it renders its skin (many distinct colors,
// including the dark Winamp palette — not just the empty BTNFACE background).
emu.promoteToMainWindow(0x1003, player);
player.needsPaint = true;
const WM_ERASEBKGND = 0x14, WM_PAINT = 0x0F;
emu.callWndProc(player.wndProc, 0x1003, WM_ERASEBKGND, emu.getWindowDC(0x1003), 0);
emu.callWndProc(player.wndProc, 0x1003, WM_PAINT, 0, 0);
emu.waitingForMessage = false;
let pn = 0;
while (!emu.waitingForMessage && !emu.halted && pn < 50_000) { emu.tick(); pn++; }

const px = mainCanvas._px, CW = mainCanvas.width, CH = mainCanvas.height;
const colors = new Set();
let darkSkinPx = 0;
const isSkin = (i) => { const r = px[i], g = px[i + 1], b = px[i + 2]; return b > 30 && b > r + 8 && b > g + 8 && r < 90; };
for (let i = 0; i < px.length; i += 4) {
  colors.add(`${px[i]},${px[i + 1]},${px[i + 2]}`);
  if (isSkin(i)) darkSkinPx++;
}
// The window is skinned/shaped: the chrome must be borderless and the canvas
// must span the FULL window (275x116), so Winamp paints its own titlebar at the
// top. Confirm the top rows (its titlebar) carry skin pixels, not blank chrome.
let titlebarSkin = 0;
for (let y = 0; y < 14; y++) for (let x = 0; x < CW; x++) { if (isSkin((y * CW + x) * 4)) titlebarSkin++; }
const fullWindowCanvas = CW === 275 && CH === 116;
console.log(`[TEST] canvas=${CW}x${CH} fullWindow=${fullWindowCanvas} colors=${colors.size} skinPx=${darkSkinPx} titlebarSkinPx=${titlebarSkin} shaped=${!!player.shaped}`);

const pass = playerOk && playerVisible && !emu.halted
  && colors.size > 50 && darkSkinPx > 200
  && player.shaped && fullWindowCanvas && titlebarSkin > 40;
console.log(pass
  ? '[TEST] PASS: winamp renders its full skinned player (borderless, self-drawn titlebar)'
  : `[TEST] FAIL: playerOk=${playerOk} playerVisible=${playerVisible} shaped=${!!player.shaped} fullWindow=${fullWindowCanvas} colors=${colors.size} skinPx=${darkSkinPx} titlebarSkin=${titlebarSkin} halted=${emu.halted}`);
process.exit(pass ? 0 : 1);
