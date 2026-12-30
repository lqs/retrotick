// INI files: reading, and changes that leave the rest of the text alone
import assert from 'node:assert/strict';
import { IniText } from '../src/lib/ini-text.ts';

const text = '; top\r\n[One]\r\nName = "a b" \r\n; note\r\nflag\r\n\r\n[Two]\r\nx=1\r\n';
const ini = new IniText(text);
assert.equal(ini.toString(), text);
assert.deepEqual(ini.sections(), ['One', 'Two']);
assert.deepEqual(ini.entries('ONE'), [['Name', '"a b"'], ['flag', '']]);
assert.equal(ini.get('two', 'X'), '1');
assert.equal(ini.get('Two', 'y'), undefined);
ini.set('One', 'name', 'c');
ini.set('One', 'new', '2');
ini.set('Three', 'k', 'v');
ini.set('Two', null, null);
assert.equal(ini.toString(), '; top\r\n[One]\r\nname=c\r\n; note\r\nflag\r\nnew=2\r\n\r\n[Three]\r\nk=v\r\n');
ini.set('One', 'new', null);
assert.equal(ini.get('One', 'new'), undefined);
assert.equal(new IniText('').toString(), '');
console.log('PASS');
