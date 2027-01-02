import type { Emulator } from '../emulator';
import type { WindowInfo } from './user32/types';
import { clientSize } from './user32/_helpers';
import { layoutSheet, preparePage, type PageTemplate, type SheetLayout } from './prop-sheet-layout';
import * as c from './prop-sheet-constants';
import { loadString } from './user32/resource';
import { IDCANCEL, IDOK, WM_COMMAND, WM_INITDIALOG, WM_NOTIFY, WS_DISABLED } from './types';

/** What an API handler returns: undefined while the guest runs a tail call */
type Result = number | undefined;
type Then = (value: number) => Result;

interface Page { id: number; data: number; template: PageTemplate; title: string; hwnd: number; dirty: boolean }

const SIZEOF_MSG = 28;
const SW_HIDE = 0, SW_SHOWNA = 8;
const DEFAULT_BASE_X = 6, DEFAULT_BASE_Y = 13; // dialog units of the 8 point dialog font
const pixelsX = (units: number) => Math.round(units * DEFAULT_BASE_X / 4), pixelsY = (units: number) => Math.round(units * DEFAULT_BASE_Y / 8);

/** Put everything where it belongs, whatever a hook has done to the window since it was created from the template */
function arrange(emu: Emulator, wnd: WindowInfo, { items, width, height }: SheetLayout): void {
  const { cw, ch } = clientSize(wnd);
  wnd.width += pixelsX(width) - cw;
  wnd.height += pixelsY(height) - ch;
  for (const item of items) {
    const control = emu.handles.get<WindowInfo>(wnd.children?.get(item.id) ?? 0);
    if (control) Object.assign(control, { x: pixelsX(item.x), y: pixelsY(item.y), width: pixelsX(item.cx), height: pixelsY(item.cy) });
  }
}

function pageCallback(emu: Emulator, data: number, message: number, then: Then): Result {
  const callback = emu.memory.readU32(data + c.PSP.flags) & c.PSP_USECALLBACK ? emu.memory.readU32(data + c.PSP.callback) : 0;
  return callback ? emu.tailCall(callback, [0, message, data], then) : then(1);
}

/** Pages with the fields of version 5.80 hear when they come into being */
const announcePage = (emu: Emulator, data: number, then: () => Result): Result =>
  (emu.memory.readU32(data) > c.SIZEOF_PROPSHEETPAGE_V1 ? pageCallback(emu, data, c.PSPCB_ADDREF, then) : then());

/** A property sheet or wizard. Programs show message boxes and dialogs from the
 *  notifications, so every call into the program is a tail call. */
class Sheet {
  hwnd = 0;
  current = -1;
  ended = false;
  result = 0;
  /** The result when the program asked for a restart */
  private restart = 0;

  constructor(private emu: Emulator, readonly wizard: boolean, readonly pages: Page[], private pageX: number, private pageY: number) {}

  private window(hwnd = this.hwnd): WindowInfo | null | undefined { return this.emu.handles.get<WindowInfo>(hwnd); }
  private control(id: number): WindowInfo | null | undefined { return this.window(this.window()?.children?.get(id) ?? 0); }

  private api(name: string, args: number[], then: Then): Result {
    return this.emu.tailCall(this.emu._kernelGetProcThunk!('USER32.DLL', name), args, then);
  }

  private notify(page: Page | undefined, code: number, lParam: number, then: Then): Result {
    const wnd = page && this.window(page.hwnd);
    if (!page || !wnd) return then(0);
    const data = this.emu.allocHeap(c.SIZEOF_PSHNOTIFY);
    [this.hwnd, 0, code >>> 0, lParam].forEach((value, i) => this.emu.memory.writeU32(data + i * 4, value));
    return this.emu.tailCallWndProc(wnd.wndProc, page.hwnd, WM_NOTIFY, 0, data, ret => then(ret | 0));
  }

  setEnabled(id: number, enabled: boolean): void {
    const button = this.control(id);
    if (button) button.style = enabled ? button.style & ~WS_DISABLED : (button.style | WS_DISABLED) >>> 0;
    this.emu.notifyControlOverlays();
  }

  setTitle(title: string): void {
    const wnd = this.window();
    if (!wnd) return;
    wnd.title = title;
    if (this.hwnd === this.emu.mainWindow) this.emu.onWindowChange?.(wnd);
    this.emu.notifyControlOverlays();
  }

  setWizardButtons(flags: number): void {
    const next = this.control(c.IDC_NEXT), finish = this.control(c.IDC_FINISH);
    if (!this.wizard || !next || !finish) return;
    finish.visible = (flags & (c.PSWIZB_FINISH | c.PSWIZB_DISABLEDFINISH)) !== 0;
    next.visible = !finish.visible;
    this.setEnabled(c.IDC_BACK, !!(flags & c.PSWIZB_BACK));
    this.setEnabled(c.IDC_NEXT, !!(flags & c.PSWIZB_NEXT));
    this.setEnabled(c.IDC_FINISH, !!(flags & c.PSWIZB_FINISH));
  }

  setFinishText(text: string): void {
    const finish = this.control(c.IDC_FINISH), next = this.control(c.IDC_NEXT), back = this.control(c.IDC_BACK);
    if (!finish || !next || !back) return;
    finish.title = text;
    finish.visible = true;
    next.visible = back.visible = false;
    this.setEnabled(c.IDC_FINISH, true);
  }

  private createPage(page: Page, then: () => Result): Result {
    if (page.hwnd) return then();
    const { memory } = this.emu;
    // The callback may hook the creation of the window, so nothing else may be created after it
    return pageCallback(this.emu, page.data, c.PSPCB_CREATE, allowed => (!allowed ? then() : this.api('CreateDialogIndirectParamA',
      [memory.readU32(page.data + c.PSP.instance), page.template.address, this.hwnd, memory.readU32(page.data + c.PSP.dlgProc), page.data], hwnd => {
        page.hwnd = hwnd;
        const wnd = this.window(hwnd);
        if (wnd) {
          wnd.x = pixelsX(this.pageX);
          wnd.y = pixelsY(this.pageY);
        }
        return then();
      })));
  }

  /** Show a page, or the one it sends us to */
  show(index: number, step: number, then: () => Result): Result {
    const page = this.pages[index];
    if (!page) return then();
    return this.createPage(page, () => this.notify(page, c.PSN_SETACTIVE, 0, answer => {
      if (answer === -1) return this.show(index + step, step, then);
      if (answer !== 0) {
        const other = this.pages.findIndex(candidate => candidate.id === answer);
        if (other >= 0 && other !== index) return this.show(other, step, then);
      }
      const before = this.pages[this.current];
      this.current = index;
      const tabs = this.control(c.IDC_TABS);
      if (tabs) tabs.tabSelectedIndex = index;
      if (this.wizard && page.title) this.setTitle(page.title);
      const reveal = () => this.api('ShowWindow', [page.hwnd, SW_SHOWNA], () => {
        this.emu.renderChildControls(this.hwnd);
        this.emu.notifyControlOverlays();
        return then();
      });
      return before?.hwnd && before !== page ? this.api('ShowWindow', [before.hwnd, SW_HIDE], reveal) : reveal();
    }));
  }

  /** Leave the current page for another, if it allows */
  select(index: number, then: () => Result): Result {
    return this.notify(this.pages[this.current], c.PSN_KILLACTIVE, 0, refused => {
      if (!refused) return this.show(index, 1, then);
      const tabs = this.control(c.IDC_TABS);
      if (tabs) tabs.tabSelectedIndex = this.current;
      this.emu.notifyControlOverlays();
      return then();
    });
  }

  private move(code: number, step: number): Result {
    return this.notify(this.pages[this.current], code, 0, answer => {
      if (answer === -1) return 1;
      const other = answer ? this.pages.findIndex(page => page.id === answer) : -1;
      return this.show(other >= 0 ? other : this.current + step, step, () => 1);
    });
  }

  private end(result: number): number {
    this.ended = true;
    this.result = result;
    return 1;
  }

  /** Send a notification to all pages that exist, until one objects */
  private notifyAll(code: number, lParam: number, objection: (page: number, answer: number) => Result, done: () => Result, from = 0): Result {
    if (from >= this.pages.length) return done();
    return this.notify(this.pages[from], code, lParam, answer =>
      (code === c.PSN_APPLY && answer !== c.PSNRET_NOERROR ? objection(from, answer) : this.notifyAll(code, lParam, objection, done, from + 1)));
  }

  apply(close: boolean, then: (applied: boolean) => Result): Result {
    return this.notify(this.pages[this.current], c.PSN_KILLACTIVE, 0, refused => {
      if (refused) return then(false);
      return this.notifyAll(c.PSN_APPLY, close ? 1 : 0, page => this.show(page, 1, () => then(false)), () => {
        for (const page of this.pages) page.dirty = false;
        this.setEnabled(c.IDC_APPLY, false);
        return then(true);
      });
    });
  }

  private cancel(): Result {
    return this.notify(this.pages[this.current], c.PSN_QUERYCANCEL, 0, refused =>
      (refused ? 1 : this.notifyAll(c.PSN_RESET, 0, () => 1, () => this.end(this.restart))));
  }

  press(id: number): Result {
    switch (id) {
      case c.IDC_BACK: return this.move(c.PSN_WIZBACK, -1);
      case c.IDC_NEXT: return this.move(c.PSN_WIZNEXT, 1);
      case c.IDC_FINISH:
        return this.notify(this.pages[this.current], c.PSN_WIZFINISH, 0, refused => (refused ? 1 : this.end(this.restart || 1)));
      case IDOK: return this.wizard ? 1 : this.apply(true, applied => (applied ? this.end(this.restart || 1) : 1));
      case c.IDC_APPLY: return this.apply(false, () => 1);
      case IDCANCEL: return this.cancel();
      case c.IDHELP: return this.notify(this.pages[this.current], c.PSN_HELP, 0, () => 1);
      default: return 0;
    }
  }

  /** Return a value from the dialog procedure of the sheet */
  private answer(value: number): number {
    const extra = this.window()?.extraBytes; // DWL_MSGRESULT is at its start
    if (extra) for (let i = 0; i < 4; i++) extra[i] = (value >>> (i * 8)) & 0xFF;
    return 1;
  }

  private markChanged(hwnd: number, dirty: boolean): number {
    const page = this.pages.find(candidate => candidate.hwnd === hwnd);
    if (page) page.dirty = dirty;
    this.setEnabled(c.IDC_APPLY, this.pages.some(candidate => candidate.dirty));
    return this.answer(0);
  }

  handle(message: number, wParam: number, lParam: number): Result {
    const { memory } = this.emu;
    const text = (wide: boolean) => (lParam < 0x10000 ? this.emu.loadStringResource(lParam) ?? '' : wide ? memory.readUTF16String(lParam) : memory.readCString(lParam));
    switch (message) {
      case WM_COMMAND: return this.press(wParam & 0xFFFF);
      case WM_NOTIFY: {
        if ((memory.readU32(lParam + 8) | 0) !== c.TCN_SELCHANGE) return 0;
        const index = this.control(c.IDC_TABS)?.tabSelectedIndex ?? this.current;
        return index === this.current ? 1 : this.select(index, () => 1);
      }
      case c.PSM_SETCURSEL: return this.select(lParam ? this.pages.findIndex(page => page.data === lParam) : wParam, () => this.answer(1));
      case c.PSM_SETCURSELID: return this.select(this.pages.findIndex(page => page.id === lParam), () => this.answer(1));
      case c.PSM_CHANGED: return this.markChanged(wParam, true);
      case c.PSM_UNCHANGED: return this.markChanged(wParam, false);
      case c.PSM_RESTARTWINDOWS: this.restart ||= c.ID_PSRESTARTWINDOWS; return this.answer(0);
      case c.PSM_REBOOTSYSTEM: this.restart = c.ID_PSREBOOTSYSTEM; return this.answer(0);
      case c.PSM_CANCELTOCLOSE: {
        const cancel = this.control(IDCANCEL), ok = this.control(IDOK);
        if (ok) ok.title = 'Close';
        if (cancel) this.setEnabled(IDCANCEL, false);
        return this.answer(0);
      }
      case c.PSM_APPLY: return this.apply(false, applied => this.answer(applied ? 1 : 0));
      case c.PSM_SETTITLEA: case c.PSM_SETTITLEW: this.setTitle(text(message === c.PSM_SETTITLEW)); return this.answer(0);
      case c.PSM_SETWIZBUTTONS: this.setWizardButtons(lParam); return this.answer(0);
      case c.PSM_PRESSBUTTON: return this.press(c.PSBTN_IDS[wParam] ?? 0) === undefined ? undefined : this.answer(0);
      case c.PSM_SETFINISHTEXTA: case c.PSM_SETFINISHTEXTW: this.setFinishText(text(message === c.PSM_SETFINISHTEXTW)); return this.answer(0);
      case c.PSM_GETTABCONTROL: return this.answer(this.window()?.children?.get(c.IDC_TABS) ?? 0);
      case c.PSM_GETCURRENTPAGEHWND: return this.answer(this.ended ? 0 : this.pages[this.current]?.hwnd ?? 0);
      default: return 0;
    }
  }

  /** Message loop of a modal sheet */
  run(then: () => Result): Result {
    const msg = this.emu.allocHeap(SIZEOF_MSG);
    const next = (): Result => {
      if (this.ended || !this.window()) return then();
      return this.api('GetMessageA', [msg, 0, 0, 0], got => {
        if (got === 0 || got === -1) { // WM_QUIT is meant for the outer loop
          this.ended = true;
          return this.api('PostQuitMessage', [this.emu.memory.readU32(msg + 8)], next);
        }
        return this.api('TranslateMessage', [msg], () => this.api('DispatchMessageA', [msg], next));
      });
    };
    return next();
  }

  destroy(then: () => Result): Result {
    const windows = [...this.pages.map(page => page.hwnd).filter(Boolean), this.hwnd];
    const next = (): Result => {
      const hwnd = windows.shift();
      return hwnd ? this.api('DestroyWindow', [hwnd], next) : then();
    };
    return next();
  }
}

export function registerPropertySheet(emu: Emulator): void {
  const comctl32 = emu.registerDll('COMCTL32.DLL'), { memory } = emu;
  const sheets = new Map<number, Sheet>();
  /** Layout of the sheet that is being created */
  let opening: SheetLayout | null = null;
  const thunk = (dll: string, name: string) => emu._kernelGetProcThunk?.(dll, name) ?? 0;
  const string = (address: number, instance: number, wide: boolean) =>
    (!address ? '' : address < 0x10000 ? loadString(emu, instance, address) : wide ? memory.readUTF16String(address) : memory.readCString(address));

  // Dialog procedure of the sheets
  comctl32.register('PropertySheetDlgProc', 4, () => {
    const [hwnd, message, wParam, lParam] = [0, 1, 2, 3].map(i => emu.readArg(i));
    if (message === WM_INITDIALOG) {
      const wnd = emu.handles.get<WindowInfo>(hwnd);
      if (wnd && opening) arrange(emu, wnd, opening);
      return 1;
    }
    return sheets.get(hwnd)?.handle(message, wParam, lParam) ?? (sheets.has(hwnd) ? undefined : 0);
  });

  /** The program may free its PROPSHEETPAGE at once, so pages keep a copy */
  const copyPage = (source: number): number => {
    const size = memory.readU32(source), copy = emu.allocHeap(size);
    for (let i = 0; i < size; i++) memory.writeU8(copy + i, memory.readU8(source + i));
    return copy;
  };

  const propertySheet = (wide: boolean) => (): Result => {
    const header = emu.readArg(0), field = (offset: number) => memory.readU32(header + offset);
    const flags = field(c.PSH.flags), parent = field(c.PSH.parent), instance = field(c.PSH.instance);
    if (!emu._kernelGetProcThunk) return -1;
    const wizard = !!(flags & (c.PSH_WIZARD | c.PSH_WIZARD97_OLD | c.PSH_WIZARD97 | c.PSH_WIZARD_LITE));
    const handles: number[] = [];
    for (let i = 0, at = field(c.PSH.pages); i < field(c.PSH.pageCount); i++) {
      handles.push(flags & c.PSH_PROPSHEETPAGE ? copyPage(at) : memory.readU32(at));
      at += flags & c.PSH_PROPSHEETPAGE ? memory.readU32(at) : 4;
    }
    const pages: Page[] = [];
    for (const data of handles) {
      const template = data ? preparePage(emu, data, wide) : null;
      if (!template) { console.warn('[COMCTL32] PropertySheet: page without a template'); continue; }
      const named = memory.readU32(data + c.PSP.flags) & c.PSP_USETITLE;
      const title = named ? string(memory.readU32(data + c.PSP.title), memory.readU32(data + c.PSP.instance), wide) : template.title;
      pages.push({ id: memory.readU32(data + c.PSP.template), data, template, title, hwnd: 0, dirty: false });
    }
    if (pages.length === 0) return -1;

    const caption = string(field(c.PSH.caption), instance, wide);
    const layout = layoutSheet(emu, {
      wizard, title: flags & c.PSH_PROPTITLE ? `${caption} Properties` : caption,
      help: !!(flags & c.PSH_HASHELP) || pages.some(page => memory.readU32(page.data + c.PSP.flags) & c.PSP_HASHELP),
      apply: !(flags & c.PSH_NOAPPLYNOW),
      width: Math.max(...pages.map(page => page.template.width)), height: Math.max(...pages.map(page => page.template.height)),
    });
    const sheet = new Sheet(emu, wizard, pages, layout.pageX, layout.pageY);
    const callback = flags & c.PSH_USECALLBACK ? field(c.PSH.callback) : 0;
    const tell = (hwnd: number, message: number, lParam: number, then: () => Result): Result =>
      (callback ? emu.tailCall(callback, [hwnd, message, lParam], then) : then());
    const first = flags & c.PSH_USEPSTARTPAGE ? 0 : Math.min(field(c.PSH.startPage), pages.length - 1);
    const createAll = (index: number, then: () => Result): Result =>
      (index < pages.length && flags & c.PSH_PROPSHEETPAGE ? announcePage(emu, pages[index].data, () => createAll(index + 1, then)) : then());
    const releaseAll = (index: number, then: () => Result): Result =>
      (index < pages.length ? pageCallback(emu, pages[index].data, c.PSPCB_RELEASE, () => releaseAll(index + 1, then)) : then());

    const owner = parent ? emu.handles.get<WindowInfo>(parent) : null;
    const wasDisabled = !!owner && (owner.style & WS_DISABLED) !== 0;
    const setOwnerDisabled = (disabled: boolean) => {
      if (owner && !wasDisabled) owner.style = disabled ? (owner.style | WS_DISABLED) >>> 0 : owner.style & ~WS_DISABLED;
    };

    const opened = (hwnd: number): Result => {
      sheet.hwnd = hwnd;
      sheets.set(hwnd, sheet);
      const wnd = emu.handles.get<WindowInfo>(hwnd);
      const tabs = emu.handles.get<WindowInfo>(wnd?.children?.get(c.IDC_TABS) ?? 0);
      if (tabs) tabs.tabItems = pages.map(page => ({ text: page.title }));
      sheet.setWizardButtons(c.PSWIZB_BACK | (flags & c.PSH_WIZARDHASFINISH ? c.PSWIZB_FINISH : c.PSWIZB_NEXT));
      return tell(hwnd, c.PSCB_INITIALIZED, 0, () => sheet.show(first, 1, () =>
        emu.tailCall(thunk('USER32.DLL', 'ShowWindow'), [hwnd, 1], () => {
          if (flags & c.PSH_MODELESS) return hwnd;
          setOwnerDisabled(true);
          return sheet.run(() => {
            setOwnerDisabled(false);
            return sheet.destroy(() => {
              sheets.delete(hwnd);
              return releaseAll(0, () => sheet.result);
            });
          });
        })));
    };
    return createAll(0, () => tell(0, c.PSCB_PRECREATE, layout.template, () => {
      opening = layout;
      return emu.tailCall(thunk('USER32.DLL', 'CreateDialogIndirectParamA'),
        [instance, layout.template, parent, thunk('COMCTL32.DLL', 'PropertySheetDlgProc'), 0], opened);
    }));
  };
  comctl32.register('PropertySheetA', 1, propertySheet(false));
  comctl32.register('PropertySheet', 1, propertySheet(false));
  comctl32.register('PropertySheetW', 1, propertySheet(true));

  const createPage = (): Result => {
    const data = copyPage(emu.readArg(0));
    return announcePage(emu, data, () => data);
  };
  comctl32.register('CreatePropertySheetPageA', 1, createPage);
  comctl32.register('CreatePropertySheetPageW', 1, createPage);
  comctl32.register('DestroyPropertySheetPage', 1, () => {
    const data = emu.readArg(0);
    return pageCallback(emu, data, c.PSPCB_RELEASE, () => 1);
  });
}
