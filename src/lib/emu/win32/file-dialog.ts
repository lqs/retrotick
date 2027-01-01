import type { Maker } from './ole/class-objects';
import type { Emulator } from '../emulator';
import { ComClass } from './com-class';
import { pickFile } from './file-picker';
import { allocWideString, readGuid } from './ole/com-helpers';
import { E_FAIL, E_INVALIDARG, E_NOINTERFACE, E_NOTIMPL, IID_IUNKNOWN, S_FALSE, S_OK } from './ole/constants';
import { ShellItems } from './shell-item';

const CLSID_FILEOPENDIALOG = 'dc1c5a9c-e88a-4dde-a5a1-60f82a20aef7', CLSID_FILESAVEDIALOG = 'c0b4e2f3-ba21-4773-8dba-335ec946eb8b';
const IID_IMODALWINDOW = 'b4db1657-70d7-485e-8e3e-6fcb5a5c1802', IID_IFILEDIALOG = '42f85136-db7e-439c-85f1-e4075d135fc8';
const IID_IFILEOPENDIALOG = 'd57c7288-d4ad-4768-be02-9d969532d960', IID_IFILESAVEDIALOG = '84bccd23-5fde-4cdb-aea4-af64b83d78ab';
const IID_IFILEDIALOGCUSTOMIZE = 'e6fdd21a-163f-4975-9c8c-a69f1ba37034';
const ERROR_CANCELLED = 0x800704C7; // as an HRESULT
const SIZEOF_FILTERSPEC = 8, SHOW_STACK_BYTES = 8;
const FOS_OVERWRITEPROMPT = 2, FOS_PATHMUSTEXIST = 0x800, FOS_FILEMUSTEXIST = 0x1000, FOS_NOREADONLYRETURN = 0x8000;
const CDCS_ENABLEDVISIBLE = 3;
// Methods of the interfaces of the program
const ADD_REF = 1, RELEASE = 2, ON_FILE_OK = 3, ON_TYPE_CHANGE = 8;

/** A control that the program adds to the dialog. They are not shown, but keep what the program gives them */
interface Control { state: number; text: string; checked: number; selected: number; items: Map<number, { text: string; state: number }> }

interface FileDialog {
  references: number;
  save: boolean;
  /** Addresses of the two interfaces */
  main: number;
  custom: number;
  filters: { name: string; pattern: string }[];
  filter: number;
  options: number;
  folder: string;
  name: string;
  extension: string;
  path: string | null;
  sinks: Map<number, number>;
  controls: Map<number, Control>;
}

/** IFileOpenDialog and IFileSaveDialog; returns what CoCreateInstance does for their classes, null for others */
export function createFileDialogFactory(emu: Emulator): (clsid: string) => Maker | null {
  const { memory } = emu, arg = (i: number) => emu.readArg(i);
  const items = new ShellItems(emu);
  let nextSink = 1;

  /** Call a method of an object of the program, as the last step of a handler */
  const call = (object: number, method: number, args: number[], then: (result: number) => number | undefined) =>
    emu.tailCall(memory.readU32(memory.readU32(object) + method * 4), [object, ...args], then);
  /** Tell the sinks something; `then` gets whether one of them refused with S_FALSE. Methods left out give E_NOTIMPL */
  const tellAll = (sinks: number[], method: number, args: number[], then: (refused: boolean) => number | undefined): number | undefined => {
    const [sink, ...others] = sinks;
    if (!sink) return then(false);
    return call(sink, method, args, result => (method === ON_FILE_OK && result === S_FALSE ? then(true) : tellAll(others, method, args, then)));
  };

  const query = (dialog: FileDialog, iid: number, result: number): number => {
    const wanted = readGuid(emu, iid);
    const main = [IID_IUNKNOWN, IID_IMODALWINDOW, IID_IFILEDIALOG, dialog.save ? IID_IFILESAVEDIALOG : IID_IFILEOPENDIALOG].includes(wanted);
    const address = main ? dialog.main : wanted === IID_IFILEDIALOGCUSTOMIZE ? dialog.custom : 0;
    memory.writeU32(result, address);
    if (address) dialog.references++;
    return address ? S_OK : E_NOINTERFACE;
  };
  const unknown = (get: () => FileDialog) => ({
    0: () => query(get(), arg(1), arg(2)),
    1: () => ++get().references,
    2: () => {
      const dialog = get();
      if (!dialog || --dialog.references > 0) return dialog?.references ?? 0;
      (dialog.save ? saveDialogs : openDialogs).delete(dialog.main);
      customizers.delete(dialog.custom);
      return tellAll([...dialog.sinks.values()], RELEASE, [], () => 0);
    },
  });

  const show = (dialog: FileDialog): number | undefined => {
    let path: string | null = null;
    const finish = (): number | undefined => {
      if (!path) return ERROR_CANCELLED;
      const extension = dialog.extension.replace(/^\./, '');
      dialog.path = dialog.save && extension && !/\.[^\\.]*$/.test(path) ? `${path}.${extension}` : path;
      return tellAll([...dialog.sinks.values()], ON_FILE_OK, [dialog.main], refused => (refused ? show(dialog) : S_OK));
    };
    const resume = emu.parkThen(finish, SHOW_STACK_BYTES, true);
    if (!resume) return E_FAIL;
    const first = dialog.filters.splice(dialog.filter - 1, 1);
    const ordered = [...first, ...dialog.filters];
    dialog.filters.splice(dialog.filter - 1, 0, ...first);
    const request = {
      save: dialog.save, filter: ordered.map(({ name, pattern }) => `${name}|${pattern}`).join('|') || undefined,
      initialDir: dialog.folder || undefined, defaultName: dialog.name || undefined,
    };
    if (!pickFile(emu, request, chosen => { path = chosen; resume(); })) resume();
    return undefined;
  };

  const putText = (at: number, text: string): number => (memory.writeU32(at, allocWideString(emu, text)), S_OK);
  const readText = (at: number): string => (at ? memory.readUTF16String(at) : '');
  const putItem = (at: number, path: string): number => (memory.writeU32(at, path ? items.create(path) : 0), path ? S_OK : E_FAIL);
  const ok = () => S_OK, no = () => E_NOTIMPL;

  const ARGUMENTS = [3, 1, 1, 2, 3, 2, 2, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 2, 2, 1, 2];
  const common = (get: () => FileDialog) => ({
    ...unknown(get),
    3: () => tellAll([...get().sinks.values()], ON_TYPE_CHANGE, [get().main], () => show(get())), // Show(owner)
    4: () => { // SetFileTypes(count, filters)
      get().filters = Array.from({ length: arg(1) }, (_, i) => {
        const at = arg(2) + i * SIZEOF_FILTERSPEC;
        return { name: readText(memory.readU32(at)), pattern: readText(memory.readU32(at + 4)) };
      });
      return S_OK;
    },
    5: () => { get().filter = Math.max(1, arg(1)); return S_OK; },
    6: () => { memory.writeU32(arg(1), get().filter); return S_OK; },
    7: () => { // Advise(sink, cookie)
      const sink = arg(1), cookie = nextSink++;
      if (!sink) return E_INVALIDARG;
      get().sinks.set(cookie, sink);
      memory.writeU32(arg(2), cookie);
      return call(sink, ADD_REF, [], () => S_OK);
    },
    8: () => { // Unadvise(cookie)
      const { sinks } = get(), sink = sinks.get(arg(1));
      if (!sink) return E_INVALIDARG;
      sinks.delete(arg(1));
      return call(sink, RELEASE, [], () => S_OK);
    },
    9: () => { get().options = arg(1); return S_OK; },
    10: () => { memory.writeU32(arg(1), get().options); return S_OK; },
    11: () => { get().folder ||= items.pathOf(arg(1)) ?? ''; return S_OK; }, // SetDefaultFolder
    12: () => { get().folder = items.pathOf(arg(1)) ?? ''; return S_OK; }, // SetFolder
    13: () => putItem(arg(1), get().path?.replace(/[^\\]*$/, '') || get().folder || emu.resolvePath('.')), // GetFolder
    14: () => putItem(arg(1), get().path ?? ''), // GetCurrentSelection
    15: () => { get().name = readText(arg(1)); return S_OK; },
    16: () => putText(arg(1), get().path?.replace(/^.*\\/, '') ?? get().name),
    17: ok, 18: ok, 19: ok, // SetTitle, SetOkButtonLabel, SetFileNameLabel
    20: () => putItem(arg(1), get().path ?? ''), // GetResult
    21: ok, // AddPlace
    22: () => { get().extension = readText(arg(1)); return S_OK; },
    23: ok, 24: ok, 25: ok, 26: ok, // Close, SetClientGuid, ClearClientData, SetFilter
  });
  const openDialogs = new ComClass<FileDialog>(emu, 'IFileOpenDialog', [...ARGUMENTS, 2, 2], get => {
    const all = () => { // GetResults, GetSelectedItems
      const { path } = get();
      memory.writeU32(arg(1), path ? items.createArray([path]) : 0);
      return path ? S_OK : E_FAIL;
    };
    return { ...common(get), 27: all, 28: all };
  });
  const saveDialogs = new ComClass<FileDialog>(emu, 'IFileSaveDialog', [...ARGUMENTS, 2, 2, 3, 2, 5], get => ({
    ...common(get), 27: () => { get().path = items.pathOf(arg(1)) ?? null; return S_OK; }, 28: no, 29: no, 30: no, 31: no,
  }));

  const customizers = new ComClass<FileDialog>(emu, 'IFileDialogCustomize',
    [3, 1, 1, 2, 3, 3, 2, 2, 4, 3, 2, 3, 3, 3, 3, 3, 3, 3, 3, 4, 3, 2, 4, 4, 3, 3, 3, 1, 2, 4], get => {
      const add = (text = '', checked = 0) => {
        get().controls.set(arg(1), { state: CDCS_ENABLEDVISIBLE, text, checked, selected: 0, items: new Map() });
        return S_OK;
      };
      const withControl = (action: (control: Control) => void) => () => {
        const control = get().controls.get(arg(1));
        if (!control) return E_INVALIDARG;
        action(control);
        return S_OK;
      };
      const withItem = (action: (item: { text: string; state: number }) => void) => withControl(({ items: all }) => {
        const item = all.get(arg(2));
        if (item) action(item);
      });
      const labelled = () => add(readText(arg(2)));
      return {
        ...unknown(get),
        3: () => add(), 4: labelled, 5: labelled, 6: () => add(), 7: () => add(), // drop-down, menu, button, combo box, radio buttons
        8: () => add(readText(arg(2)), arg(3)), 9: labelled, 10: () => add(), 11: labelled, // check box, text field, separator, text
        12: withControl(control => { control.text = readText(arg(2)); }),
        13: withControl(({ state }) => memory.writeU32(arg(2), state)),
        14: withControl(control => { control.state = arg(2); }),
        15: withControl(({ text }) => putText(arg(2), text)),
        16: withControl(control => { control.text = readText(arg(2)); }),
        17: withControl(({ checked }) => memory.writeU32(arg(2), checked)),
        18: withControl(control => { control.checked = arg(2); }),
        19: withControl(control => { control.items.set(arg(2), { text: readText(arg(3)), state: CDCS_ENABLEDVISIBLE }); }),
        20: withControl(control => { control.items.delete(arg(2)); }),
        21: withControl(control => control.items.clear()),
        22: withItem(({ state }) => memory.writeU32(arg(3), state)),
        23: withItem(item => { item.state = arg(3); }),
        24: withControl(({ selected }) => memory.writeU32(arg(2), selected)),
        25: withControl(control => { control.selected = arg(2); }),
        26: labelled, 27: ok, 28: ok,
        29: withItem(item => { item.text = readText(arg(3)); }),
      };
    });

  const create = (save: boolean): Maker => (iid, result) => {
    const dialog: FileDialog = {
      references: 1, save, main: 0, custom: 0, filters: [], filter: 1,
      options: save ? FOS_OVERWRITEPROMPT | FOS_PATHMUSTEXIST | FOS_NOREADONLYRETURN : FOS_PATHMUSTEXIST | FOS_FILEMUSTEXIST,
      folder: '', name: '', extension: '', path: null, sinks: new Map(), controls: new Map(),
    };
    dialog.main = (save ? saveDialogs : openDialogs).create(dialog);
    dialog.custom = customizers.create(dialog);
    const answer = query(dialog, iid, result);
    dialog.references--;
    return answer;
  };
  return clsid => (clsid === CLSID_FILESAVEDIALOG ? create(true) : clsid === CLSID_FILEOPENDIALOG ? create(false) : null);
}
