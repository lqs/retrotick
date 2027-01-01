<div lang="ja">

# RetroTick

<a lang="en" href="./README.md">English</a> | <a lang="fr" href="./README.fr.md">Français</a> | <a lang="zh-Hans" href="./README.zh-Hans.md">简体中文</a> | <b>日本語</b>

<img src="./docs/screenshots/desktop.webp" width="100%" alt="Half-Life、Age of Empires、3D ピンボール、Jazz Jackrabbit 2、プリンス・オブ・ペルシャを 1 つのタブで同時に実行した画面" />

**動いているのはオリジナルのプログラムです。** Half-Life、Age of Empires、3D ピンボール、Jazz Jackrabbit 2、プリンス・オブ・ペルシャを、1990 年代の `.exe` のまま、改変せずに 1 つのブラウザタブで同時に実行しています。

RetroTick は `.exe` に含まれる x86 の機械語を実行し、プログラムが呼び出す Windows と DOS の API を実装しています。ここで動くマインスイーパは `winmine.exe` であり、JavaScript 版ではありません。手持ちの `.exe` をページにドロップすれば動きます。Windows は必要なく、インストールも不要です。

### [retrotick.com で 5 本とも遊ぶ →](https://retrotick.com/)

<table>
  <tr>
    <td width="33%"><img src="./docs/screenshots/red-alert.webp" alt="Red Alert" /><br /><b>Red Alert</b> · DirectDraw</td>
    <td width="33%"><img src="./docs/screenshots/word.webp" alt="Word 95" /><br /><b>Word 95</b> · Win32</td>
    <td width="33%"><img src="./docs/screenshots/doom2.webp" alt="DOOM II" /><br /><b>DOOM II</b> · DOS</td>
  </tr>
  <tr>
    <td width="33%"><img src="./docs/screenshots/chess.webp" alt="Chess" /><br /><b>Chess</b> · Windows 3.x</td>
    <td width="33%"><img src="./docs/screenshots/3d-maze.webp" alt="3D 迷路" /><br /><b>3D 迷路</b> · OpenGL</td>
    <td width="33%"><img src="./docs/screenshots/pal.webp" alt="仙剣奇侠伝" /><br /><b>仙剣奇侠伝</b> · DOS</td>
  </tr>
</table>

## 仕組み

`winmine.exe` がマス目を 1 つ描画するときの処理です。

1. x86 の機械語を [v86](https://github.com/copy/v86) が実行します。v86 は実行時に x86 コードを WebAssembly に変換します。
2. コードは実行ファイルのインポートテーブルを通して `BitBlt` を呼び出します。RetroTick のローダーは、このエントリにスタブのアドレスを設定しています。スタブは `int 0x2E` を実行します。
3. 割り込みによって制御が JavaScript に移り、TypeScript で実装した `BitBlt` がピクセルを Canvas にコピーします。

v86 は通常、OS の入ったディスクイメージから PC 全体を起動するために使われます。RetroTick は CPU エミュレーションだけを使い、Windows と DOS のインターフェースは自前で実装しています。

| プログラム | 動かし方 |
|---|---|
| Win32（PE） | リング 3。プロセスごとのページディレクトリ、プリエンプティブなスレッド、構造化例外処理 |
| Windows 3.x（NE） | LDT セレクターを使ったリング 3。16 ビットの KERNEL、USER、GDI |
| DOS（MZ、COM） | OS のない PC 上のリアルモード。BIOS と DOS のサービスは RetroTick が提供 |
| DOS エクステンダー | DJGPP のプログラムは本物の CWSDPMI を読み込み、それもエミュレーター内で動作 |
| Windows CE（ARM） | 別に用意した小さな ARM インタープリター。動くのは簡単なプログラムのみ |

### HTML と CSS によるコントロールの描画

標準コントロールは DOM 要素で、ウィンドウの Canvas の上に絶対配置します。プログラムが組み込みクラスの子ウィンドウを作成すると、RetroTick はクラス名、位置、スタイルビット、テキスト、状態を読み取り、対応する Preact コンポーネントをレンダリングします。

| ウィンドウクラス | レンダリング方法 |
|---|---|
| `BUTTON` | `<button>`。チェックボックスとラジオボタンは `<input>`。立体的な枠は `border-color` と内側の `box-shadow` で表現 |
| `EDIT` | `<input>`。`ES_MULTILINE` の場合は `<textarea>`。文字の選択と IME はブラウザの機能を使用 |
| `RICHEDIT` | `contenteditable` 要素 |
| `LISTBOX`、`COMBOBOX`、`SysListView32`、`SysTreeView32`、`SysTabControl32`、`msctls_progress32`、スクロールバー | [`src/components/win2k/`](./src/components/win2k) のコンポーネント。色と寸法は Windows 2000 に準拠 |

- **入力：** DOM イベントをウィンドウメッセージに変換します。`<button>` をクリックすると親ウィンドウに `WM_COMMAND` をポストします。`<input>` に入力するとウィンドウテキストを更新し、`EN_CHANGE` をポストします。メッセージはプログラム自身のメッセージループが処理します。
- **出力：** プログラムが `SetWindowText` などでコントロールを変更すると、コンポーネントを再レンダリングします。
- **独自の描画：** オーナードローボタンは `<canvas>` で、プログラムが `WM_DRAWITEM` の処理で描画します。その他のボタンには透明な `<canvas>` を重ね、プログラムがボタン上に描いた内容を表示します。

### デバイスと保存

- **グラフィックス：** DirectDraw サーフェスは Canvas に表示します。OpenGL 1.x と Direct3D 9 の呼び出しは WebGL2 に変換します。Direct3D 6 以前はソフトウェアでラスタライズします。DOS プログラム向けには VGA をエミュレートします。
- **サウンド：** DirectSound バッファーはミキシングして Web Audio で再生します。DOS プログラム向けには Sound Blaster、AdLib、Gravis Ultrasound、PC スピーカーをエミュレートします。
- **MIDI：** General MIDI と GS に対応したシンセサイザーを内蔵しています。サンプルは使いません。実在の楽器の音は 100 KB のスペクトル測定データをもとに加算合成し、その他の音は数式で計算します。
- **保存：** ファイル、レジストリ、INI の設定は IndexedDB に保存するので、ページを再読み込みしてもセーブデータは残ります。

`.hlp` ファイルや `.iso` イメージを開いたり、実行ファイル内のアイコン、ダイアログ、メニューなどのリソースを見ることもできます。

## 動くもの

**最初に開くウィンドウから追加できるもの：** Half-Life: Uplink、Age of Empires 体験版、Jazz Jackrabbit 2 シェアウェア版、プリンス・オブ・ペルシャ デモ版、3D ピンボール、マインスイーパ、ソリティア、フリーセル、SkiFree、リバーシ、Microsoft Entertainment Pack の 28 本、3D 迷路、3D パイプ、フラワーボックス、QBasic、コマンドプロンプト。

**各自で用意し、フォルダーごとデスクトップにドロップするもの：** Red Alert、DOOM II、Age of Empires: The Rise of Rome、大航海時代 IV、コマンドス（最初のミッションまで確認）、仙剣奇侠伝、Word / Excel / PowerPoint 95、Winamp、PuTTY（起動はしますが接続はできません）。

**足りないもの：** 登録済みの API 関数は約 2,500 個ですが、その多くはスタブです。ネットワーク接続と Direct3D 7、8 には未対応です。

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
