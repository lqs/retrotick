// KernelRuntime: owns the single v86 instance and the Windows kernel built on
// top of it — frame allocator, shared higher-half kernel, per-process address
// spaces, the int 0x2E API gate dispatcher, and ring3 process launch.
//
// M2 drives a single process; the structure (procs[]/current) extends to the
// concurrent multi-process scheduler in M6 without reshaping.

import { mustPaint, takePaint } from '../update-area';
import { InterruptControllers } from '../machine/pic';
import { FrameAllocator } from './frame';
import { AddressSpace, buildSharedKernelTables, type SharedKernel } from './addrspace';
import {
    installKernelImage, buildBootBios, installBootGdtPtr, patchFsBase, patchTssEsp0, INIT_ESP,
} from './kernel-stub';
import {
    PHYS_BOOT_PD, HALT_VA, CBRET_VA, LAUNCHER_VA, USER_SHIM_VA, TEB_VA_BASE, PEB_VA,
    PORT_API, PORT_PF, PORT_EXC, PORT_BOOT, PORT_CBRET, PORT_PREEMPT, VEC_CBRET, VEC_API,
    PTE_PRESENT, PTE_RW, PTE_USER, PTE_FRAME_MASK, PAGE_SIZE, PAGE_MASK, USER_MIN,
    VEC_IRQ_BASE, IRQ_PREEMPT, pteFlagsFromProtect, PAGE_READWRITE, PAGE_NOACCESS,
} from './kconst';
import { accessViolation, toWin32Exception, type Win32Exception } from './faults';
import type { V86Instance, V86Cpu } from './types';
import { useFastViews } from './fast-views';
import { KernelMemory, type KernelMemHost } from './kernel-adapters';
import { Thread } from '../thread';

export interface KThunkHandler {
    dll: string;
    name: string;
    stackBytes: number;
    handler: (cpu: V86Cpu) => number | undefined; // undefined ⇒ wrapper arranged park/stop
}

export type KProcState = 'new' | 'ready' | 'running' | 'blocked' | 'zombie';

export interface KCpuSnapshot {
    reg: Int32Array;   // 8 GPRs
    eip: number;
    eflags: number;
    fsBase: number;
    fpu: { st: Int32Array; top: number; empty: number; control: number; status: number; xmm: Int32Array };
}

/** How long a thread may keep the CPU while others are ready */
const QUANTUM_MS = 15;

/** Memory of a thread in its process, used again after it has ended */
interface ThreadMemory { tebVA: number; tlsArray: number; stackBase: number; stackSize: number }

export interface KProc {
    memory?: ThreadMemory; // none for main threads
    pid: number;
    cpuMs: number;      // time spent running
    tid: number;        // thread id (each schedulable entity; main thread tid = pid+1)
    as: AddressSpace;
    entryVA: number;
    userStackTop: number;
    tebVA: number;
    ring0StackTop: number;
    cbReturnVA: number;  // ring3 shim (`int 0x2F`) a synchronous wndproc RETs to
    state: KProcState;
    snap: KCpuSnapshot | null;   // saved CPU state while not running
    parkedR0esp: number;         // ring0 ESP where the blocked API's frame sits
    pendingRet: number | undefined; // API return value to deliver on resume
    // Nested-callback context captured when this thread blocked mid-callback, so a
    // resuming thread restores its OWN ring0 trap stack / live-handler frame rather
    // than inheriting whatever the thread that ran in the meantime left in the
    // (globally-shared) callback state. Null for a never-blocked or fresh thread.
    cbState: { apiR0esp: number; tssEsp0: number; handlerActive: boolean; handlerUserESP: number; wndProcDepth: number } | null;
    protect: Map<number, number>;   // pageVA → Win32 PAGE_* (VirtualProtect overrides)
    reserved: Map<number, number>;  // pageVA → size-marker for MEM_RESERVE-only ranges (AV until committed)
    parentPid: number;
    exitCode: number;
    waiters: KProc[];               // processes blocked in WaitForSingleObject on this one
    thunkSites: Map<number, number>; // int-0x2E return EIP → handler id (per-process: thunks share VAs across address spaces)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    emu?: any; // attached Emulator (set by kernel-bootstrap)
    urgent: boolean; // preempts other threads as soon as it is ready
    thread: Thread;  // message queue and wait state of this thread
    suspended: boolean;
}

// Max wall-clock a synchronous ring3 callback may spin the main thread before
// it's treated as a hung process and killed (keeps the tab responsive).
const CB_BUDGET_MS = 1500;
const nowMs = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// Ring3 callback-return shim: `int 0x2F ; jmp back-to-int`. A synchronous
// callback (wndproc) RETs here to trap into the cbret handler. The jmp targets
// the int (not self): a wndproc that returns one slot off (e.g. calc's window
// being DestroyWindow'd mid-wndproc lands execution at +2) would otherwise spin
// forever on `jmp $`, freezing the tab — here +2 jumps back to +0 and re-traps.
// A second pair at +4 traps through the API gate for callbacks run inline.
const USER_SHIM_BYTES = new Uint8Array([0xCD, VEC_CBRET, 0xEB, 0xFC, 0xCD, VEC_API, 0xEB, 0xFC]);
const TLS_SLOTS = 256;
const INLINE_RETURN_VA = USER_SHIM_VA + 4;

export interface KernelRuntimeOptions {
    memorySize?: number;
    wasmBytes?: ArrayBuffer | Uint8Array;
    wasmUrl?: string;
}

export class KernelRuntime implements KernelMemHost {
    emu!: V86Instance;
    cpu!: V86Cpu;
    frames!: FrameAllocator;
    shared!: SharedKernel;
    bootAS!: AddressSpace;
    memory!: KernelMemory;

    procs: KProc[] = [];
    current: KProc | null = null;
    private nextPid = 0x100;

    private thunkHandlers: (KThunkHandler | undefined)[] = [];
    private _inlineCalls = new WeakMap<KProc, { cont: number; esp: number; after?: (ret: number) => number | undefined }[]>();
    private _inlineReturnId = -1;
    private pendingLaunch: KProc | null = null;
    private memEnd = 0;

    private _mainLoop!: () => void;
    private _parked = false;        // CPU parked on HALT block, no process running
    private _accountedUntil = nowMs();
    private _idleMs = 0;
    private _stopRequested = false;
    private _pendingPark = false;
    private _parkRedirected = false;     // the parked call continues in the inline-return shim

    // Nested-callback (synchronous ring3 wndproc) state.
    private _apiR0esp = 0;       // outer api_entry ring0 frame base
    private _cbDepth = 0;        // nesting depth of in-flight callbacks
    private _cbReturnEax = 0;    // last wndproc return value captured at cbret
    private _calledProc: KProc | null = null; // waiting thread that runs a callback for another one
    private _handlerActive = false;  // true only while synchronously inside h.handler()
    private _handlerUserESP = 0;     // the live user ESP at the current handler's entry
    private pic!: InterruptControllers;
    private _sliceStart = 0;         // when the running thread got the CPU
    private _cbBusy = false;         // true while synchronously running a callback's _mainLoop
    private _tssEsp0 = 0;            // mirror of TSS.ESP0 — current ring0 trap stack top

    constructor(private opts: KernelRuntimeOptions = {}) {}

    get currentAS(): AddressSpace { return this.current?.as ?? this.bootAS; }

    async init(): Promise<void> {
        let wasmBytes: Uint8Array;
        if (this.opts.wasmBytes) wasmBytes = this.opts.wasmBytes instanceof Uint8Array ? this.opts.wasmBytes : new Uint8Array(this.opts.wasmBytes);
        else if (this.opts.wasmUrl) wasmBytes = new Uint8Array(await (await fetch(this.opts.wasmUrl)).arrayBuffer());
        else throw new Error('KernelRuntime: provide wasmBytes or wasmUrl');

        const { V86 } = await import('v86');
        // One shared guest physical memory backs ALL processes (the kernel is a
        // single v86 instance). 64MB is tight for real XP-era apps; 1GB matches a
        // well-specced XP machine and leaves ample headroom for memory-hungry apps.
        // (Demand-paged, so unmapped VA costs no physical frames.)
        this.memEnd = this.opts.memorySize ?? 1024 * 1024 * 1024;
        const wasmBuf = wasmBytes;
        this.emu = new (V86 as unknown as new (o: unknown) => V86Instance)({
            bios: { buffer: buildBootBios().buffer },
            memory_size: this.memEnd,
            vga_memory_size: 1 * 1024 * 1024,
            autostart: false, log_level: 0,
            disable_keyboard: true, disable_mouse: true, disable_speaker: true,
            wasm_fn: async (env: WebAssembly.Imports) => (await WebAssembly.instantiate(wasmBuf as BufferSource, env) as WebAssembly.WebAssemblyInstantiatedSource).instance.exports,
        });
        await new Promise<void>((resolve) => this.emu.add_listener('emulator-loaded', () => resolve()));
        this.cpu = this.emu.v86.cpu;
        useFastViews(this.cpu);
        this._mainLoop = (this.cpu as unknown as { main_loop: () => void }).main_loop;

        // The kernel uses one interrupt of its own to take the CPU from a running thread
        this.pic = new InterruptControllers(this.cpu, VEC_IRQ_BASE, 1 << IRQ_PREEMPT);
        const deviceTimers = this.cpu.run_hardware_timers.bind(this.cpu);
        this.cpu.run_hardware_timers = (...args: unknown[]) => {
            if (this.shouldPreempt()) this.pic.raise(IRQ_PREEMPT);
            return deviceTimers(...args);
        };

        // Kernel image + boot GDT pointer + page tables.
        installKernelImage(this.emu);
        installBootGdtPtr(this.emu);
        this.frames = new FrameAllocator(this.emu, this.memEnd);
        this.shared = buildSharedKernelTables(this.emu, this.frames);
        this.bootAS = new AddressSpace(this.emu, this.frames, this.shared, PHYS_BOOT_PD);
        this.bootAS.addBootIdentity(16);

        this.memory = new KernelMemory(this);
        this.emu.screen_adapter = { pause: () => {}, continue: () => {} };
        this.installTraps();
    }

    // -- Process management ---------------------------------------------------
    createProcess(): KProc {
        const as = new AddressSpace(this.emu, this.frames, this.shared);
        // If this AS is the one the CPU is currently running on, a PTE change must
        // flush the WASM TLB (e.g. CreateThread / VirtualAlloc adding pages to a live
        // process — the CPU would otherwise read a stale frame for the changed page).
        as.onMutate = () => { if (this.current?.as === as) { this.cpu.full_clear_tlb(); this.memory.invalidate(); } };
        // Map the per-process ring3 callback-return shim page.
        as.mapRange(USER_SHIM_VA, 1, PTE_PRESENT | PTE_RW | PTE_USER);
        as.writeBytes(USER_SHIM_VA, USER_SHIM_BYTES);
        const proc: KProc = {
            pid: this.nextPid, tid: this.nextPid + 1, as,
            entryVA: 0, userStackTop: 0, tebVA: 0,
            ring0StackTop: this.shared.allocStack(),
            cbReturnVA: USER_SHIM_VA,
            state: 'new', snap: null, parkedR0esp: 0, pendingRet: undefined, cbState: null,
            protect: new Map(), reserved: new Map(),
            parentPid: 0, exitCode: 0, waiters: [], cpuMs: 0, thunkSites: new Map(),
            urgent: false, thread: new Thread(this.nextPid + 1), suspended: false,
        };
        if (this._inlineReturnId < 0) {
            this._inlineReturnId = this.registerThunk({ dll: 'KERNEL', name: 'INLINE_RETURN', stackBytes: 0, handler: () => this.finishInline() });
        }
        this.registerThunkSite(proc, INLINE_RETURN_VA + 2, this._inlineReturnId);
        this.nextPid += 4;
        this.procs.push(proc);
        return proc;
    }

    /** Mark the process to launch when high_init hands off via PORT_BOOT. */
    setFirstLaunch(proc: KProc): void { this.pendingLaunch = proc; }

    // Set by kernel-bootstrap: builds a full child process (emu + DLLs + PE) on
    // this runtime. Used by CreateProcess for real process spawning.
    spawnFn: ((ab: ArrayBuffer, name: string, args: string, parentPid: number) => KProc) | null = null;
    /** Fired synchronously when a process is fully set up (before it runs). The
     *  UI / test harness uses it to attach per-process I/O (console, canvas). */
    onProcessCreated: ((proc: KProc) => void) | null = null;
    spawn(ab: ArrayBuffer, name: string, args: string, parentPid: number): KProc | null {
        return this.spawnFn ? this.spawnFn(ab, name, args, parentPid) : null;
    }

    /** WaitForSingleObject on a process handle: returns false if the child has
     *  already exited (caller returns WAIT_OBJECT_0 immediately), else records
     *  the current process as a waiter and parks it until the child exits. */
    waitForProcess(child: KProc): boolean {
        if (child.state === 'zombie') return false;
        if (this.current && !child.waiters.includes(this.current)) child.waiters.push(this.current);
        this.requestPark();
        return true;
    }
    procByPid(pid: number): KProc | undefined { return this.procs.find(p => p.pid === pid); }

    private nextTebIndex = 1; // index 0 = a process's main-thread TEB at TEB_VA_BASE
    private nextTid = 0x400;
    private _pendingThreadExit = false;
    requestThreadExit(exitCode: number): void {
        if (this.current) this.current.exitCode = exitCode;
        this._pendingThreadExit = true;
    }

    /** CreateThread: a thread is a schedulable entity sharing its process's
     *  address space + Emulator view, with its own ring0/ring3 stack, TEB, and
     *  CPU snapshot. Enqueued 'new'; the scheduler launches it via the ring3
     *  launcher (ECX=entry, EDX=stack-with-param). */
    createThread(parent: KProc, entry: number, param: number, stackSize = 0x100000, suspended = false): KProc {
        const as = parent.as;
        const { memory, reused } = this.allocThreadMemory(parent, stackSize);
        const t: KProc = {
            pid: parent.pid, tid: this.nextTid++, as, emu: parent.emu,
            protect: parent.protect, reserved: parent.reserved,
            parentPid: parent.parentPid, exitCode: 0, waiters: [], cpuMs: 0, thunkSites: parent.thunkSites,
            cbReturnVA: parent.cbReturnVA,
            ring0StackTop: this.shared.allocStack(),
            memory, tebVA: memory.tebVA,
            entryVA: entry, userStackTop: 0,
            state: 'new', snap: null, parkedR0esp: 0, pendingRet: undefined, cbState: null,
            urgent: false, thread: new Thread(this.nextTid - 1), suspended,
        };
        parent.emu.threads.push(t.thread);
        // Ring3 stack (top page mapped now; rest demand-paged). Initial frame:
        // [esp] = thread-exit shim (cbReturnVA), [esp+4] = param.
        const { stackBase, tlsArray } = memory;
        const stackTop = (stackBase + stackSize) >>> 0;
        if (reused) {
            as.writeBytes(t.tebVA, new Uint8Array(PAGE_SIZE));
            parent.emu.memory.copyFrom(tlsArray, new Uint8Array(TLS_SLOTS * 4));
        } else {
            as.mapRange(stackTop - PAGE_SIZE, 1, PTE_PRESENT | PTE_RW | PTE_USER);
            as.mapRange(t.tebVA, 1, PTE_PRESENT | PTE_RW | PTE_USER);
        }
        as.writeU32(stackTop - 8, parent.cbReturnVA); // ThreadProc return → exit shim
        as.writeU32(stackTop - 4, param);
        t.userStackTop = (stackTop - 8) >>> 0;
        // Minimal TEB for the thread.
        as.writeU32(t.tebVA + 0x00, 0xFFFFFFFF);  // SEH chain head
        as.writeU32(t.tebVA + 0x04, stackTop);     // stack base
        as.writeU32(t.tebVA + 0x08, stackBase);    // stack limit
        as.writeU32(t.tebVA + 0x18, t.tebVA);      // self
        as.writeU32(t.tebVA + 0x20, t.pid);
        as.writeU32(t.tebVA + 0x24, t.tid);
        as.writeU32(t.tebVA + 0x2C, tlsArray);
        as.writeU32(t.tebVA + 0x30, PEB_VA);       // PEB
        parent.emu._initThreadTls?.(t.tebVA);
        this.procs.push(t);
        return t;
    }

    private freeThreadMemory = new WeakMap<AddressSpace, ThreadMemory[]>();

    private allocThreadMemory(parent: KProc, stackSize: number): { memory: ThreadMemory; reused: boolean } {
        const free = this.freeThreadMemory.get(parent.as) ?? [];
        const index = free.findIndex(m => m.stackSize === stackSize);
        if (index >= 0) return { memory: free.splice(index, 1)[0], reused: true };
        // TEBs descend a page at a time from TEB_VA_BASE (0x7FFDE000), around the
        // callback-return shim page that sits in that descent.
        while (((TEB_VA_BASE - this.nextTebIndex * PAGE_SIZE) >>> 0) === USER_SHIM_VA) this.nextTebIndex++;
        const tebVA = (TEB_VA_BASE - this.nextTebIndex++ * PAGE_SIZE) >>> 0;
        const memory = {
            tebVA, stackSize,
            tlsArray: parent.emu.allocHeap(TLS_SLOTS * 4) as number,
            stackBase: (parent.emu.allocVirtual(0, stackSize) as number) >>> 0,
        };
        return { memory, reused: false };
    }

    /** The thread has ended: its stacks and TEB are free for the next one */
    private endThread(t: KProc): void {
        if (t.state === 'zombie') return;
        t.state = 'zombie';
        this.shared.freeStack(t.ring0StackTop);
        if (!t.memory) return;
        const free = this.freeThreadMemory.get(t.as) ?? [];
        free.push(t.memory);
        this.freeThreadMemory.set(t.as, free);
    }

    /** ExitThread: terminate one thread; the process lives on while other
     *  threads remain. If it was the last thread, the process exits. */
    exitThread(t: KProc): void {
        this.retireThread(t);
        const siblings = this.procs.filter(p => p.pid === t.pid && p.state !== 'zombie');
        if (siblings.length === 0) { if (t.emu) t.emu.exitedNormally = true; this.exitCurrent(); return; }
        const next = this.pickNext();
        if (next) this.runProc(next, false); else this.goIdle();
    }

    private retireThread(t: KProc): void {
        this.endThread(t);
        setTimeout(() => t.emu?._waitObjectsChanged?.(), 0); // once another thread has the CPU
        const threads: Thread[] = t.emu?.threads ?? [];
        if (threads.includes(t.thread)) threads.splice(threads.indexOf(t.thread), 1);
    }

    /** TerminateThread: end a thread wherever it is */
    terminateThread(t: KProc, exitCode: number): void {
        if (t.state === 'zombie') return;
        if (t === this.current) { this.requestThreadExit(exitCode); return; }
        t.exitCode = exitCode;
        this.retireThread(t);
    }

    registerThunk(h: KThunkHandler): number {
        const id = this.thunkHandlers.length;
        this.thunkHandlers.push(h);
        return id;
    }

    // Map a thunk's int-0x2E return EIP (thunkVA+2) → handler id, PER PROCESS:
    // processes share thunk VAs across separate address spaces, so a global map
    // would collide. The dispatcher identifies the API by this EIP instead of a
    // register, so the thunk needn't clobber any guest register (EH helpers read
    // EAX/ECX as inputs).
    registerThunkSite(proc: KProc, retEip: number, id: number): void { proc.thunkSites.set(retEip >>> 0, id); }

    // -- Traps ----------------------------------------------------------------
    private installTraps(): void {
        const cpu = this.cpu;
        const dev = { name: 'kernel' };

        // high_init → switch CR3 to first process PD, hand launcher its args.
        cpu.io.register_write(PORT_BOOT, dev, () => {
            const proc = this.pendingLaunch;
            if (!proc) { console.error('[kernel] PORT_BOOT with no pending launch'); return; }
            this.switchTo(proc);
            proc.state = 'running';
            cpu.reg32[1] = proc.entryVA | 0;       // ECX = entry
            cpu.reg32[2] = proc.userStackTop | 0;  // EDX = user ESP
        });

        // int 0x2E API dispatch. The handler runs in ring0 (kernel stack), but
        // Win32 handlers read stdcall args relative to the *user* ESP. The
        // ring3 trap frame on the kernel stack holds the user context: EIP@+32,
        // CS@+36, EFLAGS@+40, ESP@+44, SS@+48 (above the 32-byte pushal frame).
        // Present userESP/userEIP to the handler, then restore the ring0
        // context so api_entry's popal/iret return to ring3 correctly.
        cpu.io.register_write(PORT_API, dev, () => {
            const r0esp = cpu.reg32[4] >>> 0;
            const userESP = this.currentAS.readU32(r0esp + 44);
            const userEIP = this.currentAS.readU32(r0esp + 32);
            // Identify the API by the trap return EIP (thunkVA+2), not a register,
            // so guest registers (EAX/ECX read as inputs by EH helpers) are intact.
            const id = this.current?.thunkSites.get(userEIP >>> 0) ?? -1;
            const h = id >= 0 ? this.thunkHandlers[id] : undefined;
            if (!h) { console.error(`[kernel] no thunk handler for retEIP=0x${(userEIP>>>0).toString(16)}`); this.writeRetEaxAt(r0esp, 0); return; }
            const ring0EIP = cpu.instruction_pointer[0];
            cpu.reg32[4] = userESP | 0;
            cpu.instruction_pointer[0] = userEIP | 0;
            // Mark that we're synchronously inside a live API handler with a known
            // user ESP + ring0 frame. A synchronous callback (callWndProc) invoked
            // from here is genuine SendMessage-style nesting and runs on a ring0
            // sub-stack below this frame. Save/restore all three so a sibling
            // callback after this handler returns sees the OUTER live frame, not a
            // stale deeper one (which would push the sub-stack out of bounds).
            const prevHandlerActive = this._handlerActive, prevHandlerUserESP = this._handlerUserESP, prevApiR0esp = this._apiR0esp;
            this._handlerActive = true; this._handlerUserESP = userESP >>> 0; this._apiR0esp = r0esp;
            let ret: number | undefined;
            try { ret = h.handler(cpu); }
            catch (e) { console.error(`[kernel] ${h.dll}:${h.name} threw:`, e); ret = 0; }
            this._handlerActive = prevHandlerActive; this._handlerUserESP = prevHandlerUserESP; this._apiR0esp = prevApiR0esp;
            // Capture the handler's resulting guest context: a "redirect" handler
            // (e.g. MSVCRT _EH_prolog) returns undefined after rewriting the guest
            // EIP/ESP/regs to divert control flow rather than RET normally.
            const gEip = cpu.instruction_pointer[0] >>> 0;
            const gEsp = cpu.reg32[4] >>> 0, gEdx = cpu.reg32[2];
            // Restore ring0 context so api_entry's popal/iret run on the kernel frame.
            cpu.reg32[4] = r0esp | 0;
            cpu.instruction_pointer[0] = ring0EIP | 0;

            if (this._stopRequested) { this._stopRequested = false; this.exitCurrent(); return; } // ExitProcess
            if (this._pendingThreadExit) { this._pendingThreadExit = false; if (this.current) this.exitThread(this.current); return; } // ExitThread
            if (ret !== undefined) { // normal; 64-bit results have their upper half in EDX
                this.writeRetEaxAt(r0esp, ret);
                this.currentAS.writeU32(r0esp + 20, gEdx >>> 0);
                return;
            }
            const parking = this._pendingPark, redirected = !parking || this._parkRedirected;
            this._pendingPark = this._parkRedirected = false;
            if (!redirected) { this.blockCurrent(); return; } // async wait
            // Redirect: resume ring3 at the handler-set EIP/ESP with its register
            // state. Propagate into the outer iret frame + pushal slots so the
            // popal/iret lands there.
            const as = this.currentAS;
            as.writeU32(r0esp + 32, gEip);   // return EIP
            as.writeU32(r0esp + 44, gEsp);   // user ESP
            const [eax, ecx, edx, ebx, , ebp, esi, edi] = cpu.reg32; // ESP is the ring0 one again
            as.writeU32(r0esp + 28, eax);
            as.writeU32(r0esp + 24, ecx);
            as.writeU32(r0esp + 20, edx);
            as.writeU32(r0esp + 16, ebx);
            as.writeU32(r0esp + 8, ebp);
            as.writeU32(r0esp + 4, esi);
            as.writeU32(r0esp + 0, edi);
            if (parking) this.blockCurrent();
        });

        // #PF — M2 policy: lazily commit any user-space page RW. (M3 adds VAD.)
        // Wrapped so a fault-handler error (e.g. frame-pool exhaustion from a
        // runaway commit) halts cleanly instead of throwing across main_loop
        // and corrupting the WASM stack.
        cpu.io.register_write(PORT_PF, dev, () => {
            const va = cpu.cr[2] >>> 0;
            // #PF error code sits below the pushal frame: [r0esp+32].
            const r0esp = cpu.reg32[4] >>> 0;
            let err = 0;
            try { err = this.currentAS.readU32(r0esp + 32); } catch { /* ignore */ }
            const present = (err & 1) !== 0, write = (err & 2) !== 0;
            const proc = this.current;
            try {
                if (va < USER_MIN) {
                    return this.accessViolation(va, write, 'null-guard'); // NULL/near-NULL deref
                }
                if (va >= 0x80000000) {
                    return this.accessViolation(va, write, 'kernel-range');
                }
                if (present && write) {
                    // Write to a present, read-only page (VirtualProtect READONLY).
                    return this.accessViolation(va, write, 'write-to-readonly');
                }
                const pageVA = va & ~PAGE_MASK;
                if (proc && proc.reserved.has(pageVA) && !proc.protect.has(pageVA)) {
                    // Reserved (MEM_RESERVE) but not committed → AV.
                    return this.accessViolation(va, write, 'reserved-uncommitted');
                }
                // Demand-commit, honoring any VirtualProtect/VirtualAlloc protection.
                const win32 = proc?.protect.get(pageVA);
                const flags = win32 !== undefined ? pteFlagsFromProtect(win32) : (PTE_PRESENT | PTE_RW | PTE_USER);
                if (flags === 0) return this.accessViolation(va, write, 'no-access');
                this.currentAS.ensureMapped(va, flags);
                cpu.full_clear_tlb();
                this.memory.invalidate();
            } catch (e) {
                console.error(`[kernel-#PF] fault handler error at VA=0x${va.toString(16)}:`, (e as Error).message);
                this.exitCurrent();
            }
        });

        cpu.io.register_write(PORT_EXC, dev, () => {
            const vector = cpu.reg32[0] & 0xFF;
            const r0esp = cpu.reg32[4] >>> 0, as = this.currentAS;
            const eip = as.readU32(r0esp + 36), cs = as.readU32(r0esp + 40);
            if ((cs & 3) === 0) {
                console.error(`[kernel-exc] exception ${vector} in the kernel at 0x${eip.toString(16)}`);
                this.exitCurrent();
                return;
            }
            this.raiseException(toWin32Exception(vector, eip, addr => this.memory.readU8(addr)));
        });
        // The thread was interrupted in ring3; its frame looks like that of an API call
        cpu.io.register_write(PORT_PREEMPT, dev, () => {
            this.pic.endOfInterrupt(IRQ_PREEMPT);
            if (this.shouldPreempt()) this.blockCurrent('ready');
        });
        // Callback-return: a synchronously-invoked ring3 wndproc returned to its
        // shim, which did `int 0x2F`. EAX holds the wndproc result; capture it
        // and drop a nesting level (the cbret stub then HLTs, ending main_loop).
        cpu.io.register_write(PORT_CBRET, dev, () => {
            if (this._cbDepth > 0) {
                // Nested wndproc/callback returned.
                this._cbReturnEax = cpu.reg32[0] >>> 0;
                this._cbDepth--;
            } else if (this.current) {
                // A ThreadProc returned to its exit shim → terminate the thread.
                this.current.exitCode = cpu.reg32[0] >>> 0;
                this.exitThread(this.current);
            }
        });
    }

    /** Switch the active process (CR3 + FS base + ring0 stack + caches). */
    switchTo(proc: KProc): void {
        this.current = proc;
        if (proc.emu) proc.emu.currentThread = proc.thread;
        this.cpu.cr[3] = proc.as.pdPhys | 0;
        this.cpu.full_clear_tlb();
        this.memory.invalidate();
        patchFsBase(this.emu, proc.tebVA);
        if (this.cpu.segment_offsets) this.cpu.segment_offsets[4] = proc.tebVA | 0;
        this._tssEsp0 = (proc.ring0StackTop || INIT_ESP) >>> 0;
        patchTssEsp0(this.emu, this._tssEsp0);
    }

    private writeRetEaxAt(r0esp: number, val: number): void {
        // Return value lands in the pushal EAX slot ([ring0 esp + 28]); popal
        // in api_entry then restores it before iret to ring3.
        this.currentAS.writeU32(r0esp + 28, val >>> 0);
    }

    // -- Memory protection (M3) ----------------------------------------------

    private accessViolation(va: number, write: boolean, reason: string): void {
        const eip = this.currentAS.readU32((this.cpu.reg32[4] >>> 0) + 36);
        this.raiseException(accessViolation(va, write, eip, reason));
    }

    /** Report a CPU exception to the program. If the
     *  faulting thread has an SEH handler chain, dispatch the exception to it (as
     *  NT's KiUserExceptionDispatcher does) — many programs deliberately fault
     *  near-NULL inside __try/__except and expect to catch it. Only when no handler
     *  exists (or dispatch can't be set up) is the process terminated. */
    private raiseException(exception: Win32Exception): void {
        const as = this.currentAS;
        const r0esp = this.cpu.reg32[4] >>> 0;
        // iret frame: EFLAGS@+44, user ESP@+48.
        let faultFlags = 0x202, faultEsp = 0;
        try { faultFlags = as.readU32(r0esp + 44); faultEsp = as.readU32(r0esp + 48); } catch { /* */ }
        const proc = this.current;
        let head = 0xFFFFFFFF, headHandler = 0;
        if (proc) {
            try {
                head = as.readU32(proc.tebVA);
                // A valid registration's handler ([head+4]) is a code address. If it
                // points into the NULL guard (0 / near-NULL), the chain is bogus or
                // was corrupted by the very fault we're handling — don't dispatch to
                // it (that would jump to ~0 and fault again forever); terminate.
                if (head !== 0xFFFFFFFF && head !== 0) headHandler = as.readU32((head + 4) >>> 0) >>> 0;
            } catch { /* */ }
        }
        const hasSeh = head !== 0xFFFFFFFF && head !== 0 && headHandler >= USER_MIN;
        const emu = proc?.emu;
        if (hasSeh && emu?.raiseSehException && this.dispatchToSeh(proc!, exception, faultEsp, faultFlags, r0esp)) {
            console.log(`[SEH] ${exception.reason} at 0x${exception.address.toString(16)}`);
            return; // dispatched to the guest's SEH handler — the faulting instruction does not resume
        }
        const where = `0x${exception.address.toString(16)}`;
        console.error(`[kernel-exc] ${exception.reason} EIP=${where} pid=${proc?.pid} (SEH ${hasSeh ? 'present but dispatch failed' : 'absent'}) — terminating`);
        if (emu && !emu.haltReason) emu.haltReason = `${exception.reason} at ${where}`;
        this.exitCurrent();
    }

    /** Set the live CPU to the faulting USER context, build the exception via the
     *  emu's SEH machinery (which pushes the first handler's call onto the user
     *  stack + sets EIP=handler), then propagate that into the #PF iret frame so
     *  pf_entry's popal/iret lands at the handler in ring3. Returns false if no
     *  handler was actually dispatched (caller then terminates). */
    private dispatchToSeh(proc: KProc, exception: Win32Exception, faultEsp: number, faultFlags: number, r0esp: number): boolean {
        const cpu = this.cpu, as = this.currentAS;
        const emu = proc.emu;
        const ring0EIP = cpu.instruction_pointer[0] >>> 0;
        // Live CPU ← faulting user context (pushal slots EDI@+0..EAX@+28).
        cpu.reg32[7] = as.readU32(r0esp + 0) | 0;   // EDI
        cpu.reg32[6] = as.readU32(r0esp + 4) | 0;   // ESI
        cpu.reg32[5] = as.readU32(r0esp + 8) | 0;   // EBP
        cpu.reg32[3] = as.readU32(r0esp + 16) | 0;  // EBX
        cpu.reg32[2] = as.readU32(r0esp + 20) | 0;  // EDX
        cpu.reg32[1] = as.readU32(r0esp + 24) | 0;  // ECX
        cpu.reg32[0] = as.readU32(r0esp + 28) | 0;  // EAX
        cpu.reg32[4] = faultEsp | 0;
        cpu.instruction_pointer[0] = exception.address | 0;
        try { cpu.flags[0] = faultFlags | 0; } catch { /* */ }

        try {
            emu.raiseSehException(exception.code, 0, exception.params, exception.address >>> 0);
        } catch (e) {
            console.error('[kernel-exc] SEH dispatch threw:', e);
            cpu.instruction_pointer[0] = ring0EIP | 0; cpu.reg32[4] = r0esp | 0;
            return false;
        }
        if (emu.halted) { emu.halted = false; cpu.instruction_pointer[0] = ring0EIP | 0; cpu.reg32[4] = r0esp | 0; return false; }

        // Capture the handler-call context the emu set up, then restore ring0 so
        // pf_entry's popal/iret runs on the kernel frame.
        const gEip = cpu.instruction_pointer[0] >>> 0, gEsp = cpu.reg32[4] >>> 0;
        const gReg = [cpu.reg32[0], cpu.reg32[1], cpu.reg32[2], cpu.reg32[3], cpu.reg32[5], cpu.reg32[6], cpu.reg32[7]];
        cpu.reg32[4] = r0esp | 0; cpu.instruction_pointer[0] = ring0EIP | 0;
        // Propagate into the #PF iret frame (EIP@+36, ESP@+48) + pushal slots.
        as.writeU32(r0esp + 36, gEip);
        as.writeU32(r0esp + 48, gEsp);
        as.writeU32(r0esp + 28, gReg[0]); // EAX
        as.writeU32(r0esp + 24, gReg[1]); // ECX
        as.writeU32(r0esp + 20, gReg[2]); // EDX
        as.writeU32(r0esp + 16, gReg[3]); // EBX
        as.writeU32(r0esp + 8, gReg[4]);  // EBP
        as.writeU32(r0esp + 4, gReg[5]);  // ESI
        as.writeU32(r0esp + 0, gReg[6]);  // EDI
        return true;
    }

    /** VirtualProtect: set protection for a committed range; returns the
     *  previous protection of the first page. */
    kSetProtect(va: number, size: number, win32: number): number {
        const proc = this.current; if (!proc) return PAGE_READWRITE;
        const first = va & ~PAGE_MASK;
        const old = proc.protect.get(first) ?? PAGE_READWRITE;
        const flags = pteFlagsFromProtect(win32);
        for (let p = first; p < va + size; p += PAGE_SIZE) {
            proc.protect.set(p, win32);
            const pte = proc.as.getPTE(p);
            if (pte & PTE_PRESENT) proc.as.setPTE(p, flags === 0 ? 0 : (pte & PTE_FRAME_MASK) | flags);
        }
        this.cpu.full_clear_tlb(); this.memory.invalidate();
        return old;
    }

    /** VirtualAlloc MEM_RESERVE: mark a range reserved (AV until committed). */
    kReserve(va: number, size: number): void {
        const proc = this.current; if (!proc) return;
        for (let p = va & ~PAGE_MASK; p < va + size; p += PAGE_SIZE) proc.reserved.set(p, 1);
    }

    /** VirtualAlloc MEM_COMMIT: mark a range committed with the given protection
     *  (pages demand-map on first access with that protection). */
    kCommit(va: number, size: number, win32: number): void {
        const proc = this.current; if (!proc) return;
        for (let p = va & ~PAGE_MASK; p < va + size; p += PAGE_SIZE) { proc.protect.set(p, win32); proc.reserved.delete(p); }
    }

    /** VirtualFree: decommit (unmap) or release a range. */
    kFree(va: number, size: number, type: number): void {
        const proc = this.current; if (!proc || size <= 0) return;
        const MEM_RELEASE = 0x8000;
        for (let p = va & ~PAGE_MASK; p < va + size; p += PAGE_SIZE) {
            proc.protect.delete(p);
            if (type & MEM_RELEASE) proc.reserved.delete(p);
            const pte = proc.as.getPTE(p);
            if (pte & PTE_PRESENT) { proc.as.setPTE(p, 0); this.frames.decref(pte & PTE_FRAME_MASK); }
        }
        this.cpu.full_clear_tlb(); this.memory.invalidate();
    }

    /** VirtualQuery: classify an address → MEM_COMMIT / MEM_RESERVE / MEM_FREE. */
    kQuery(va: number): { state: number; protect: number } {
        const proc = this.current;
        const page = va & ~PAGE_MASK;
        const MEM_COMMIT = 0x1000, MEM_RESERVE = 0x2000, MEM_FREE = 0x10000;
        if (proc) {
            const pte = proc.as.getPTE(page);
            if ((pte & PTE_PRESENT) || proc.protect.has(page)) return { state: MEM_COMMIT, protect: proc.protect.get(page) ?? PAGE_READWRITE };
            if (proc.reserved.has(page)) return { state: MEM_RESERVE, protect: 0 };
        }
        return { state: MEM_FREE, protect: PAGE_NOACCESS };
    }

    // -- Async park / resume --------------------------------------------------
    /** The ring3 shim address a synchronously-invoked wndproc returns to.
     *  emu-exec's callStdcall pushes this as the callback's return EIP. */
    get cbReturnVA(): number { return this.current?.cbReturnVA ?? CBRET_VA; }

    /** Called by a handler wrapper to request an async wait (GetMessage, etc.). */
    private get _idle(): boolean { return this._parked; }
    private set _idle(parked: boolean) { this.accountTime(); this._parked = parked; }

    /** Charge the time since the last call to the running thread, or to nobody while parked */
    private accountTime(): void {
        const now = nowMs();
        const elapsed = now - this._accountedUntil;
        this._accountedUntil = now;
        if (this._parked || !this.current) this._idleMs += elapsed;
        else this.current.cpuMs += elapsed;
    }
    /** Milliseconds the CPU has been idle, and busy, since the kernel started */
    cpuTimes(): { idle: number; busy: number } {
        this.accountTime();
        return { idle: this._idleMs, busy: this.procs.reduce((sum, p) => sum + p.cpuMs, 0) };
    }

    requestPark(): void { this._pendingPark = true; }
    isParked(): boolean { return this._idle; }

    /** True if blocking the current thread would let ANOTHER thread make progress
     *  (a ready/new sibling exists). When true, a blocking API inside a nested
     *  callback (wndProcDepth>0) can genuinely park instead of returning a stub —
     *  the cooperative scheduler runs the sibling (e.g. taskmgr's worker thread
     *  that the UI thread WaitForSingleObject's on) and resumes us when woken. */
    canBlock(): boolean { return this.pickNext() !== null; }

    // -- Cooperative scheduler (one logical CPU; switch at blocking points) ----

    private captureSnap(): KCpuSnapshot {
        return {
            reg: Int32Array.from(this.cpu.reg32.subarray(0, 8)),
            eip: this.cpu.instruction_pointer[0] >>> 0,
            eflags: this.cpu.flags[0],
            fsBase: this.cpu.segment_offsets ? (this.cpu.segment_offsets[4] >>> 0) : 0,
            fpu: {
                st: this.cpu.fpu_st.slice(), top: this.cpu.fpu_stack_ptr[0], empty: this.cpu.fpu_stack_empty[0],
                control: this.cpu.fpu_control_word[0], status: this.cpu.fpu_status_word[0], xmm: this.cpu.reg_xmm32s.slice(),
            },
        };
    }
    private restoreSnap(s: KCpuSnapshot): void {
        this.cpu.reg32.set(s.reg);
        this.cpu.instruction_pointer[0] = s.eip | 0;
        this.cpu.flags[0] = s.eflags | 0;
        this.cpu.fpu_st.set(s.fpu.st);
        this.cpu.fpu_stack_ptr[0] = s.fpu.top;
        this.cpu.fpu_stack_empty[0] = s.fpu.empty;
        this.cpu.fpu_control_word[0] = s.fpu.control;
        this.cpu.fpu_status_word[0] = s.fpu.status;
        this.cpu.reg_xmm32s.set(s.fpu.xmm);
        if (this.cpu.segment_offsets) this.cpu.segment_offsets[4] = s.fsBase | 0;
    }
    private procByEmu(emu: unknown): KProc | undefined {
        return this.procs.find(p => p.emu === emu && p.state !== 'zombie') ?? this.procs.find(p => p.emu === emu);
    }
    /** Thread that JS code acting for `emu` works in: the one inside an API call, else the main one */
    private callingProc(emu: unknown): KProc | null {
        if (!emu || (this._handlerActive && this.current?.emu === emu)) return this.current;
        return this.procByEmu(emu) ?? this.current;
    }

    /** True while the running thread has had its turn and another one could go on.
     *  Synchronous callbacks run to completion, as JS waits for their result. */
    private shouldPreempt(): boolean {
        if (this._cbBusy || this._idle || this.current?.state !== 'running') return false;
        const next = this.pickNext();
        return !!next && (next.urgent || nowMs() - this._sliceStart > QUANTUM_MS);
    }

    /** Next runnable process, urgent ones first, then round-robin from after `current`. */
    private pickNext(): KProc | null {
        const n = this.procs.length;
        if (n === 0) return null;
        const urgent = this.procs.find(p => p.urgent && !p.suspended && (p.state === 'ready' || p.state === 'new'));
        if (urgent) return urgent;
        const start = this.current ? this.procs.indexOf(this.current) : -1;
        for (let i = 1; i <= n; i++) {
            const p = this.procs[(start + i) % n];
            if (!p.suspended && (p.state === 'ready' || p.state === 'new')) return p;
        }
        return null;
    }

    /** Take the running process off the CPU at its ring0 resume point and hand the
     *  CPU to another runnable process (or idle). */
    private blockCurrent(state: 'blocked' | 'ready' = 'blocked'): void {
        const proc = this.current;
        if (!proc) { this.goIdle(); return; }
        proc.state = state;
        proc.parkedR0esp = this.cpu.reg32[4] >>> 0;
        proc.snap = this.captureSnap();
        // Save this thread's nested-callback context. The globally-shared callback
        // state is about to be reused by whichever thread runs next; on resume this
        // thread restores its own ring0 trap stack + live-handler frame.
        proc.cbState = { apiR0esp: this._apiR0esp, tssEsp0: this._tssEsp0, handlerActive: this._handlerActive, handlerUserESP: this._handlerUserESP, wndProcDepth: proc.thread.wndProcDepth };
        const next = this.pickNext();
        if (next) this.runProc(next, false); else this.goIdle();
    }

    /** Terminate the running process; wake any processes waiting on it, then run
     *  the next one, idle (if others may yet wake), or stop the whole machine. */
    private exitCurrent(): void {
        const dead = this.current;
        if (dead) {
            for (const p of this.procs) if (p === dead || (dead.emu && p.emu === dead.emu)) this.endThread(p);
            for (const w of dead.waiters) { w.pendingRet = 0 /* WAIT_OBJECT_0 */; if (w.state === 'blocked') w.state = 'ready'; }
            dead.waiters = [];
            // Notify the UI the process ended. Without this the EmulatorView
            // never closes.
            const e = dead.emu;
            if (e) { e.halted = true; e.session.remove(e); }
            if (e && !e._kExitNotified) {
                e._kExitNotified = true;
                try {
                    if (e.exitedNormally) e.onExit?.();
                    else { e._crashFired = true; e.onCrash?.('0x' + (this.cpu.get_real_eip() >>> 0).toString(16), e.haltReason || 'process terminated'); }
                } catch (err) { console.error('[kernel] exit notify threw:', err); }
            }
        }
        const next = this.pickNext();
        if (next) { this.runProc(next, false); return; }
        if (this.procs.some(p => p.state === 'blocked')) this.goIdle();
        else { this.haltCpu(); void this.emu.stop(); } // park on HALT so the dispatch's iret doesn't run into garbage
    }

    /** Kill another process by pid (Task Manager's End Process → TerminateProcess
     *  on a v86-managed process). Zombifies every thread of the pid, wakes anything
     *  waiting on it, and notifies that process's UI to tear down. Hands off the CPU
     *  only if the victim was the running process (normally it's a different one). */
    terminateProcess(pid: number, exitCode = 0): boolean {
        const victims = this.procs.filter(p => p.pid === pid && p.state !== 'zombie');
        if (victims.length === 0) return false;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let notifyEmu: any = null;
        for (const dead of victims) {
            this.endThread(dead);
            dead.exitCode = exitCode;
            for (const w of dead.waiters) { w.pendingRet = 0 /* WAIT_OBJECT_0 */; if (w.state === 'blocked') w.state = 'ready'; }
            dead.waiters = [];
            if (dead.emu && !notifyEmu) notifyEmu = dead.emu;
        }
        if (notifyEmu && !notifyEmu._kExitNotified) {
            notifyEmu._kExitNotified = true;
            notifyEmu.session.remove(notifyEmu);
            notifyEmu.exitCode = exitCode; notifyEmu.exitedNormally = true;
            try { notifyEmu.onExit?.(); } catch (e) { console.error('[kernel] terminate notify threw:', e); }
        }
        // Only reschedule if we just killed the thread the CPU is on.
        if (this.current && this.current.state === 'zombie') {
            const next = this.pickNext();
            if (next) this.runProc(next, false);
            else if (this.procs.some(p => p.state === 'blocked')) this.goIdle();
            else { this.haltCpu(); void this.emu.stop(); }
        }
        return true;
    }

    /** What programs on other machines share with those here */
    private exchangeShared(): void {
        for (const emu of new Set(this.procs.filter(p => p.emu && p.state !== 'zombie').map(p => p.emu))) emu.session.exchange(emu);
    }

    private goIdle(): void {
        this._idle = true;
        this.haltCpu();
        for (const p of this.procs) if (p.emu) this.syncThread(p.emu);
        this.exchangeShared();
        this.startFramePump();
    }

    /** Point the emulator's per-thread state at the running thread, or at the main one while idle */
    syncThread(emu: { currentThread: Thread | null }): void {
        const cur = this.current;
        const proc = cur && !this._idle && cur.emu === emu && (cur.state === 'running' || cur === this._calledProc) ? cur : this.procByEmu(emu);
        if (proc) emu.currentThread = proc.thread;
    }

    procByTid(tid: number): KProc | undefined { return this.procs.find(p => p.tid === tid); }

    /** Returns the previous suspend state */
    setSuspended(proc: KProc, suspended: boolean): boolean {
        const before = proc.suspended;
        proc.suspended = suspended;
        if (!suspended && this._idle) this.scheduleDrain();
        return before;
    }

    // Continuous-repaint frame pump. An app that animates by
    // painting in WM_PAINT and re-invalidating (e.g. an OpenGL screensaver, which
    // uses no timer) must keep getting WM_PAINT. The kernel parks the CPU when its
    // message loop blocks, so without this it would paint until the per-schedule
    // budget runs out and then stall (black screen). Each frame: refill the budget
    // for blocked procs and deliver WM_PAINT to any window still needing one.
    private _framePumpId: number | null = null;
    private startFramePump(): void {
        if (this._framePumpId !== null || typeof requestAnimationFrame !== 'function') return;
        const tick = (): void => {
            this._framePumpId = null;
            if (this._stopRequested) return;
            let posted = false;
            for (const p of this.procs) {
                if (p.state !== 'blocked' || !p.emu) continue;
                const emu = p.emu;
                emu._paintSynthBudget = 8;
                if (emu.messageQueue && emu.messageQueue.length > 0) continue; // don't pile up
                try {
                    for (const [h, w] of emu.handles.findByType('window')) {
                        if (mustPaint(emu, w) && w.visible) {
                            // Clear like synthesizePaint does: deliver one WM_PAINT per
                            // invalidation. An animating app re-invalidates in its handler
                            // (needsPaint→true again) and keeps getting frames; a static
                            // app paints once and the pump goes quiet for it.
                            takePaint(w);
                            emu.postMessage(h, 0x000F /* WM_PAINT */, 0, 0);
                            posted = true;
                            break;
                        }
                    }
                } catch { /* */ }
            }
            // Keep pumping only while something is actually animating (a parked window
            // still needed painting). Otherwise stop — goIdle restarts the pump the
            // next time a process parks, so a re-invalidating app resumes frames.
            if (posted && !this._stopRequested) this._framePumpId = requestAnimationFrame(tick) as unknown as number;
        };
        this._framePumpId = requestAnimationFrame(tick) as unknown as number;
    }

    /** Make `proc` the running process: switch CR3/FS/TSS, then launch it
     *  (state 'new' → ring3 launcher) or restore its saved CPU state. */
    private runProc(proc: KProc, kick: boolean): void {
        const wasIdle = this._idle;
        this._idle = false;
        this._sliceStart = nowMs();
        this.switchTo(proc);
        if (wasIdle) this.exchangeShared();
        // Fresh per-schedule WM_PAINT synthesis budget. Without this
        // the budget stays 0 and GetMessage never synthesizes WM_PAINT → owner-
        // draw controls (e.g. calc's digit buttons) never repaint. Parking on an
        // empty queue is the kernel's natural per-frame throttle.
        if (proc.emu) proc.emu._paintSynthBudget = 8;
        if (proc.state === 'new') {
            this.cpu.reg32[4] = proc.ring0StackTop | 0; // launcher iret-frame stack
            this.cpu.reg32[1] = proc.entryVA | 0;        // ECX = entry
            this.cpu.reg32[2] = proc.userStackTop | 0;   // EDX = user ESP
            this.cpu.instruction_pointer[0] = LAUNCHER_VA | 0;
            // Fresh thread: no live handler, ring0 trap stack at its own top
            // (switchTo already set _tssEsp0). Clear inherited callback context so
            // its first int 0x2E / callback doesn't reuse another thread's frame.
            this._apiR0esp = 0; this._handlerActive = false; this._handlerUserESP = 0;
        } else {
            this.restoreSnap(proc.snap!);
            if (proc.pendingRet !== undefined) {
                this.writeRetEaxAt(proc.parkedR0esp, proc.pendingRet);
                proc.pendingRet = undefined;
            }
            if (proc.emu) proc.emu.waitingForMessage = false; // the blocking API is completing
            // Restore the thread's own nested-callback context (ring0 trap stack +
            // live-handler frame) saved when it blocked, so its subsequent traps
            // land on its own ring0 frames, not the global top switchTo just set.
            if (proc.cbState) {
                this._apiR0esp = proc.cbState.apiR0esp; this._tssEsp0 = proc.cbState.tssEsp0;
                this._handlerActive = proc.cbState.handlerActive; this._handlerUserESP = proc.cbState.handlerUserESP;
                proc.thread.wndProcDepth = proc.cbState.wndProcDepth;
                patchTssEsp0(this.emu, this._tssEsp0);
                proc.cbState = null;
            }
        }
        proc.state = 'running';
        this.cpu.in_hlt[0] = 0;
        if (kick) {
            const stopIdle = (this.emu as unknown as { v86?: { cpu?: { stop_idling?: () => void } } }).v86?.cpu?.stop_idling;
            if (stopIdle) stopIdle();
            if (!(this.emu as unknown as { is_running?: () => boolean }).is_running?.()) void this.emu.run();
        }
    }

    /** Resume a process blocked in an async API (GetMessage, Sleep…). The target
     *  emu + return value come from emuCompleteThunk; if the CPU is idle we run
     *  the process now, else it runs cooperatively when the current one blocks. */
    resumeParkedThunk(emu: { currentThread: Thread | null }, retVal = 0): void {
        const proc = this.procs.find(p => p.thread === emu.currentThread);
        if (!proc || proc.state === 'zombie') return;
        proc.pendingRet = retVal;
        if (proc.state === 'blocked') proc.state = 'ready';
        // If we're synchronously inside a callback's _mainLoop, don't re-enter the
        // CPU now — the readied proc is drained after the callback returns.
        if (this._cbBusy) return;
        // If we're synchronously inside ANOTHER thread's API handler (e.g. a
        // worker thread's PostMessage waking the GUI thread parked in GetMessage),
        // we can't switch the live CPU now — that would abandon the running
        // thread mid-handler. Leave the target ready; the cooperative scheduler
        // runs it when the current thread next blocks. (Single-threaded processes
        // never hit this: proc === this.current there.)
        if (this._handlerActive && proc !== this.current) return;
        // Another thread is in the middle of its work: it is interrupted at the next
        // occasion, see shouldPreempt.
        if (!this._idle && proc !== this.current && this.current?.state === 'running') return;
        // Otherwise no proc is actively running.
        // Run the readied proc — gating only on _idle would wedge it whenever the
        // idle flag was left stale by an earlier drain race.
        if (!proc.suspended && (proc.state === 'ready' || proc.state === 'new')) this.runProc(proc, true);
    }

    /** Run a ring3 callback INLINE in place of finishing the current API call.
     *
     *  Windows calls a wndproc from DispatchMessage/SendMessage as ordinary user
     *  code, so a wndproc may run a message loop of its own (a modal dialog, press
     *  tracking). callRing3Callback cannot support that: its nested _mainLoop has
     *  to return before the browser gets control again. Here the callback becomes
     *  part of the guest's normal execution, so its GetMessage parks like any other.
     *
     *  The callback returns to a shim that traps back into finishInline, which runs
     *  `after` on the result and resumes the guest at the API thunk's `ret N`. The
     *  handler must return undefined after this returns true. False means there is
     *  no live API call of the target process to attach to. */
    redirectToCallback(addr: number, args: number[], targetEmu?: unknown, after?: (ret: number) => number | undefined): boolean {
        if (!addr || !this._handlerActive) return false;
        const proc = this.callingProc(targetEmu);
        if (!proc || proc !== this.current || proc.state === 'zombie') return false;
        const cpu = this.cpu;
        const esp = cpu.reg32[4] >>> 0;
        let calls = this._inlineCalls.get(proc);
        if (!calls) this._inlineCalls.set(proc, calls = []);
        calls.push({ cont: cpu.instruction_pointer[0] >>> 0, esp, after });
        let sp = esp;
        const push = (v: number) => { sp = (sp - 4) >>> 0; this.currentAS.writeU32(sp, v >>> 0); };
        for (let i = args.length - 1; i >= 0; i--) push(args[i]);
        push(INLINE_RETURN_VA);
        cpu.reg32[4] = sp | 0;
        cpu.instruction_pointer[0] = addr | 0; // the PORT_API redirect path propagates EIP/ESP to the iret frame
        return true;
    }

    /** Block the current API call like GetMessage does, and run `resume` in its place
     *  once the thread is woken. False when nothing could ever wake it: inside a
     *  synchronous callback with no other thread to run. The handler must return
     *  undefined after this returns true. */
    parkThen(resume: () => number | undefined): boolean {
        const proc = this.current;
        if (!proc || !this._handlerActive) return false;
        if (proc.thread.wndProcDepth > 0 && !this.canBlock()) return false;
        const cpu = this.cpu;
        let calls = this._inlineCalls.get(proc);
        if (!calls) this._inlineCalls.set(proc, calls = []);
        calls.push({ cont: cpu.instruction_pointer[0] >>> 0, esp: cpu.reg32[4] >>> 0, after: resume });
        cpu.instruction_pointer[0] = INLINE_RETURN_VA | 0;
        this._parkRedirected = true;
        this.requestPark();
        return true;
    }

    /** API handler behind the inline-return shim */
    private finishInline(): number | undefined {
        const cpu = this.cpu;
        const esp = cpu.reg32[4] >>> 0;
        const calls = this._inlineCalls.get(this.current!) ?? [];
        // Calls deeper than the returning one were abandoned by an exception unwind
        while (calls.length > 0 && calls[calls.length - 1].esp < esp) calls.pop();
        const call = calls.pop();
        if (!call) { console.error('[kernel] inline return without a call'); this.exitCurrent(); return 0; }
        let ret: number | undefined = cpu.reg32[0] | 0;
        cpu.instruction_pointer[0] = call.cont | 0;
        cpu.reg32[4] = call.esp | 0;
        if (call.after) ret = call.after(ret);
        // `after` may itself have redirected to a further callback
        if (ret !== undefined) cpu.reg32[0] = ret | 0;
        return undefined;
    }

    /** Synchronously invoke a ring3 stdcall callback (wndproc / dialog proc /
     *  timer proc) for process `targetEmu` and return its result. Owns the FULL
     *  ring3 setup: args cannot go onto the current ESP, as the callback can be invoked while the process is PARKED in
     *  ring0 at GetMessage (e.g. a UI menu click dispatching WM_COMMAND), where
     *  cpu.reg32[4] is the ring0 stack pointer, not a user stack. Running a
     *  wndproc on the ring0 stack faults (#PF kernel-range) the moment it pushes.
     *
     *  Steps: recover the real ring3 user ESP (from the parked api_entry iret
     *  frame when idle, else the live ESP set by the active API dispatch); build
     *  the stdcall frame (args + cbReturnVA shim) on the USER stack; iret to
     *  ring3 via the launcher trampoline; spin main_loop until the shim's
     *  `int 0x2F` drops the nesting level; then restore the saved ring0 frame +
     *  CPU regs (and re-park if we were idle) so the suspended GetMessage stays
     *  exactly where it was. */
    callRing3Callback(addr: number, args: number[], targetEmu?: unknown, thread: Thread | null = null, maxIterations = 500_000): number {
        const cpu = this.cpu;
        // A procedure of another thread's window runs on that thread, on top of the call it waits in
        const other = thread ? this.procs.find(p => p.thread === thread && p.state === 'blocked' && p.parkedR0esp !== 0) : undefined;
        const proc = other ?? this.callingProc(targetEmu);
        if (!proc || proc.state === 'zombie') return 0;

        // Determine a SAFE source for the ring3 user ESP. Only two states are safe:
        //   (a) activeHandler — we're synchronously inside a live API handler whose
        //       user ESP we recorded (genuine SendMessage-style nesting); or
        //   (b) parked — the target process is cleanly suspended at GetMessage, so
        //       its user ESP lives in the parked api_entry iret frame.
        // Any other state (e.g. an async Preact render firing a render callback
        // while the CPU sits mid-api_entry) has NO valid user context — running a
        // ring3 callback then would put the wndproc on the ring0 stack → #PF. In
        // that case decline: return 0 (default brush/result), harmless for the
        // query callbacks (WM_CTLCOLOR*/WM_INITMENU) that fire from render.
        const activeHandler = this._handlerActive && proc === this.current;
        const parked = proc.state === 'blocked' && proc.parkedR0esp !== 0;
        if (!activeHandler && !parked) return 0;

        const prev = this.current;
        const switched = proc !== prev;
        const outer = this._handlerActive && switched ? { apiR0esp: this._apiR0esp, tssEsp0: this._tssEsp0, handlerUserESP: this._handlerUserESP, called: this._calledProc } : null;
        if (outer) { this._handlerActive = false; this._calledProc = proc; }
        if (switched) this.switchTo(proc); // CR3 / FS to the target process
        // Even without a switch, the parked CPU's segment state may be stale
        // (snapshot not restored while idle). Re-establish this process's FS=TEB
        // so nested API handlers (e.g. _EH_prolog reading fs:[0]) read the right TEB.
        patchFsBase(this.emu, proc.tebVA);
        if (this.cpu.segment_offsets) this.cpu.segment_offsets[4] = proc.tebVA | 0;

        const userESP = activeHandler
            ? (this._handlerUserESP >>> 0)                           // recorded user ESP of the live handler
            : (this.currentAS.readU32(proc.parkedR0esp + 44) >>> 0); // saved ESP in the parked iret frame

        // Run this callback on a ring0 sub-stack slice that starts BELOW the
        // currently-live ring0 frame (the active API handler's pushal frame, or the
        // parked thread's iret frame), so the callback's launcher iret-frame AND any
        // nested int 0x2E traps DURING the callback stack downward, never overlapping
        // the outer frame. Anchoring at ring0StackTop instead would collide: the live
        // top-level handler frame sits at ring0StackTop-0x34 (it trapped from ring3
        // with TSS.ESP0=ring0StackTop), so a depth-0 callback anchored at ring0StackTop
        // lands a nested value-returning API (e.g. CreateDialogParam inside
        // WM_INITDIALOG) on the SAME bytes as the outer frame, corrupting its return
        // value / continuation. frameBase tracks the descent across nesting levels,
        // so one RING0_SLICE below it is always disjoint from every outer frame.
        const RING0_SLICE = 0x400;
        const frameBase = (activeHandler ? this._apiR0esp : proc.parkedR0esp) >>> 0;
        const esp0 = (frameBase - RING0_SLICE) >>> 0;
        const prevEsp0 = outer?.tssEsp0 ?? this._tssEsp0;   // outer level's trap stack — restored on return
        this._tssEsp0 = esp0;
        patchTssEsp0(this.emu, esp0);

        // esp0 is strictly below frameBase, so the callback never overlaps the outer
        // frame and there is nothing to preserve/restore at the boundary.
        const s = {
            eip: cpu.instruction_pointer[0], esp: cpu.reg32[4],
            ebx: cpu.reg32[3], ebp: cpu.reg32[5], esi: cpu.reg32[6], edi: cpu.reg32[7],
            ecx: cpu.reg32[1], edx: cpu.reg32[2],
        };

        // Build the stdcall frame on the USER stack: args (right-to-left) + shim.
        let sp = userESP;
        const push = (v: number) => { sp = (sp - 4) >>> 0; this.currentAS.writeU32(sp, v >>> 0); };
        for (let i = args.length - 1; i >= 0; i--) push(args[i]);
        push(proc.cbReturnVA);

        // Launch at ring3 via the trampoline; launcher iret-frame on the sub-stack.
        cpu.reg32[1] = addr | 0;   // ECX = callback entry
        cpu.reg32[2] = sp | 0;     // EDX = user ESP (args + shim pushed)
        cpu.reg32[4] = esp0 | 0;
        cpu.instruction_pointer[0] = LAUNCHER_VA | 0;

        const terminatedInside = (): boolean => (proc.state as KProcState) === 'zombie';
        proc.thread.wndProcDepth++;
        const endCallback = proc.thread.beginCallback();
        const targetDepth = this._cbDepth;
        this._cbDepth = targetDepth + 1;
        this._idle = false;
        const prevCbBusy = this._cbBusy;
        this._cbBusy = true;
        // Bound the synchronous spin by WALL-CLOCK time, not just iteration count.
        // A healthy callback returns in a single _mainLoop slice; a runaway guest
        // loop (each slice is tiny, so a fixed iter cap would still block for tens
        // of seconds) is cut off after CB_BUDGET_MS so the tab can never freeze.
        const startMs = nowMs();
        let iters = 0, timedOut = false;
        while (this._cbDepth > targetDepth && iters < maxIterations) {
            if (this._stopRequested || terminatedInside()) break; // wndproc exited the process
            this.cpu.in_hlt[0] = 0;
            this._mainLoop();
            iters++;
            // Check the wall clock EVERY iteration. A busy message-pump loop (e.g.
            // winmine's smiley press-tracking PeekMessage loop) runs many iterations
            // inside ONE _mainLoop slice, so `iters` climbs slowly — gating the clock
            // check on an iteration count would let it block for tens of seconds. One
            // performance.now() per _mainLoop slice is negligible; a healthy callback
            // returns in a single slice anyway.
            if (nowMs() - startMs > CB_BUDGET_MS) { timedOut = true; break; }
        }
        this._cbBusy = prevCbBusy;
        this.cpu.in_hlt[0] = 0;
        proc.thread.wndProcDepth--;
        endCallback();
        if (this._cbDepth > targetDepth) {
            // The callback didn't return normally. Two cases:
            //  (a) the process was already terminated inside the callback (an
            //      unhandled exception / ExitProcess); the loop broke on zombie/stop
            //      and there's nothing left to run — just unwind quietly.
            //  (b) a genuine runaway guest loop / app hang hit the iter or wall-clock
            //      cap; terminate the process so the tab can't freeze.
            this._cbDepth = targetDepth;
            const terminated = terminatedInside() || this._stopRequested;
            if (!terminated) {
                console.warn(`[kernel] callRing3Callback runaway (${timedOut ? `${CB_BUDGET_MS}ms wall-clock` : `${maxIterations} iters`}, eip=0x${(cpu.get_real_eip() >>> 0).toString(16)}) — terminating process`);
                this.exitCurrent();
            }
            return 0;
        }
        const ret = this._cbReturnEax | 0;

        // Restore TSS.ESP0 to the OUTER level's trap stack. If this was the outermost
        // callback, prevEsp0 == ring0StackTop (top-level trap stack); if nested, it's
        // the enclosing callback's slice, so the outer callback's continued execution
        // keeps trapping onto its own region (not back at the global top → collision).
        this._tssEsp0 = prevEsp0;
        patchTssEsp0(this.emu, prevEsp0 || proc.ring0StackTop || INIT_ESP);

        // If the callback terminated the process, don't touch its (dead) state.
        if (terminatedInside()) { return ret; }

        // Restore the live CPU registers captured at callback entry.
        cpu.instruction_pointer[0] = s.eip; cpu.reg32[4] = s.esp;
        cpu.reg32[3] = s.ebx; cpu.reg32[5] = s.ebp; cpu.reg32[6] = s.esi; cpu.reg32[7] = s.edi;
        cpu.reg32[1] = s.ecx; cpu.reg32[2] = s.edx;
        cpu.reg32[0] = ret; // callStdcall reads emu.cpu.reg[0]

        if (switched && prev && prev.state !== 'zombie') this.switchTo(prev);
        if (outer) { // the handler that called goes on
            this._handlerActive = true; this._apiR0esp = outer.apiR0esp; this._handlerUserESP = outer.handlerUserESP; this._calledProc = outer.called;
            this._tssEsp0 = outer.tssEsp0;
            patchTssEsp0(this.emu, outer.tssEsp0);
            proc.emu?.runInThread(proc.thread, () => proc.emu?.flushPendingMessage()); // messages that came meanwhile
        } else if (!activeHandler) {
            // Synchronous callback fired against a parked process (render
            // WM_CTLCOLOR*/WM_DRAWITEM, menu WM_INITMENU). It MUST be transparent:
            // restore exactly to the parked-idle state. Inline scheduling here
            // would set _idle=false and break the NEXT synchronous callback (it
            // would read a ring0 ESP as userESP → wndproc on ring0 stack → #PF).
            // If the callback readied a worker thread, drain it on a separate
            // macrotask, never inline.
            this._idle = true;
            this.haltCpu();
            if (proc.emu) this.syncThread(proc.emu);
            if (this.pickNext()) this.scheduleDrain();
        }
        return ret;
    }

    private _drainScheduled = false;
    /** Run any ready/new thread soon, outside the synchronous callback chain, so
     *  a worker readied during a callback (e.g. calc's compute thread) gets to
     *  run without disturbing in-flight synchronous render/menu callbacks. */
    private scheduleDrain(): void {
        if (this._drainScheduled) return;
        this._drainScheduled = true;
        setTimeout(() => {
            this._drainScheduled = false;
            if (this._idle) { const next = this.pickNext(); if (next) this.runProc(next, true); }
        }, 0);
    }

    /** Redirect the CPU into the ring0 HALT block so it idles cleanly rather
     *  than running off into garbage (used on ExitProcess / fatal fault). */
    private haltCpu(): void {
        this.cpu.instruction_pointer[0] = HALT_VA;
        this.cpu.in_hlt[0] = 1;
    }

    /** Flag the running process for termination (ExitProcess). The dispatcher
     *  acts on it via exitCurrent(), which decides whether to run another
     *  process or stop the whole machine. */
    requestStop(): void { this._stopRequested = true; }

    /** Run one slice of guest code right now, independently of the run loop */
    step(emu: { currentThread: Thread | null; waitingForMessage: boolean }): void {
        if (this._cbBusy || this._handlerActive) return;
        if (this.pendingLaunch?.state !== 'new' && this._idle) {
            const next = this.pickNext();
            if (!next) { this.syncThread(emu); emu.waitingForMessage = true; return; }
            this.runProc(next, false);
        }
        this._mainLoop();
        this.syncThread(emu);
    }

    async run(): Promise<void> { await this.emu.run(); }
    async stop(): Promise<void> {
        if (this._framePumpId !== null && typeof cancelAnimationFrame === 'function') { cancelAnimationFrame(this._framePumpId); this._framePumpId = null; }
        await this.emu.stop();
    }
}
