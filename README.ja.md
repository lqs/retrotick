<div lang="ja">

# RetroTick

[English](./README.md) | <a lang="fr" href="./README.fr.md">Français</a> | <a lang="zh-Hans" href="./README.zh-Hans.md">简体中文</a>

昔の Windows や DOS のプログラムをブラウザのタブで動かします。`.exe` をページにドロップすれば起動します。裏で Windows が動いているわけではなく、インストールも不要です。

### [retrotick.com](https://retrotick.com/)

<img src="./docs/screenshots/desktop.webp" width="840" alt="Red Alert、Age of Empires、3D ピンボール、Jazz Jackrabbit 2、プリンス・オブ・ペルシャを同時に実行した画面" />

1 つのタブで 5 本を同時に実行しています。Red Alert、Age of Empires: The Rise of Rome、3D ピンボール、Jazz Jackrabbit 2、DOS 版プリンス・オブ・ペルシャです。

<img src="./docs/screenshots/pal.webp" width="416" alt="DOS ゲームの仙剣奇侠伝" /> <img src="./docs/screenshots/3d-maze.webp" width="416" alt="スクリーンセーバー「3D 迷路」" />

仙剣奇侠伝（DOS）と、スクリーンセーバーの 3D 迷路（OpenGL）。

## 仕組み

x86 のコードは [v86](https://github.com/copy/v86) が WebAssembly に変換しながら実行します。v86 は本来、OS の入った PC を丸ごと起動するためのものです。RetroTick が使うのはプロセッサの部分だけで、プログラムからのシステムコールは TypeScript で書いた自前の実装が処理します。

| プログラム | 動かし方 |
|---|---|
| Win32（PE） | リング 3。プロセスごとのページディレクトリ、プリエンプティブなスレッド、構造化例外処理 |
| Windows 3.x（NE） | LDT セレクターを使ったリング 3。16 ビットの KERNEL、USER、GDI |
| DOS（MZ、COM） | OS のない PC 上のリアルモード。BIOS と DOS のサービスは RetroTick が提供 |
| DOS エクステンダー | DJGPP のプログラムは本物の CWSDPMI を読み込み、それもエミュレーター内で動作 |
| Windows CE（ARM） | 別に用意した小さな ARM インタープリター。動くのは簡単なプログラムのみ |

ウィンドウとコントロールは Canvas と HTML で描画します。DirectDraw は Canvas へ、DirectSound は Web Audio へ出力し、OpenGL 1.x は WebGL2 に変換します。Direct3D 6 はソフトウェアで描画します。MIDI は General MIDI と GS に対応した内蔵シンセサイザーで再生し、音色はすべて数式で計算します。DOS では VGA、Sound Blaster、AdLib、Gravis Ultrasound、PC スピーカー、EMS、XMS が使えます。ファイル、レジストリ、INI の設定は IndexedDB に保存するので、ページを再読み込みしてもセーブデータは残ります。

`.hlp` ファイルを開いたり、実行ファイル内のアイコン、ダイアログ、メニューなどのリソースを見ることもできます。

## 動くもの

- ゲーム：Red Alert、Age of Empires、大航海時代 IV、コマンドス（最初のミッションまで確認）、Jazz Jackrabbit 2、3D ピンボール、フリーセル、ソリティア、マインスイーパ、SkiFree、プリンス・オブ・ペルシャ、仙剣奇侠伝
- プログラム：電卓、メモ帳、タスクマネージャー、コマンドプロンプト、サウンドレコーダー、Winamp、PuTTY（起動はしますが接続はできません）、QBasic
- スクリーンセーバー：3D 迷路、3D パイプ、フラワーボックス、ライン アート、宇宙飛行、ベジエ曲線、伝言板

小さなプログラムは最初に開くウィンドウから追加できます。大きなゲームは各自で用意し、フォルダーごとデスクトップにドロップしてください。

登録済みの API 関数は約 2,500 個ですが、中身のないものも少なくありません。Direct3D は 6 までで、ネットワーク接続には未対応です。GDI の描画はマッピングモードの拡大率を反映しません。

## 開発

```bash
npm install
npm run dev       # http://localhost:5173
npm run build     # dist/ に出力
```

テストはブラウザを使わず、Node.js でプログラムを実行します。

```bash
npx tsx tests/test-v86-kernel-hello.mjs
```

多くのテストは `examples/` のプログラムを使いますが、このフォルダーはリポジトリに含まれていません。

コードの構成と、新しいプログラムを動かす手順は [`CLAUDE.md`](./CLAUDE.md) にあります。作業の大半は、Windows が実際にどう動くかを調べて実装することです。修正はすべてのプログラムにとって正しいものにし、特定のプログラムだけの特別扱いは入れないでください。プルリクエストを歓迎します。手書きでも AI ツールを使ったものでも構いません。

## ライセンス

[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) です。自由に使ってください。著作権表示は要りません。最初のコードはすべて AI が生成しました。

依存パッケージはそれぞれのライセンスに従います。v86 は BSD 2-Clause、Preact、fflate、clsx は MIT です。

`public/dos/cwsdpmi.bin` は CWSDPMI r7（Copyright (C) 1995-2010 Charles W Sandmann）で、改変せずに（gzip で圧縮して）配布しています。利用者にはソースコードとバイナリ更新を受け取る権利があり、どちらも [DJGPP アーカイブ](http://www.delorie.com/pub/djgpp/current/v2misc/)にあります（`csdpmi7s.zip`、`csdpmi7b.zip`）。

`public/fonts/` の[フュージョンピクセルフォント](https://github.com/TakWolf/fusion-pixel-font)は SIL OFL 1.1 で、ビットマップに小さい文字を描くときに使います。

ここに登場するプログラム、製品名、商標はそれぞれの所有者のものです。RetroTick はいずれとも関係ありません。サンプルプログラムの権利者で削除を希望する方は、issue を作成してください。

</div>
