import { loadSettings, getKeyboardLayout } from '../regional-settings';

// Translation between scan codes, virtual keys and characters

// Scan code set 1 for the main key block, as runs of virtual keys from a first scan code
const SCAN_RUNS: [number, number[]][] = [
  [0x01, [0x1B, ...'1234567890'].map(k => typeof k === 'string' ? k.charCodeAt(0) : k)],
  [0x0C, [0xBD, 0xBB, 0x08, 0x09]],                                // - = Backspace Tab
  [0x10, [...'QWERTYUIOP'].map(k => k.charCodeAt(0))],
  [0x1A, [0xDB, 0xDD, 0x0D, 0x11]],                                // [ ] Enter Ctrl
  [0x1E, [...'ASDFGHJKL'].map(k => k.charCodeAt(0))],
  [0x27, [0xBA, 0xDE, 0xC0, 0x10, 0xDC]],                          // ; ' ` Shift \
  [0x2C, [...'ZXCVBNM'].map(k => k.charCodeAt(0))],
  [0x33, [0xBC, 0xBE, 0xBF]],                                      // , . /
  [0x37, [0x6A, 0x12, 0x20, 0x14]],                                // Num* Alt Space CapsLock
  [0x3B, [0x70, 0x71, 0x72, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79]], // F1-F10
  [0x45, [0x90, 0x91]],                                            // NumLock ScrollLock
  [0x47, [0x24, 0x26, 0x21, 0x6D, 0x25, 0x0C, 0x27, 0x6B, 0x23, 0x28, 0x22, 0x2D, 0x2E]], // keypad
  [0x57, [0x7A, 0x7B]],                                            // F11 F12
];
const SCAN_TO_VK = new Map(SCAN_RUNS.flatMap(([first, vks]) => vks.map((vk, i): [number, number] => [first + i, vk])));
const VK_TO_SCAN = new Map([...SCAN_TO_VK].map(([scan, vk]): [number, number] => [vk, scan]));

const KEY_NAMES = new Map<number, string>([
  [0x08, 'Backspace'], [0x09, 'Tab'], [0x0C, 'Num 5'], [0x0D, 'Enter'], [0x10, 'Shift'], [0x11, 'Ctrl'], [0x12, 'Alt'],
  [0x14, 'Caps Lock'], [0x1B, 'Esc'], [0x20, 'Space'], [0x21, 'Page Up'], [0x22, 'Page Down'], [0x23, 'End'],
  [0x24, 'Home'], [0x25, 'Left'], [0x26, 'Up'], [0x27, 'Right'], [0x28, 'Down'], [0x2D, 'Insert'], [0x2E, 'Delete'],
  [0x6A, 'Num *'], [0x6B, 'Num +'], [0x6D, 'Num -'], [0x90, 'Num Lock'], [0x91, 'Scroll Lock'],
  ...Array.from({ length: 12 }, (_, i): [number, string] => [0x70 + i, `F${i + 1}`]),
]);

const VK_NUMPAD0 = 0x60, VK_DIVIDE = 0x6F, VK_SHIFT = 0x10, VK_CONTROL = 0x11, VK_CAPITAL = 0x14;
/** Characters of the virtual keys from VK_NUMPAD0 to VK_DIVIDE (there is none for VK_SEPARATOR) */
const KEYPAD_CHARS = '0123456789*+\0-./';
/** Scan codes of VK_NUMPAD0 to VK_NUMPAD9 */
const KEYPAD_DIGIT_SCANS = [0x52, 0x4F, 0x50, 0x51, 0x4B, 0x4C, 0x4D, 0x47, 0x48, 0x49];
/** Keys that give the character of the same code: Backspace, Tab, Enter, Esc, Space */
const CONTROL_KEYS = [0x08, 0x09, 0x0D, 0x1B, 0x20];

const MAPVK_VK_TO_VSC = 0, MAPVK_VSC_TO_VK = 1, MAPVK_VK_TO_CHAR = 2, MAPVK_VSC_TO_VK_EX = 3;

const layout = () => getKeyboardLayout(loadSettings().keyboardLayout);

function layoutChar(vk: number, shift: boolean): string {
  for (const [ch, key] of layout().charToVK) if (key.vk === vk && key.shift === shift) return ch;
  return '';
}

/** Character for a key press, -1 for none. `stateOf` gives the byte of a key in the keyboard state. */
export function keyToAscii(vk: number, scanCode: number, stateOf: (vk: number) => number): number {
  const KEY_UP = 0x8000;
  if (scanCode & KEY_UP) return -1;
  const isLetter = vk >= 0x41 && vk <= 0x5A;
  const control = (stateOf(VK_CONTROL) & 0x80) !== 0;
  if (isLetter && control) return vk - 0x40;
  if (CONTROL_KEYS.includes(vk)) return vk;
  if (vk >= VK_NUMPAD0 && vk <= VK_DIVIDE) return KEYPAD_CHARS.charCodeAt(vk - VK_NUMPAD0) || -1;
  const capsLock = isLetter && (stateOf(VK_CAPITAL) & 1) !== 0;
  const code = layoutChar(vk, ((stateOf(VK_SHIFT) & 0x80) !== 0) !== capsLock).charCodeAt(0);
  return code <= 0xFF ? code : -1;
}

/** MapVirtualKey */
export function mapVirtualKey(code: number, mapType: number): number {
  switch (mapType) {
    case MAPVK_VK_TO_VSC: return VK_TO_SCAN.get(code) ?? KEYPAD_DIGIT_SCANS[code - VK_NUMPAD0] ?? 0;
    case MAPVK_VSC_TO_VK:
    case MAPVK_VSC_TO_VK_EX: return SCAN_TO_VK.get(code) ?? 0;
    case MAPVK_VK_TO_CHAR: return layoutChar(code, false).toUpperCase().charCodeAt(0) || (CONTROL_KEYS.includes(code) ? code : 0);
    default: return 0;
  }
}

/** OemKeyScan: scan code in the low word, shift state in the high word, -1 for none */
export function oemKeyScan(ch: number): number {
  const key = layout().charToVK.get(String.fromCharCode(ch));
  const scan = key ? VK_TO_SCAN.get(key.vk) : undefined;
  return key && scan ? ((key.shift ? 1 : 0) << 16) | scan : 0xFFFFFFFF;
}

/** VkKeyScan: virtual key in the low byte, shift state in the high byte, -1 for none */
export function vkKeyScan(ch: string): number {
  const key = layout().charToVK.get(ch);
  if (key) return key.vk | (key.shift ? 0x0100 : 0);
  return CONTROL_KEYS.includes(ch.charCodeAt(0)) ? ch.charCodeAt(0) : -1;
}

/** GetKeyNameText: name of the key in the lParam of a keyboard message */
export function keyName(lParam: number): string {
  const vk = SCAN_TO_VK.get((lParam >>> 16) & 0xFF) ?? 0;
  return KEY_NAMES.get(vk) ?? layoutChar(vk, false).toUpperCase();
}
