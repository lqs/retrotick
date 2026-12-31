# RetroTick

<a lang="fr" href="./README.fr.md">Français</a> | <a lang="zh-Hans" href="./README.zh-Hans.md">简体中文</a> | <a lang="ja" href="./README.ja.md">日本語</a>

Runs old Windows and DOS programs in a browser tab. Drop an `.exe` on the page and it starts. There is no Windows underneath and nothing to install.

### [retrotick.com](https://retrotick.com/)

<img src="./docs/screenshots/desktop.webp" width="840" alt="Red Alert, Age of Empires, 3D Pinball, Jazz Jackrabbit 2 and Prince of Persia running side by side" />

One browser tab, five programs at once: Red Alert, Age of Empires: The Rise of Rome, 3D Pinball, Jazz Jackrabbit 2, and Prince of Persia for DOS.

<img src="./docs/screenshots/pal.webp" width="416" alt="Chinese Paladin, a DOS game" /> <img src="./docs/screenshots/3d-maze.webp" width="416" alt="The 3D Maze screen saver" />

Chinese Paladin (DOS) and the 3D Maze screen saver (OpenGL).

## How it works

x86 code runs on [v86](https://github.com/copy/v86), which compiles it to WebAssembly on the fly. v86 normally boots a whole PC with an operating system on its disk. RetroTick uses only the processor and answers the program's system calls itself, in TypeScript.

| Program | How it runs |
|---|---|
| Win32 (PE) | Ring 3, with a page directory per process, preemptive threads, and structured exception handling |
| Windows 3.x (NE) | Ring 3 on LDT selectors, with 16-bit KERNEL, USER and GDI |
| DOS (MZ, COM) | Real mode on a bare PC, with BIOS and DOS services provided by RetroTick |
| DOS extenders | DJGPP programs load the real CWSDPMI, which runs inside the emulator |
| Windows CE (ARM) | A small separate ARM interpreter; only basic programs work |

Windows and controls are drawn with Canvas and HTML. DirectDraw surfaces go to a canvas, DirectSound is mixed into Web Audio, OpenGL 1.x is translated to WebGL2, and Direct3D 6 is drawn in software. MIDI music is played by a built-in General MIDI and GS synthesizer. It has no recordings in it: every note is computed, partial by partial, from measurements of real instruments that take up 100 KB. DOS programs get VGA, Sound Blaster, AdLib, Gravis Ultrasound, PC speaker, EMS and XMS. Files, the registry and INI settings are kept in IndexedDB, so saved games survive a reload.

It also opens `.hlp` files, and shows the icons, dialogs, menus and other resources inside an executable.

## What runs

- Games: Red Alert, Age of Empires, Uncharted Waters IV, Commandos (tested up to the first mission), Jazz Jackrabbit 2, 3D Pinball, FreeCell, Solitaire, Minesweeper, SkiFree, Prince of Persia, Chinese Paladin
- Programs: Calculator, Notepad, Task Manager, Command Prompt, Sound Recorder, Winamp, PuTTY (opens, but cannot connect), QBasic
- Screen savers: 3D Maze, 3D Pipes, Flower Box, Mystify, Starfield, Bezier, Marquee

The small programs can be added from the welcome window. For the big games you need your own copy: drop the whole folder on the desktop.

Around 2,500 API functions are registered and a good number of them are stubs. Direct3D stops at version 6, there are no network connections, and GDI drawing ignores the scale of mapping modes.

## Development

```bash
npm install
npm run dev       # http://localhost:5173
npm run build     # writes dist/
```

Tests run programs in Node.js without a browser:

```bash
npx tsx tests/test-v86-kernel-hello.mjs
```

Many of them expect programs in `examples/`, which is not in the repository.

[`CLAUDE.md`](./CLAUDE.md) describes the code layout and how to get a new program running. Most of that work is finding out what Windows really does and implementing it. Fixes should be correct for every program, so please don't add special cases for a single one. Pull requests are welcome, whether written by hand or with an AI tool.

## License

[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Do what you like with it; no attribution needed. The first version of the code was generated entirely by AI.

Dependencies keep their own licenses: v86 is BSD 2-Clause; Preact, fflate and clsx are MIT.

`public/dos/cwsdpmi.bin` is CWSDPMI r7, Copyright (C) 1995-2010 Charles W Sandmann, distributed unmodified (compressed with gzip). You have the right to receive its source code and binary updates; both are in the [DJGPP archive](http://www.delorie.com/pub/djgpp/current/v2misc/) (`csdpmi7s.zip`, `csdpmi7b.zip`).

[Fusion Pixel Font](https://github.com/TakWolf/fusion-pixel-font) in `public/fonts/` is under the SIL OFL 1.1. It draws small text on bitmaps.

The programs shown here belong to their owners, and so do all product names and trademarks. RetroTick is not affiliated with any of them. If you hold the rights to one of the example programs and want it removed, please open an issue.
