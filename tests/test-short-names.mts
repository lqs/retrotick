// 8.3 names of long file names, in both directions
import assert from 'node:assert/strict';
import { DefaultFileManager } from '../src/lib/emu/file-manager.ts';
import { setAnsiCodePageFromCP } from '../src/lib/emu/memory.ts';
import { longPath, shortListing, shortPath } from '../src/lib/emu/short-names.ts';

const files = new Map<string, ArrayBuffer>();
const fs = new DefaultFileManager();
const folder = '（1995年）Office 简体中文版';
fs.virtualFiles = ['Program Notes/', 'Program Notes/read me first.html', 'Program Notes/PLAIN.TXT', 'Program Names/', 'Program Names/x.txt',
  `${folder}/`, `${folder}/SETUP.EXE`, 'LITERA~1.TXT', 'literally.txt', '+a.b.c'].map(name => ({ name, size: 1 }));

setAnsiCodePageFromCP(1252);
assert.equal(shortPath(fs, 'D:\\Program Notes\\read me first.html'), 'D:\\PROGRA~1\\README~1.HTM');
assert.equal(shortPath(fs, 'D:\\Program Names\\x.txt'), 'D:\\PROGRA~2\\x.txt');
assert.equal(longPath(fs, 'D:\\progra~2\\X.TXT').toUpperCase(), 'D:\\PROGRAM NAMES\\X.TXT');
assert.equal(shortPath(fs, 'D:\\literally.txt'), 'D:\\LITERA~2.TXT');
assert.equal(longPath(fs, 'D:\\LITERA~1.TXT'), 'D:\\LITERA~1.TXT');
assert.equal(longPath(fs, 'D:\\NEWONE~1.TXT'), 'D:\\NEWONE~1.TXT');
assert.equal(shortPath(fs, 'D:\\+a.b.c'), 'D:\\_AB~1.C');
assert.equal(shortPath(fs, `D:\\${folder}`), 'D:\\_1995_~1');
assert.ok(fs.findFile(fs.resolvePath('D:\\_1995_~1\\SETUP.EXE'), files));
assert.ok(fs.findFile(fs.resolvePath('D:\\PROGRA~1\\README~1.HTM'), files));
assert.deepEqual(shortListing(fs, 'D:\\Program Notes\\*.htm', files).map(entry => entry.name), ['README~1.HTM']);

setAnsiCodePageFromCP(936);
const chinese = shortPath(fs, `D:\\${folder}\\SETUP.EXE`);
assert.equal(chinese, 'D:\\（1995~1\\SETUP.EXE');
assert.ok(fs.findFile(fs.resolvePath(chinese), files));
assert.ok(fs.findFile(fs.resolvePath('D:\\_1995_~1\\SETUP.EXE'), files), 'names given under another code page still work');
console.log('PASS');
