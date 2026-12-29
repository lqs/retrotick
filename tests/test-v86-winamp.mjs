// winamp.exe via the v86 ring3 kernel. Smoke test: see how far we get.
//
// Status: winamp creates all its windows under v86, then hits a #GP that v86
// cannot dispatch ("Unimplemented: #GP handler") on the return path of a
// WM_COMMAND callback (ring0 EIP corrupted to a stack address). This is the
// known re-entrancy / ring0-substack issue in the kernel callback machinery
// (see memory v86-taskmgr-subclass) — a synchronous callback returning while
// nested corrupts the ring0 control flow. Needs the top-level scheduler rework.

import fs from 'node:fs';
import { installSoftCanvas } from './soft-canvas.mjs';
import { parsePE } from '../src/lib/pe/parse.ts';
import { bootstrapV86PE } from '../src/lib/emu/v86/bootstrap.ts';

// Provide a browser-like Canvas/OffscreenCanvas so GDI memory DCs work.
const softCanvas = installSoftCanvas(800, 600);

const wasmBytes = fs.readFileSync(new URL('../node_modules/v86/build/v86.wasm', import.meta.url));
const peBytes = fs.readFileSync(new URL('../examples/winamp.exe', import.meta.url));
const ab = peBytes.buffer.slice(peBytes.byteOffset, peBytes.byteOffset + peBytes.byteLength);

const peInfo = parsePE(ab);
console.log(`[test] winamp.exe machine=0x${peInfo.coffHeader.machine.toString(16)} subsystem=${peInfo.optionalHeader.subsystem}`);

const { emu, rt, loaded } = await bootstrapV86PE(ab, peInfo, softCanvas, { wasmBytes });

emu.consoleWriteChar = (ch) => process.stdout.write(String.fromCharCode(ch));
emu.isConsole = false;
emu.exeName = 'WINAMP.EXE';
emu.exePath = 'D:\\WINAMP\\WINAMP.EXE';

console.log(`[test] imageBase=0x${loaded.imageBase.toString(16)} entry=0x${loaded.entryVA.toString(16)} imports=${loaded.imports.length}`);

let timedOut = false;
setTimeout(() => {
    timedOut = true;
    console.log('\n[test] 5s elapsed — checking state');
    console.log(`  halted=${emu.halted} waitingForMessage=${emu.waitingForMessage}`);
    try { console.log(`  EAX=0x${(rt.cpu.reg32[0]>>>0).toString(16)} EIP=0x${rt.cpu.get_real_eip().toString(16)}`); } catch {}
    rt.stop().then(() => process.exit(0));
}, 5000);

await rt.run();
await new Promise((resolve) => rt.emu.add_listener('emulator-stopped', resolve));
if (!timedOut) {
    console.log(`\n[test] emulator stopped — exitCode=${emu.exitCode}`);
}
process.exit(0);
