import type { ControlColors } from './control-colors';
import type { ToolbarState } from './toolbar';
import type { InternalMenuItem } from './menu-data';
import type { Shape } from '../gdi32/region-shape';
import type { ScrollBarState } from './scroll-bars';

export interface WndClassInfo {
  style: number;
  wndProc: number;
  rawWndProc?: number;
  cbClsExtra: number;
  cbWndExtra: number;
  hInstance: number;
  hIcon: number;
  hIconSm?: number;
  hCursor: number;
  hbrBackground: number;
  menuName: number;
  /** Name or number of the menu that menuName points to */
  menuResource?: number | string;
  className: string;
  /** Registered with Unicode characters, which its procedure expects */
  unicode?: boolean;
  /** Name that the program sees, when className is another one here */
  givenName?: string;
  /** Class extra bytes, allocated on first use */
  extraBytes?: Uint8Array;
  /** For superclassed controls: the base built-in class name (e.g. "EDIT" for Delphi's "TEdit") */
  baseClassName?: string;
}

/** What an animation control shows; repeat is 0xFFFFFFFF for ever */
export interface AnimationState { data: Uint8Array; playing: boolean; first: number; last: number; repeat: number }

export interface WindowInfo {
  /** Set once EndDialog was called for this dialog */
  endedDialog?: { result: number };
  hwnd: number;
  /** The program or library it was created for (Win16) */
  hInstance?: number;
  /** Has the frame of a Win16 program's window */
  win16?: boolean;
  /** A toolbar's own idea of its height, when it was given less */
  internalHeight?: number;
  classInfo: WndClassInfo;
  wndProc: number;
  rawWndProc?: number;
  parent: number;
  x: number;
  y: number;
  width: number;
  height: number;
  style: number;
  exStyle: number;
  title: string;
  visible: boolean;
  hMenu: number;
  /** Set when the app gave the window a custom shape via SetWindowRgn — it then
   *  paints its own frame/titlebar (skinned apps like Winamp). We drop the
   *  standard non-client area: client = whole window, no chrome caption/border. */
  shaped?: boolean;
  fullscreen?: boolean; // covers the screen of a DirectDraw display mode
  extraBytes: Uint8Array;
  userData: number;
  children?: Map<number, number>;
  childList?: number[];  // ordered list of child hwnds for GetWindow(GW_CHILD/GW_HWNDNEXT)
  dlgProc?: number;
  /** Control of this dialog that gets the focus when the dialog is active again */
  dialogFocus?: number;
  controlId?: number;
  needsPaint?: boolean;
  /** Area to paint when `needsPaint` is set; unset for the whole client area */
  invalid?: Shape;
  /** Area that the WM_PAINT being handled is for */
  due?: Shape;
  /** Limits drawing between BeginPaint and EndPaint */
  paintArea?: Shape;
  _ownerDrawPending?: boolean;
  _odsSelected?: boolean;
  needsErase?: boolean;
  /** The edges have to be painted too */
  needsFrame?: boolean;
  /** Space around the client area when WM_NCCALCSIZE gave another one than usual */
  inset?: { x: number; y: number; right: number; bottom: number };
  /** In an MDI client, with a title bar that the page draws */
  mdiChild?: boolean;
  painting?: boolean;
  /** Of an MDI client: the window in front, ... */
  mdiActiveChild?: number;
  /** ... the title that the program gave the frame, ... */
  mdiFrameTitle?: string;
  /** ... the menu that lists the windows, with the items added to it, ... */
  mdiWindowMenu?: number;
  mdiMenuItems?: InternalMenuItem[];
  /** ... and the command that stands for the first of them */
  mdiFirstId?: number;
  /** The program draws the content of this built-in control */
  selfPainted?: boolean;
  /** It is painting a control, and has not passed WM_PAINT on to it so far */
  ownPaint?: boolean;
  minimized?: boolean;
  maximized?: boolean;
  /** Whether the procedure expects Unicode characters */
  unicode?: boolean;
  /** An overlapped window hears of its first size and place when it is shown, others when they are created */
  owesFirstPlace?: boolean;
  /** A minimized window that was maximized before */
  restoreMaximized?: boolean;
  _preMaxRect?: { x: number; y: number; w: number; h: number };
  _preMinRect?: { x: number; y: number; w: number; h: number };
  checked?: number;   // BST_UNCHECKED=0, BST_CHECKED=1, BST_INDETERMINATE=2
  hFont?: number;     // font handle set via WM_SETFONT
  props?: Map<string, number>;  // window properties (SetProp/GetProp)
  trackPos?: number;    // trackbar position
  trackMin?: number;    // trackbar range min
  trackMax?: number;    // trackbar range max
  progressStep?: number;
  animation?: AnimationState;
  /** Draws the content of a window that is made here, when DefWindowProc handles WM_PAINT */
  repaint?: (hdc: number) => void;
  // TreeView state
  treeItems?: Map<number, TreeViewItem>;
  treeNextId?: number;
  treeSelectedItem?: number;
  treeImageList?: number;  // HIMAGELIST handle
  // ListBox state
  lbItems?: string[];
  lbItemData?: number[];
  lbSelectedIndex?: number;       // single-select: current selection (-1 = none)
  lbSelectedIndices?: Set<number>; // multi-select: set of selected indices
  lbTopIndex?: number;             // first visible item index
  lbItemHeight?: number;           // item height in pixels
  cbItemHeight?: number;           // combobox item height (Win16 CB_SETITEMHEIGHT)
  // ListView state
  listColumns?: ListViewColumn[];
  listItems?: ListViewItem[];
  /** Whether the program gave the items in Unicode, and the image lists for LVSIL_* */
  listWide?: boolean;
  listImages?: number[];
  listBackground?: number;
  listTextColor?: number;
  listTextBackground?: number;
  /** For rows drawn by the program: the first one shown, and the height of each */
  listTop?: number;
  listRowHeight?: number;
  /** Commands of the checked buttons of a Win16 toolbar */
  toolbarChecked?: Set<number>;
  /** Buttons and pictures of a toolbar */
  toolbar?: ToolbarState;
  // TabControl state
  tabItems?: { text: string }[];
  tabSelectedIndex?: number;
  /** TCM_SETIMAGELIST handle, returned again by TCM_GETIMAGELIST. */
  tabImageList?: number;
  // StatusBar state
  statusParts?: number[];
  statusTexts?: string[];
  /** The text that a status bar shows in simple mode, and the one it keeps meanwhile */
  statusSimple?: string;
  statusSimpleText?: string;
  /** How the program wants a part to look (SBT_*), the data it gave for it, and the height of the inside */
  statusTypes?: number[];
  statusData?: number[];
  statusMinHeight?: number;
  // ComboBox state
  /** The text field and the list inside a combo box, and the mark of those */
  comboEdit?: number;
  comboList?: number;
  comboPart?: boolean;
  cbItems?: string[];
  cbItemData?: number[];
  cbSelectedIndex?: number;
  // Min track size from WM_GETMINMAXINFO
  minTrackWidth?: number;
  minTrackHeight?: number;
  // Cached heap buffers for LVM_REDRAWITEMS
  _redrawNm?: number;
  _redrawTextBuf?: number;
  // Static control image handle (STM_SETIMAGE)
  hImage?: number;
  // Edit control state
  editSelStart?: number;
  editSelEnd?: number;
  editLimit?: number;     // EM_LIMITTEXT limit (0 = default 30000/32KB)
  editModified?: boolean; // EM_SETMODIFY / EM_GETMODIFY
  editBufferHandle?: number; // EM_GETHANDLE local heap handle
  ownerThreadId?: number; // thread that created this window
  /** Nesting counter to limit recursive WM_SIZE during MoveWindow/SetWindowPos */
  _wmSizeNest?: number;
  /** Per-control canvas for custom drawing (overlay companion canvas) */
  domCanvas?: HTMLCanvasElement;
  /** Colors that the program chose for a control which the page shows */
  colors?: ControlColors;
  /** DOM input/textarea element for EDIT controls (clipboard operations) */
  domInput?: HTMLTextAreaElement | HTMLInputElement;
  // Scroll bar state (SB_HORZ=0, SB_VERT=1)
  scrollInfo?: ScrollBarState[];
}

export interface TreeViewItem {
  id: number;
  parent: number;   // HTREEITEM of parent (0 = root)
  text: string;
  children: number[]; // child HTREEITEM ids
  expanded?: boolean;
  imageIndex?: number;
  selectedImageIndex?: number;
  lParam?: number;
}

export interface ListViewColumn {
  text: string;
  width: number;
  fmt: number;   // alignment
}

export interface ListViewItem {
  text: string;
  subItems?: string[];
  imageIndex?: number;
  lParam?: number;
  state?: number;  // LVIS_*
  /** The columns whose text the program has given; the parent is asked for the others */
  given?: Set<number>;
  /** Whether the parent has been asked */
  asked?: boolean;
}
