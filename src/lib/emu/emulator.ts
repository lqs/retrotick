import { Session } from './session';
import type { Box } from './rect-list';
import { invalidate } from './update-area';
import { RawInput } from './raw-input';
import { VK_BACK, VK_CANCEL, WM_COMMAND, WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP } from './win32/types';
import { decodeMBCS, Memory } from './memory';
import { shortListing, shortPath, type ShortEntry } from './short-names';
import type { X86Cpu } from './backend';
import type { DosMemory } from './machine/dos-machine';
import { ArmCPU, SP as ARM_SP, LR as ARM_LR, PC as ARM_PC } from './arm/cpu';
import type { PcDevices } from './dos/devices';
import type { LoadedPE } from './pe-loader';
import type { LoadedNE, NEResourceEntry } from './ne-loader';
import { HandleTable } from './win32/handles';
import type { DCInfo, BitmapInfo, PenInfo, BrushInfo } from './win32/gdi32/index';
import type { WindowInfo, WndClassInfo } from './win32/user32/index';
import type { AnimationState, TreeViewItem, ListViewColumn, ListViewItem } from './win32/user32/types';
import type { PEInfo, MenuItem } from '../pe/types';
import type { GL1Context } from './win32/gl-context';
import type { RegistryStore } from '../registry-store';
import type { ProfileStore } from '../profile-store';
import { loadGeneralSettings } from '../general-settings';
import { DefaultFileManager } from './file-manager';
import { VGAState, isVGAPort, syncGraphics } from './dos/vga';
import { DosAudio } from './dos/audio';
import { createDosMouseState } from './dos/mouse';
import type { FileManager } from './file-manager';
import { renderChildControls as _renderChildControls, notifyControlOverlays as _notifyControlOverlays } from './emu-render';
import type { ScrollBarView } from './win32/user32/scroll-bars';
import { initMenuPopup } from './win32/user32/menu-bar';
import { menuItems } from './win32/user32/menu-data';
import { shownHeight, clientInset, isTransparentToMouse } from './win32/user32/_helpers';
import { getDC as _getDC, getWindowDC as _getWindowDC, promoteToMainWindow as _promoteToMainWindow, setupCanvasSize as _setupCanvasSize, beginPaint as _beginPaint, endPaint as _endPaint, syncDCToCanvas as _syncDCToCanvas, releaseChildDC as _releaseChildDC, dispatchToSehHandler as _dispatchToSehHandler, getBrush as _getBrush, getPen as _getPen, loadBitmapResource as _loadBitmapResource, loadBitmapResourceFromModule as _loadBitmapResourceFromModule, loadBitmapResourceByName as _loadBitmapResourceByName, loadStringResource as _loadStringResource, loadIconResource as _loadIconResource } from './emu-window';
import { emuLoad, emuFindResourceEntry } from './emu-load';
import { raiseSehException as _raiseSehException } from './win32/kernel32/process';
import { allocNeHeap } from './ne-heap';
import { emuCallWndProc16 } from './emu-exec16';
import { emuTick, emuCallWndProc, emuCallCallback, emuCompleteThunk } from './emu-exec';
import { emuTickARM, emuCallWndProcARM } from './emu-exec-arm';
import { Thread, type SentMessage, type WndProcFrame } from './thread';
import type { ChildProcess } from './start-program';
import { WS_CHILD } from './win32/types';
import type { KernelRuntime } from './v86/kernel-runtime';

export { fillTextBitmap } from './emu-render';
export { Thread } from './thread';
export type { FileManager } from './file-manager';
export { DefaultFileManager } from './file-manager';

export interface WinMsg {
  hwnd: number;
  message: number;
  wParam: number;
  lParam: number;
  /** For a key: the keys that were down before it */
  keysBefore?: Set<number>;
}

export interface DialogControlInfo {
  id: number;
  className: string;
  text: string;
  style: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type CommonDialogRequest =
  | { type: 'about'; caption: string; extraInfo: string; otherText: string; onDismiss: () => void }
  | { type: 'file-open'; filter?: string; initialDir?: string; onResult: (result: { path: string; data?: ArrayBuffer } | null) => void }
  | { type: 'file-save'; filter?: string; initialDir?: string; defaultName?: string; onResult: (result: { path: string } | null) => void }
  | { type: 'find'; editHwnd: number; onClose: () => void }
  | { type: 'find-replace'; editHwnd: number; onClose: () => void };

export interface DialogInfo {
  title: string;
  style: number;
  width: number;
  height: number;
  hwnd: number;
  controls: DialogControlInfo[];
  overlays: ControlOverlay[];
  controlValues: Map<number, string>;
}

export interface ControlOverlay {
  controlId: number;
  childHwnd: number;
  className: string;
  /** For superclassed controls: the base built-in class (e.g. "EDIT" for Delphi's "TEDIT") */
  baseClassName?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  style: number;
  exStyle: number;
  title: string;
  checked: number;
  fontHeight: number;
  trackPos: number;
  trackMin: number;
  trackMax: number;
  treeItems?: TreeViewItem[];
  treeSelectedItem?: number;
  treeImageUrls?: (string | undefined)[];
  lbItems?: string[];
  lbSelectedIndex?: number;
  lbSelectedIndices?: number[];
  cbItems?: string[];
  cbSelectedIndex?: number;
  listColumns?: ListViewColumn[];
  listItems?: ListViewItem[];
  statusTexts?: string[];
  statusParts?: number[];
  tabItems?: { text: string }[];
  animation?: AnimationState;
  scroll?: ScrollBarView;
  tabSelectedIndex?: number;
  bgColor?: string;
  /** The program draws the content, on the canvas below */
  selfPainted?: boolean;
  /** True if this is an MDI child window (should render with title bar/frame) */
  isMdiChild?: boolean;
  /** True if this MDI child is the active (focused) one */
  isMdiActive?: boolean;
  /** True if this MDI child is maximized */
  isMdiMaximized?: boolean;
  /** True if this MDI child is minimized */
  isMdiMinimized?: boolean;
  /** Children overlays nested inside this MDI child window */
  mdiChildren?: ControlOverlay[];
  /** MDICLIENT clip rect for MDI children (absolute canvas coords) */
  mdiClientRect?: { x: number; y: number; w: number; h: number };
  /** The parts of a Win32 MDI child that show, relative to its corner */
  mdiVisible?: Box[];
  /** The parts that dialogs in front of it leave, relative to its corner; unset when it is not covered */
  uncovered?: Box[];
}

export interface PopupMenu {
  items: MenuItem[];
  x: number;
  y: number;
  /** Another menu opens out of this one */
  onOpen: (handle: number) => void;
  onDone: (id: number) => void;
}

export interface PopupWindow {
  hwnd: number;
  title: string;
  x: number;
  y: number;
  clientW: number;
  clientH: number;
  style: number;
  controls: ControlOverlay[];
}

// Detect fullwidth characters (CJK, fullwidth forms, etc.) that occupy 2 console columns
export function isFullwidth(cp: number): boolean {
  // CJK Radicals Supplement..Enclosed CJK Letters
  if (cp >= 0x2E80 && cp <= 0x33FF) return true;
  // CJK Compatibility..CJK Unified Ideographs Extension A
  if (cp >= 0x3400 && cp <= 0x4DBF) return true;
  // CJK Unified Ideographs
  if (cp >= 0x4E00 && cp <= 0x9FFF) return true;
  // Hangul Syllables
  if (cp >= 0xAC00 && cp <= 0xD7AF) return true;
  // CJK Compatibility Ideographs
  if (cp >= 0xF900 && cp <= 0xFAFF) return true;
  // Fullwidth Forms (Fullwidth ASCII, Halfwidth Katakana excluded)
  if (cp >= 0xFF01 && cp <= 0xFF60) return true;
  if (cp >= 0xFFE0 && cp <= 0xFFE6) return true;
  // CJK extensions B-F, Compatibility Supplement
  if (cp >= 0x20000 && cp <= 0x2FA1F) return true;
  return false;
}

// Global cascading default position for CW_USEDEFAULT (shared across all instances)
// Offset matches Windows classic theme: caption height (19) + frame (4) ≈ 23px
const CASCADE_OFFSET = 23;
const CASCADE_START_X = 23;
const CASCADE_START_Y = 23;
const cascadePos = { x: CASCADE_START_X, y: CASCADE_START_Y };

/** Get next cascading position and advance. Resets when too close to bottom-right. */
export function getNextCascadePos(screenWidth: number, screenHeight: number): { x: number; y: number } {
  const { x, y } = cascadePos;
  // Reset if too close to bottom-right (leave room for at least 200x200 visible area)
  if (x + 200 > screenWidth || y + 200 > screenHeight) {
    cascadePos.x = CASCADE_START_X;
    cascadePos.y = CASCADE_START_Y;
  } else {
    cascadePos.x += CASCADE_OFFSET;
    cascadePos.y += CASCADE_OFFSET;
  }
  return { x, y };
}

export interface ProcessEntry {
  pid: number;
  name: string;
  threadCount: number;
  basePriority: number;
  handleCount: number;
  workingSetSize: number;   // bytes
  cpuTime: number;          // ms
}

export interface WindowEntry {
  hwnd: number;
  title: string;
  pid: number;
  visible: boolean;
}

export class ProcessRegistry {
  /** What the programs share */
  readonly session = new Session();
  private nextPid = 100;
  private entries = new Map<number, ProcessEntry>();
  private emulators = new Map<number, Emulator>();

  register(emu: Emulator, exeName: string): number {
    const pid = this.nextPid;
    this.nextPid += 4; // Windows PIDs are multiples of 4
    emu.pid = pid;
    emu.exeName = exeName;
    if (!emu.exePath) {
      const name = exeName.replaceAll('/', '\\');
      if (name.includes('\\')) {
        emu.exePath = /^[A-Za-z]:/.test(name) ? name : 'D:\\' + name;
      } else {
        const cwd = emu.currentDirs.get('D') || 'D:\\';
        emu.exePath = cwd.endsWith('\\') ? cwd + name : cwd + '\\' + name;
      }
    }
    this.entries.set(pid, {
      pid,
      name: exeName,
      threadCount: 1,
      basePriority: 8,
      handleCount: 0,
      workingSetSize: 0,
      cpuTime: 0,
    });
    this.emulators.set(pid, emu);
    emu.session = this.session;
    return pid;
  }

  unregister(pid: number): void {
    this.entries.delete(pid);
    const emu = this.emulators.get(pid);
    if (emu) this.session.remove(emu);
    this.emulators.delete(pid);
  }

  /** Get all processes (entries + live stats from emulators) */
  getProcessList(): ProcessEntry[] {
    const result: ProcessEntry[] = [];
    for (const [pid, entry] of this.entries) {
      const emu = this.emulators.get(pid);
      if (emu) {
        entry.handleCount = emu.handles.size();
        entry.workingSetSize = (emu.heapPtr - emu.heapBase + emu.virtualPtr - emu.virtualBase) || 0;
        entry.cpuTime = emu.cpuTimeMs;
      }
      result.push(entry);
    }
    return result;
  }

  /** The first top-level window of the programs other than `caller` that `matches` */
  findWindow(caller: Emulator, matches: (wnd: WindowInfo) => boolean): { emu: Emulator; hwnd: number } | null {
    for (const emu of this.emulators.values()) {
      if (emu === caller) continue;
      const found = emu.handles.findByType<WindowInfo>('window').find(([, wnd]) => !(wnd.style & WS_CHILD) && matches(wnd));
      if (found) return { emu, hwnd: found[0] };
    }
    return null;
  }

  /** Get all visible top-level windows across all emulators */
  getWindowList(): WindowEntry[] {
    const result: WindowEntry[] = [];
    for (const [pid, emu] of this.emulators) {
      if (emu.mainWindow) {
        const wnd = emu.handles.get<WindowInfo>(emu.mainWindow);
        if (wnd && wnd.title) {
          result.push({ hwnd: emu.mainWindow, title: wnd.title, pid, visible: wnd.visible !== false });
        }
      }
    }
    return result;
  }
}

export interface WindowsVersion {
  major: number;
  minor: number;
  build: number;
  platformId: number; // VER_PLATFORM_WIN32_NT = 2
}

export const WINDOWS_2000: WindowsVersion = { major: 5, minor: 0, build: 2195, platformId: 2 };
export const WINDOWS_XP: WindowsVersion = { major: 5, minor: 1, build: 2600, platformId: 2 };

export interface DllStart { entryVA: number; hModule: number } // a DllMain to call
export interface LoadedLibrary { base: number; starts: DllStart[] }

export interface ApiDef {
  handler: (emu: Emulator) => number | undefined;
  stackBytes: number;    // callee pops this many bytes (0 for cdecl/x64)
}

export class Win32Dll {
  constructor(private emu: Emulator, private dll: string) {}

  register(name: string, nArgs: number, handler: (emu: Emulator) => number | undefined): void {
    const key = `${this.dll}:${name}`;
    if (this.emu.apiDefs.has(key)) {
      throw new Error(`Win32Dll.register: duplicate API definition for ${key}`);
    }
    const wrapped = (emu: Emulator) => {
      return handler(emu);
    };
    this.emu.apiDefs.set(key, { handler: wrapped, stackBytes: nArgs * 4 });
  }
}

export class Win16Module {
  constructor(private emu: Emulator, private module: string) {}

  register(name: string, stackBytes: number, handler: (emu: Emulator) => number | undefined, ordinal?: number): void {
    const ordKey = ordinal !== undefined ? `${this.module}:ord_${ordinal}` : `${this.module}:${name}`;
    // If a binary DLL already registered a FAR JMP handler for this ordinal, keep it
    if (this.emu.apiDefs.has(ordKey)) return;
    const wrapped = (emu: Emulator) => {
      return handler(emu);
    };
    this.emu.apiDefs.set(ordKey, { handler: wrapped, stackBytes });
    if (ordinal !== undefined) {
      this.emu.ordinalNames.set(`${this.module}:${ordinal}`, name);
    }
  }
}

export class Emulator {
  memory: Memory;
  /** Set once a program is loaded */
  cpu!: X86Cpu;
  handles = new HandleTable();
  canvas: HTMLCanvasElement | null = null;
  canvasCtx: CanvasRenderingContext2D | null = null;
  currentCursor = 0; // handle of current cursor
  glContext: GL1Context | null = null;

  windowsVersion: WindowsVersion = WINDOWS_2000;
  registryStore?: RegistryStore;
  profileStore?: ProfileStore;

  /** Internal clipboard text for WM_COPY/WM_PASTE between EDIT controls */
  _clipboardText: string | null = null;

  pe!: LoadedPE;
  peInfo!: PEInfo;
  arrayBuffer!: ArrayBuffer;

  /** The kernel that runs Win32 programs; null for Win16, DOS and ARM ones */
  _v86Runtime: unknown = null;
  _v86Loaded: unknown = null;

  // Console (CUI) mode
  isConsole = false;
  consoleBuffer: { char: number; attr: number }[] = [];
  consoleCursorX = 0;
  consoleCursorY = 0;
  consoleAttr = 0x07; // light gray on black
  consoleCursorSize = 25;
  consoleCursorVisible = true;
  consoleTitle = '';
  consoleMode = 0x0003; // ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT
  consoleInputMode = 0x0003;
  consoleInputBuffer: { char: number; vk: number; scan: number }[] = [];
  onConsoleOutput?: () => void;
  onConsoleTitleChange?: () => void;
  _pendingReadConsole: { bufPtr: number; nCharsToRead: number; charsReadPtr: number } | null = null;
  _pendingReadConsoleInput: { bufPtr: number; nLength: number; eventsReadPtr: number; isWide: boolean } | null = null;
  _dispatchPaintUsedBeginPaint = false;
  _pendingGetch = false;
  _consoleInputResume: { stackBytes: number; completer: (emu: Emulator, retVal: number, stackBytes: number) => void } | null = null;
  // Line editing state (emulates conhost line editing for ReadConsoleW with ENABLE_LINE_INPUT)
  _lineEditBuffer: number[] = [];
  _lineEditCursor = 0;
  _lineEditStartX = 0;
  _lineEditStartY = 0;
  _commandHistory: number[][] = [];
  _commandHistoryIndex = -1;

  // NE (16-bit) mode
  isNE = false;
  ne?: LoadedNE;
  _arrayBuffer?: ArrayBuffer;

  // ARM (WinCE) mode
  isARM = false;
  armCpu: ArmCPU | null = null;

  // DOS (MZ) mode
  isDOS = false;
  dosMouse = createDosMouseState();
  /** Interrupt sources and ports of the PC a DOS program runs on */
  dosDevices: PcDevices | null = null;
  /** Characters typed so far for a DOS line input service */
  _dosInputLine: number[] = [];
  /** The last scancode sent was the E0 prefix of the next one */
  _kbdAfterPrefix = false;
  _dosExtKeyPending?: number; // scan code pending for second getch() call on extended keys
  // EMS state
  _emsHandles?: Map<number, { pages: number; baseAddr: number }>;
  _emsNextHandle = 1;
  _emsNextAddr = 0x1200000; // 18MB start (above XMS max of ~17MB)
  _emsMapping?: number[];  // 4 physical page mappings
  _emsSavedMaps?: Map<number, number[]>;  // saved page map states (AH=47/48)
  _emsHandleNames?: Map<number, string>; // EMS 4.0 handle names (AH=53)
  _dosDTA = 0;
  _dosDtaSeg?: number;
  /** Win16 local heap relocation tracking (set by kernel/memory.ts) */
  _localRelocations?: Map<number, number>;
  _dosDtaOfs?: number;
  _dosPSP = 0;
  _dosLoadSegment = 0;
  _dosFiles = new Map<number, { data: Uint8Array; pos: number; name: string; isDevice?: boolean }>();
  _dosNextHandle = 5; // 0-4 are stdin/stdout/stderr/stdaux/stdprn
  _dosFreedHandles: number[] = []; // recycled handle pool
  _dosIntVectors = new Map<number, number>();
  _dosBiosDefaultVectors = new Map<number, number>();
  _dosLoLAddr = 0;
  _dosImageSize = 0;
  _dosMcbFirstSeg = 0;
  _dosFindState: { entries: { name: string; size: number; isDir: boolean }[]; index: number; pattern: string } | null = null;
  _dosFileOpenPending = false;
  _dosLastTimerTick = 0;
  _eipHistIdx = 0;
  _dosHalted = false;
  /** A20 gate as programs see it; the machine itself never masks the address line */
  _a20Enabled = false;
  _dosVerifyFlag = false;
  _dosInDOSAddr = 0;
  /** Saved parent state for DOS EXEC (INT 21h AH=4Bh) — supports nesting */
  _dosExecStack: {
    regs: Int32Array; cs: number; ds: number; es: number; ss: number;
    eip: number; flags: number; psp: number; dta: number;
    currentDrive: string; currentDirs: Map<string, string>;
  }[] = [];
  /** Saved drive/dir state for custom PSP child processes (AH=55h + AH=4Ch/INT 20h) */
  _dosPspDriveState = new Map<number, { drive: string; dirs: Map<string, string> }>();
  /** Saved IVT + _dosIntVectors for custom PSP children — PMODEW modifies IVT hooks that
   *  must be restored when the child exits, since we bypass _pm_cleanup. */
  _dosPspSavedIVT = new Map<number, { ivt: Uint8Array; intVectors: Map<number, number> }>();
  _dosExitCode = 0;
  /** Segment of fake UCDOS TSR stub (0 = not set up) */
  _dosUcdosStubSeg = 0;
  /** I/O port data (for IN/OUT instructions) */
  _ioPorts = new Map<number, number>();

  // PIT (Programmable Interval Timer) state
  _pitCounters = [0xFFFF, 0x0012, 0xFFFF]; // Counter 0/1/2 reload values
  _pitLatched = [false, false, false];
  _pitLatchValues = [0, 0, 0];
  _pitReadHigh = [false, false, false];     // Byte toggle for 16-bit reads
  _pitModes = [3, 2, 3];                   // Counter modes (default: mode 3 for 0/2, mode 2 for 1)
  _pitAccessModes = [3, 3, 3];             // 1=LSB, 2=MSB, 3=LSB then MSB
  _pitWriteHigh = [false, false, false];    // Byte toggle for 16-bit writes
  _pitStartTime = [0, 0, 0];               // performance.now() when each counter was last programmed
  _pitLastTotalTicks = [0, 0, 0];          // last total PIT ticks seen (ensures monotonic advance)


  // DOS feature flags (from DosSettings, applied at load time)
  dosEnableXms = true;
  dosEnableEms = true;
  dosEnableSoundBlaster = true;
  dosEnableAdlib = true;
  dosEnableGus = true;
  dosSpeedFactor = 1; // 1 = full speed, 0.5 = half, 0.25 = quarter

  // VGA state
  vga = new VGAState();
  videoMode = 0x03;
  screenCols = 80;
  screenRows = 25;
  charHeight = 16;
  isGraphicsMode = false;
  onVideoFrame?: () => void;
  /** Fired when the framebuffer is reallocated (video mode resolution change). */
  onVideoModeChange?: () => void;

  /** Initialize VGA Mode X detection callback (call once after memory is ready) */
  initVgaModeXHook(): void {
    this.vga.onUnchainedChange = (unchained: boolean) => {
      if (unchained) {
        // Mode X: activate planar memory hook and clear planes
        (this.memory as DosMemory).setVgaPlanar(this.vga);
        this.vga.clearPlanes();
      } else {
        // Back to Chain-4 linear mode 13h
        (this.memory as DosMemory).setVgaPlanar(null);
      }
    };
    this.vga.onFramebufferResize = () => this.onVideoModeChange?.();
  }

  // API dispatch
  apiDefs = new Map<string, ApiDef>();
  ordinalNames = new Map<string, string>(); // "MODULE:ordinal" → human name
  thunkToApi = new Map<number, { dll: string; name: string; stackBytes: number; displayName?: string }>();
  // Fast page-level filter: set of (addr >>> 12) for all thunk addresses.
  // If the page isn't in this set, we skip the Map lookup entirely.
  thunkPages = new Set<number>();

  registerDll(dll: string): Win32Dll { return new Win32Dll(this, dll); }
  registerModule16(module: string): Win16Module { return new Win16Module(this, module); }

  // Screen dimensions (set by UI to browser viewport size)
  screenWidth = 800;
  screenHeight = 600;
  screenBpp = 32;
  /** The program has changed the display mode */
  displayModeSet = false;
  /** The program waited for its last frame, so an idle PeekMessage need not wait once more */
  frameYielded = false;


  // Command line arguments (e.g. "/s" for screensavers)
  commandLine = '';

  // Additional DLL files available for LoadLibrary (name → ArrayBuffer)
  additionalFiles = new Map<string, ArrayBuffer>();
  /** Pluggable virtual file system (D:\, Z:\) */
  fs: FileManager = new DefaultFileManager();
  /** Per-process current drive (uppercase letter). Win32 + DOS both use this. */
  currentDrive = 'D';
  /** Per-process current directory per drive. Win32 + DOS both use this. */
  currentDirs = new Map<string, string>([['C', 'C:\\WINDOWS\\SYSTEM32'], ['D', 'D:\\']]);
  /** The 8.3 form of a full path, as DOS and Win16 programs see it */
  shortPath(path: string): string { return shortPath(this.fs, path, this.additionalFiles); }
  /** Files that fit a full path with a pattern, under their 8.3 names */
  shortListing(spec: string): ShortEntry[] { return shortListing(this.fs, spec, this.additionalFiles); }
  /** Resolve a path using per-process current drive/directory, then delegate to fs. */
  resolvePath(input: string): string {
    // Temporarily sync emu→fs so fs.resolvePath uses our per-process state
    const savedDrive = this.fs.currentDrive;
    const savedDirs = new Map(this.fs.currentDirs);
    this.fs.currentDrive = this.currentDrive;
    this.fs.currentDirs = this.currentDirs;
    try {
      return this.fs.resolvePath(input);
    } finally {
      this.fs.currentDrive = savedDrive;
      this.fs.currentDirs = savedDirs;
    }
  }
  /** Size of the loaded exe file (for dir listing) */
  exeFileSize = 0;
  /** Environment variable store (uppercase key → value), shared by kernel32 and msvcrt */
  envVars = new Map<string, string>([
    ['COMSPEC',                  'C:\\WINDOWS\\SYSTEM32\\CMD.EXE'],
    ['PATH',                     loadGeneralSettings().path],
    ['PATHEXT',                  '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC'],
    ['SYSTEMROOT',               'C:\\WINDOWS'],
    ['SYSTEMDRIVE',              'C:'],
    ['WINDIR',                   'C:\\WINDOWS'],
    ['TEMP',                     'C:\\WINDOWS\\TEMP'],
    ['TMP',                      'C:\\WINDOWS\\TEMP'],
    ['HOMEDRIVE',                'C:'],
    ['HOMEPATH',                 '\\'],
    ['USERPROFILE',              'C:\\'],
    ['USERNAME',                 'User'],
    ['USERDOMAIN',               'WORKGROUP'],
    ['COMPUTERNAME',             'MYCOMPUTER'],
    ['OS',                       'Windows_NT'],
    ['NUMBER_OF_PROCESSORS',     '1'],
    ['PROCESSOR_ARCHITECTURE',   'x86'],
    ['PROCESSOR_IDENTIFIER',     'x86 Family 6 Model 8 Stepping 3, GenuineIntel'],
    ['PROCESSOR_LEVEL',          '6'],
    ['PROCESSOR_REVISION',       '0803'],
    ['PROGRAMFILES',             'C:\\Program Files'],
    ['COMMONPROGRAMFILES',       'C:\\Program Files\\Common Files'],
    ['PROMPT',                   '$P$G'],
  ]);
  // Loaded DLL modules: dllName → module info
  /** `path` is relative to the program's folder */
  loadedModules = new Map<string, { path?: string; base: number; resourceRva: number; imageBase: number; sizeOfImage?: number }>();
  // Loaded DLL exports: dllName (lowercase) → { base, exports[] }
  // Shared between startup pre-loading (emu-load.ts) and runtime LoadLibrary (kernel32/module.ts)
  loadedDllExports = new Map<string, { base: number; exports: { ordinal: number; name: string | null; rva: number; forwardedTo: string | null }[] }>();
  // ARM: next free address for thunks made at run time
  dynamicThunkPtr = 0;

  // State
  running = false;
  halted = false;
  traceApi = false;
  traceDosInt = false; // gate heavy DOS/DPMI per-INT trace logs
  _crashFired = false;
  _wpEscapeLogged = false;
  haltReason = '';
  // Diagnostic: ring buffer of last N thunk calls for crash debugging
  _diagThunkRing: string[] = [];
  _diagThunkIdx = 0;
  _diagThunkSize = 64;
  diagThunk(name: string) {
    const sp = this.cpu.reg[4] >>> 0;
    let retAddr = 0;
    try { retAddr = this.memory.readU32(sp) >>> 0; } catch { /* ignore */ }
    this._diagThunkRing[this._diagThunkIdx % this._diagThunkSize] = `retEIP=${retAddr.toString(16)} SP=${(sp & 0xFFFF).toString(16)} ${name}`;
    this._diagThunkIdx++;
  }
  diagThunkDump(): string {
    const n = Math.min(this._diagThunkIdx, this._diagThunkSize);
    const start = this._diagThunkIdx - n;
    const lines: string[] = [];
    for (let i = start; i < this._diagThunkIdx; i++) {
      lines.push(`  [${i - start}] ${this._diagThunkRing[i % this._diagThunkSize]}`);
    }
    return lines.join('\n');
  }
  exitedNormally = false;
  exitCode = 0;
  stopped = false;
  _sysmsgTablesAddr = 0;

  // XMS (Extended Memory Specification) state
  _xmsHandles = new Map<number, { base: number; size: number; lockCount: number }>();
  _xmsNextHandle = 1;
  _xmsBaseAddr = 0x110000; // linear address for XMS pool (above HMA)
  _xmsNextAddr = 0x110000;
  _xmsTotalKB = 16384;     // 16MB total XMS
  _xmsFreeBlocks: { base: number; size: number }[] = [];
  /** Maps PSP segment → set of XMS handles allocated while that PSP was active */
  _xmsPspHandles = new Map<number, Set<number>>();

  // Threading
  threads: Thread[] = [];
  /** Libraries whose DllMain hears of new threads, and those that asked not to */
  startedLibraries: DllStart[] = [];
  quietLibraries = new Set<number>();
  currentThread: Thread | null = null;
  // Compatibility getters/setters that delegate to currentThread
  private _fallbackWaitingForMessage = false;
  get waitingForMessage(): boolean {
    return this.currentThread ? this.currentThread.waitingForMessage : this._fallbackWaitingForMessage;
  }
  set waitingForMessage(v: boolean) {
    if (v && this.mainWindow && this.onReady) {
      this.onReady();
      this.onReady = undefined;
    }
    if (this.currentThread) this.currentThread.waitingForMessage = v;
    else this._fallbackWaitingForMessage = v;
  }

  get messageQueue(): WinMsg[] {
    return this.currentThread ? this.currentThread.messageQueue : this._fallbackMessageQueue;
  }
  set messageQueue(v: WinMsg[]) {
    if (this.currentThread) this.currentThread.messageQueue = v;
    else this._fallbackMessageQueue = v;
  }
  private _fallbackMessageQueue: WinMsg[] = [];

  private _fallbackOnMessageAvailable: (() => void) | null = null;
  get _onMessageAvailable(): (() => void) | null {
    return this.currentThread ? this.currentThread._onMessageAvailable : this._fallbackOnMessageAvailable;
  }
  set _onMessageAvailable(v: (() => void) | null) {
    if (this.currentThread) this.currentThread._onMessageAvailable = v;
    else this._fallbackOnMessageAvailable = v;
  }

  get wndProcDepth(): number {
    return this.currentThread ? this.currentThread.wndProcDepth : 0;
  }
  set wndProcDepth(v: number) {
    if (this.currentThread) this.currentThread.wndProcDepth = v;
  }

  get wndProcResult(): number {
    return this.currentThread ? this.currentThread.wndProcResult : 0;
  }
  set wndProcResult(v: number) {
    if (this.currentThread) this.currentThread.wndProcResult = v;
  }

  get _currentThunkStackBytes(): number {
    return this.currentThread ? this.currentThread._currentThunkStackBytes : 0;
  }
  set _currentThunkStackBytes(v: number) {
    if (this.currentThread) this.currentThread._currentThunkStackBytes = v;
  }

  get _wndProcSetupPending(): boolean {
    return this.currentThread ? this.currentThread._wndProcSetupPending : false;
  }
  set _wndProcSetupPending(v: boolean) {
    if (this.currentThread) this.currentThread._wndProcSetupPending = v;
  }

  get _wndProcFrames(): WndProcFrame[] { return this.currentThread?._wndProcFrames ?? []; }
  set _wndProcFrames(v: WndProcFrame[]) { if (this.currentThread) this.currentThread._wndProcFrames = v; }

  // Window system
  mainWindow = 0;
  capturedWindow = 0;
  focusedWindow = 0;
  activeWindow = 0; // active top-level window (Win32)
  /** GetLastError value of the running thread */
  lastError = 0;
  findState?: { term: string; lastIndex: number };
  // Exposed from wndproc.ts for RegisterWindowMessage dedup
  registerWindowMessage?: (name: string) => number;
  /** Write a pointer to the IMalloc of the program */
  taskAllocator!: (result: number) => number;
  windowMessageName!: (atom: number) => string | undefined;
  // Exposed from message.ts: built-in control message handler + callable
  // wndProc thunks for built-in classes (superclassing via GetClassInfo)
  /** DispatchMessage; `after` turns the window procedure's result into the API's */
  _dispatchMessage?: (msg: WinMsg, after?: (ret: number) => number | undefined) => number | undefined;
  /** What DefWindowProc does with a message */
  defWindowProc?: (wide: boolean, hwnd: number, message: number, wParam: number, lParam: number) => number | undefined;
  _builtinWndProc?: (wide: boolean) => () => number | undefined;
  _handleBuiltinMessage?: (hwnd: number, message: number, wParam: number, lParam: number, wide?: boolean) => number | null | undefined;
  _builtinWndProcA = 0;
  _builtinWndProcW = 0;
  // Per-tick budget for synthesized WM_PAINT messages (animation busy-loops
  // must yield to the browser between frames)
  _paintSynthBudget = 0;
  // Active FINDREPLACEW struct pointer for FindTextW/ReplaceTextW
  findReplacePtr = 0;
  keyStates = new Set<number>(); // Currently pressed virtual key codes
  readonly rawInput = new RawInput();
  /** Mouse position relative to the client area of a window (0: the screen) */
  pointer = { hwnd: 0, x: 0, y: 0 };
  /** The part of the screen that the mouse cannot leave */
  cursorClip: { left: number; top: number; right: number; bottom: number } | null = null;
  /** ShowCursor: the cursor is hidden below 0 */
  cursorDisplayCount = 0;
  keyChars = new Map<number, number>(); // Virtual key code → character it had when it was last pressed
  configuredLcid = 0x0409; // Set from regional settings at load time
  windowDCs = new Map<number, number>();
  private timers = new Map<string, number>();
  /** Multimedia timers (timeSetEvent) — callback invoked during tick */
  /** SetEvent for the emulator's own use */
  _signalEvent?: (handle: number) => void;
  /** Give a new thread its copy of the modules' static TLS data */
  _initThreadTls?: (tebVA: number) => void;
  /** To be called when a thread that others may wait for has ended */
  _waitObjectsChanged?: () => void;
  /** Wait for objects or a message, as the last step of an API handler */
  _waitForInput?: (handles: number[], all: boolean, timeout: number, hasInput: () => boolean) => number | undefined;

  // CBT hooks (WH_CBT = 5)
  cbtHooks: { lpfn: number; hMod: number }[] = [];
  /** Hooks of the other types, the newest first */
  hooks: { idHook: number; lpfn: number; hMod: number }[] = [];
  /** The one that is being called, for CallNextHookEx */
  currentHook: { idHook: number; lpfn: number; hMod: number } | null = null;

  // Window class registry
  windowClasses = new Map<string, WndClassInfo>();
  atomToClassName = new Map<number, string>();
  nextClassAtom = 0xC001;

  // GDI helpers set by registerGdi32
  getStockBrush!: (idx: number) => BrushInfo | null;
  getStockPen!: (idx: number) => PenInfo | null;

  // Dedup set for GetProcAddress "Not found" warnings
  _gpaNotFound?: Set<string>;

  // Heap allocator
  heapBase = 0;
  heapPtr = 0;
  heapAllocSizes = new Map<number, number>();

  // NE local heap (within data segment)
  localHeapBase = 0;  // linear address of local heap start
  localHeapPtr = 0;   // current allocation pointer
  localHeapEnd = 0;   // linear address of local heap end

  // Per-segment local heaps (selector → {ptr, end})
  segLocalHeaps = new Map<number, { ptr: number; end: number }>();

  // Per-segment static data end offsets (selector → end of initialized data)
  segStaticEnd = new Map<number, number>();

  // NE DLL resources (for LoadBitmap etc. to search across DLLs)
  neDllResources: Array<{ resources: NEResourceEntry[]; arrayBuffer: ArrayBuffer }> = [];

  // NE DLL data segment selectors (for correct DS when calling DLL wndProcs)
  neDllDataSegs = new Set<number>();

  // Virtual allocator
  virtualBase = 0;
  virtualPtr = 0;

  // WndProc call stack (wndProcResult, wndProcDepth, _currentThunkStackBytes,
  // _wndProcSetupPending, _wndProcFrames are now getter/setters delegating to currentThread)
  _tickCount = 0;
  _lastThunkTick = 0;
  /** Cumulative x86 instruction count (thunks weighted ~1000 each) */
  cpuSteps = 0;
  /** Cumulative CPU time in ms (derived from cpuSteps assuming ~500MHz effective clock) */
  get cpuTimeMs(): number { return this.cpuSteps * 0.000002 * 1000; }

  // SEH dispatch state
  _sehState: {
    excRecAddr: number;
    ctxAddr: number;
    currentReg: number;
    dispCtxAddr: number;
  } | null = null;
  // Address an SEH handler returns to (traps back into handleSehDispatchReturn).
  // It is a per-process `int 0x2E` shim, so the return traps into the kernel.
  _sehReturnVA = 0;
  // Ring3 kernel hook: mint a callable `int 0x2E` thunk VA for a runtime-resolved
  // API (GetProcAddress). Returns 0 for unimplemented APIs.
  _kernelGetProcThunk: ((dll: string, name: string) => number) | null = null;
  // Ring3 kernel hook: load a real DLL (from additionalFiles) into the process
  // address space at runtime. `starts` are the DllMain calls the caller has to make,
  // in order. Null if not available.
  _kernelLoadLibrary: ((name: string, data?: ArrayBuffer) => LoadedLibrary | null) | null = null;
  // Ring3 kernel hook: mint a callable `int 0x2E` thunk VA bound to a JS handler,
  // for synthesized COM vtables (DirectDraw/DirectSound/…). Returns the thunk VA.
  _kernelMakeComThunk: ((name: string, stackBytes: number, handler: () => number | undefined) => number) | null = null;
  // Ring3 kernel hook: patch the `ret N` stack-cleanup imm of a COM thunk minted
  // by _kernelMakeComThunk (callers set arg counts after vtable construction).
  _kernelSetThunkRet: ((thunkVA: number, stackBytes: number) => void) | null = null;

  drawItemStructAddr = 0;

  /** Pending resize lParam for the main window (set by applyCanvasToEmu, consumed by GetMessage).
   *  This avoids WM_SIZE queue flooding during rapid resize drags and guarantees
   *  WM_SIZE + WM_PAINT are delivered in the same tick. */
  _pendingResizeLParam: number | null = null;


  // Screen dirty flag — set by GDI draw ops that write to screen DC,
  // checked by tick() to yield to browser for rendering intermediate frames
  screenDirty = false;

  // Resource caches
  stringCache = new Map<number, string>();
  bitmapCache = new Map<number, number>();
  bitmapNameCache?: Map<string, number>;

  // Audio
  audioContext?: AudioContext;
  dosAudio = new DosAudio();

  /** Stop all playing audio and release audio resources. */
  destroyAudio(): void {
    // DOS audio: OPL2 worklet + PC speaker + SB DMA
    this.dosAudio.destroy();
    // Win32 waveOut: stop all active AudioBufferSourceNodes
    for (const [, device] of this.handles.findByType<{ nodes?: AudioBufferSourceNode[] }>('waveout')) {
      if (device.nodes) {
        for (const node of device.nodes) {
          try { node.stop(); } catch { /* already stopped */ }
          node.disconnect();
        }
        device.nodes.length = 0;
      }
    }
  }

  // Generic common dialog request — UI renders the appropriate dialog
  onShowCommonDialog?: (req: CommonDialogRequest) => void;

  // Callbacks for UI
  onMenu?: (menuId: number) => void;
  onWindowChange?: (wnd: WindowInfo) => void;
  onShowDialog?: (info: DialogInfo) => void;
  onCloseDialog?: () => void;
  onControlsChanged?: (controls: ControlOverlay[]) => void;
  /** Top-level windows other than the main one, bottom to top */
  /** Move the pointer that the user sees by so many pixels; false when that is the pointer of the browser, which cannot be moved */
  onMovePointer?: (dx: number, dy: number) => boolean;
  onPopupsChanged?: (popups: PopupWindow[]) => void;
  onMenuChanged?: () => void;
  /** Show a context menu at a place on the screen; `onDone` takes the chosen command, or 0 */
  onPopupMenu?: (popup: PopupMenu) => void;
  /** The program has drawn on the frame of its main window */
  onFramePaint?: () => void;
  onCrash?: (eip: string, description: string) => void;
  onExit?: () => void;
  onReboot?: () => void;
  /** DLL modules requested by the executable but not found during loading */
  missingDlls: string[] = [];
  /** Those that the program looked for itself without success */
  librariesNotFound = new Set<string>();
  /** Addresses of the variables that the C runtime exports */
  crtData = new Map<string, number>();
  /** Write what is still in the buffers of the C runtime's streams */
  crtFlush?: () => void;
  /** What a program set with SetErrorMode */
  errorMode = 0;
  /** Callback when a DLL is discovered missing at runtime (LoadLibrary) */
  onCreateProcess?: (child: ChildProcess) => void;
  /** How often a Win16 program has asked for messages in vain in this time slice */
  idlePolls = 0;
  /** Called once, when the program has a window and waits for the first time */
  onReady?: () => void;
  /** Like onCreateProcess, for a console program that shares the console of this one */
  onCreateChildConsole?: (child: ChildProcess) => void;
  nextChildPid = 0x200;
  /** Tells the process that started this one */
  onProcessEnd?: (exitCode: number) => void;
  /** Callback to open a Windows Help (.hlp) file in the built-in viewer */
  onOpenHelp?: (fileBytes: ArrayBuffer, fileName: string) => void;

  /** Callback to show browser file picker (open/save). Returns file info or null if cancelled. */
  onFileDialog?: (type: 'open' | 'save', filter?: string, title?: string) => Promise<{ name: string; data: ArrayBuffer } | null>;
  menuItems?: MenuItem[];

  // Shared process registry (set by host to share across emulator instances)
  processRegistry?: ProcessRegistry;
  /** What this program shares with the others on the desktop */
  session = new Session();
  /** Bring the window of the program to the front */
  onActivate?: () => void;
  /** PID assigned to this emulator instance */
  pid = 0;
  /** EXE name for this instance (e.g. "taskmgr.exe") */
  exeName = '';
  /** Full path of the loaded EXE (e.g. "D:\\subdir\\some.exe"), set at load time */
  exePath = '';

  // Dialog state — stack supports nested dialogs
  dialogState: {
    hwnd: number;
    dlgProc: number;
    info: DialogInfo;
    result: number;
    ended: boolean;
    /** Lets the message loop notice that the dialog ended */
    wake?: () => void;
    /** The user pressed OK or Cancel in the UI, which hid the dialog */
    dismissed?: boolean;
  } | null = null;
  _dialogResolve: ((result: number) => void) | null = null;
  _dialogPumpTimer: ReturnType<typeof setInterval> | null = null;
  _dialogStack: Array<{
    dialogState: NonNullable<Emulator['dialogState']>;
    resolve: ((result: number) => void) | null;
    pumpTimer: ReturnType<typeof setInterval> | null;
  }> = [];

  // MessageBox state — supports multiple simultaneous message boxes
  messageBoxes: { id: number; caption: string; text: string; type: number; onDismiss: (result: number) => void }[] = [];
  _nextMessageBoxId = 1;
  onShowMessageBox?: (id: number, caption: string, text: string, type: number) => void;

  _endDialog(result: number): void {
    if (this._dialogPumpTimer !== null) { clearInterval(this._dialogPumpTimer); this._dialogPumpTimer = null; }
    const resolve = this._dialogResolve;
    this._dialogResolve = null;
    const dlgHwnd = this.dialogState ? this.dialogState.hwnd : 0;
    const wnd = dlgHwnd ? this.handles.get(dlgHwnd) : null;
    if (wnd) this.handles.free(dlgHwnd);

    // A modal dialog shown before the real main window was sized (e.g. a
    // first-run wizard launched from the app window's WM_CREATE) may have been
    // promoted to mainWindow. Once it closes, restore the best overlapped
    // top-level window so the app's real window becomes visible again.
    if (dlgHwnd && dlgHwnd === this.mainWindow) {
      const WS_CHILD = 0x40000000;
      const WS_POPUP = 0x80000000;
      this.mainWindow = 0;
      for (const [h, cand] of this.handles.findByType<WindowInfo>('window')) {
        if (cand && cand.visible && cand.width > 0 && cand.height > 0
            && !(cand.style & WS_CHILD) && !(cand.style & WS_POPUP) && !cand.parent
            && cand.wndProc && !cand.dlgProc) {
          this.promoteToMainWindow(h, cand);
          break;
        }
      }
    }
    // Pop outer dialog from stack (if any)
    const outer = this._dialogStack.pop();
    if (outer) {
      this.dialogState = outer.dialogState;
      this._dialogResolve = outer.resolve;
      this._dialogPumpTimer = outer.pumpTimer;
      // Re-show outer dialog in UI
      this.onShowDialog?.(outer.dialogState.info);
    } else {
      this.dialogState = null;
      this.onCloseDialog?.();
    }
    // Defer resolve so that if EndDialog is called from inside the dialog pump's
    // callWndProc (where ESP is in a nested frame), the pump can restore EIP/ESP
    // to the original DialogBoxParam stack frame before emuCompleteThunk runs.
    if (resolve) queueMicrotask(() => resolve(result));
  }

  dismissDialog(action: number, updatedValues: Map<number, string>): void {
    if (!this.dialogState) return;
    // Merge user-edited values into both controlValues and child window titles
    for (const [id, val] of updatedValues) {
      this.dialogState.info.controlValues.set(id, val);
      const dlgWnd = this.handles.get<WindowInfo>(this.dialogState.hwnd);
      if (dlgWnd?.children) {
        const childHwnd = dlgWnd.children.get(id);
        if (childHwnd) {
          const child = this.handles.get<WindowInfo>(childHwnd);
          if (child) child.title = val;
        }
      }
    }

    // Send WM_COMMAND to the dialog so the app can read values and call EndDialog.
    // This is what Windows does when the user clicks a button — the dialog proc
    // handles WM_COMMAND/IDOK, calls GetDlgItemInt/GetDlgItemText, then EndDialog.
    const ds = this.dialogState;
    if (ds.wake) {
      // The dialog's own message loop handles the click and closes it if the app agrees
      ds.dismissed = true;
      const button = this.handles.get<WindowInfo>(ds.hwnd)?.children?.get(action) ?? 0;
      this.postMessage(ds.hwnd, WM_COMMAND, action, button);
      return;
    }
    if (!ds.ended) {
      const dlgWnd = this.handles.get<WindowInfo>(ds.hwnd);
      const wndProc = dlgWnd?.wndProc || ds.dlgProc;
      if (wndProc) {
        const savedEIP = this.cpu.eip;
        const savedESP = this.cpu.reg[4];
        const savedWaiting = this.waitingForMessage;
        const prevStackDepth = this._dialogStack.length;
        this.waitingForMessage = false;
        const buttonHwnd = dlgWnd?.children?.get(action) ?? 0;
        if (this.ne) {
          // Win16: wParam = controlId, lParam = MAKELONG(hwndCtl, BN_CLICKED=0)
          this.callWndProc16(wndProc, ds.hwnd, WM_COMMAND, action, buttonHwnd & 0xFFFF);
        } else {
          // Win32: wParam = MAKEWPARAM(controlId, BN_CLICKED=0); lParam = button hwnd
          this.callWndProc(wndProc, ds.hwnd, WM_COMMAND, action, buttonHwnd);
        }
        // The dlgProc may open a NESTED modal dialog while handling the click
        // (e.g. a multi-page wizard whose "Next" pushes the next page as a fresh
        // DialogBoxParam). That nested dialog suspends the CPU at a deeper frame;
        // restoring EIP/ESP here would corrupt its suspension point, and the
        // original dialog must stay alive underneath it. Detect this and bail out,
        // leaving the nested dialog active.
        if (this._dialogStack.length > prevStackDepth && !ds.ended) {
          return;
        }
        this.cpu.eip = savedEIP;
        this.cpu.reg[4] = savedESP;
        this.waitingForMessage = savedWaiting;
      }
    }

    // If the app's dlgProc called EndDialog during WM_COMMAND, ds.ended is true
    // but _endDialog hasn't been called yet (EndDialog only sets the flag).
    // If the dlgProc didn't call EndDialog, force it ourselves.
    if (!ds.ended) {
      ds.result = action;
      ds.ended = true;
    }
    this._endDialog(ds.result);
  }

  /** Show a MessageBox — onDismiss is called synchronously when user dismisses it. */
  showMessageBox(caption: string, text: string, type: number, onDismiss: (result: number) => void): void {
    const id = this._nextMessageBoxId++;
    this.messageBoxes.push({ id, caption, text, type, onDismiss });
    this.onShowMessageBox?.(id, caption, text, type);
  }

  dismissMessageBox(id: number, result: number): void {
    const idx = this.messageBoxes.findIndex(mb => mb.id === id);
    if (idx < 0) return;
    const mb = this.messageBoxes[idx];
    this.messageBoxes.splice(idx, 1);
    mb.onDismiss(result);
  }

  constructor() {
    this.memory = new Memory();
    // Pre-allocate a default IDC_ARROW cursor so currentCursor is never 0
    this.currentCursor = this.handles.alloc('cursor', {});
  }

  initConsoleBuffer(): void {
    const size = this.screenCols * this.screenRows;
    this.consoleBuffer = new Array(size);
    for (let i = 0; i < size; i++) {
      this.consoleBuffer[i] = { char: 0x20, attr: 0x07 };
    }
    this.consoleCursorX = 0;
    this.consoleCursorY = 0;
  }

  consoleWriteChar(ch: number): void {
    if (ch === 0x0D) { // \r
      this.consoleCursorX = 0;
      return;
    }
    if (ch === 0x0A) { // \n
      this.consoleCursorX = 0;
      this.consoleCursorY++;
      if (this.consoleCursorY >= 25) this.consoleScrollUp();
      return;
    }
    if (ch === 0x08) { // backspace
      if (this.consoleCursorX > 0) this.consoleCursorX--;
      return;
    }
    if (ch === 0x07) return; // bell
    if (ch === 0x09) { // tab
      const next = (this.consoleCursorX + 8) & ~7;
      this.consoleCursorX = Math.min(next, 79);
      return;
    }
    const wide = isFullwidth(ch);
    // Fullwidth char needs 2 columns; if only 1 left, wrap to next line
    if (wide && this.consoleCursorX >= 79) {
      this.consoleCursorX = 0;
      this.consoleCursorY++;
      if (this.consoleCursorY >= 25) this.consoleScrollUp();
    }
    const idx = this.consoleCursorY * 80 + this.consoleCursorX;
    if (idx >= 0 && idx < this.consoleBuffer.length) {
      this.consoleBuffer[idx] = { char: ch, attr: this.consoleAttr };
    }
    this.consoleCursorX++;
    if (wide) {
      // Write trailing cell marker (char=0 signals "continuation of fullwidth char")
      const idx2 = this.consoleCursorY * 80 + this.consoleCursorX;
      if (idx2 >= 0 && idx2 < this.consoleBuffer.length) {
        this.consoleBuffer[idx2] = { char: 0, attr: this.consoleAttr };
      }
      this.consoleCursorX++;
    }
    if (this.consoleCursorX >= 80) {
      this.consoleCursorX = 0;
      this.consoleCursorY++;
      if (this.consoleCursorY >= 25) this.consoleScrollUp();
    }
  }

  consoleScrollUp(): void {
    for (let i = 0; i < 80 * 24; i++) {
      this.consoleBuffer[i] = this.consoleBuffer[i + 80];
    }
    for (let i = 80 * 24; i < 80 * 25; i++) {
      this.consoleBuffer[i] = { char: 0x20, attr: this.consoleAttr };
    }
    this.consoleCursorY = 24;
  }

  // Delegated to emu-load.ts
  async load(arrayBuffer: ArrayBuffer, peInfo: PEInfo, canvas: HTMLCanvasElement): Promise<void> {
    this._arrayBuffer = arrayBuffer;
    await emuLoad(this, arrayBuffer, peInfo, canvas);
  }

  findResourceEntry(typeId: number | string, nameId: number | string): { dataRva: number; dataSize: number } | null {
    return emuFindResourceEntry(this, typeId, nameId);
  }

  // NE local heap allocation (returns offset within data segment)
  allocLocal(size: number): number {
    if (size === 0) size = 1;
    const aligned = (size + 3) & ~3;

    // Check if current DS has a per-segment local heap
    const ds = this.cpu.ds;
    const segHeap = this.segLocalHeaps.get(ds);
    if (segHeap) {
      let addr = segHeap.ptr;
      if (addr + aligned > segHeap.end) {
        // Expand heap end within the 64KB segment space
        const segBase = this.cpu.segBases.get(ds) ?? 0;
        if ((addr + aligned - segBase) > 0x10000) return 0;
        segHeap.end = addr + aligned;
      }
      segHeap.ptr += aligned;
      for (let i = 0; i < aligned; i++) this.memory.writeU8(addr + i, 0);
      // Return offset within segment (not low 16 bits of linear address)
      const segBase = this.cpu.segBases.get(ds) ?? 0;
      return (addr - segBase) & 0xFFFF;
    }

    // Fall back to default DGROUP local heap
    const addr = this.localHeapPtr;
    if (addr + aligned > this.localHeapEnd) {
      // Auto-grow heap within the 64KB segment, like Windows 3.x
      // If SS == DS, heap must not collide with stack (grows down from top)
      const dsBase = this.ne ? (this.cpu.segBases.get(this.cpu.ds) ?? 0) : 0;
      let maxEnd = dsBase + 0x10000;
      if (this.ne) {
        const ssBase = this.cpu.segBases.get(this.cpu.ss) ?? 0;
        if (ssBase === dsBase && this.ne.stackSize > 0) {
          // Stack bottom = stackTop - stackSize; leave 256-byte guard
          const stackBottom = this.ne.stackTop - this.ne.stackSize;
          maxEnd = Math.min(maxEnd, stackBottom - 256);
        }
      }
      if (addr + aligned > maxEnd) return 0; // truly out of memory
      this.localHeapEnd = addr + aligned;
    }
    this.localHeapPtr += aligned;
    for (let i = 0; i < aligned; i++) this.memory.writeU8(addr + i, 0);
    return addr & 0xFFFF; // return offset within segment
  }

  // Public API for kernel32 heap
  allocHeap(size: number): number {
    if (size === 0) size = 1;
    const aligned = (size + 7) & ~7;
    let addr = this.heapPtr;
    if (this.isNE) addr = allocNeHeap(this, aligned);
    else this.heapPtr += aligned;
    // Bulk zero-fill instead of per-byte writeU8 (which is O(aligned) JS calls
    // and unbearably slow for multi-MB allocs under the v86 backend).
    this.memory.copyFrom(addr, new Uint8Array(aligned));
    this.heapAllocSizes.set(addr, size);
    return addr;
  }

  reallocHeap(oldAddr: number, newSize: number): number {
    if (oldAddr === 0) return this.allocHeap(newSize);
    const oldSize = this.heapAllocSizes.get(oldAddr) || 0;
    if (newSize <= oldSize) { // a block that shrinks never moves
      this.heapAllocSizes.set(oldAddr, newSize);
      return oldAddr;
    }
    const newAddr = this.allocHeap(newSize);
    if (oldSize > 0) {
      const copyLen = Math.min(oldSize, newSize);
      this.memory.copyFrom(newAddr, this.memory.slice(oldAddr, copyLen));
    }
    return newAddr;
  }

  heapSize(addr: number): number {
    return this.heapAllocSizes.get(addr) || 0;
  }

  allocVirtual(requestedAddr: number, size: number): number {
    if (size === 0) size = 0x1000;
    const alignedSize = (size + 0xFFF) & ~0xFFF;
    let addr: number;
    if (requestedAddr !== 0) {
      addr = (requestedAddr + 0xFFF) & ~0xFFF;
    } else {
      addr = this.virtualPtr;
      this.virtualPtr = (this.virtualPtr + alignedSize + 0xFFF) & ~0xFFF;
    }
    // Bulk zero-fill (per-byte writeU8 was unbearably slow under v86 backend
    // for multi-MB VirtualAlloc reservations).
    this.memory.copyFrom(addr, new Uint8Array(alignedSize));
    this.heapAllocSizes.set(addr, alignedSize);
    return addr >>> 0;
  }

  private apiArgs: number[] | null = null;
  /** Calls an API that returns at once, such as 'GDI32.DLL:LineTo'; pointers are addresses of the program */
  callApi(name: string, ...args: number[]): number {
    const outer = this.apiArgs;
    this.apiArgs = args;
    try { return (this.apiDefs.get(name)?.handler(this) ?? 0) >>> 0; } finally { this.apiArgs = outer; }
  }

  // Read stdcall argument from stack (x86) or registers/stack (ARM)
  readArg(index: number): number {
    if (this.apiArgs) return (this.apiArgs[index] ?? 0) >>> 0;
    if (this.isARM && this.armCpu) {
      // ARM calling convention: R0-R3 for first 4 args, then stack
      if (index < 4) return this.armCpu.reg[index] >>> 0;
      return this.memory.readU32((this.armCpu.reg[ARM_SP] + (index - 4) * 4) >>> 0);
    }
    return this.memory.readU32((this.cpu.reg[4] + 4 + index * 4) >>> 0);
  }

  // NE (16-bit) support methods
  readArg16(byteOffset: number): number {
    const base = this.cpu.segBase(this.cpu.ss);
    const sp = this.cpu.reg[4] & 0xFFFF;
    return this.memory.readU16((base + sp + 4 + byteOffset) >>> 0);
  }

  readArg16DWord(byteOffset: number): number {
    const base = this.cpu.segBase(this.cpu.ss);
    const sp = this.cpu.reg[4] & 0xFFFF;
    return this.memory.readU32((base + sp + 4 + byteOffset) >>> 0);
  }

  /** Resolve a raw far pointer (offset:segment packed as U32) to a linear address */
  resolveFarPtr(raw: number): number {
    const off = raw & 0xFFFF;
    const seg = (raw >>> 16) & 0xFFFF;
    if (!seg) return off;
    // Use cpu.segBase which handles LDT-style selectors (AHSHIFT)
    return this.cpu.segBase(seg) + off;
  }

  /** Read a far pointer arg from the 16-bit stack and resolve to linear address */
  readArg16FarPtr(byteOffset: number): number {
    return this.resolveFarPtr(this.readArg16DWord(byteOffset));
  }

  /** Write a NUL-terminated string truncated to a buffer of `size` bytes; returns the length copied */
  writeString16(addr: number, text: string, size: number): number {
    return this.memory.writeAnsi(addr, text, size);
  }

  readPascalArgs16(sizes: number[]): number[] {
    const result: number[] = new Array(sizes.length);
    let offset = 0;
    for (let i = sizes.length - 1; i >= 0; i--) {
      if (sizes[i] === 4) {
        result[i] = this.readArg16DWord(offset);
      } else {
        result[i] = this.readArg16(offset);
      }
      offset += sizes[i];
    }
    return result;
  }

  loadNEString(uID: number): string {
    if (!this.ne) return '';
    const blockID = Math.floor(uID / 16) + 1;
    const indexInBlock = uID % 16;
    const entry = this.ne.resources.find(r => r.typeID === 6 && r.id === blockID);
    if (!entry) return '';
    const data = new Uint8Array(this.arrayBuffer, entry.fileOffset, entry.length);
    let off = 0;
    for (let i = 0; i < indexInBlock; i++) {
      if (off >= data.length) return '';
      off += 1 + data[off];
    }
    if (off >= data.length) return '';
    const len = data[off];
    return decodeMBCS(data.subarray(off + 1, off + 1 + len));
  }

  /** Whether the current thread created a window */
  isOwnWindow(wnd: { ownerThreadId?: number }): boolean { return !this.otherOwner(wnd); }
  /** The thread that created a window, unless it is the current one */
  private otherOwner(wnd: { ownerThreadId?: number } | null | undefined): Thread | null {
    if (!wnd?.ownerThreadId || this.threads.length < 2 || !this.currentThread || wnd.ownerThreadId === this.currentThread.id) return null;
    return this.threads.find(({ id }) => id === wnd.ownerThreadId) ?? null;
  }

  /** `thread`: receiver of a message for no window, the current thread by default */
  postMessage(hwnd: number, message: number, wParam: number, lParam: number, thread = this.currentThread): void {
    // Route to the thread that owns the target window. Windows delivers
    // window messages to the creating (UI) thread's queue — never to whichever
    // thread happens to be scheduled. Windows without a recorded owner belong
    // to the main (first) thread.
    let targetThread = thread;
    if (hwnd && this.threads.length > 1) {
      const wnd = this.handles.get<WindowInfo>(hwnd);
      const ownerThread = wnd?.ownerThreadId
        ? this.threads.find(t => t.id === wnd.ownerThreadId)
        : undefined;
      targetThread = ownerThread ?? this.threads[0] ?? this.currentThread;
    }

    const queue = targetThread ? targetThread.messageQueue : this.messageQueue;

    if (message === 0x0113) { // WM_TIMER
      if (queue.some(m => m.message === 0x0113 && m.hwnd === hwnd && m.wParam === wParam)) {
        return;
      }
    }
    queue.push({ hwnd, message, wParam, lParam, keysBefore: this.keysBefore(message, wParam) });
    this.wakeForMessage(targetThread);
  }

  private keysBefore(message: number, vk: number): Set<number> | undefined {
    if (message < WM_KEYDOWN || message > WM_SYSKEYUP) return undefined;
    const down = message === WM_KEYDOWN || message === WM_SYSKEYDOWN, up = message === WM_KEYUP || message === WM_SYSKEYUP;
    if (!down && !up) return undefined;
    const keys = new Set(this.keyStates);
    if (down) keys.delete(vk); else keys.add(vk);
    return keys;
  }

  /** Whether a key is down as far as the program knows: those whose messages still wait do not count yet */
  isKeyDown(vk: number): boolean {
    const mouseButton = vk < VK_BACK && vk !== VK_CANCEL;
    const keys = mouseButton ? undefined : this.messageQueue.find(message => message.keysBefore)?.keysBefore;
    return (keys ?? this.keyStates).has(vk);
  }

  /** Go on with a thread that waits in GetMessage or a similar call */
  private wakeForMessage(targetThread: Thread | null): void {
    const onAvail = targetThread ? targetThread._onMessageAvailable : this._onMessageAvailable;
    if (onAvail) {
      // Only resume immediately when the target thread is parked at its
      // suspension point. If it is executing a nested callback (JS-initiated
      // wndproc while GetMessage waits), completing the thunk now would
      // corrupt the nested state — leave the message queued and the callback
      // armed; flushPendingMessage() fires it when the nesting unwinds.
      if ((targetThread?.wndProcDepth ?? this.wndProcDepth) > 0) return;
      if (targetThread) targetThread._onMessageAvailable = null;
      else this._onMessageAvailable = null;
      // The resume callback completes the suspended GetMessage thunk against
      // CPU registers — it must run in the waiting thread's context.
      if (targetThread) this.runInThread(targetThread, onAvail); else onAvail();
    }
  }

  /** Fire a parked GetMessage resume if messages queued up while the thread
   *  was executing a nested callback. Called when the nesting unwinds. */
  flushPendingMessage(): void {
    const t = this.currentThread;
    const cb = t ? t._onMessageAvailable : null;
    if (cb && this.waitingForMessage && (this.messageQueue.length > 0 || t?.sent.length) && this.wndProcDepth === 0) {
      if (t) t._onMessageAvailable = null;
      cb();
    }
  }

  /** Wrap an async resume callback so it runs in the context of the thread
   *  that was current when the wait began. Async waits (Sleep, GetMessage,
   *  SwapBuffers, …) suspend a specific thread; by the time the JS callback
   *  fires the scheduler may have switched to another thread, and completing
   *  the thunk against the wrong thread's registers corrupts it. The captured
   *  suspendSeq also guards against stale resumes: if the suspension this
   *  callback belongs to has already completed, firing it again would pop the
   *  stack a second time. */
  captureThreadResume(fn: () => void): () => void {
    const thread = this.currentThread;
    const seq = thread ? thread.suspendSeq : -1;
    return () => {
      if (thread) {
        if (!this.threads.includes(thread)) return; // thread exited while waiting
        if (thread.suspendSeq !== seq) return;      // stale resume — suspension is gone
        this.runInThread(thread, fn);
        return;
      }
      fn();
    };
  }

  /**
   * Let the thread that calls an API wait. The returned function goes on with that thread, whichever
   * one runs by then; the API returns what `finish` gives. `takesSent`: see parkThen.
   */
  suspendCall(takesSent = false): (finish: () => number) => void {
    const stackBytes = this._currentThunkStackBytes;
    let finish = (): number => 0;
    const wake = takesSent ? this.parkThen(() => finish(), stackBytes, true) : null;
    if (wake) return f => { finish = f; wake(); };
    this.waitingForMessage = true;
    const resume = this.captureThreadResume(() => {
      this.waitingForMessage = false;
      emuCompleteThunk(this, finish(), stackBytes);
      if (this.running && !this.halted) requestAnimationFrame(this.tick);
    });
    return f => { finish = f; resume(); };
  }

  // Timer management
  setWin32Timer(hwnd: number, id: number, jsTimer: number): void {
    this.timers.set(`${hwnd}:${id}`, jsTimer);
  }

  hasWin32Timer(hwnd: number, id: number): boolean { return this.timers.has(`${hwnd}:${id}`); }

  clearWin32Timer(hwnd: number, id: number): void {
    const key = `${hwnd}:${id}`;
    const timer = this.timers.get(key);
    if (timer !== undefined) {
      clearInterval(timer);
      this.timers.delete(key);
    }
  }

  /** Run `fn` with the per-thread state of `thread` selected */
  runInThread(thread: Thread, fn: () => void): void {
    const before = this.currentThread;
    this.currentThread = thread;
    fn();
    const kernel = this._v86Runtime as KernelRuntime | null;
    if (kernel) kernel.syncThread(this); else this.currentThread = before;
  }

  // Delegated to extracted modules
  getDC(hdc: number): DCInfo | null { return _getDC(this, hdc); }
  promoteToMainWindow(hwnd: number, wnd: WindowInfo): void { _promoteToMainWindow(this, hwnd, wnd); }
  setupCanvasSize(cw: number, ch: number): void { _setupCanvasSize(this, cw, ch); }
  getWindowDC(hwnd: number): number { return _getWindowDC(this, hwnd); }
  beginPaint(hwnd: number, erase = true): number { return _beginPaint(this, hwnd, erase); }
  endPaint(hwnd: number, hdc: number): void { _endPaint(this, hwnd, hdc); }
  renderChildControls(hwnd: number): void { _renderChildControls(this, hwnd); }
  private _repaintingChildren = false;
  repaintChildWindows(hwnd: number): void {
    if (this._repaintingChildren) return;
    this._repaintingChildren = true;
    try {
    const wnd = this.handles.get<WindowInfo>(hwnd);
    if (!wnd?.childList) return;
    const WM_PAINT = 0x000F;
    for (const childHwnd of wnd.childList) {
      const child = this.handles.get<WindowInfo>(childHwnd);
      if (!child || !child.visible || !child.wndProc) continue;
      invalidate(child);
      if (this.isNE) {
        this.callWndProc16(child.wndProc, childHwnd, WM_PAINT, 0, 0);
      } else {
        this.callWndProc(child.wndProc, childHwnd, WM_PAINT, 0, 0);
      }
      child.needsPaint = false;
    }
    } finally { this._repaintingChildren = false; }
  }
  /** Hit-test: find the deepest visible child window at (x,y) in the main window's client area.
   *  Returns { hwnd, x, y } with coordinates relative to the found window's client area. */
  windowFromPoint(px: number, py: number): { hwnd: number; x: number; y: number } {
    const main = this.mainWindow;
    if (!main) return { hwnd: 0, x: px, y: py };

    const findChild = (parentHwnd: number, cx: number, cy: number): { hwnd: number; x: number; y: number } => {
      const parent = this.handles.get<WindowInfo>(parentHwnd);
      if (!parent?.childList) return { hwnd: parentHwnd, x: cx, y: cy };
      // Win32 keeps the topmost child first, Win16 here last
      const inset = this.isNE ? { x: 0, y: 0 } : clientInset(parent);
      if (parentHwnd !== main) { cx -= inset.x; cy -= inset.y; }
      for (let n = 0; n < parent.childList.length; n++) {
        const i = this.isNE ? parent.childList.length - 1 - n : n;
        const childHwnd = parent.childList[i];
        const child = this.handles.get<WindowInfo>(childHwnd);
        if (!child || !child.visible || (!this.isNE && isTransparentToMouse(child))) continue;
        if (cx >= child.x && cy >= child.y &&
            cx < child.x + child.width && cy < child.y + shownHeight(child)) {
          return findChild(childHwnd, cx - child.x, cy - child.y);
        }
      }
      return { hwnd: parentHwnd, x: cx, y: cy };
    };

    return findChild(main, px, py);
  }
  /** What the menu bar of a Win32 window shows */
  menuBarOf(hwnd: number): MenuItem[] { return menuItems(this, this.handles.get<WindowInfo>(hwnd)?.hMenu ?? 0); }
  initMenuPopup(hwnd: number, menu: number, index: number, bar = 0): void { initMenuPopup(this, hwnd, menu, index, bar); }
  notifyControlOverlays(): void { _notifyControlOverlays(this); }
  syncDCToCanvas(hdc: number): void { _syncDCToCanvas(this, hdc); }
  releaseChildDC(hdc: number): void { _releaseChildDC(this, hdc); }
  dispatchToSehHandler(frameAddr: number): void { _dispatchToSehHandler(this, frameAddr); }
  /** Build EXCEPTION_RECORD/CONTEXT and dispatch to the SEH chain. The live CPU
   *  must already hold the faulting user context (the kernel #PF path sets it).
   *  Returns undefined; on no handler it sets `halted`. */
  raiseSehException(code: number, flags: number, params: number[], addr: number): undefined {
    return _raiseSehException(this, code, flags, params, addr);
  }
  getBrush(handle: number): BrushInfo | null { return _getBrush(this, handle); }
  getPen(handle: number): PenInfo | null { return _getPen(this, handle); }
  loadBitmapResource(resourceId: number): number { return _loadBitmapResource(this, resourceId); }
  loadBitmapResourceFromModule(hInstance: number, resourceId: number): number { return _loadBitmapResourceFromModule(this, hInstance, resourceId); }
  loadBitmapResourceByName(name: string): number { return _loadBitmapResourceByName(this, name); }
  loadStringResource(id: number): string | null { return _loadStringResource(this, id); }
  loadIconResource(resourceId: number): number { return _loadIconResource(this, resourceId); }

  // Delegated to emu-exec.ts
  /**
   * Call a window procedure as the last step of an API handler, which returns this
   * function's result. `after` turns the procedure's result into the API's. On the
   * kernel backend the procedure runs as normal guest code after the handler has
   * returned, so it may run a message loop of its own.
   */
  tailCallWndProc(wndProc: number, hwnd: number, message: number, wParam: number, lParam: number,
    after?: (ret: number) => number | undefined): number | undefined {
    const owner = this.otherOwner(this.handles.get<WindowInfo>(hwnd));
    if (owner && this.sendTo(owner, wndProc, [hwnd, message, wParam, lParam], after)) return undefined;
    if (this.redirectTo(wndProc, [hwnd, message, wParam, lParam], after)) return undefined;
    const ret = this.callWndProc(wndProc, hwnd, message, wParam, lParam);
    return ret === undefined || !after ? ret : after(ret);
  }
  /** Like tailCallWndProc, for any stdcall function */
  tailCall(addr: number, args: number[], after: (ret: number) => number | undefined): number | undefined {
    if (this.redirectTo(addr, args, after)) return undefined;
    const ret = this.callCallback(addr, args);
    return ret === undefined ? ret : after(ret);
  }
  private redirectTo(addr: number, args: number[], after?: (ret: number) => number | undefined): boolean {
    const rt = this._v86Runtime as {
      redirectToCallback?: (addr: number, args: number[], emu: unknown, after?: (ret: number) => number | undefined) => boolean;
    } | null;
    return !!rt?.redirectToCallback?.(addr, args, this, after);
  }
  /**
   * Suspend the current API call as its handler's last step, and go on with `resume`
   * after the returned function was called. Null when the call cannot wait.
   * `takesSent`: messages that other threads send meanwhile are handled, as in all waits of USER32.
   */
  parkThen(resume: () => number | undefined, stackBytes: number, takesSent = false): (() => void) | null {
    const rt = this._v86Runtime as { parkThen?: (resume: () => number | undefined) => boolean } | null;
    const inGuest = !!rt?.parkThen, thread = takesSent ? this.currentThread : null;
    let due = !thread, goOn: (() => void) | null = null;
    const run = (): number | undefined => {
      if (thread) thread.wakeForSent = null;
      if (thread?.sent.length) return this.runSent(again);
      return again();
    };
    const again = (): number | undefined => (due ? resume() : park() ? undefined : 0);
    const park = (): boolean => {
      if (inGuest && !rt!.parkThen!(run)) return false;
      this.waitingForMessage = true;
      const wake = goOn = this.captureThreadResume(() => {
        this.waitingForMessage = false;
        const ret = inGuest ? 0 : run();
        if (ret !== undefined) emuCompleteThunk(this, ret, stackBytes);
        if (this.running && !this.halted) requestAnimationFrame(this.tick);
      });
      if (thread) {
        thread.wakeForSent = wake;
        if (thread.sent.length) setTimeout(wake, 0);
      }
      return true;
    };
    return park() ? () => { due = true; goOn!(); } : null;
  }

  /** Whether another thread sent a message that the current one has not handled yet */
  get sentWaiting(): boolean { return !!this.currentThread?.sent.length; }
  /** Handles such a message as the last step of an API handler, which goes on with `then` */
  runSent(then: () => number | undefined): number | undefined {
    const thread = this.currentThread!, sent = thread.sent.shift()!;
    thread.sentDepth++;
    return this.tailCall(sent.wndProc, sent.args, ret => {
      thread.sentDepth--;
      sent.reply(ret);
      return then();
    });
  }
  /** Has a thread handle a message that somebody else waits for */
  receiveSent(thread: Thread, sent: SentMessage): void {
    thread.sent.push(sent);
    if (thread.wakeForSent) thread.wakeForSent(); else this.wakeForMessage(thread);
  }
  /** Lets the thread of a window call its procedure while this one waits; false when it cannot wait */
  private sendTo(owner: Thread, wndProc: number, args: SentMessage['args'], after: (ret: number) => number | undefined = ret => ret): boolean {
    let answer = 0, wake: (() => void) | null = null;
    const sent: SentMessage = { wndProc, args, reply: ret => { answer = ret; wake?.(); } };
    this.receiveSent(owner, sent);
    wake = this.parkThen(() => after(answer), this._currentThunkStackBytes, true);
    if (!wake) owner.sent.splice(owner.sent.indexOf(sent), 1);
    return !!wake;
  }

  callWndProc(wndProc: number, hwnd: number, message: number, wParam: number, lParam: number): number | undefined {
    if (this.isARM) return emuCallWndProcARM(this, wndProc, hwnd, message, wParam, lParam);
    return emuCallWndProc(this, wndProc, hwnd, message, wParam, lParam, this.otherOwner(this.handles.get<WindowInfo>(hwnd)));
  }

  callWndProc16(wndProc: number, hwnd: number, message: number, wParam: number, lParam: number): number | undefined {
    return emuCallWndProc16(this, wndProc, hwnd, message, wParam, lParam);
  }

  /** Like callWndProc16, as the last step of an API handler, which returns the result */
  tailCallWndProc16(wndProc: number, hwnd: number, message: number, wParam: number, lParam: number): number | undefined {
    return emuCallWndProc16(this, wndProc, hwnd, message, wParam, lParam, true);
  }

  callNative(addr: number): number | undefined {
    return emuCallCallback(this, addr, []);
  }

  callCallback(addr: number, args: number[]): number | undefined {
    return emuCallCallback(this, addr, args);
  }

  /** Resolve a pending console input wait (ReadConsoleW, ReadConsoleInput, _getch, WaitForSingleObject stdin) */
  deliverConsoleInput(retVal: number): void {
    if (this._consoleInputResume) {
      const { stackBytes, completer } = this._consoleInputResume;
      this._consoleInputResume = null;
      this.waitingForMessage = false;
      completer(this, retVal, stackBytes);
      if (this.running && !this.halted) {
        requestAnimationFrame(this.tick);
      }
    }
  }

  /** Compute current PIT counter value based on wall-clock time.
   *  The real PIT decrements at exactly 1.193182 MHz from a hardware crystal,
   *  independent of CPU speed. Programs poll the counter in tight loops and
   *  detect cycle completion when count stops decreasing (wraps to reload).
   *  With limited performance.now() resolution (~5μs browser, ~1μs Node),
   *  consecutive reads may return the same value, causing premature wrap
   *  detection. Fix: busy-wait until at least 1 PIT tick elapses, ensuring
   *  the counter always shows real-time progress. Average rate matches the
   *  real 1.193MHz regardless of timer resolution. */
  _pitRunningCount(ch: number): number {
    const reload = this._pitCounters[ch] || 0x10000;
    const startTime = this._pitStartTime[ch];
    // Busy-wait until wall clock advances enough for at least 1 new PIT tick.
    // Typically resolves in < 1μs (Node) or < 5μs (browser). Safety cap at 2ms.
    let totalTicks: number;
    const deadline = startTime + (this._pitLastTotalTicks[ch] + reload) / 1193.182;
    for (;;) {
      const now = performance.now();
      totalTicks = Math.floor((now - startTime) * 1193.182);
      if (totalTicks > this._pitLastTotalTicks[ch]) break;
      if (now > deadline) { totalTicks = this._pitLastTotalTicks[ch] + 1; break; }
    }
    this._pitLastTotalTicks[ch] = totalTicks;
    const phase = totalTicks % reload;
    return ((reload - phase) & 0xFFFF) || reload;
  }

  /** Read an I/O port value */
  portIn(port: number): number {
    if (isVGAPort(port)) {
      const val = this.vga.portRead(port);
      // When VBlank is first detected on 0x3DA, sync immediately — VRAM still
      // holds the complete previous frame (game hasn't started its copy yet).
      if (port === 0x3DA && this.vga.pendingSync && this.isGraphicsMode) {
        this.vga.pendingSync = false;
        this.vga.lastSyncTime = performance.now();
        syncGraphics(this);
      }
      return val;
    }
    // Audio ports (AdLib, Sound Blaster)
    const audioVal = this.dosAudio.portIn(port);
    if (audioVal >= 0) return audioVal;
    switch (port) {
      case 0x40: case 0x41: case 0x42: { // PIT counter read
        const ch = port - 0x40;
        if (this._pitLatched[ch]) {
          // Return latched value
          const val = this._pitLatchValues[ch];
          const accessMode = this._pitAccessModes[ch];
          if (accessMode === 3) { // LSB then MSB
            if (!this._pitReadHigh[ch]) {
              this._pitReadHigh[ch] = true;
              return val & 0xFF;
            } else {
              this._pitReadHigh[ch] = false;
              this._pitLatched[ch] = false;
              return (val >> 8) & 0xFF;
            }
          } else if (accessMode === 1) { // LSB only
            this._pitLatched[ch] = false;
            return val & 0xFF;
          } else { // MSB only
            this._pitLatched[ch] = false;
            return (val >> 8) & 0xFF;
          }
        }
        // Not latched: return running counter estimate
        const count = this._pitRunningCount(ch);
        const accessMode = this._pitAccessModes[ch];
        if (accessMode === 1) return count & 0xFF;
        if (accessMode === 2) return (count >> 8) & 0xFF;
        if (!this._pitReadHigh[ch]) {
          this._pitReadHigh[ch] = true;
          return count & 0xFF;
        } else {
          this._pitReadHigh[ch] = false;
          return (count >> 8) & 0xFF;
        }
      }
      case 0x60: // Reading takes the byte; it stays visible until the next one arrives
        this._ioPorts.set(0x64, (this._ioPorts.get(0x64) ?? 0) & ~0x01);
        return this._ioPorts.get(0x60) ?? 0xFF;
      case 0x61: { // System control port B
        const val = this._ioPorts.get(0x61) ?? 0;
        // Bit 4: toggles at ~66.287 kHz (every 15.085μs) — RAM refresh timer.
        // Programs read this in tight loops for microsecond-level delays
        // (e.g. PC speaker music note durations). Must use wall-clock time.
        const usec = performance.now() * 1000; // microseconds
        const refreshBit = (Math.floor(usec / 15.085) & 1) ? 0x10 : 0;
        // Bit 5: timer 2 output — reflects PIT channel 2 square wave
        return (val & ~0x30) | refreshBit;
      }
      case 0x64: // Keyboard controller status
        return this._ioPorts.get(0x64) ?? 0;
      case 0x71: { // CMOS data register — read selected register
        const reg = this._cmosAddr;
        // CMOS 0x17/0x18 (and compat 0x30/0x31): extended memory in KB above 1MB.
        // Cap at 0x3C00 (15 MB) — max addressable via these 16-bit registers in AT BIOS.
        const extKB = Math.min(this._xmsTotalKB, 0x3C00);
        if (reg === 0x17 || reg === 0x30) return extKB & 0xFF;
        if (reg === 0x18 || reg === 0x31) return (extKB >> 8) & 0xFF;
        // CMOS 0x15/0x16: base memory size in KB (typically 640 KB = 0x280)
        if (reg === 0x15) return 640 & 0xFF;
        if (reg === 0x16) return (640 >> 8) & 0xFF;
        return this._cmosRegs[reg] ?? 0;
      }
      case 0x92: // System Control Port A — bit 1 = A20 state
        return this._a20Enabled ? 0x02 : 0x00;
      default:
        return this._ioPorts.get(port) ?? 0xFF;
    }
  }

  /** Atomic 16-bit port write (OUT DX,AX / OUTSW / OUT imm8,AX).
   *  Some devices (e.g. the GUS register-data port 0x304) have word-specific
   *  semantics that differ from two consecutive byte writes — route those
   *  through their device handlers first, then fall back to the byte path. */
  portOutWord(port: number, value: number): void {
    if (this.dosAudio.portOutWord(port, value)) return;
    this.portOut(port, value & 0xFF);
    this.portOut((port + 1) & 0xFFFF, (value >>> 8) & 0xFF);
  }

  /** Atomic 16-bit port read (IN AX,DX / INSW / IN AX,imm8). Mirrors
   *  portOutWord's dispatch. */
  portInWord(port: number): number {
    const audioVal = this.dosAudio.portInWord(port);
    if (audioVal >= 0) return audioVal & 0xFFFF;
    const lo = this.portIn(port) & 0xFF;
    const hi = this.portIn((port + 1) & 0xFFFF) & 0xFF;
    return ((hi << 8) | lo) & 0xFFFF;
  }

  /** Write to an I/O port */
  portOut(port: number, value: number): void {
    if (isVGAPort(port)) {
      this.vga.portWrite(port, value);
      return;
    }
    // Audio ports (AdLib, Sound Blaster)
    if (this.dosAudio.portOut(port, value)) return;
    switch (port) {
      case 0x40: case 0x41: case 0x42: { // PIT counter write
        const ch = port - 0x40;
        const accessMode = this._pitAccessModes[ch];
        let pitWriteComplete = false;
        if (accessMode === 1) { // LSB only
          this._pitCounters[ch] = (this._pitCounters[ch] & 0xFF00) | value;
          this._pitStartTime[ch] = performance.now();
          this._pitLastTotalTicks[ch] = 0;
          pitWriteComplete = true;
        } else if (accessMode === 2) { // MSB only
          this._pitCounters[ch] = (this._pitCounters[ch] & 0x00FF) | (value << 8);
          this._pitStartTime[ch] = performance.now();
          this._pitLastTotalTicks[ch] = 0;
          pitWriteComplete = true;
        } else { // LSB then MSB
          if (!this._pitWriteHigh[ch]) {
            this._pitCounters[ch] = (this._pitCounters[ch] & 0xFF00) | value;
            this._pitWriteHigh[ch] = true;
          } else {
            this._pitCounters[ch] = (this._pitCounters[ch] & 0x00FF) | (value << 8);
            this._pitWriteHigh[ch] = false;
            this._pitStartTime[ch] = performance.now(); // reset on MSB write (complete)
            this._pitLastTotalTicks[ch] = 0;
            pitWriteComplete = true;
          }
        }
        // When PIT channel 0 is fully reprogrammed, resync the timer delivery baseline.
        // Without this, the copper system's scanline-based PIT reprogramming causes
        // INT 08h to fire at wrong times (palette glitches, timing drift).
        if (pitWriteComplete && ch === 0 && this.isDOS) {
          this._dosLastTimerTick = performance.now();
        }
        // Update PC speaker when PIT channel 2 changes
        if (ch === 2 && this.isDOS) {
          this.dosAudio.updateSpeaker(this._ioPorts.get(0x61) ?? 0, this._pitCounters[2] || 0x10000);
        }
        break;
      }
      case 0x43: { // PIT control word
        const ch = (value >> 6) & 3;
        if (ch === 3) {
          // Read-back command (just latch all requested counters)
          for (let i = 0; i < 3; i++) {
            if (!(value & (2 << i))) continue; // Counter not selected
            if (!(value & 0x20)) { // Latch count
              this._pitLatched[i] = true;
              this._pitLatchValues[i] = this._pitRunningCount(i);
            }
          }
          break;
        }
        const accessMode = (value >> 4) & 3;
        if (accessMode === 0) {
          // Latch command
          this._pitLatched[ch] = true;
          this._pitLatchValues[ch] = this._pitRunningCount(ch);
        } else {
          this._pitAccessModes[ch] = accessMode;
          this._pitModes[ch] = (value >> 1) & 7;
          this._pitWriteHigh[ch] = false;
          this._pitReadHigh[ch] = false;
          this._pitLatched[ch] = false;
        }
        break;
      }
      case 0x60: // Keyboard controller data port
        // Check if 8042 is expecting data for a "write output port" command (0xD1)
        if (this._kbdCmd === 0xD1) {
          // Bit 1 of the 8042 output port controls A20
          this._a20Enabled = (value & 0x02) !== 0;
          this._kbdCmd = 0;
          break;
        }
        this._ioPorts.set(port, value);
        break;
      case 0x64: // Keyboard controller command port (write = command, read = status)
        // Do NOT store the command in _ioPorts — port 0x64 read returns STATUS, not command
        if (value === 0xD1) {
          // "Write Output Port" — next byte to port 0x60 sets A20
          this._kbdCmd = 0xD1;
        } else if (value === 0xDF) {
          // Enable A20 (shortcut used by some programs)
          this._a20Enabled = true;
        } else if (value === 0xDD) {
          // Disable A20 (shortcut)
          this._a20Enabled = false;
        }
        break;
      case 0x70: // CMOS address register
        this._cmosAddr = value & 0x7F; // Bit 7 = NMI mask (ignore)
        break;
      case 0x71: // CMOS data register — write selected register
        this._cmosRegs[this._cmosAddr] = value;
        break;
      case 0x92: // System Control Port A (Fast A20 gate)
        this._a20Enabled = (value & 0x02) !== 0;
        this._ioPorts.set(port, value & ~0x01); // Bit 0 is "fast reset" — ignore it
        break;
      default:
        this._ioPorts.set(port, value);
        // Update PC speaker when port 0x61 changes
        if (port === 0x61 && this.isDOS) {
          this.dosAudio.updateSpeaker(value, this._pitCounters[2] || 0x10000);
        }
        break;
    }
  }

  // Extended scancodes that need 0xE0 prefix (arrows, Home/End/PgUp/PgDn, Ins/Del)
  static readonly E0_SCANCODES = new Set([
    0x47, 0x48, 0x49, // Home, Up, PgUp
    0x4B, 0x4D,       // Left, Right
    0x4F, 0x50, 0x51, // End, Down, PgDn
    0x52, 0x53,       // Ins, Del
  ]);

  /** Inject a hardware keyboard event: write scancode to port 0x60 and trigger INT 09h */
  injectHwKey(scancode: number, browserChar?: number): void {
    // Queue scancodes for sequential delivery — writing directly to port 0x60
    // would lose earlier scancodes when multiple keys are injected in the same JS event.
    // On break code: flush queued repeat make codes so repeat stops immediately.
    if ((scancode & 0x80) && scancode !== 0xE0) {
      const makeCode = scancode & 0x7F;
      let kept = false;
      const filtered: number[] = [];
      for (let i = 0; i < this._pendingHwKeys.length; i++) {
        const k = this._pendingHwKeys[i];
        if (k === makeCode) {
          if (!kept) {
            kept = true;
            filtered.push(k);
          } else {
            if (filtered.length > 0 && filtered[filtered.length - 1] === 0xE0) filtered.pop();
          }
          continue;
        }
        filtered.push(k);
      }
      this._pendingHwKeys = filtered;
    }
    const MAX_HW_KEY_QUEUE = 8;
    if (this._pendingHwKeys.length >= MAX_HW_KEY_QUEUE) return;
    this._pendingHwKeys.push(scancode);
    if (browserChar !== undefined) this._pendingHwKeyChars.set(scancode, browserChar);
    this.wakeDos();
  }

  /** Let a DOS program that waits in HLT see a new interrupt right away */
  private wakeDos(): void {
    if (!this._dosHalted || !this.running || this.halted) return;
    this._dosHalted = false;
    requestAnimationFrame(this.tick);
  }

  onDosMouseEvent(): void { this.wakeDos(); }

  _pendingHwKeys: number[] = [];
  _pendingHwKeyChars = new Map<number, number>();
  _currentHwKeyChar: number | undefined;
  _kbdE0Prefix = false;
  _lastHwKeyDeliverTime = 0; // performance.now() of last non-E0 scancode delivery
  _tickRunning = false; // reentrancy guard for tick()
  _kbdCmd = 0; // pending 8042 command (0xD1 = write output port for A20 control)
  _cmosAddr = 0;                  // CMOS selected register (written via port 0x70)
  _cmosRegs: number[] = new Array(128).fill(0); // CMOS RAM (128 registers)

  // --- Typematic repeat (DOS subsystem implements its own key repeat) ---
  _typematicScan = -1;        // scancode of currently held key, -1 = none
  _typematicChar: number | undefined; // browser char for the held key
  _typematicExtended = false;  // whether the held key needs E0 prefix
  _typematicTimer: ReturnType<typeof setTimeout> | null = null;

  /** Start typematic repeat for a key press (non-modifier only) */
  startTypematic(scan: number, browserChar: number | undefined, isExtended: boolean): void {
    this.stopTypematic();
    this._typematicScan = scan;
    this._typematicChar = browserChar;
    this._typematicExtended = isExtended;
    // Initial delay before repeat starts (500ms, matching typical BIOS default)
    this._typematicTimer = setTimeout(() => {
      // Repeat at ~30 Hz (33ms interval)
      this._typematicTimer = setInterval(() => {
        if (this._typematicScan < 0) return;
        if (this._typematicExtended) this.injectHwKey(0xE0);
        this.injectHwKey(this._typematicScan, this._typematicChar);
      }, 33);
    }, 500);
  }

  /** Stop typematic repeat (called on keyup or when a different key is pressed) */
  stopTypematic(scan?: number): void {
    // If scan is specified, only stop if it matches the currently repeating key
    if (scan !== undefined && this._typematicScan !== scan) return;
    if (this._typematicTimer !== null) {
      clearTimeout(this._typematicTimer);
      clearInterval(this._typematicTimer);
      this._typematicTimer = null;
    }
    this._typematicScan = -1;
  }

  /** Deliver a DOS key for INT 16h blocking wait */
  /** Write a key into the BDA keyboard buffer (for programs that read it directly) */
  writeBdaKey(ascii: number, scan: number): void {
    const BDA = 0x400;
    const bufStart = this.memory.readU16(BDA + 0x80) || 0x1E;
    const bufEnd = this.memory.readU16(BDA + 0x82) || 0x3E;
    const tail = this.memory.readU16(BDA + 0x1C);
    let newTail = tail + 2;
    if (newTail >= bufEnd) newTail = bufStart;
    const head = this.memory.readU16(BDA + 0x1A);
    if (newTail === head) return; // buffer full
    this.memory.writeU16(BDA + tail, (scan << 8) | ascii);
    this.memory.writeU16(BDA + 0x1C, newTail);
  }

  run(): void {
    console.log('[EMU] run() called');
    this.running = true;
    this.halted = false;
    this._crashFired = false;
    this.haltReason = '';
    if (this._v86Runtime) {
      // v86 drives its own run loop; just kick it off.
      (this._v86Runtime as { run: () => Promise<void> }).run().catch(e => {
        console.error('[v86] run threw:', e);
        this.halted = true;
        this.haltReason = String(e);
      });
      return;
    }
    this.tick();
  }

  stop(): void {
    this.running = false;
    this.halted = true;
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }

  tick = (): void => {
    if (this._v86Runtime) {
      (this._v86Runtime as KernelRuntime).step(this);
      return;
    }
    if (this.isARM) {
      emuTickARM(this);
    } else {
      emuTick(this);
    }
  };
}
