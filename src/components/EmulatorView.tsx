import { invalidate } from '../lib/emu/update-area';
import { MdiWindow } from './MdiWindow';
import { MdiButtons } from './MdiButtons';
import { moveMdiChild } from '../lib/emu/win32/user32/mdi-client';
import { useRef, useEffect, useLayoutEffect, useState, useCallback, useMemo } from 'preact/hooks';
import type { PEInfo, MenuResult } from '../lib/pe/types';
import { parsePE, parseCOM, extractIcons } from '../lib/pe';
import { Emulator } from '../lib/emu/emulator';
import type { FindRequest, FontChoice } from '../lib/emu/common-dialogs';
import type { DialogInfo, ControlOverlay, PopupWindow, CommonDialogRequest } from '../lib/emu/emulator';
import type { ProcessRegistry } from '../lib/emu/process-registry';
import type { WindowInfo } from '../lib/emu/win32/user32/index';
import { MB_ICONWARNING, WM_LBUTTONUP, WM_RBUTTONUP, WM_MOUSEMOVE, WM_COMMAND, WM_SYSCOMMAND, WM_SIZE, WM_MOVE, WM_GETMINMAXINFO, WM_KEYDOWN, WM_KEYUP, WS_DISABLED, SC_MINIMIZE, SC_MAXIMIZE, SC_RESTORE, SC_CLOSE } from '../lib/emu/win32/types';
import { MessageBox, MsgBoxIcon, MB_ICONERROR } from './win2k/MessageBox';
import { MenuBar } from './win2k/MenuBar';
import { useProgramMenus } from './program-menus';
import { MenuLayer } from './MenuLayer';
import { Window, WS_DLGFRAME, WS_CAPTION, WS_SYSMENU, WS_THICKFRAME, WS_MINIMIZEBOX, WS_MAXIMIZEBOX, getBorderWidth, TITLE_BAR_HEIGHT } from './win2k/Window';
import { maximizedClient } from '../lib/emu/win32/user32/show-window';
import { getClientSize, getNonClientMetrics, takesScreen } from '../lib/emu/win32/user32/_helpers';
import { AboutDialog } from './win2k/AboutDialog';
import { ConsoleView } from './ConsoleView';
import { keyChar, keyLParam, reportKey } from './scan-codes';
import { renderControlOverlay, effectiveClass } from './ControlOverlay';
import { EmulatorDialog } from './EmulatorDialog';
import { PopupFrame } from './PopupFrame';
import { browserActsToo, editLeavingKey, pressMessage, holdPointerAtEdge, keyboardTarget, pixelAt, pointerInMainWindow, postPointerMessage, postWheelMessage } from './surface-input';
import { EXE_ICON_16 } from './DesktopIcon';
import { shapeClip } from '../lib/emu/win32/user32/window-shape';
import { useFullScreen } from './full-screen';
import { mouseOnPage } from './locked-pointer';
import { addFolderFonts } from '../lib/emu/win32/gdi32/folder-fonts';
import { ColorDialog } from './dialogs/ColorDialog';
import { FindDialog } from './dialogs/FindDialog';
import { FontDialog } from './dialogs/FontDialog';
import { FileDialog } from './win2k/FileDialog';
import { listFileMetadata, getFile, addFile, deleteFile, dispatchDesktopFilesChanged, type DesktopFilesChangedDetail } from '../lib/file-store';
import { createDelayedSaver } from '../lib/delayed-saver';
import { RegistryStore } from '../lib/registry-store';
import { getAnsiCodePage } from '../lib/emu/memory';
import { loadPixelFonts } from '../lib/gdi';
import { loadRegistry, saveRegistry } from '../lib/registry-db';
import { ProfileStore } from '../lib/profile-store';
import { loadProfiles, saveProfiles } from '../lib/profile-db';
import { detectPELanguageId, langToHtmlLang } from '../lib/lang';
import { loadSettings, getKeyboardLayout, t } from '../lib/regional-settings';
import { loadDosSettings } from '../lib/dos-settings';

interface EmulatorViewProps {
  arrayBuffer: ArrayBuffer;
  peInfo: PEInfo;
  additionalFiles?: Map<string, ArrayBuffer>;
  exeName: string;
  commandLine?: string;
  onStop: () => void;
  onFocus?: () => void;
  onReady?: () => void;
  onRunExe?: (arrayBuffer: ArrayBuffer, peInfo: PEInfo, additionalFiles?: Map<string, ArrayBuffer>, exeName?: string, commandLine?: string, onSetupEmulator?: (emu: Emulator) => void) => void;
  onOpenHelp?: (arrayBuffer: ArrayBuffer, fileName: string) => void;
  onSetupEmulator?: (emu: Emulator) => void;
  audioContext?: AudioContext | null;
  onTitleChange?: (title: string) => void;
  onIconChange?: (iconUrl: string | null) => void;
  onMinimize?: () => void;
  onRegisterCloseHandler?: (handler: () => void) => void;
  processRegistry?: ProcessRegistry;
  /** Bring the window to the front, even when it is minimized */
  onActivate?: () => void;
  zIndex?: number;
  focused?: boolean;
  minimized?: boolean;
  /** Told when the program has nothing on the screen, and when it has again */
  onUnseenChange?: (unseen: boolean) => void;
}

function makeLParam(x: number, y: number): number {
  return ((y & 0xFFFF) << 16) | (x & 0xFFFF);
}

// Map DOM key codes to Windows virtual key codes (dynamic, based on regional settings)
function getKeyToVK(): Record<string, number> {
  const settings = loadSettings();
  return getKeyboardLayout(settings.keyboardLayout).codeToVK;
}



// --- Win2K Dialog ---

function Dialog({ info, emuRef, onDismiss, focused = true, flashTrigger, parentRef, lang }: {
  info: DialogInfo;
  emuRef: { current: Emulator | null };
  onDismiss: (action: number, values: Map<number, string>) => void;
  focused?: boolean;
  flashTrigger?: number;
  parentRef?: { current: HTMLDivElement | null };
  lang?: string;
}) {
  const [pressedControl, setPressedControl] = useState<number | null>(null);
  const [overlays, setOverlays] = useState<ControlOverlay[]>(info.overlays);
  const [initialPos, setInitialPos] = useState<{ x: number; y: number } | undefined>(undefined);
  const [visible, setVisible] = useState(false);
  const measureRef = useRef<HTMLDivElement>(null);

  const handleCancel = () => onDismiss(2, info.controlValues);

  // Redirect mainWindow to dialog hwnd so renderControlOverlay sends WM_COMMAND to the dialog.
  // Also intercept onControlsChanged so notifyControlOverlays updates the dialog's own overlays
  // instead of contaminating the parent window's controlOverlays state.
  const dialogEmuRef = useRef<{ current: Emulator | null }>({ current: null });
  const emu = emuRef?.current ?? null;
  if (emu) {
    dialogEmuRef.current.current = new Proxy(emu, {
      get(target, prop) {
        if (prop === 'mainWindow') return info.hwnd;
        if (prop === 'onControlsChanged') return (controls: ControlOverlay[]) => setOverlays(controls);
        return target[prop as keyof Emulator];
      },
    });
  } else {
    dialogEmuRef.current.current = null;
  }

  useLayoutEffect(() => {
    if (!measureRef.current) return;
    const dlgRect = measureRef.current.getBoundingClientRect();
    const parentRect = parentRef?.current?.getBoundingClientRect();
    const cx = parentRect ? parentRect.left + parentRect.width / 2 : window.innerWidth / 2;
    const cy = parentRect ? parentRect.top + parentRect.height / 2 : window.innerHeight / 2;
    setInitialPos({ x: cx - dlgRect.width / 2, y: cy - dlgRect.height / 2 });
  }, []);

  // Show only after Window has applied the position (one render cycle after initialPos is set)
  useEffect(() => {
    if (initialPos) setVisible(true);
  }, [initialPos]);



  return (
    <div ref={measureRef} onClick={(e) => e.stopPropagation()} style={{ visibility: visible ? 'visible' : 'hidden', position: 'absolute', font: '12px/1 "Tahoma",sans-serif' }}>
      <Window
        title={info.title}
        style={info.style | WS_DLGFRAME}
        clientW={info.width}
        clientH={info.height}
        focused={focused}
        draggable
        initialPos={initialPos}
        flashTrigger={flashTrigger}
        lang={lang}
        onClose={handleCancel}
      >
          <div style={{ width: '100%', height: '100%', background: '#D4D0C8' }}>
            {overlays.map((ctrl) => {
              const rendered = renderControlOverlay(ctrl, dialogEmuRef.current, setPressedControl, pressedControl);
              // Wrap OK (id=1) and Cancel (id=2) buttons to also dismiss the dialog
              if (effectiveClass(ctrl) === 'BUTTON' && (ctrl.controlId === 1 || ctrl.controlId === 2)) {
                const action = ctrl.controlId;
                return <div key={ctrl.childHwnd} onClick={() => onDismiss(action, info.controlValues)}>{rendered}</div>;
              }
              return rendered;
            })}
          </div>
        </Window>
    </div>
  );
}

// --- MDI Child Window Rendering ---

function renderMdiChildOverlay(
  ctrl: ControlOverlay,
  emuRef: { current: Emulator | null },
  setPressedControl: (id: number | null) => void,
  pressedControl: number | null,
  _onResizeStart: ((edge: string, e: PointerEvent) => void) | undefined,
  mdiDrag?: { current: { hwnd: number; startX: number; startY: number; startWndX: number; startWndY: number } | null },
  mdiResize?: { current: { hwnd: number; edge: string; startX: number; startY: number; startWndX: number; startWndY: number; startW: number; startH: number } | null },
  zIndex?: number,
) {
  const emu = emuRef.current;
  if (!emu?.isNE && mdiDrag && mdiResize) {
    return (
      <MdiWindow ctrl={ctrl} emuRef={emuRef} move={mdiDrag} resize={mdiResize} zIndex={zIndex ?? 15}>
        {ctrl.mdiChildren?.map(child => renderControlOverlay(child, emuRef, setPressedControl, pressedControl, _onResizeStart))}
      </MdiWindow>
    );
  }
  const isWin16 = !!emu?.isNE;
  const { bw, captionH } = getNonClientMetrics(ctrl.style, false, isWin16);
  const isMaximized = !!ctrl.isMdiMaximized;
  const isMinimized = !!ctrl.isMdiMinimized;
  const MINIMIZED_WIDTH = 160;
  const clientW = isMinimized ? MINIMIZED_WIDTH - 2 * bw : Math.max(0, ctrl.width - 2 * bw);
  const clientH = isMinimized ? 0 : Math.max(0, ctrl.height - 2 * bw - captionH);

  const activateMdiChild = () => {
    const emu = emuRef.current;
    if (!emu) return;
    const childWnd = emu.handles.get<WindowInfo>(ctrl.childHwnd);
    if (!childWnd) return;
    const mdiClient = emu.handles.get<WindowInfo>(childWnd.parent);
    if (!mdiClient) return;
    // Already active? skip
    if (mdiClient.mdiActiveChild === ctrl.childHwnd) return;
    // Set active child
    mdiClient.mdiActiveChild = ctrl.childHwnd;
    // Move to end of childList for z-ordering
    if (mdiClient.childList) {
      const idx = mdiClient.childList.indexOf(ctrl.childHwnd);
      if (idx >= 0) {
        mdiClient.childList.splice(idx, 1);
        mdiClient.childList.push(ctrl.childHwnd);
      }
    }
    emu.notifyControlOverlays();
  };

  const handleRestore = () => {
    const emu = emuRef.current;
    if (!emu) return;
    const childWnd = emu.handles.get<WindowInfo>(ctrl.childHwnd);
    if (!childWnd) return;
    const mdiClient = emu.handles.get<WindowInfo>(childWnd.parent);
    // Restore from minimized state
    const saved = childWnd._preMinRect ?? { x: 0, y: 0, w: 300, h: 200 };
    childWnd.x = saved.x;
    childWnd.y = saved.y;
    childWnd.width = saved.w;
    childWnd.height = saved.h;
    childWnd._preMinRect = undefined;
    childWnd.minimized = false;
    childWnd.visible = true;
    invalidate(childWnd);
    // MDICLIENT background needs repaint after child layout change
    if (mdiClient) { invalidate(mdiClient, null, true); }
    const { cw, ch } = getClientSize(childWnd.style, false, childWnd.width, childWnd.height, !!emu.isNE);
    emu.postMessage(ctrl.childHwnd, 0x0005, 0, makeLParam(cw, ch)); // WM_SIZE SIZE_RESTORED
    emu.notifyControlOverlays();
  };

  const handleMaximize = () => {
    const emu = emuRef.current;
    if (!emu) return;
    const childWnd = emu.handles.get<WindowInfo>(ctrl.childHwnd);
    if (!childWnd) return;
    const mdiClient = emu.handles.get<WindowInfo>(childWnd.parent);
    if (!mdiClient) return;
    // If minimized, restore first then maximize
    if (childWnd.minimized) {
      const saved = childWnd._preMinRect ?? { x: 0, y: 0, w: 300, h: 200 };
      childWnd.x = saved.x;
      childWnd.y = saved.y;
      childWnd.width = saved.w;
      childWnd.height = saved.h;
      childWnd._preMinRect = undefined;
      childWnd.minimized = false;
      childWnd.visible = true;
    }
    if (childWnd.maximized) {
      // Restore from maximized
      const saved = childWnd._preMaxRect ?? { x: 0, y: 0, w: 300, h: 200 };
      childWnd.x = saved.x;
      childWnd.y = saved.y;
      childWnd.width = saved.w;
      childWnd.height = saved.h;
      childWnd._preMaxRect = undefined;
      childWnd.maximized = false;
      // MDICLIENT background was hidden by maximized child — needs repaint
      invalidate(mdiClient, null, true);
    } else {
      // Save pre-maximize state
      childWnd._preMaxRect = { x: childWnd.x, y: childWnd.y, w: childWnd.width, h: childWnd.height };
      // Maximize to fill MDICLIENT area
      childWnd.x = 0;
      childWnd.y = 0;
      childWnd.width = mdiClient.width || (emu.canvas?.width ?? 640);
      childWnd.height = mdiClient.height || (emu.canvas?.height ?? 480);
      childWnd.maximized = true;
    }
    invalidate(childWnd);
    const { cw, ch } = getClientSize(childWnd.style, false, childWnd.width, childWnd.height, !!emu.isNE);
    emu.postMessage(ctrl.childHwnd, 0x0005, childWnd.maximized ? 2 : 0, makeLParam(cw, ch)); // WM_SIZE
    emu.notifyControlOverlays();
  };

  const handleMinimize = () => {
    const emu = emuRef.current;
    if (!emu) return;
    const childWnd = emu.handles.get<WindowInfo>(ctrl.childHwnd);
    if (!childWnd) return;
    const mdiClient = emu.handles.get<WindowInfo>(childWnd.parent);
    if (!mdiClient) return;
    // If maximized, save max rect and unmaximize first
    if (childWnd.maximized) {
      // _preMaxRect already saved, just clear maximized
      childWnd.maximized = false;
      // MDICLIENT background was hidden by maximized child — needs repaint
      invalidate(mdiClient, null, true);
    }
    // Save pre-minimize rect (use current or _preMaxRect if was maximized)
    if (!childWnd._preMinRect) {
      childWnd._preMinRect = childWnd._preMaxRect
        ? { ...childWnd._preMaxRect }
        : { x: childWnd.x, y: childWnd.y, w: childWnd.width, h: childWnd.height };
    }
    // Count existing minimized children to compute slot position
    let minSlot = 0;
    if (mdiClient.childList) {
      for (const sibHwnd of mdiClient.childList) {
        if (sibHwnd === ctrl.childHwnd) continue;
        const sib = emu.handles.get<WindowInfo>(sibHwnd);
        if (sib?.minimized) minSlot++;
      }
    }
    const mdiH = mdiClient.height || (emu.canvas?.height ?? 480);
    const minH = captionH + 2 * bw;
    childWnd.minimized = true;
    childWnd.x = minSlot * (MINIMIZED_WIDTH + 2);
    childWnd.y = mdiH - minH;
    childWnd.width = MINIMIZED_WIDTH;
    childWnd.height = minH;
    invalidate(childWnd);
    emu.notifyControlOverlays();
  };

  // Clip MDI child to MDICLIENT bounds so it doesn't overlap toolbar/statusbar/drivebar
  const clipStyle: Record<string, string | number | undefined> = {
    position: 'absolute',
    left: `${ctrl.x}px`,
    top: `${ctrl.y}px`,
    zIndex: zIndex ?? 15,
  };
  if (ctrl.mdiClientRect) {
    const cr = ctrl.mdiClientRect;
    // Compute inset values: distance from each edge of the MDI child to the MDICLIENT boundary
    const clipTop = Math.max(0, cr.y - ctrl.y);
    const clipLeft = Math.max(0, cr.x - ctrl.x);
    const clipBottom = Math.max(0, (ctrl.y + ctrl.height) - (cr.y + cr.h));
    const clipRight = Math.max(0, (ctrl.x + ctrl.width) - (cr.x + cr.w));
    if (clipTop > 0 || clipLeft > 0 || clipBottom > 0 || clipRight > 0) {
      clipStyle.clipPath = `inset(${clipTop}px ${clipRight}px ${clipBottom}px ${clipLeft}px)`;
    }
  }

  return (
    <div key={ctrl.childHwnd} style={clipStyle}
    onPointerDown={activateMdiChild}
    >
      <Window
        title={ctrl.title || ''}
        style={ctrl.style}
        clientW={clientW}
        clientH={clientH}
        clientBg="transparent"
        focused={!!ctrl.isMdiActive}
        maximized={isMaximized}
        minimized={isMinimized}
        onTitleBarMouseDown={(e: PointerEvent) => {
          if ((e.target as HTMLElement).closest('span[style*="border"]')) return;
          if (isMaximized) return;
          e.preventDefault();
          activateMdiChild();
          const childWnd = emuRef.current?.handles.get<WindowInfo>(ctrl.childHwnd);
          if (childWnd && mdiDrag) {
            mdiDrag.current = {
              hwnd: ctrl.childHwnd,
              startX: e.clientX, startY: e.clientY,
              startWndX: childWnd.x, startWndY: childWnd.y,
            };
          }
        }}
        onTitleBarDblClick={isMinimized ? handleRestore : handleMaximize}
        onResizeStart={(!isMaximized && !isMinimized) ? (edge: string, e: PointerEvent) => {
          e.preventDefault();
          activateMdiChild();
          const childWnd = emuRef.current?.handles.get<WindowInfo>(ctrl.childHwnd);
          if (childWnd && mdiResize) {
            mdiResize.current = {
              hwnd: ctrl.childHwnd, edge,
              startX: e.clientX, startY: e.clientY,
              startWndX: childWnd.x, startWndY: childWnd.y,
              startW: childWnd.width, startH: childWnd.height,
            };
          }
        } : undefined}
        onClose={() => {
          emuRef.current?.postMessage(ctrl.childHwnd, WM_SYSCOMMAND, SC_CLOSE, 0);
        }}
        onMaximize={isMinimized ? handleRestore : handleMaximize}
        onMinimize={isMinimized ? undefined : handleMinimize}
      >
        {!isMinimized && ctrl.mdiChildren?.map(childCtrl =>
          renderControlOverlay(childCtrl, emuRef, setPressedControl, pressedControl, _onResizeStart)
        )}
      </Window>
    </div>
  );
}


// --- Main EmulatorView ---

/** The message about libraries that were missing when the program started */
const MISSING_DLLS_BOX = -99;

/** The frame that a window gets here */
const FRAME_WIDTH = 3, CAPTION_HEIGHT = 19;
/** Where a main window appears */
const placeOnPage = ({ x, y, width, height }: WindowInfo): { x: number; y: number } =>
  ({ x: Math.max(0, Math.min(x, window.innerWidth - width)), y: Math.max(0, Math.min(y, window.innerHeight - height)) });

/** The window follows its frame on the page */
function shiftMainWindow(emu: Emulator | null, dx: number, dy: number): WindowInfo | null {
  const wnd = emu?.handles.get<WindowInfo>(emu.mainWindow);
  if (!emu || !wnd || (!dx && !dy)) return null;
  wnd.x += dx;
  wnd.y += dy;
  emu.notifyControlOverlays();
  return wnd;
}

function tellPlace(emu: Emulator | null): void {
  const wnd = emu?.handles.get<WindowInfo>(emu.mainWindow);
  if (!emu || !wnd) return;
  const { bw, captionH, menuH } = getNonClientMetrics(wnd.style, wnd.hMenu !== 0, emu.isNE, wnd.shaped);
  emu.postMessage(wnd.hwnd, WM_MOVE, 0, makeLParam(wnd.x + bw, wnd.y + bw + captionH + menuH));
}

export function EmulatorView({ onActivate, onUnseenChange, arrayBuffer, peInfo, additionalFiles, exeName, commandLine, onStop, onFocus, onReady, onRunExe, onOpenHelp, onSetupEmulator, audioContext: sharedAudioContext, onTitleChange, onIconChange, onMinimize, onRegisterCloseHandler, processRegistry, zIndex = 100, focused = true, minimized: minimizedProp }: EmulatorViewProps) {
  const exeBaseName = exeName.split(/[/\\]/).pop() || exeName;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const emuRef = useRef<Emulator | null>(null);
  const programMenus = useProgramMenus(emuRef);
  /** The main window paints its frame itself */
  const [shapedWindow, setShapedWindow] = useState(false);
  const [windowClip, setWindowClip] = useState<string | undefined>(undefined);
  const detectedLang = langToHtmlLang(detectPELanguageId(peInfo.resources)) || undefined;
  const [windowTitle, setWindowTitle] = useState('');
  const [windowStyle, setWindowStyle] = useState(0x00CF0000); // WS_OVERLAPPEDWINDOW
  const [canvasSize, setCanvasSize] = useState({ w: 320, h: 240 });
  const [iconUrl, setIconUrl] = useState<string | null>(null);
  const [dialogInfo, setDialogInfo] = useState<DialogInfo | null>(null);
  const [controlOverlays, setControlOverlays] = useState<ControlOverlay[]>([]);
  const [popups, setPopups] = useState<PopupWindow[]>([]);
  const [pressedControl, setPressedControl] = useState<number | null>(null);
  const [minimized, setMinimized] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [windowPos, setWindowPos] = useState({ x: 40, y: 10 });
  const resizeDrag = useRef<{ edge: string; startX: number; startY: number; startW: number; startH: number; startPosX: number; startPosY: number } | null>(null);
  const moveDrag = useRef<{ startX: number; startY: number; startPosX: number; startPosY: number } | null>(null);
  const mdiDrag = useRef<{ hwnd: number; startX: number; startY: number; startWndX: number; startWndY: number } | null>(null);
  const mdiResize = useRef<{ hwnd: number; edge: string; startX: number; startY: number; startWndX: number; startWndY: number; startW: number; startH: number } | null>(null);
  /** The main window and its place when the page last heard of it */
  const placed = useRef({ hwnd: 0, x: 0, y: 0 });
  const maximizedRef = useRef(false);
  const minimizedRef = useRef(false);
  const shownPos = useRef({ x: 40, y: 10 });
  /** Move the frame on the page without a word to the program */
  const showAt = (to: { x: number; y: number }) => { shownPos.current = to; setWindowPos(to); };
  /** The user moves the window */
  const moveTo = (to: { x: number; y: number }) => {
    const wnd = shiftMainWindow(emuRef.current, to.x - shownPos.current.x, to.y - shownPos.current.y);
    if (wnd) placed.current = { hwnd: wnd.hwnd, x: wnd.x, y: wnd.y };
    showAt(to);
  };
  const preMaxState = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  const mouseIsDown = useRef(false);
  const desktopRef = useRef<HTMLDivElement>(null);
  const [resetCount, setResetCount] = useState(0);
  const [windowReady, setWindowReady] = useState(false);
  const [hasMainWindow, setHasMainWindow] = useState(false);
  const [mainWindowHidden, setMainWindowHidden] = useState(false);
  const [isConsole, setIsConsole] = useState(false);
  const [consoleZoom, setConsoleZoom] = useState<1 | 2>(1);
  /** What the user chose; until then text is smoothed and pictures keep their pixels */
  const [smoothChoice, setSmoothChoice] = useState<boolean | null>(null);
  // Bumped whenever the DOS console's screen layout (graphics ↔ text mode,
  // text rows × charH) changes — triggers a re-render so consoleClientH
  // re-reads the up-to-date emu state.
  const [consoleLayoutBump, setConsoleLayoutBump] = useState(0);
  const handleScreenLayoutChange = useCallback(() => {
    setConsoleLayoutBump(b => b + 1);
  }, []);
  const [ownsScreen, setOwnsScreen] = useState(false);
  const [crashInfo, setCrashInfo] = useState<{ eip: string; description: string } | null>(null);
  const missingDllsBoxRef = useRef(false);
  const [messageBoxes, setMessageBoxes] = useState<{ id: number; caption: string; text: string; type: number; isExit?: boolean }[]>([]);
  const [commonDialog, setCommonDialog] = useState<CommonDialogRequest | null>(null);
  const [findRequest, setFindRequest] = useState<FindRequest | null>(null);
  const [modalFlashTrigger, setModalFlashTrigger] = useState(0);
  const flashModal = useCallback(() => setModalFlashTrigger(c => c + 1), []);

  const [pointerHeld, setPointerHeld] = useState(false);
  const heldPointer = useCallback(() => (emuRef.current ? pointerInMainWindow(emuRef.current) : { x: 0, y: 0 }), []);
  useEffect(() => {
    const onChange = (): void => emuRef.current?.pointerHold.willJump();
    document.addEventListener('pointerlockchange', onChange);
    return () => document.removeEventListener('pointerlockchange', onChange);
  }, []);
  const fullScreen = useFullScreen({
    root: desktopRef, picture: canvasRef, focused, takesScreen: ownsScreen && !minimizedProp,
    dialogOpen: messageBoxes.length > 0 || !!dialogInfo || !!commonDialog,
    onBeyond: (dx, dy) => emuRef.current?.rawInput.moveFurther(dx, dy),
    held: pointerHeld ? heldPointer : null,
    width: isConsole ? 640 * consoleZoom : canvasSize.w, height: isConsole ? 480 * consoleZoom : canvasSize.h,
  });

  // When restored from taskbar, send SC_RESTORE to the emulator
  const prevMinimized = useRef(minimizedProp);
  useEffect(() => {
    if (prevMinimized.current && !minimizedProp) {
      const emu = emuRef.current;
      if (emu?.mainWindow) {
        emu.postMessage(emu.mainWindow, WM_SYSCOMMAND, SC_RESTORE, 0);
      }
    }
    prevMinimized.current = minimizedProp;
  }, [minimizedProp]);

  useEffect(() => {
    if (!canvasRef.current) return;

    // Reset all UI state on restart
    setShapedWindow(false);
    setWindowClip(undefined);
    setControlOverlays([]);
    setPopups([]);
    setDialogInfo(null);
    setWindowTitle('');
    showAt({ x: 40, y: 10 });
    setMinimized(false);
    setMaximized(false);
    setOwnsScreen(false);
    setWindowReady(false);
    setHasMainWindow(false);
    setCrashInfo(null);
    setMessageBoxes([]);
    setConsoleZoom(1);
    preMaxState.current = null;

    const canvas = canvasRef.current;
    const emu = new Emulator();
    emu.configuredLcid = loadSettings().localeId;

    // Populate the emulator's virtualFiles metadata list from IndexedDB.
    // Only names + sizes are read — the data cache fills lazily via
    // FileManager.fetchFileData on first access, so launching an EXE no longer
    // pays the structured-clone cost of every other stored binary.
    const syncVirtualFiles = async (e: Emulator) => {
      const metas = await listFileMetadata();
      e.fs.virtualFiles = metas.map(m => ({ name: m.name, size: m.size }));
    };
    // Targeted update of virtualFiles + virtualFileCache from a
    // `desktop-files-changed` event. Guest-originated saves have already
    // refreshed both structures synchronously inside saveVirtualFile, so we
    // must not invalidate those cache entries. UI-originated adds may replace
    // the content of an existing cached entry, so their cache slots are
    // invalidated and will be lazily refetched on the next access.
    const applyChange = async (detail: DesktopFilesChangedDetail | null) => {
      if (!detail) {
        await syncVirtualFiles(emu);
        return;
      }
      const fs = emu.fs as typeof emu.fs & { virtualFileCache?: Map<string, ArrayBuffer> };
      const cache = fs.virtualFileCache;
      for (const name of detail.deleted ?? []) {
        fs.virtualFiles = fs.virtualFiles.filter(f => f.name !== name);
        cache?.delete(name.toUpperCase());
      }
      if ((detail.added?.length ?? 0) > 0) {
        const metas = await listFileMetadata();
        const byName = new Map(metas.map(m => [m.name, m]));
        for (const name of detail.added ?? []) {
          const m = byName.get(name);
          if (!m) continue;
          const existing = fs.virtualFiles.find(f => f.name === name);
          if (existing) existing.size = m.size;
          else fs.virtualFiles.push({ name: m.name, size: m.size });
          if (detail.source === 'ui') cache?.delete(name.toUpperCase());
        }
      }
    };
    const onDesktopChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<DesktopFilesChangedDetail>).detail ?? null;
      applyChange(detail);
    };
    window.addEventListener('desktop-files-changed', onDesktopChanged);

    // Async init for registry + profiles, then start emulator
    const registrySaver = createDelayedSaver('registry', saveRegistry);
    const profileSaver = createDelayedSaver('profiles', saveProfiles);
    const savePending = () => { registrySaver.flush(); profileSaver.flush(); };
    window.addEventListener('pagehide', savePending);
    const initAndRun = async () => {
      // Load registry, profiles, and virtual filesystem in parallel (independent IndexedDB reads)
      const [regData, profData] = await Promise.all([
        loadRegistry().catch(e => { console.warn('[REG] Failed to load registry from IndexedDB:', e); return null; }),
        loadProfiles().catch(e => { console.warn('[PROF] Failed to load profiles from IndexedDB:', e); return null; }),
        syncVirtualFiles(emu),
      ]);

      // Set up registry store with IndexedDB persistence
      const regStore = new RegistryStore();
      if (regData) regStore.deserialize(regData);
      regStore.addSystemValues();
      regStore.onChange = () => registrySaver.schedule(() => regStore.serialize());
      emu.registryStore = regStore;

      // Set up profile store with IndexedDB persistence
      const profStore = new ProfileStore();
      if (profData) profStore.deserialize(profData);
      profStore.onChange = () => profileSaver.schedule(() => profStore.serialize());
      emu.profileStore = profStore;

      // Apply DOS settings BEFORE load() so setupDosEnvironment sees the correct flags
      // (EMS device header, XMS stubs, etc. are set up during load for MZ files).
      const dsPre = loadDosSettings();
      emu.dosEnableXms = dsPre.xms;
      emu.dosEnableEms = dsPre.ems;
      emu.dosEnableSoundBlaster = dsPre.soundBlaster;
      emu.dosEnableAdlib = dsPre.adlib;
      emu.dosEnableGus = dsPre.gus;
      emu.dosSpeedFactor = dsPre.speed;
      emu.traceApi = dsPre.traceApi;

      await emu.load(arrayBuffer, peInfo, canvas);
      await Promise.all([loadPixelFonts(getAnsiCodePage()), addFolderFonts(emu)]);
    };

    try {
      // Extract the first app icon for the title bar
      const icons = extractIcons(peInfo, arrayBuffer);
      if (icons.length > 0) {
        const url = URL.createObjectURL(icons[0].blob);
        setIconUrl(url);
        onIconChange?.(url);
      }

      if (additionalFiles) {
        for (const [name, data] of additionalFiles) {
          emu.additionalFiles.set(name, data);
        }
      }

      if (commandLine) emu.commandLine = commandLine;
      emu.exeName = exeName;
      if (processRegistry) {
        emu.processRegistry = processRegistry;
        processRegistry.register(emu, exeName);
      }
      emu.screenWidth = window.innerWidth;
      emu.screenHeight = window.innerHeight;

      // Wire up async file I/O to IndexedDB via FileManager (before load() so
      // NE DLL loading can fetch DLLs from PATH directories in IndexedDB)
      emu.fs.onFileRequest = (fileName: string) => getFile(fileName);
      emu.fs.onFileSave = (fileName: string, data: ArrayBuffer) => {
        addFile(fileName, data).then(() =>
          dispatchDesktopFilesChanged({ source: 'guest', added: [fileName] })
        );
      };
      emu.fs.onFileDelete = (fileName: string) => {
        deleteFile(fileName).then(() =>
          dispatchDesktopFilesChanged({ source: 'guest', deleted: [fileName] })
        );
      };

      // Wire up browser download for Z:\ file save
      emu.fs.onFileSaveExternal = (name, data) => {
        const blob = new Blob([data]);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      };

      onSetupEmulator?.(emu);

      emuRef.current = emu;
      (globalThis as typeof globalThis & { __emu?: unknown }).__emu = emu;
      onRegisterCloseHandler?.(() => {
        if (emu.mainWindow) {
          emu.postMessage(emu.mainWindow, WM_SYSCOMMAND, SC_CLOSE, 0);
        } else {
          onStop();
        }
      });

      emu.onConsoleTitleChange = () => {
        setWindowTitle(emu.consoleTitle);
        onTitleChange?.(emu.consoleTitle);
      };

      // Listen for window changes from emulator
      emu.onWindowChange = (wnd: WindowInfo) => {
        setWindowReady(prev => { if (!prev) onReady?.(); return true; });
        setHasMainWindow(true);
        if (wnd.visible && !shown) {
          shown = true;
          requestAnimationFrame(() => requestAnimationFrame(() => { laidOut = true; }));
        }
        if (emu.mainWindow && wnd.hwnd !== emu.mainWindow) return; // other windows have frames of their own
        setMainWindowHidden(!!emu.mainWindow && !wnd.visible);
        setWindowTitle(wnd.title);
        onTitleChange?.(wnd.title);
        // A program that has the whole screen still gets a frame on our desktop
        const whole = takesScreen(emu, wnd);
        setOwnsScreen(whole);
        setWindowStyle(whole ? wnd.style | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX : wnd.style);
        setMinimized(!!wnd.minimized);
        if (wnd.minimized && !minimizedRef.current) onMinimize?.();
        minimizedRef.current = !!wnd.minimized;
        setMaximized(!!wnd.maximized);
        if (emu.mainWindow && wnd.hwnd === emu.mainWindow) {
          programMenus.update();
          setShapedWindow(!!wnd.shaped);
          setWindowClip(shapeClip(wnd));
        }
        // Use emulated window position only for initial mainWindow placement (cascade),
        // not for runtime MoveWindow/SetWindowPos or non-main windows
        if (emu.mainWindow && wnd.hwnd === emu.mainWindow && !wnd.minimized && (placed.current.hwnd !== wnd.hwnd || placed.current.x !== wnd.x || placed.current.y !== wnd.y || maximizedRef.current !== !!wnd.maximized)) {
          placed.current = { hwnd: wnd.hwnd, x: wnd.x, y: wnd.y };
          maximizedRef.current = !!wnd.maximized;
          showAt(wnd.maximized ? { x: 0, y: 0 } : placeOnPage(wnd));
          const normal = wnd._preMaxRect;
          if (wnd.maximized && normal) {
            const { cw, ch } = getClientSize(wnd.style, wnd.hMenu !== 0, normal.w, normal.h, emu.isNE, wnd.shaped);
            preMaxState.current = { x: normal.x, y: normal.y, w: cw, h: ch };
          }
        }
        if (canvas && !wnd.minimized) {
          setCanvasSize({ w: canvas.width, h: canvas.height });
        }
      };

      emu.onShowDialog = (info: DialogInfo) => {
        setDialogInfo(info);
        // Programs like ssmaze.scr /c show a dialog without creating a main window.
        setWindowReady(prev => { if (!prev) onReady?.(); return true; });
      };
      emu.onCloseDialog = () => setDialogInfo(null);
      emu.onControlsChanged = (controls: ControlOverlay[]) => setControlOverlays(controls);
      emu.onPopupsChanged = setPopups;
      emu.onMovePointer = fullScreen.movePointer;
      emu.pointerHold.onChange = setPointerHeld;
      emu.restingMouse = () => {
        const mouse = mouseOnPage();
        if (!mouse || !canvasRef.current) return null;
        if (laidOut) return pixelAt(canvasRef.current, mouse);
        // Screen savers ask before their window is in its place on the page
        const wnd = emu.handles.get<WindowInfo>(emu.mainWindow);
        if (!wnd) return { x: mouse.clientX, y: mouse.clientY };
        const framed = emu.displayModeSet || (wnd.style & WS_CAPTION) === WS_CAPTION, place = placeOnPage(wnd);
        return { x: mouse.clientX - place.x - (framed ? FRAME_WIDTH : 0), y: mouse.clientY - place.y - (framed ? FRAME_WIDTH + CAPTION_HEIGHT : 0) };
      };
      programMenus.attach(emu);
      emu.onShowFind = setFindRequest;
      emu.onShowCommonDialog = (request) => {
        // It is gone as soon as it has a result
        const close = () => setCommonDialog(null);
        setCommonDialog(request.type === 'color' ? { ...request, onResult: (color: number | null) => { close(); request.onResult(color); } }
          : request.type === 'font' ? { ...request, onResult: (font: FontChoice | null) => { close(); request.onResult(font); } } : request);
        setWindowReady(prev => { if (!prev) onReady?.(); return true; });
      };
      emu.onShowMessageBox = (id, caption, text, type) => {
        if (!emu.mainWindow) setHasMainWindow(false); // it has been destroyed
        setMessageBoxes(prev => [...prev, { id, caption, text, type }]);
        // Programs like winver.exe show a message box without creating a main window.
        // Ensure the UI becomes visible so the message box can be seen.
        setWindowReady(prev => { if (!prev) onReady?.(); return true; });
      };
      emu.onCrash = (eip: string, description: string) => { setCrashInfo({ eip, description }); onReady?.(); };
      // Whether the program has got as far as showing something
      let shown = false, laidOut = false;
      const missingDllsBox = (names: string[], isExit = false) => {
        const s = t(), dlls = names.map(name => name.toUpperCase()).join(', ');
        missingDllsBoxRef.current = true;
        setWindowReady(true);
        onReady?.();
        setMessageBoxes(prev => [...prev, {
          id: MISSING_DLLS_BOX,
          caption: exeBaseName,
          text: `${s.missingDlls.replace('{0}', dlls)}\n\n${s.missingDllsHint}`,
          type: MB_ICONWARNING,
          isExit,
        }]);
      };
      emu.onActivate = () => onActivate?.();
      emu.onReboot = () => { location.reload(); };
      emu.onExit = () => {
        emu.destroyAudio();
        emu.onProcessEnd?.(emu.exitCode);
        if (emu.isConsole && !emu.endedFromOutside) {
          // Keep window open so user can see output, show a message box like cmd.exe
          const finishedTitle = `Finished - ${emu.consoleTitle || exeBaseName}`;
          emu.consoleTitle = finishedTitle;
          setWindowTitle(finishedTitle);
          onTitleChange?.(finishedTitle);
          setMessageBoxes(prev => [...prev, { id: -1, caption: exeBaseName, text: t().processExited.replace('{0}', String(emu.exitCode)), type: 0 /* MB_OK */, isExit: true }]);
          return;
        }
        // The program may have ended because of the missing libraries: leave the message up
        if (missingDllsBoxRef.current && !emu.endedFromOutside) {
          setMessageBoxes(prev => prev.map(box => box.id === MISSING_DLLS_BOX ? { ...box, isExit: true } : box));
          return;
        }
        // One that ends at once may have looked for a library in vain
        if (!shown && !emu.endedFromOutside && emu.librariesNotFound.size) missingDllsBox([...emu.librariesNotFound], true);
        else onStop();
      };
      if (onOpenHelp) {
        emu.onOpenHelp = (fileBytes: ArrayBuffer, fileName: string) => {
          onOpenHelp(fileBytes, fileName);
        };
      }
      emu.onCreateProcess = child => {
        // A launcher often has no window of its own
        onReady?.();
        const childPe = /\.com$/i.test(child.path) ? parseCOM(child.data) : parsePE(child.data);
        onRunExe?.(child.data, childPe, child.libraries, child.path, child.args, childEmu => {
          processRegistry?.renumber(childEmu, child.pid);
          childEmu.parentPid = emu.pid;
          childEmu.currentDrive = child.currentDrive;
          childEmu.currentDirs = new Map(child.currentDirs);
          childEmu.fs.externalFiles = child.memoryFiles;
          childEmu.envVars = new Map(child.envVars);
          childEmu.onProcessEnd = child.exited;
          childEmu.onReady = child.ready;
          child.terminate = () => childEmu.onExit?.();
        });
      };

      // Child console process from console parent: run in-process, share console
      emu.onCreateChildConsole = async child => {
        const childPeInfo = /\.com$/i.test(child.path) ? parseCOM(child.data) : parsePE(child.data);

        // Create child emulator in-process
        const childEmu = new Emulator();
        childEmu.configuredLcid = loadSettings().localeId;
        for (const [name, data] of emu.additionalFiles) {
          childEmu.additionalFiles.set(name, data);
        }
        if (child.args) childEmu.commandLine = child.args;
        if (processRegistry) {
          childEmu.processRegistry = processRegistry;
          processRegistry.register(childEmu, child.path);
          processRegistry.renumber(childEmu, child.pid);
          childEmu.parentPid = emu.pid;
        }
        childEmu.screenWidth = emu.screenWidth;
        childEmu.screenHeight = emu.screenHeight;

        // Share file system, inherit current drive/directory
        childEmu.fs = emu.fs;
        childEmu.currentDrive = child.currentDrive;
        childEmu.currentDirs = child.currentDirs;
        childEmu.fs.externalFiles = child.memoryFiles;
        childEmu.envVars = child.envVars;

        // Apply DOS settings BEFORE load() — setupDosEnvironment in load() reads these flags
        {
          const ds = loadDosSettings();
          childEmu.dosEnableXms = ds.xms;
          childEmu.dosEnableEms = ds.ems;
          childEmu.dosEnableSoundBlaster = ds.soundBlaster;
          childEmu.dosEnableAdlib = ds.adlib;
          childEmu.dosEnableGus = ds.gus;
          childEmu.dosSpeedFactor = ds.speed;
          childEmu.traceApi = ds.traceApi;
        }

        // Load child (this creates its own consoleBuffer via initConsoleBuffer)
        await childEmu.load(child.data, childPeInfo, canvas);
        if (childEmu.isDOS) {
          childEmu.vga.refreshHz = loadDosSettings().refreshRate;
        }

        // Share console state AFTER load() so initConsoleBuffer doesn't overwrite
        childEmu.consoleBuffer = emu.consoleBuffer;
        childEmu.consoleCursorX = emu.consoleCursorX;
        childEmu.consoleCursorY = emu.consoleCursorY;
        childEmu.consoleAttr = emu.consoleAttr;
        childEmu.consoleMode = emu.consoleMode;
        childEmu.consoleInputMode = emu.consoleInputMode;
        childEmu.consoleInputBuffer = emu.consoleInputBuffer;

        // Allow child to create GUI windows or spawn its own children
        childEmu.onCreateProcess = emu.onCreateProcess;
        childEmu.onCreateChildConsole = emu.onCreateChildConsole;
        childEmu.onOpenHelp = emu.onOpenHelp;

        // When child writes to console, sync cursor back to parent and notify UI
        childEmu.onConsoleOutput = () => {
          emu.consoleCursorX = childEmu.consoleCursorX;
          emu.consoleCursorY = childEmu.consoleCursorY;
          emu.consoleAttr = childEmu.consoleAttr;
          emu.onConsoleOutput?.();
        };

        childEmu.onConsoleTitleChange = () => {
          emu.consoleTitle = childEmu.consoleTitle;
          emu.onConsoleTitleChange?.();
        };

        // When the child exits, give the console back to the parent
        childEmu.onExit = () => {
          processRegistry?.unregister(childEmu.pid);
          emu.consoleCursorX = childEmu.consoleCursorX;
          emu.consoleCursorY = childEmu.consoleCursorY;
          emu.consoleAttr = childEmu.consoleAttr;
          emu.onConsoleOutput?.();

          child.exited(childEmu.exitCode);
        };

        // Start the child
        childEmu.run();
      };

      // Load registry from IndexedDB then start
      initAndRun().then(() => {
        // Apply post-load DOS settings that depend on objects created during load()
        if (emu.isDOS) {
          const ds = loadDosSettings();
          emu.vga.refreshHz = ds.refreshRate;
        }

        // Assign shared AudioContext — created in App during user gesture
        if (sharedAudioContext) {
          emu.audioContext = sharedAudioContext;
          if (emu.isDOS) emu.dosAudio.init(sharedAudioContext);
        }

        // Console app detection (must be after load() which sets isDOS/isConsole)
        if (emu.isConsole) {
          setIsConsole(true);
          setWindowReady(true);
          if (!emu.consoleTitle) emu.consoleTitle = emu.exePath;
          setWindowTitle(emu.consoleTitle);
          onTitleChange?.(emu.consoleTitle);
          setWindowStyle(WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX);
          setCanvasSize({ w: 640, h: 480 });
          onReady?.();
        }

        emu.run();
        if (emu.missingDlls.length > 0) missingDllsBox(emu.missingDlls);
      });
    } catch (err: unknown) {
      console.error('Emulator error:', err);
    }

    return () => {
      window.removeEventListener('desktop-files-changed', onDesktopChanged);
      if (emuRef.current) {
        if (processRegistry && emuRef.current.pid) {
          processRegistry.unregister(emuRef.current.pid);
        }
        emuRef.current.destroyAudio();
        emuRef.current.stop();
        emuRef.current.onProcessEnd?.(emuRef.current.exitCode);
        emuRef.current = null;
      }
      window.removeEventListener('pagehide', savePending);
      savePending(); // a program often writes its settings while it closes
      if (iconUrl) URL.revokeObjectURL(iconUrl);
    };
  }, [arrayBuffer, peInfo, resetCount]);

  // Live-update DOS settings (speed) without restarting
  useEffect(() => {
    const onSettingsChanged = () => {
      const emu = emuRef.current;
      if (!emu || !emu.isDOS) return;
      const ds = loadDosSettings();
      emu.dosSpeedFactor = ds.speed;
      emu.vga.refreshHz = ds.refreshRate;
      emu.vga.invalidateRetraceCache();
    };
    window.addEventListener('retrotick-settings-changed', onSettingsChanged);
    return () => window.removeEventListener('retrotick-settings-changed', onSettingsChanged);
  }, []);

  // File open/save dialogs are now rendered as FileDialog components (see JSX below)

  // --- Resize drag handling ---
  const onResizeStart = useCallback((edge: string, e: PointerEvent) => {
    e.preventDefault();
    // Send WM_GETMINMAXINFO so the app can set its min track size (cached on WindowInfo after dispatch)
    const emu = emuRef.current;
    if (emu && emu.mainWindow) {
      const addr = emu.allocHeap(40); // MINMAXINFO = 40 bytes
      emu.postMessage(emu.mainWindow, WM_GETMINMAXINFO, 0, addr);
    }
    resizeDrag.current = { edge, startX: e.clientX, startY: e.clientY, startW: canvasSize.w, startH: canvasSize.h, startPosX: windowPos.x, startPosY: windowPos.y };
  }, [canvasSize, windowPos]);

  const applyCanvasToEmu = useCallback((w: number, h: number) => {
    const emu = emuRef.current;
    if (!emu || !emu.mainWindow) return;
    const wnd = emu.handles.get<WindowInfo>(emu.mainWindow);
    if (!wnd) return;
    emu.setupCanvasSize(w, h);
    const { bw, captionH, menuH } = getNonClientMetrics(wnd.style, wnd.hMenu !== 0, emu.isNE, wnd.shaped);
    wnd.width = w + 2 * bw;
    wnd.height = h + 2 * bw + captionH + menuH;
    // Coalesce: remove any pending WM_SIZE for the main window from the queue
    const queue = emu.messageQueue;
    for (let i = queue.length - 1; i >= 0; i--) {
      if (queue[i].hwnd === emu.mainWindow && queue[i].message === WM_SIZE) {
        queue.splice(i, 1);
      }
    }
    // For NE (Win16) apps: also store pending resize so GetMessage can
    // synthesize it before the queue, ensuring WM_SIZE+WM_PAINT in same tick.
    if (emu.isNE) {
      emu._pendingResizeLParam = makeLParam(w, h);
    }
    emu.postMessage(emu.mainWindow, WM_SIZE, 0, makeLParam(w, h));
    invalidate(wnd, null, true);
    emu.notifyControlOverlays();
  }, []);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      // MDI child move drag
      const md = mdiDrag.current;
      if (md) {
        const emu = emuRef.current;
        if (emu) {
          const childWnd = emu.handles.get<WindowInfo>(md.hwnd);
          if (childWnd) {
            const x = md.startWndX + e.clientX - md.startX, y = md.startWndY + e.clientY - md.startY;
            if (!emu.isNE) { moveMdiChild(emu, childWnd, x, y, childWnd.width, childWnd.height); return; }
            childWnd.x = x;
            childWnd.y = y;
            // Trigger main window repaint so canvas content follows the MDI child
            const mainWnd = emu.handles.get<WindowInfo>(emu.mainWindow);
            if (mainWnd) invalidate(mainWnd);
            // Repaint MDICLIENT background where child was
            const mdiClient = emu.handles.get<WindowInfo>(childWnd.parent);
            if (mdiClient && mdiClient.classInfo?.hbrBackground) {
              invalidate(mdiClient, null, true);
            }
            emu.notifyControlOverlays();
          }
        }
        return;
      }
      // MDI child resize drag
      const mr = mdiResize.current;
      if (mr) {
        const emu = emuRef.current;
        if (emu) {
          const childWnd = emu.handles.get<WindowInfo>(mr.hwnd);
          if (childWnd) {
            const dx = e.clientX - mr.startX;
            const dy = e.clientY - mr.startY;
            let w = mr.startW, h = mr.startH;
            let wx = mr.startWndX, wy = mr.startWndY;
            if (mr.edge.includes('e')) w = mr.startW + dx;
            if (mr.edge.includes('w')) { w = mr.startW - dx; wx = mr.startWndX + dx; }
            if (mr.edge.includes('s')) h = mr.startH + dy;
            if (mr.edge.includes('n')) { h = mr.startH - dy; wy = mr.startWndY + dy; }
            if (w < 80) { if (mr.edge.includes('w')) wx -= 80 - w; w = 80; }
            if (h < 40) { if (mr.edge.includes('n')) wy -= 40 - h; h = 40; }
            if (!emu.isNE) { moveMdiChild(emu, childWnd, wx, wy, w, h); return; }
            childWnd.x = wx;
            childWnd.y = wy;
            childWnd.width = w;
            childWnd.height = h;
            invalidate(childWnd);
            const mainWnd = emu.handles.get<WindowInfo>(emu.mainWindow);
            if (mainWnd) invalidate(mainWnd);
            // Repaint MDICLIENT background where child was
            const mdiClient = emu.handles.get<WindowInfo>(childWnd.parent);
            if (mdiClient && mdiClient.classInfo?.hbrBackground) {
              invalidate(mdiClient, null, true);
            }
            emu.notifyControlOverlays();
          }
        }
        return;
      }
      // Move drag
      const m = moveDrag.current;
      if (m) {
        moveTo({ x: m.startPosX + e.clientX - m.startX, y: m.startPosY + e.clientY - m.startY });
        return;
      }
      // Resize drag
      const d = resizeDrag.current;
      if (!d) return;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      let w = d.startW, h = d.startH;
      let px = d.startPosX, py = d.startPosY;
      if (d.edge.includes('e')) w = d.startW + dx;
      if (d.edge.includes('w')) { w = d.startW - dx; px = d.startPosX + dx; }
      if (d.edge.includes('s')) h = d.startH + dy;
      if (d.edge.includes('n')) { h = d.startH - dy; py = d.startPosY + dy; }
      // Windows SM_CXMINTRACK = 112 at 96 DPI (fits icon + caption buttons + borders)
      const SM_CXMINTRACK = 112;
      let minW = SM_CXMINTRACK, minH = 32;
      const emu = emuRef.current;
      if (emu && emu.mainWindow) {
        const wnd = emu.handles.get<WindowInfo>(emu.mainWindow);
        if (wnd && wnd.minTrackWidth) {
          const bw = getBorderWidth(wnd.style);
          const hasCaption = (wnd.style & WS_CAPTION) === WS_CAPTION;
          const captionH = hasCaption ? 19 : 0;
          const menuH = wnd.hMenu ? 19 : 0;
          minW = Math.max(SM_CXMINTRACK, wnd.minTrackWidth - 2 * bw);
          minH = Math.max(32, (wnd.minTrackHeight || 0) - 2 * bw - captionH - menuH);
        }
      }
      if (w < minW) { if (d.edge.includes('w')) px -= minW - w; w = minW; }
      if (h < minH) { if (d.edge.includes('n')) py -= minH - h; h = minH; }
      setCanvasSize({ w, h });
      moveTo({ x: px, y: py });
      applyCanvasToEmu(w, h);
    };
    const onUp = () => {
      if (mdiDrag.current) {
        mdiDrag.current = null;
        return;
      }
      if (mdiResize.current) {
        const emu = emuRef.current;
        const hwnd = mdiResize.current.hwnd;
        mdiResize.current = null;
        // Queue WM_SIZE via postMessage (safe from browser event handlers)
        if (emu) {
          const childWnd = emu.handles.get<WindowInfo>(hwnd);
          if (childWnd) {
            const { cw, ch } = getClientSize(childWnd.style, false, childWnd.width, childWnd.height, !!emu.isNE);
            emu.postMessage(hwnd, 0x0005, 0, makeLParam(cw, ch)); // WM_SIZE
          }
        }
        return;
      }
      if (moveDrag.current) { moveDrag.current = null; tellPlace(emuRef.current); return; }
      resizeDrag.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
  }, [canvasSize, applyCanvasToEmu]);

  /** A button that was let go and that the program has not heard of */
  const lateRelease = useRef<(() => void) | null>(null);
  const handlePointerEvent = useCallback((e: PointerEvent, msg: number) => {
    if (emuRef.current && canvasRef.current) postPointerMessage(emuRef.current, canvasRef.current, e, msg);
  }, []);

  // Document-level mouse listeners for SetCapture support (drag over overlays)
  useEffect(() => {
    const onDocMouseMove = (e: PointerEvent) => {
      if (!canvasRef.current) return;
      if (mouseIsDown.current) handlePointerEvent(e, WM_MOUSEMOVE);
      else if (focused && emuRef.current && e.target !== canvasRef.current) holdPointerAtEdge(emuRef.current, canvasRef.current, e);
    };
    const onDocMouseUp = (e: PointerEvent) => {
      if (!mouseIsDown.current || !canvasRef.current) return;
      mouseIsDown.current = false;
      const btn = e.button;
      const saved = { clientX: e.clientX, clientY: e.clientY, buttons: e.buttons } as PointerEvent;
      const report = () => {
        if (lateRelease.current !== report) return;
        lateRelease.current = null;
        handlePointerEvent(saved, WM_MOUSEMOVE);
        if (btn === 0) handlePointerEvent(saved, WM_LBUTTONUP);
        else if (btn === 2) handlePointerEvent(saved, WM_RBUTTONUP);
      };
      lateRelease.current = report;
      requestAnimationFrame(() => requestAnimationFrame(report));
    };
    document.addEventListener('pointermove', onDocMouseMove);
    document.addEventListener('pointerup', onDocMouseUp);
    return () => {
      document.removeEventListener('pointermove', onDocMouseMove);
      document.removeEventListener('pointerup', onDocMouseUp);
    };
  }, [handlePointerEvent, focused]);

  // Keys are for the active window only, not for the desktop or folder it was started from
  useEffect(() => {
    const active = document.activeElement;
    if (focused && active instanceof HTMLElement && !desktopRef.current?.contains(active)) active.blur();
  }, [focused]);

  // Keyboard input — post WM_KEYDOWN/WM_KEYUP to emulator
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!focused) return;
      // Don't intercept input into HTML form elements
      const emu = emuRef.current;
      if (!emu || !emu.mainWindow) return;
      const tag = (e.target as HTMLElement)?.tagName;
      const edit = editLeavingKey(emu, e);
      if (!edit && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')) return;
      // Don't intercept browser shortcuts (Ctrl+T, Ctrl+W, etc.)
      if (e.ctrlKey && !e.altKey && ['KeyT', 'KeyW', 'KeyN', 'KeyR', 'KeyL'].includes(e.code)) return;
      const keyToVK = getKeyToVK();
      const vk = keyToVK[e.code];
      if (vk === undefined) return;
      if (!edit || !browserActsToo(emu, edit, e.code)) e.preventDefault();
      emu.keyStates.add(vk);
      reportKey(emu.rawInput, e);
      if (emu.audioContext?.state === 'suspended') emu.audioContext.resume();
      const lParam = keyLParam(e);
      const target = edit || keyboardTarget(emu);
      if (!target) return;
      // TranslateMessage makes the WM_CHAR
      const char = keyChar(e);
      if (char === undefined) emu.keyChars.delete(vk); else emu.keyChars.set(vk, char);
      lateRelease.current?.();
      emu.postMessage(target, WM_KEYDOWN, vk, lParam);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (!focused) return;
      const emu = emuRef.current;
      if (!emu || !emu.mainWindow) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (/^Control/.test(e.code)) emu.keyStates.delete(getKeyToVK()[e.code]); // also where a field has the key
      const edit = editLeavingKey(emu, e);
      if (!edit && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')) return;
      const keyToVK = getKeyToVK();
      const vk = keyToVK[e.code];
      if (vk === undefined) return;
      e.preventDefault();
      emu.keyStates.delete(vk);
      reportKey(emu.rawInput, e);
      const target = edit || keyboardTarget(emu);
      if (target) emu.postMessage(target, WM_KEYUP, vk, keyLParam(e));
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [focused]);

  const displayMenus = useMemo<MenuResult[]>(() => (
    programMenus.bar.length ? [{ id: null, name: null, languageId: 0, menu: { isExtended: false, items: programMenus.bar } }] : []
  ), [programMenus.bar]);

  const handleMenuCommand = useCallback((id: number) => {
    const emu = emuRef.current;
    if (!emu || !emu.mainWindow) return;
    emu.postMessage(emu.mainWindow, WM_COMMAND, id, 0);
  }, []);

  const handleMenuOpen = useCallback((index: number) => {
    programMenus.openMenu(programMenus.bar[index]?.handle ?? 0, index);
  }, [programMenus]);

  const onTitleBarMouseDown = useCallback((e: PointerEvent) => {
    // Don't start drag on caption buttons
    if ((e.target as HTMLElement).closest('span[style*="border"]')) return;
    if (maximized) return;
    e.preventDefault();
    moveDrag.current = { startX: e.clientX, startY: e.clientY, startPosX: windowPos.x, startPosY: windowPos.y };
  }, [windowPos, maximized]);

  const handleMinimize = useCallback(() => {
    const emu = emuRef.current;
    if (emu?.mainWindow) {
      emu.postMessage(emu.mainWindow, WM_SYSCOMMAND, SC_MINIMIZE, 0);
    }
    // The taskbar hides the window by minimizedProp
    minimizedRef.current = true;
    onMinimize?.();
  }, [onMinimize]);

  const handleMaximize = useCallback(() => {
    const emu = emuRef.current;
    if (!emu || !emu.mainWindow) return;
    if (maximized) {
      // Restore
      emu.postMessage(emu.mainWindow, WM_SYSCOMMAND, SC_RESTORE, 0);
      const saved = preMaxState.current;
      if (saved) {
        showAt({ x: saved.x, y: saved.y });
        setCanvasSize({ w: saved.w, h: saved.h });
        preMaxState.current = null;
        // Defer so state settles before applying to emu
        setTimeout(() => applyCanvasToEmu(saved.w, saved.h), 0);
      }
      const wnd = emu.handles.get<WindowInfo>(emu.mainWindow);
      if (wnd) {
        if (saved) { wnd.x = placed.current.x = saved.x; wnd.y = placed.current.y = saved.y; }
        wnd.minimized = false; wnd.maximized = maximizedRef.current = false;
      }
      setMaximized(false);
      setMinimized(false);
    } else {
      // Maximize
      emu.postMessage(emu.mainWindow, WM_SYSCOMMAND, SC_MAXIMIZE, 0);
      preMaxState.current = { x: windowPos.x, y: windowPos.y, w: canvasSize.w, h: canvasSize.h };
      const wnd = emu.handles.get<WindowInfo>(emu.mainWindow);
      if (!wnd) return;
      const { w: dw, h: dh } = maximizedClient(wnd, window.innerWidth, window.innerHeight);
      showAt({ x: 0, y: 0 });
      setCanvasSize({ w: dw, h: dh });
      setTimeout(() => applyCanvasToEmu(dw, dh), 0);
      wnd._preMaxRect = { x: wnd.x, y: wnd.y, w: wnd.width, h: wnd.height };
      wnd.x = placed.current.x = 0; wnd.y = placed.current.y = 0; wnd.maximized = maximizedRef.current = true; wnd.minimized = false;
      setMaximized(true);
      setMinimized(false);
    }
  }, [maximized, windowPos, canvasSize, applyCanvasToEmu]);

  const handleTitleBarDblClick = useCallback(() => {
    if (minimized) {
      const emu = emuRef.current;
      if (!emu || !emu.mainWindow) return;
      emu.postMessage(emu.mainWindow, WM_SYSCOMMAND, SC_RESTORE, 0);
      const wnd = emu.handles.get<WindowInfo>(emu.mainWindow);
      if (wnd) {
        wnd.minimized = false; wnd.maximized = false;
        invalidate(wnd, null, true);
        emu.onWindowChange?.(wnd);
      }
    } else if (windowStyle & WS_MAXIMIZEBOX) {
      handleMaximize();
    }
  }, [minimized, handleMaximize, windowStyle]);

  // System-menu Move: cursor becomes "move" and the window follows the pointer
  // until the user clicks to commit (or presses Escape to cancel).
  const handleSystemMove = useCallback(() => {
    if (maximized) return;
    const startW = isConsole ? 640 * consoleZoom : canvasSize.w;
    const captionH = 19;
    const startPos = { x: windowPos.x, y: windowPos.y };
    const onMove = (e: PointerEvent) => {
      moveTo({ x: e.clientX - startW / 2, y: Math.max(0, e.clientY - captionH / 2) });
    };
    const cleanup = () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerdown', onCommit, true);
      document.removeEventListener('keydown', onKey);
      document.body.style.cursor = '';
    };
    const onCommit = (e: PointerEvent) => { e.preventDefault(); e.stopPropagation(); cleanup(); tellPlace(emuRef.current); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { moveTo(startPos); cleanup(); }
    };
    document.body.style.cursor = 'move';
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerdown', onCommit, true);
    document.addEventListener('keydown', onKey);
  }, [maximized, isConsole, consoleZoom, canvasSize.w, windowPos]);

  // System-menu Size: pointer drives the window's bottom-right corner until
  // the user clicks to commit (or presses Escape to cancel). Only meaningful
  // when WS_THICKFRAME is set, which the menu enforces by graying the item.
  const handleSystemSize = useCallback(() => {
    if (maximized) return;
    const start = { x: windowPos.x, y: windowPos.y, w: canvasSize.w, h: canvasSize.h };
    let size = { w: start.w, h: start.h };
    const onMove = (e: PointerEvent) => {
      const newW = Math.max(120, e.clientX - start.x);
      const newH = Math.max(60, e.clientY - start.y - 21);
      setCanvasSize(size = { w: newW, h: newH });
    };
    const cleanup = () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerdown', onCommit, true);
      document.removeEventListener('keydown', onKey);
      document.body.style.cursor = '';
    };
    const onCommit = (e: PointerEvent) => {
      e.preventDefault(); e.stopPropagation();
      cleanup();
      applyCanvasToEmu(size.w, size.h);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setCanvasSize({ w: start.w, h: start.h }); cleanup(); }
    };
    document.body.style.cursor = 'nwse-resize';
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerdown', onCommit, true);
    document.addEventListener('keydown', onKey);
  }, [maximized, windowPos, canvasSize, applyCanvasToEmu]);


  if (crashInfo) {
    const crashExeName = windowTitle || exeBaseName;
    return (
      <div onPointerDown={onFocus}>
        <MessageBox
          caption={`${crashExeName} - ${t().applicationError}`}
          text={`${t().crashMessage.replace('{0}', crashExeName)}\n\nReason:  ${crashInfo.description}\nAddress: ${crashInfo.eip}\n\n${t().clickOkToTerminate}`}
          icon={<MsgBoxIcon type={MB_ICONERROR} />}
          onDismiss={onStop}
        />
      </div>
    );
  }

  const mainWnd = emuRef.current?.handles.get<WindowInfo>(emuRef.current.mainWindow);
  // The frame on the page may have parts that the window itself does not, such as a title bar to move it by
  const shownStyle = fullScreen.active ? 0 : windowStyle, ownStyle = mainWnd?.style ?? shownStyle;
  const titleHeight = (style: number) => ((style & WS_CAPTION) === WS_CAPTION ? TITLE_BAR_HEIGHT : 0);
  const extraX = shapedWindow ? 0 : getBorderWidth(shownStyle) - getBorderWidth(ownStyle);
  const extraY = shapedWindow ? 0 : extraX + titleHeight(shownStyle) - titleHeight(ownStyle);
  const mainDisabled = popups.length > 0 && !!((mainWnd?.style ?? 0) & WS_DISABLED);
  const hasModalDialog = !!(messageBoxes.length > 0 || dialogInfo || commonDialog || mainDisabled);
  const parentFocused = focused && !hasModalDialog;

  // Programs like winver.exe / ssmaze.scr /c have no main window — only the message box / dialog shows.
  // The frame stays in the page, hidden: a window created later draws on its canvas.
  const noWindow = (!hasMainWindow || mainWindowHidden) && !isConsole && windowReady;
  const unseen = noWindow && !hasModalDialog && !popups.length && !crashInfo, wasUnseen = useRef(false);
  useEffect(() => {
    if (unseen !== wasUnseen.current) onUnseenChange?.(wasUnseen.current = unseen);
  }, [unseen]);
  const dialogParent = noWindow ? undefined : desktopRef;

  // Console window is always 640×480 — text modes scale their natural 720×400
  // (or 640×400) surface up to fill the 4:3 client area, matching real CRTs.
  const consoleClientH = 480 * consoleZoom;
  const consoleSmooth = smoothChoice ?? !emuRef.current?.isGraphicsMode;
  void consoleLayoutBump; // dependency: re-evaluate when the layout changes

  return (
    <div ref={desktopRef} style={{ position: 'absolute', left: `${windowPos.x}px`, top: `${windowPos.y}px`, zIndex, visibility: windowReady ? 'visible' : 'hidden', display: minimizedProp ? 'none' : undefined, touchAction: 'none', ...fullScreen.rootStyle }} onPointerDown={onFocus}>
      {programMenus.popupElement()}
      <div style={fullScreen.stageStyle}>
      <div style={{ display: noWindow ? 'none' : 'contents' }}>
      <Window
        title={windowTitle}
        style={fullScreen.active ? 0 : windowStyle}
        clientW={isConsole ? 640 * consoleZoom : canvasSize.w}
        clientH={isConsole ? consoleClientH : canvasSize.h}
        iconUrl={iconUrl}
        iconElement={!iconUrl ? EXE_ICON_16 : undefined}
        focused={parentFocused}
        maximized={maximized}
        minimized={false}
        blocked={hasModalDialog}
        onBlockedClick={flashModal}
        borderless={shapedWindow}
        clip={fullScreen.active ? undefined : windowClip}
        menus={fullScreen.active ? null :
          <MenuLayer emu={emuRef.current} width={canvasSize.w}>
            <MenuBar menus={displayMenus} onCommand={handleMenuCommand} onFocus={onFocus} onMenuOpen={handleMenuOpen} onOpenSubmenu={programMenus.openSubmenu}
              buttons={programMenus.maximizedChild ? <MdiButtons onCommand={command => emuRef.current?.postMessage(programMenus.maximizedChild, WM_SYSCOMMAND, command, 0)} /> : undefined} />
          </MenuLayer>
        }
        onClose={() => {
          const emu = emuRef.current;
          if (emu?.mainWindow) {
            emu.postMessage(emu.mainWindow, WM_SYSCOMMAND, SC_CLOSE, 0);
          } else {
            onStop();
          }
        }}
        onMinimize={handleMinimize}
        onMaximize={handleMaximize}
        onTitleBarMouseDown={onTitleBarMouseDown}
        onTitleBarDblClick={handleTitleBarDblClick}
        onResizeStart={onResizeStart}
        onZoomToggle={isConsole ? () => setConsoleZoom(z => z === 1 ? 2 : 1) : undefined}
        zoomActive={consoleZoom > 1}
        onSmoothToggle={isConsole ? () => setSmoothChoice(!consoleSmooth) : undefined}
        smoothActive={consoleSmooth}
        onFullscreenToggle={isConsole || ownsScreen ? () => { onFocus?.(); fullScreen.toggle(); } : undefined}
        fullscreenActive={fullScreen.active}
        onSystemMove={handleSystemMove}
        onSystemSize={handleSystemSize}
        lang={detectedLang}
      >
        <div
          style={{ width: '100%', height: '100%' }}
          onPointerDown={(e) => {
            if (e.target !== e.currentTarget) return;
            e.preventDefault();
            mouseIsDown.current = true;
            lateRelease.current?.(); // before the next press
            if (e.button === 0 || e.button === 2) handlePointerEvent(e, pressMessage(e));
          }}
          onContextMenu={(e) => e.preventDefault()}
          onWheel={(e) => { if (emuRef.current && canvasRef.current && !isConsole) postWheelMessage(emuRef.current, e.currentTarget, canvasRef.current, e); }}
        >
          {isConsole && emuRef.current ? (
            <ConsoleView emu={emuRef.current} focused={focused} zoom={consoleZoom} smooth={consoleSmooth} onScreenLayoutChange={handleScreenLayoutChange} />
          ) : (
            <canvas
              ref={canvasRef}
              style={{ imageRendering: fullScreen.pictureRendering, cursor: 'var(--win2k-cursor)', display: 'block', position: 'relative', zIndex: 0, backgroundColor: 'white' }}
              onPointerDown={(e) => {
                e.preventDefault();
                mouseIsDown.current = true;
                lateRelease.current?.(); // before the next press
                if (e.button === 0 || e.button === 2) handlePointerEvent(e, pressMessage(e));
              }}
              onPointerMove={(e) => {
                if (mdiDrag.current || mdiResize.current) return;
                if (!mouseIsDown.current) handlePointerEvent(e, WM_MOUSEMOVE);
              }}
              onContextMenu={(e) => e.preventDefault()}
            />
          )}
          {!isConsole && controlOverlays.map((ctrl, idx) =>
            ctrl.isMdiChild
              ? renderMdiChildOverlay(ctrl, emuRef, setPressedControl, pressedControl, onResizeStart, mdiDrag, mdiResize, 15 + idx)
              : renderControlOverlay(ctrl, emuRef, setPressedControl, pressedControl, onResizeStart)
          )}
        </div>
      </Window>
      </div>
      {popups.map(p => (
        <PopupFrame
          key={p.hwnd}
          popup={p}
          emuRef={emuRef}
          originX={(mainWnd?.x ?? 0) - extraX}
          originY={(mainWnd?.y ?? 0) - extraY}
          focused={focused && messageBoxes.length === 0 && !dialogInfo && !commonDialog}
          lang={detectedLang}
        />
      ))}
      </div>
      {dialogInfo && (
        <EmulatorDialog
          info={dialogInfo}
          emuRef={emuRef}
          focused={focused}
          flashTrigger={modalFlashTrigger}
          parentRef={dialogParent}
          lang={detectedLang}
          onDismiss={(action, values) => {
            emuRef.current?.dismissDialog(action, values);
            setDialogInfo(null);
          }}
        />
      )}
      {messageBoxes.map(mb => (
        <MessageBox
          key={mb.id}
          caption={mb.caption}
          text={mb.text}
          type={mb.type}
          focused={focused}
          flashTrigger={modalFlashTrigger}
          parentRef={dialogParent}
          onDismiss={(btnId) => {
            emuRef.current?.dismissMessageBox(mb.id, btnId);
            setMessageBoxes(prev => prev.filter(m => m.id !== mb.id));
            if (mb.id === MISSING_DLLS_BOX) missingDllsBoxRef.current = false;
            if (mb.isExit) onStop();
          }}
        />
      ))}
      {commonDialog?.type === 'about' && (
        <AboutDialog
          caption={commonDialog.caption}
          extraInfo={commonDialog.extraInfo}
          otherText={commonDialog.otherText}
          focused={focused}
          flashTrigger={modalFlashTrigger}
          parentRef={dialogParent}
          onDismiss={() => { commonDialog.onDismiss(); setCommonDialog(null); }}
        />
      )}
      {commonDialog?.type === 'color' && (
        <ColorDialog request={commonDialog} focused={focused} flashTrigger={modalFlashTrigger} parentRef={dialogParent} />
      )}
      {commonDialog?.type === 'font' && (
        <FontDialog request={commonDialog} focused={focused} flashTrigger={modalFlashTrigger} parentRef={dialogParent} />
      )}
      {findRequest && <FindDialog key={findRequest.hwnd} request={findRequest} focused={focused && messageBoxes.length === 0} parentRef={dialogParent} />}
      {(commonDialog?.type === 'file-open' || commonDialog?.type === 'file-save') && emuRef.current && (
        <FileDialog
          key={commonDialog.type}
          mode={commonDialog.type === 'file-open' ? 'open' : 'save'}
          {...commonDialog}
          initialFileName={commonDialog.defaultName}
          fileManager={emuRef.current.fs}
          additionalFiles={emuRef.current.additionalFiles}
          focused={focused}
          parentRef={dialogParent}
          onResult={(result) => { setCommonDialog(null); commonDialog.onResult(result); }}
        />
      )}
    </div>
  );
}
