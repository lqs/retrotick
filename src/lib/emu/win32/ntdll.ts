import type { Emulator } from '../emulator';
import { programOf } from './kernel32/open-process';
import { registerSystemInformation } from './system-information';

export function registerNtdll(emu: Emulator): void {
  const ntdll = emu.registerDll('NTDLL.DLL');
  registerSystemInformation(emu);

  // _chkstk: stack probe — EAX = bytes to allocate on stack
  // Probes pages and adjusts ESP; special calling convention
  ntdll.register('_chkstk', 0, () => {
    const allocSize = emu.cpu.reg[0] >>> 0; // EAX = number of bytes
    const retAddr = emu.memory.readU32(emu.cpu.reg[4] >>> 0);
    // Pop return address, subtract allocSize from ESP, then push return address back
    emu.cpu.reg[4] = (emu.cpu.reg[4] + 4) | 0; // pop retAddr
    emu.cpu.reg[4] = (emu.cpu.reg[4] - allocSize) | 0; // allocate stack space
    emu.cpu.eip = retAddr;
    return undefined;
  });

  // NTDLL CRT helpers
  ntdll.register('_wcsicmp', 0, () => {
    const s1 = emu.readArg(0);
    const s2 = emu.readArg(1);
    const str1 = emu.memory.readUTF16String(s1).toLowerCase();
    const str2 = emu.memory.readUTF16String(s2).toLowerCase();
    return str1 < str2 ? -1 : str1 > str2 ? 1 : 0;
  });
  ntdll.register('strrchr', 0, () => {
    const sPtr = emu.readArg(0);
    const ch = emu.readArg(1) & 0xFF;
    const str = emu.memory.readCString(sPtr);
    const idx = str.lastIndexOf(String.fromCharCode(ch));
    return idx >= 0 ? sPtr + idx : 0;
  });
  // _allmul: 64-bit multiply EDX:EAX = arg1(64) * arg2(64) — stdcall, 4 DWORDs (ret 16)
  ntdll.register('_allmul', 4, () => {
    const a_lo = emu.readArg(0);
    const a_hi = emu.readArg(1) | 0;
    const b_lo = emu.readArg(2);
    const b_hi = emu.readArg(3) | 0;
    const a = BigInt(a_hi) * 0x100000000n + BigInt(a_lo >>> 0);
    const b = BigInt(b_hi) * 0x100000000n + BigInt(b_lo >>> 0);
    const r = a * b;
    emu.cpu.reg[0] = Number(r & 0xFFFFFFFFn); // EAX = low
    emu.cpu.reg[2] = Number((r >> 32n) & 0xFFFFFFFFn); // EDX = high
    return emu.cpu.reg[0];
  });
  // _alldiv: 64-bit signed divide EDX:EAX = arg1(64) / arg2(64) — stdcall (ret 16)
  ntdll.register('_alldiv', 4, () => {
    const a_lo = emu.readArg(0);
    const a_hi = emu.readArg(1) | 0;
    const b_lo = emu.readArg(2);
    const b_hi = emu.readArg(3) | 0;
    const a = (BigInt(a_hi) << 32n) | BigInt(a_lo >>> 0);
    const b = (BigInt(b_hi) << 32n) | BigInt(b_lo >>> 0);
    const r = b !== 0n ? a / b : 0n;
    emu.cpu.reg[0] = Number(r & 0xFFFFFFFFn);
    emu.cpu.reg[2] = Number((r >> 32n) & 0xFFFFFFFFn);
    return emu.cpu.reg[0];
  });

  // RtlLargeIntegerToChar: convert 64-bit integer to ANSI string
  // NTSTATUS RtlLargeIntegerToChar(PLARGE_INTEGER Value, ULONG Base, ULONG StringLength, PCHAR String)
  ntdll.register('RtlLargeIntegerToChar', 4, () => {
    const valuePtr = emu.readArg(0);
    const base = emu.readArg(1) || 10;
    const strLen = emu.readArg(2);
    const strPtr = emu.readArg(3);
    const lo = emu.memory.readU32(valuePtr) >>> 0;
    const hi = emu.memory.readU32(valuePtr + 4) >>> 0;
    const val = BigInt(hi) * 0x100000000n + BigInt(lo);
    const str = val.toString(base);
    if (str.length + 1 > strLen) return 0xC0000023; // STATUS_BUFFER_OVERFLOW
    for (let i = 0; i < str.length; i++) emu.memory.writeU8(strPtr + i, str.charCodeAt(i));
    emu.memory.writeU8(strPtr + str.length, 0);
    return 0; // STATUS_SUCCESS
  });

  // RtlInitUnicodeString: init UNICODE_STRING from LPCWSTR
  // void RtlInitUnicodeString(PUNICODE_STRING DestinationString, PCWSTR SourceString)
  ntdll.register('RtlInitUnicodeString', 2, () => {
    const dest = emu.readArg(0);
    const src = emu.readArg(1);
    if (!src) {
      emu.memory.writeU16(dest, 0);     // Length
      emu.memory.writeU16(dest + 2, 0); // MaximumLength
      emu.memory.writeU32(dest + 4, 0); // Buffer
    } else {
      const str = emu.memory.readUTF16String(src);
      const byteLen = str.length * 2;
      emu.memory.writeU16(dest, byteLen);         // Length (bytes, no null)
      emu.memory.writeU16(dest + 2, byteLen + 2); // MaximumLength
      emu.memory.writeU32(dest + 4, src);          // Buffer
    }
    return 0;
  });

  // RtlAnsiStringToUnicodeString: convert ANSI_STRING to UNICODE_STRING
  // NTSTATUS RtlAnsiStringToUnicodeString(PUNICODE_STRING Dest, PCANSI_STRING Src, BOOLEAN AllocateDestinationString)
  ntdll.register('RtlAnsiStringToUnicodeString', 3, () => {
    const destPtr = emu.readArg(0);
    const srcPtr = emu.readArg(1);
    const allocDest = emu.readArg(2) & 0xFF;
    const srcLen = emu.memory.readU16(srcPtr);       // Length in bytes
    const srcBuf = emu.memory.readU32(srcPtr + 4);   // Buffer pointer
    // Read ANSI string
    let str = '';
    for (let i = 0; i < srcLen; i++) {
      const ch = emu.memory.readU8(srcBuf + i);
      if (ch === 0) break;
      str += String.fromCharCode(ch);
    }
    const uniByteLen = str.length * 2;
    let uniBuf: number;
    if (allocDest) {
      uniBuf = emu.allocHeap(uniByteLen + 2);
    } else {
      uniBuf = emu.memory.readU32(destPtr + 4);
    }
    for (let i = 0; i < str.length; i++) emu.memory.writeU16(uniBuf + i * 2, str.charCodeAt(i));
    emu.memory.writeU16(uniBuf + uniByteLen, 0);
    emu.memory.writeU16(destPtr, uniByteLen);          // Length
    emu.memory.writeU16(destPtr + 2, uniByteLen + 2);  // MaximumLength
    emu.memory.writeU32(destPtr + 4, uniBuf);           // Buffer
    return 0; // STATUS_SUCCESS
  });

  // RtlUnicodeStringToInteger: convert UNICODE_STRING to ULONG
  // NTSTATUS RtlUnicodeStringToInteger(PCUNICODE_STRING String, ULONG Base, PULONG Value)
  ntdll.register('RtlUnicodeStringToInteger', 3, () => {
    const strPtr = emu.readArg(0);
    const base = emu.readArg(1) || 10;
    const valuePtr = emu.readArg(2);
    const len = emu.memory.readU16(strPtr);       // Length in bytes
    const buf = emu.memory.readU32(strPtr + 4);   // Buffer pointer
    let str = '';
    for (let i = 0; i < len; i += 2) {
      const ch = emu.memory.readU16(buf + i);
      if (ch === 0) break;
      str += String.fromCharCode(ch);
    }
    str = str.trim();
    const val = parseInt(str, base) || 0;
    emu.memory.writeU32(valuePtr, val >>> 0);
    return 0; // STATUS_SUCCESS
  });

  // RtlFreeUnicodeString: free a UNICODE_STRING allocated by Rtl* functions
  ntdll.register('RtlFreeUnicodeString', 1, () => {
    // We don't track heap frees precisely, just zero the struct
    const strPtr = emu.readArg(0);
    emu.memory.writeU16(strPtr, 0);
    emu.memory.writeU16(strPtr + 2, 0);
    emu.memory.writeU32(strPtr + 4, 0);
    return 0;
  });

  // NTDLL CRT memory ops
  ntdll.register('memmove', 0, () => {
    const dst = emu.readArg(0);
    const src = emu.readArg(1);
    const len = emu.readArg(2);
    if (len > 0 && dst !== src) {
      const tmp = new Uint8Array(len);
      for (let i = 0; i < len; i++) tmp[i] = emu.memory.readU8(src + i);
      for (let i = 0; i < len; i++) emu.memory.writeU8(dst + i, tmp[i]);
    }
    return dst;
  });

  ntdll.register('isspace', 0, () => {
    const ch = emu.readArg(0);
    // space, tab, newline, vertical tab, form feed, carriage return
    return (ch === 0x20 || (ch >= 0x09 && ch <= 0x0D)) ? 1 : 0;
  });

  // RtlOemToUnicodeN(UnicodeString, MaxBytesInUnicodeString, BytesInUnicodeString, OemString, BytesInOemString)
  ntdll.register('RtlOemToUnicodeN', 5, () => {
    const uniPtr = emu.readArg(0);
    const maxBytes = emu.readArg(1);
    const bytesOutPtr = emu.readArg(2);
    const oemPtr = emu.readArg(3);
    const oemLen = emu.readArg(4);
    // Simple ASCII→UTF-16 conversion
    const outLen = Math.min(oemLen * 2, maxBytes);
    for (let i = 0; i < oemLen && i * 2 + 1 < maxBytes; i++) {
      emu.memory.writeU16(uniPtr + i * 2, emu.memory.readU8(oemPtr + i));
    }
    if (bytesOutPtr) emu.memory.writeU32(bytesOutPtr, outLen);
    return 0; // STATUS_SUCCESS
  });

  // RtlMultiByteToUnicodeN(UnicodeString, MaxBytesInUnicodeString, BytesInUnicodeString, MultiByteString, BytesInMultiByteString)
  ntdll.register('RtlMultiByteToUnicodeN', 5, () => {
    const uniPtr = emu.readArg(0);
    const maxBytes = emu.readArg(1);
    const bytesOutPtr = emu.readArg(2);
    const mbPtr = emu.readArg(3);
    const mbLen = emu.readArg(4);
    const maxChars = maxBytes >>> 1;
    const count = Math.min(mbLen, maxChars);
    for (let i = 0; i < count; i++) {
      emu.memory.writeU16(uniPtr + i * 2, emu.memory.readU8(mbPtr + i));
    }
    if (bytesOutPtr) emu.memory.writeU32(bytesOutPtr, count * 2);
    return 0; // STATUS_SUCCESS
  });

  // NTDLL heap APIs — same semantics as HeapAlloc/HeapFree/HeapReAlloc/HeapSize
  ntdll.register('RtlAllocateHeap', 3, () => {
    const _hHeap = emu.readArg(0);
    const flags = emu.readArg(1);
    const size = emu.readArg(2);
    const HEAP_ZERO_MEMORY = 0x00000008;
    const ptr = emu.allocHeap(size);
    if (ptr && (flags & HEAP_ZERO_MEMORY)) {
      for (let i = 0; i < size; i++) emu.memory.writeU8(ptr + i, 0);
    }
    return ptr;
  });
  ntdll.register('RtlFreeHeap', 3, () => 1);
  ntdll.register('RtlReAllocateHeap', 4, () => {
    const _hHeap = emu.readArg(0);
    const _flags = emu.readArg(1);
    const ptr = emu.readArg(2);
    const size = emu.readArg(3);
    return emu.reallocHeap(ptr, size);
  });
  ntdll.register('RtlSizeHeap', 3, () => {
    const _hHeap = emu.readArg(0);
    const _flags = emu.readArg(1);
    const ptr = emu.readArg(2);
    return emu.heapSize(ptr);
  });

  ntdll.register('NtClose', 1, () => 0); // STATUS_SUCCESS
  ntdll.register('NtOpenThread', 4, () => {
    // Write a pseudo-handle to the out-pointer
    const handlePtr = emu.readArg(0);
    if (handlePtr) emu.memory.writeU32(handlePtr, emu.handles.alloc('thread', {}));
    return 0;
  });
  ntdll.register('RtlTimeToElapsedTimeFields', 2, () => { // (time, TIME_FIELDS)
    const time = emu.readArg(0), fields = emu.readArg(1), TICKS_PER_MS = 10000;
    const ms = (emu.memory.readU32(time) + emu.memory.readI32(time + 4) * 2 ** 32) / TICKS_PER_MS;
    const part = (unit: number, count: number) => Math.trunc(ms / unit) % count;
    // Year, Month, Day, Hour, Minute, Second, Milliseconds, Weekday
    [0, 0, Math.trunc(ms / 86400000), part(3600000, 24), part(60000, 60), part(1000, 60), part(1, 1000), 0]
      .forEach((value, i) => emu.memory.writeU16(fields + i * 2, value));
    return 0;
  });

  // NtOpenProcessToken(ProcessHandle, DesiredAccess, TokenHandle) → NTSTATUS
  ntdll.register('NtOpenProcessToken', 3, () => {
    const tokenPtr = emu.readArg(2);
    if (tokenPtr) emu.memory.writeU32(tokenPtr, 0x3000); // pseudo token handle
    return 0; // STATUS_SUCCESS
  });

  // RtlAllocateAndInitializeSid(IdentifierAuthority, SubAuthorityCount, ..., Sid) → NTSTATUS
  ntdll.register('RtlAllocateAndInitializeSid', 11, () => {
    const sidPtr = emu.readArg(10);
    if (sidPtr) {
      const fakeSid = emu.allocHeap(28);
      emu.memory.writeU32(fakeSid, 0x01010000);
      emu.memory.writeU32(sidPtr, fakeSid);
    }
    return 0; // STATUS_SUCCESS
  });

  // NtQueryInformationToken(TokenHandle, TokenInformationClass, TokenInformation, TokenInformationLength, ReturnLength) → NTSTATUS
  ntdll.register('NtQueryInformationToken', 5, () => {
    const retLenPtr = emu.readArg(4);
    if (retLenPtr) emu.memory.writeU32(retLenPtr, 0);
    return 0xC0000001; // STATUS_UNSUCCESSFUL — caller handles gracefully
  });

  // RtlFreeSid(Sid) → PVOID (NULL on success)
  ntdll.register('RtlFreeSid', 1, () => 0);

  // RtlEqualSid(Sid1, Sid2) → BOOLEAN
  ntdll.register('RtlEqualSid', 2, () => 0); // not equal

  // RtlUnwind(TargetFrame, TargetIp, ExceptionRecord, ReturnValue) → void
  ntdll.register('RtlUnwind', 4, () => 0);

  // NtQueryInformationProcess(ProcessHandle, ProcessInformationClass, ProcessInformation, ProcessInformationLength, ReturnLength) → NTSTATUS
  const STATUS_SUCCESS = 0;
  const STATUS_INVALID_HANDLE = 0xC0000008;
  const STATUS_INFO_LENGTH_MISMATCH = 0xC0000004;
  const ProcessBasicInformation = 0;
  const ProcessDebugPort = 7;
  const ProcessWow64Information = 26;
  const ProcessDebugObjectHandle = 30;
  const ProcessDebugFlags = 31;
  ntdll.register('NtQueryInformationProcess', 5, () => {
    const hProcess = emu.readArg(0);
    const infoClass = emu.readArg(1);
    const infoBuf = emu.readArg(2);
    const infoLen = emu.readArg(3);
    const retLenPtr = emu.readArg(4);
    console.log(`[NTDLL] NtQueryInformationProcess handle=0x${hProcess.toString(16)} class=${infoClass} buf=0x${infoBuf.toString(16)} len=${infoLen}`);
    switch (infoClass) {
      case ProcessBasicInformation: {
        // PROCESS_BASIC_INFORMATION: 24 bytes
        // { ExitStatus, PebBaseAddress, AffinityMask, BasePriority, UniqueProcessId, InheritedFromUniqueProcessId }
        const size = 24, program = programOf(emu, hProcess);
        if (!program) return STATUS_INVALID_HANDLE;
        if (infoLen < size) return STATUS_INFO_LENGTH_MISMATCH;
        const teb = emu.cpu.fsBase;
        const peb = emu.memory.readU32(teb + 0x30);
        emu.memory.writeU32(infoBuf + 0, 0);       // ExitStatus = STATUS_PENDING
        emu.memory.writeU32(infoBuf + 4, peb);      // PebBaseAddress
        emu.memory.writeU32(infoBuf + 8, 1);        // AffinityMask
        emu.memory.writeU32(infoBuf + 12, 8);       // BasePriority (NORMAL)
        emu.memory.writeU32(infoBuf + 16, program.pid);       // UniqueProcessId
        emu.memory.writeU32(infoBuf + 20, program.parentPid); // InheritedFromUniqueProcessId
        if (retLenPtr) emu.memory.writeU32(retLenPtr, size);
        return STATUS_SUCCESS;
      }
      case 1: { // ProcessQuotaLimits → QUOTA_LIMITS (28 bytes on 32-bit)
        // { PagedPoolLimit, NonPagedPoolLimit, MinimumWorkingSetSize, MaximumWorkingSetSize, PagefileLimit, TimeLimit(i64) }
        const size = 28;
        if (infoLen < size) return STATUS_INFO_LENGTH_MISMATCH;
        emu.memory.writeU32(infoBuf + 0, 0x20000000);   // PagedPoolLimit (512 MB)
        emu.memory.writeU32(infoBuf + 4, 0x01000000);   // NonPagedPoolLimit (16 MB)
        emu.memory.writeU32(infoBuf + 8, 0x00032000);   // MinimumWorkingSetSize (200 KB)
        emu.memory.writeU32(infoBuf + 12, 0x08000000);  // MaximumWorkingSetSize (128 MB)
        emu.memory.writeU32(infoBuf + 16, 0x20000000);  // PagefileLimit (512 MB)
        emu.memory.writeU32(infoBuf + 20, 0);            // TimeLimit low (no limit)
        emu.memory.writeU32(infoBuf + 24, 0);            // TimeLimit high
        if (retLenPtr) emu.memory.writeU32(retLenPtr, size);
        return STATUS_SUCCESS;
      }
      case ProcessDebugPort: {
        // Returns DWORD_PTR: 0 = not being debugged
        if (infoLen < 4) return STATUS_INFO_LENGTH_MISMATCH;
        emu.memory.writeU32(infoBuf, 0);
        if (retLenPtr) emu.memory.writeU32(retLenPtr, 4);
        return STATUS_SUCCESS;
      }
      case ProcessWow64Information: {
        // Returns ULONG_PTR: 0 = not WoW64
        if (infoLen < 4) return STATUS_INFO_LENGTH_MISMATCH;
        emu.memory.writeU32(infoBuf, 0);
        if (retLenPtr) emu.memory.writeU32(retLenPtr, 4);
        return STATUS_SUCCESS;
      }
      case ProcessDebugObjectHandle: {
        // Not being debugged — return STATUS_PORT_NOT_SET
        return 0xC0000353;
      }
      case ProcessDebugFlags: {
        // Returns ULONG: 1 = no debugger
        if (infoLen < 4) return STATUS_INFO_LENGTH_MISMATCH;
        emu.memory.writeU32(infoBuf, 1);
        if (retLenPtr) emu.memory.writeU32(retLenPtr, 4);
        return STATUS_SUCCESS;
      }
      default:
        console.warn(`[NTDLL] NtQueryInformationProcess: unhandled class ${infoClass}`);
        return STATUS_SUCCESS;
    }
  });

  // NtSetInformationProcess(ProcessHandle, ProcessInformationClass, ProcessInformation, ProcessInformationLength) → NTSTATUS
  ntdll.register('NtSetInformationProcess', 4, () => {
    const hProcess = emu.readArg(0);
    const infoClass = emu.readArg(1);
    console.log(`[NTDLL] NtSetInformationProcess handle=0x${hProcess.toString(16)} class=${infoClass}`);
    return STATUS_SUCCESS;
  });
}
