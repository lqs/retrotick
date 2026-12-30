// Compound files: write, read back, and compare
import { copyNode, isCompoundFile, nameKey, newStorage, newStream, readCompoundFile, resizeStream, streamContents, writeCompoundFile } from '../src/lib/emu/win32/ole/compound-file.ts';

let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`); if (!ok) failed++; };
const stream = (name, size) => {
  const node = newStream(name);
  resizeStream(node, size);
  for (let i = 0; i < size; i++) node.data[i] = (i * 7 + size) & 255;
  return node;
};
const put = (parent, node) => { parent.children.set(nameKey(node.name), node); return node; };
const same = (a, b) => a.kind === b.kind && (a.kind === 'stream'
  ? Buffer.compare(streamContents(a), streamContents(b)) === 0
  : a.children.size === b.children.size && a.stateBits === b.stateBits && Buffer.compare(a.clsid, b.clsid) === 0
    && [...a.children].every(([key, child]) => b.children.get(key)?.name === child.name && same(child, b.children.get(key))));

const root = newStorage('');
root.clsid = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
for (const size of [0, 1, 63, 64, 65, 4095, 4096, 4097, 70000]) put(root, stream(`s${size}`, size));
const inner = put(root, newStorage('Inner'));
inner.stateBits = 5;
for (let i = 0; i < 40; i++) put(inner, stream(`\u0001part ${i}`, i * 13));
const file = writeCompoundFile(root), back = readCompoundFile(file);
check('signature', isCompoundFile(file));
check('whole sectors', file.length % 512 === 0);
check('everything comes back', !!back && same(root, back));
check('copies are independent', (() => { const copy = copyNode(root); copy.children.get('S64').data[0] ^= 1; return !same(copy, root); })());
check('no compound file', readCompoundFile(new Uint8Array(1000)) === null);
check('empty file', same(newStorage(''), readCompoundFile(writeCompoundFile(newStorage('')))));

// More than 109 sectors of allocation table: over 7 MB
const large = newStorage('');
put(large, stream('large', 9_000_000));
check('large file', same(large, readCompoundFile(writeCompoundFile(large))));

if (process.argv[2]) (await import('node:fs')).writeFileSync(process.argv[2], file);
console.log(failed ? `FAILED: ${failed}` : 'SUCCESS');
process.exit(failed ? 1 : 0);
