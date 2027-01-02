import { windowContext } from './window-canvas';
import { findNEResource } from './ne-resources';
import { invalidate, updateArea, validate } from './update-area';
import { decodeDibRow, encodeDibRow, strideOf } from './win32/gdi32/dib-pixels';
import type { Emulator } from './emulator';
import type { DCInfo, BitmapInfo, BrushInfo, PenInfo } from './win32/gdi32/index';
import type { WindowInfo } from './win32/user32/index';
import { WS_CHILD, SYS_COLORS, COLOR_BTNFACE } from './win32/types';
import { decodeDib } from '../pe/decode-dib';
import { rvaToFileOffset } from '../pe/read';
import { renderChildControls } from './emu-render';
import { getClientSize, takesScreen } from './win32/user32/_helpers';
import { emuFindResourceEntryForModule } from './emu-load';
import { invalidateAreas } from './win32/user32/plain-areas';
import { getWin32WindowDC, releaseWin32DC, updateWindowDC } from './win32/gdi32/window-dc';
import { resetSurface } from './window-surface';
import { topLevelOf } from './win32/user32/top-level';

export function getDC(emu: Emulator, hdc: number): DCInfo | null {
  const dc = emu.handles.get<DCInfo>(hdc);
  if (dc && (dc.withFrame || emu.windowDCs.get(dc.hwnd) === hdc)) updateWindowDC(emu, dc);
  return dc;
}

export function promoteToMainWindow(emu: Emulator, hwnd: number, wnd: WindowInfo): void {
  const prevMain = emu.mainWindow;
  emu.mainWindow = hwnd;
  wnd.domCanvas = undefined; // from now on it is drawn on the main canvas
  console.log(`[WND] Main window promoted to 0x${hwnd.toString(16)} class="${wnd.classInfo.className}" title="${wnd.title}" (prev=0x${prevMain.toString(16)})`);

  // Resize canvas
  if (emu.canvas && wnd.width > 0 && wnd.height > 0) {
    // Use client area dimensions
    const { cw, ch } = getClientSize(wnd.style, !!wnd.hMenu, wnd.width, wnd.height, emu.isNE, wnd.shaped);
    setupCanvasSize(emu, cw, ch);

    // Fill canvas with background color: dialogs use COLOR_BTNFACE, others use class brush
    if (emu.canvasCtx) {
      resetSurface(emu.canvasCtx);
      const isDialog = wnd.classInfo.className === '#32770' || !!wnd.dlgProc;
      let bgColor: number | null = null;
      if (isDialog) {
        bgColor = SYS_COLORS[COLOR_BTNFACE];
      } else if (wnd.classInfo.hbrBackground) {
        const brush = getBrush(emu, wnd.classInfo.hbrBackground);
        if (brush && !brush.isNull) bgColor = brush.color;
      }
      if (bgColor !== null) {
        const r = bgColor & 0xFF, g = (bgColor >> 8) & 0xFF, b = (bgColor >> 16) & 0xFF;
        emu.canvasCtx.fillStyle = `rgb(${r},${g},${b})`;
        emu.canvasCtx.fillRect(0, 0, cw, ch);
      }
    }
  }

  emu.onWindowChange?.(wnd);
}

/** Gives the canvas of a window a new size without losing the picture, which setting the size clears */
function resizeKeeping(emu: Emulator, canvas: HTMLCanvasElement, cw: number, ch: number): CanvasRenderingContext2D {
  const ctx = windowContext(emu, canvas)!, { width, height } = canvas;
  resetSurface(ctx);
  let saved: OffscreenCanvas | null = null;
  if (width > 0 && height > 0) { // in the same kind of memory as the canvas
    saved = new OffscreenCanvas(width, height);
    saved.getContext('2d', { willReadFrequently: ctx.getContextAttributes?.()?.willReadFrequently })!.drawImage(canvas, 0, 0);
  }
  canvas.width = cw;
  canvas.height = ch;
  const resized = windowContext(emu, canvas)!;
  if (saved) resized.drawImage(saved, 0, 0); // the new part stays transparent, and the page shows through
  return resized;
}

/** The canvas of a window other than the main one follows its size at once, so that the program paints on all of it */
export function fitWindowCanvas(emu: Emulator, wnd: WindowInfo, cw: number, ch: number): boolean {
  const canvas = wnd.domCanvas;
  if (!canvas || wnd.style & WS_CHILD || (canvas.width === cw && canvas.height === ch)) return false;
  resizeKeeping(emu, canvas, cw, ch);
  return true;
}

export function setupCanvasSize(emu: Emulator, cw: number, ch: number): void {
  if (!emu.canvas) return;
  // Whatever size a full-screen window has, the screen is what can be seen of it
  const main = emu.handles.get<WindowInfo>(emu.mainWindow);
  if (main?.fullscreen) { cw = emu.screenWidth; ch = emu.screenHeight; }
  else if (main && takesScreen(emu, main)) { cw = Math.min(cw, emu.screenWidth); ch = Math.min(ch, emu.screenHeight); }
  const oldW = emu.canvas.width;
  const oldH = emu.canvas.height;
  resetSurface(emu.canvasCtx);
  if (oldW === cw && oldH === ch) return;
  emu.canvasCtx = resizeKeeping(emu, emu.canvas, cw, ch);
  if (emu.canvas.style) {
    emu.canvas.style.width = `${cw}px`;
    emu.canvas.style.height = `${ch}px`;
  }
  // Update existing cached DC to use the new context (don't free — programs may cache the handle)
  const oldDC = emu.windowDCs.get(emu.mainWindow);
  if (oldDC) {
    const dc = emu.handles.get<DCInfo>(oldDC);
    if (dc) updateWindowDC(emu, dc);
  }
}

/** `erase`: whether to fill the window with the background of its class */
export function beginPaint(emu: Emulator, hwnd: number, erase = true): number {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (wnd) {
    const area = updateArea(wnd);
    wnd.paintArea = area.length ? area : undefined;
    validate(wnd);
  }
  const hdc = getWin32WindowDC(emu, hwnd);
  // Validate the region — clear needsPaint to prevent infinite WM_PAINT loop
  if (wnd) { wnd.needsPaint = false; wnd.needsErase = false; wnd.painting = true; }
  // Signal to DispatchMessage that BeginPaint was called (so it doesn't duplicate overlay notifications)
  emu._dispatchPaintUsedBeginPaint = true;

  // Erase background: for dialogs, use COLOR_BTNFACE (WM_CTLCOLORDLG default);
  // for regular windows, use the class brush
  if (wnd && erase) {
    const dc = getDC(emu, hdc);
    if (dc) {
      const isDialog = wnd.classInfo.className === '#32770' || !!wnd.dlgProc;
      let bgColor: number | null = null;
      if (isDialog) {
        bgColor = SYS_COLORS[COLOR_BTNFACE];
      } else if (wnd.classInfo.hbrBackground) {
        const brush = getBrush(emu, wnd.classInfo.hbrBackground);
        if (brush && !brush.isNull) bgColor = brush.color;
      }
      if (bgColor !== null) {
        const r = bgColor & 0xFF, g = (bgColor >> 8) & 0xFF, b = (bgColor >> 16) & 0xFF;
        dc.ctx.fillStyle = `rgb(${r},${g},${b})`;
        dc.ctx.fillRect(0, 0, wnd.width, wnd.height);
      }
    }
  }

  return hdc;
}

export function endPaint(emu: Emulator, hwnd: number, _hdc: number): void {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (wnd) wnd.paintArea = undefined;

  const hdc = emu.windowDCs.get(hwnd);
  if (hdc) releaseWin32DC(emu, hdc);

  // After paint completes, render child controls on top
  renderChildControls(emu, hwnd);
  // Clear painting flag
  if (wnd) {
    wnd.painting = false;
    invalidateAreas(emu, wnd);
  }

  // After the main window paints, mark all visible popup windows for repaint
  // so they draw on top of the main window's content
  if (hwnd === emu.mainWindow) {
    for (const [h, w] of emu.handles.findByType('window') as [number, WindowInfo][]) {
      if (w && w.visible && h !== emu.mainWindow && topLevelOf(emu, h)?.hwnd !== emu.mainWindow && w.wndProc) {
        invalidate(w);
      }
    }
  }
}


/**
 * Read destination pixels at transform-aware canvas coordinates.
 * getImageData ignores canvas transforms, so we manually apply the offset.
 */
export function dcGetImageData(dc: DCInfo, x: number, y: number, w: number, h: number): ImageData {
  const tf = dc.ctx.getTransform();
  const cx = Math.round(tf.e + x * tf.a);
  const cy = Math.round(tf.f + y * tf.d);
  return dc.ctx.getImageData(cx, cy, w, h);
}

/**
 * Write pixels via temp canvas + drawImage to respect transform + clip.
 * putImageData ignores both canvas transform and clip region;
 * drawImage respects both.
 */
export function dcPutImageData(dc: DCInfo, imgData: ImageData, x: number, y: number): void {
  const tmp = new OffscreenCanvas(imgData.width, imgData.height);
  tmp.getContext('2d', { willReadFrequently: true })!.putImageData(imgData, 0, 0);
  dc.ctx.drawImage(tmp, x, y);
}

export function syncDCToCanvas(emu: Emulator, hdc: number): void {
  // Window DCs draw directly to the main canvas — nothing to sync
  // Memory DCs are OffscreenCanvas which need explicit BitBlt
  // Mark screen as dirty so tick() can yield for browser rendering
  emu.screenDirty = true;
  // DIB sections share pixel storage with the app: GDI drawing must be
  // reflected back into the guest-visible pixel buffer.
  const dc = emu.handles.get<DCInfo>(hdc);
  if (dc) syncCanvasToDib(emu, dc);
}

/** Decode a DIB section's guest pixel buffer into the DC's working canvas.
 *  Call before using a memory DC with a DIB section as a blt source —
 *  the app may have written the pixels directly (shared-storage semantics). */
export function syncDibToCanvas(emu: Emulator, dc: DCInfo): void {
  const bmp = dc.selectedBitmap ? emu.handles.get<BitmapInfo>(dc.selectedBitmap) : null;
  if (!bmp?.dibBitsPtr || !bmp.dibBpp) return;
  if (dc.canvas.width !== bmp.width || dc.canvas.height !== bmp.height) return;
  dc.ctx.putImageData(dibSectionPixels(emu, bmp)!, 0, 0);
}

/** The pixels a DIB section has in guest memory; null for other bitmaps */
export function dibSectionPixels(emu: Emulator, bmp: BitmapInfo): ImageData | null {
  if (!bmp.dibBitsPtr || !bmp.dibBpp) return null;
  const w = bmp.width, h = bmp.height, bpp = bmp.dibBpp, stride = strideOf(w, bpp);
  const raw = emu.memory.slice(bmp.dibBitsPtr, stride * h);
  const img = bmp.ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    decodeDibRow(raw, (bmp.dibTopDown ? y : h - 1 - y) * stride, 0, w, bpp, bmp.dibMasks, bmp.dibColorTable ?? [], img.data, y * w * 4);
  }
  return img;
}

/** Encode the DC's working canvas back into the DIB section's guest buffer. */
export function syncCanvasToDib(emu: Emulator, dc: DCInfo): void {
  const bmp = dc.selectedBitmap ? emu.handles.get<BitmapInfo>(dc.selectedBitmap) : null;
  if (!bmp?.dibBitsPtr || !bmp.dibBpp) return;
  const w = bmp.width, h = bmp.height, bpp = bmp.dibBpp;
  if (bpp < 16) return;
  if (dc.canvas.width !== w || dc.canvas.height !== h) return;
  const stride = strideOf(w, bpp);
  const px = dc.ctx.getImageData(0, 0, w, h).data;
  const out = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    encodeDibRow(px, y * w * 4, w, bpp, bmp.dibMasks, out, (bmp.dibTopDown ? y : h - 1 - y) * stride);
  }
  emu.memory.copyFrom(bmp.dibBitsPtr, out);
}

// Dispatch to the next SEH handler in the chain
export function dispatchToSehHandler(emu: Emulator, frameAddr: number): void {
  const handler = emu.memory.readU32((frameAddr + 4) >>> 0);
  const state = emu._sehState!;
  state.currentReg = frameAddr;

  console.log(`[SEH] Dispatching to handler at 0x${handler.toString(16)} frame=0x${frameAddr.toString(16)}`);

  // Set up cdecl call: push args right-to-left, then return address
  emu.cpu.push32(state.dispCtxAddr);   // arg3: DispatcherContext
  emu.cpu.push32(state.ctxAddr);       // arg2: ContextRecord
  emu.cpu.push32(frameAddr);           // arg1: EstablisherFrame
  emu.cpu.push32(state.excRecAddr);    // arg0: ExceptionRecord
  emu.cpu.push32(emu._sehReturnVA); // the handler returns to handleSehDispatchReturn
  emu.cpu.eip = handler;
}

// Handle the return from an SEH exception handler
export function handleSehDispatchReturn(emu: Emulator): number | undefined {
  const disposition = emu.cpu.reg[0] >>> 0; // EAX = EXCEPTION_DISPOSITION

  // Clean up the 4 cdecl args left on the stack (handler did `ret`, popping only return address)
  emu.cpu.reg[4] = (emu.cpu.reg[4] + 16) | 0;

  console.log(`[SEH] Handler returned disposition=${disposition} (0=ContinueExecution, 1=ContinueSearch)`);

  if (disposition === 0) {
    // ExceptionContinueExecution — restore context and resume
    if (emu._sehState) {
      const ctx = emu._sehState.ctxAddr;
      emu.cpu.reg[7] = emu.memory.readU32(ctx + 0x9C);  // EDI
      emu.cpu.reg[6] = emu.memory.readU32(ctx + 0xA0);  // ESI
      emu.cpu.reg[3] = emu.memory.readU32(ctx + 0xA4);  // EBX
      emu.cpu.reg[2] = emu.memory.readU32(ctx + 0xA8);  // EDX
      emu.cpu.reg[1] = emu.memory.readU32(ctx + 0xAC);  // ECX
      emu.cpu.reg[0] = emu.memory.readU32(ctx + 0xB0);  // EAX
      emu.cpu.reg[5] = emu.memory.readU32(ctx + 0xB4);  // EBP
      emu.cpu.eip = emu.memory.readU32(ctx + 0xB8);      // EIP
      emu.cpu.reg[4] = emu.memory.readU32(ctx + 0xC4);  // ESP
      emu.cpu.setFlags(emu.memory.readU32(ctx + 0xC0));  // EFLAGS
      console.log(`[SEH] ContinueExecution: resuming at EIP=0x${(emu.cpu.eip >>> 0).toString(16)}`);
    }
    emu._sehState = null;
    return undefined;
  }

  if (disposition === 1) {
    // ExceptionContinueSearch — try the next handler in the chain
    if (emu._sehState) {
      const currentFrame = emu._sehState.currentReg;
      const prevFrame = emu.memory.readU32(currentFrame >>> 0);

      if (prevFrame === 0xFFFFFFFF || prevFrame === 0) {
        console.error('[SEH] Unhandled exception — no more handlers in chain');
        emu.haltReason = emu.haltReason || 'unhandled exception';
        emu.halted = true;
        emu._sehState = null;
        return undefined;
      }

      // Dispatch to next handler
      dispatchToSehHandler(emu, prevFrame);
      return undefined;
    }
  }

  // Unknown disposition or no SEH state
  console.error(`[SEH] Unexpected disposition: ${disposition}`);
  emu.haltReason = emu.haltReason || 'unhandled exception';
  emu.halted = true;
  emu._sehState = null;
  return undefined;
}

export function getBrush(emu: Emulator, handle: number): BrushInfo | null {
  if (handle >= 0x80000000) {
    return emu.getStockBrush(handle - 0x80000000);
  }
  // Win16 stock objects use 0x8000+idx
  if (emu.isNE && handle >= 0x8000 && handle < 0x8100) {
    return emu.getStockBrush(handle - 0x8000);
  }
  // System color index + 1 (used by hbrBackground in WNDCLASS, values 1-30)
  if (handle > 0 && handle <= 30) {
    const color = SYS_COLORS[handle - 1] ?? SYS_COLORS[COLOR_BTNFACE];
    return { color, style: 0, isNull: false };
  }
  return emu.handles.get<BrushInfo>(handle);
}

export function getPen(emu: Emulator, handle: number): PenInfo | null {
  if (handle >= 0x80000000) {
    return emu.getStockPen(handle - 0x80000000);
  }
  // Win16 stock objects use 0x8000+idx
  if (emu.isNE && handle >= 0x8000 && handle < 0x8100) {
    return emu.getStockPen(handle - 0x8000);
  }
  return emu.handles.get<PenInfo>(handle);
}

export function loadBitmapResource(emu: Emulator, resourceId: number, instance = 0): number {
  // Check cache (verify handle still valid — app may have called DeleteObject)
  const cacheKey = ((instance << 16) | resourceId) >>> 0;
  const cached = emu.bitmapCache.get(cacheKey);
  if (cached) {
    if (emu.handles.get(cached)) return cached;
    emu.bitmapCache.delete(cacheKey);
  }

  // NE (16-bit) path: look up in NE resource table (exe first, then DLLs)
  if (emu.isNE && emu.ne) {
    const found = findNEResource(emu, instance, r => r.typeID === 2 && r.id === resourceId);
    if (!found) return 0;
    try {
      const dibData = new Uint8Array(found.file, found.entry.fileOffset, found.entry.length);
      const { canvas, ctx, imageData, width, height } = decodeDib(dibData);
      const bmp: BitmapInfo = { width, height, canvas, ctx, imageData };
      const hBitmap = emu.handles.alloc('bitmap', bmp);
      emu.bitmapCache.set(cacheKey, hBitmap);
      // console.log(`[NE] Loaded bitmap resource ${resourceId}: ${width}x${height} → handle ${hBitmap}`);
      return hBitmap;
    } catch (e: unknown) {
      console.warn(`Failed to load NE bitmap resource ${resourceId}: ${e instanceof Error ? e.message : String(e)}`);
      return 0;
    }
  }

  if (!emu.peInfo.resources) return 0;
  const bitmapType = emu.peInfo.resources.find(r => r.typeId === 2);
  if (!bitmapType) return 0;

  const entry = bitmapType.entries.find(e => e.id === resourceId);
  if (!entry || entry.languages.length === 0) return 0;

  const lang = entry.languages[0];
  try {
    let fileOffset: number;
    try {
      fileOffset = rvaToFileOffset(lang.dataRva, emu.peInfo.sections);
    } catch {
      fileOffset = lang.dataRva;
    }
    const dibData = new Uint8Array(emu.arrayBuffer, fileOffset, lang.dataSize);
    const { canvas, ctx, imageData, width, height } = decodeDib(dibData);

    const bmp: BitmapInfo = { width, height, canvas, ctx, imageData };
    const hBitmap = emu.handles.alloc('bitmap', bmp);
    emu.bitmapCache.set(cacheKey, hBitmap);
    return hBitmap;
  } catch (e: unknown) {
    console.warn(`Failed to load bitmap resource ${resourceId}: ${e instanceof Error ? e.message : String(e)}`);
    return 0;
  }
}

export function loadIconResource(emu: Emulator, resourceId: number): number {
  const ab = emu.arrayBuffer ?? emu._arrayBuffer;
  if (!emu.peInfo?.resources || !ab) return 0;
  const isNE = emu.peInfo.isNE;
  const RT_GROUP_ICON = 14, RT_ICON = 3;
  const groupType = emu.peInfo.resources.find(r => r.typeId === RT_GROUP_ICON);
  const iconType = emu.peInfo.resources.find(r => r.typeId === RT_ICON);
  if (!groupType || !iconType) return 0;

  const ge = groupType.entries.find(e => e.id === resourceId);
  if (!ge || ge.languages.length === 0) return 0;

  let dataUrl: string | undefined;
  let iconW = 32, iconH = 32;
  try {
    const lang = ge.languages[0];
    const fileOff = isNE ? lang.dataRva : rvaToFileOffset(lang.dataRva, emu.peInfo.sections);
    const dv = new DataView(ab, fileOff, lang.dataSize);
    const idCount = dv.getUint16(4, true);
    const iconEntries: { nID: number; grpOff: number; dataSize: number }[] = [];
    for (let i = 0; i < idCount; i++) {
      const off = 6 + i * 14;
      const dwBytes = dv.getUint32(off + 8, true);
      const nID = dv.getUint16(off + 12, true);
      iconEntries.push({ nID, grpOff: off, dataSize: dwBytes });
    }
    // Pick best icon (prefer 32x32)
    let bestIdx = 0, bestDist = 999;
    for (let i = 0; i < idCount; i++) {
      const w = dv.getUint8(6 + i * 14) || 256;
      if (Math.abs(w - 32) < bestDist) { bestDist = Math.abs(w - 32); bestIdx = i; }
    }
    iconW = dv.getUint8(6 + bestIdx * 14) || 256;
    iconH = dv.getUint8(6 + bestIdx * 14 + 1) || 256;
    const chosen = iconEntries[bestIdx];
    const iconData = iconType.entries.find(e => e.id === chosen.nID);
    if (iconData) {
      const iconLang = iconData.languages[0];
      const iconOff = isNE ? iconLang.dataRva : rvaToFileOffset(iconLang.dataRva, emu.peInfo.sections);
      const headerSize = 6 + 16; // single-entry ico
      const icoSize = headerSize + iconLang.dataSize;
      const ico = new Uint8Array(icoSize);
      const icoDv = new DataView(ico.buffer);
      icoDv.setUint16(0, 0, true);
      icoDv.setUint16(2, 1, true); // type = icon
      icoDv.setUint16(4, 1, true); // count = 1
      for (let j = 0; j < 12; j++) ico[6 + j] = dv.getUint8(chosen.grpOff + j);
      icoDv.setUint32(18, headerSize, true); // data offset
      ico.set(new Uint8Array(ab, iconOff, iconLang.dataSize), headerSize);
      let binary = '';
      for (let i = 0; i < ico.length; i++) binary += String.fromCharCode(ico[i]);
      dataUrl = 'data:image/x-icon;base64,' + btoa(binary);
    }
  } catch (_e) { /* ignore extraction failures */ }

  return emu.handles.alloc('icon', { resourceId, dataUrl, width: iconW, height: iconH });
}

export function loadBitmapResourceFromModule(emu: Emulator, hInstance: number, resourceId: number): number {
  // Find which loaded DLL this hInstance belongs to
  for (const [, mod] of emu.loadedModules) {
    if (mod.base !== hInstance || !mod.resourceRva) continue;

    // Use cache key that includes hInstance to avoid collisions
    const cacheKey = (hInstance ^ (resourceId << 16)) >>> 0;
    const cached = emu.bitmapCache.get(cacheKey);
    if (cached) {
      // Verify handle is still valid (app may have called DeleteObject)
      if (emu.handles.get(cached)) return cached;
      emu.bitmapCache.delete(cacheKey);
    }

    const entry = emuFindResourceEntryForModule(emu, mod.imageBase, mod.resourceRva, 2, resourceId);
    if (!entry) return 0;

    try {
      // Read DIB data from emulator memory (DLL is loaded in memory)
      const dataAddr = mod.imageBase + entry.dataRva;
      const dibBytes = new Uint8Array(entry.dataSize);
      for (let i = 0; i < entry.dataSize; i++) {
        dibBytes[i] = emu.memory.readU8(dataAddr + i);
      }
      const { canvas, ctx, imageData, width, height } = decodeDib(dibBytes);
      const bmp: BitmapInfo = { width, height, canvas, ctx, imageData };
      const hBitmap = emu.handles.alloc('bitmap', bmp);
      emu.bitmapCache.set(cacheKey, hBitmap);
      console.log(`[DLL] Loaded bitmap resource ${resourceId} from module 0x${hInstance.toString(16)}: ${width}x${height}`);
      return hBitmap;
    } catch (e: unknown) {
      console.warn(`Failed to load DLL bitmap resource ${resourceId}: ${e instanceof Error ? e.message : String(e)}`);
      return 0;
    }
  }
  return 0;
}

export function loadBitmapResourceByName(emu: Emulator, name: string, instance = 0): number {
  const nameUpper = name.toUpperCase();

  // Check cache first
  const cacheKey = `${instance}:${nameUpper}`;
  const cached = emu.bitmapNameCache?.get(cacheKey);
  if (cached) {
    if (emu.handles.get(cached)) return cached;
    emu.bitmapNameCache!.delete(cacheKey);
  }

  // NE (16-bit) path: search NE resource table by name
  if (emu.isNE && emu.ne) {
    const found = findNEResource(emu, instance, r => r.typeID === 2 && r.name?.toUpperCase() === nameUpper);
    if (!found) return 0;
    try {
      const dibData = new Uint8Array(found.file, found.entry.fileOffset, found.entry.length);
      const { canvas, ctx, imageData, width, height } = decodeDib(dibData);
      const bmp: BitmapInfo = { width, height, canvas, ctx, imageData };
      const hBitmap = emu.handles.alloc('bitmap', bmp);
      if (!emu.bitmapNameCache) emu.bitmapNameCache = new Map();
      emu.bitmapNameCache.set(cacheKey, hBitmap);
      console.log(`[NE] Loaded bitmap resource "${name}": ${width}x${height} → handle ${hBitmap}`);
      return hBitmap;
    } catch (e: unknown) {
      console.warn(`Failed to load NE bitmap resource "${name}": ${e instanceof Error ? e.message : String(e)}`);
      return 0;
    }
  }

  if (!emu.peInfo.resources) return 0;
  const bitmapType = emu.peInfo.resources.find(r => r.typeId === 2);
  if (!bitmapType) return 0;

  const entry = bitmapType.entries.find(e => e.name && e.name.toUpperCase() === nameUpper);
  if (!entry || entry.languages.length === 0) return 0;

  const lang = entry.languages[0];
  try {
    let fileOffset: number;
    try {
      fileOffset = rvaToFileOffset(lang.dataRva, emu.peInfo.sections);
    } catch {
      fileOffset = lang.dataRva;
    }
    const dibData = new Uint8Array(emu.arrayBuffer, fileOffset, lang.dataSize);
    const { canvas, ctx, imageData, width, height } = decodeDib(dibData);

    const bmp: BitmapInfo = { width, height, canvas, ctx, imageData };
    const hBitmap = emu.handles.alloc('bitmap', bmp);
    if (!emu.bitmapNameCache) emu.bitmapNameCache = new Map();
    emu.bitmapNameCache.set(cacheKey, hBitmap);
    console.log(`[PE] Loaded bitmap resource "${name}": ${width}x${height}`);
    return hBitmap;
  } catch (e: unknown) {
    console.warn(`Failed to load bitmap resource "${name}": ${e instanceof Error ? e.message : String(e)}`);
    return 0;
  }
}

export function loadStringResource(emu: Emulator, id: number): string | null {
  return emu.stringCache.get(id) || null;
}
