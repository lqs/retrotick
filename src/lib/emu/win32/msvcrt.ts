import type { Emulator } from '../emulator';
import { ansiLength, encodeMBCS } from '../memory';
import { formatString, scanString, stackArgReader, vaListArgReader } from '../format';
import { emuCompleteThunk } from '../emu-exec';
import { registerCrtFileInfo } from './crt/file-info';
import { registerCrtFiles } from './crt/files';
import { registerCrtMisc } from './crt/misc';
import { registerCrtTime } from './crt/time';
import { raiseSehException } from './kernel32/process';

const O_BINARY = 0x8000;

export function registerMsvcrt(emu: Emulator): void {
  const msvcrt = emu.registerDll('MSVCRT.DLL');

  const readDoubleArg = (i: number): number => {
    const lo = emu.readArg(i);
    const hi = emu.readArg(i + 1);
    const buf = new DataView(new ArrayBuffer(8));
    buf.setUint32(0, lo, true);
    buf.setUint32(4, hi, true);
    return buf.getFloat64(0, true);
  };
  // Push a JS-computed result onto the guest's FPU stack as ST(0)
  const pushResult = (v: number): void => emu.cpu.fpuPushVal(v);
  const unary = (fn: (x: number) => number) => () => {
    pushResult(fn(readDoubleArg(0)));
    return 0;
  };
  const binary = (fn: (x: number, y: number) => number) => () => {
    pushResult(fn(readDoubleArg(0), readDoubleArg(2)));
    return 0;
  };
  msvcrt.register('sin',   0, unary(Math.sin));
  msvcrt.register('cos',   0, unary(Math.cos));
  msvcrt.register('tan',   0, unary(Math.tan));
  msvcrt.register('asin',  0, unary(Math.asin));
  msvcrt.register('acos',  0, unary(Math.acos));
  msvcrt.register('atan',  0, unary(Math.atan));
  msvcrt.register('sinh',  0, unary(Math.sinh));
  msvcrt.register('cosh',  0, unary(Math.cosh));
  msvcrt.register('tanh',  0, unary(Math.tanh));
  msvcrt.register('sqrt',  0, unary(Math.sqrt));
  msvcrt.register('exp',   0, unary(Math.exp));
  msvcrt.register('log',   0, unary(Math.log));
  msvcrt.register('log10', 0, unary(Math.log10));
  msvcrt.register('fabs',  0, unary(Math.abs));
  msvcrt.register('ceil',  0, unary(Math.ceil));
  msvcrt.register('floor', 0, unary(Math.floor));
  msvcrt.register('atan2', 0, binary(Math.atan2));
  msvcrt.register('pow',   0, binary(Math.pow));
  msvcrt.register('fmod',  0, binary((x, y) => x - Math.trunc(x / y) * y));
  msvcrt.register('hypot', 0, binary(Math.hypot));
  msvcrt.register('_hypot', 0, binary(Math.hypot));
  msvcrt.register('ldexp', 0, () => {
    const x = readDoubleArg(0);
    const n = emu.readArg(2) | 0;
    pushResult(x * Math.pow(2, n));
    return 0;
  });

  // int *_errno(void) — returns pointer to thread-local errno
  const errnoVar = emu.allocHeap(4);
  emu.memory.writeU32(errnoVar, 0);
  msvcrt.register('_errno', 0, () => errnoVar);

  // void _fpreset(void) — reset FPU state (no-op; FPU handled by emulator)
  msvcrt.register('_fpreset', 0, () => 0);

  // int _isnan(double x) — return non-zero if x is NaN
  msvcrt.register('_isnan', 0, () => {
    const lo = emu.readArg(0);
    const hi = emu.readArg(1);
    const buf = new DataView(new ArrayBuffer(8));
    buf.setUint32(0, lo, true);
    buf.setUint32(4, hi, true);
    return Number.isNaN(buf.getFloat64(0, true)) ? 1 : 0;
  });


  // void _assert(const char *expr, const char *file, unsigned line) — cdecl, [[noreturn]]
  msvcrt.register('_assert', 0, () => {
    const expr = emu.memory.readCString(emu.readArg(0));
    const file = emu.memory.readCString(emu.readArg(1));
    const line = emu.readArg(2);
    console.error(`[MSVCRT _assert] ${file}:${line} — assertion failed: ${expr}`);
    return 0;
  });

  msvcrt.register('_initterm', 0, () => {
    const start = emu.readArg(0);
    const end = emu.readArg(1);
    // Call function pointers between start and end (synchronous)
    for (let ptr = start; ptr < end; ptr += 4) {
      const func = emu.memory.readU32(ptr);
      if (func !== 0) {
        emu.callNative(func);
      }
    }
    return 0;
  });

  msvcrt.register('_initterm_e', 0, () => {
    const start = emu.readArg(0);
    const end = emu.readArg(1);
    for (let ptr = start; ptr < end; ptr += 4) {
      const func = emu.memory.readU32(ptr);
      if (func !== 0) {
        emu.callNative(func);
      }
    }
    return 0;
  });

  // CRT basic stubs
  // __p__commode / __p__fmode return pointers to global int variables
  const commodeVar = emu.allocHeap(4);
  emu.memory.writeU32(commodeVar, 0);
  msvcrt.register('__p__commode', 0, () => commodeVar);
  msvcrt.register('_commode', 0, () => commodeVar);
  const fmodeVar = emu.allocHeap(4);
  emu.memory.writeU32(fmodeVar, 0);
  emu.crtData.set('_fmode', fmodeVar);
  msvcrt.register('__p__fmode', 0, () => fmodeVar);
  msvcrt.register('_fmode', 0, () => fmodeVar);
  // __p___argc / __p___argv return pointers to argc/argv globals
  const argcVar = emu.allocHeap(4);
  emu.memory.writeU32(argcVar, 1); // argc = 1
  msvcrt.register('__p___argc', 0, () => argcVar);
  const argvPtr = emu.allocHeap(8);
  const argvStr = emu.allocHeap(16);
  emu.memory.writeCString(argvStr, emu.exeName);
  emu.memory.writeU32(argvPtr, argvStr);
  emu.memory.writeU32(argvPtr + 4, 0);
  msvcrt.register('__p___argv', 0, () => argvPtr);

  // __p__acmdln — returns pointer to char* _acmdln (the command line string pointer)
  // Must include program name prefix, matching GetCommandLineA behavior
  const acmdlnVar = emu.allocHeap(4);
  const cmdArgs = emu.commandLine || '';
  const exeName = emu.exeName;
  const cmdStr = cmdArgs ? `${exeName} ${cmdArgs}` : exeName;
  const cmdLineAddr = emu.allocHeap(ansiLength(cmdStr) + 1);
  emu.memory.writeCString(cmdLineAddr, cmdStr);
  emu.memory.writeU32(acmdlnVar, cmdLineAddr);
  msvcrt.register('__p__acmdln', 0, () => acmdlnVar);

  // _beginthreadex — stub that returns a pseudo-handle (thread not actually created)
  msvcrt.register('_beginthreadex', 0, () => 0xBEEF0001);

  msvcrt.register('__set_app_type', 0, () => 0);
  msvcrt.register('_set_app_type', 0, () => 0);
  msvcrt.register('_set_fmode', 0, () => 0);
  msvcrt.register('__setusermatherr', 0, () => 0);
  msvcrt.register('_adjust_fdiv', 0, () => 0);
  msvcrt.register('_controlfp', 0, () => 0);
  msvcrt.register('_controlfp_s', 0, () => {
    const pCurrent = emu.readArg(0);
    if (pCurrent) emu.memory.writeU32(pCurrent, 0);
    return 0; // success
  });
  msvcrt.register('_except_handler3', 0, () => 1); // ExceptionContinueSearch
  msvcrt.register('_c_exit', 0, () => { emu.crtFlush?.(); emu.exitedNormally = true; emu.halted = true; return 0; });
  msvcrt.register('_cexit', 0, () => { emu.crtFlush?.(); emu.exitedNormally = true; emu.halted = true; return 0; });
  msvcrt.register('_exit', 0, () => { emu.exitedNormally = true; emu.halted = true; return 0; });
  msvcrt.register('exit', 0, () => { emu.crtFlush?.(); emu.exitedNormally = true; emu.halted = true; return 0; });
  msvcrt.register('_amsg_exit', 0, () => { emu.crtFlush?.(); emu.exitedNormally = true; emu.halted = true; return 0; });
  // _acmdln is a data import (pointer to command line) — handled as thunk in emulator
  msvcrt.register('_acmdln', 0, () => {
    const cmdStr = emu.commandLine || '';
    const ptr = emu.allocHeap(cmdStr.length + 1);
    emu.memory.writeCString(ptr, cmdStr);
    return ptr;
  });

  // Parse command line into argv tokens
  function parseCmdArgs(): string[] {
    const cmd = emu.commandLine || '';
    const args = [emu.exeName];
    // Simple split on spaces (good enough for /s, /c, etc.)
    const parts = cmd.trim().split(/\s+/);
    for (const p of parts) { if (p) args.push(p); }
    return args;
  }

  msvcrt.register('__getmainargs', 0, () => {
    const argcPtr = emu.readArg(0);
    const argvPtr = emu.readArg(1);
    const envPtr = emu.readArg(2);
    const args = parseCmdArgs();
    emu.memory.writeU32(argcPtr, args.length);
    const argvArr = emu.allocHeap((args.length + 1) * 4);
    for (let i = 0; i < args.length; i++) {
      const s = emu.allocHeap(args[i].length + 1);
      emu.memory.writeCString(s, args[i]);
      emu.memory.writeU32(argvArr + i * 4, s);
    }
    emu.memory.writeU32(argvArr + args.length * 4, 0);
    emu.memory.writeU32(argvPtr, argvArr);
    const envArr = emu.allocHeap(4);
    emu.memory.writeU32(envArr, 0);
    emu.memory.writeU32(envPtr, envArr);
    return 0;
  });
  msvcrt.register('__wgetmainargs', 0, () => {
    const argcPtr = emu.readArg(0);
    const argvPtr = emu.readArg(1);
    const envPtr = emu.readArg(2);
    const args = parseCmdArgs();
    if (argcPtr) emu.memory.writeU32(argcPtr, args.length);
    const argvArr = emu.allocHeap((args.length + 1) * 4);
    for (let i = 0; i < args.length; i++) {
      const s = emu.allocHeap((args[i].length + 1) * 2);
      emu.memory.writeUTF16String(s, args[i]);
      emu.memory.writeU32(argvArr + i * 4, s);
    }
    emu.memory.writeU32(argvArr + args.length * 4, 0);
    if (argvPtr) emu.memory.writeU32(argvPtr, argvArr);
    if (envPtr) {
      const envArr = emu.allocHeap(4);
      emu.memory.writeU32(envArr, 0);
      emu.memory.writeU32(envPtr, envArr);
    }
    return 0;
  });
  msvcrt.register('_configthreadlocale', 0, () => 0);
  msvcrt.register('__lconv_init', 0, () => 0);
  msvcrt.register('_XcptFilter', 0, () => 0);
  msvcrt.register('__crtSetUnhandledExceptionFilter', 0, () => 0);
  msvcrt.register('__crtUnhandledException', 0, () => 0);
  msvcrt.register('__crtTerminateProcess', 0, () => { emu.exitedNormally = true; emu.halted = true; return 0; });
  msvcrt.register('_crt_debugger_hook', 0, () => 0);
  msvcrt.register('_except_handler4_common', 0, () => 1); // ExceptionContinueSearch
  msvcrt.register('_invoke_watson', 0, () => { emu.exitedNormally = true; emu.halted = true; return 0; });
  msvcrt.register('_lock', 0, () => 0);
  msvcrt.register('_unlock', 0, () => 0);
  msvcrt.register('?terminate@@YAXXZ', 0, () => { emu.exitedNormally = true; emu.halted = true; return 0; });
  msvcrt.register('_ioinit', 0, () => 0);
  let msvcrtRandSeed = 1;
  msvcrt.register('srand', 0, () => {
    msvcrtRandSeed = emu.readArg(0) >>> 0;
    return 0;
  });
  msvcrt.register('rand', 0, () => {
    msvcrtRandSeed = (Math.imul(msvcrtRandSeed, 214013) + 2531011) >>> 0;
    return (msvcrtRandSeed >>> 16) & 0x7fff;
  });
  msvcrt.register('time', 0, () => {
    const ptr = emu.readArg(0);
    const t = (Date.now() / 1000) | 0;
    if (ptr) emu.memory.writeU32(ptr, t);
    return t;
  });
  msvcrt.register('_time64', 0, () => {
    const ptr = emu.readArg(0);
    const t = (Date.now() / 1000) | 0;
    if (ptr) {
      emu.memory.writeU32(ptr, t);
      emu.memory.writeU32(ptr + 4, 0); // high 32 bits
    }
    return t;
  });
  msvcrt.register('malloc', 0, () => {
    const size = emu.readArg(0);
    // Use the same heap allocation
    return emu.allocHeap(size);
  });
  msvcrt.register('free', 0, () => 0);
  msvcrt.register('calloc', 0, () => {
    const num = emu.readArg(0);
    const size = emu.readArg(1);
    return emu.allocHeap(num * size);
  });
  msvcrt.register('_calloc_crt', 0, () => {
    const num = emu.readArg(0);
    const size = emu.readArg(1);
    return emu.allocHeap(num * size);
  });
  msvcrt.register('realloc', 0, () => {
    const ptr = emu.readArg(0);
    const size = emu.readArg(1);
    return emu.reallocHeap(ptr, size);
  });
  msvcrt.register('memset', 0, () => {
    const dst = emu.readArg(0);
    const val = emu.readArg(1) & 0xFF;
    const count = emu.readArg(2);
    for (let i = 0; i < count; i++) emu.memory.writeU8(dst + i, val);
    return dst;
  });
  msvcrt.register('memcpy', 0, () => {
    const dst = emu.readArg(0);
    const src = emu.readArg(1);
    const count = emu.readArg(2);
    for (let i = 0; i < count; i++) emu.memory.writeU8(dst + i, emu.memory.readU8(src + i));
    return dst;
  });
  msvcrt.register('memmove', 0, () => {
    const dst = emu.readArg(0);
    const src = emu.readArg(1);
    const count = emu.readArg(2);
    const tmp = emu.memory.slice(src, count);
    emu.memory.copyFrom(dst, tmp);
    return dst;
  });
  msvcrt.register('memcmp', 0, () => {
    const s1 = emu.readArg(0);
    const s2 = emu.readArg(1);
    const count = emu.readArg(2);
    for (let i = 0; i < count; i++) {
      const a = emu.memory.readU8(s1 + i);
      const b = emu.memory.readU8(s2 + i);
      if (a !== b) return a < b ? -1 : 1;
    }
    return 0;
  });
  msvcrt.register('strlen', 0, () => {
    const ptr = emu.readArg(0);
    let len = 0;
    while (emu.memory.readU8(ptr + len) !== 0) len++;
    return len;
  });
  msvcrt.register('strcpy', 0, () => {
    const dst = emu.readArg(0);
    const src = emu.readArg(1);
    let i = 0;
    while (true) {
      const ch = emu.memory.readU8(src + i);
      emu.memory.writeU8(dst + i, ch);
      if (ch === 0) break;
      i++;
    }
    return dst;
  });
  msvcrt.register('_stricmp', 0, () => {
    const s1 = emu.memory.readCString(emu.readArg(0)).toLowerCase();
    const s2 = emu.memory.readCString(emu.readArg(1)).toLowerCase();
    return s1 < s2 ? -1 : s1 > s2 ? 1 : 0;
  });

  msvcrt.register('strstr', 0, () => {
    const haystack = emu.readArg(0);
    const needle = emu.readArg(1);
    const hs = emu.memory.readCString(haystack);
    const ns = emu.memory.readCString(needle);
    const idx = hs.indexOf(ns);
    return idx >= 0 ? haystack + idx : 0;
  });

  // MSVCRT wide string functions
  msvcrt.register('wcslen', 0, () => {
    let ptr = emu.readArg(0);
    let len = 0;
    while (emu.memory.readU16(ptr) !== 0) { ptr += 2; len++; }
    return len;
  });
  msvcrt.register('wcschr', 0, () => {
    let ptr = emu.readArg(0);
    const ch = emu.readArg(1) & 0xFFFF;
    while (true) {
      const c = emu.memory.readU16(ptr);
      if (c === ch) return ptr;
      if (c === 0) return 0;
      ptr += 2;
    }
  });
  msvcrt.register('_wcsrev', 0, () => {
    const ptr = emu.readArg(0);
    // Find length
    let len = 0;
    while (emu.memory.readU16(ptr + len * 2) !== 0) len++;
    // Reverse in place
    for (let i = 0; i < len >> 1; i++) {
      const a = emu.memory.readU16(ptr + i * 2);
      const b = emu.memory.readU16(ptr + (len - 1 - i) * 2);
      emu.memory.writeU16(ptr + i * 2, b);
      emu.memory.writeU16(ptr + (len - 1 - i) * 2, a);
    }
    return ptr;
  });
  msvcrt.register('toupper', 0, () => {
    const ch = emu.readArg(0) & 0xFF;
    return (ch >= 0x61 && ch <= 0x7A) ? ch - 0x20 : ch;
  });

  // MSVCRT C++ support
  msvcrt.register('_EH_prolog', 0, () => {
    // _EH_prolog: sets up MSVC C++ exception handling frame
    // At entry: EAX = handler function pointer, stack = [retAddr, ...]
    // After: stack = [prev_seh, handler, -1, saved_ebp, ...], EBP = &saved_ebp, fs:[0] = ESP
    const esp = emu.cpu.reg[4] >>> 0;
    const retAddr = emu.memory.readU32(esp);
    const handler = emu.cpu.reg[0]; // EAX = handler
    const savedEBP = emu.cpu.reg[5]; // current EBP
    const prevSEH = emu.memory.readU32(emu.cpu.fsBase); // fs:[0]

    // Overwrite return address slot with saved EBP
    emu.memory.writeU32(esp, savedEBP);
    // Set EBP to point to saved EBP location
    emu.cpu.reg[5] = esp;

    // Push trylevel, handler, prev SEH frame below saved EBP
    const newEsp = (esp - 12) >>> 0;
    emu.memory.writeU32(newEsp + 8, 0xFFFFFFFF); // trylevel = -1
    emu.memory.writeU32(newEsp + 4, handler);     // handler
    emu.memory.writeU32(newEsp, prevSEH);         // prev SEH frame

    // Update ESP
    emu.cpu.reg[4] = newEsp;

    // Register new SEH frame: fs:[0] = ESP
    emu.memory.writeU32(emu.cpu.fsBase, newEsp);

    // Return to caller
    emu.cpu.eip = retAddr;
    return undefined;
  });
  // __CxxFrameHandler — MSVC x86 C++ exception frame handler (FH3 layout).
  // Invoked via the function's __ehhandler stub which sets EAX = FuncInfo and
  // jumps here. Stack: [ret][pExcRec][pRegNode][pCtx][pDispCtx].
  //
  // VC6 EH frame layout (matches _EH_prolog above):
  //   regNode = EBP-0x0C:  [+0]=prev  [+4]=handler  [+8]=state(trylevel)
  //   establisher EBP = regNode + 0x0C
  //   saved ESP for catch continuation = [regNode-4] (EBP-0x10)
  const EXCEPTION_CONTINUE_SEARCH = 1;
  const STATUS_MSVC_CPP_EXCEPTION = 0xE06D7363;
  const EH_UNWINDING = 0x2;
  const MSVC_EH_MAGIC = 0x19930520;
  const HT_BYREF = 0x8;

  msvcrt.register('__CxxFrameHandler', 0, () => {
    const excRec = emu.readArg(0);
    const regNode = emu.readArg(1);
    const funcInfo = emu.cpu.reg[0] >>> 0; // EAX set by the __ehhandler stub

    const excCode = emu.memory.readU32(excRec) >>> 0;
    const excFlags = emu.memory.readU32(excRec + 4);
    if (excCode !== STATUS_MSVC_CPP_EXCEPTION) return EXCEPTION_CONTINUE_SEARCH;
    if (excFlags & EH_UNWINDING) return EXCEPTION_CONTINUE_SEARCH;
    if (!funcInfo || emu.memory.readU32(funcInfo) !== MSVC_EH_MAGIC) return EXCEPTION_CONTINUE_SEARCH;

    const pExcObj = emu.memory.readU32(excRec + 0x18);
    const pThrowInfo = emu.memory.readU32(excRec + 0x1C);

    const curState = emu.memory.readI32(regNode + 8);
    const nTryBlocks = emu.memory.readU32(funcInfo + 0x0C);
    const pTryBlockMap = emu.memory.readU32(funcInfo + 0x10);
    if (!nTryBlocks || !pTryBlockMap) return EXCEPTION_CONTINUE_SEARCH;

    // Find the innermost try block containing the current state
    // TryBlockMapEntry: { tryLow, tryHigh, catchHigh, nCatches, pHandlerArray } (20 bytes)
    let tb = -1;
    for (let i = 0; i < nTryBlocks; i++) {
      const e = pTryBlockMap + i * 20;
      const tryLow = emu.memory.readI32(e);
      const tryHigh = emu.memory.readI32(e + 4);
      if (curState >= tryLow && curState <= tryHigh) tb = e;
    }
    if (tb < 0) return EXCEPTION_CONTINUE_SEARCH;

    const tryHigh = emu.memory.readI32(tb + 4);
    const nCatches = emu.memory.readU32(tb + 12);
    const pHandlerArray = emu.memory.readU32(tb + 16);
    if (!nCatches || !pHandlerArray) return EXCEPTION_CONTINUE_SEARCH;

    // Use the first catch handler. Full type matching against the throw's
    // CatchableTypeArray is not implemented — single-catch try blocks
    // (the overwhelmingly common case) behave identically.
    // HandlerType: { adjectives, pType, dispCatchObj, addressOfHandler } (16 bytes)
    const adjectives = emu.memory.readU32(pHandlerArray);
    const dispCatchObj = emu.memory.readI32(pHandlerArray + 8);
    const catchFunclet = emu.memory.readU32(pHandlerArray + 12);

    const establisherEBP = (regNode + 0x0C) >>> 0;
    console.log(`[SEH] __CxxFrameHandler: catch in frame ebp=0x${establisherEBP.toString(16)} state=${curState} funclet=0x${catchFunclet.toString(16)}`);

    // Global unwind: cut the SEH chain down to this frame.
    // (Intermediate handlers are not called with EH_UNWINDING — their local
    // destructors are skipped, an accepted simplification.)
    emu.memory.writeU32(emu.cpu.fsBase, regNode);

    // Copy the exception object into the catch variable slot
    if (dispCatchObj && pExcObj) {
      if (adjectives & HT_BYREF) {
        emu.memory.writeU32((establisherEBP + dispCatchObj) >>> 0, pExcObj);
      } else {
        let size = 4;
        if (pThrowInfo) {
          const cta = emu.memory.readU32(pThrowInfo + 0x0C);
          if (cta && emu.memory.readU32(cta) > 0) {
            const ct = emu.memory.readU32(cta + 4);
            if (ct) size = emu.memory.readU32(ct + 0x14) || 4;
          }
        }
        for (let i = 0; i < size; i++) {
          emu.memory.writeU8((establisherEBP + dispCatchObj + i) >>> 0, emu.memory.readU8((pExcObj + i) >>> 0));
        }
      }
    }

    // Mark the frame as inside the catch
    emu.memory.writeI32(regNode + 8, tryHigh + 1);

    // Call the catch funclet with the establisher's EBP; it returns the
    // continuation address in EAX.
    const savedEBP = emu.cpu.reg[5];
    emu.cpu.reg[5] = establisherEBP;
    const continuation = emu.callCallback(catchFunclet, []);
    if (continuation === undefined || continuation === 0) {
      emu.cpu.reg[5] = savedEBP;
      console.warn(`[SEH] __CxxFrameHandler: catch funclet returned no continuation`);
      return EXCEPTION_CONTINUE_SEARCH;
    }

    // Resume at the continuation with the frame's saved ESP ([regNode-4])
    const savedESP = emu.memory.readU32((regNode - 4) >>> 0);
    emu.cpu.reg[4] = savedESP;
    emu.cpu.reg[5] = establisherEBP;
    emu.cpu.eip = continuation >>> 0;
    emu._sehState = null;
    console.log(`[SEH] __CxxFrameHandler: resuming at 0x${(continuation >>> 0).toString(16)} esp=0x${savedESP.toString(16)}`);
    return undefined; // EIP/ESP set directly
  });

  // _CxxThrowException(pExceptionObject, pThrowInfo) — raise an SEH exception
  // with the MSVC C++ code so __CxxFrameHandler frames can catch it.
  msvcrt.register('_CxxThrowException', 0, () => {
    const pExcObj = emu.readArg(0);
    const pThrowInfo = emu.readArg(1);
    console.log(`[SEH] _CxxThrowException obj=0x${pExcObj.toString(16)} throwInfo=0x${pThrowInfo.toString(16)}`);
    // Pop our cdecl return address; the throw never returns
    const retAddr = emu.memory.readU32(emu.cpu.reg[4] >>> 0);
    emu.cpu.reg[4] = (emu.cpu.reg[4] + 4) | 0;
    const EXCEPTION_NONCONTINUABLE = 0x1;
    return raiseSehException(emu, STATUS_MSVC_CPP_EXCEPTION, EXCEPTION_NONCONTINUABLE,
      [MSVC_EH_MAGIC, pExcObj, pThrowInfo], retAddr);
  });
  // operator delete(void*)
  msvcrt.register('??3@YAXPAX@Z', 0, () => {
    // free(ptr) — no-op in our allocator
    return 0;
  });
  // type_info::~type_info()
  msvcrt.register('??1type_info@@UAE@XZ', 0, () => 0);

  // operator new(size_t)
  msvcrt.register('??2@YAPAXI@Z', 0, () => {
    const size = emu.readArg(0);
    return emu.allocHeap(size || 1);
  });

  // __p___initenv — returns pointer to _environ
  const initenvVar = emu.allocHeap(4);
  emu.memory.writeU32(initenvVar, 0);
  msvcrt.register('__p___initenv', 0, () => initenvVar);
  msvcrt.register('__initenv', 0, () => initenvVar);

  // __p__environ — returns pointer to environ (environment variables)
  const environVar = emu.allocHeap(4);
  const environAddr = emu.allocHeap(4); // Array of environment strings
  emu.memory.writeU32(environAddr, 0); // Empty environment
  emu.memory.writeU32(environVar, environAddr);
  msvcrt.register('__p__environ', 0, () => environVar);

  // getenv — look up environment variable from shared emu.envVars, return pointer to value or NULL
  const getenvCache = new Map<string, number>();
  msvcrt.register('getenv', 0, () => {
    const namePtr = emu.readArg(0);
    if (!namePtr) return 0;
    const name = emu.memory.readCString(namePtr).toUpperCase();
    if (getenvCache.has(name)) return getenvCache.get(name)!;
    const val = emu.envVars.get(name);
    if (val === undefined) return 0;
    const ptr = emu.allocHeap(val.length + 1);
    emu.memory.writeCString(ptr, val);
    getenvCache.set(name, ptr);
    return ptr;
  });

  // _ftime — fills struct _timeb
  msvcrt.register('_ftime', 0, () => {
    const ptr = emu.readArg(0);
    const now = Date.now();
    const secs = (now / 1000) | 0;
    const ms = now % 1000;
    if (ptr) {
      emu.memory.writeU32(ptr, secs);      // time
      emu.memory.writeU16(ptr + 4, ms);    // millitm
      emu.memory.writeU16(ptr + 6, 0);     // timezone
      emu.memory.writeU16(ptr + 8, 0);     // dstflag
    }
    return 0;
  });

  // sprintf — cdecl varargs: sprintf(buf, fmt, ...)
  msvcrt.register('sprintf', 0, () => {
    const bufPtr = emu.readArg(0);
    const fmtPtr = emu.readArg(1);
    const fmt = emu.memory.readCString(fmtPtr);
    const result = formatString(fmt, stackArgReader(i => emu.readArg(i), 2), emu.memory, false);
    return emu.memory.writeCString(bufPtr, result);
  });

  // swprintf — cdecl varargs: swprintf(buf, fmt, ...) — wide version of sprintf
  msvcrt.register('swprintf', 0, () => {
    const bufPtr = emu.readArg(0);
    const fmtPtr = emu.readArg(1);
    const fmt = emu.memory.readUTF16String(fmtPtr);
    const result = formatString(fmt, stackArgReader(i => emu.readArg(i), 2), emu.memory, true);
    for (let j = 0; j < result.length; j++) emu.memory.writeU16(bufPtr + j * 2, result.charCodeAt(j));
    emu.memory.writeU16(bufPtr + result.length * 2, 0);
    return result.length;
  });

  // _ftol — float to long conversion. The real CRT helper does `fistp`, which
  // CONSUMES (pops) ST(0). We must pop too, or the FPU TOP pointer drifts and
  // eventually overflows the 8-slot stack (→ x87 indefinite NaN). Read ST(0)
  // through the backend's real FPU, not the zero-filled adapter view.
  const readST0 = (): number => emu.cpu.fpuReadST0();
  msvcrt.register('_ftol', 0, () => {
    const val = readST0();
    emu.cpu.fpuDoPop();
    return Number.isFinite(val) ? (Math.trunc(val) | 0) : 0;
  });
  msvcrt.register('_ftol2', 0, () => {
    const val = readST0();
    emu.cpu.fpuDoPop();
    return Number.isFinite(val) ? (Math.trunc(val) | 0) : 0;
  });

  // _libm_sse2_* — MSVC internal math helpers using the SSE2 calling convention:
  // the (double) argument arrives in XMM0 (second arg, for pow/atan2, in XMM1)
  // and the result is returned in XMM0. Must read/write the REAL XMM register,
  // not the zero-filled adapter view (which leaves v86's XMM0 = the input,
  // making every call behave as identity).
  const readXmm = (reg: number): number => emu.cpu.readXmmF64(reg);
  const writeXmm = (reg: number, v: number): void => emu.cpu.writeXmmF64(reg, v);
  const sse2Unary = (fn: (x: number) => number) => () => { writeXmm(0, fn(readXmm(0))); return 0; };
  const sse2Binary = (fn: (x: number, y: number) => number) => () => { writeXmm(0, fn(readXmm(0), readXmm(1))); return 0; };
  msvcrt.register('_libm_sse2_cos_precise', 0, sse2Unary(Math.cos));
  msvcrt.register('_libm_sse2_sin_precise', 0, sse2Unary(Math.sin));
  msvcrt.register('_libm_sse2_tan_precise', 0, sse2Unary(Math.tan));
  msvcrt.register('_libm_sse2_acos_precise', 0, sse2Unary(Math.acos));
  msvcrt.register('_libm_sse2_asin_precise', 0, sse2Unary(Math.asin));
  msvcrt.register('_libm_sse2_atan_precise', 0, sse2Unary(Math.atan));
  msvcrt.register('_libm_sse2_exp_precise', 0, sse2Unary(Math.exp));
  msvcrt.register('_libm_sse2_log_precise', 0, sse2Unary(Math.log));
  msvcrt.register('_libm_sse2_log10_precise', 0, sse2Unary(Math.log10));
  msvcrt.register('_libm_sse2_sqrt_precise', 0, sse2Unary(Math.sqrt));
  msvcrt.register('_libm_sse2_pow_precise', 0, sse2Binary(Math.pow));
  msvcrt.register('_libm_sse2_atan2_precise', 0, sse2Binary(Math.atan2));

  // strcmp
  msvcrt.register('strcmp', 0, () => {
    const s1 = emu.memory.readCString(emu.readArg(0));
    const s2 = emu.memory.readCString(emu.readArg(1));
    return s1 < s2 ? -1 : s1 > s2 ? 1 : 0;
  });

  // wcsrchr — find last occurrence of wchar in wide string
  msvcrt.register('wcsrchr', 0, () => {
    const str = emu.readArg(0);
    const ch = emu.readArg(1) & 0xFFFF;
    let last = 0;
    let ptr = str;
    while (true) {
      const c = emu.memory.readU16(ptr);
      if (c === ch) last = ptr;
      if (c === 0) break;
      ptr += 2;
    }
    return last;
  });

  // wcsspn — length of initial segment matching chars in accept set
  msvcrt.register('wcsspn', 0, () => {
    const strPtr = emu.readArg(0);
    const acceptPtr = emu.readArg(1);
    // Build accept set
    const accept = new Set<number>();
    for (let p = acceptPtr; ; p += 2) {
      const c = emu.memory.readU16(p);
      if (c === 0) break;
      accept.add(c);
    }
    let count = 0;
    for (let p = strPtr; ; p += 2) {
      const c = emu.memory.readU16(p);
      if (c === 0 || !accept.has(c)) break;
      count++;
    }
    return count;
  });

  // wcscspn — length of initial segment NOT matching any char in reject set
  msvcrt.register('wcscspn', 0, () => {
    const strPtr = emu.readArg(0);
    const rejectPtr = emu.readArg(1);
    const reject = new Set<number>();
    for (let p = rejectPtr; ; p += 2) {
      const c = emu.memory.readU16(p);
      if (c === 0) break;
      reject.add(c);
    }
    let count = 0;
    for (let p = strPtr; ; p += 2) {
      const c = emu.memory.readU16(p);
      if (c === 0 || reject.has(c)) break;
      count++;
    }
    return count;
  });

  // _wcsupr — convert wide string to uppercase in-place
  msvcrt.register('_wcsupr', 0, () => {
    const strPtr = emu.readArg(0);
    for (let p = strPtr; ; p += 2) {
      const c = emu.memory.readU16(p);
      if (c === 0) break;
      if (c >= 0x61 && c <= 0x7A) emu.memory.writeU16(p, c - 0x20);
    }
    return strPtr;
  });

  // _wcsdup — duplicate wide string
  msvcrt.register('_wcsdup', 0, () => {
    const src = emu.readArg(0);
    if (!src) return 0;
    let len = 0;
    while (emu.memory.readU16(src + len * 2) !== 0) len++;
    const dst = emu.allocHeap((len + 1) * 2);
    for (let i = 0; i <= len; i++) {
      emu.memory.writeU16(dst + i * 2, emu.memory.readU16(src + i * 2));
    }
    return dst;
  });

  // _onexit / __dllonexit — register exit callback (no-op, return the function pointer)
  msvcrt.register('_onexit', 0, () => {
    return emu.readArg(0); // return the function pointer to indicate success
  });
  msvcrt.register('__dllonexit', 0, () => {
    return emu.readArg(0); // return the function pointer to indicate success
  });

  msvcrt.register('_msize', 0, () => {
    const ptr = emu.readArg(0);
    return emu.heapSize(ptr) || 0;
  });

  msvcrt.register('printf', 0, () => {
    const fmtPtr = emu.readArg(0);
    const fmt = emu.memory.readCString(fmtPtr);
    const result = formatString(fmt, stackArgReader(i => emu.readArg(i), 1), emu.memory, false);
    if (emu.isConsole) {
      for (let j = 0; j < result.length; j++) emu.consoleWriteChar(result.charCodeAt(j));
      emu.onConsoleOutput?.();
    }
    return result.length;
  });

  // Helper: read a line from stdin into a JS string, then run a callback.
  // onLine returns the integer value scanf/fgets should return.
  // Used by scanf / fscanf(stdin, ...) / gets / fgets(stdin, ...).
  const readStdinLine = (onLine: (line: string) => number): undefined => {
    const tmpBuf = emu.allocHeap(1024);
    emu._pendingReadConsole = { bufPtr: tmpBuf, nCharsToRead: 512, charsReadPtr: 0 };
    emu._lineEditBuffer = [];
    emu._lineEditCursor = 0;
    emu._lineEditStartX = emu.consoleCursorX;
    emu._lineEditStartY = emu.consoleCursorY;
    emu._commandHistoryIndex = emu._commandHistory.length;
    const stackBytes = emu._currentThunkStackBytes;
    emu.waitingForMessage = true;
    emu._consoleInputResume = {
      stackBytes,
      completer: (_emu, _retVal, sb) => {
        const line = emu.memory.readUTF16String(tmpBuf);
        const retVal = onLine(line);
        emuCompleteThunk(emu, retVal, sb);
      },
    };
    return undefined;
  };

  // scanf(fmt, ...) — read from stdin, parse with fmt, write to pointer args
  msvcrt.register('scanf', 0, () => {
    const fmtPtr = emu.readArg(0);
    const fmt = emu.memory.readCString(fmtPtr);
    // Snapshot arg pointers now (before suspend) — cdecl, args start at index 1
    const argPtrs: number[] = [];
    for (let i = 1; i < 32; i++) argPtrs.push(emu.readArg(i));
    return readStdinLine(line => scanString(line, fmt, i => argPtrs[i], 0, emu.memory, false));
  });

  msvcrt.register('abort', 0, () => {
    // abort() — terminate the program abnormally
    emu.halted = true;
    emu.exitedNormally = false;
    return 0;
  });

  // atexit(void (*func)(void)) — register exit handler
  // We don't actually call them, just return 0 (success)
  msvcrt.register('atexit', 0, () => 0);
  msvcrt.register('_crt_atexit', 0, () => 0);
  msvcrt.register('_configure_narrow_argv', 0, () => 0);
  msvcrt.register('_configure_wide_argv', 0, () => 0);
  msvcrt.register('_initialize_narrow_environment', 0, () => 0);
  msvcrt.register('_initialize_wide_environment', 0, () => 0);
  msvcrt.register('_initialize_onexit_table', 0, () => 0);
  msvcrt.register('_register_onexit_function', 0, () => 0);
  msvcrt.register('_set_new_mode', 0, () => 0); // returns previous mode
  msvcrt.register('_get_initial_narrow_environment', 0, () => {
    // Returns char** environ — allocate a NULL-terminated array
    const ptr = emu.allocHeap(4);
    emu.memory.writeU32(ptr, 0); // empty environ: just a NULL pointer
    return ptr;
  });
  msvcrt.register('_get_initial_wide_environment', 0, () => {
    const ptr = emu.allocHeap(4);
    emu.memory.writeU32(ptr, 0);
    return ptr;
  });

  // puts(const char* str) — write string + newline to stdout
  msvcrt.register('puts', 0, () => {
    const strPtr = emu.readArg(0);
    if (!strPtr) return 1;

    const str = emu.memory.readCString(strPtr);
    const writeFileAPI = emu.apiDefs.get('KERNEL32.DLL:WriteFile');

    if (writeFileAPI && writeFileAPI.handler) {
      const STD_OUTPUT_HANDLE = 0xFFFFFFF5;
      // Allocate buffer for string + newline
      const bufLen = ansiLength(str) + 1;
      const buf = emu.allocHeap(bufLen + 1);
      emu.memory.writeCString(buf, `${str}\n`); // newline

      // Call WriteFile(STD_OUTPUT_HANDLE, buf, bufLen, NULL, NULL)
      const savedEsp = emu.cpu.reg[4]; // reg[4] = ESP
      emu.cpu.reg[4] = (emu.cpu.reg[4] - 24) >>> 0; // Make room for return address + 5 args
      emu.memory.writeU32(emu.cpu.reg[4] + 0, 0);                   // dummy return address
      emu.memory.writeU32(emu.cpu.reg[4] + 4, STD_OUTPUT_HANDLE);   // arg0
      emu.memory.writeU32(emu.cpu.reg[4] + 8, buf);                 // arg1
      emu.memory.writeU32(emu.cpu.reg[4] + 12, bufLen);             // arg2
      emu.memory.writeU32(emu.cpu.reg[4] + 16, 0);                  // arg3
      emu.memory.writeU32(emu.cpu.reg[4] + 20, 0);                  // arg4

      writeFileAPI.handler(emu);
      emu.cpu.reg[4] = savedEsp;
      return 1;
    }

    return 1;
  });

  msvcrt.register('putchar', 0, () => {
    // putchar(int ch) — write character to stdout
    const ch = emu.readArg(0) & 0xFF;
    const writeFileAPI = emu.apiDefs.get('KERNEL32.DLL:WriteFile');

    if (writeFileAPI && writeFileAPI.handler) {
      const STD_OUTPUT_HANDLE = 0xFFFFFFF5;
      const buf = emu.allocHeap(1);
      emu.memory.writeU8(buf, ch);

      const savedEsp = emu.cpu.reg[4]; // reg[4] = ESP
      emu.cpu.reg[4] = (emu.cpu.reg[4] - 24) >>> 0;
      emu.memory.writeU32(emu.cpu.reg[4] + 0, 0);                   // dummy return address
      emu.memory.writeU32(emu.cpu.reg[4] + 4, STD_OUTPUT_HANDLE);   // arg0
      emu.memory.writeU32(emu.cpu.reg[4] + 8, buf);                 // arg1
      emu.memory.writeU32(emu.cpu.reg[4] + 12, 1);                  // arg2
      emu.memory.writeU32(emu.cpu.reg[4] + 16, 0);                  // arg3
      emu.memory.writeU32(emu.cpu.reg[4] + 20, 0);                  // arg4

      writeFileAPI.handler(emu);
      emu.cpu.reg[4] = savedEsp;
      return ch;
    }

    return ch;
  });

  msvcrt.register('_getch', 0, () => {
    if (emu.consoleInputBuffer.length > 0) {
      return emu.consoleInputBuffer.shift()!.char;
    }
    // Block until a key is pressed
    emu._pendingGetch = true;
    const stackBytes = emu._currentThunkStackBytes;
    emu.waitingForMessage = true;
    emu._consoleInputResume = { stackBytes, completer: emuCompleteThunk };
    return undefined;
  });

  msvcrt.register('_purecall', 0, () => 0);

  msvcrt.register('atol', 0, () => {
    const str = emu.memory.readCString(emu.readArg(0));
    return parseInt(str, 10) || 0;
  });

  msvcrt.register('_wtol', 0, () => {
    const str = emu.memory.readUTF16String(emu.readArg(0));
    return parseInt(str, 10) || 0;
  });

  msvcrt.register('_wtoi', 0, () => {
    const str = emu.memory.readUTF16String(emu.readArg(0));
    return parseInt(str, 10) || 0;
  });

  msvcrt.register('_itow', 0, () => {
    const val = emu.readArg(0) | 0;
    const buf = emu.readArg(1);
    const radix = emu.readArg(2);
    const str = val.toString(radix || 10);
    if (buf) emu.memory.writeUTF16String(buf, str);
    return buf;
  });

  msvcrt.register('_ltow', 0, () => {
    const val = emu.readArg(0) | 0;
    const buf = emu.readArg(1);
    const radix = emu.readArg(2);
    const str = val.toString(radix || 10);
    if (buf) emu.memory.writeUTF16String(buf, str);
    return buf;
  });

  msvcrt.register('wcscpy', 0, () => {
    const dst = emu.readArg(0);
    const src = emu.readArg(1);
    let i = 0;
    while (true) {
      const ch = emu.memory.readU16(src + i * 2);
      emu.memory.writeU16(dst + i * 2, ch);
      if (ch === 0) break;
      i++;
    }
    return dst;
  });

  msvcrt.register('wcsncpy', 0, () => {
    const dst = emu.readArg(0);
    const src = emu.readArg(1);
    const count = emu.readArg(2);
    let done = false;
    for (let i = 0; i < count; i++) {
      if (!done) {
        const ch = emu.memory.readU16(src + i * 2);
        emu.memory.writeU16(dst + i * 2, ch);
        if (ch === 0) done = true;
      } else {
        emu.memory.writeU16(dst + i * 2, 0);
      }
    }
    return dst;
  });

  msvcrt.register('wcscat', 0, () => {
    const dst = emu.readArg(0);
    const src = emu.readArg(1);
    // Find end of dst
    let dstLen = 0;
    while (emu.memory.readU16(dst + dstLen * 2) !== 0) dstLen++;
    // Copy src
    let i = 0;
    while (true) {
      const ch = emu.memory.readU16(src + i * 2);
      emu.memory.writeU16(dst + (dstLen + i) * 2, ch);
      if (ch === 0) break;
      i++;
    }
    return dst;
  });

  // mbstowcs(wcstr, mbstr, count) — convert multibyte string to wide string
  msvcrt.register('mbstowcs', 0, () => {
    const wcstr = emu.readArg(0);
    const mbstr = emu.readArg(1);
    const count = emu.readArg(2);
    const str = emu.memory.readCString(mbstr);
    const len = Math.min(str.length, count);
    if (wcstr) emu.memory.writeUTF16String(wcstr, str.slice(0, len));
    return len;
  });

  // wcstombs(mbstr, wcstr, count) — convert wide string to multibyte string
  msvcrt.register('wcstombs', 0, () => {
    const mbstr = emu.readArg(0);
    const wcstr = emu.readArg(1);
    const count = emu.readArg(2);
    const str = emu.memory.readUTF16String(wcstr);
    const len = Math.min(str.length, count);
    if (mbstr) emu.memory.writeCString(mbstr, str.slice(0, len));
    return len;
  });

  msvcrt.register('wcscmp', 0, () => {
    const s1 = emu.readArg(0);
    const s2 = emu.readArg(1);
    let i = 0;
    while (true) {
      const a = emu.memory.readU16(s1 + i * 2);
      const b = emu.memory.readU16(s2 + i * 2);
      if (a !== b) return a < b ? -1 : 1;
      if (a === 0) return 0;
      i++;
    }
  });

  msvcrt.register('wcsncmp', 0, () => {
    const s1 = emu.readArg(0);
    const s2 = emu.readArg(1);
    const n = emu.readArg(2);
    for (let i = 0; i < n; i++) {
      const a = emu.memory.readU16(s1 + i * 2);
      const b = emu.memory.readU16(s2 + i * 2);
      if (a !== b) return a < b ? -1 : 1;
      if (a === 0) return 0;
    }
    return 0;
  });

  msvcrt.register('_wcsicmp', 0, () => {
    const s1 = emu.memory.readUTF16String(emu.readArg(0)).toLowerCase();
    const s2 = emu.memory.readUTF16String(emu.readArg(1)).toLowerCase();
    return s1 < s2 ? -1 : s1 > s2 ? 1 : 0;
  });

  msvcrt.register('_wcsnicmp', 0, () => {
    const s1 = emu.memory.readUTF16String(emu.readArg(0)).toLowerCase();
    const s2 = emu.memory.readUTF16String(emu.readArg(1)).toLowerCase();
    const n = emu.readArg(2);
    const a = s1.slice(0, n);
    const b = s2.slice(0, n);
    return a < b ? -1 : a > b ? 1 : 0;
  });

  msvcrt.register('wcstok', 0, () => {
    // Simplified: return NULL
    return 0;
  });

  msvcrt.register('strncmp', 0, () => {
    const s1 = emu.readArg(0);
    const s2 = emu.readArg(1);
    const n = emu.readArg(2);
    for (let i = 0; i < n; i++) {
      const a = emu.memory.readU8(s1 + i);
      const b = emu.memory.readU8(s2 + i);
      if (a !== b) return a < b ? -1 : 1;
      if (a === 0) return 0;
    }
    return 0;
  });

  msvcrt.register('_strnicmp', 0, () => {
    const s1 = emu.readArg(0);
    const s2 = emu.readArg(1);
    const n = emu.readArg(2);
    for (let i = 0; i < n; i++) {
      let a = emu.memory.readU8(s1 + i);
      let b = emu.memory.readU8(s2 + i);
      if (a >= 0x41 && a <= 0x5A) a += 0x20;
      if (b >= 0x41 && b <= 0x5A) b += 0x20;
      if (a !== b) return a < b ? -1 : 1;
      if (a === 0) return 0;
    }
    return 0;
  });

  msvcrt.register('_strcmpi', 0, () => {
    const s1 = emu.memory.readCString(emu.readArg(0)).toLowerCase();
    const s2 = emu.memory.readCString(emu.readArg(1)).toLowerCase();
    return s1 < s2 ? -1 : s1 > s2 ? 1 : 0;
  });

  const lastIndexOfByte = () => {
    const start = emu.readArg(0), ch = emu.readArg(1) & 0xFF;
    let found = 0;
    for (let at = start; ; at++) {
      const byte = emu.memory.readU8(at);
      if (byte === ch) found = at;
      if (byte === 0) return found;
    }
  };
  msvcrt.register('strrchr', 0, lastIndexOfByte);
  msvcrt.register('_mbsrchr', 0, lastIndexOfByte); // no code page has lead bytes here, see IsDBCSLeadByte

  msvcrt.register('_mbsinc', 0, () => emu.readArg(0) + 1);



  msvcrt.register('towupper', 0, () => {
    const ch = emu.readArg(0) & 0xFFFF;
    return String.fromCharCode(ch).toUpperCase().charCodeAt(0);
  });

  msvcrt.register('towlower', 0, () => {
    const ch = emu.readArg(0) & 0xFFFF;
    return String.fromCharCode(ch).toLowerCase().charCodeAt(0);
  });

  msvcrt.register('isdigit', 0, () => {
    const ch = emu.readArg(0) & 0xFF;
    return (ch >= 0x30 && ch <= 0x39) ? 1 : 0;
  });
  msvcrt.register('isalpha', 0, () => {
    const ch = emu.readArg(0) & 0xFF;
    return ((ch >= 0x41 && ch <= 0x5A) || (ch >= 0x61 && ch <= 0x7A)) ? 1 : 0;
  });
  msvcrt.register('isalnum', 0, () => {
    const ch = emu.readArg(0) & 0xFF;
    return ((ch >= 0x30 && ch <= 0x39) || (ch >= 0x41 && ch <= 0x5A) || (ch >= 0x61 && ch <= 0x7A)) ? 1 : 0;
  });
  msvcrt.register('isupper', 0, () => {
    const ch = emu.readArg(0) & 0xFF;
    return (ch >= 0x41 && ch <= 0x5A) ? 1 : 0;
  });
  msvcrt.register('islower', 0, () => {
    const ch = emu.readArg(0) & 0xFF;
    return (ch >= 0x61 && ch <= 0x7A) ? 1 : 0;
  });
  msvcrt.register('isspace', 0, () => {
    const ch = emu.readArg(0) & 0xFF;
    return (ch === 0x20 || ch === 0x09 || ch === 0x0A || ch === 0x0D || ch === 0x0B || ch === 0x0C) ? 1 : 0;
  });
  msvcrt.register('isprint', 0, () => {
    const ch = emu.readArg(0) & 0xFF;
    return (ch >= 0x20 && ch <= 0x7E) ? 1 : 0;
  });
  msvcrt.register('ispunct', 0, () => {
    const ch = emu.readArg(0) & 0xFF;
    return (ch >= 0x21 && ch <= 0x7E && !((ch >= 0x30 && ch <= 0x39) || (ch >= 0x41 && ch <= 0x5A) || (ch >= 0x61 && ch <= 0x7A))) ? 1 : 0;
  });
  msvcrt.register('iscntrl', 0, () => {
    const ch = emu.readArg(0) & 0xFF;
    return (ch < 0x20 || ch === 0x7F) ? 1 : 0;
  });
  msvcrt.register('isxdigit', 0, () => {
    const ch = emu.readArg(0) & 0xFF;
    return ((ch >= 0x30 && ch <= 0x39) || (ch >= 0x41 && ch <= 0x46) || (ch >= 0x61 && ch <= 0x66)) ? 1 : 0;
  });
  msvcrt.register('tolower', 0, () => {
    const ch = emu.readArg(0) & 0xFF;
    return (ch >= 0x41 && ch <= 0x5A) ? ch + 0x20 : ch;
  });
  // _isctype(c, type) — check character type bitmask
  // Bit flags: _UPPER=1, _LOWER=2, _DIGIT=4, _SPACE=8, _PUNCT=0x10, _CONTROL=0x20, _BLANK=0x40, _HEX=0x80, _ALPHA=0x103
  msvcrt.register('_isctype', 0, () => {
    const ch = emu.readArg(0) & 0xFF;
    const mask = emu.readArg(1);
    let flags = 0;
    if (ch >= 0x41 && ch <= 0x5A) flags |= 0x01 | 0x103; // _UPPER | _ALPHA
    if (ch >= 0x61 && ch <= 0x7A) flags |= 0x02 | 0x103; // _LOWER | _ALPHA
    if (ch >= 0x30 && ch <= 0x39) flags |= 0x04;        // _DIGIT
    if (ch === 0x20 || (ch >= 0x09 && ch <= 0x0D)) flags |= 0x08; // _SPACE
    if (ch === 0x20 || ch === 0x09) flags |= 0x40;     // _BLANK
    if ((ch >= 0x30 && ch <= 0x39) || (ch >= 0x41 && ch <= 0x46) || (ch >= 0x61 && ch <= 0x66)) flags |= 0x80; // _HEX
    if (ch < 0x20 || ch === 0x7F) flags |= 0x20;        // _CONTROL
    if (ch >= 0x21 && ch <= 0x7E && !(flags & (0x01 | 0x02 | 0x04))) flags |= 0x10; // _PUNCT
    return (flags & mask) ? 1 : 0;
  });
  // _global_unwind2(targetFrame) — SEH stack unwind helper, no-op for our simplified SEH
  msvcrt.register('_global_unwind2', 0, () => 0);
  // _local_unwind2(targetFrame, targetIp)
  msvcrt.register('_local_unwind2', 0, () => 0);

  msvcrt.register('iswalpha', 0, () => {
    const ch = emu.readArg(0) & 0xFFFF;
    const c = String.fromCharCode(ch);
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ? 1 : 0;
  });

  msvcrt.register('iswdigit', 0, () => {
    const ch = emu.readArg(0) & 0xFFFF;
    return (ch >= 0x30 && ch <= 0x39) ? 1 : 0;
  });

  msvcrt.register('iswspace', 0, () => {
    const ch = emu.readArg(0) & 0xFFFF;
    return (ch === 0x20 || ch === 0x09 || ch === 0x0A || ch === 0x0D || ch === 0x0B || ch === 0x0C) ? 1 : 0;
  });

  // MSVCRT wctype_t bitmask constants (from <wctype.h> / ctype.h)
  const _UPPER   = 0x0001;
  const _LOWER   = 0x0002;
  const _DIGIT   = 0x0004;
  const _SPACE   = 0x0008;
  const _PUNCT   = 0x0010;
  const _CONTROL = 0x0020;
  const _BLANK   = 0x0040;
  const _HEX     = 0x0080;
  const _ALPHA   = 0x0100;

  const getWctype = (ch: number): number => {
    if (ch > 0xFFFF) return 0;
    const c = String.fromCharCode(ch);
    let mask = 0;
    if (c >= 'A' && c <= 'Z') mask |= _UPPER | _ALPHA;
    if (c >= 'a' && c <= 'z') mask |= _LOWER | _ALPHA;
    if (ch >= 0x30 && ch <= 0x39) mask |= _DIGIT;
    if (ch === 0x20 || ch === 0x09) mask |= _BLANK | _SPACE;
    if (ch === 0x0A || ch === 0x0D || ch === 0x0B || ch === 0x0C) mask |= _SPACE;
    if (ch >= 0x00 && ch <= 0x1F || ch === 0x7F) mask |= _CONTROL;
    if (ch >= 0x30 && ch <= 0x39 || (ch >= 0x41 && ch <= 0x46) || (ch >= 0x61 && ch <= 0x66)) mask |= _HEX;
    if (ch > 0x20 && ch < 0x7F && !(mask & (_ALPHA | _DIGIT))) mask |= _PUNCT;
    return mask;
  };

  // iswctype(wc, wctype) — test wide char wc against character class desc
  msvcrt.register('iswctype', 0, () => {
    const ch   = emu.readArg(0) & 0xFFFF;
    const desc = emu.readArg(1);
    return (getWctype(ch) & desc) ? 1 : 0;
  });

  // wctype(property) — return wctype_t bitmask for named character class
  msvcrt.register('wctype', 0, () => {
    const namePtr = emu.readArg(0);
    if (!namePtr) return 0;
    const name = emu.memory.readCString(namePtr);
    switch (name) {
      case 'upper':  return _UPPER;
      case 'lower':  return _LOWER;
      case 'digit':  return _DIGIT;
      case 'space':  return _SPACE;
      case 'punct':  return _PUNCT;
      case 'cntrl':  return _CONTROL;
      case 'blank':  return _BLANK;
      case 'xdigit': return _HEX;
      case 'alpha':  return _ALPHA;
      case 'alnum':  return _ALPHA | _DIGIT;
      case 'graph':  return _ALPHA | _DIGIT | _PUNCT;
      case 'print':  return _ALPHA | _DIGIT | _PUNCT | _BLANK;
      default:       return 0;
    }
  });

  msvcrt.register('setlocale', 0, () => 0); // return NULL (fail)

  msvcrt.register('_ultoa', 0, () => {
    const val = emu.readArg(0) >>> 0;
    const buf = emu.readArg(1);
    const radix = emu.readArg(2) || 10;
    const str = val.toString(radix);
    if (buf) emu.memory.writeCString(buf, str);
    return buf;
  });

  // _setjmp3 — save CPU state into jmp_buf for setjmp/longjmp.
  // jmp_buf layout (MSVC _JUMP_BUFFER): Ebp(0), Ebx(4), Edi(8), Esi(12), Esp(16), Eip(20), ...
  // _setjmp3(buf, ...) — cdecl, nArgs=0
  // When thunk fires: stack is [retAddr, buf, ...]
  // After completeThunk (cdecl nArgs=0): ESP += 4 (pop retAddr), EIP = retAddr
  // Caller then cleans up args. We save the post-completeThunk state.
  const setjmpImpl = () => {
    const buf = emu.readArg(0);
    const ESP = 4, EBP = 5, EBX = 3, EDI = 7, ESI = 6;
    const retAddr = emu.memory.readU32(emu.cpu.reg[ESP] >>> 0);
    emu.memory.writeU32(buf + 0, emu.cpu.reg[EBP]);
    emu.memory.writeU32(buf + 4, emu.cpu.reg[EBX]);
    emu.memory.writeU32(buf + 8, emu.cpu.reg[EDI]);
    emu.memory.writeU32(buf + 12, emu.cpu.reg[ESI]);
    // Save ESP as it will be after thunk cleanup (pop retAddr)
    emu.memory.writeU32(buf + 16, (emu.cpu.reg[ESP] + 4) >>> 0);
    emu.memory.writeU32(buf + 20, retAddr);
    return 0;
  };
  msvcrt.register('_setjmp3', 0, setjmpImpl);
  msvcrt.register('_setjmp', 0, setjmpImpl);

  // longjmp(jmp_buf, value) — restore CPU state and return value to setjmp call site
  msvcrt.register('longjmp', 0, () => {
    const buf = emu.readArg(0);
    const value = emu.readArg(1) || 1; // longjmp(buf, 0) returns 1
    const EAX = 0, EBX = 3, ESP = 4, EBP = 5, ESI = 6, EDI = 7;
    emu.cpu.reg[EBP] = emu.memory.readU32(buf + 0);
    emu.cpu.reg[EBX] = emu.memory.readU32(buf + 4);
    emu.cpu.reg[EDI] = emu.memory.readU32(buf + 8);
    emu.cpu.reg[ESI] = emu.memory.readU32(buf + 12);
    emu.cpu.reg[ESP] = emu.memory.readU32(buf + 16);
    emu.cpu.eip = emu.memory.readU32(buf + 20);
    emu.cpu.reg[EAX] = value;
    return undefined;
  });

  const writeWideN = (bufPtr: number, count: number, result: string) => {
    const writeLen = Math.min(result.length, count > 0 ? count - 1 : 0);
    if (bufPtr) {
      for (let j = 0; j < writeLen; j++) emu.memory.writeU16(bufPtr + j * 2, result.charCodeAt(j));
      if (count > 0) emu.memory.writeU16(bufPtr + writeLen * 2, 0);
    }
    return result.length;
  };

  const writeNarrowN = (bufPtr: number, count: number, result: string) => {
    const bytes = encodeMBCS(result), writeLen = Math.min(bytes.length, count > 0 ? count - 1 : 0);
    if (bufPtr) {
      emu.memory.copyFrom(bufPtr, bytes.subarray(0, writeLen));
      if (count > 0) emu.memory.writeU8(bufPtr + writeLen, 0);
    }
    return bytes.length;
  };

  msvcrt.register('_vsnprintf', 0, () => {
    const bufPtr = emu.readArg(0);
    const count = emu.readArg(1);
    const fmtPtr = emu.readArg(2);
    const vaList = emu.readArg(3);
    if (!fmtPtr) return 0;
    const fmt = emu.memory.readCString(fmtPtr);
    const result = formatString(fmt, vaListArgReader(emu.memory, vaList), emu.memory, false);
    return writeNarrowN(bufPtr, count, result);
  });

  msvcrt.register('_snprintf', 0, () => {
    const bufPtr = emu.readArg(0);
    const count = emu.readArg(1);
    const fmtPtr = emu.readArg(2);
    if (!fmtPtr) return 0;
    const fmt = emu.memory.readCString(fmtPtr);
    const result = formatString(fmt, stackArgReader(i => emu.readArg(i), 3), emu.memory, false);
    return writeNarrowN(bufPtr, count, result);
  });

  msvcrt.register('_vsnwprintf', 0, () => {
    const bufPtr = emu.readArg(0);
    const count = emu.readArg(1);
    const fmtPtr = emu.readArg(2);
    const vaList = emu.readArg(3);
    if (!fmtPtr) return 0;
    const fmt = emu.memory.readUTF16String(fmtPtr);
    const result = formatString(fmt, vaListArgReader(emu.memory, vaList), emu.memory, true);
    return writeWideN(bufPtr, count, result);
  });

  msvcrt.register('_snwprintf', 0, () => {
    const bufPtr = emu.readArg(0);
    const count = emu.readArg(1);
    const fmtPtr = emu.readArg(2);
    if (!fmtPtr) return 0;
    const fmt = emu.memory.readUTF16String(fmtPtr);
    const result = formatString(fmt, stackArgReader(i => emu.readArg(i), 3), emu.memory, true);
    return writeWideN(bufPtr, count, result);
  });

  // strcat
  msvcrt.register('strcat', 0, () => {
    const dest = emu.readArg(0);
    const src = emu.readArg(1);
    // Find end of dest
    let end = dest;
    while (emu.memory.readU8(end) !== 0) end++;
    // Copy src
    let i = 0;
    while (true) {
      const ch = emu.memory.readU8(src + i);
      emu.memory.writeU8(end + i, ch);
      if (ch === 0) break;
      i++;
    }
    return dest;
  });

  // strncpy
  msvcrt.register('strncpy', 0, () => {
    const dest = emu.readArg(0);
    const src = emu.readArg(1);
    const n = emu.readArg(2);
    let hitNull = false;
    for (let i = 0; i < n; i++) {
      if (!hitNull) {
        const ch = emu.memory.readU8(src + i);
        emu.memory.writeU8(dest + i, ch);
        if (ch === 0) hitNull = true;
      } else {
        emu.memory.writeU8(dest + i, 0);
      }
    }
    return dest;
  });

  // _mbsstr — find substring (treat as strstr for SBCS)
  msvcrt.register('_mbsstr', 0, () => {
    const haystack = emu.readArg(0);
    const needle = emu.readArg(1);
    const h = emu.memory.readCString(haystack);
    const n = emu.memory.readCString(needle);
    const idx = h.indexOf(n);
    return idx >= 0 ? haystack + idx : 0;
  });

  // void (*signal(int sig, void (*handler)(int)))(int) — install handler, return previous (SIG_DFL=0)
  msvcrt.register('signal', 0, () => 0);

  // char *_strdup(const char *s) — allocates a copy
  msvcrt.register('_strdup', 0, () => {
    const s = emu.memory.readCString(emu.readArg(0));
    const p = emu.allocHeap(s.length + 1);
    emu.memory.writeCString(p, s);
    return p;
  });
  msvcrt.register('strdup', 0, () => {
    const s = emu.memory.readCString(emu.readArg(0));
    const p = emu.allocHeap(s.length + 1);
    emu.memory.writeCString(p, s);
    return p;
  });

  // char *strtok(char *str, const char *delim) — thread-unsafe, keep state in closure
  let strtokPtr = 0;
  msvcrt.register('strtok', 0, () => {
    const strArg = emu.readArg(0);
    const delimPtr = emu.readArg(1);
    const delim = emu.memory.readCString(delimPtr);
    const set = new Set(delim);
    let p = strArg !== 0 ? strArg : strtokPtr;
    if (!p) return 0;
    // Skip leading delims
    while (set.has(String.fromCharCode(emu.memory.readU8(p)))) {
      if (emu.memory.readU8(p) === 0) { strtokPtr = 0; return 0; }
      p++;
    }
    if (emu.memory.readU8(p) === 0) { strtokPtr = 0; return 0; }
    const start = p;
    // Advance until delim or NUL
    while (emu.memory.readU8(p) !== 0 && !set.has(String.fromCharCode(emu.memory.readU8(p)))) p++;
    if (emu.memory.readU8(p) === 0) {
      strtokPtr = 0;
    } else {
      emu.memory.writeU8(p, 0);
      strtokPtr = p + 1;
    }
    return start;
  });

  // char *strerror(int errnum) — return pointer to static message
  const strerrorBuf = emu.allocHeap(64);
  emu.memory.writeCString(strerrorBuf, 'Unknown error');
  msvcrt.register('strerror', 0, () => strerrorBuf);

  // size_t strcspn(const char *s, const char *reject)
  msvcrt.register('strcspn', 0, () => {
    const s = emu.memory.readCString(emu.readArg(0));
    const reject = emu.memory.readCString(emu.readArg(1));
    const set = new Set(reject);
    for (let i = 0; i < s.length; i++) if (set.has(s[i])) return i;
    return s.length;
  });

  // size_t strspn(const char *s, const char *accept)
  msvcrt.register('strspn', 0, () => {
    const s = emu.memory.readCString(emu.readArg(0));
    const accept = emu.memory.readCString(emu.readArg(1));
    const set = new Set(accept);
    for (let i = 0; i < s.length; i++) if (!set.has(s[i])) return i;
    return s.length;
  });

  // char *strpbrk(const char *s, const char *accept)
  msvcrt.register('strpbrk', 0, () => {
    const sPtr = emu.readArg(0);
    const s = emu.memory.readCString(sPtr);
    const accept = emu.memory.readCString(emu.readArg(1));
    const set = new Set(accept);
    for (let i = 0; i < s.length; i++) if (set.has(s[i])) return sPtr + i;
    return 0;
  });

  // void qsort(void *base, size_t nmemb, size_t size, int (*compar)(const void*, const void*))
  msvcrt.register('qsort', 0, () => {
    const base = emu.readArg(0);
    const nmemb = emu.readArg(1);
    const size = emu.readArg(2);
    const compar = emu.readArg(3);
    if (!base || nmemb < 2 || !size || !compar) return 0;

    // Copy elements out to JS-owned buffers (so swapping in memory doesn't
    // invalidate the comparator's view). We keep indices and sort them.
    const buffers: Uint8Array[] = new Array(nmemb);
    for (let i = 0; i < nmemb; i++) {
      const buf = new Uint8Array(size);
      for (let j = 0; j < size; j++) buf[j] = emu.memory.readU8(base + i * size + j);
      buffers[i] = buf;
    }

    // Scratch slots for the comparator to read from — allocate once.
    const slotA = emu.allocHeap(size);
    const slotB = emu.allocHeap(size);
    const writeSlot = (slot: number, buf: Uint8Array) => {
      for (let j = 0; j < size; j++) emu.memory.writeU8(slot + j, buf[j]);
    };

    const indices = Array.from({ length: nmemb }, (_, i) => i);
    indices.sort((a, b) => {
      writeSlot(slotA, buffers[a]);
      writeSlot(slotB, buffers[b]);
      const r = (emu.callCallback?.(compar, [slotA, slotB]) ?? 0) | 0;
      return r;
    });

    // Write sorted data back
    for (let i = 0; i < nmemb; i++) {
      const src = buffers[indices[i]];
      for (let j = 0; j < size; j++) emu.memory.writeU8(base + i * size + j, src[j]);
    }
    return 0;
  });

  // void perror(const char *s)
  msvcrt.register('perror', 0, () => {
    const s = emu.readArg(0) ? emu.memory.readCString(emu.readArg(0)) : '';
    console.error(`[MSVCRT perror] ${s}${s ? ': ' : ''}<errno>`);
    return 0;
  });

  // void *memchr(const void *s, int c, size_t n)
  msvcrt.register('memchr', 0, () => {
    const ptr = emu.readArg(0);
    const c = emu.readArg(1) & 0xFF;
    const n = emu.readArg(2);
    for (let i = 0; i < n; i++) {
      if (emu.memory.readU8(ptr + i) === c) return ptr + i;
    }
    return 0;
  });

  // char *strchr(const char *s, int c)
  msvcrt.register('strchr', 0, () => {
    const ptr = emu.readArg(0);
    const c = emu.readArg(1) & 0xFF;
    let p = ptr;
    for (;;) {
      const b = emu.memory.readU8(p);
      if (b === c) return p;
      if (b === 0) return 0;
      p++;
    }
  });

  // atoi
  msvcrt.register('atoi', 0, () => {
    const str = emu.memory.readCString(emu.readArg(0));
    return parseInt(str, 10) || 0;
  });

  // atof(const char*) — returns double in ST(0)
  msvcrt.register('atof', 0, () => {
    const str = emu.memory.readCString(emu.readArg(0));
    const v = parseFloat(str);
    pushResult(isNaN(v) ? 0 : v);
    return 0;
  });

  // strtod(const char *nptr, char **endptr)
  msvcrt.register('strtod', 0, () => {
    const nptr = emu.readArg(0);
    const endptrPtr = emu.readArg(1);
    const str = emu.memory.readCString(nptr);
    const trimmed = str.replace(/^\s+/, '');
    const leadingSpaces = str.length - trimmed.length;
    const match = trimmed.match(/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
    let consumed = 0;
    let v = 0;
    if (match) { consumed = match[0].length; v = parseFloat(match[0]); }
    if (endptrPtr) emu.memory.writeU32(endptrPtr, nptr + leadingSpaces + consumed);
    pushResult(isNaN(v) ? 0 : v);
    return 0;
  });

  // strtol / strtoul / wcstol
  const strtolImpl = (readStr: (addr: number) => string, charSize: number) => {
    const nptr = emu.readArg(0);
    const endptrPtr = emu.readArg(1);
    const base = emu.readArg(2);
    const str = readStr(nptr);
    // Find how many chars are consumed
    const trimmed = str.replace(/^\s+/, '');
    const leadingSpaces = str.length - trimmed.length;
    let parsed = parseInt(trimmed, base || 10);
    if (isNaN(parsed)) parsed = 0;
    // Find end position: parseInt stops at first invalid char
    // Use a regex to find the consumed portion
    let consumed = 0;
    const match = trimmed.match(/^[+-]?(?:0[xX][\da-fA-F]+|0[0-7]*|[1-9]\d*|0)/);
    if (match) consumed = match[0].length;
    if (endptrPtr) {
      emu.memory.writeU32(endptrPtr, nptr + (leadingSpaces + consumed) * charSize);
    }
    return parsed | 0;
  };

  msvcrt.register('strtol', 0, () => strtolImpl(a => emu.memory.readCString(a), 1));
  msvcrt.register('strtoul', 0, () => strtolImpl(a => emu.memory.readCString(a), 1) >>> 0);
  msvcrt.register('wcstol', 0, () => strtolImpl(a => emu.memory.readUTF16String(a), 2));

  // sscanf — cdecl varargs: sscanf(str, fmt, ...)
  msvcrt.register('sscanf', 0, () => {
    const strPtr = emu.readArg(0);
    const fmtPtr = emu.readArg(1);
    const str = emu.memory.readCString(strPtr);
    const fmt = emu.memory.readCString(fmtPtr);
    return scanString(str, fmt, i => emu.readArg(i), 2, emu.memory, false);
  });

  // swscanf — cdecl varargs: swscanf(str, fmt, ...) — wide version
  msvcrt.register('swscanf', 0, () => {
    const strPtr = emu.readArg(0);
    const fmtPtr = emu.readArg(1);
    const str = emu.memory.readUTF16String(strPtr);
    const fmt = emu.memory.readUTF16String(fmtPtr);
    return scanString(str, fmt, i => emu.readArg(i), 2, emu.memory, true);
  });

  registerCrtFiles(emu, {
    setErrno: value => emu.memory.writeU32(errnoVar, value),
    textByDefault: () => emu.memory.readU32(fmodeVar) !== O_BINARY,
    readStdinLine,
  });
  registerCrtFileInfo(emu, value => emu.memory.writeU32(errnoVar, value));
  registerCrtTime(emu);
  registerCrtMisc(emu);

  // Alias all MSVCRT.DLL entries to other MSVCR*.DLL variants and CRTDLL
  for (const [key, val] of emu.apiDefs.entries()) {
    if (key.startsWith('MSVCRT.DLL:')) {
      const name = key.slice(11);
      emu.apiDefs.set('MSVCRT20.DLL:' + name, val);
      emu.apiDefs.set('MSVCRT40.DLL:' + name, val);
      emu.apiDefs.set('MSVCR110.DLL:' + name, val);
      emu.apiDefs.set('MSVCR120.DLL:' + name, val);
      emu.apiDefs.set('MSVCR100.DLL:' + name, val);
      emu.apiDefs.set('MSVCR90.DLL:' + name, val);
      emu.apiDefs.set('MSVCR80.DLL:' + name, val);
      emu.apiDefs.set('MSVCR71.DLL:' + name, val);
      emu.apiDefs.set('MSVCR70.DLL:' + name, val);
      emu.apiDefs.set('CRTDLL.DLL:' + name, val);
    }
  }

  // CRTDLL-specific name aliases (older Windows NT C runtime)
  const crtdllAliases: Record<string, string> = {
    '__GetMainArgs': '__getmainargs',
    '_acmdln_dll': '_acmdln',
    '_commode_dll': '_commode',
    '_fmode_dll': '_fmode',
    '_environ_dll': '__p__environ',
    '_pgmptr_dll': '_acmdln',
  };
  for (const [crtName, msvcrtName] of Object.entries(crtdllAliases)) {
    const srcKey = 'MSVCRT.DLL:' + msvcrtName;
    const srcDef = emu.apiDefs.get(srcKey);
    if (srcDef) emu.apiDefs.set('CRTDLL.DLL:' + crtName, srcDef);
  }
}
