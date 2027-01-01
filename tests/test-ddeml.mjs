/**
 * Dynamic data exchange through DDEML: string and data handles, services,
 * conversations, all kinds of transactions, held-back callbacks.
 * The callbacks are JavaScript functions that stand for guest code.
 *
 * Run: timeout 20 npx tsx tests/test-ddeml.mjs
 */
import { installSoftCanvas, SoftCanvas } from './soft-canvas.mjs';
import { Emulator } from '../src/lib/emu/emulator.ts';
import { registerUser32 } from '../src/lib/emu/win32/user32/index.ts';
import { registerGdi32 } from '../src/lib/emu/win32/gdi32/index.ts';
import * as C from '../src/lib/emu/win32/user32/ddeml/constants.ts';

let passed = 0, failed = 0;
const same = (actual, expected, what) => {
  const [a, b] = [actual, expected].map(value => JSON.stringify(value));
  if (a === b) passed++; else { failed++; console.error(`  FAIL: ${what}: ${a} instead of ${b}`); }
};
installSoftCanvas(800, 600);
const log = console.log;
console.log = () => {};

const emu = new Emulator(), mem = emu.memory, functions = new Map();
emu.peInfo = { resources: null };
emu.cpu = { reg: new Int32Array(8) };
emu.canvas = new SoftCanvas(800, 600);
emu.canvasCtx = emu.canvas.getContext('2d');
let heap = 0x200000;
emu.allocHeap = size => { const at = heap; heap += (size + 15) & ~15; emu.heapAllocSizes.set(at, size); return at; };
registerUser32(emu);
registerGdi32(emu);
emu.session.add(emu);
emu.tailCall = (address, args, then) => then(functions.get(address)(...args) >>> 0);
emu.threads = [{ id: 1, sent: [] }];
emu.receiveSent = (_, { wndProc, args, reply }) => reply(functions.get(wndProc)(...args) >>> 0);
const call = (name, ...args) => { const result = emu.callApi(`USER32.DLL:${name}`, ...args); return result === undefined ? undefined : result >>> 0; };
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const ansi = text => { const at = emu.allocHeap(text.length + 1); mem.writeCString(at, text); return at; };
const start = (address, callback, flags = 0, kind = 'A') => {
  functions.set(address, callback);
  const at = emu.allocHeap(4);
  mem.writeU32(at, 0);
  same(call(`DdeInitialize${kind}`, at, address, flags, 0), 0, 'DdeInitialize');
  return mem.readU32(at);
};
const textOf = data => { const at = call('DdeAccessData', data, 0); const text = mem.readCString(at); call('DdeUnaccessData', data); return text; };

const heard = [], told = [];
let value = 'first', block = false;
const names = {};
const server = start(0x1000, (type, format, conversation, topic, item, data, a, b) => {
  heard.push(type);
  if (type === C.XTYP_CONNECT) return topic === names.topic && item === names.service ? 1 : 0;
  if (type === C.XTYP_WILDCONNECT) {
    const at = emu.allocHeap(24);
    [names.service, names.topic, names.service, names.other, 0, 0].forEach((name, i) => mem.writeU32(at + i * 4, name));
    return call('DdeCreateDataHandle', server, at, 24, 0, 0, 0, 0);
  }
  if (type === C.XTYP_REQUEST || type === C.XTYP_ADVREQ) {
    if (block) { block = false; return C.CBR_BLOCK; }
    return item === names.item ? call('DdeCreateDataHandle', server, ansi(value), value.length + 1, 0, item, format, 0) : 0;
  }
  if (type === C.XTYP_POKE) { value = textOf(data); return C.DDE_FACK; }
  if (type === C.XTYP_EXECUTE) { const text = textOf(data); return text === '[busy]' ? C.DDE_FBUSY : text === '[run]' ? C.DDE_FACK : 0; }
  return type === C.XTYP_ADVSTART ? 1 : 0;
});
const client = start(0x2000, (type, format, conversation, topic, item, data, a, b) => {
  told.push([type, data && textOf(data), type === C.XTYP_XACT_COMPLETE ? a : 0]);
  return C.DDE_FACK;
}, C.APPCMD_CLIENTONLY);
const name = text => call('DdeCreateStringHandleA', server, ansi(text), 1004);
Object.assign(names, { service: name('Table'), topic: name('Sheet'), other: name('Notes'), item: name('R1C1'), unknown: name('nothing') });

// Strings
same(name('TABLE'), names.service, 'strings that differ in case have one handle');
same(call('DdeCmpStringHandles', names.service, names.topic), 1, 'comparison');
same(call('DdeQueryStringA', server, names.topic, 0, 0, 1004), 5, 'length of a string');
const buffer = emu.allocHeap(64);
same([call('DdeQueryStringA', server, names.topic, buffer, 4, 1004), mem.readCString(buffer)], [3, 'She'], 'part of a string');
same([call('DdeQueryStringW', server, names.topic, buffer, 32, 1200), mem.readUTF16String(buffer)], [5, 'Sheet'], 'wide string');

// Data
const data = call('DdeCreateDataHandle', server, ansi('abc'), 3, 2, names.item, 1, C.HDATA_APPOWNED);
same(call('DdeGetData', data, 0, 0, 0), 5, 'size with an offset');
same(call('DdeAddData', data, ansi('xyz'), 4, 5), data, 'DdeAddData');
same([call('DdeGetData', data, buffer, 64, 2), mem.readCString(buffer)], [7, 'abcxyz'], 'DdeGetData');
same([call('DdeFreeDataHandle', data), call('DdeFreeDataHandle', data)], [1, 0], 'DdeFreeDataHandle');
same([call('DdeGetLastError', server), call('DdeGetLastError', server)], [C.DMLERR_INVALIDPARAMETER, 0], 'the error is told once');

// Services
call('DdeNameService', server, names.service, 0, C.DNS_REGISTER);
await settle();
same([heard.at(-1), told.at(-1)[0]], [C.XTYP_REGISTER, C.XTYP_REGISTER], 'all hear of a new service');

// Conversations
same(call('DdeConnect', client, names.service, names.unknown, 0), 0, 'a topic that the server does not know');
same(call('DdeGetLastError', client), C.DMLERR_NO_CONV_ESTABLISHED, 'error without a conversation');
const talk = call('DdeConnect', client, names.service, names.topic, 0);
same(talk !== 0, true, 'DdeConnect');
await settle();
same(heard.at(-1), C.XTYP_CONNECT_CONFIRM, 'the server is told');
mem.writeU32(buffer, 96);
call('DdeSetUserHandle', talk, C.QID_SYNC, 77);
same([call('DdeQueryConvInfo', talk, C.QID_SYNC, buffer), mem.readU32(buffer + 4), mem.readU32(buffer + 12), mem.readU32(buffer + 20), mem.readU32(buffer + 40)],
  [96, 77, names.service, names.topic, C.XST_CONNECTED], 'DdeQueryConvInfo');
const transact = (type, item, text, timeout = 1000) =>
  call('DdeClientTransaction', text ? ansi(text) : 0, text ? text.length + 1 : 0, talk, item, type === C.XTYP_EXECUTE ? 0 : 1, type, timeout, buffer);

same(textOf(transact(C.XTYP_REQUEST, names.item)), 'first', 'request');
same([transact(C.XTYP_REQUEST, names.unknown), call('DdeGetLastError', client)], [0, C.DMLERR_NOTPROCESSED], 'request for something unknown');
same([transact(C.XTYP_POKE, names.item, 'second'), value, mem.readU32(buffer)], [1, 'second', C.DDE_FACK], 'poke');
same([transact(C.XTYP_EXECUTE, 0, '[run]'), transact(C.XTYP_EXECUTE, 0, '[busy]'), call('DdeGetLastError', client)], [1, 0, C.DMLERR_BUSY], 'execute');

// Links
same(transact(C.XTYP_ADVSTART, names.item), 1, 'start of a link');
value = 'third';
call('DdePostAdvise', server, names.topic, names.item);
await settle();
same(told.at(-1), [C.XTYP_ADVDATA, 'third', 0], 'the data come with the link');
same([transact(C.XTYP_ADVSTOP, names.item), transact(C.XTYP_ADVSTOP, names.item)], [1, 0], 'end of a link');
same(transact(C.XTYP_ADVSTART | C.XTYPF_NODATA, names.item), 1, 'start of a link without data');
call('DdePostAdvise', server, 0, 0);
await settle();
same(told.at(-1), [C.XTYP_ADVDATA, 0, 0], 'only the news');
transact(C.XTYP_ADVSTOP, 0);

// Asynchronous, and held back
call('DdeGetLastError', client);
same(transact(C.XTYP_REQUEST, names.item, '', C.TIMEOUT_ASYNC), 1, 'asynchronous request');
const first = mem.readU32(buffer);
await settle();
same(told.at(-1), [C.XTYP_XACT_COMPLETE, 'third', first], 'its end');
block = true;
transact(C.XTYP_REQUEST, names.item, '', C.TIMEOUT_ASYNC);
const count = told.length;
await settle();
same([told.length, call('DdeEnableCallback', server, 0, C.EC_QUERYWAITING)], [count, 1], 'CBR_BLOCK holds it back');
call('DdeEnableCallback', server, 0, C.EC_ENABLEALL);
await settle();
same(told.at(-1).slice(0, 2), [C.XTYP_XACT_COMPLETE, 'third'], 'and it is asked again');
transact(C.XTYP_REQUEST, names.item, '', C.TIMEOUT_ASYNC);
const before = told.length;
same(call('DdeAbandonTransaction', client, talk, mem.readU32(buffer)), 1, 'DdeAbandonTransaction');
await settle();
same(told.length, before, 'nothing comes after that');

// Between two programs: the client waits while the other one answers
const second = new Emulator();
second.peInfo = { resources: null };
second.cpu = { reg: new Int32Array(8) };
second.canvas = emu.canvas;
second.session = emu.session;
let secondHeap = 0x300000, result;
second.allocHeap = size => { const at = secondHeap; secondHeap += (size + 15) & ~15; return at; };
registerUser32(second);
registerGdi32(second);
emu.session.add(second);
second.threads = [{ id: 1, sent: [] }];
second.parkThen = resume => () => { result = resume(); };
const ask = async (name, ...args) => {
  result = second.callApi(`USER32.DLL:${name}`, ...args);
  await settle();
  return result >>> 0;
};
const told2 = [];
functions.set(0x3000, type => { told2.push(type); return 0; });
second.receiveSent = (_, { wndProc, args, reply }) => reply(functions.get(wndProc)(...args));
second.memory.writeU32(0x9000, 0);
await ask('DdeInitializeA', 0x9000, 0x3000, C.APPCMD_CLIENTONLY, 0);
const far = second.memory.readU32(0x9000), talk2 = await ask('DdeConnect', far, names.service, names.topic, 0);
same(talk2 !== 0, true, 'conversation with another program');
const answer = await ask('DdeClientTransaction', 0, 0, talk2, names.item, 1, C.XTYP_REQUEST, 1000, 0);
same(second.memory.readCString(await ask('DdeAccessData', answer, 0)), 'third', 'its data arrive in the memory of this one');
second.memory.writeCString(0x9100, 'far');
same([await ask('DdeClientTransaction', 0x9100, 4, talk2, names.item, 1, C.XTYP_POKE, 1000, 0), value], [1, 'far', ], 'poke in the other program');
same(await ask('DdeClientTransaction', 0, 0, talk, names.item, 1, C.XTYP_REQUEST, 1000, 0), 0, 'a conversation of somebody else');
emu.session.remove(second);
await settle();
same(heard.at(-1), C.XTYP_DISCONNECT, 'the end of a program ends its conversations');

// The end, and lists
same(call('DdeDisconnect', talk), 1, 'DdeDisconnect');
await settle();
same(heard.at(-1), C.XTYP_DISCONNECT, 'the server hears of it');
const list = call('DdeConnectList', client, 0, 0, 0, 0), one = call('DdeQueryNextServer', list, 0), two = call('DdeQueryNextServer', list, one);
same([one !== 0, two !== 0, one !== two, call('DdeQueryNextServer', list, two)], [true, true, true, 0], 'conversations of a list');
same([call('DdeDisconnectList', list), call('DdeQueryNextServer', list, 0)], [1, 0], 'DdeDisconnectList');
same([call('DdeUninitialize', client), call('DdeUninitialize', server), call('DdeUninitialize', server)], [1, 1, 0], 'DdeUninitialize');

// Message parameters
const packed = call('PackDDElParam', 0x3E5, 5, 6);
call('UnpackDDElParam', 0x3E5, packed, buffer, buffer + 4);
same([mem.readU32(buffer), mem.readU32(buffer + 4), call('PackDDElParam', 0x3E8, 5, 6), call('PackDDElParam', 0x3E0, 5, 6)], [5, 6, 6, 0x60005], 'packed parameters');

// SubtractRect
const box = (...sides) => { const at = emu.allocHeap(16); sides.forEach((side, i) => mem.writeU32(at + i * 4, side >>> 0)); return at; };
const subtract = (a, b) => [call('SubtractRect', buffer, box(...a), box(...b)), ...[0, 4, 8, 12].map(at => mem.readI32(buffer + at))];
same(subtract([0, 0, 10, 10], [-5, -5, 4, 20]), [1, 4, 0, 10, 10], 'left part');
same(subtract([0, 0, 10, 10], [0, 6, 10, 20]), [1, 0, 0, 10, 6], 'lower part');
same(subtract([0, 0, 10, 10], [2, 2, 4, 4]), [1, 0, 0, 10, 10], 'hole');
same(subtract([0, 0, 10, 10], [0, 0, 10, 10]), [0, 0, 0, 0, 0], 'everything');

log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
