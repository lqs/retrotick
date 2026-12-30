<div lang="zh-Hans">

# RetroTick

[English](./README.md) | <a lang="fr" href="./README.fr.md">Français</a> | <a lang="ja" href="./README.ja.md">日本語</a>

在浏览器标签页里运行老的 Windows 和 DOS 程序。把 `.exe` 拖进页面就能启动，背后没有 Windows，也不用安装任何东西。

### [retrotick.com](https://retrotick.com/)

<img src="./docs/screenshots/desktop.webp" width="840" alt="红色警戒、帝国时代、三维弹球、爵士兔 2 和波斯王子同时运行" />

一个标签页，同时跑着五个程序：红色警戒、帝国时代：罗马复兴、三维弹球、爵士兔 2，以及 DOS 版波斯王子。

<img src="./docs/screenshots/pal.webp" width="416" alt="DOS 游戏仙剑奇侠传" /> <img src="./docs/screenshots/3d-maze.webp" width="416" alt="三维迷宫屏幕保护" />

仙剑奇侠传（DOS）和三维迷宫屏幕保护（OpenGL）。

## 原理

x86 代码交给 [v86](https://github.com/copy/v86) 执行，它会把机器码即时编译成 WebAssembly。v86 通常用来启动一整台装好操作系统的 PC，RetroTick 只用它的处理器部分，程序发出的系统调用由 RetroTick 自己用 TypeScript 处理。

| 程序 | 运行方式 |
|---|---|
| Win32（PE） | ring 3，每个进程有自己的页目录，支持抢占式线程和结构化异常处理 |
| Windows 3.x（NE） | ring 3，使用 LDT 选择子，配有 16 位的 KERNEL、USER 和 GDI |
| DOS（MZ、COM） | 在裸机上以实模式运行，BIOS 和 DOS 服务由 RetroTick 提供 |
| DOS 扩展器 | DJGPP 程序会加载真正的 CWSDPMI，它本身也在模拟器里运行 |
| Windows CE（ARM） | 另有一个小型 ARM 解释器，只能跑简单的程序 |

窗口和控件用 Canvas 和 HTML 绘制。DirectDraw 画面输出到 Canvas，DirectSound 混音后送进 Web Audio，OpenGL 1.x 转换成 WebGL2，Direct3D 6 由软件绘制。MIDI 音乐由自带的合成器播放，音色全部由公式算出，支持 General MIDI 和 GS。DOS 程序可以使用 VGA、Sound Blaster、AdLib、Gravis Ultrasound、PC 喇叭、EMS 和 XMS。文件、注册表和 INI 设置保存在 IndexedDB 里，刷新页面后存档还在。

它还能打开 `.hlp` 帮助文件，查看可执行文件里的图标、对话框、菜单等资源。

## 能跑什么

- 游戏：红色警戒、帝国时代、大航海时代 IV、盟军敢死队（试到第一关）、爵士兔 2、三维弹球、空当接龙、纸牌、扫雷、SkiFree、波斯王子、仙剑奇侠传
- 程序：计算器、记事本、任务管理器、命令提示符、录音机、Winamp、PuTTY（能打开，但连不上网）、QBasic
- 屏幕保护：三维迷宫、三维管道、花盒、变幻线、星空、贝塞尔曲线、字幕

小程序可以从欢迎窗口直接添加。大型游戏需要自备，把整个文件夹拖到桌面上即可。

目前登记了约 2500 个 API 函数，其中不少只是空壳。Direct3D 只支持到第 6 版，不能联网，GDI 绘图还不理会映射模式的缩放。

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
