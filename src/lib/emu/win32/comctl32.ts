import type { Emulator } from '../emulator';
import { decodeDib } from '../../pe/decode-dib';
import { rvaToFileOffset } from '../../pe/read';
import { getClientSize } from './user32/_helpers';
import type { BitmapInfo } from './gdi32/types';
import { registerImageList } from './image-list';
import { TB_SETBITMAPSIZE, TB_SETBUTTONSIZE } from './toolbar-constants';
import { WS_CHILD, WS_VISIBLE } from './types';
import { addToolbarBitmap, placeToolbar, readToolbarButtons, toolbarState } from './user32/toolbar';
import type { WindowInfo } from './user32/types';
import { registerWindowSubclass } from './window-subclass';
import { registerPropertySheet } from './property-sheet';

export function registerComctl32(emu: Emulator): void {
  const comctl32 = emu.registerDll('COMCTL32.DLL');

  registerWindowSubclass(emu);
  comctl32.register('InitCommonControlsEx', 1, () => 1);
  comctl32.register('InitCommonControls', 0, () => 0);
  comctl32.register('ord_17', 0, () => 0); // InitCommonControls


  // GetEffectiveClientRect(hWnd, lprc, lpInfo) - adjusts client rect for toolbar/status bar
  // Returns client rect minus space taken by toolbars/status bars listed in lpInfo
  comctl32.register('GetEffectiveClientRect', 3, () => {
    const hWnd = emu.readArg(0);
    const lprc = emu.readArg(1);
    const _lpInfo = emu.readArg(2);
    if (lprc) {
      const wnd = emu.handles.get<WindowInfo>(hWnd);
      if (wnd) {
        const { cw, ch } = getClientSize(wnd.style, wnd.hMenu !== 0, wnd.width, wnd.height);
        // Subtract space for status bar (child windows at bottom)
        let statusBarH = 0;
        for (const [, child] of emu.handles.findByType<WindowInfo>('window')) {
          if (child && child.parent === hWnd && child.classInfo?.className?.toUpperCase() === 'MSCTLS_STATUSBAR32') {
            statusBarH = child.height || 20;
          }
        }
        emu.memory.writeU32(lprc, 0);
        emu.memory.writeU32(lprc + 4, 0);
        emu.memory.writeU32(lprc + 8, cw);
        emu.memory.writeU32(lprc + 12, ch - statusBarH);
      } else {
        emu.memory.writeU32(lprc, 0);
        emu.memory.writeU32(lprc + 4, 0);
        emu.memory.writeU32(lprc + 8, 0);
        emu.memory.writeU32(lprc + 12, 0);
      }
    }
    return 0;
  });

  // CreateMappedBitmap(hInstance, idBitmap, wFlags, lpColorMap, iNumMaps)
  // Loads a bitmap resource and optionally remaps colors
  comctl32.register('CreateMappedBitmap', 5, () => {
    const _hInstance = emu.readArg(0);
    const idBitmap = emu.readArg(1);
    const _wFlags = emu.readArg(2);
    const _lpColorMap = emu.readArg(3);
    const _iNumMaps = emu.readArg(4);

    // Find the bitmap resource
    const entry = emu.findResourceEntry(2, idBitmap); // RT_BITMAP = 2
    if (!entry) {
      console.warn(`[COMCTL32] CreateMappedBitmap: resource ${idBitmap} not found`);
      return 0;
    }

    try {
      let fileOffset: number;
      try {
        fileOffset = rvaToFileOffset(entry.dataRva, emu.peInfo.sections);
      } catch {
        fileOffset = entry.dataRva;
      }
      const dibData = new Uint8Array(emu.arrayBuffer, fileOffset, entry.dataSize);
      const decoded = decodeDib(dibData);
      // Remap standard Windows control colors to current system colors
      // Default COLORMAP table used by CreateMappedBitmap:
      //   #000000 (btntext)      → COLOR_BTNTEXT      = #000000
      //   #808080 (btnshadow)    → COLOR_BTNSHADOW    = #808080
      //   #C0C0C0 (btnface)      → COLOR_BTNFACE      = #D4D0C8
      //   #FFFFFF (btnhighlight) → COLOR_BTNHIGHLIGHT  = #FFFFFF
      //   #000080 (highlight)    → COLOR_HIGHLIGHT     = #0A246A
      //   #00FFFF (window)       → COLOR_WINDOW        = #FFFFFF
      const colorMap: [number, number, number, number, number, number][] = [
        [0xC0, 0xC0, 0xC0, 0xD4, 0xD0, 0xC8], // btnface
        [0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF], // window (cyan → white)
        [0x00, 0x00, 0x80, 0x0A, 0x24, 0x6A], // highlight
      ];
      const imgData = decoded.ctx.getImageData(0, 0, decoded.width, decoded.height);
      const px = imgData.data;
      for (let i = 0; i < px.length; i += 4) {
        for (const [fR, fG, fB, tR, tG, tB] of colorMap) {
          if (px[i] === fR && px[i + 1] === fG && px[i + 2] === fB) {
            px[i] = tR; px[i + 1] = tG; px[i + 2] = tB;
            break;
          }
        }
      }
      decoded.ctx.putImageData(imgData, 0, 0);
      const bmp: BitmapInfo = { width: decoded.width, height: decoded.height, canvas: decoded.canvas, ctx: decoded.ctx };
      const handle = emu.handles.alloc('bitmap', bmp);
      console.log(`[COMCTL32] CreateMappedBitmap: id=${idBitmap} ${decoded.width}x${decoded.height} → handle 0x${handle.toString(16)}`);
      return handle;
    } catch (e: unknown) {
      console.warn(`[COMCTL32] CreateMappedBitmap failed: ${e instanceof Error ? e.message : String(e)}`);
      return 0;
    }
  });

  registerImageList(emu);
  registerPropertySheet(emu);

  // (parent, style, id, pictures, instance, bitmap, buttons, count, button size, bitmap size, size of a TBBUTTON)
  comctl32.register('CreateToolbarEx', 13, () => {
    const [parent, style, id, , instance, bitmap, buttons, count, dxButton, dyButton, dxBitmap, dyBitmap, structSize] = Array.from({ length: 13 }, (_, i) => emu.readArg(i));
    const parentWnd = emu.handles.get<WindowInfo>(parent);
    const wnd: WindowInfo = {
      hwnd: 0,
      classInfo: { className: 'ToolbarWindow32', style: 0, wndProc: 0, cbClsExtra: 0, cbWndExtra: 0, hInstance: 0, hIcon: 0, hCursor: 0, hbrBackground: 0, menuName: 0 },
      wndProc: emu._builtinWndProcA!, parent,
      x: 0, y: 0, width: 0, height: 0,
      style: (style | WS_CHILD) >>> 0, exStyle: 0, title: '', visible: !!(style & WS_VISIBLE),
      hMenu: 0, extraBytes: new Uint8Array(8), userData: 0, controlId: id, ownerThreadId: emu.currentThread?.id,
    };
    const hwnd = wnd.hwnd = emu.handles.alloc('window', wnd);
    if (parentWnd) {
      (parentWnd.children ??= new Map()).set(id, hwnd);
      (parentWnd.childList ??= []).unshift(hwnd);
    }
    const bar = toolbarState(wnd), send = (message: number, wParam: number, lParam: number) => emu._handleBuiltinMessage!(hwnd, message, wParam, lParam);
    if (structSize) bar.structSize = structSize;
    if (dxBitmap && dyBitmap) send(TB_SETBITMAPSIZE, 0, dyBitmap << 16 | dxBitmap);
    if (dxButton && dyButton) send(TB_SETBUTTONSIZE, 0, dyButton << 16 | dxButton);
    addToolbarBitmap(emu, wnd, instance, bitmap);
    if (buttons) bar.buttons = readToolbarButtons(emu, wnd, buttons, count, false);
    placeToolbar(emu, wnd);
    return hwnd;
  });

  // CreateStatusWindowW(style, lpszText, hwndParent, wID) → HWND
  comctl32.register('CreateStatusWindowW', 4, () => {
    const style = emu.readArg(0);
    const lpszText = emu.readArg(1);
    const hwndParent = emu.readArg(2);
    const wID = emu.readArg(3);
    const text = lpszText ? emu.memory.readUTF16String(lpszText) : '';
    const parentWnd = emu.handles.get<WindowInfo>(hwndParent);
    const parentCh = parentWnd ? getClientSize(parentWnd.style, parentWnd.hMenu !== 0, parentWnd.width, parentWnd.height).ch : 240;
    const statusH = 20;
    const wnd: WindowInfo = {
      hwnd: 0,
      classInfo: { className: 'msctls_statusbar32', style: 0, wndProc: 0, cbClsExtra: 0, cbWndExtra: 0, hInstance: 0, hIcon: 0, hCursor: 0, hbrBackground: 0, menuName: 0 },
      wndProc: 0, parent: hwndParent,
      x: 0, y: parentCh - statusH, width: parentWnd?.width || 320, height: statusH,
      style: style | 0x40000000, exStyle: 0, title: text, visible: !!(style & 0x10000000),
      hMenu: 0, extraBytes: new Uint8Array(0), userData: 0, controlId: wID,
      statusTexts: text ? [text] : [],
    };
    wnd.ownerThreadId = emu.currentThread?.id;
    const hwnd = emu.handles.alloc('window', wnd);
    wnd.hwnd = hwnd;
    if (parentWnd) {
      if (!parentWnd.children) parentWnd.children = new Map();
      parentWnd.children.set(wID, hwnd);
      if (!parentWnd.childList) parentWnd.childList = [];
      parentWnd.childList.push(hwnd);
    }
    return hwnd;
  });

  // MenuHelp(uMsg, wParam, lParam, hMainMenu, hInst, hwndStatus, lpwIDs) — 7 args
  comctl32.register('MenuHelp', 7, () => {});

  // FlatSB stubs
  comctl32.register('InitializeFlatSB', 1, () => 0); // S_OK
  comctl32.register('FlatSB_SetScrollInfo', 4, () => 0);
  comctl32.register('FlatSB_GetScrollInfo', 3, () => 0);
  comctl32.register('FlatSB_SetScrollProp', 4, () => 1);
  comctl32.register('FlatSB_SetScrollPos', 4, () => 0);
  comctl32.register('FlatSB_GetScrollPos', 2, () => 0);

  // _TrackMouseEvent(lpEventTrack) → BOOL
  comctl32.register('_TrackMouseEvent', 1, () => 1);
  emu.registerDll('USER32.DLL').register('TrackMouseEvent', 1, () => 1);
}
