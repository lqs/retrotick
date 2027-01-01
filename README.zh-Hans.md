<div lang="zh-Hans">

# RetroTick

<a lang="en" href="./README.md">English</a> | <a lang="fr" href="./README.fr.md">Français</a> | <b>简体中文</b> | <a lang="ja" href="./README.ja.md">日本語</a>

<img src="./docs/screenshots/desktop.webp" width="100%" alt="Half-Life、帝国时代、三维弹球、爵士兔 2 和波斯王子在同一个浏览器标签页里同时运行" />

**图中运行的都是原版程序。** Half-Life、帝国时代、三维弹球、爵士兔 2 和波斯王子在同一个浏览器标签页里同时运行，用的都是上世纪 90 年代未经修改的 `.exe`。

RetroTick 执行 `.exe` 文件里的 x86 机器码，并实现程序调用的 Windows 和 DOS API。在它上面运行的扫雷就是 `winmine.exe`，不是 JavaScript 重写版。把你自己的 `.exe` 拖进页面就能运行，不需要 Windows，也不用安装任何东西。

### [到 retrotick.com 玩这五个游戏 →](https://retrotick.com/)

<table>
  <tr>
    <td width="33%"><img src="./docs/screenshots/red-alert.webp" alt="红色警戒" /><br /><b>红色警戒</b> · DirectDraw</td>
    <td width="33%"><img src="./docs/screenshots/word.webp" alt="Word 95" /><br /><b>Word 95</b> · Win32</td>
    <td width="33%"><img src="./docs/screenshots/doom2.webp" alt="毁灭战士 II" /><br /><b>毁灭战士 II</b> · DOS</td>
  </tr>
  <tr>
    <td width="33%"><img src="./docs/screenshots/chess.webp" alt="国际象棋" /><br /><b>国际象棋</b> · Windows 3.x</td>
    <td width="33%"><img src="./docs/screenshots/3d-maze.webp" alt="三维迷宫" /><br /><b>三维迷宫</b> · OpenGL</td>
    <td width="33%"><img src="./docs/screenshots/pal.webp" alt="仙剑奇侠传" /><br /><b>仙剑奇侠传</b> · DOS</td>
  </tr>
</table>

## 原理

以 `winmine.exe` 绘制一个雷区格子为例：

1. 它的 x86 机器码在 [v86](https://github.com/copy/v86) 上执行，v86 在运行时把 x86 代码编译成 WebAssembly。
2. 代码通过可执行文件的导入表调用 `BitBlt`。RetroTick 的加载器已把这一项指向一段桩代码，桩代码执行 `int 0x2E`。
3. 中断把控制权转给 JavaScript，由 TypeScript 实现的 `BitBlt` 把像素复制到 Canvas。

v86 通常用来从装有操作系统的磁盘映像启动一台完整的 PC。RetroTick 只使用它的 CPU 模拟，Windows 和 DOS 的接口由 RetroTick 自己实现：

| 程序 | 运行方式 |
|---|---|
| Win32（PE） | ring 3，每个进程有自己的页目录，支持抢占式线程和结构化异常处理 |
| Windows 3.x（NE） | ring 3，使用 LDT 选择子，配有 16 位的 KERNEL、USER 和 GDI |
| DOS（MZ、COM） | 在裸机上以实模式运行，BIOS 和 DOS 服务由 RetroTick 提供 |
| DOS 扩展器 | DJGPP 程序会加载真正的 CWSDPMI，它本身也在模拟器里运行 |
| Windows CE（ARM） | 另有一个小型 ARM 解释器，只能跑简单的程序 |

### 用 HTML 和 CSS 渲染控件

标准控件是 DOM 元素，以绝对定位叠放在所属窗口的 Canvas 上。程序用内置窗口类创建子窗口后，RetroTick 读取它的类名、位置、样式位、文本和状态，渲染对应的 Preact 组件：

| 窗口类 | 渲染方式 |
|---|---|
| `BUTTON` | `<button>`；复选框和单选按钮是 `<input>`。立体边框由 `border-color` 和内嵌 `box-shadow` 实现 |
| `EDIT` | `<input>`；带 `ES_MULTILINE` 样式时是 `<textarea>`。文本选择和输入法由浏览器提供 |
| `RICHEDIT` | `contenteditable` 元素 |
| `LISTBOX`、`COMBOBOX`、`SysListView32`、`SysTreeView32`、`SysTabControl32`、`msctls_progress32`、滚动条 | [`src/components/win2k/`](./src/components/win2k) 里的组件，颜色和尺寸与 Windows 2000 一致 |

- **输入：** DOM 事件转换成窗口消息。点击 `<button>` 会向父窗口投递 `WM_COMMAND`；在 `<input>` 里输入会更新窗口文本，并投递 `EN_CHANGE` 通知。这些消息由程序自己的消息循环处理。
- **输出：** 程序修改控件时（例如调用 `SetWindowText`），对应的组件重新渲染。
- **自绘：** 自绘按钮（owner-draw）是一个 `<canvas>`，由程序在处理 `WM_DRAWITEM` 时绘制。其他按钮上方有一层透明的 `<canvas>`，用于显示程序在按钮上绘制的内容。

### 设备与存储

- **图形：** DirectDraw 表面显示在 Canvas 上，OpenGL 1.x 和 Direct3D 9 的调用转换成 WebGL2，Direct3D 6 及更早版本使用软件光栅化。为 DOS 程序模拟 VGA。
- **声音：** DirectSound 缓冲区混音后通过 Web Audio 播放。为 DOS 程序模拟 Sound Blaster、AdLib、Gravis Ultrasound 和 PC 扬声器。
- **MIDI：** 内置支持 General MIDI 和 GS 的合成器，不使用采样。真实乐器的音色根据 100 KB 的频谱测量数据做加法合成，其余音色由公式计算。
- **存储：** 文件、注册表和 INI 设置保存在 IndexedDB 里，刷新页面后存档还在。

它还能打开 `.hlp` 帮助文件和 `.iso` 光盘映像，查看可执行文件里的图标、对话框、菜单等资源。

## 能跑什么

**欢迎窗口里直接安装：** Half-Life: Uplink、帝国时代试玩版、爵士兔 2 共享版、波斯王子试玩版、三维弹球、扫雷、纸牌、空当接龙、SkiFree、黑白棋、Microsoft Entertainment Pack 的 28 个游戏、三维迷宫、三维管道、花盒、QBasic、命令提示符。

**需要自备，把整个文件夹拖到桌面上：** 红色警戒、毁灭战士 II、帝国时代：罗马复兴、大航海时代 IV、盟军敢死队（试到第一关）、仙剑奇侠传、Word / Excel / PowerPoint 95、Winamp、PuTTY（能打开，但连不上网）。

**还缺什么：** 已注册约 2500 个 API 函数，其中很多只是桩函数（stub）。不支持网络连接，不支持 Direct3D 7 和 8。

## 开发

```bash
npm install
npm run dev       # http://localhost:5173
npm run build     # 输出到 dist/
```

测试在 Node.js 里运行程序，不需要浏览器：

```bash
npx tsx tests/test-v86-kernel-hello.mjs
```

很多测试要用到 `examples/` 里的程序，这个目录不在仓库中。

代码结构和让新程序跑起来的步骤写在 [`CLAUDE.md`](./CLAUDE.md) 里。大部分工作是弄清 Windows 实际怎么做，然后照着实现。修改要对所有程序都正确，请不要为某一个程序写特例。欢迎提交 PR，手写或借助 AI 工具都可以。

## 许可证

[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)，随意使用，无需署名。最初版本的代码完全由 AI 生成。

依赖沿用各自的许可证：v86 是 BSD 2-Clause，Preact、fflate 和 clsx 是 MIT。

`public/dos/cwsdpmi.bin` 是 CWSDPMI r7，Copyright (C) 1995-2010 Charles W Sandmann，未经修改（用 gzip 压缩）。你有权获得它的源代码和二进制更新，两者都在 [DJGPP 归档](http://www.delorie.com/pub/djgpp/current/v2misc/)里（`csdpmi7s.zip`、`csdpmi7b.zip`）。

`public/fonts/` 里的[缝合像素字体](https://github.com/TakWolf/fusion-pixel-font)采用 SIL OFL 1.1，用来在位图上画小字号文字。

文中出现的程序、产品名称和商标归各自的所有者，RetroTick 与它们没有关联。如果你是某个示例程序的权利人并希望将其移除，请提交 issue。

</div>
