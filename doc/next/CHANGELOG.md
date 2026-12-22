# 変更履歴

> 2.x（プレリリース）の変更履歴です。2.xが正式版になるまで、リポジトリ直下の`CHANGELOG.md`は1.xの内容のままにしています。正式版にするときに、このファイルと入れ替えます。

PhySimの主な変更点です。各バージョンの詳細は[GitHub Releases](https://github.com/Shannon-toppo/PhySim/releases)を参照してください。

## [Unreleased]

### 追加
- サイドバーに**コンポジット出力ビューア＆リアルタイム時系列グラフ**（`Outputs & Graph`）を追加しました。CH1〜32の数値・bool出力を確認でき、チャンネルをクリックしてグラフへプロットできます（2s/5s/10s窓、一時停止、クリア対応）。
- サイドバーに**プロパティのライブ編集**（`Properties`）を追加しました。スクリプト内の`property.getNumber/Bool/Text`を自動検出し、実行中のまま値を書き換えて挙動を確かめられます。
- サイドバーに**コンポジット入力の直接注入**（`Direct Inputs`）を追加しました。`onLBSimulatorTick`を書かずにCH1〜32へ任意の数値やboolを与えられます。
- リアルタイム静的解析とステータスバーの**minify後推定文字数カウンター**（`/ 8,192`）を追加しました（設定`physim.analyze.enable`、既定オン）。
- コマンド`PhySim: Create New Microcontroller Script`（HUD付き・最小構成のテンプレート作成）と`PhySim: Configure Lua Language Server Types`（同梱のStormworks / `PhySim`用`@meta`型定義を`Lua.workspace.library`へ設定）を追加しました。
- 保存時の自動再起動（ホットリロード）を追加しました（設定`physim.autoRestartOnSave`およびコマンド`PhySim: Toggle Auto-Restart on Save`）。
- デバッガで**条件付きブレークポイント**、**ヒットカウント条件**、**ログポイント**、および**`Globals`スコープ**（ユーザー定義グローバル変数の表示）に対応しました。
- モニターの**Altタッチ**（右クリックまたはShift+左クリックで`isTouchedAlt`/`xAlt`/`yAlt`送信）、**ホバー時のピクセル座標・RGB表示**、および**PNGスクリーンショット保存**ボタンを追加しました。
- `screen.drawMap`の背景描画スタイル（`Ocean` / `Grid` / `Islands`）をモニターヘッダーおよび設定`physim.map.style`から切り替えられるようにしました。
- `PhySim.lua`にLua側からの姿勢・速度書き込みAPI（`setPose`、`setPosition`、`setRotation`、`setVelocity`、`addVelocity`、`addAngularVelocity`）を追加し、クローズドループの挙動を3Dビューに反映できるようにしました。
- ツールバーに実行の一時停止・`+1t`/`+10t`ティック送り・実行メトリクス表示（tick数・実測TPS・処理時間）を追加しました。
- ビルド設定`physim.build.mode`（`safe`/`smallest`）、`physim.build.targetSize`、`physim.build.autoCopyToClipboard`を追加しました。
- 3Dパネルに**CSVシナリオの読み込み・再生**、録画のCSV書き出し、ループ再生・シークバー、**World/Localギズモ切替**（`Q`キー）、**機体追従カメラ**（`Follow camera`）、視点プリセット（`Iso`/`Top`/`Front`/`Side`）、組み込みテストモーション（水平巡航・定常旋回・姿勢振動・8の字飛行）、およびプリセットのJSON書き出し・読み込みを追加しました。

### 変更
- Storm Lua Engineを0.4.1から0.6.0に上げました。エンジンがゲームの動きに合わせた変更のうち、スクリプトから見えるものは次のとおりです。
  - `input`と`output`の関数を`onTick`の外で、`screen`の関数を`onDraw`の外で呼ぶとエラーになります。スクリプトのトップレベル（関数の外）で呼んだときもエラーになります。2.0.2まではトップレベルでの呼び出しはエラーになりませんでした。
  - `map.screenToMap` / `map.mapToScreen`の結果を整数に切り捨てなくなりました。ゲームで切り捨てるかどうかは確かめていません。
  - `setColor`などの色に0〜255の外の値を渡すと、0か255に丸めずに、下位8bitに折り返します。
  - `screen.drawMap`は1フレームに1回だけ描きます。2回目からは何もしません。
  - `screen.drawText`は文字列をUTF-8として解釈せず、1byteずつ字を探します。字のないbyteは描かず、位置も進めません。
  - `screen.getWidth` / `screen.getHeight`は小数（`96.0`など）を返します。
  - 関数に渡す引数が足りないときは、エラーにならず、何も返しません。
  - `screen.drawTextBox`の揃えの引数を省略できるようになりました。
  - ビルド（F7）とリアルタイム静的解析でも、`input`と`output`の関数を`onTick`の外で、`screen`の関数を`onDraw`の外で呼ぶとエラーになります。`local i = input`のような別名を通した呼び出しや、`onTick`から呼ぶ関数の中での`screen`の呼び出しも、ビルドが見つけます。
  - どこからも呼ばれない関数の中で`screen`や`input`、`output`を呼んでいても、ビルドはエラーになります。ゲームでは、呼ばれない関数はエラーになりません。使わないかもしれないライブラリの関数は`---@section 関数名`と`---@endsection`で囲んでください。使われないときはビルドから外れます。
  - ゲームのマイコンにない`utf8`、`_VERSION`、`setfenv`、`getfenv`、`bit32`と、アドオン用の`server`などを使うと、ビルドがエラーになります。
- デバッガで一時停止できるようになりました。次のティックの、スクリプトの最初の行で止まります。
- `onTick`や`onDraw`の終わりを越えてステップすると、次に実行される関数の最初の行で止まるようになりました。これまではスクリプトがそのまま動き続けていました。
- 空行やコメントの行に置いたブレークポイントは、その後ろでコードのある最初の行に移ります。後ろにコードがない行のブレークポイントは、灰色のまま理由を表示します。
- デバッグコンソールに出たLuaのエラーをクリックすると、エラーの起きた行に移動します。
- AIツールは、スクリプトが止まった理由の種類（構文、実行時、命令数やメモリの上限、時間切れ、`require`の失敗など）と、エラーの起きたファイルと行を返します。上限や時間切れを、スクリプトの誤りと見分けられます。

## [2.0.2] - 未リリース

### 修正
- 使われていないコードを削除しました。動作は2.0.1と同じです。
- 拡張機能のパッケージを作るときに、削除済みのソースからできた古いファイルが入らないようにしました。

## [2.0.1] - 2026-11-15

### 修正
- 同梱しているthree.jsのライセンス全文を、`THIRD_PARTY_NOTICES.md`に載せました。2.0.0ではthree.jsのリポジトリへのリンクだけでした。`THIRD_PARTY_NOTICES.md`にはStorm Lua Engineの項目も追加しました。
- 拡張機能の変更履歴タブに1.xの変更履歴が出ていたので、2.xの変更履歴を出すようにしました。
- 開発用のファイル（`_build/`）が拡張機能に入っていたので、取り除きました。

## [2.0.0] - 2026-11-15

PhySimがマイコンのLuaを自分で実行するようになりました。Luaの実行には[Storm Lua Engine](https://www.npmjs.com/package/@stormcat-works/storm-lua-engine) 0.4.1を使います。LifeBoatAPIは不要になり、Windows・macOS・Linuxで同じ実装が動きます。

### 互換性のない変更
- LifeBoatAPI（`NameousChangey.lifeboatapi`）に依存しなくなりました。PhySimを入れてもLifeBoatAPIは一緒に入りません。スクリプトはLifeBoatAPIのF6ではなく、PhySimの`PhySim: Run`（F6）で実行します。
- PhySimのF6（実行）とF7（ビルド）はLifeBoatAPIと同じキーです。両方を入れていると競合します。設定`physim.keybindings.useF6F7`をオフにすると、PhySimはF6とF7を使わなくなります。Shift+F6（実行）とShift+F7（ビルド）は、設定に関係なく使えます。
- LifeBoatAPIのLuaライブラリ（LBVecなど）は同梱していません。LifeBoatAPIで作ったプロジェクトなら、ワークスペースの`_build/libs`にライブラリがあり、PhySimはそこを自動で探します。別の場所に置いている場合は、そのフォルダを`physim.libraryPaths`に追加してください。
- モニターの色に、LifeBoatAPIと同じ明るさの補正をかけなくなりました。`setColor`に渡した値のまま表示するので、1.xより暗く見えます。MonitorsヘッダーのTrue colourは最初からオンになりました。1.xと同じ明るさで見たいときは、True colourをオフにします。
- 設定`physim.port`、`physim.autoInjectLibraryPath`、`physim.monitors.useBuiltInOnWindows`を削除しました。
- エディタの補完用に、同梱の`lua/`を`lifeboatapi.stormworks.libs.libraryPaths`へ書き込む処理を削除しました。
- `simulator:setFrameRate`は何もしません。実行の速さはパネルのシミュレーション速度で決まります。
- `onDraw`の中で`input`や`output`の関数を呼ぶと、ゲームと同じくエラーになり、スクリプトが止まります。`onTick`の中で`screen`の関数を呼んだときも同じです。
- `screen.drawMap`は地形を描かず、海の色（`screen.setMapColorOcean`の色）で塗りつぶします。1.xのPhySimのモニター表示と同じ扱いです。`map.screenToMap` / `map.mapToScreen`はLifeBoatAPIのシミュレーターと同じ式で計算します。
- 対応するVS Codeを1.101以降にしました。

### 追加
- `PhySim: Run (Current Lua File)`（F6）、`PhySim: Run Without Debugging`、`PhySim: Stop`。エディタの右上にも実行・停止ボタンが出ます。
- デバッガ。行ブレークポイント、ステップイン / オーバー / アウト、呼び出し履歴、ローカル変数とアップバリュー、テーブルの展開、ウォッチ式とホバーでの値の表示に対応しています。`print`と`debug.log`の出力はデバッグコンソールに出て、行をクリックすると呼び出した場所に移動します。一時停止ボタンは使えません。
- `PhySim: Build (Link and Minify)`（F7）。`require`したファイルを結合し、`---@section __LB_SIMULATOR_ONLY__`と使われていない`---@section`を取り除き、minifyします。ゲームの上限8192文字と比べた文字数を通知し、問題は問題ビューに出します。
- 設定`physim.libraryPaths`、`physim.build.minify`、`physim.build.outputDirectory`。
- `launch.json`に書ける`physim`型のデバッグ構成。
- ボタンとスライダー。LifeBoatAPIのシミュレーター画面にあったものを、パネルのモニターの下に出します。スクリプトが`simulator:getIsClicked(n)`、`getIsToggled(n)`、`getSlider(n)`で使っている番号（1〜10）だけが出ます。
- ワークスペースの`_build/libs`を`require`の探索先に加えました。LifeBoatAPIがライブラリを置く場所なので、`require("LifeBoatAPI")`が設定なしで動きます。
- AIエージェント連携（ベータ）。MCPサーバーを同梱しました。エージェントは姿勢の設定、tick単位の実行、入力チャンネルとプロパティの設定、モニターのタッチ、ビルドを行い、出力チャンネル、ログ、Luaエラー、モニターの画素を数値で受け取ります。設定は`PhySim: Copy MCP Server Config for AI Agents (Beta)`でコピーします。Node.js 22.18以上が必要です。ツールの名前と引数は、ベータの間は変わることがあります。
- AIエージェントの実行をパネルに映す機能（ベータ）。スクリプトのフォルダをVSCodeで開いていると、エージェントがツールを呼ぶたびに、モニターの画像とギズモの姿勢がパネルに映ります。パネルは見るだけで、エージェントの実行は変えられません。設定`physim.agent.showInPanel`で切れます。接続にはホームフォルダの`.physim`に置くローカルのソケット（Windowsでは名前付きパイプ）を使い、ネットワークのポートは開きません。

### 変更
- LifeBoatAPI向けのスクリプトはそのまま動きます。グローバル`simulator`、`onLBSimulatorTick`、ドット区切りで同じファイルを2回読まない`require`をPhySimが用意します。ワークスペースに残っている`lifeboatapi.stormworks.libs.libraryPaths`も読みます。
- `require("PhySim")`は設定なしで見つかります。`PhySim.lua`のAPI（`PhySim:new()`、`update()`、`injectAsInputs()`、各値の取得、`tickRate()`、`close()`）は変わりません。`PhySim:new(host, port)`の引数と`close()`は受け付けて無視します。
- モニターはStorm Lua Engineが描きます。実機のスクリーンショット86ページすべてで、エンジンの描画が画素単位で一致することをテストで確かめています。
- シミュレーション速度は、`phys:injectAsInputs`を呼ばないスクリプトにも効くようになりました。
- 複数モニターで取り外したモニターは、電源OFFではなく実際に取り除かれます。
- `_build/_simulator.lua`を書き換えなくなりました。

### 修正
- 1.xを使ったことのあるワークスペースで、`require("PhySim")`が1.xの`PhySim.lua`を読み込んでしまう問題を直しました。1.xは`lifeboatapi.stormworks.libs.libraryPaths`に自分の`lua/`を書き込んでいたため、この設定を同梱の`lua/`より後に探すようにしました。
- 回転の値が-πよりごくわずかに小さいとき、[-π, π)に収めた結果が+πになることがある問題を直しました。

### 削除
- TCPポート14238 / 14239と、接続を確かめるトークン。PhySimはポートを開きません。
- 同梱していたmacOS用のluasocket。

### 未確認（リリース前に確かめること）
- 自動テストはmacOSのNodeでだけ実行しました。実際のVS Code上での動作（パネルへのモニター表示、デバッグUI、F6 / F7のキー割り当て、`.vsix`からのインストール）と、Windows・Linuxでの動作はまだ確かめていません。
- Storm Lua EngineはNode 22.18以降を求めます。これを満たすNodeを同梱した最初のVS Codeがどのバージョンかは確かめていません。`engines.vscode`の`^1.101.0`が正しいかは、この点を確かめてから決めます。

## [1.2.2] - 2026-12-22

### 変更
- 3Dビューを、表示が変わったときだけ描画するようにしました。以前は何も操作していない間も描画を続けていました。Simulate / Playの間は、これまでどおり毎フレーム描画します。
- パネルやモニターのウィンドウが隠れている間は、モニターの描画データを送らないようにしました。再び表示すると、最新の画面を描き直します。
- モニターの描画データの送信が追いつかないときは、途中のフレームを飛ばして最新のフレームを送るようにしました。
- 同梱のthree.jsをminify版に替えました。

## [1.2.1] - 2026-10-24

### 修正
- PhySimが開くポート（14238と14239）に、F6で起動したシミュレーター以外のプログラムが接続できないようにしました。以前は同じマシン上のプログラムやWebページが接続するだけで、動いているシミュレーションを止められました。F6のたびに作り直すトークンで接続を確かめます。

## [1.2.0] - 2026-10-03

### 追加
- モニター表示だけを別ウィンドウに出す設定`physim.monitors.openInNewWindow`（既定はoff）と、コマンド`PhySim: Open Monitors in New Window`。別ウィンドウを開いている間、パネル側のモニター欄は消えて3Dビューが広がります。ウィンドウを閉じると、モニターはパネルに戻ります。
- VS Codeの表示言語が日本語のとき、設定画面の説明文・コマンド名・通知メッセージを日本語で表示するようにしました。パネル内のボタンは英語のままです。

### 変更
- マーケットプレイスのプレビュー表示を外しました。
- 対応するVS Codeを1.73以降にしました（通知メッセージの翻訳に`vscode.l10n`を使うため）。

## [1.1.2] - 2026-09-25

### 修正
- 自前モニター表示の描画を、新しく撮った実機のスクリーンショットに合わせて2点直しました。1x1〜9x5のモニターで撮った86ページを、画素単位で再現します。
  - 塗り円（`drawCircleF`）の水平な辺がちょうど画素の行に乗ったとき、下の辺の行は描かれ、上の辺の行は描かれないようにしました。以前は逆でした。
  - 頂点がちょうど1/512pxの境目に乗ったときの丸め方を、Windows（GeForce RTX 4070Ti）の実機に合わせました。向きはモニターの大きさで変わります。Macの実機とは、この場合に1画素ずれることがあります。

### 変更
- READMEをマーケットプレイス向けに書き直しました。変更履歴（このCHANGELOG）と開発者向けの内容（CONTRIBUTING.md）をREADMEから分けました。
- `physim.monitors.useBuiltInOnWindows`の説明文を今の実装に合わせました。

## [1.1.1] - 2026-09-24

VS Code Marketplaceで公開した最初のバージョンです（プレビュー）。

### 追加
- シミュレーション速度（×1 / ×0.5 / ×0.25 / ×0.1）。パネルのSimulate / Playと、LifeBoatAPI側のマイコンのtickを同じ倍率で遅くします。1ティックの中身（m/tick・rad/tick）は変わりません。
- `phys:tickRate()`。パネルのシミュレーション速度をティック/秒で返します。
- CSVログに`game_time_s`（ゲーム内秒数）と`time_scale`（記録時の速度）の列を追加しました（19 → 21列）。
- 拡張機能のアイコン。

### 変更
- 信頼されていないワークスペースと仮想ワークスペースでは動かないことを`package.json`に明記しました。
- 実機検証用のスクリプト（`tools/ingame/verify*.lua`）をASCIIだけにしました。ゲーム内エディタにそのまま貼れます。

## [1.1.0] - 2026-09-22

### 変更
- 自前モニター表示の描画を、実機Stormworksのスクリーンショットに合わせました。1x1〜9x5の8種類のモニターで撮った62ページを、画素単位で再現します。
  - 線: 終点の画素は描かれません。0.5pxの線は1画素、0.3pxの線は描かれません。
  - 円: 半径に応じた8〜16角形として描かれます。負の半径は絶対値の円と同じになります。
  - 塗り（`drawCircleF` / `drawTriangleF` / `drawRectF`）の縁の画素が実機と同じになりました。
  - `drawRect`は(w+1)×(h+1)の大きさになり、幅0でも描かれます。
  - 半透明色の合成が実機と同じ式になりました。
  - 文字: ASCII全95字を実機と照合し、20字の形を直して`&`と`` ` ``を追加しました。
  - `drawTextBox`は実機と同じく文字数で折り返し、空白を削りません。

## [1.0.0] - 2026-09-09

### 追加
- 複数モニター。自前モニター表示で、1つのマイコンに複数のモニターを繋いだ構成を再現できます。
- サイドバーの表示切り替え（◫ Values / **H**）。
- 3Dビューポートとモニター表示の境界をドラッグして、モニター領域の高さを変えられるようにしました。

## [0.4.6] - 2026-08-26

### 追加
- CH1–17のCSVロギング。

### 修正
- WindowsでCSVの保存先ダイアログが開かない問題。

## [0.4.5] - 2026-08-25

### 追加
- 3Dビューに軌跡（トレイル）と速度ベクトル矢印を表示するようにしました。

### 変更
- 自前モニター表示の描画コストを約7分の1にしました。パネルが裏に隠れている間は描画しません。

## [0.4.4] - 2026-08-22

### 追加
- 診断ログ（`PhySim: Show Log`）。

### 修正
- 自前モニター表示で、三角形を使う描画が崩れる問題。

## [0.4.3] - 2026-08-22

### 追加
- **True colour** オプション。LifeBoatAPIのガンマ補正を打ち消し、`setColor`に渡した値のまま表示します。
- Windowsでも自前モニター表示を使える実験的設定（`physim.monitors.useBuiltInOnWindows`、既定OFF）。

### 変更
- 自前モニター表示の図形を、アンチエイリアス無しでピクセルグリッドに描くようにしました。

## [0.4.2] - 2026-08-18

### 追加
- モニター表示のピンチズーム（Ctrl/Cmd + ホイールも同じ操作）。

## [0.4.1] - 2026-08-08

### 変更
- CH4–6（回転）を[-π, π)に正規化しました。`phys:rotation()`も同じ値を返します。

## [0.4.0] - 2026-08-07

### 追加
- macOS対応。luasocketを同梱し、`STORMWORKS_Simulator.exe`の代わりにモニターをパネル内に描画します。

## [0.3.0] - 2026-07-03

### 追加
- シミュレーション動作の録画と再生。

### 修正
- 飛行機モデルの尾翼の形。

## [0.2.0] - 2026-06-09

### 追加
- Simulateモード。速度・加速度を位置・回転に積分し、ギズモが自動で動きます。
- 位置・回転の数値入力と、姿勢プリセットの保存・呼び出し。

## [0.1.3] - 2026-05-25

### 追加
- パネルを開く位置の設定（`physim.panel.openLocation`）。

### 修正
- モード切り替え時に、パネルが補助ウィンドウへ復元される問題。

## [0.1.1] - 2026-05-23

- 最初の公開版。

[Unreleased]: https://github.com/Shannon-toppo/PhySim/compare/2.0.2...HEAD
[2.0.2]: https://github.com/Shannon-toppo/PhySim/releases/tag/2.0.2
[2.0.1]: https://github.com/Shannon-toppo/PhySim/releases/tag/2.0.1
[2.0.0]: https://github.com/Shannon-toppo/PhySim/releases/tag/2.0.0
[1.2.2]: https://github.com/Shannon-toppo/PhySim/releases/tag/1.2.2
[1.2.1]: https://github.com/Shannon-toppo/PhySim/releases/tag/1.2.1
[1.2.0]: https://github.com/Shannon-toppo/PhySim/releases/tag/1.2.0
[1.1.2]: https://github.com/Shannon-toppo/PhySim/releases/tag/1.1.2
[1.1.1]: https://github.com/Shannon-toppo/PhySim/releases/tag/1.1.1
[1.1.0]: https://github.com/Shannon-toppo/PhySim/releases/tag/1.1.0
[1.0.0]: https://github.com/Shannon-toppo/PhySim/releases/tag/1.0.0
[0.4.6]: https://github.com/Shannon-toppo/PhySim/releases/tag/0.4.6
[0.4.5]: https://github.com/Shannon-toppo/PhySim/releases/tag/0.4.5
[0.4.4]: https://github.com/Shannon-toppo/PhySim/releases/tag/0.4.4
[0.4.3]: https://github.com/Shannon-toppo/PhySim/releases/tag/0.4.3
[0.4.2]: https://github.com/Shannon-toppo/PhySim/releases/tag/0.4.2
[0.4.1]: https://github.com/Shannon-toppo/PhySim/releases/tag/0.4.1
[0.4.0]: https://github.com/Shannon-toppo/PhySim/releases/tag/0.4.0
[0.3.0]: https://github.com/Shannon-toppo/PhySim/releases/tag/0.3.0
[0.2.0]: https://github.com/Shannon-toppo/PhySim/releases/tag/0.2.0
[0.1.3]: https://github.com/Shannon-toppo/PhySim/releases/tag/0.1.3
[0.1.1]: https://github.com/Shannon-toppo/PhySim/releases/tag/0.1.1
