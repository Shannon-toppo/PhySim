# Storm Lua Engine 0.5.0を試した結果の報告

PhySim（VSCode拡張機能）を0.4.1から0.5.0へ上げる準備として、npmの0.5.0を入れてPhySimのテストを流しました。以前お願いした要望は、ガイドへの追記を除いてすべて入っていました。ありがとうございます。

そのうえで、気づいた点は3つです。1つ目は描画の結果が変わったもので、PhySimが版を上げられるかどうかに関わります。2つ目と3つ目は文書の話です。

確かめた環境は次のとおりです。

- パッケージ：npmの`@stormcat-works/storm-lua-engine@0.5.0`
- Node 26.13.1、macOS（Apple Silicon）

## 1. `drawTextBox`の折り返しが、ゲームの撮影と合わなくなった

### 何が起きたか

PhySimは、ゲームのモニターを撮影した86ページを持っていて、エンジンの描画と画素単位で比べています。撮影したのはStormworks v1.15.23です。Apple M5とRTX 4070Tiの両方で撮ったページは、2台で同じ画素でした。D11を含むDカードなど一部のページは、RTX 4070Tiだけで撮っています。0.4.1では86ページすべてが一致していました。合わなくなった3ページは、v1.15.27で撮り直しても同じ結果でした（下の「お聞きしたいこと」）。

0.5.0では、次の3ページが合わなくなりました。3ページとも、ずれているのは`drawTextBox`の箱の中だけです。ほかの83ページは0.5.0でも一致しています（`drawText`のページと、0.5.0で生成の規則が変わった円のページを含みます）。

| ページ | モニター | 足りない画素 | 余分な画素 | ずれた箱 |
|---|---|---:|---:|---|
| B7 | 3x3 | 78 | 78 | 幅44、`"wrap this box now please"` |
| D11 | 3x3 | 100 | 100 | 幅45と幅49、`"wrap this box"` |
| F9 | 3x3 | 13 | 13 | 幅4、`"abc"`（字より狭い箱） |

同じ箱を0.4.1と0.5.0で描くと、折り返しが次のように変わります。撮影と一致するのは0.4.1の結果です。

| 呼び出し | 0.4.1と撮影 | 0.5.0 |
|---|---|---|
| `drawTextBox(0,0,44,22,"wrap this box now please",0,0)` | WRAP / THIS BOX / NOW / PLEASE | WRAP / THIS / BOX NOW / PLEASE |
| `drawTextBox(0,0,45,14,"wrap this box",-1,-1)` | WRAP THIS / BOX | WRAP / THIS BOX |
| `drawTextBox(0,0,49,14,"wrap this box",-1,-1)` | WRAP THIS / BOX | WRAP / THIS BOX |
| `drawTextBox(0,0,4,13,"abc",-1,-1)` | A / B / C（1字ずつ） | AB / C（1行目が箱からはみ出す） |

### 撮影から読み取った規則

PhySimが撮影から推定した規則は、PhySimのリポジトリの`doc/ingame-findings.md`の7節（「drawTextBox の折り返し規則」）と9節（「drawTextBox（F9）」）にあります。画素幅で単語ごとに折り返す規則では、"WRAP THIS"（44px）は幅44の箱に1行で収まります。撮影では収まりませんでした。撮影した箱は、次の文字数の規則ですべて説明できます。

1. 1行に入る文字数は`floor(w/5)`です。幅44なら8文字、幅45と幅49なら9文字です。
2. 今の位置から、その文字数だけ取ります。取った範囲の直後の文字が空白でなければ、範囲の中の最後の空白の直後で切ります。空白は削りません。
3. 範囲に空白がない単語は、文字数のところで切れます。入る文字数が0の箱（幅4）では、1行に1文字ずつ置きます。
4. 各行の幅は`文字数×5−1`で、空白も数えます。

この規則では、`"wrap this box now please"`（幅44）は`"wrap "` / `"this box"` / `" now "` / `"please"`の4行です。行の先頭と末尾の空白も幅に数えて中央揃えの位置を決めると、撮影の画素と合います。

### 再現の手順

次のスクリプトで、上の表の0.5.0の結果になります。

```js
import fs from "node:fs";
import path from "node:path";
const pkg = process.argv[2]; // 展開したパッケージのディレクトリ
const { loadRuntime } = await import(path.join(pkg, "dist/index.js"));
const engine = await loadRuntime({
  wasmBinary: fs.readFileSync(path.join(pkg, "dist/wasm/storm_lua_wasm.wasm")),
});
const boxes = [
  [44, 22, "wrap this box now please", 0, 0],
  [45, 14, "wrap this box", -1, -1],
  [49, 14, "wrap this box", -1, -1],
  [4, 13, "abc", -1, -1],
];
for (const [w, h, text, ha, va] of boxes) {
  const vm = engine.createVehicle({ environment: "game" });
  vm.load(`function onDraw() screen.setColor(255,255,255)
    screen.drawTextBox(0,0,${w},${h},"${text}",${ha},${va}) end`, "box");
  vm.draw(64, 24);
  const f = vm.frame();
  console.log(`drawTextBox(0,0,${w},${h},"${text}",${ha},${va})`);
  for (let y = 0; y < f.height; y++) {
    let row = "";
    for (let x = 0; x < f.width; x++) row += f.pixels[(y * f.width + x) * 4 + 3] ? "#" : ".";
    if (row.includes("#")) console.log(String(y).padStart(2), row.replace(/\.+$/, ""));
  }
  vm.dispose();
}
```

### 原因の箇所

`crates/storm-screen-raster/src/raster.rs`の`fn textbox`です。v0.5.0のコミット`4a9b051`で、文字数で折り返す実装から、幅とトークンで折り返す実装へ書き直されています。`docs/specs/screen.md`のTextBoxの行も、同じコミットで「幅超過かつ行に2トークン以上で戻し、最後の空白まで戻す」に変わりました。書き直しのうち、撮影と食い違うのは次の2点です。

**1点目は、行の直後が空白のときの例外がなくなったことです（B7、D11）。** 0.4.1は`floor(w/5)`文字を取り、取った範囲の直後の文字が空白でないときだけ、最後の空白まで戻っていました。

```rust
// 0.4.1
if end < paragraph.len() && paragraph[end] != 32 {
    if let Some(space) = paragraph[pos..end].iter().rposition(|u| *u == 32) {
        end = pos + space + 1;
    }
}
```

0.5.0は、次のトークンを足すと幅を超えるかだけを見るので、次のトークンが空白でも最後の空白まで戻ります。

```rust
// 0.5.0
if line_width + token.advance > w && cur_len >= 2 {
    if let Some(rel_space) = tokens[line_start..idx].iter().rposition(|t| t.space) {
```

幅45の`"wrap this box"`では、"wrap this"の9文字（45px）で幅がちょうど埋まります。0.4.1は直後が空白なので戻らず、結果は撮影と同じ"WRAP THIS / BOX"です。0.5.0は次の空白を足すと50pxになるので"wrap "まで戻り、"WRAP / THIS BOX"になります。0.5.0でも、`"wrap this"`だけを渡すと1行に収まりました。後ろに`" box"`が続くときだけ2行に分かれます。B7の幅44の箱も、"this box"の直後が空白なので、同じ理由で"this "まで戻されます。

**2点目は、1行に最低2トークンの条件（`cur_len >= 2`）が入ったことです（F9）。** 行にまだ2トークンないうちは、幅を超えても折り返しません。0.4.1は`cap = floor(w/5).max(1)`で、幅が5px未満の箱では1行1文字にしていて、撮影もそうなっています。0.5.0では幅4の`"abc"`が"AB / C"になり、1行目が箱からはみ出します。`"a b c"`なら空白まで戻れるので、0.5.0でも1行1文字になりました。

配置用の幅`(トークン数−1)×5+4`と全行の高さ`(行数−1)×6+5`は、0.4.1の`文字数×5−1`、`行数×6−1`と同じ値なので、差の原因ではありません。

もう1点、撮影では確かめていない違いがあります。0.5.0は改行のトークンを行の範囲に含めるので（`push_range(line_start, idx + 1)`）、改行で終わる行は配置用の幅が1文字分広くなります。左揃えなら見た目は変わりませんが、中央揃えと右揃えでは位置がずれるかもしれません。PhySimが撮影した改行入りの箱は左揃えだけなので、ゲームでの動きは分かっていません。

### お聞きしたいこと

CHANGELOGには、`drawTextBox`の33件の期待値を「実ゲームの挙動という独立した導出」に基づいて更新したと書かれています。その根拠に使ったゲームの版と、撮影や測定の記録を教えていただけますか。

ゲームの更新で折り返しが変わった可能性も考え、2026-11-27にStormworks v1.15.27（Windows、RTX 4070Ti）でB7、D11、F9を撮り直しました。3ページとも、v1.15.23の撮影と画素単位で一致しました（較正の残差は0.025〜0.032px）。0.5.0の描画とは、B7で156画素、D11で200画素、F9で26画素違います。v1.15.23からv1.15.27まで、ゲームの折り返しは変わっていません。

撮影の画像と、ページを描くLuaのカード（`tools/ingame/verifyB_color.lua`、`verifyD_open.lua`、`verifyF_gaps.lua`）は、必要ならお渡しできます。

## 2. 移行ガイドに`drawText`の変更が載っていない

docs.makkii.jpの「0.5への移行」の「Luaスクリプトの挙動変更」に載っている描画の変更は、phaseエラー、`screen.getWidth`と`getHeight`の戻り値、`drawMap`の回数、色の変換の4つです。

CHANGELOGにある次の項目は、移行ガイドにも、ほかのページにも見当たりませんでした。

- `drawText`が文字列をbyte単位で照合するようになった（UTF-8を解かない）

モニターの見た目が変わる変更なので、移行ガイドに載せていただけると、利用者が気づきやすくなります。

## 3. TypeScript SDKでも1000msの時間制限が効く

移行ガイドの「実行制限の見直し（Rust）」によると、壁時計1001msの時間制限が既定で有効になりました。同じ節には「WASM／TypeScript SDKでは従来どおり、命令数100万・Luaメモリ8MiBの上限が既定で適用されます」とありますが、TypeScript SDKで時間制限が効くかどうかは書かれていません。時間制限を変える方法も、移行ガイドとホストAPIリファレンスには見当たりませんでした。

試したところ、TypeScript SDKでも時間制限が効きました。`instructionBudget`を大きくして（4e9）、`extended`環境で1秒を超える`onTick`を実行すると、次のエラーになります。

```text
code     1
message  Lua: max execution time exceeded (1000ms). stopped at line 1
detail   {"stage":"runtime","location":{"chunk":"slow","line":1},"stack":[...]}
```

既定の命令数（100万）では命令数の上限のほうが先に来るので、既定の設定のままなら困ることはありません。困るのは、命令数の上限を上げたホストです。

お願いしたいのは次の3点です。

- TypeScript SDKにも時間制限があることを、移行ガイドに書いていただきたいです。
- 時間制限を変えるか外すオプションが、TypeScript SDKにもほしいです。遅い機械やCIで実行すると、同じスクリプトが通ったり時間切れになったりします。
- 時間切れは`code`が1（`STATUS.lua`）で、`detail.stage`も`runtime`のため、スクリプトのエラーと区別するにはメッセージを読むしかありません。命令数の上限（`code` 2）と同じく、`STATUS.limit`で返すか、`detail`で見分けられると助かります。
