# RetroTick

<b>English</b> | <a lang="fr" href="./README.fr.md">Français</a> | <a lang="zh-Hans" href="./README.zh-Hans.md">简体中文</a> | <a lang="ja" href="./README.ja.md">日本語</a>

<img src="./docs/screenshots/desktop.webp" width="100%" alt="Half-Life, Age of Empires, 3D Pinball, Jazz Jackrabbit 2 and Prince of Persia running at the same time in one browser tab" />

**These are the original programs.** Half-Life, Age of Empires, 3D Pinball, Jazz Jackrabbit 2 and Prince of Persia run at the same time in one browser tab, each from its unmodified 1990s `.exe`.

RetroTick executes the x86 machine code in the `.exe` and implements the Windows and DOS APIs that the program calls. The Minesweeper that runs here is `winmine.exe`, not a JavaScript version. Drop an `.exe` of your own on the page to run it. No copy of Windows is needed, and nothing has to be installed.

### [Play all five at retrotick.com →](https://retrotick.com/)

<table>
  <tr>
    <td width="33%"><img src="./docs/screenshots/red-alert.webp" alt="Red Alert" /><br /><b>Red Alert</b> · DirectDraw</td>
    <td width="33%"><img src="./docs/screenshots/word.webp" alt="Word 95" /><br /><b>Word 95</b> · Win32</td>
    <td width="33%"><img src="./docs/screenshots/doom2.webp" alt="DOOM II" /><br /><b>DOOM II</b> · DOS</td>
  </tr>
  <tr>
    <td width="33%"><img src="./docs/screenshots/chess.webp" alt="Chess" /><br /><b>Chess</b> · Windows 3.x</td>
    <td width="33%"><img src="./docs/screenshots/3d-maze.webp" alt="3D Maze" /><br /><b>3D Maze</b> · OpenGL</td>
    <td width="33%"><img src="./docs/screenshots/pal.webp" alt="Chinese Paladin" /><br /><b>Chinese Paladin</b> · DOS</td>
  </tr>
</table>

## How it works

When `winmine.exe` draws a square of the minefield:

1. Its x86 machine code runs on [v86](https://github.com/copy/v86), which translates it to WebAssembly at run time.
2. The code calls `BitBlt` through the import table of the executable. The RetroTick loader has pointed that entry to a stub, which executes `int 0x2E`.
3. The interrupt transfers control to JavaScript, and the TypeScript implementation of `BitBlt` copies the pixels to a canvas.

v86 is usually used to boot a complete PC from a disk image with an operating system. RetroTick uses only its CPU emulation and implements the Windows and DOS interfaces itself:

| Program | How it runs |
|---|---|
| Win32 (PE) | Ring 3, with a page directory per process, preemptive threads, and structured exception handling |
| Windows 3.x (NE) | Ring 3 on LDT selectors, with 16-bit KERNEL, USER and GDI |
| DOS (MZ, COM) | Real mode on a bare PC, with BIOS and DOS services provided by RetroTick |
| DOS extenders | DJGPP programs load the real CWSDPMI, which runs inside the emulator |
| Windows CE (ARM) | A small separate ARM interpreter; only basic programs work |

### Controls in HTML and CSS

Standard controls are DOM elements, placed with absolute positioning over the canvas of their window. When a program creates a child window of a built-in class, RetroTick reads its class, position, style bits, text and state, and renders the matching Preact component:

| Window class | Rendered as |
|---|---|
| `BUTTON` | `<button>`, or `<input>` for check boxes and radio buttons. The 3D edges are `border-color` and inset `box-shadow` |
| `EDIT` | `<input>`, or `<textarea>` with `ES_MULTILINE`. Text selection and input methods are those of the browser |
| `RICHEDIT` | A `contenteditable` element |
| `LISTBOX`, `COMBOBOX`, `SysListView32`, `SysTreeView32`, `SysTabControl32`, `msctls_progress32`, scroll bars | Components in [`src/components/win2k/`](./src/components/win2k), with the colors and dimensions of Windows 2000 |

- **Input:** DOM events become window messages. A click on a `<button>` posts `WM_COMMAND` to the parent window, and typing in an `<input>` updates the window text and posts `EN_CHANGE`. The message loop of the program handles them.
- **Output:** when the program changes a control, for example with `SetWindowText`, the component is rendered again.
- **Custom drawing:** an owner-drawn button is a `<canvas>` that the program paints in `WM_DRAWITEM`. Other buttons have a transparent `<canvas>` on top for programs that paint over them.

### Devices and storage

- **Graphics:** DirectDraw surfaces are shown on a canvas. OpenGL 1.x and Direct3D 9 calls are translated to WebGL2. Direct3D up to version 6 uses a software rasterizer. For DOS programs, VGA is emulated.
- **Sound:** DirectSound buffers are mixed and played through Web Audio. For DOS programs, Sound Blaster, AdLib, Gravis Ultrasound and the PC speaker are emulated.
- **MIDI:** a built-in General MIDI and GS synthesizer that uses no samples. Notes are computed by additive synthesis from 100 KB of spectral measurements of real instruments, and by formulas for the other sounds.
- **Storage:** files, the registry and INI settings are kept in IndexedDB, so saved games survive a reload.

It also opens `.hlp` files and `.iso` images, and shows the icons, dialogs, menus and other resources inside an executable.

## What runs

**From the welcome window:** Half-Life: Uplink, Age of Empires Trial, Jazz Jackrabbit 2 Shareware, Prince of Persia Demo, 3D Pinball, Minesweeper, Solitaire, FreeCell, SkiFree, Reversi, 28 games of the Microsoft Entertainment Pack, 3D Maze, 3D Pipes, Flower Box, QBasic, Command Prompt.

**With your own copy**, by dropping the whole folder on the desktop: Red Alert, DOOM II, Age of Empires: The Rise of Rome, Uncharted Waters IV, Commandos (tested up to the first mission), Chinese Paladin, Word, Excel and PowerPoint 95, Winamp, PuTTY (opens, but cannot connect).

**What is missing:** around 2,500 API functions are registered and many of them are stubs. There are no network connections and no Direct3D 7 or 8.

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
