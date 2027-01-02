/** A program that puts the pointer back after every picture hears how far the mouse went, wherever the mouse is */
import assert from 'node:assert';
import { PointerHold } from '../src/lib/emu/pointer-hold.ts';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const hold = new PointerHold(), changes = [];
hold.onChange = held => changes.push(held);

assert.deepEqual(hold.moved(500, 40), { x: 500, y: 40 });
hold.put(320, 240, false);
assert.equal(hold.held, false, 'once is not holding');
assert.deepEqual(hold.moved(501, 40), { x: 501, y: 40 });
for (let i = 0; i < 12; i++) { hold.put(320, 240, false); await wait(20); }
assert.equal(hold.held, true);
assert.deepEqual(hold.moved(504, 38), { x: 323, y: 238 });
assert.deepEqual(hold.moved(505, 38), { x: 324, y: 238 });
hold.put(320, 240, false);
assert.deepEqual(hold.moved(504, 38), { x: 319, y: 240 });
// The mouse is locked: the page moves its own pointer from now on
hold.willJump();
assert.deepEqual(hold.moved(319, 240), { x: 319, y: 240 });
hold.put(320, 240, true);
assert.deepEqual(hold.moved(322, 240), { x: 322, y: 240 });
await wait(1200);
assert.deepEqual(changes, [true, false]);
assert.deepEqual(hold.moved(7, 8), { x: 7, y: 8 });
console.log('PASS');
