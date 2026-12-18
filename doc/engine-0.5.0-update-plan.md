# Storm Lua Engine 0.5.0へのアップデート計画

2026-11-27に公開された0.5.0について、`doc/storm-lua-engine-requests.md`の要望が入ったかを確かめ、PhySimを0.5.0へ上げる手順をまとめました。

読んだのは、npmの0.5.0の中身（`package.json`と型定義）と、エンジンのリポジトリの`origin/main`（`v0.5.0`、コミット`e7f0e0e`）の`CHANGELOG.md`です。そのうえでPhySimの作業用コピーに0.5.0を入れ、`npm test`と小さな検証スクリプトを実際に動かしました。

## 結論

- 要望12件のうち、文書の項目（11、12のガイド）を除く全件が0.5.0に入りました。保留だった5（`map`）も入っています。
- 0.5.0を入れただけでは533件中159件のテストが落ちます。原因はPhySimのプレリュードの段階判定です。判定を外すと、落ちるのは4件になります。
- 残る4件のうち3件は、`drawTextBox`の折り返しがゲームの写真と合わなくなったものです。エンジンが0.5.0で折り返しの規則を変えました。これはエンジンへ報告します。版を上げるかどうかは、この扱いを決めてからになります。

## 要望の反映状況

| 要望 | 0.5.0 | 確かめた方法 |
|---|---|---|
| 1. 外からの一時停止 | 入った。`requestPause()`（実行していないVMへの予約）と、VM作成時の`pausePoll` | 型定義 |
| 2. tickをまたぐステップ | 入った。`resume(mode, { carryToNextEntry: true })` | 型定義 |
| 3. ブレークポイントを置ける行 | 入った。`breakableLines(source, name)`。構文エラーにも位置が付く | 型定義 |
| 4. 呼ぶ場所を間違えた呼び出し | 入った。トップレベルと`httpReply`もエラーになった（v1.15.26で確認済みとのこと） | テストと検証スクリプト |
| 5. `map.screenToMap`、`map.mapToScreen` | 入った。ただし結果を整数に丸めない | 検証スクリプト |
| 6. エラーの位置 | 入った。`EngineError.detail`（段階、位置、呼び出し履歴）と`STATUS` | 型定義と検証スクリプト |
| 7. コンパイラのWASMの`exports` | 入った。`./compiler-wasm/*` | `package.json` |
| 8. プロパティを1つだけ設定 | 入った。`setProperty`と`removeProperty`。アイドル中だけ | 型定義 |
| 9. フレームが変わったかどうか | APIは追加なし。手順の例（`examples/consumer/frame-changes.mjs`） | リポジトリ |
| 10. 必要なNodeのバージョン | 入った。`engines`は`^18.19.0 \|\| >=20.6.0` | `package.json` |
| 11. CommonJSからの読み込み | 例が入った（`examples/consumer/commonjs.cjs`ほか）。ガイドは未確認 | リポジトリ |
| 12. コールバックに届く文字列 | 例が入った（`examples/consumer/host-bindings-bytes.mjs`）。ガイドは未確認 | リポジトリ |

5の`map`は、0.4.1では`type(map)`が`nil`でしたが、0.5.0では関数が使えます。`map.screenToMap(100,200,1,96,96,10,20)`は`-295.83…, 491.67…`を返しました。PhySimのプレリュードはLifeBoatAPIにならって`math.floor`で丸めていたので、中心以外の座標では値が変わります。どちらがゲームと同じかは測っていません。

11と12は、エンジンのリポジトリに例があることまでを確かめました。docs.makkii.jpのガイドは見ていません。

## 0.5.0を入れたときのテスト結果

`git worktree`で作った作業用コピーに0.5.0を入れて`npm test`を流しました。

1. そのままでは159件が失敗しました。プレリュードの段階判定がtick中に`screen.getWidth()`を呼び、0.5.0ではこの呼び出し自体が`attempting to use screen function outside onDraw`になるためです。
2. 段階判定（`local ticked`から`do ... end`まで）を消して流し直すと、失敗は次の4件でした。

| テスト | 原因 |
|---|---|
| `engineRunner`の「calls in the wrong phase …」 | トップレベルの`screen.*`がエラーになった。テストは「トップレベルはそのまま」を期待している。エンジンの変更どおりなのでテストを直す |
| `ingame`のB7 | `drawTextBox`の折り返し（78画素ずれ） |
| `ingame`のD11 | `drawTextBox`の折り返し（100画素ずれ） |
| `ingame`のF9 | `drawTextBox`の、字より狭い箱（13画素ずれ） |

それ以外の529件（デバッガ、AIツール、ミラー、ビルドを含む）は通りました。

### `drawTextBox`の食い違い

同じ箱を0.4.1と0.5.0で描き比べると、写真（v1.15.23）と一致するのは0.4.1の結果です。

| 箱 | 0.4.1と写真 | 0.5.0 |
|---|---|---|
| 幅44、`"wrap this box now please"` | WRAP / THIS BOX / NOW / PLEASE | WRAP / THIS / BOX NOW / PLEASE |
| 幅45、`"wrap this box"` | WRAP THIS / BOX | WRAP / THIS BOX |
| 幅49、`"wrap this box"` | WRAP THIS / BOX | WRAP / THIS BOX |
| 幅4、`"abc"` | A / B / C（1字ずつ） | AB / C（箱からはみ出す） |

エンジンのCHANGELOGには、`drawTextBox`の折り返しをトークン単位に変え、画面契約の33件の期待値を「実ゲームの挙動という独立した導出」で更新したとあります。PhySimの写真とは合いません。考えられるのは、エンジンの規則が誤っているか、v1.15.23から今の版までにゲームが変わったかのどちらかです。決めるには、今のゲームでB7、D11、F9を撮り直すしかありません。

CLAUDE.mdの方針（写真に合わせ、ほかの実装に合わせて写真を直さない）どおり、写真のデータは書き換えません。

## 要望とは別の挙動の変更

0.5.0には、PhySimが頼んでいない実ゲーム合わせも多く入っています。PhySimに関係するものを挙げます。

- **1秒の時間制限。** `extended`環境でも、1回の呼び出しが1000msを超えると`max execution time exceeded (1000ms)`のLuaエラーになりました。`code`は2（上限）ではなく1（Luaエラー）です。型定義にこれを変えるオプションは見当たりません。ブレークポイントで2.5秒止めてから`resume`しても、エラーにはなりませんでした。ただしPhySimは命令数の上限を既定（100万）のまま使っていて、そちらが先に来るので、今の設定では時間制限まで届きません。命令数の上限を上げる場合は、遅い機械やCIで、AIツールの「同じ呼び出しなら同じ結果」が崩れるおそれがあります。
- **エラーの後もVMが残る。** `onTick`でエラーになると、次からの`tick()`は`missing`を返し、コールバックを呼びません（ゲームのエラー状態に合わせた動き）。PhySimはエラーで実行を終えるので、今の動きは変わりません。
- **乱数。** `extended`では、新しいVMごとに同じ乱数列になりました（2回とも最初の値が466）。AIツールの再現性には都合がよい形です。`game`環境ではVMをまたいで共有の乱数列になります。
- **`select`。** `game`環境から消え、`extended`には残っています。プレリュードの`map`の代用で`select`を使っていますが、`extended`なので動きます。
- **利用者に見える変更。** `drawMap`は1フレームに1回まで、`setColor`の値は範囲外で切り詰めず下位8bitに折り返す、`screen.getWidth()`がdoubleを返す、引数の個数が合わないAPI呼び出しは何も返さずに戻る、`drawText`がUTF-8を解かない、円の頂点の求め方が変わった（写真のページはすべて一致）。
- **命令数の余裕。** 段階判定を外すと、`onDraw`で`screen.setColor`を呼べる回数が約6万2千回から約14万3千回に戻ります（0.4.1での測定）。

## 作業計画

### 段階0　`drawTextBox`の扱いを決める（版上げの前）

1. 今のゲームでB7、D11、F9を撮り直しました（2026-11-27、v1.15.27、Windows、RTX 4070Ti）。3ページともv1.15.23の写真と画素単位で一致し、0.5.0の描画とは26〜200画素違いました。ゲームは変わっておらず、エンジンの誤りです。
2. エンジンへ報告します（`doc/storm-lua-engine-report-0.5.0.md`）。
3. 修正版を待つか、既知の食い違いとして0.5.0で出すかを決めます。後者なら`ingame.test.mjs`で3ページだけを既知の失敗として印を付け、`doc/next/CHANGELOG.md`に書きます。

### 段階1　版上げ（1つのコミットで）

- `package.json`の依存を`0.5.0`にします。
- `src/engine/prelude.ts`の段階判定（`ticked`と包む処理）を消します。
- プレリュードの`if map == nil then ... end`は、0.5.0では実行されなくなります。消すかどうかは段階2の`map`の確認のあとで決めます。
- `engineRunner.test.mjs`の段階のテストを、トップレベルの呼び出しもエラーになる形に直します。`phaseCard.test.mjs`は今のままで通ります。
- `VehicleRunner.resume`の、プレリュードの中へのステップインを飛ばす処理は残します。`simulator`の関数などプレリュードの関数はまだあるためです。
- CLAUDE.mdの「Calls in the wrong phase」とOpen itemsの該当項目、AIツールの`SERVER_INSTRUCTIONS`（トップレベルもエラーになる）、`doc/next/CHANGELOG.md`を直します。
- `npm run check:package`で、コンパイラのWASMが入っていることを確かめます。

### 段階2　小さな置き換え

- **要望7。** `src/buildWorker.ts`で、実行用WASMからの相対パスをやめ、`require.resolve("@stormcat-works/storm-lua-engine/compiler-wasm/compiler_bg.wasm")`にします。
- **要望8。** `src/engine/runner.ts`の`setProperty`を、`properties()`と`setProperties()`の読み書きから`vm.setProperty`に変えます。アイドル中だけ受け付けるので、ブレークポイントで止まっている間に呼ばれる経路がないかを確かめます。
- **要望9。** フレームの比較を、`frame().pixels`と`Buffer.compare`で比べ、変わったときだけ`copy()`する形にします。効果は1回あたり約5マイクロ秒です。
- **要望6。** Luaエラーのファイルと行を、メッセージの解析ではなく`EngineError.detail.location`から取ります。対象は`debugSession.ts`、`simulation.ts`、AIツールの`failed`です。`STATUS`で、スクリプトの誤りと上限を分けてAIエージェントに返します。時間制限は`code`が1なので、メッセージで見分けるしかありません。
- **要望5。** `map`の値を確かめます。ゲームで測るなら、検証カードを1枚足します。

### 段階3　デバッガ

- **ブレークポイントを置ける行（要望3）。** `setBreakPoints`で`breakableLines`を呼び、置けない行は次の置ける行へ移すか、未確認として返します。今は全部を「有効」と返しています。
- **tickをまたぐステップ（要望2）。** `resume`に`carryToNextEntry: true`を渡します。次の入口はプレリュードのtickなので、`@physim:prelude`の中では止まらずに進める処理が要ります。
- **一時停止（要望1）。** エンジンのワーカーはtickの中で同期に動いているので、ホストからの要求は`SharedArrayBuffer`と`Atomics`で`pausePoll`に伝えます。tickとtickの間なら`requestPause()`を使います。無限ループの中でも止めて中を見られるようになります。
- CLAUDE.mdの「What it refuses」と、`debugSession.test.mjs`の「pauseは断る」テストを書き換えます。

### 段階4　NodeとVSCodeの最低版（要望10）

`engines`が`^18.19.0 || >=20.6.0`になったので、`engines.vscode`の`^1.101.0`を下げられる可能性があります。VSCodeの各版が組み込むNodeの版を調べてから決めます。推測では決めません。`@types/vscode`も同じ版に合わせます。

### 段階5　文書

- `doc/next/README.md`、`doc/next/README_en.md`、`doc/next/CHANGELOG.md`に、利用者に見える変更（一時停止、tickをまたぐステップ、トップレベルの呼び出しがエラーになること、`map`）を書きます。1.x用のルートの`README.md`、`CHANGELOG.md`には触りません。
- `doc/storm-lua-engine-requests.md`の対応状況の表を0.5.0の内容に更新します。

## エンジンへの新しい要望の候補

- `drawTextBox`の折り返しと、字より狭い箱の扱いが、v1.15.23の写真と合わない（B7、D11、F9）。
- 時間制限をTypeScriptから変えるか外すオプション。時間制限のエラーを`code`で上限と見分けられること。
- `map.screenToMap`、`map.mapToScreen`の丸めをゲームで確かめた記録があれば知りたい。

## 確かめていないこと

- `map`の値がゲームと同じか。
- 時間制限が、デバッガのステップ実行を続けたときにどう数えられるか（止めて再開する1回は問題なかった）。
- 11、12のガイドへの反映。
