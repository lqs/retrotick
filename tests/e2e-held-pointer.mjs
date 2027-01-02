/** A program in a window that keeps putting the pointer back gets the mouse locked by a click. Needs the dev server */
import { chromium } from 'playwright';
import fs from 'node:fs';

const url = process.env.URL ?? 'http://localhost:5173/';
const exe = fs.readFileSync(new URL('../examples/calc.exe', import.meta.url)).toString('base64');
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
page.on('pageerror', e => { console.log('PAGE ERROR', e.stack); process.exitCode = 1; });
await page.route(/googletagmanager|google-analytics/, route => route.abort());
await page.addInitScript(() => localStorage.setItem('welcome-dismissed', '1'));
await page.goto(url);
await page.waitForFunction(() => window.__runExe);
await page.evaluate(data => window.__runExe(Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer, 'calc.exe'), exe);
await page.waitForFunction(() => window.__emu?.mainWindow && window.__emu.canvas?.getBoundingClientRect().width > 0);
await page.waitForTimeout(500);

let failures = 0;
const check = (name, actual, expected) => {
  const good = JSON.stringify(actual) === JSON.stringify(expected);
  if (!good) failures++;
  console.log(good ? 'ok  ' : 'FAIL', name, JSON.stringify(actual), good ? '' : `expected ${JSON.stringify(expected)}`);
};
const settle = () => page.waitForTimeout(150);
const went = async () => { await settle(); return page.evaluate(() => { const sum = window.sum; window.sum = { x: 0, y: 0 }; return [sum.x, sum.y]; }); };
const locked = () => page.evaluate(() => !!document.pointerLockElement);

const box = await page.evaluate(() => { const { left, top, width, height } = window.__emu.canvas.getBoundingClientRect(); return { x: left + width / 2, y: top + height / 2 }; });
await page.mouse.move(box.x - 30, box.y);
// What such a program does after every picture: add up how far the pointer is from the middle, and put it back
await page.evaluate(async () => {
  const { movePointerTo } = await import('/src/lib/emu/win32/user32/cursor.ts');
  const { clientOrigin } = await import('/src/lib/emu/win32/user32/_helpers.ts');
  const emu = window.__emu, MIDDLE = { x: 60, y: 50 };
  window.sum = { x: 0, y: 0 };
  window.keys = [];
  window.addEventListener('keydown', e => window.keys.push(e.code));
  window.startHolding = () => setInterval(() => {
    const origin = clientOrigin(emu, emu.handles.get(emu.mainWindow));
    const at = emu.pointer.hwnd ? { x: origin.x + emu.pointer.x, y: origin.y + emu.pointer.y } : emu.pointer;
    const middle = { x: origin.x + MIDDLE.x, y: origin.y + MIDDLE.y };
    window.sum.x += at.x - middle.x;
    window.sum.y += at.y - middle.y;
    movePointerTo(emu, middle.x, middle.y, at);
  }, 8);
  window.hold = window.startHolding();
  window.addEventListener('pointermove', e => { if (e.isTrusted) window.raw = [(window.raw?.[0] ?? 0) + e.movementX, (window.raw?.[1] ?? 0) + e.movementY]; }, true);
});
await page.waitForTimeout(400);
await went();

check('held', await page.evaluate(() => window.__emu.pointerHold.held), true);
await page.mouse.move(box.x + 10, box.y + 5);
check('movement without a lock', await went(), [40, 5]);
await page.mouse.move(box.x - 30, box.y);
check('and back', await went(), [-40, -5]);

await page.mouse.down();
await settle();
await page.mouse.up();
check('locked by a click', await locked(), true);
check('which is no movement', await went(), [0, 0]);
for (let i = 0; i < 5; i++) await page.mouse.move(box.x - 30 + (i + 1) * 3, box.y - (i + 1));
check('slow movement with a lock', await went(), [15, -5]);
await page.mouse.move(box.x + 385, box.y - 5, { steps: 20 });
check('far beyond the window', await went(), [400, 0]);

await page.mouse.move(box.x - 215, box.y - 5);
check('in one fast step', await went(), [-600, 0]);
await page.mouse.down();
await page.mouse.move(box.x - 195, box.y - 5);
await page.mouse.up();
await page.mouse.move(box.x - 185, box.y - 5);
check('while a button is pressed and released', await went(), [30, 0]);

await page.evaluate(() => document.exitPointerLock()); // as the browser does for Esc
await page.waitForTimeout(400);
check('Esc for the program', await page.evaluate(() => window.keys), ['Escape']);
await page.mouse.move(box.x, box.y);
check('no jump after the lock', await went(), [0, 0]);

await page.waitForTimeout(1500);
await page.mouse.down();
await settle();
await page.mouse.up();
check('locked again', await locked(), true);
await page.evaluate(() => clearInterval(window.hold));
await page.waitForTimeout(1300);
check('free when the program stops', await locked(), false);
check('without another Esc', await page.evaluate(() => window.keys.length), 1);


await page.evaluate(() => { window.hold = window.startHolding(); });
await page.waitForTimeout(400);
check('locked without a click the next time', await locked(), true);
await went();
await page.evaluate(() => { window.raw = [0, 0]; });
await page.mouse.move(box.x + 4, box.y + 2);
check('as far as the browser says', await went(), await page.evaluate(() => window.raw));

await browser.close();
console.log(failures ? `${failures} failed` : 'PASS');
process.exit(failures ? 1 : process.exitCode ?? 0);
