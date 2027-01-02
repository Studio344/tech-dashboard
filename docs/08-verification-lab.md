# 検証ラボ (release verification lab)

追跡ツールの各リリースについて、**配布された実物**を前の版と突き合わせ、
「実際に何が変わったか」を機械的に確かめられる事実だけで記録する仕組みです。
実装は `lab/`、結果は `data/lab/<product>/<version>.json` にあります。

## 守ること

- **読むだけ**。ダウンロードしたアーカイブはメモリ上で展開し、ディスクへ書き出さず、実行しません
  (`lab/archive.ts`)。実物そのものは再配布しません (リポジトリに入れるのはレポートだけ)。
- **公開する主張はすべて再確認できる**。各主張は自分を導いた検査 (`check`) を持ち、
  `lab verify` が同じ実物を取り直して別実装で数え直します。
- **「公開された」とは書かない**。ラボが言えるのは「その版の実物に存在する / しない」だけです。
- **ライセンス**。`quotePolicy: "identifiers-only"` の製品は識別子名だけを記録し、周辺の文字列は持ちません。
- **版ごとのページを作らない**。サイト側は製品ごとの恒久ページに集約します (release/changelog レーンの再現を避ける)。

## 公開ゲート

抽出器 (`lab/extract.ts`) は候補を挙げるだけで、公開を決めるのは `lab/run.ts` の次の規則だけです。

| 種別 | 公開条件 |
| --- | --- |
| フラグ | 利用者が起動するプログラムの宣言 (clap / yargs / commander / Effect CLI / cobra / argparse) として片方の版だけにあり、かつ綴りそのものがもう片方の版の全ファイルに 0 回 |
| 環境変数・モデル ID | 綴りが片方の版の全ファイルに 0 回、もう片方に 1 回以上 |
| 設定キー | 両方の版にある JSON Schema で、キーが片方だけにある (親ごと増減した子は親 1 件にまとめる) |
| 依存 | 両方の版にあるマニフェストで、値が違う |
| ファイル・サイズ | 5% かつ 1MB 以上の増減、ハッシュ付きファイル名は同一視 |

落とす理由は `funnel.rejected` に件数で残ります (`--explain` で名前も見られます)。

- `present-in-both-versions`: 抽出器には「増えた」ように見えたが、綴りは前の版にもあった
- `flag-without-declaration`: 引用符付きの `--x` だけで宣言が無い (他のコマンドへ渡す引数の可能性)
- `hidden-by-vendor`: 宣言自体がヘルプに出さないと指定している (`hide = true`、`hideHelp()`、`hidden: true`、`Flag.withHidden`)
- `helper-program-flag`: 同じソースにある別の補助プログラムのフラグ (製品ごとに `flagSources` で本体の場所を指定)
- `only-in-bundled-dependency`: 公式ソースには一度も現れず、同梱ライブラリだけが持つ名前
- `own-version-pin`: 自分自身の版番号に固定されたプラットフォーム別パッケージ
- `packed-token-boundary-unproven`: 区切りの無い文字列表で、名前の境界を 2 通り以上の文脈で確かめられない

## 公式ノートとの照合

`lab/notes.ts` は文字どおりの照合だけを行います。

- `named`: 名前 (または綴りの変種、`ACME_CAPTURE_*` のような総称) が公式ノートに出てくる
- `not-named`: **全件を載せる種類の公式ノート** (`coverage: "full"`) を読めて、どの変種も出てこない
- `unchecked`: 全件ノートを読めなかった、または抜粋 (`coverage: "highlights"`) しか読めなかった
- `indeterminate`: 名前が普通の単語で、文字照合では判断できない
- `not-applicable`: サイズなど、ノートが名指ししない種類

抜粋に無いことは「公式ノートに無い」の根拠にしません。

## 使い方

```bash
npx tsx lab/cli.ts products
npx tsx lab/cli.ts list codex-cli
npx tsx lab/cli.ts run codex-cli 0.179.0 0.180.0 --explain
npx tsx lab/cli.ts latest gemini-cli --count 3
npx tsx lab/cli.ts sweep --count 2
npx tsx lab/cli.ts verify data/lab/*/*.json
npx tsx lab/cli.ts index
```

- `run` / `latest` / `sweep` は、別実装の数え直しが全件一致したレポートだけを書き出します。1 件でも食い違えば書き出しません。
- GitHub のリリース本文 (公式ノート) は、環境変数 `LAB_GITHUB_TOKEN` があるときだけ API で読みます。無ければ API を一切呼ばず、その版の「公式ノートに記載なし」は判定しません (`unchecked`)。Actions では `LAB_GITHUB_TOKEN: ${{ github.token }}` を渡します。`GITHUB_TOKEN` を直接読まないのは、特定リポジトリ向けのトークンを他リポジトリの問い合わせに付けないためです。
- `sweep` は掲載保留 (`hold`) の製品を飛ばし、最後に `data/lab/_index.json` (サイトが読む製品・版の一覧) を作り直します。

- キャッシュは `LAB_CACHE_DIR` (既定 `.lab-cache/`、Git 管理外)。

## 製品を足す

`lab/products/<id>.ts` を 1 ファイル足し、`lab/products.ts` に 1 行足すだけで、処理のコードは変えません。指定するのは、実物の場所
(`npm` / `github-tag` / `github-release-asset` / `pypi` / `openvsx`)、文字列の並び方 (`text` / `packed-binary`)、
依存マニフェストと設定スキーマの場所、公式ノートの場所と網羅性、環境変数の接頭辞、引用可否です。
公式ソースのツリーには `firstPartySource: true` を付けます。

## 既知の限界

- 区切りの無い文字列表 (`packed-binary`) では、1 か所にしか現れない新しい名前は境界を証明できず公開しません (取りこぼしを選びます)。
- 宣言の形を知らない CLI フレームワークのフラグは拾えません。抽出器を足すと拾えるようになります。
- 隠しフラグや補助プログラムのフラグが、後の版で本体の公開フラグになった場合は「追加」として拾えません (取りこぼしを選びます)。
- 挙動だけが変わり、名前が増減しない変更は対象外です。
