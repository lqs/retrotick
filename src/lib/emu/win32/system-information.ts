import type { Emulator } from '../emulator';
import { listProcesses, systemTimes, type ProcessEntry } from '../process-registry';

const STATUS_SUCCESS = 0, STATUS_INFO_LENGTH_MISMATCH = 0xC0000004, STATUS_INVALID_INFO_CLASS = 0xC0000003;
const SystemBasicInformation = 0, SystemPerformanceInformation = 2, SystemTimeOfDayInformation = 3, SystemProcessInformation = 5;
const SystemProcessorPerformanceInformation = 8, SystemFileCacheInformation = 21;
const PAGE_SIZE = 4096, FILETIME_PER_MS = 10000, FILETIME_EPOCH_MS = 11644473600000;
/** Without the I/O counters that Windows 2000 added */
const PROCESS_SIZE_NT4 = 0x88, PROCESS_SIZE = 0xB8, THREAD_SIZE = 0x40;
const THREAD_RUNNING = 2, THREAD_WAITING = 5, WAIT_USER_REQUEST = 6;
/** Pages when the browser does not say how much memory it has */
const PHYSICAL_PAGES = 65536;

interface BrowserMemory { jsHeapSizeLimit: number; usedJSHeapSize: number; totalJSHeapSize: number }
const browserMemory = (): BrowserMemory | undefined => (globalThis.performance as Performance & { memory?: BrowserMemory }).memory;

/** The time that nothing runs, as a process */
export const idleProcess = (emu: Emulator): ProcessEntry => {
  const { idle } = systemTimes(emu);
  return { pid: 0, parentPid: 0, name: 'System Idle Process', path: '', threads: [{ tid: 0, cpuMs: idle, waiting: false }], basePriority: 0, handleCount: 0, workingSetSize: 16384, cpuMs: idle, startedAt: 0 };
};

export function registerSystemInformation(emu: Emulator): void {
  const ntdll = emu.registerDll('NTDLL.DLL');
  let peakCommitment = 0; // pages

  const writeTime = (address: number, ms: number): void => {
    const time = Math.floor(ms * FILETIME_PER_MS);
    emu.memory.writeU32(address, time >>> 0);
    emu.memory.writeU32(address + 4, Math.floor(time / 0x100000000));
  };
  const writeDate = (address: number, date: number): void => { if (date) writeTime(address, date + FILETIME_EPOCH_MS); };
  const clear = (address: number, size: number): void => { for (let i = 0; i < size; i += 4) emu.memory.writeU32(address + i, 0); };

  /** The processes one after the other, each followed by its threads and its name */
  const writeProcesses = (buffer: number, length: number): { size: number; status: number } => {
    const processes = [idleProcess(emu), ...listProcesses(emu)], header = emu.windowsVersion.major < 5 ? PROCESS_SIZE_NT4 : PROCESS_SIZE;
    const sizes = processes.map(({ threads, name }) => (header + threads.length * THREAD_SIZE + (name.length + 1) * 2 + 7) & ~7);
    const size = sizes.reduce((sum, own) => sum + own, 0);
    if (length < size) return { size, status: STATUS_INFO_LENGTH_MISMATCH };
    let at = buffer;
    processes.forEach((process, i) => {
      const { pid, parentPid, name, threads, basePriority, handleCount, workingSetSize, cpuMs, startedAt } = process;
      const nameAt = at + header + threads.length * THREAD_SIZE;
      clear(at, header + threads.length * THREAD_SIZE);
      emu.memory.writeU32(at, i < processes.length - 1 ? sizes[i] : 0); // NextEntryOffset
      emu.memory.writeU32(at + 0x04, threads.length);
      writeDate(at + 0x20, startedAt);
      writeTime(at + (pid ? 0x28 : 0x30), cpuMs); // UserTime, or KernelTime when idle
      emu.memory.writeU16(at + 0x38, name.length * 2); // ImageName
      emu.memory.writeU16(at + 0x3A, name.length * 2 + 2);
      emu.memory.writeU32(at + 0x3C, nameAt);
      emu.memory.writeUTF16String(nameAt, name);
      emu.memory.writeU32(at + 0x40, basePriority);
      emu.memory.writeU32(at + 0x44, pid);
      emu.memory.writeU32(at + 0x48, parentPid);
      emu.memory.writeU32(at + 0x4C, handleCount);
      // Peak and present VirtualSize, WorkingSetSize and PagefileUsage, and PrivatePageCount
      for (const field of [0x58, 0x5C, 0x64, 0x68, 0x7C, 0x80, 0x84]) emu.memory.writeU32(at + field, workingSetSize);
      threads.forEach((thread, index) => {
        const to = at + header + index * THREAD_SIZE;
        writeTime(to + (pid ? 0x08 : 0x00), thread.cpuMs);
        writeDate(to + 0x10, startedAt);
        emu.memory.writeU32(to + 0x20, pid);
        emu.memory.writeU32(to + 0x24, thread.tid);
        emu.memory.writeU32(to + 0x28, basePriority);
        emu.memory.writeU32(to + 0x2C, basePriority);
        emu.memory.writeU32(to + 0x34, thread.waiting ? THREAD_WAITING : THREAD_RUNNING);
        if (thread.waiting) emu.memory.writeU32(to + 0x38, WAIT_USER_REQUEST);
      });
      at += sizes[i];
    });
    return { size, status: STATUS_SUCCESS };
  };

  const writePerformance = (buffer: number): void => {
    const browser = browserMemory();
    const used = browser?.usedJSHeapSize ?? listProcesses(emu).reduce((sum, { workingSetSize }) => sum + workingSetSize, 0);
    const physical = browser ? Math.floor(browser.jsHeapSizeLimit / PAGE_SIZE) : PHYSICAL_PAGES, committed = Math.max(1, Math.floor(used / PAGE_SIZE));
    const limit = browser ? Math.floor(browser.totalJSHeapSize / PAGE_SIZE) : physical * 2, pagedPool = Math.floor(committed / 8);
    peakCommitment = Math.max(peakCommitment, committed);
    writeTime(buffer, systemTimes(emu).idle);              // IdleProcessTime
    emu.memory.writeU32(buffer + 0x2C, physical - committed);  // AvailablePages
    emu.memory.writeU32(buffer + 0x30, committed);             // CommittedPages
    emu.memory.writeU32(buffer + 0x34, limit);                 // CommitLimit
    emu.memory.writeU32(buffer + 0x38, peakCommitment);        // PeakCommitment
    emu.memory.writeU32(buffer + 0x70, pagedPool);             // PagedPoolPages
    emu.memory.writeU32(buffer + 0x74, pagedPool >> 1);        // NonPagedPoolPages
  };

  /** Classes of a fixed size */
  const fixed: Record<number, { size: number; write: (buffer: number) => void }> = {
    [SystemBasicInformation]: { size: 44, write: buffer => {
      const browser = browserMemory();
      // TimerResolution, PageSize, NumberOfPhysicalPages, LowestPhysicalPageNumber, HighestPhysicalPageNumber,
      // AllocationGranularity, MinimumUserModeAddress, MaximumUserModeAddress, ActiveProcessorsAffinityMask, NumberOfProcessors
      const pages = browser ? Math.floor(browser.jsHeapSizeLimit / PAGE_SIZE) : PHYSICAL_PAGES;
      [0, 100144, PAGE_SIZE, pages, 1, pages, 0x10000, 0x10000, 0x7FFEFFFF, 1, 1].forEach((value, i) => emu.memory.writeU32(buffer + i * 4, value));
    } },
    [SystemPerformanceInformation]: { size: 312, write: writePerformance },
    [SystemTimeOfDayInformation]: { size: 32, write: buffer => {
      writeDate(buffer, Date.now() - performance.now()); // BootTime
      writeDate(buffer + 8, Date.now());
      writeTime(buffer + 16, new Date().getTimezoneOffset() * 60000);
    } },
    [SystemProcessorPerformanceInformation]: { size: 48, write: buffer => {
      const { idle, busy } = systemTimes(emu);
      writeTime(buffer, idle);
      writeTime(buffer + 8, idle); // KernelTime, which includes the idle time
      writeTime(buffer + 16, busy); // UserTime
    } },
    [SystemFileCacheInformation]: { size: 36, write: () => {} },
  };

  const query = (): number => { // (class, buffer, length, returnedLength)
    const kind = emu.readArg(0), buffer = emu.readArg(1), length = emu.readArg(2), returned = emu.readArg(3);
    let size: number, status = STATUS_SUCCESS;
    if (kind === SystemProcessInformation) ({ size, status } = writeProcesses(buffer, length));
    else {
      if (!fixed[kind]) { if (returned) emu.memory.writeU32(returned, 0); return STATUS_INVALID_INFO_CLASS; }
      ({ size } = fixed[kind]);
      if (length < size) status = STATUS_INFO_LENGTH_MISMATCH;
      else { clear(buffer, size); fixed[kind].write(buffer); }
    }
    if (returned) emu.memory.writeU32(returned, size);
    return status;
  };
  ntdll.register('NtQuerySystemInformation', 4, query);
  ntdll.register('ZwQuerySystemInformation', 4, query);
  ntdll.register('RtlGetNtVersionNumbers', 3, () => {
    const { major, minor, build } = emu.windowsVersion;
    [major, minor, (build | 0xF0000000) >>> 0].forEach((value, i) => { if (emu.readArg(i)) emu.memory.writeU32(emu.readArg(i), value); });
    return 0;
  });
}
