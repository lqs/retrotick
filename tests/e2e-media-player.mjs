/** Media files open in the player; more files can be given as arguments. Needs the dev server */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const url = process.env.URL ?? 'http://localhost:5173/', shots = process.env.SHOTS;
const browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 700 }, locale: 'en-US' });
page.on('pageerror', e => { console.log('PAGE ERROR', e.stack); process.exitCode = 1; });
page.setDefaultTimeout(8000);
await page.route(/googletagmanager|google-analytics/, route => route.abort());
await page.addInitScript(() => localStorage.setItem('welcome-dismissed', '1'));

const RATE = 8000, SECONDS = 3;
function wave() {
  const size = RATE * SECONDS, data = Buffer.alloc(44 + size);
  data.write('RIFF', 0); data.writeUInt32LE(36 + size, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(RATE, 24); data.writeUInt32LE(RATE, 28); data.writeUInt16LE(1, 32); data.writeUInt16LE(8, 34);
  data.write('data', 36); data.writeUInt32LE(size, 40);
  for (let i = 0; i < size; i++) data[44 + i] = 128 + 60 * Math.sin((i * 440 * 2 * Math.PI) / RATE);
  return data;
}
/** 96 ticks per quarter note of half a second: six notes, then the end at 3 seconds */
function song() {
  const notes = [60, 62, 64, 65, 67, 69].flatMap(key => [0, 0x90, key, 100, 96, 0x80, key, 0]);
  const track = Buffer.from([0, 0xC0, 107, ...notes, 0, 0xFF, 0x2F, 0]), head = Buffer.from([0, 0, 0, 6, 0, 0, 0, 1, 0, 96]), length = Buffer.alloc(4);
  length.writeUInt32BE(track.length);
  return Buffer.concat([Buffer.from('MThd'), head, Buffer.from('MTrk'), length, track]);
}
const files = { 'TONE.WAV': wave(), 'SONG.MID': song(), 'BAD.MP3': Buffer.alloc(3000, 0x55) };
for (const file of process.argv.slice(2)) files[path.basename(file).toUpperCase()] = fs.readFileSync(file);

await page.goto(url);
for (const [name, data] of Object.entries(files)) {
  await page.evaluate(async ([name, data]) => {
    const { addFile } = await import('/src/lib/file-store.ts');
    await addFile(name, Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer);
  }, [name, data.toString('base64')]);
}
await page.reload();

const check = (name, good, detail = '') => { if (!good) process.exitCode = 1; console.log(good ? 'ok  ' : 'FAIL', name, detail); };
const open = name => page.getByText(new RegExp(`^${name.replace('.', '\\.')}$`, 'i')).first().dblclick();
const time = () => page.evaluate(() => [...document.querySelectorAll('span')].map(s => s.textContent).find(s => /^\d+:\d\d \/ \d+:\d\d$/.test(s)) ?? '');
const button = label => page.getByTitle(label, { exact: true });
const shows = label => button(label).waitFor({ timeout: 2000 }).then(() => true, () => false);
const waitTime = wanted => page.waitForFunction(text => [...document.querySelectorAll('span')].some(s => s.textContent === text), wanted, { timeout: 9000 }).then(() => true, () => false);

for (const name of Object.keys(files)) {
  await open(name);
  if (/BAD|BROKEN/.test(name)) { check(`${name} is refused`, await page.getByRole('alert').waitFor({ timeout: 5000 }).then(() => true, () => false)); continue; }
  check(`${name} plays`, await page.waitForFunction(() => [...document.querySelectorAll('span')].some(s => /^0:01 \/ 0:0[34]$/.test(s.textContent)), null, { timeout: 15000 }).then(() => true, () => false), await time());
  if (shots) await page.screenshot({ path: `${shots}/${name}-plays.png` });
  await button('Pause').click();
  const paused = await time();
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
  await page.waitForTimeout(1200);
  check('  pause holds', paused === await time(), paused);
  const box = await page.getByRole('slider', { name: 'Position' }).boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + 12);
  await page.waitForTimeout(200);
  check('  seek to the middle', /^0:0[12] /.test(await time()), await time());
  await button('Play').click();
  const end = paused.split(' / ')[1];
  check('  runs to the end', await waitTime(`${end} / ${end}`), await time());
  check('  and stops there', await shows('Play'));
  await page.keyboard.press(' ');
  check('  space starts again', await waitTime(`0:00 / ${end}`) && await shows('Pause'));
  await button('Stop').click();
  check('  stop goes to the start', await shows('Play') && (await time()).startsWith('0:00'));
}
await button('Open').click();
const inDialog = page.getByText('SONG.MID').nth(1); // the first one is on the desktop
await inDialog.waitFor();
if (shots) await page.screenshot({ path: `${shots}/open.png` });
await inDialog.dblclick();
check('the file dialog opens a song', await page.waitForFunction(() => [...document.querySelectorAll('span')].some(s => s.textContent === '0:01 / 0:03')).then(() => true, () => false));
await browser.close();
