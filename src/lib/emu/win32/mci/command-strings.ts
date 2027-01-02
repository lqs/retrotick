import type { Mci, Outcome } from './index';
import { WS_CHILD, WS_OVERLAPPEDWINDOW, WS_POPUP } from '../types';
import * as mci from './constants';

// Commands as text: "open film.avi type avivideo alias film", "play film from 10 wait"

type Kind = 'flag' | 'number' | 'text' | 'box' | 'choice';
interface Keyword {
  flags: number;
  kind?: Kind;
  /** Where the value goes in the parameter block */
  at?: number;
  /** What a choice may be; other values are numbers */
  choices?: Record<string, number>;
  /** Written for a keyword without a value */
  value?: number;
}
type Keywords = Record<string, Keyword>;

const COMMANDS: Record<string, number> = {
  play: mci.MCI_PLAY, pause: mci.MCI_PAUSE, resume: mci.MCI_RESUME, stop: mci.MCI_STOP, close: mci.MCI_CLOSE, seek: mci.MCI_SEEK, set: mci.MCI_SET,
  status: mci.MCI_STATUS, capability: mci.MCI_GETDEVCAPS, info: mci.MCI_INFO, window: mci.MCI_WINDOW, put: mci.MCI_PUT, where: mci.MCI_WHERE,
  update: mci.MCI_UPDATE, step: mci.MCI_STEP, cue: mci.MCI_CUE, realize: mci.MCI_REALIZE, break: mci.MCI_BREAK, setaudio: mci.MCI_SETAUDIO, load: mci.MCI_LOAD,
};

const SHOW_STATES = {
  hide: 0, show: 5, minimize: 6, 'show minimized': 2, 'show maximized': 3, 'show min noactive': 7, 'show na': 8, 'show noactivate': 4, 'show normal': 1, restore: 9, iconic: 7,
};
const TIME_FORMATS = { milliseconds: mci.MCI_FORMAT_MILLISECONDS, ms: mci.MCI_FORMAT_MILLISECONDS, frames: mci.MCI_FORMAT_FRAMES, bytes: mci.MCI_FORMAT_BYTES, samples: mci.MCI_FORMAT_SAMPLES, 'song pointer': mci.MCI_SEQ_FORMAT_SONGPTR };
const ON_OFF: Keywords = { on: { flags: mci.MCI_SET_ON }, off: { flags: mci.MCI_SET_OFF } };
const PLACES: Keywords = {
  source: { flags: mci.MCI_DGV_SOURCE }, destination: { flags: mci.MCI_DGV_DESTINATION }, frame: { flags: mci.MCI_DGV_FRAME },
  video: { flags: mci.MCI_DGV_VIDEO }, window: { flags: mci.MCI_DGV_PLACE_WINDOW },
};
/** Items of MCI_STATUS and MCI_GETDEVCAPS */
const items = (values: Record<string, number>): Keywords =>
  Object.fromEntries(Object.entries(values).map(([name, value]) => [name, { flags: mci.MCI_STATUS_ITEM, at: 8, value }]));

const KEYWORDS: Record<number, Keywords> = {
  [mci.MCI_PLAY]: {
    from: { flags: mci.MCI_FROM, kind: 'number', at: 4 }, to: { flags: mci.MCI_TO, kind: 'number', at: 8 }, repeat: { flags: mci.MCI_DGV_PLAY_REPEAT },
    reverse: { flags: mci.MCI_DGV_PLAY_REVERSE }, window: { flags: 0 }, fullscreen: { flags: 0 },
  },
  [mci.MCI_SEEK]: { 'to start': { flags: mci.MCI_SEEK_TO_START }, 'to end': { flags: mci.MCI_SEEK_TO_END }, to: { flags: mci.MCI_TO, kind: 'number', at: 4 } },
  [mci.MCI_SET]: {
    ...ON_OFF, 'time format': { flags: mci.MCI_SET_TIME_FORMAT, kind: 'choice', at: 4, choices: TIME_FORMATS },
    'audio all': { flags: mci.MCI_SET_AUDIO }, 'audio left': { flags: mci.MCI_SET_AUDIO, at: 8, value: 1 }, 'audio right': { flags: mci.MCI_SET_AUDIO, at: 8, value: 2 },
    audio: { flags: mci.MCI_SET_AUDIO }, video: { flags: mci.MCI_SET_VIDEO }, 'seek exactly': { flags: 0 },
    'door open': { flags: mci.MCI_SET_DOOR_OPEN }, 'door closed': { flags: mci.MCI_SET_DOOR_CLOSED },
  },
  [mci.MCI_STATUS]: {
    'start position': { flags: mci.MCI_STATUS_ITEM | mci.MCI_STATUS_START, at: 8, value: mci.MCI_STATUS_POSITION }, track: { flags: mci.MCI_TRACK, kind: 'number', at: 12 },
    ...items({
      length: mci.MCI_STATUS_LENGTH, position: mci.MCI_STATUS_POSITION, 'number of tracks': mci.MCI_STATUS_NUMBER_OF_TRACKS, mode: mci.MCI_STATUS_MODE,
      'media present': mci.MCI_STATUS_MEDIA_PRESENT, 'time format': mci.MCI_STATUS_TIME_FORMAT, ready: mci.MCI_STATUS_READY, 'current track': mci.MCI_STATUS_CURRENT_TRACK,
      'division type': mci.MCI_SEQ_STATUS_DIVTYPE, 'window handle': mci.MCI_DGV_STATUS_HWND, speed: mci.MCI_DGV_STATUS_SPEED, 'palette handle': mci.MCI_DGV_STATUS_HPAL,
      'nominal frame rate': mci.MCI_DGV_STATUS_FRAME_RATE, 'frame rate': mci.MCI_DGV_STATUS_FRAME_RATE, audio: mci.MCI_DGV_STATUS_AUDIO, video: mci.MCI_DGV_STATUS_VIDEO,
      volume: mci.MCI_DGV_STATUS_VOLUME, 'window visible': mci.MCI_DGV_STATUS_WINDOW_VISIBLE, 'window minimized': mci.MCI_DGV_STATUS_WINDOW_MINIMIZED,
      'window maximized': mci.MCI_DGV_STATUS_WINDOW_MAXIMIZED, bitsperpel: mci.MCI_DGV_STATUS_BITSPERPEL, forward: mci.MCI_DGV_STATUS_FORWARD,
      'format tag': mci.MCI_WAVE_STATUS_FORMATTAG, channels: mci.MCI_WAVE_STATUS_CHANNELS, samplespersec: mci.MCI_WAVE_STATUS_SAMPLESPERSEC,
      bytespersec: mci.MCI_WAVE_STATUS_AVGBYTESPERSEC, alignment: mci.MCI_WAVE_STATUS_BLOCKALIGN, bitspersample: mci.MCI_WAVE_STATUS_BITSPERSAMPLE,
    }),
  },
  [mci.MCI_GETDEVCAPS]: items({
    'can record': mci.MCI_GETDEVCAPS_CAN_RECORD, 'has audio': mci.MCI_GETDEVCAPS_HAS_AUDIO, 'has video': mci.MCI_GETDEVCAPS_HAS_VIDEO,
    'device type': mci.MCI_GETDEVCAPS_DEVICE_TYPE, 'uses files': mci.MCI_GETDEVCAPS_USES_FILES, 'compound device': mci.MCI_GETDEVCAPS_COMPOUND_DEVICE,
    'can eject': mci.MCI_GETDEVCAPS_CAN_EJECT, 'can play': mci.MCI_GETDEVCAPS_CAN_PLAY, 'can save': mci.MCI_GETDEVCAPS_CAN_SAVE,
    'can stretch': mci.MCI_DGV_CAN_STRETCH, windows: mci.MCI_DGV_MAX_WINDOWS, 'can reverse': mci.MCI_DGV_CAN_REVERSE, 'uses palettes': mci.MCI_DGV_PALETTES,
  }),
  [mci.MCI_INFO]: { product: { flags: mci.MCI_INFO_PRODUCT }, file: { flags: mci.MCI_INFO_FILE } },
  [mci.MCI_WINDOW]: {
    'handle default': { flags: mci.MCI_DGV_WINDOW_HWND, at: 4, value: 0 }, handle: { flags: mci.MCI_DGV_WINDOW_HWND, kind: 'number', at: 4 },
    state: { flags: mci.MCI_DGV_WINDOW_STATE, kind: 'choice', at: 8, choices: SHOW_STATES }, text: { flags: mci.MCI_DGV_WINDOW_TEXT, kind: 'text', at: 12 },
  },
  [mci.MCI_PUT]: { ...PLACES, client: { flags: mci.MCI_DGV_PUT_CLIENT }, at: { flags: mci.MCI_DGV_RECT, kind: 'box', at: 4 } },
  [mci.MCI_WHERE]: { ...PLACES, max: { flags: mci.MCI_DGV_WHERE_MAX } },
  [mci.MCI_UPDATE]: { hdc: { flags: mci.MCI_DGV_UPDATE_HDC, kind: 'number', at: 20 }, at: { flags: mci.MCI_DGV_RECT, kind: 'box', at: 4 }, paint: { flags: 0 } },
  [mci.MCI_STEP]: { by: { flags: mci.MCI_DGV_STEP_FRAMES, kind: 'number', at: 4 }, reverse: { flags: mci.MCI_DGV_STEP_REVERSE } },
  [mci.MCI_CUE]: { input: { flags: 0 }, output: { flags: 0 }, noshow: { flags: 0 } },
  [mci.MCI_REALIZE]: { normal: { flags: 0 }, background: { flags: 0 } },
  [mci.MCI_BREAK]: { on: { flags: mci.MCI_BREAK_KEY, kind: 'number', at: 4 }, off: { flags: mci.MCI_BREAK_OFF } },
  [mci.MCI_SETAUDIO]: {
    ...ON_OFF, 'volume to': { flags: mci.MCI_DGV_SETAUDIO_ITEM | mci.MCI_DGV_SETAUDIO_VALUE, kind: 'number', at: 8 },
  },
};
const OPEN_KEYWORDS: Keywords = {
  type: { flags: mci.MCI_OPEN_TYPE, kind: 'text' }, alias: { flags: mci.MCI_OPEN_ALIAS, kind: 'text' }, shareable: { flags: mci.MCI_OPEN_SHAREABLE },
  style: { flags: mci.MCI_DGV_OPEN_WS, kind: 'choice', choices: { overlapped: WS_OVERLAPPEDWINDOW, popup: WS_POPUP, child: WS_CHILD } },
  parent: { flags: mci.MCI_DGV_OPEN_PARENT, kind: 'number' }, buffer: { flags: 0, kind: 'number' }, nostatic: { flags: 0 },
};
const SYSINFO_KEYWORDS: Keywords = {
  quantity: { flags: mci.MCI_SYSINFO_QUANTITY }, open: { flags: mci.MCI_SYSINFO_OPEN }, name: { flags: mci.MCI_SYSINFO_NAME, kind: 'number', at: 12 }, installname: { flags: mci.MCI_SYSINFO_INSTALLNAME },
};
const COMMON: Keywords = { notify: { flags: mci.MCI_NOTIFY }, wait: { flags: mci.MCI_WAIT } };

const MODES: Record<number, string> = { [mci.MCI_MODE_NOT_READY]: 'not ready', [mci.MCI_MODE_STOP]: 'stopped', [mci.MCI_MODE_PLAY]: 'playing', [mci.MCI_MODE_PAUSE]: 'paused' };
const TYPES: Record<number, string> = {
  [mci.MCI_DEVTYPE_DIGITAL_VIDEO]: 'digitalvideo', [mci.MCI_DEVTYPE_WAVEFORM_AUDIO]: 'waveaudio', [mci.MCI_DEVTYPE_SEQUENCER]: 'sequencer', [mci.MCI_DEVTYPE_CD_AUDIO]: 'cdaudio',
};
const DIVISIONS: Record<number, string> = { [mci.MCI_SEQ_DIV_PPQN]: 'PPQN', [mci.MCI_SEQ_DIV_SMPTE_24]: 'SMPTE 24 frame' };
/** Status items that are true or false, and those that are on or off */
const TRUTHS = new Set<string>(['media present', 'ready', 'window visible', 'window minimized', 'window maximized', 'forward']), SWITCHES = new Set<string>(['audio', 'video']);
/** Commands that `all` may stand for the devices of */
const FOR_ALL = new Set<number>([mci.MCI_CLOSE, mci.MCI_STOP, mci.MCI_PAUSE, mci.MCI_RESUME]);

const BLOCK_SIZE = 64, TEXT_SIZE = 512;

class SyntaxProblem extends Error {
  constructor(readonly code: number) { super(); }
}

/** Words, with those in quotes as one */
function split(text: string): { word: string; quoted: boolean }[] {
  const words: { word: string; quoted: boolean }[] = [];
  for (let rest = text.trim(); rest; rest = rest.trimStart()) {
    const quoted = rest[0] === '"', end = quoted ? rest.indexOf('"', 1) : rest.search(/\s|$/);
    if (end < 0) throw new SyntaxProblem(mci.MCIERR_NO_CLOSING_QUOTE);
    words.push({ word: rest.slice(quoted ? 1 : 0, end), quoted });
    rest = rest.slice(end + (quoted ? 1 : 0));
  }
  return words;
}

interface Parsed { flags: number; values: Map<string, number | string | number[]>; found: [string, Keyword][] }

function parse(words: { word: string }[], known: Keywords): Parsed {
  const result: Parsed = { flags: 0, values: new Map(), found: [] }, all = { ...known, ...COMMON };
  /** The longest name that the words from `at` on spell */
  const match = (names: string[], at: number): string | undefined =>
    names.filter(name => name.split(' ').every((part, i) => words[at + i]?.word.toLowerCase() === part)).sort((a, b) => b.length - a.length)[0];
  const number = (at: number): number => {
    const word = words[at]?.word;
    if (word === undefined) throw new SyntaxProblem(mci.MCIERR_MISSING_PARAMETER);
    if (!/^[-+]?(\d+|0x[\da-f]+)$/i.test(word)) throw new SyntaxProblem(mci.MCIERR_BAD_INTEGER);
    return word.startsWith('-') ? -Number(word.slice(1)) : Number(word);
  };
  for (let at = 0; at < words.length;) {
    const name = match(Object.keys(all), at);
    if (!name) throw new SyntaxProblem(mci.MCIERR_UNRECOGNIZED_KEYWORD);
    const keyword = all[name];
    at += name.split(' ').length;
    result.flags |= keyword.flags;
    result.found.push([name, keyword]);
    switch (keyword.kind) {
      case 'number': result.values.set(name, number(at++)); break;
      case 'box': result.values.set(name, [0, 1, 2, 3].map(i => number(at + i))); at += 4; break;
      case 'text':
        if (at >= words.length) throw new SyntaxProblem(mci.MCIERR_MISSING_STRING_ARGUMENT);
        result.values.set(name, words[at++].word);
        break;
      case 'choice': {
        const choice = match(Object.keys(keyword.choices!), at);
        if (choice) at += choice.split(' ').length;
        else if (!/^\d/.test(words[at]?.word ?? '')) throw new SyntaxProblem(mci.MCIERR_BAD_CONSTANT);
        result.values.set(name, choice ? keyword.choices![choice] : number(at++));
        break;
      }
      default: if (keyword.value !== undefined) result.values.set(name, keyword.value);
    }
  }
  return result;
}

/** What a command that asked for something answers */
function describe(item: string, value: number): string {
  if (item === 'mode') return MODES[value] ?? String(value);
  if (item === 'time format') return Object.entries(TIME_FORMATS).find(([, format]) => format === value)?.[0] ?? String(value);
  if (item === 'device type') return TYPES[value] ?? String(value);
  if (item === 'division type') return DIVISIONS[value] ?? String(value);
  if (SWITCHES.has(item)) return value ? 'on' : 'off';
  return TRUTHS.has(item) ? String(!!value) : String(value | 0);
}
const isQuestion = (item: string): boolean => /^(can|has|uses|compound)\b/.test(item);

/** Addresses of a parameter block and of the text that goes with it, for each emulator */
const blocks = new WeakMap<Mci, number>();

function run(control: Mci, id: number, command: number, { flags, values, found }: Parsed, callback: number, say: (text: string) => void): Outcome {
  const { emu } = control, { memory } = emu;
  let block = blocks.get(control);
  if (!block) blocks.set(control, block = emu.allocHeap(BLOCK_SIZE + TEXT_SIZE));
  const text = block + BLOCK_SIZE;
  memory.fill(block, BLOCK_SIZE + TEXT_SIZE, 0);
  memory.writeU32(block, callback);
  for (const [name, { at }] of found) {
    const value = values.get(name);
    if (at === undefined || value === undefined) continue;
    if (typeof value === 'string') {
      memory.writeCString(text, value.slice(0, TEXT_SIZE - 1));
      memory.writeU32(block + at, text);
    } else [value].flat().forEach((part, i) => memory.writeU32(block + at + i * 4, part >>> 0));
  }
  if (command === mci.MCI_SETAUDIO) memory.writeU32(block + 4, mci.MCI_DGV_SETAUDIO_VOLUME);
  const isText = command === mci.MCI_INFO || command === mci.MCI_SYSINFO;
  if (isText) {
    memory.writeU32(block + 4, text);
    memory.writeU32(block + 8, TEXT_SIZE);
  }
  const outcome = command === mci.MCI_SYSINFO ? control.systemInfo(id, flags, block, false) : control.send(id, command, flags, block, false);
  if (outcome !== 0) return outcome;
  const item = found.find(([name]) => !(name in COMMON) && name !== 'track')?.[0] ?? '', result = memory.readU32(block + 4);
  if (command === mci.MCI_SYSINFO && flags & mci.MCI_SYSINFO_QUANTITY) say(String(memory.readU32(text)));
  else if (isText) say(memory.readCString(text));
  else if (command === mci.MCI_WHERE) say([4, 8, 12, 16].map(at => memory.readI32(block + at)).join(' '));
  else if (command === mci.MCI_STATUS) say(describe(item, result));
  else if (command === mci.MCI_GETDEVCAPS) say(isQuestion(item) ? String(!!result) : describe(item, result));
  return 0;
}

/** Carries out a command; `say` gets its answer and `callback` is the window for MM_MCINOTIFY */
export function sendText(control: Mci, line: string, callback: number, say: (text: string) => void): Outcome {
  try {
    const [verb, target, ...rest] = split(line);
    if (!verb) return mci.MCIERR_MISSING_COMMAND_STRING;
    const word = verb.word.toLowerCase();
    if (word !== 'open' && word !== 'sysinfo' && !(word in COMMANDS)) return mci.MCIERR_UNRECOGNIZED_COMMAND;
    if (!target) return mci.MCIERR_MISSING_DEVICE_NAME;
    const name = target.word, isAll = name.toLowerCase() === 'all';

    if (word === 'open') {
      if (isAll) return mci.MCIERR_CANNOT_USE_ALL;
      const { flags, values } = parse(rest, OPEN_KEYWORDS), alias = String(values.get('alias') ?? '');
      if (name.toLowerCase() === 'new') return alias ? mci.MCIERR_UNSUPPORTED_FUNCTION : mci.MCIERR_NEW_REQUIRES_ALIAS;
      // "waveaudio" opens a device without a file, "waveaudio!sound.wav" one with it
      const [, before, after] = /^(\w+)!(.+)$/.exec(name) ?? [], isType = !values.has('type') && !target.quoted && !/[.\\/:]/.test(name);
      const type = String(values.get('type') ?? before ?? (isType ? name : '')), file = after ?? (isType ? '' : name);
      if (!alias && control.find(file || name)) return mci.MCIERR_DEVICE_OPEN;
      return control.open({
        type, file, alias, style: flags & mci.MCI_DGV_OPEN_WS ? Number(values.get('style')) : null, parent: Number(values.get('parent') ?? 0),
      }, id => {
        say(String(id));
        if (flags & mci.MCI_NOTIFY) control.notifyWindow(id, callback, mci.MCI_NOTIFY_SUCCESSFUL);
      });
    }
    if (word === 'sysinfo') {
      const parsed = parse(rest, SYSINFO_KEYWORDS), type = isAll ? 0 : control.typeOf(name, '');
      if (type === null && !(parsed.flags & mci.MCI_SYSINFO_INSTALLNAME)) { // a device that is not there
        if (!(parsed.flags & mci.MCI_SYSINFO_QUANTITY)) return mci.MCIERR_INVALID_DEVICE_NAME;
        say('0');
        return 0;
      }
      parsed.found.push(['type', { flags: 0, at: 16 }]);
      parsed.values.set('type', type ?? 0);
      return run(control, control.find(name), mci.MCI_SYSINFO, parsed, callback, say);
    }

    const command = COMMANDS[word], parsed = parse(rest, KEYWORDS[command] ?? {});
    if (isAll) {
      if (!FOR_ALL.has(command)) return mci.MCIERR_CANNOT_USE_ALL;
      for (const id of control.ids) void run(control, id, command, parsed, callback, say);
      return 0;
    }
    const id = control.find(name);
    if (id) return run(control, id, command, parsed, callback, say);
    // A file that is not open is opened for this command only
    if (FOR_ALL.has(command) || control.typeOf('', name) === null) return mci.MCIERR_INVALID_DEVICE_NAME;
    if (parsed.flags & mci.MCI_NOTIFY) return mci.MCIERR_NOTIFY_ON_AUTO_OPEN;
    let opened = 0;
    const outcome = control.open({ type: '', file: name, alias: '', style: null, parent: 0, temporary: true }, number => { opened = number; });
    return typeof outcome === 'number' ? outcome : outcome.then(async error => {
      const result = error || await run(control, opened, command, parsed, callback, say);
      if (opened && (result || command !== mci.MCI_PLAY)) control.send(opened, mci.MCI_CLOSE, 0, 0, false);
      return result;
    });
  } catch (problem) {
    if (problem instanceof SyntaxProblem) return problem.code;
    throw problem;
  }
}
