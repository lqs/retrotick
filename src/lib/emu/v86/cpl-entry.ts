import { extractExports } from '../../pe/extract-export';
import type { PEInfo } from '../../pe/types';

const IMAGE_FILE_DLL = 0x2000;
const CPL_INIT = 1;
const CPL_DBLCLK = 5;

/** Ring3 code that opens a control panel applet: CPlApplet(0, CPL_INIT, 0, 0),
 *  CPlApplet(0, CPL_DBLCLK, 0, 0), ret. Null when the image is not an applet. */
export function cplEntryCode(peInfo: PEInfo, file: ArrayBuffer, name: string, imageBase: number): number[] | null {
  if (!name.toLowerCase().endsWith('.cpl') || !(peInfo.coffHeader.characteristics & IMAGE_FILE_DLL)) return null;
  const applet = extractExports(peInfo, file)?.functions.find(fn => fn.name === 'CPlApplet');
  if (!applet) { console.warn('[CPL] CPlApplet export not found'); return null; }
  const va = imageBase + applet.rva;
  const call = (msg: number): number[] => [
    0x6A, 0, 0x6A, 0, 0x6A, msg, 0x6A, 0,                                         // push 0; push 0; push msg; push 0
    0xB8, va & 0xFF, (va >>> 8) & 0xFF, (va >>> 16) & 0xFF, (va >>> 24) & 0xFF,  // mov eax, CPlApplet
    0xFF, 0xD0,                                                                    // call eax
  ];
  return [...call(CPL_INIT), ...call(CPL_DBLCLK), 0xC3];
}
