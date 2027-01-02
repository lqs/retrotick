# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

RetroTick is a browser-based x86 emulator that runs classic Windows PE/NE/MZ executables. Built with Preact + Vite + TypeScript + Tailwind CSS.

## Commands

- `npm run build` — Production build to `dist/`
- `npm run check` — Alias for `npm run build` (catches type errors and regressions)
- `timeout 2 npx tsx tests/test-<name>.mjs` — Run a headless test for a specific exe

No test runner or linter scripts are configured.

## Architecture

### Core Layers

**PE/NE Parsing** (`src/lib/pe/`): Binary parsing of Windows executables. `parse.ts` handles PE header parsing and resource directory tree walking. Each `extract-*.ts` file handles one resource type (bitmap, icon, cursor, dialog, menu, string, version, accelerator, AVI, WAV, manifest, Delphi DFM, imports, exports). `decode-dib.ts` handles DIB-to-image conversion, `decode-icon.ts` icons and cursors. RVA-to-file-offset mapping converts virtual addresses to actual file positions.

**x86 execution**: all x86 code runs on [v86](https://github.com/copy/v86) (npm `v86`, `public/v86.wasm`, which must be copied from the package's `build/` after an update); there is no interpreter of our own. Each kind of program gets its own set-up:
- DOS (MZ/COM) — `machine/dos-machine.ts`: a bare PC, real mode at power-on. BIOS and DOS services trap to JS (`dos/`)
- Win16 (NE) — `machine/ne-machine.ts`: ring 3 on LDT selectors
- Win32 (PE) — `v86/kernel-*.ts`: ring 3 with a page directory per process, `int 0x2E` API thunks, preemptive threads
- WinCE (PE, ARM) — `arm/`: a separate ARM interpreter; `emu.cpu` is undefined there

`src/lib/emu/machine/` holds what the first two share: `v86-host.ts` (v86 instance, port dispatch), `guest-cpu.ts` / `register-file.ts` (register access), `guest-memory.ts` (JS view of guest RAM), `pic.ts` (8259 state), `trap.ts` (guest → JS trap).

`src/lib/emu/v86/` holds the Win32 kernel: `kernel-runtime.ts` (scheduler, API dispatch, callbacks), `kernel-bootstrap.ts` (process creation), `kernel-pe.ts` (image loading), `kernel-stub.ts` (GDT/IDT/trap stubs), `faults.ts` (CPU exceptions → SEH), `addrspace.ts` (page tables), `kernel-adapters.ts` (CPU/memory views for API handlers), `fast-views.ts` (plain typed arrays over v86's registers and memory), `kconst.ts` (layout constants).

A program started with CreateProcess gets a window and an emulator of its own (`emu.onCreateProcess`), or shares the console of its parent (`emu.onCreateChildConsole`); without a UI it runs on the parent's kernel.

An API handler that calls guest code as its last step should use `emu.tailCallWndProc`, and one that waits should use `emu.parkThen` (or `emu.suspendCall`, when it only waits for a result); `callWndProc`/`callCallback` run the guest synchronously, where nothing can wait. In Win16 the last step is `continueWith16` (`emu-exec16.ts`). `emu.callApi('GDI32.DLL:LineTo', ...args)` calls another API that returns at once.

**Emulator Core** (`src/lib/emu/`):
- `memory.ts` — Base class for guest memory (sparse storage of its own) with string and ANSI code page support
- `emulator.ts` — Emulator class with fields, heap/virtual alloc, arg reading, timer mgmt, delegates; `ApiDef`, `Win32Dll`, `Win16Module` for unified API registration
- `thread.ts` — Thread state management
- `pe-loader.ts` / `ne-loader.ts` / `mz-loader.ts` — Load PE32, NE (16-bit), and MZ (DOS) executables into memory
- `emu-exec.ts`, `emu-exec16.ts`, `emu-exec-dos.ts`, `emu-exec-arm.ts` — run loop, callWndProc(), completeThunk() per kind of program
- `emu-load.ts` — load() and findResourceEntry()
- `ne-libraries.ts` — libraries of Win16 programs, loaded at the start or by LoadLibrary (`win16/kernel/load-library.ts`)
- `emu-thunks-pe.ts` — Win32 thunk table builder, IAT verification, TEB init
- `emu-thunks-ne.ts` — Win16 thunk table builder, resource string reader
- `emu-render.ts` — fillTextBitmap, renderChildControls, sendDrawItem
- `device-caps.ts`, `device-palette.ts` — what the screen can do, and its palette, for Win16 and Win32
- `ne-resources.ts` — resources of Win16 programs and libraries
- `frame-dc.ts` — GetWindowDC: drawing on the frame and menu bar of the main window
- `emu-window.ts` — DC management, canvas setup, SEH dispatch, resource loading
- `dos/` — DOS and BIOS services (INT 21h etc.) and the PC devices for MZ/COM executables. `process.ts` holds EXEC/exit/TSR, `mcb.ts` the conventional memory blocks, `country.ts` the country services. Tables that DOS gives to programs belong into the ROM area (`bios-rom.ts`), never into `allocHeap`, which is the program's own memory here
- `system-files.ts` — files that come with the emulated PC (`public/dos/`). DPMI is not emulated: DJGPP programs start the real `C:\CWSDPMI.EXE`, which runs inside v86
- `start-program.ts` — starting another program (CreateProcess, WinExec, LoadModule), with the libraries of its folder
- `session.ts` — what the programs of one desktop share: windows, messages, named objects and named memory
- `file-manager.ts` — Virtual filesystem backed by IndexedDB. The desktop is D:; folders of C: are kept there too, except C:\WINDOWS and C:\TEMP, which are in memory and shared with started programs
- `short-names.ts` — the 8.3 names that DOS and Win16 programs see for long file names
- `ini-files.ts` (with `src/lib/ini-text.ts`) — INI files for Win16 and Win32
- `text-encoding.ts` — ANSI code pages; `rect-list.ts` — lists of boxes
- `window-surface.ts` — several DCs on one canvas, and which part of a window shows (`isOnSurface` tells window DCs from memory DCs, which draw on the canvas of their bitmap); `update-area.ts` — what a window has to repaint (never set `needsPaint` directly), and LockWindowUpdate
- `window-canvas.ts` — contexts of window canvases: in memory for GDI programs, which read pixels back all the time, on the graphics processor for programs with OpenGL or DirectX. Get them with `windowContext`, never with `getContext`
- `code-page.ts` — choosing the ANSI code page from a program's or DLL's text
- `pointer-hold.ts` — notices programs that keep putting the pointer back (mouse look); the page then locks the mouse at a click
- `key-translation.ts` — scan codes, virtual keys and characters, for Win16 and Win32
- `process-registry.ts` — the programs that run, for the process functions (`win32/system-information.ts`, `psapi.ts`); ending one
- `common-dialogs.ts` — what the common dialogs (`win32/comdlg/`) ask the page to show (`src/components/dialogs/`, `win2k/FileDialog.tsx`)
- `atom-table.ts`, `format-float.ts` — as their names say
- `cp437.ts` — CP437 (DOS) character encoding table
- `format.ts` — Formatting utilities

**Windows API Stubs** (`src/lib/emu/win32/`): Modular — subdirectories per major DLL, files per functional area:
- `kernel32/` — open-process, version-info, enum-formats, threads (DllMain hears of them), atom, builtin-modules, console, create-process, env, file, file-mapping, format-message, heap, locale, locale-info, locale-names, module, number-format, process, profile, query-memory (VirtualQuery), date-picture, replace-file, resource, search-path, slim-locks, string, sync, sysinfo, temp-file, text-mapping, threadpool, tls, virtual-memory, waits
- `user32/` — desktops, desktop-window, monitors, window-position, window-order, show-window, child-frame, window-text, caret, menu-pictures, edit-keys, edit-positions, paint-into (controls on a picture of the program), rich-edit (for programs without RICHED20.DLL; `src/lib/rtf.ts`), accelerators, char-types, clipboard, control-colors (WM_CTLCOLOR*), create-window, cursor, ddeml (DDE between programs; `exchange.ts` is shared through the session), display-settings, dialog, dialog-keys (IsDialogMessage), drag-detect, find-window, focus, foreign-windows (of other programs), hooks, icon, input, list-view, mdi, menu, message, misc, owner-drawn-list, paint, rect, register-class, resource, scroll, scroll-bars, stacking, static-images, status-bar, system-metrics, text, text-output, timer, toolbar, tree-view (`tree-view-messages.ts`, `tree-view-input.ts`; the page draws it, `TreeViewControl.tsx`), caption-move (moving a window that paints its own frame), window-shape (SetWindowRgn), plain-areas (static rectangles and frames, painted into the picture of their window), window-long, wndproc
- `gdi32/` — figures and draw-figures (shapes without anti-aliasing), paint-layers, flood-fill, text-metrics, symbol-fonts, clip, region-shape, bitmap, brush, dib-colors, monochrome, set-dibits, dc, draw, font-resource, glyphs, mask-blt, metafile (WMF; `emf-*.ts` enhanced metafiles), palette, path (`path-shape.ts` outlines), pen-line, region, scaling (mapping modes: wrap a handler that draws in `scaled`), select, text, text-out
- `advapi32.ts` — registry, security; `acl.ts`, `security-descriptor.ts`
- `comctl32.ts` — common controls
- `comdlg32.ts` — common dialogs; `file-dialog.ts` — IFileOpenDialog and IFileSaveDialog; `file-picker.ts` — what both use; `shell-item.ts` — IShellItem
- `window-subclass.ts` — SetWindowSubclass; `known-folders.ts` — SHGetKnownFolderPath
- `shell32.ts`, `winspool.ts`, `winmm.ts` (`winmm-mmio.ts`, `winmm-mixer.ts`, `winmm-wave-out.ts`, `winmm-wave-in.ts`, `winmm-midi-out.ts`, `winmm-midi-stream.ts`, `winmm-shared.ts`), `dplayx.ts`, `msvfw32.ts`, `ws2_32.ts` — misc DLLs
- `msvcrt.ts` — C runtime (cdecl)
- `opengl/` — OpenGL 1.1 on WebGL2: `context.ts` is one rendering context, `state.ts` its state, `surface.ts` the picture of one window, `present.ts` brings it to the window. `registrar.ts` declares a command once for calls and for display lists, `api-*.ts` use it. `primitives.ts` and `pipeline.ts` put vertices together and draw them, `shader.ts` writes the shaders; `hits.ts` is selection and feedback. `glu32.ts`, `opengl/quadrics.ts` — GLU without tessellators and NURBS
- `ddraw/` — DirectDraw 1–7: surfaces, blits, palettes, flips (`display.ts` shows the picture and times the frames)
- `d3d/` — Direct3D up to version 6 (IDirect3D3): `process-vertices.ts` and `lighting.ts` transform and light in software, then `gpu.ts` and `gpu-*.ts` draw with WebGL2, or `rasterizer.ts` where that is missing. The pixels of a surface are in memory or in its `picture` on the graphics processor; call `beforeAccess` before reading them and `pixelsChanged` after writing
- `d3d9/` — Direct3D 9 on WebGL2: `device.ts` and `methods-*.ts` are the interface, `renderer.ts` draws, `shader-*.ts` translate shader bytecode to GLSL, `fixed-function.ts` writes shaders for programs without their own. Pictures are stored first line first, as Direct3D has them
- `dsound/` — DirectSound buffers mixed into Web Audio: `mixer.ts` mixes the next moments again and again, because programs write into a buffer until shortly before it is heard; `output.ts` lets a worklet replace sound that is not heard yet
- `dinput/` — DirectInput keyboard and mouse
- `amstream/` — films (AVI: Cinepak, RLE, Video 1) played through the multimedia streaming interfaces
- `mci/` — `mciSendCommand` and `mciSendString` (`command-strings.ts`); devices for films and sound files (`media.ts`), and the sequencer, which plays MIDI files through `src/lib/midi/`
- `src/lib/midi/` — a General MIDI and GS synthesizer without samples: `synth.ts` plays buffers that workers compute (`sound-store.ts`, `sounds.ts`). `tone-map.ts` says which instrument a program is (a tone is `program + 128 * variation`), `real-tones.ts` and `variations.ts` build acoustic instruments from physical models, `tones.ts` synthesizers from formulas. `models.ts` turns the constants in `public/midi/instruments.json` (stiffness, damping, place of the stroke, resonances of the body…) into partials and noise, `additive.ts` renders them; models of their own: `bars.ts`, `pipes.ts`, `electric-keys.ts`, `voices.ts`, `sitar.ts`, `collisions.ts` (shakers, guiro, whistle). `drum-sets.ts` says which drum is on which key; `percussion.ts`, `gliding.ts` and `sound-effects.ts` compute what moves in pitch. `voicing.ts` balances the registers, `LEVELS` in `tone-map.ts` and the gains of the drums the loudness; measure again after changing a sound
- `com-object.ts`, `com-class.ts` — COM objects implemented here
- `ole32.ts`, `ole/` — COM/OLE: compound files, storages, streams, monikers, class objects (`class-objects.ts`, those of programs, of libraries in the registry, and our own)
- `oleaut32.ts`, `automation/` — BSTR, VARIANT, DECIMAL, number and date formats, safe arrays, type libraries, error info, the standard font and picture objects. The Visual Basic runtime stops looking for functions here at the first one that is missing
- `crt/` — parts of the C runtime: files, time, strings, mbstring, arguments, threads
- `property-sheet.ts`, `image-list.ts`, `shell-namespace.ts`, `hhctrl.ts`, `lz32.ts`, `sid.ts` — as their names say
- `setupapi.ts` — INF files (`src/lib/inf-text.ts` reads them, `inf-install.ts` copies files and changes the registry)
- `unsupported.ts` — functions that only report that they are not there
- `psapi.ts`, `rpcrt4.ts`, `wininet.ts`, `avifil32.ts`, `shlwapi.ts`, `iphlpapi.ts`, `msacm32.ts` (drivers, formats and streams; converts PCM only), `version.ts` — misc
- `handles.ts` — Unified handle table
- `helpers.ts` — Shared helper functions
- `types.ts` — Win32 constants and type definitions

**Win16 API Stubs** (`src/lib/emu/win16/`): Windows 3.x NE executable support:
- `open-file.ts` — OpenFile, _lopen and _lcreat
- `kernel/` — atom, dos, error, file, generic-thunks, load-library, local-heap, memory, misc, module, profile, registry, resource, string, task
- `shared.ts` — functions that Win16 and Win32 have in common are written once, for Win32; its tables say how the arguments are widened. `shared-gdi.ts` and `user/shared-user.ts` list them. Write a function of its own for Win16 only when it calls the program back or has another structure (`gdi-structures.ts`)
- `user/` — destroy-window, dialog, dialog-box (creation from templates), dialog-messages, directory-listing, placement, edit-messages, icon, list-messages, mdi-messages, message, message-receiver, misc, modal-dialog, paint, pending-paint, rect, resource, system-classes, window, window-words
- `gdi.ts` — the rest of the graphics device interface
- `shell.ts`, `commdlg.ts`, `commctrl.ts`, `mmsystem.ts`, `keyboard.ts`, `ddeml.ts`, `win87em.ts`
- `lzexpand.ts`, `sound.ts`, `ver.ts`, `sconfig.ts` (Workgroup Security)

**UI Components** (`src/components/`): Display components per resource type. `win2k/` contains 24 widgets mimicking Windows 2000 UI (Window, Button, Edit, ListBox, ListView, TreeView, ComboBox, TabControl, MenuBar, Taskbar, MessageBox, etc.). `EmulatorView.tsx` renders emulated programs via Canvas + HTML controls. `ConsoleView.tsx` shows DOS programs and Win32 consoles; `console-text.ts` draws their text with the bitmap font of a PC. `full-screen.ts` shows a program on the whole screen when the user presses the button in its title bar, with the mouse locked (`locked-pointer.ts`). `App.tsx` manages the desktop, taskbar, and multi-window state.

**Welcome window**: `WelcomeWindow.tsx` shows the programs of `src/lib/example-programs.ts`; the chosen ones are downloaded to the desktop with one button, and a click on one that is there starts it. They are on static.retrotick.com under `apps/`, as `<id>.bin` (made by `scripts/pack-program.mjs`, read by `src/lib/tar.ts`) and `<id>.png`. Everything that opens a stored file goes through `src/lib/open-program.ts`.

**Media player**: `MediaPlayerWindow.tsx` plays files that are opened on the desktop. `src/lib/media/playback.ts` chooses what plays them: the MIDI synthesizer, the film decoders of `amstream/`, or the browser.

**Files from the user**: `src/lib/dropped-files.ts` stores what is dropped on the desktop or a folder; an `.iso` becomes a folder (`disc-image.ts`).

### Key Patterns

- JSX uses Preact (React compat via tsconfig path aliases)
- `useBlobUrls` hook manages object URL lifecycle with automatic cleanup
- DIB-to-PNG conversion in `decode-dib.ts` and `image.ts` for rendering Windows bitmaps
- Resource extraction functions are parallel/independent — each returns typed results from parsed PE data
- Language detection from PE resource language IDs, propagated as `lang` attributes for correct CJK font rendering
- OpenGL 1.x immediate-mode pipeline mapped to WebGL2 for 3D screen savers

### Generic Emulator Rule

RetroTick is a **generic Windows emulator**, not an emulator for any specific application. Every fix and every API implementation must benefit **all** executables, never just one. Never add app-specific hacks or workarounds (e.g. "if this is WINFILE then..."). When something doesn't work for a particular app, find out what Windows actually does (Microsoft docs, Wine source) and implement the correct API behavior. The app's misbehavior is a symptom — fix the root cause in the emulator.

### Code Style Rules

1. **File size limit**: Keep each file under 500 lines. When a file grows beyond this, split independent functionality into separate files.
2. **Constants in shared locations**: Define Win32/Win16 constants (message codes, style flags, struct sizes, etc.) in shared `types.ts` or `constants.ts` files — not scattered across individual handler files. Import from the shared location.

### Shell Command Rules

1. **No multi-command bash lines**: Never chain multiple commands on a single line (`&&`, `||`, `;`, `|`). On this system, multi-command bash lines always require explicit user approval, which is slow and disruptive. Instead, write a temporary `.mjs` JavaScript script that performs all the steps, then execute it with a single `npx tsx` command. If bash is absolutely necessary, always use the same filename `temp_script.sh` so that only one approval is needed (the system remembers approved script names).
2. **Never use `sed`**: The `sed` command requires explicit approval for write/execute operations. Use the Edit tool for file modifications, or handle text transformations in `.mjs` scripts.

## Skill: Supporting a New EXE

When asked to make `examples/<name>.exe` run in the emulator, follow this iterative workflow:

### Important Rules

1. **Always use `timeout 2`** when test-running to save time: `timeout 2 npx tsx tests/test-<name>.mjs 2>&1`
2. **Always check Microsoft documentation or public headers** for constant value definitions, API argument counts, struct types and sizes. Never guess these — look them up in official sources.
3. **Always fix Unimplemented APIs and missing arg counts first** before fixing other issues (unknown opcodes, WILD EIP, etc.). Most crashes and opcode errors are caused by unimplemented APIs returning bad values or missing stackBytes corrupting the stack — fix the root cause first.
4. **Always define constant values as named `const`** — look up the correct value from Microsoft documentation or public headers, then define it as a named constant (e.g. `const WM_PAINT = 0x000F;`). Never hardcode magic numbers directly into the code.

### Step 1: Create test harness

Copy an existing `tests/test-*.mjs` (e.g. `tests/test-calc.mjs`), change the filename to the target exe. The test file runs the emulator **headlessly via Node.js** — no dev server needed. It uses mock Canvas/OffscreenCanvas objects, loads the PE, creates an Emulator, and runs ticks until `emu.waitingForMessage` becomes true (= reached message loop = success).

After reaching the message loop, the test can simulate user input via `emu.postMessage()` (e.g. `WM_COMMAND` for button clicks, `WM_KEYDOWN`/`WM_CHAR` for keyboard input) and verify results by inspecting window state (child windows, control text, title bar, etc.).

**API tracing**: Set `emu.traceApi = true` to log every Win32/Win16 API call (prints `[API] DLL:FuncName` to console). Useful for debugging which APIs are called during specific message handling.

```bash
timeout 2 npx tsx tests/test-<name>.mjs 2>&1
```

### Step 2: Fix `No API definition` warnings

The output shows `[THUNK] No API definition for DLL:FuncName — defaulting to stackBytes=0`. Every missing definition defaults to stackBytes=0, which **corrupts the stack** for stdcall functions that take arguments. Fix by adding a `register()` call in the appropriate API module file (e.g. `kernel32.register('FuncName', nArgs, handler)`). Look up the correct argument count from the Win32 API docs (MSVCRT is cdecl so nArgs=0 is correct for it).

### Step 3: Fix crashes (WILD EIP)

If the output shows `[WILD EIP]`, check the **THUNK TRACE** at the bottom — the last few thunks before the crash reveal which API returned a bad value or corrupted the stack. Common causes:
- Missing API definition / stackBytes (Step 2) — the most frequent cause
- An API returning 0 when the caller dereferences the result (e.g. `LocalSize` returning 0 for a valid allocation)

### Step 4: Fix `Window class not found`

If CreateWindowEx fails because a class isn't found, check case sensitivity. Built-in classes are registered as uppercase (`EDIT`, `BUTTON`, `STATIC`, etc.) in `src/lib/emu/win32/user32/register-class.ts`. The lookup in `create-window.ts` should fall back to `.toUpperCase()`.

### Step 5: Implement `Unimplemented API` stubs

After API definitions are added and the program doesn't crash, the output shows `Unimplemented API: DLL:FuncName` for APIs that are called but have no handler. These return 0 by default, which is often fine but sometimes needs a real implementation.

Priority order:
1. **APIs that crash the program** — if the program halts right after an unimplemented call
2. **APIs called during init** (before message loop) — the program may abort if these fail
3. **APIs called later** (after message loop) — can be deferred

Common stub patterns:
- **Return 0/FALSE** for functions that "fail gracefully" (GetOpenFileName, FindFirstFile)
- **Return 1/TRUE** for functions that "always succeed" (RegCloseKey, CloseHandle)
- **Write to out-pointer** for functions that return data via pointer args (RegCreateKey writes a pseudo handle)
- **W variants** usually mirror the A version but use `readUTF16String`/`writeU16` instead of `readCString`/`writeU8`

### Step 6: Iterate

Re-run the test after each batch of fixes. The goal is `[TEST] SUCCESS: Reached message loop`. Once reached, the exe can be loaded in the browser UI.

### Checklist

- [ ] Test harness created and runs
- [ ] No `[THUNK] No API definition` warnings
- [ ] No `[WILD EIP]` crashes
- [ ] No `Window class not found` errors
- [ ] `[TEST] SUCCESS: Reached message loop`
- [ ] All `Unimplemented API` calls during init are stubbed
