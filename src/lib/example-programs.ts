import { addFile, dispatchDesktopFilesChanged } from './file-store';
import { readTar } from './tar';

/** Each program is a compressed archive made by scripts/pack-program.mjs, with its icon beside it */
const SOURCE = 'https://static.retrotick.com/apps/';

export interface ExampleProgram {
  id: string;
  title: string;
  /** What to start, as a path on the desktop, or the folder to open for several programs */
  run: string;
  commandLine?: string;
  /** Files of its setup, which are not put on the desktop; the archive stays complete, as licenses demand */
  setupFiles?: string[];
  /** What its license wants to be said wherever it is offered */
  notice?: string;
  /** Size of the download, for those that take a while */
  megabytes?: number;
}

export interface ExampleGroup {
  labelKey: 'games' | 'programs' | 'screenSavers';
  items: ExampleProgram[];
}

export const EXAMPLE_GROUPS: ExampleGroup[] = [
  { labelKey: 'games', items: [
    { id: 'uplink', title: 'Half-Life: Uplink', run: 'Half-Life Uplink/hldemo.exe', commandLine: '-nosierra', megabytes: 49 },
    { id: 'empires-trial', title: 'Age of Empires Trial', run: 'Age of Empires Trial/empires.exe', megabytes: 25,
      setupFiles: ['UNINSTAL.EXE', 'SETUPENU.DLL', 'dplay50a.EXE'] },
    { id: 'jackrabbit2', title: 'Jazz Jackrabbit 2 Shareware', run: 'Jazz Jackrabbit 2 Shareware/Jazz2.exe', megabytes: 19, setupFiles: ['UnInst.exe'],
      notice: 'Owned by Epic MegaGames, Inc. Created by Orange Games.\nShareware is software to try before you buy it.' },
    { id: 'persia-demo', title: 'Prince of Persia Demo', run: 'Prince of Persia Demo/PRINCE.EXE' },
    { id: 'space-cadet', title: '3D Pinball', run: '3D Pinball/pinball.exe' },
    { id: 'winmine', title: 'Minesweeper', run: 'winmine.exe' },
    { id: 'sol', title: 'Solitaire', run: 'sol.exe' },
    { id: 'freecell', title: 'FreeCell', run: 'freecell.exe' },
    { id: 'skifree', title: 'SkiFree', run: 'ski32.exe' },
    { id: 'reversi', title: 'Reversi', run: 'REVERSI.EXE' },
    { id: 'entpack', title: 'Microsoft Entertainment Pack (28 games)', run: 'Entertainment Pack/' },
  ] },
  { labelKey: 'screenSavers', items: [
    { id: 'maze', title: '3D Maze', run: 'ssmaze.scr' },
    { id: 'pipes', title: '3D Pipes', run: 'sspipes.scr' },
    { id: 'flowerbox', title: 'Flower Box', run: 'ssflwbox.scr' },
  ] },
  { labelKey: 'programs', items: [
    { id: 'qbasic', title: 'QBasic', run: 'qbasic.exe' },
    { id: 'cmd', title: 'Command Prompt', run: 'cmd.exe' },
  ] },
];

export const EXAMPLE_PROGRAMS = EXAMPLE_GROUPS.flatMap(group => group.items);

export const iconOf = ({ id }: ExampleProgram) => `${SOURCE}${id}.png`;

/** The stored file to start, if the program is there already */
export function storedProgram({ run }: ExampleProgram, names: string[]): string | undefined {
  return names.find(name => name.toLowerCase() === run.toLowerCase());
}

/** Download a program and put it on the desktop; `progress` gets the part that has arrived, from 0 to 1 */
export async function fetchProgram({ id, run, setupFiles = [] }: ExampleProgram, progress: (part: number) => void): Promise<void> {
  const response = await fetch(`${SOURCE}${id}.bin`);
  if (!response.ok || !response.body) throw new Error(`${response.status} ${response.statusText}`);
  const total = Number(response.headers.get('Content-Length'));
  let arrived = 0;
  const counted = response.body.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, controller) {
      arrived += chunk.length;
      if (total) progress(Math.min(1, arrived / total));
      controller.enqueue(chunk);
    },
  }));
  const archive = new Uint8Array(await new Response(counted.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  // The program itself comes last: once it is there, everything is
  const entries = readTar(archive).filter(({ path }) => !setupFiles.includes(path.slice(path.lastIndexOf('/') + 1)))
    .sort((a, b) => Number(a.path === run) - Number(b.path === run));
  for (const { path, data, isFolder } of entries) await addFile(isFolder ? path.replace(/\/*$/, '/') : path, data.slice().buffer);
  dispatchDesktopFilesChanged({ source: 'ui', added: entries.map(entry => entry.path) });
}
