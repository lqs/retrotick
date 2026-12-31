// Packs a program for the welcome window as a compressed archive (tar and gzip), whose files keep their names.
// node scripts/pack-program.mjs <out.bin> <folder on the desktop, or ""> <file or folder>... [--skip=<regex>]
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const BLOCK = 512, MAX_NAME = 100;
const [out, folder, ...rest] = process.argv.slice(2);
const skipped = rest.find(arg => arg.startsWith('--skip='))?.slice('--skip='.length);
const skip = skipped ? new RegExp(skipped, 'i') : null;
const parts = [];

function add(name, data) {
  let prefix = '';
  if (Buffer.byteLength(name) > MAX_NAME) {
    const cut = name.lastIndexOf('/', name.length - 2);
    [prefix, name] = [name.slice(0, cut), name.slice(cut + 1)];
  }
  const header = Buffer.alloc(BLOCK), octal = (value, digits) => value.toString(8).padStart(digits, '0') + '\0';
  header.write(name, 0);
  header.write(octal(data ? 0o644 : 0o755, 7), 100);
  header.write(octal(0, 7), 108);
  header.write(octal(0, 7), 116);
  header.write(octal(data?.length ?? 0, 11), 124);
  header.write(octal(0, 11), 136);
  header.write(' '.repeat(8), 148);
  header.write(data ? '0' : '5', 156);
  header.write('ustar\x0000', 257, 'latin1');
  header.write(prefix, 345);
  header.write(octal(header.reduce((sum, byte) => sum + byte, 0), 6) + ' ', 148);
  parts.push(header);
  if (data) parts.push(data, Buffer.alloc((BLOCK - data.length % BLOCK) % BLOCK));
}

function addPath(file, name) {
  if (path.basename(file) === '.DS_Store' || skip?.test(path.basename(file))) return;
  if (!fs.statSync(file).isDirectory()) { add(name, fs.readFileSync(file)); return; }
  add(name + '/', null);
  for (const child of fs.readdirSync(file).sort()) addPath(path.join(file, child), `${name}/${child}`);
}

if (folder) add(folder + '/', null);
for (const file of rest.filter(arg => !arg.startsWith('--skip='))) {
  // What is in a folder that ends with a slash goes in without that folder
  const files = file.endsWith('/') ? fs.readdirSync(file).sort().map(child => path.join(file, child)) : [file];
  for (const each of files) addPath(each, (folder && folder + '/') + path.basename(each));
}
parts.push(Buffer.alloc(BLOCK * 2));
fs.writeFileSync(out, gzipSync(Buffer.concat(parts), { level: 9 }));
console.log(out, fs.statSync(out).size);
