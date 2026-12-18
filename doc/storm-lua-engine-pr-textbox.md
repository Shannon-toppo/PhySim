# drawTextBoxの折り返しを、実ゲームの撮影に合わせて戻す

送信前の下書きです。エンジンのブランチ`fix/textbox-wrap`（`~/Documents/GitHub/storm-lua-engine-textbox`、`origin/develop`から分岐）の、未コミットの変更に対応します。

- 宛先：`Stormcat-Works/storm-lua-engine`の`develop`
- ブランチ：`Shannon-toppo:fix/textbox-wrap`（未push）

## コミットメッセージ案

```text
fix: drawTextBox の折り返しを実ゲームの撮影に合わせて戻す

0.5.0のトークン単位の折返しは、幅を超えるトークンが空白でも行の最後の
空白まで戻り、行に2トークンそろうまで折り返さなかった。Stormworks
v1.15.23とv1.15.27の撮影（B7、D11、F9）と合わないため、幅を超える
空白はその手前で切り、行に1トークンあれば折り返すようにする。折り返す
位置は0.4.1の文字数単位の規則と同じになる。LFで終わる行の配置用の幅は
0.5.0のまま変えない。

画面契約は、この2点に当たる18件（text-box-46〜63）を0.4.1の期待値へ
戻し、撮影の点灯画素を期待値とする3件を足して746件にする。

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

## PR本文

### 概要

0.5.0でdrawTextBoxの折り返しをトークン単位へ書き直したとき、Stormworksの撮影と合わない規則が2つ入りました。この2点だけを直し、折り返す位置を0.4.1と同じに戻します。UTF-8のdecode、TABの送り、LFのトークン化といった0.5.0のほかの変更は、そのまま残しました。LFで終わる行の配置用の幅も0.5.0のままなので、LFを含む箱の中央揃えと右揃えは0.4.1と同じ画素にはなりません（下の「確かめていないこと」）。

0.5.0で期待値を更新したときの根拠（ゲームの版や撮影の記録）があれば、それと突き合わせてこの変更を見直します。

PhySim（VSCode拡張機能）は、ゲームのモニターを撮影した86ページとエンジンの描画を画素単位で比べています。0.4.1では86ページすべてが一致していましたが、0.5.0ではdrawTextBoxのB7、D11、F9が合わなくなりました。今回、同じ3ページをStormworks v1.15.27（Windows、RTX 4070Ti）で撮り直したところ、v1.15.23の撮影と画素単位で同じでした。v1.15.23からv1.15.27までのあいだに、ゲームの折り返しは変わっていません。

### 食い違っていた2点

**1. 幅を超えるトークンが空白のときも、行の最後の空白まで戻っていた（B7、D11）**

0.4.1は`floor(w/5)`文字を取り、取った範囲の直後の文字が空白でないときだけ、範囲の中の最後の空白まで戻っていました。0.5.0は、次のトークンを足すと幅を超えるかだけを見ていたため、次のトークンが空白でも戻っていました。

| 呼び出し | 撮影（v1.15.23、v1.15.27） | 0.5.0 |
|---|---|---|
| `drawTextBox(0,58,44,22,"wrap this box now please",0,0)` | WRAP / THIS BOX / NOW / PLEASE | WRAP / THIS / BOX NOW / PLEASE |
| `drawTextBox(3,74,45,14,"wrap this box",-1,-1)` | WRAP THIS / BOX | WRAP / THIS BOX |
| `drawTextBox(52,74,49,14,"wrap this box",-1,-1)` | WRAP THIS / BOX | WRAP / THIS BOX |

幅45では、"wrap this"の9文字（45px）で幅がちょうど埋まります。ゲームは直後の空白で切り、"WRAP THIS"を1行に置きます。0.5.0は空白を足すと50pxになるので"wrap "まで戻っていました。

**2. 行に2トークンそろうまで折り返さなかった（F9）**

0.5.0の条件`cur_len >= 2`のため、幅5px未満の箱でも1行目に2文字入りました。撮影では1行1文字です。

| 呼び出し | 撮影 | 0.5.0 |
|---|---|---|
| `drawTextBox(52,62,4,13,"abc",-1,-1)` | A / B / C | AB / C（1行目が箱からはみ出す） |

### 変更内容

- `crates/storm-screen-raster/src/raster.rs`の`textbox`：幅を超えるトークンが空白なら、戻らずにその手前で切ります。切った空白は次の行の先頭に残ります。折り返す条件を`cur_len >= 1`にしました。
- `docs/specs/screen.md`：TextBoxの折返し規則を書き直し、ケース数を746にしました。
- `fixtures/screen/cases-v1.json`と`manifest.json`：下の「契約の変更」のとおりです。
- ケース数を数えている箇所（`conformance/tests/raster.rs`、`packages/lua-engine/tests/wasm/engine.test.mjs`、`tools/tests/test_screen_fixtures.py`、`README.md`、`docs/design/testing-performance.md`）を746にしました。
- `CHANGELOG.md`と`STATUS.md`に未公開の節を足しました。

### 契約の変更

**期待値を0.4.1へ戻す18件。** 0.5.0で期待値を変えたdrawTextBoxのケースのうち、上の2点に当たる`text-box-46`〜`text-box-63`です。`"a  b   c"`（幅21）と`"wrap this box now please"`（幅21）が、揃え方の9通りずつあります。期待値は、0.4.1で採用していた値をそのまま戻しました。実装から生成し直したものではありません。

ただし、この18件は撮影そのものではありません。撮影から推定した規則（0.4.1の規則と同じもの）を、撮影していない幅21の箱に当てはめた値です。撮影が直接裏づけるのは、下の3件だけです。

0.5.0で期待値を変えた残りの15件（`"💡a° b"`の9件、`"ab\n\ncd"`の6件）は、UTF-8のdecodeとLFの扱いによるもので、触っていません。

**撮影から足す3件。** `ingame-B7-textbox`、`ingame-D11-textbox`、`ingame-F9-textbox`です。どれも96×96で、白の`setColour`と、そのページのdrawTextBoxの呼び出し（B7は2個、D11は8個、F9は9個）を並べただけのケースです。

期待値は、撮影を2値化した点灯画素を白（255,255,255,255）、それ以外を透明（0,0,0,0）としたもので、実装の出力は使っていません。ページの見出しなど、ほかの描画が写っている行は除きました（B7は56行目以降、D11とF9は9行目以降）。PhySimのv1.15.23の撮影（B7とF9はApple M5とRTX 4070Tiで一致、D11はRTX 4070Tiだけで撮影）から作り、v1.15.27で撮り直した3枚とも、同じ範囲で画素単位で一致することを確かめています。

### 確認

| 確認 | 結果 |
|---|---|
| 折り返しだけをJSで書き写し、折り返す位置を0.4.1の規則と比べる（印字できるASCIIと改行、幅-10〜109の無作為な入力20万通り） | 0.5.0は58,683通りで0.4.1と食い違い、この変更後は0通り |
| 画面契約746件（Native、直接描画とLua実行の両経路） | すべて一致 |
| 足した3件をnpmの0.5.0で描く | 156、200、26画素ずれる（変更が効いていることの確認） |
| PhySimのテスト（533件）を、この変更でビルドしたWASMで流す | 写真との比較86ページがすべて一致 |
| `CONTRIBUTING.md`の基本ゲート | 下の表 |

| ゲート | 結果 |
|---|---|
| `cargo fmt --all --check` | 通過 |
| `cargo xtask check` | 通過 |
| `cargo clippy --workspace --all-targets --all-features --locked -- -D warnings` | 通過 |
| `cargo test --workspace --all-features --locked` | 2,046件通過 |
| `python3 -m unittest discover -s tools/tests` | 19件通過（`check_screen_fixtures`は746件とハッシュを確認） |
| `node tools/build-wasm.mjs`と`node tools/test-wasm.mjs` | 113件通過 |
| `npm --prefix packages/lua-engine test` | 37件通過 |

macOS（Apple M5）、Rust 1.97.1、Emscripten 6.0.6、Node 26.13.1で実行しました。

PhySimのテストで落ちたのは1件だけで、0.5.0でトップレベルの`screen.*`がエラーになったことによるPhySim側の既知の差です。この変更とは関係ありません。

### 確かめていないこと

- 3ブラウザでの実行（`node tools/test-browser.mjs`）。
- LFで終わる行の配置。0.5.0はLFのトークンを行の範囲に含めるので、中央揃えと右揃えでは配置用の幅が1文字分広くなります。撮影済みのLF入りの箱（D11）は左揃えだけなので、ゲームでの動きは分かっていません。このPRでは変えていません。画面契約の`text-box-67`〜`text-box-72`（`"ab\n\ncd"`の中央揃えと右揃えの6件）は、この配置による0.5.0の期待値のまま残ります。

🤖 Generated with [Claude Code](https://claude.com/claude-code)
