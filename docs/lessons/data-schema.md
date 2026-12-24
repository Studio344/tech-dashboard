# Lessons: data/ の schema、archive、stats、migration

> 索引と追記の手順は [README.md](README.md)。

### LL-015: data merge / Worker merge は canonical URL で dedupe する
- **事象**: 同一 Qiita/Zenn 記事が複数タグ feed から入り、`source` や `category` だけが違う重複 entry として `data/index.json` に残った。
- **根本原因**: entry ID が `source + url` 由来で、構造マージや source 別 feed では同一 URL でも別 entry として扱われ得る。tracking query 付き URL も単純な文字列比較では重複検出できない。
- **対策**: merge / audit では tracking query を除去し、YouTube は `v` を保持する canonical URL key で dedupe する。代表 entry は最新 `collectedAt`、次に `importance`、最後に `publishedAt` で選ぶ。
- **教訓**: data/index.json の構造マージは ID ではなく canonical URL を主キーにする。同一記事の multi-source 出現は category 分布より重複排除を優先する。

### LL-024: listing scraper は空 summary と日付欠落を publish しない
- **事象**: Timeline と記事詳細で Anthropic 記事の要約が空になり、4 月公開の記事が最新記事として表示された。
- **根本原因**: Anthropic collector が listing の slug だけを使い `contentSnippet: ""` と `publishedAt: null` を返していた。さらに normalize が空文字を有効な snippet と扱ったため、title fallback も効かなかった。
- **対策**: blank `contentSnippet` は title に fallback する。Anthropic collector は記事ページを取得して title / publishedAt / hero summary を抽出する。`data/index.json` は少なくとも 1 言語の summary を必須にするテストで守る。
- **教訓**: listing-only scraper を追加・変更する場合、記事 preview と publish date を detail page から取れるか確認する。取得できない場合でも collector / normalize のどちらかで deterministic fallback を必ず用意する。

### LL-025: summary cache と live index の乖離を完了前に解消する
- **事象**: 最新 `data/index.json` では 669 件中 663 件の `bodyJa` / `bodyEn` が空で、そのうち 415 件はローカル `data/_summary-cache.json` に body が存在していた。
- **根本原因**: cache に body があっても live index へ再反映する gate が弱く、Worker の fresh/prior merge でも fresh raw entry が選ばれると既存 enrichment を落とし得る状態だった。さらにローカル cache と production KV cache は別物であるため、片方の充足をもう片方の publish 済みと見なせなかった。
- **対策**: body-file architecture 導入後は `npm run summaries:apply-cache` を summary-only writer に限定し、品質 gate を通過した要約だけを index へ反映する。本文は `data/bodies.json` で照合し、旧 index 本文は `npm run body:migrate` または migration の transfer 処理で sidecar へ移す。
- **教訓**: summary と body は別の artifact と coverage 指標として扱う。summary cache の反映で本文を index へ戻さず、index 本文 0 件と bodies sidecar の整合を別々に検証する。

### LL-032: 日次バーが Purge で縮むのは PER_SOURCE_CAP と hot tier 未 archive の合わせ技
- **事象**: `DailySummary` の Last 7 days バーで、05/07=21・05/12=178 のように過去日ほど件数が小さくなり、upstream の実活動を反映していない状態だった。
- **根本原因**: (a) Worker は merged entries を `PER_SOURCE_CAP=50` で source ごとに切り詰めるが、捨てた entry は archive にも残さない。(b) `groupArchiveEntries` は `archiveTier in {"warm","cold"}` のみ archive 対象で、hot tier は archive されない。Half-life の hot 期間 (news=14 日) 中に PER_SOURCE_CAP で押し出された entry は live にも archive にも残らず、`stats.byDay` から永久に消える。
- **対策**: `groupArchiveEntries` に `includeHot?: boolean` オプションを追加し、Worker publish 経路では `{ includeHot: true }` を渡して当月 hot entry も `data/archive/{YYYY-MM}.json` に常駐させる。`buildStatsPayload` の入力 (`live + archive`) が安定するため、PER_SOURCE_CAP で live から押し出されても byDay からは消えない。UI 側は日次バー下に「過去日は保持ポリシーで縮みうる」注記と直近 6 ヶ月の月次推移ミニパネルを併設し、長期トレンドは archive 確定済みの `stats.byMonth` を参照させる。
- **教訓**: 「live + archive を集合した byDay」と言っても、archive が warm/cold tier しか拾わなければ hot 期間内の eviction が穴になる。dashboard の集計が purge 機構と独立に正確であるためには、「eviction の可能性がある層は事前に archive へ複製する」必要がある。tier 分類は live retention のためのもので、stats の母集団とは別軸で考える。

### LL-044: archive / stats の主キーは ID ではなく canonical URL にする
- **事象**: `data/archive/2026-05.json` が 10.9 MB まで膨らみ、CI の `data artifact サイズ予算` が失敗した。同一 arXiv / Zenn / OpenAI URL が source 違いの別 ID として月次 archive に複数残り、古い記事が何度も新着に見える原因にもなり得た。
- **根本原因**: `mergeArchiveEntries` と stats 再生成が `entry.id` 主キーだった。ID は source を含むため、同じ canonical URL でも `arxiv-cs-ai` / `arxiv-cs-lg` のように別記事として蓄積された。さらに archive 月別 JSON が本文 `bodyJa` / `bodyEn` を保持し、一覧表示に不要なデータでサイズ上限を圧迫していた。
- **対策**: archive merge、Worker incremental stats、ローカル stats builder を canonical URL 主キーに統一する。archive 月別 payload は一覧表示に使う summary / metadata に絞り、本文を省く。`tests/data-schema.test.ts` に archive 月内の canonical URL 重複 gate を追加する。
- **教訓**: data artifact の dedupe / stats / archive はすべて canonical URL を主キーに揃える。ID は source ごとに揺れるので永続 archive の主キーにしない。archive payload に新フィールドを残す場合は、Web 側で実際に参照しているか確認し、サイズ予算テストを同時に更新する。

### LL-064: OGP 画像バックフィルは YouTube は deterministic URL、その他は og:image/twitter:image 抽出で対応
- **事象**: data/index.json の live 記事中 54% が `image` 未取得で、EntryCard の fallback artwork のみの表示だった。
- **根本原因**: Cloudflare Worker の OGP fetch は subrequest 上限のため、新規記事のみを対象にしており既存 entry への遡及がなかった。
- **対策**: `scripts/fetch-missing-ogp.mjs` を作成。YouTube は `https://img.youtube.com/vi/{videoId}/hqdefault.jpg` を直接セット。arXiv/cursor-changelog 等は構造的に OGP 画像がないのでスキップ。その他は記事 HTML を fetch して `<meta og:image>` → `twitter:image` の順で抽出。
- **教訓**: OGP バックフィルは「全件 fetch」ではなく「構造的に画像がないソースをスキップ」してから残りを取得する。
- **更新 (2026-12-10)**: `scripts/fetch-missing-ogp.mjs` は `image` を文字列で書き込み現行スキーマ（`ImageRef` オブジェクト）を壊すため削除した。YouTube サムネイル（`i.ytimg.com/vi/{id}/hqdefault.jpg`）、arXiv のスキップ、og:image 取得は Publisher の `worker/src/og-image.ts` に統合し、失敗は種類別（blocked / timeout / no-image / low-quality / http-error / network）に `og.v1` へ記録して back-off 後に再取得する。GitHub アバター・arXiv ロゴ・汎用バナーは `web/src/lib/image-quality.ts` で「画像なし」として扱う。

### LL-065: archive の hot tier entry は summaryJa/summaryEn も除去してファイルサイズを管理する
- **事象**: hot tier を archive に含めるようにしたところ、2026-05.json が 4.5MB まで膨張した。
- **根本原因**: `compactArchiveEntry` が `bodyJa`/`bodyEn` のみ削除し、`summaryJa`/`summaryEn` を残していた。hot entry は live index に全フィールドが存在するので、archive 側で要約を保持する必要はなかった。
- **対策**: `compactArchiveEntry` を `archiveTier === "hot"` の entry については `summaryJa`/`summaryEn` も削除するよう変更。2026-05.json を 4.5MB → 3.2MB に圧縮。
- **教訓**: archive の size budget を守るには「tier 別に保持フィールドを決める」。hot tier は live index が主、archive はカウント用途のみなので summary は省略可。

### LL-072: UX merge で data artifact を古い状態へ巻き戻さない
- **事象**: `chore(data): update tech dashboard 2026-05-24T23:00:46.610Z` で `data/index.json` は 1419 件まで更新されていたが、その直後の UX / taxonomy merge commit で `data/index.json` が 980 件・`generatedAt=2026-05-23T05:00:49.636Z` に巻き戻り、本番表示が「記事更新停止」に見えた。`data/stats.json` はより新しい時刻のまま残り、artifact 間の generatedAt が乖離していた。
- **根本原因**: 大きな merge conflict 解消時に UI / taxonomy 差分と data artifact 差分を同時に扱い、最新 `origin/main` の worker-generated data を構造的に保持する確認が不足した。既存 `tests/data-schema.test.ts` は schema / body coverage は見ていたが、`generatedAt` の鮮度と `index` / `stats` / `archive` 間の時刻整合性を検査していなかった。
- **対策**: 復旧時は最新正常 worker commit (`48bf5ad`) の `data/index.json` / `data/archive/*` / `data/stats.json` をローカルに戻す。`tests/data-schema.test.ts` に `generatedAt` の古さ (既定 36h、手動の緊急検査のみ `ALLOW_STALE_DATA=1`、hookは渡さない) と artifact generatedAt skew (6h 以内) のゲートを追加する。文書だけのdevelop pre-push例外はLL-495の限定条件による。
- **教訓**: UI / taxonomy merge では data files を「ついでに解決」しない。完了前に `git log -- data/index.json` と generatedAt / count を確認し、最新 worker commit より古い data を main に載せない。data artifact は index / stats / archive の時刻整合性まで CI で守る。

### LL-085: 増分 stats の rolling 30d は drift するので last30d ≤ total を clamp する
- **事象**: `data/index.json` は毎時健全更新されているのに、`tests/data-schema.test.ts` の「source 集計は降順で、値が非負である」が `openai-blog` の `last30d:23 > total:22` で fail。origin/main の毎時 `chore(data)` push 由来 CI が連続 red、ローカルの pre-push hook も全 unit を回すため push がブロックされた。
- **根本原因**: `worker/src/index.ts` の `buildIncrementalStats` が `bySource.last30d` を rolling 30 日窓として増分維持している。`generatedAt` が毎時進むと entry が 30 日境界を跨ぐが、`removed` 集合 (= touched archive month + live) に入る entry しか `last30d` を減算しない。**untouched month 内で 30 日を超えた entry は減算されず** `last30d` が過大方向に drift し、`total` がほかの削除で減ると `last30d > total` という論理破綻に至る。`totals.last30d` は `Math.max(0, …)` で clamp 済みだったが、source 単位の `last30d` には `≤ total` clamp が無かった。
- **対策**: `buildIncrementalStats` の最終組み立てで各 source を `0 <= last30d <= total` に clamp (`last30d = min(max(0,last30d), max(0,total))`)。既存 `data/stats.json` も同じ clamp を 1 回適用して現行データの違反を解消 (openai-blog last30d 23→22、1 行 diff)。typecheck + 全 157 unit PASS。**Worker は Git Integration で自動 deploy されないため (LL-073)、本番で再発を止めるには明示承認のうえ Worker deploy が必要**。未 deploy だと次の毎時 run が再び drift データを main に push し CI が再度 red になりうる。
- **教訓**: 増分集計の rolling time-window カウンタは境界移動で必ず drift する。窓カウンタは「論理上の上限 (ここでは total)」と「下限 0」で最終 clamp して invariant を強制する。data artifact の不変条件 (`0 ≤ last30d ≤ total` 等) は test だけでなく **生成器側 (Worker/harness) にも同じ clamp** を入れて、検知と予防を単一ロジックに寄せる (LL-027 と同型: CI 検知だけでは automated publisher の再発を止められない)。

### LL-110: 増分 stats の totals も clamp する（allTime が live 件数を下回り CI red）
- **事象**: `data-schema.test.ts` の `stats.totals.allTime >= entries.length` が失敗。origin/main の最新データで `allTime=1312 < entries=1662`（allTime が約 350 件**過少**）。`last30d=3047` とも整合せず（allTime < last30d は論理矛盾）。毎時の harness データ commit でこのテストが落ち続け **main CI が red** になっていた。LL-109 の doc push もこのテストでブロックされて発覚。
- **根本原因**: worker の `buildIncrementalStats` が totals を増分式 `existing - removed + added` で維持している（LL-036 の差分 stats）。LL-085 で `bySource.last30d` は clamp 済みだったが、**`totals` (allTime/last30d/last7d/last24h) は clamp していなかった**。多数 run の累積誤差で `allTime` が drift し、論理下限（live 件数・last30d）を下回った。`allTime` は「全期間累計（live ⊆ allTime）」なので live 件数を下回るのは不変条件違反。
- **対策**: `buildIncrementalStats` に `liveCount` (finalEntries.length) を渡し、totals を論理不変条件で clamp: `last7d=max(raw,last24h)`, `last30d=max(raw,last7d)`, `allTime=max(raw,last30d,liveCount)`。LL-085 と同じ「生成器側で clamp」方針。`tests/worker-stats.test.ts` で clamp を検証し、worker 再デプロイ + `/run` で main の stats.json を再生成して `allTime>=entries` を実測確認する。
- **教訓**: 増分集計のカウンタは**全て** drift する前提で、生成時に論理不変条件（A>=B>=C, X>=下限）を clamp で強制する。LL-085 は `bySource` だけ直して `totals` を見落としていた（同じ不具合族の取りこぼし — 不変条件の clamp は**全カウンタに**適用する）。data artifact の不変条件は test（検知）だけでなく生成器（予防）にも入れる（LL-027/085 と同型）。

### LL-115: 記事全文(本文)の AI 生成は index ではなく別ファイル化 + クラウド常時生成 (body-file architecture)
- **事象**: LL-112 で本文を summary-first 化し「本文は近日中に生成」の偽予告を撤去したが、ユーザーは「記事が要約されない (= 全文の AI 本文が出ない) のは不満。クラウドで常時生成してほしい」と要望。LL-106 で本文 AI 生成を廃止したのは「Cloudflare Worker の 30 秒制限に長文が収まらない」と理解していたが、これは**不正確**だった。
- **根本原因 (実 API で再検証)**: (1) LL-106 の真因は CPU/wall-time 制限ではなく、**`claude-sonnet-4.6` が日本語長文を要求されると推論ループに入りトークン予算を全消費して空 (`choices:[]`) を返す**ことだった (実測: 日英まとめて 1 回要求 → 空。英語のみ → 4218字 OK)。`claude-opus-4.8` は日英とも長文を生成できる (JA 984字/23s, EN 4705字/28s, reasoning=max でも 924字/29s で finish=stop)。(2) Cloudflare Worker のコストは **CPU 時間のみ**で、`await fetch(LLM)` の応答待ち (20-29s) は I/O であり **CPU 時間に算入されない = 課金・30s 制限に当たらない** (LL-037/038 の Queue が実証済み)。つまり「処理時間が長い ≠ Cloudflare コスト増」。トークン消費は Copilot サブスク内。(3) よって長文本文のクラウド常時生成は技術的に可能。ただし全 ~1740 件にフル本文 (1記事 2-4KB) を index.json に戻すと再び 8MB 予算超過 (LL-112 の逆戻り) になるため、**本文は index と分離して別ファイル化**が必須。
- **対策 (Phase A: 別ファイル化基盤・本 LL)**: (1) `data/bodies.json` (`{ generatedAt, count, bodies: { [id]: {bodyJa, bodyEn, model, generatedAt} } }`) を本文の単一情報源に新設。`scripts/migrate-bodies-to-file.mjs` (`npm run body:migrate`) で既存 index の実本文 979 件を移行し index から strip (index 6.46MB→3.14MB、bodies.json 3.46MB)。(2) web は `web/src/lib/bodies.ts` の `bodyForEntry(id)` で本文を読む。記事詳細 `e/[id].astro` は本文があれば prose、無ければ summary-first ダイジェスト + 原文リンク。`data.ts` から `hasRealBodyContent` を撤去 (本文は entry でなく bodies.json 由来に)。(3) collector は publish 時に index entry の `bodyJa`/`bodyEn` を必ず空にする (stale `s:` cache の旧 body 混入で index 再肥大化を防ぐ, LL-073 family)。`entriesEqual` 比較も body-free な `indexEntries` 基準に。(4) `tests/data-schema.test.ts` を「index は本文を持たない」+「bodies.json スキーマ/filler 無し/10MB 上限」ゲートに更新、`tests/web-bodies.test.ts` 新設。R-012/R-013 を body-file architecture に改訂。
- **対策 (Phase B: クラウド生成・別 PR)**: 新 KV `BODY_CACHE` + 新 queue `tech-dashboard-body` + 新 consumer worker `worker-body` (opus-4.8 reasoning=max、JA/EN を 2 回に分けて呼ぶ — 日英まとめは推論ループ再発リスク)。collector が本文未生成エントリを enqueue し、`b:` KV を bodies.json に merge。安定稼働中の summarizer (LL-108) は触らない。KV write 1000/日 (LL-043) を独立 namespace で確保、backfill は ~1-2 日で drain。
- **教訓**: (1) 「できない」と諦めた設計判断 (LL-106: 本文 AI 生成廃止) は、その**根拠を実 API で再検証**する。真因は「Worker の時間制限」ではなく「推論モデルが日本語長文で空を返す」+「モデル選択」だった。推論で根拠を断定せず実測する (Hook 4)。(2) **Cloudflare Worker のコスト軸を正しく理解する**: 課金・制限は CPU 時間であり、LLM/外部 API の応答待ち (I/O) は算入されない。「処理に時間がかかる = コスト増/制限超過」は誤り。重い JSON parse/集計のような実 CPU だけが 30s 制限に当たる (LL-037)。(3) 自動生成物 (本文) を足すときは**サイズ予算 (LL-112)** を最初に設計する。index に戻すと CI 再 red なので、index と分離した別ファイル + capped storage にする。(4) 大規模機能は CI 安全な単位で**フェーズ分割** (Phase A=基盤・無害、Phase B=生成) し、PR ごとにレビュー・ロールバック可能にする (agentic §1.2/1.3)。

### LL-132: mutation CLI は no-arg も含めて fail-closed にし、同時 write は atomic rename で partial JSON を見せない
- **事象**: `scripts/clean-source-noise.mjs` を usage 確認のつもりで `--help` 実行したところ、引数未解釈のまま apply 経路に入り `APPLIED - removed=1200` を実行した。後に no-arg 実行でも同じ apply 経路へ落ちる回帰が見つかった。同時に別の `--dry-run` が同じ `data/index.json` を読みに行き、直接 `writeFileSync(path, ...)` 中の途中状態を拾って `SyntaxError: Unterminated string in JSON` になった。
- **根本原因**: CLI 引数が明示 parse されておらず、`process.argv.includes("--dry-run")` 以外の判定が無かったため、help・no-arg・未知引数も apply へ落ちていた。さらに JSON 書き込みが同一パスへの direct overwrite だったので、並行 reader が partial JSON を読める状態だった。
- **対策**: mutation CLI は **`--apply` を明示した時だけ**書き込みを許可し、`--help` / `-h` は no-op で 0 exit、`--dry-run` は no-op preview、no-arg / unknown / conflict (`--dry-run --apply`) は fail-closed で nonzero exit にする。書き込みは同一 directory の temp file へ `writeFileSync(..., "utf8")` した後に `renameSync` で atomic swap し、partial JSON を表に出さない。安全テストは help / unknown だけでなく **no-arg と conflict でも data tree 全体の snapshot を比較**し、非 mutation を固定する。
- **教訓**: destructive / mutation 系 CLI は「引数を読める」ではなく「**明示 apply 以外では絶対に書かない**」ことが重要。help は no-op、no-arg / unknown / conflict は fail-closed、書き込みは atomic rename を標準にする。並列 reader が存在する artifact は direct overwrite しない。

### LL-140: taxonomy restamp / archive migration は downstream enrichment と related artifacts を上書きしない
- **事象**: independent review で taxonomy restamp が AI/cache 由来の `entry.importance` を heuristic `scoreImportance` で上書きし、live で **1,146 件**の importance 変化 (うち **126 件が 3->1、906 件が 2->1**) を発生させていた。archive migration では compact hot entries を warm/cold/dropped へ再計算し得るうえ、`data/bodies.json` の orphan body ID と health/stats count が index とずれていた。
- **根本原因**: migration が「source-owned field の restamp」と「downstream enrichment / storage-tier field」の境界を列挙せず、`importance` や `archiveTier` のような後段で確定した値まで再計算対象に含めていた。さらに related artifacts (`index` / `archive` / `bodies` / `stats`) を同じ ID 集合・同じ reference clock で再構成していなかった。
- **対策**: fresh `normalize()` だけが heuristic importance を計算し、既存 entry の restamp は `importance` を preserve する。archive migration は既存 `archiveTier` を preserve し、`dropped` は再公開せず除外する。すでに壊れている warm/cold compact rows で summary が欠けているものは、**summary を捏造せず、履歴件数も捨てずに stats-only の `hot` へ戻す**。write 前に index/archive/bodies payload を **consumer-facing schema 全体** (enum、timestamp、summary/title/image/body record 型、live summary 必須、warm/cold bilingual summary 必須) まで strict validate し、`data/bodies.json` は final live IDs に対して reconcile、health の body count も再計算する。stats は `index.generatedAt` を reference clock に 1 回だけ再構築し、**multi-file batch transaction + rollback** で更新する。
- **教訓**: migration では **どの field が migration-owned で、どの field が downstream enrichment / storage-tier owned かを先に列挙**してから触る。`importance`、`archiveTier`、body sidecar、stats clock のような後段責務を restamp で上書きしない。historical に壊れた compact archive rows は summary を発明せず、公開 tier を `hot` に戻して historical counts を保持する。validation も top-level JSON だけでなく、読者向けに解釈される field 型 (image/body/lang/enum) と context-specific summary invariants まで fail-closed に見る。related artifacts は同じ ID 集合と同じ reference clock を共有し、partial write を許さない batch mutate にする。

### LL-146: multi-file mutator は per-file atomic では不十分。全出力を stage して batch rollback する
- **事象**: `clean-source-noise` は各 JSON file を temp + rename で個別 atomic write していたが、`index` / `archive` / `stats` / `bodies` を順次書く途中で後段 rename が失敗すると、先に置き換わった artifact だけ新状態、残りは旧状態という partial apply が起こり得た。
- **根本原因**: per-file atomicity を multi-file mutation の整合性まで保証すると誤解していた。related artifact 一式に対しては「全成功か全復旧か」の batch semantics が別途必要だった。
- **対策**: write 前に全 payload を serialize/validate し、same-dir temp と backup を全部 stage、journal を残してから swap する batch helper に統一した。swap 中に失敗したら、先に置換済み target も backup から全復旧し、temp/backup/journal を cleanup する。起動時に stale journal があれば自動 recovery する。SIGKILL の完全原子性は主張しない。
- **教訓**: related artifact を複数同時に更新する mutator では、**per-file atomic = safe** ではない。更新単位が 1 つの logical transaction なら、validate/stage/swap/rollback も transaction 単位にする。failure test は「後段 rename 失敗でも全 original hash が戻る」ことまで見る。

### LL-147: repair migration は input permissive / output strict を分けないと修復経路が到達不能になる
- **事象**: real `origin/main` data で `npm run noise:clean -- --dry-run` が `data/archive/2024-05.json.entries[0].summaryJa must be a non-empty string` で即時失敗した。warm/cold に誤って残った legacy compact row を `repairArchiveTierForMigration()` で hot へ戻す前に、strict archive validator が read 時点で落としていた。
- **根本原因**: 既知の historical corruption を修復する migration なのに、archive input read と final archive output validate の両方で同じ strict bilingual-summary rule を使っていた。strict pre-validation が repair path より先に走るため、修復ロジック自体が到達不能だった。
- **対策**: archive validation を **input structural validation** と **output invariant validation** に分離した。input 側は enum/type/timestamp など consumer-facing shape は strict に維持しつつ、known corruption である warm/cold missing summary だけを repairable として通す。transform 後の `buildArchiveMonthFile()` payload は write 前に strict validator へ通し、warm/cold bilingual required、hot のみ summary omission 可、dropped absent を保証する。
- **教訓**: repair migration では **読めること** と **最終出力として許されること** を分ける。known-corrupt input を直す処理なのに strict rule を read 時点で掛けると、修復経路が永久に発火しない。input は「この corruption だけは修復前提で許容」、output は「修復後 invariant を満たす」を明示的に二段化する。

### LL-156: archive migration は tier と canonical loser の enrichment sidecar を先に保全する
- **事象**: 過去の archive migration で共通 453 件が warm/cold から hot に変わり、hot compaction により EN のみの要約 452 件と bilingual 要約 1 件が失われた。synthetic fallback を canonical merge 前に足すと loser の実要約を妨げ、filter 後に body alias を作ると除外された canonical loser の sidecar も失われた。
- **根本原因**: tier、canonical enrichment、body sidecar の保全順序が migration の破壊的処理より後だった。
- **対策**: archive tier を維持し、canonical merge/enrichment 後に欠落言語を補修する。original-live から final-winner の alias を導出し、body を prune 前に移送する。最新 `origin/main` data を復元して再実行し、`lostJa=0`、`lostEn=0`、`tierChanged=0`、`warmColdMissing=0`、`lostBodies=0` を確認した。
- **教訓**: migration は canonical loser の要約と sidecar を final winner へ移してから filter、compaction、prune を行う。

### LL-157: multi-file transaction は committed marker を cleanup より先に永続化する
- **事象**: backup を durable committed state より先に削除する transaction は、crash 後に複数世代が混ざった状態を復旧し得る。journal を自動復旧する dry-run も read-only ではなかった。
- **根本原因**: commit point と cleanup の順序が逆で、dry-run が recovery write を許していた。
- **対策**: active journal 作成、全 target replace、atomic な committed journal marker、cleanup の順にする。recovery は active を rollback し、committed は保持する。dry-run は pending journal を検出したら書き込まず中止する。
- **教訓**: transaction の durable commit point を明示し、dry-run は recovery を含めて一切書き込まない。

### LL-162: transaction journal と backup も target と同じ atomic contract で保護する
- **事象**: `clean-source-noise` の multi-file transaction は target の atomic rename と committed marker を持っていたが、active journal と backup を直接書いていた。process crash で journal が途中 JSON になると、次の `--apply` が `JSON.parse` で停止し recovery に入れない状態だった。
- **根本原因**: transaction の安全対象を最終 target file に限定し、復旧の source of truth である journal と backup の durability を同じ contract に含めていなかった。
- **対策**: active journal と backup も同一 directory の temp file へ書いて atomic rename し、target replace より先に active journal を永続化する。journal の parse / schema が壊れている場合は自動削除や推測復旧をせず fail-closed にし、journal と `.bak` / `.tmp` を保持したまま手動復旧手順をエラーに出す。truncated journal と rename order の回帰テストを追加する。
- **教訓**: multi-file transaction の metadata と backup は target と同じ重要度を持つ。壊れた journal を消すと復旧証拠まで失うため、atomic write、shape validation、fail-closed preservation を一体で実装する。

### LL-163: migration transaction は recovery・read・write を同一の排他 ownership で囲む
- **事象**: `clean-source-noise --apply` を複数起動すると、同じ journal と data artifact に対して recovery と write が並行し得た。また rollback 中の restore が失敗しても cleanup が走り、次回復旧に必要な journal / backup を失う経路があった。
- **根本原因**: atomic rename は各 file の置換だけを保護し、migration 全体の単一 writer 性を保証しない。cleanup も rollback の成否と分離されていた。
- **対策**: journal sibling の lock file を exclusive create し、recovery、artifact read、migration compute、transaction write の全区間を同じ owner token で保護する。cleanup 前に ownership を再検証し、rollback が全 target で成功した場合だけ journal / backup / temp を削除する。rollback 失敗時は証拠を保持し、次回 recovery で復旧可能な回帰テストを追加する。
- **教訓**: multi-file migration の安全性は atomic write だけでは成立しない。単一 writer ownership と「復旧完了後だけ証拠を消す」条件を transaction contract に含める。

### LL-168: 同じ data artifact を更新する migration/cache writer は共有 lock を使う
- **事象**: migration の単一 writer lock は process が `SIGKILL` されると残り続け、後続実行を永久に拒否した。一方で summary cache writer は同じ index を lock なしで更新し、migration の結果を stale snapshot で上書きできた。
- **根本原因**: lock に owner の生存判定と安全な回収手順がなく、同じ artifact を更新する writer 間でも排他 contract を共有していなかった。
- **対策**: migration と summary cache apply が同じ journal sibling lock を使う。既存 lock は schema を検証し、PID が確実に存在しない場合だけ固有 quarantine path へ atomic rename してから `wx` で再取得する。alive、権限不明、malformed lock は証拠を保持して fail-closed にする。
- **教訓**: stale lock の自動削除は競合を再導入する。dead owner の確証、atomic claim、再取得の3条件を満たす場合だけ回収し、read-modify-write の全区間を同じ ownership で囲む。

### LL-169: body-file migration は index 本文を sidecar へ移してから strip する
- **事象**: cleaner が live entry の `bodyJa` / `bodyEn` を先に空にし、その後 `data/bodies.json` を canonical alias だけで整合していたため、index にだけ残る実本文を失い得た。
- **根本原因**: 破壊的 strip が enrichment sidecar への transfer より先に実行され、reconciliation の入力にも元 index entry を渡していなかった。
- **対策**: original index entry の実 bilingual body を final live ID または canonical winner ID へ `legacy-index-migration` として mergeし、その payload を transaction に含めてから index を本文フリーにする。
- **教訓**: artifact 分離 migration は copy、検証、strip の順にする。sidecar の既存値だけでなく、破壊前の source artifact 自体を transfer 入力に含める。

### LL-207: taxonomy migration が live tags を変えたら archive の同一記事へ同期する
- **事象**: `clean-source-noise` が live entry の summary を含む deterministic tag enrichment で 7 件へ `agent` / `tutorial` を追加した一方、hot archive は summary を省略しているため同じ rule を再実行しても tag を追加できず、同一 ID の live/archive で tags が不一致になった。
- **根本原因**: live と compact archive を同じ `applyTags()` へ通せば同じ結果になると仮定したが、入力 field が非対称だった。archive page は archive record を直接読むため、migration が作った表示 taxonomy の drift になった。
- **対策**: migration 後の live tags を同一 ID、次に canonical URL で対応する archive entry へ同期する。既存 mismatch も修復し、unit test と実 data schema gate で live/archive tag parity を固定する。
- **教訓**: compact artifact に元の enrichment context が無い場合、同じ生成関数の再実行では parity を保証できない。canonical/full artifact を source of truth とし、migration が変更した taxonomy field を派生 artifact へ明示的に伝播する。

### LL-210: data migration 後も全 artifact の U+FFFD を schema gate で検出する
- **事象**: self-critique の全量 Unicode scan で、`data/archive/2026-06.json` の Qiita title / titleJa に U+FFFD が 1 文字ずつ残っていた。後のfinal migrationでは`data/bodies.json`の日本語本文にもU+FFFDが2文字残り、いずれも`origin/main` baselineから継承されていた。taxonomy migration は文字化けを新規生成していないが、そのまま保持していた。
- **根本原因**: data schema は field 型、要約、URL、tag parity を検証していたが、当初はlive/archive、その後もbody sidecarの文字列にUnicode replacement characterが含まれないことをgateにしていなかった。migration の idempotence と schema PASS だけでは既存の文字破損を検出できなかった。
- **対策**: canonical Qiita page の HTML title と照合して `で[U+FFFD]AI` を `で AI` へ修復した。bodyの壊れた例示文字列は正しい元bytesを推測せず`文字化けした記号列`という意味保持表現へ置換し、live/archive全entryとbodies全recordのU+FFFD不在を`tests/data-schema.test.ts`で検証する。
- **教訓**: migration は既存 artifact の構造を安全に保っても、既存文字破損まで自動的には直さない。data artifact を変更した完了ゲートでは Markdown、live/archive、body sidecarのU+FFFDを全量検査し、修復は一次情報で正しい文字列を確認する。元文字を確定できない本文例示は破損文字を再現せず、意味を捏造しない説明表現へ置き換える。

### LL-243: archive enrichment の union merge 後は final live taxonomy へ完全同期する
- **事象**: scheduled Publisher の generated snapshot で、同一記事の live entry と archive entry の tags が一致せず、`matching live/archive entries have the same tags` data schema gate が失敗した。checkout 済み artifact は一致しており、失敗は Publisher run 内の archive merge 後に発生していた。
- **根本原因**: `mergeEntryEnrichment()` は historical enrichment を失わないため tags を union する。live taxonomy から tag が削除、縮小、並び替えされても、archive 側には古い tag が残るため、union merge だけでは exact parity を保証できなかった。さらに runtime Publisher は incoming entry の月だけを読み、同じ canonical URL が別の archive 月にもある場合、そのコピーへ同期処理が届かなかった。
- **対策**: `synchronizeArchiveTagsFromLive()` を archive core の共有 helper に移し、ID、次に canonical URL で対応する final live entry を解決して tags 配列を完全置換する。final live tags が baseline から変わった run は全 indexed archive 月を検査し、実際に incoming entry または tag replacement がある月だけを commit と stats delta に含める。stats の removed / added は両方を canonical URL で対称 dedupeする。migration も同じ同期 helper を使い、archive-only entry の historical tags は維持する。
- **教訓**: union merge は enrichment 保全には適するが、live artifact と完全一致すべき taxonomy field の最終契約には使えない。exact parity が必要な field は canonical live artifact を source of truth とし、runtime と migration の final artifact 境界で共有 helperにより同期する。月別保存では incoming 月だけを同期対象とみなさず、canonical duplicate が存在し得る全月を検査対象、実変更月だけを write / stats 対象として分離する。

### LL-285: 日次 metric の表示 timezone と当日 bucket は同じ境界にする
- **事象**: Home は日付を JST で表示していたが、当日の件数は publisher が確定した archive-backed stats を優先し、JST の当日記事が増えても小さい過去値を表示し得た。
- **根本原因**: 表示 label の timezone と集計 bucket の source of truth を別々に選び、進行中の日と確定済みの日を同じ stats 優先規則で処理していた。
- **対策**: 進行中の JST 当日だけは listed live entries の JST bucket を使い、完了済みの日は archive-backed `stats.byDay` を維持する。純粋 helper と E2E で当日値、過去日、stats 不在を分けて固定した。
- **教訓**: 日次 metric は label、bucket boundary、partial/completed state を同じ contract にする。進行中の日を確定済み統計で上書きせず、過去日の保持統計との切替点を明示して検証する。

### LL-295: activity totals と decision board は lane ごとに日付基準を分ける
- **事象**: Daily Summary の当日 activity は全レーンを集計する一方、主要記事 board は Timeline だけを表示する。arXiv のみ当日記事があると、全レーンの当日判定が board を空の当日に固定し、前日の Timeline 主要記事へ fallback できなかった。
- **根本原因**: activity totals と decision board が異なる母集団を持つのに、board の基準日を全レーン entry から決定していた。
- **対策**: activity totals は全レーンのまま維持し、board の基準日は `boardEntries` の当日・前日件数から決定する純粋 helper へ分離した。arXiv-only の当日と Timeline 候補がある当日の両方を unit test に固定した。
- **教訓**: 同じ dashboard 内でも集計と意思決定枠の母集団が異なる場合、日付 fallback まで同じ集合から導出しない。各 surface の候補集合を基準日に反映し、他レーンの活動で空の decision board を作らない。

### LL-296: 進行中の当日 metric は stats でなく同じ live JST 集計を共有する
- **事象**: Daily Summary は進行中の JST 当日を全レーン live entries で数える一方、`/metrics.json.todayEntries` は archive-backed stats を優先し、同じ画面の当日件数と不一致になり得た。
- **根本原因**: LL-285 の当日/過去日切替を Daily Summary だけへ適用し、metrics API の同名指標へ横展開していなかった。
- **対策**: current-day entry count と stats/live の選択 helper を Daily Summary と metrics で共有し、E2E で `/metrics.json.todayEntries` と Home KPI の完全一致を検証する。
- **教訓**: 同じ名前と時間 scope の metric は UI と API で同じ集計 helper を使う。進行中の当日だけ live、完了日だけ archive-backed stats という境界を全 consumer へ対称適用する。

### LL-300: trend の出典表示は実際の集計 branch と一致させる
- **事象**: Research trend は現在の curated listing を live 集計していたが、legend は全 category 共通で `data/stats.json (archive + live)` 由来と表示していた。
- **根本原因**: 集計 helper に Research 固有 branch を追加した際、同じ chart の provenance copy を条件分岐させなかった。
- **対策**: Research は arXiv 専用レーンを除く現在一覧、その他は archive-backed stats と明示する JA/EN legend へ分け、Research で誤った stats 表示が無いことを E2E に固定した。
- **教訓**: chart の数値だけでなく期間、母集団、出典も同じ branch から導出する。特殊集計を追加したら legend、tooltip、accessible label を横展開確認する。

### LL-302: 日次表示と stats bucket は同じ timezone contract を共有する
- **事象**: Web は JST の日付 key で Daily Summary と category trend を表示していたが、`data/stats.json` の生成器は UTC の `YYYY-MM-DD` / `YYYY-MM` を保存していた。実 artifact の直近日次件数は、JST 再集計と最大 27 件ずれていた。
- **根本原因**: 表示側と生成側が独立した日付 helper を持ち、stats artifact に bucket timezone の provenance が無かった。生成器だけを JST 化して旧 UTC baseline を増分更新すると、同じ artifact に UTC/JST bucket が混在する経路もあった。
- **対策**: stats core に `Asia/Tokyo` の日次・月次 key helperと `bucketTimeZone` marker を追加し、完全再構築と増分更新の両方で共有した。増分更新は marker 不一致を fail-closed で拒否し、90日 cutoff も同じ JST key を使う。既存 stats は live index と全 archive から完全再構築し、data schema で再集計結果との一致を固定した。archive 月別 file は保存構造として UTC 月を維持し、表示用 stats bucket と分離した。
- **教訓**: 日付 label、集計 bucket、cutoff、増分 baseline は同じ timezone contract を使う。timezone を変える場合は producer の変更だけで終えず、artifact marker、旧 baseline の拒否、完全 migration、境界時刻 test を同じ変更に含める。

### LL-304: 日単位 retention の境界を timestamp 差で切らない
- **事象**: 完全 stats 再構築は `generatedAt - 90日` の正確な時刻で `byDay` を絞る一方、増分 stats は JST の日付 key で同じ期間を絞っていた。cutoff 日の午前に公開された entry が完全再構築だけから落ち、同じ入力でも結果が一致しなかった。
- **根本原因**: `byDay` は日単位 artifact なのに、一方の producer だけ timestamp 精度の retention を使っていた。timezone を JST へ統一しても、cutoff の粒度が producer 間で非対称なままだった。
- **対策**: `statsDayCutoffKey()` を stats core の共有 helper にし、完全再構築と増分 prune の両方を同じ JST 日付 key へ接続した。cutoff 日の午前と午後を保持し、前日だけを除外する回帰テストと、clock 進行後の完全・増分一致テストを追加した。
- **教訓**: 日単位 bucket の retention は日付 key で切り、時刻精度の差分を持ち込まない。timezone、bucket、cutoff、producer 間 parity を同じ helper と境界 fixture で固定する。

### LL-310: archive migration は内容不変の月の generatedAt を更新しない
- **事象**: Tech News noise cleanup の migration が全 archive 月を `index.generatedAt` で再構築し、記事、tag、件数が変わらない過去16か月にも timestamp-only diff を作った。
- **根本原因**: migration が月次 payload の実内容差を確認せず、全月へ同じ reference clock を設定していた。月次 archive の timestamp-only churn を避ける publish contract が migration path に反映されていなかった。
- **対策**: `generatedAt` を除いた既存 payload と再構築 payload を deep comparisonし、内容不変なら既存 clock、entry、count、month、追加 field のいずれかが変わる場合だけ reference clock を採用する。内容不変と内容変更の両方を unit test に固定し、不要な16か月の時計を元の値へ戻した。
- **教訓**: data migration の reference clock は全出力へ一律適用しない。artifact roleごとの timestamp contractを共有し、実変更と timestamp-only churn を分けてから write対象を決める。

### LL-315: migrationの中間同期件数と永続成果物の差分を同一視しない
- **事象**: `noise:clean --dry-run`が削除・再分類0件でも`Archive tags synchronized: 1`を表示したため、未反映のdata変更が残っているように見えた。
- **根本原因**: archive migrationの`applyTags()`が一時的に`release` tagを追加し、後段のlive同期がそのtagを除去していた。同期counterは中間状態からの変更を数えるため非0になるが、最終payloadは保存済みJSONと完全一致していた。
- **対策**: apply要否は中間counterだけで判断せず、migrationと同期後に構築したindex、全月archive、statsの最終payloadを保存済みJSONと比較する。今回の最終payload差分は0件だったため、不要なapplyを行わなかった。
- **教訓**: 複数段のmigration reportは処理量と永続差分を区別する。中間同期件数が非0でも、最終serialized payloadが同一ならartifactはidempotentであり、書き込み要否は最終payload比較で決める。

### LL-337: baseline JSONの存在確認とpayload検証をtruthinessで兼用しない
- **事象**: archive index baselineを`unknown`としてparseした後、truthyな場合だけassertionを通す実装がWorker typecheckで`unknown`を残した。加えて、fileが存在してもpayloadが`null`、`false`、`0`ならvalidationを通らず欠落扱いになるruntime経路があった。
- **根本原因**: fileの不在とJSON payloadのtruthinessを同じ`if (value)`で判定した。conditional block内のassertionは外側の変数を安全な型へ確定せず、falsyな不正JSONもfail-closedにならなかった。
- **対策**: file不在だけを先に判定し、fileが存在する場合はparse結果がfalsyでも必ず`assertArchiveIndexBaseline()`へ渡してからtyped valueを返す専用helperへ集約した。`null`、`false`、`0`を拒否する回帰testを追加した。
- **教訓**: repository baselineのvalidatorは「fileが無い」と「file内の値がfalsy」を分離する。存在するartifactは値のtruthinessに関係なくschema検証し、validationと型確定を同じhelperのreturn境界へ集約する。

### LL-372: artifact migrationは最終sidecarから派生health telemetryも再計算する
- **事象**: taxonomy migrationでlive entryと本文sidecarを安全に削除した後、`health.bodyRetentionEligible`は1479のまま、最終indexからの再計算は1475だった。初期修正で保持対象数からbodies件数を引いてbacklogを219としたが、Queue契約の`needsBody()`で再計算すると保存値208が正しかった。
- **根本原因**: `clean-source-noise`は`data/bodies.json`をfinal live IDへreconcileし、`bodiesTotal`だけをhealthへ同期していた。さらにbody retention対象とbody Queue対象を同一視したが、要約fallback中のentryは保持対象でも本文生成には未適格である。
- **対策**: final indexから`bodyRetentionEligible`を再計算し、backlogとETAはPublisherと同じ`needsBody()`とreconcile済みbody ID集合から導出する。data schema gateも同じQueue contractで保存telemetryとの一致を検証する。
- **教訓**: multi-artifact migrationは主artifactとsidecarだけを整合させて完了にしない。派生telemetryもfinal集合から再計算する一方、coverage集合とQueue eligibility集合を単純な差分で同一視せず、生成器の実選択helperを再利用する。

### LL-377: Archiveのraw保存行と閲覧可能記事を同じ件数labelで表さない
- **事象**: `data/archive/_index.json`は6,777行を保持していたが、Web Archiveは`isPublishableEntry`を通る2,277件だけを表示し、Heroと月カードを単に`entries`と表記していた。差分4,500件はlive収録時点を残すsummary-free hot行で、監査時点では996件だけがlive indexにも残っていた。
- **根本原因**: archive artifactの保持・統計母集団と、読者が月別ページで閲覧できるsummary-ready warm/cold母集団を同じ`ARCHIVE_TOTAL_ENTRIES`へ潰していた。数値自体は各用途で正しくても、labelとmetrics APIが母集団を示さないため履歴欠落に見えた。
- **対策**: `ARCHIVE_STORED_ENTRIES`と`ARCHIVE_BROWSABLE_ENTRIES`を分離し、Archive Hero、月カード、月詳細、All-time、metrics APIへ同じ意味を伝播する。hotは現在もliveにあるとは断定せず、live収録時点の統計用snapshotで月別記事一覧には出ないことをJA/ENで明示する。カテゴリ/source rankingもbrowsable母集団と明記する。
- **教訓**: retention artifactでは「保存されている行」「現在の画面で閲覧できる記事」「現在もliveにある記事」を同一視しない。dashboard metricは値だけでなく母集団、保持時点、addressability、表示場所を同じhelperから導出し、raw/stored/browsableを別のmachine-readable scopeで検証する。

### LL-382: Archive dedupeは月内だけでなく全月をflattenしてから再bucketする
- **事象**: 6,777 archive行に6,742 unique IDしかなく、同一canonical記事がpublishedAt補正前後の2〜3月へ残っていた。月別mergeは各file内でしか重複排除せず、旧月copyを削除できなかった。
- **根本原因**: archive writerがincoming entryの最終月だけを更新し、同じcanonical URLが以前属していた月をglobalにreconcileしていなかった。月ごとのdedupe gateは全て通るため、All-time・月別・statsが37行分重複加算された。
- **対策**: shared archive coreで全月entryをflattenし、canonical winnerを1件選び、その最終publishedAt月へ再bucketする。winner選定では明示された公開日を`publishedAt === collectedAt`のcollection fallbackより優先する。Node Publisher、hotを含むlocal builder、transaction migrationが同じhelperを使い、global merge後にlive tagsを再同期する。data schemaはcross-month canonical uniquenessをfail-closedに検証し、既存artifactを6,740 unique行へ修復する。
- **教訓**: bucket keyが後から補正され得るartifactでは、bucket内mergeだけではstale copyを除去できない。全bucketを同じimmutable snapshotから読み、timestampのprovenanceを比較してglobal winnerを決めてからbucketを再構築し、tag同期・index・statsもその最終集合から生成する。

### LL-411: 本文 retention は boolean gate だけでは無限に増える。実バイト予算の別レイヤーを priority tier で決定論的に enforcement する
- **事象**: scheduled Publisher run が `data/bodies.json` 10,127,308 bytes で `tests/data-schema.test.ts` の 10MB hard ceiling を超えて失敗した。既に main の committed artifact も 9,942,329 bytes / 1,436 件で、次の1回のrunで確実に超過する予測可能な故障だった。
- **根本原因**: `isBodyRetentionEligible()` (LL-115) は `evergreen === true` または `importance >= 2` の entry を **age を一切見ずに永久に retention 対象**とする boolean gate であり、importance==1 の entry だけが「直近 `BODY_RETENTION_DAYS` 日」で足切りされる。実データでは importance==2 (非 evergreen) が 912/1,436 件 (63%、6.19MB) を占め、live index に残り続ける限り (categoryの半減期次第で数ヶ月) 際限なく蓄積する。retention gate は「この entry は body を持ってよいか」の判定であり、「payload 全体の総 byte 数」という概念を一切持たない。加えて body Queue の enqueue 候補選定 (`selectBodyJobBatch`/`needsBody`) も同じ boolean gate だけを見ており、budget で prune された entry を次 run で無限に再生成→再 prune するwasteループ、および Web 側の「queued (生成待ち)」表示が never resolve する false promise の温床になり得た。
- **対策**: retention boolean gate (`isBodyRetentionEligible`) とは**別レイヤー**として `worker/src/bodies-budget.ts` を新設した。`bodyBudgetPriorityRank()` は evergreen (rank 0、優先度最上位=最後まで残す) → importance>=3 (rank 1) → importance==2 (rank 2) → importance==1 (rank 3、最優先で prune) の優先順位を定義し、`bodyBudgetPruneOrder()` は同 tier 内を古い順 (publishedAt、無ければ collectedAt にフォールバック)、同時刻は id 昇順で決定論的にタイブレークする完全な prune 順序を返す (evergreen も含む全 tier — 「最後まで残す」の意味は次の follow-up 参照)。`serializedByteLength()` は `TextEncoder` で実 JSON (envelope・改行・multibyte UTF-8 込み) を正確に計測し、`enforceBodiesBudget()` はこの決定論的順序に対して **exact な minimal-removal 二分探索** (概算をせず、都度 `serializeBodies()` の実出力を測る) で target 以下になるまで prune する。target は既存の 10MB hard ceiling (`tests/data-schema.test.ts`、変更しない) より十分小さい `DEFAULT_BODY_BUDGET_TARGET_BYTES = 9,000,000` とし、hard ceiling までの 1,000,000 bytes (実測の1回あたり成長量 ~185,000 bytes の何倍もの余裕) を安全マージンにした。Publisher runtime (`worker/src/index.ts` の `runBodyPipeline`、merge 直後・commit 直前に enforcement) と migration (`scripts/clean-source-noise.mjs`) は同じ `enforceBodiesBudget()` を呼び、health へ `bodyBudgetTargetBytes` / `bodyBudgetBytes` / `bodyBudgetPruned` / `bodyBudgetEvictedIds` を追加した。budget で prune された id は次 run の health から読み戻し (`bodyMergePendingIds` と同じ one-hop lookback パターン)、`selectBodyPipelineJobs()` の新しい `opts.excludeBudgetEvictedIds` (既存呼び出しには影響しない optional field) で候補選定から除外し、waste ループと Web の false "queued" promise を防ぐ。実データで migration (`--dry-run` → `--apply`) を実行し、evergreen/importance>=2 は 1 件も prune されず importance==1 (直近) の最古 131 件だけが prune されたこと、live entries の ID・URL・summary は 1,822 件全て無変更であること、prune された entry は依然として live index に残り要約と原文リンクが表示されること、2 回目の `--apply` が no-op (idempotent) であることを確認した。
- **教訓**: 「retention の boolean gate」と「total payload の byte budget」は別々の概念であり、boolean gate だけでは importance>=2 のように**age を見ない tier**が際限なく蓄積し得る。同じ boolean gate の下に priority tier を持つデータでは、budget enforcement は tier + recency の完全な決定論的順序を定義し、近似ではなく実 serialize 結果を都度測って minimal removal を計算する。budget で prune された entry を次回また候補にすると、生成→即時 prune の waste ループと「もうすぐ生成されます」という UI の false promise が生まれるため、prune 結果を次 run の候補選定から除外する one-hop lookback を実装する。hard ceiling (安全網、10MB) と producer target (実際に強制する値、9MB) は別の値にし、target の方だけを厳しくする。migration script と runtime の両方が同じ enforcement 関数を呼ぶことで、boolean gate だけを共有していた過去の実装 (`worker/src/body-queue.ts` の retention helper) と同じ「単一 helper を共有する」原則を budget にも適用する。
- **follow-up (独立レビューで発覚した cross-run state loss バグ)**: 初版の実装は `health.bodyBudgetEvictedIds` へ **その run が新規に prune した id だけ** (`budget.prunedIds`) を書いていた。run1 で id X が prune → `bodyBudgetEvictedIds=[X]`。run2 は `previousBudgetEvictedIds=[X]` を読んで X を候補から除外するため、この run では X に対して何も merge/prune が起きず (X は既に payload から欠落済み) `budget.prunedIds=[]` となり、`bodyBudgetEvictedIds=[]` (空) を書いてしまっていた。run3 は空の list を読んで X を再び候補化 → 再生成 → merge → 即座に再 prune、という**1 run おきの無限 waste ループ**が再発していた ("記録した対象を除外" の実装が「この run の新規イベントだけを記録する」設計になっていたため、除外され続けている間に自分自身の記録を消してしまう典型的な state-loss バグ)。**対策**: `worker/src/bodies-budget.ts` に `carryForwardBudgetEvictedIds(previousIds, entries, bodiesPresent, newlyPrunedIds)` を新設し、前回の evicted id を「(a) 現在も live・retention-eligible、(b) 依然として body 無し、(c) 依然として最低優先度 tier (rank 3、importance==1 非 evergreen)」の 3 条件でフィルタしてから今回の新規 prune と union し、決定論的に `.sort()` した配列を返す。evergreen や importance>=2 へ**昇格**した id は自動的にこのフィルタで解放され再検討対象に戻る (registry/reclassification の変更で復旧できる、という要件を満たす)。`runBodyPipeline` は成功パスだけでなく **disabled / missing-binding / error の全パス**でこの carry-forward を通す (`existingBodiesPresentForFallback` を try ブロックの外で事前計算し、disabled クロージャからも参照できるようにした) — 一時的な mode 切り替え (Queue binding が瞬間的に無い等) でも記憶を失わないようにするため。`scripts/clean-source-noise.mjs` migration も同じ `carryForwardBudgetEvictedIds()` を呼ぶよう統一した。恣意的な 500 件 cap も撤去した (真の集合サイズは retention-eligible かつ body 無しの母集団で自然に有界であり、cap 自体が「まだ正当に除外されているべき id」を落として同じ waste loop を再導入するリスクがあったため)。3 run 分の regression test (`tests/worker-body-pipeline.test.ts`) で run1 prune → run2 は新規 prune 0 件でも telemetry に持ち越し → run3 でも re-enqueue されないことを固定し、disabled/missing-binding mode での持ち越しと、stale (no longer live) / promoted (evergreen・importance 昇格) id の除去も別テストで固定した。
- **教訓 (follow-up)**: 「前回 evict した id を記録して次回除外する」ような cross-run な状態は、**「その run が新たに検出したイベントだけ」を書き込むと、除外され続けている間に自分自身の記録を静かに消す**バグを生みやすい。正しい設計は「前回の記録を today の視点でフィルタ (stale 除去・昇格解放) してから、新規イベントと union して書き戻す」persistent carry-forward であり、これは disabled/error などの一時的なモード遷移でも同じ規則で維持しなければならない (でなければ transient failure が silent な記憶喪失を引き起こす)。恣意的な件数 cap は、対象集合が構造的に有界なら不要であり、有界性の根拠 (今回は「retention-eligible かつ body 無しの母集団」) を明示した上で cap を撤去する方が、cap 自体が再発防止機構を壊すリスクを避けられる。同種の「前回状態を1回だけ記録する」機構 (`bodyMergePendingIds` など) を新設・変更する際は、同じ cross-run persistence の観点で見直す。
- **follow-up 2 (独立レビューで発覚した evergreen 無制限バグ)**: round 2 までの実装は evergreen を `bodyBudgetPruneOrder()` の候補から完全に除外し、`enforceBodiesBudget()` は「evergreen だけで target を超える場合は変更せず、実バイト数をそのまま報告する (best effort)」を正式に許容していた。R-012/R-022 は evergreen の addressability と優先度を要求するが、budget を無期限に超過し続けてよいとは要求していない。evergreen コーパスが (収集ソース追加等で) 育ち続ければ、この「root fix」自体がいずれ元の Publisher hard-ceiling 故障を再現する — 「別レイヤーの byte budget を作った」という対策が、最終的に無制限になり得るのでは意味がない。**対策**: `bodyBudgetPruneOrder()` から evergreen の除外フィルタを削除し、候補プールに含めた。比較関数は `rank` の**降順**でソートするため、rank 0 (evergreen、最も小さい数値) は追加のロジックなしで自然に配列の**最後**に並ぶ (=最後に prune される)。`enforceBodiesBudget()` の「evergreen しか無く prune 対象が空」という早期 return 分岐は、evergreen が候補プールに含まれるようになったことで到達不能なコードになったため削除した — 存在する全ての id は必ず `orphanIds` か `known` のどちらかに入り、`bodyBudgetPruneOrder()` はもう `known` から何も取り除かないため、`pruneOrder.length` は常に `presentIds.length` と一致する (0 件チェックは既に上流で行っている)。二分探索のロジック自体は変更していないが、これにより「record が 1 件でも存在する限り `bytes <= targetBytes` を保証する」という不変条件が正しく成立するようになった (全 id を含む envelope のみの JSON はどんな現実的な正の target よりも小さいため、探索の上限は常に有効)。「保護」の意味を「絶対に prune しない」から「最後に prune される」へ全 docstring・R-012・README で明記し直した。**同時に発覚した二次的な問題**: round 2 の `carryForwardBudgetEvictedIds()` は「現在の rank が固定値 3 でなければ解放する」という判定だったが、evergreen が prunable tier になった以上これは誤りだった — evergreen として evict された id は rank が常に 0 (`!== 3`) なので、この固定判定だと**毎回無条件に解放されてしまい**、evergreen tier に対して全く同じ waste loop を再導入してしまう。**対策**: 判定を「現在 real body を持つ entry の中で最も悪い (数値が最大の) rank」= `worstSurvivingRank` を動的に計算し、除外対象 id の現在の rank が `worstSurvivingRank` より**厳密に良い (数値が小さい)** 場合にのみ解放するよう変更した。これは「今回の budget が実際にどこまで妥協を許しているか」という観測済みの事実を基準にするため、evergreen-eviction (worstSurvivingRank=0 のとき、rank 0 の evergreen-evicted id は `0 < 0` が成立しないため解放されない)、importance 1→2/3 昇格 (現在生き残っている中で最悪の tier より rank が良くなれば正しく解放される)、tie (worst survivor と同じ rank なら保守的に除外継続) の全シナリオを、id ごとの履歴的な rank 記録を持たずに正しく一般化する。既存の promotion-recovery テストは空の `bodiesPresent` を使っていたため (`worstSurvivingRank=-1` となり、いかなる rank でも解放条件 `rank < -1` を満たせず壊れていた) 現実的な survivor context を持つよう書き直し、evergreen-only-survives での非解放と rank tie での非解放を検証する新規テストを追加した。`tests/worker-bodies-budget.test.ts` の「evergreen だけで target を超える場合は変更せず」テストは削除し、代わりに evergreen が必要最小限だけ (最古から) last-resort として prune されることを証明する新規テストへ置き換えた。`tests/data-schema.test.ts` の persistence-contract テストも固定 rank 3 チェックから、実データ (`data/index.json` + `data/bodies.json`) から `worstSurvivingRank` を再計算して照合する検証へ更新した。実データでは evergreen コーパスが現状 ~1.2MB (target 9MB に対し十分小さい) のため、この回の migration re-run は no-op であることを確認した (idempotent, zero content diff)。
- **教訓 (follow-up 2)**: 「優先度が最も高い tier は絶対に prune しない」という設計は、その tier 自体が無制限に成長し得る場合、budget enforcement 全体を無意味にする。優先度の高低は「どの順で prune するか」を決めるだけであり、「prune され得るか」を決めるものではない — 最上位 tier も含めた**全 tier が候補プールに入り、単に prune 順序の末尾に位置する**ように設計すれば、"prune 不可能な例外" を一切作らずに budget 保証を無条件にできる。降順ソートで最上位 tier を自然に末尾へ送るような比較関数の設計は、特別扱いの除外ロジックより単純かつ正しい。cross-run な「除外済み id を解放してよいか」の判定を、**固定の閾値 rank** で行うと、prunable な tier が増えるたびに (今回は evergreen) 同じ waste loop バグを別の tier で再導入する。正しい一般化は、判定基準そのものを「今 observe できる事実」(=現在生き残っている中の最悪 rank) に置き換えることであり、これは新しい tier が prunable になっても自動的に正しく振る舞う。「protected」「保護」という言葉を使う設計は、それが「絶対的」なのか「相対的な優先順位」なのかを必ず明記する — 曖昧なままだと、後から別の tier を prunable にした際に同種のバグを繰り返しやすい。
- **follow-up 2 の独立レビュー指摘 (non-blocking、修正済み)**: 上記 fix のロジック自体に blocking issue は無かったが、独立レビューで 2 点の残存 stale comment を発見した — `worker/src/index.ts` の `enforceBodiesBudget()` 呼び出し直前のコメントと `scripts/clean-source-noise.mjs` の同等コメントが、`.github/copilot-instructions.md`/README/CHANGELOG の更新から漏れて "Evergreen entries are never pruned" / "Evergreen is protected absolutely" という古い文言のまま残っていた (コード本体のロジックは既に正しく修正済みだったが、コメントだけが古い設計を主張していた)。両方を「pruned last、絶対的免除ではない」へ修正した。加えて `enforceBodiesBudget()` の docstring が「record が 1 件でも存在すれば必ず target 以下を保証する」と無条件に書いていたが、target が理論上の最小 JSON envelope サイズ (`{"generatedAt":...,"count":0,"bodies":{}}`、100 byte 未満) より小さい病的な誤設定の場合はこの限りではない (envelope 自体より小さくすることは不可能なため) ことが判明した。本番の `DEFAULT_BODY_BUDGET_TARGET_BYTES` (9,000,000) はこの envelope よりも桁違いに大きいため実運用では発生しないが、docstring にこの理論上の例外を明記し、クラッシュ・無限ループせず全件 prune した実バイト数を返す (best effort) ことを固定するテストを追加した。**追加テスト (統合レベル)**: `tests/worker-body-pipeline.test.ts` (実 `runBodyPipeline()` を通す統合テスト) へ、importance 1 の prune だけでは足りず importance 2 まで prune しても importance 3 / evergreen は手つかずで生き残る tier fallback テストと、evergreen 自体が last-resort として prune される 3-run 分の persistence テスト (round 2 の importance==1 版と対になる、evergreen 版の cross-run waste-loop 回帰テスト) を追加し、純粋関数単体テストだけでなく実 pipeline 経由でも同じ不変条件を固定した。**教訓**: ドキュメント更新は「関連ファイルを更新した」で終わらず、呼び出しサイトのインラインコメントも含めてリポジトリ全体を grep する。「常に保証する」という強い docstring の主張は、理論上の反例 (病的な入力値) が無いかを実際に手計算・実行して確認してから書く。純粋関数の単体テストで不変条件を検証しても、実際の呼び出し経路 (統合テスト) でも同じシナリオ (特に cross-run persistence のような複数呼び出しにまたがる契約) を固定しないと、呼び出し側の配線ミスや副作用の見落としを見逃し得る。
- **LL-412**: 広い feed を狭い taxonomy に収集する source filter では、本文 snippet に偶然含まれる語を、その taxonomy の主題を示す根拠として扱わない。今回の Zenn AI feed は、業務向け Word レポート生成デモの「ローカルのプロジェクトフォルダ」という本文語だけで `local-llm` に採用され、scheduled Publisher のデータ品質 gate を壊した。Local LLM のように題名から明確な主題証拠を要求できる lane は `keywordFilterScope: "title"` にし、**bare な `ローカル` は題名にあっても主題証拠として使わない**。一方、token boundaryにより`gemma`が`DiffusionGemma`へ一致しないことや、VRAM容量がlocal inferenceの明確な実行制約であることを無視してはならない。`DiffusionGemma`、`LLM` / `SLM`、`VRAM`、`ローカルLLM` / `ローカルAI`、`Ollama`、明示model/runtimeを列挙し、actual corpusのkeep fixtureと、RDS/local-PC/Kaggle/bookmarkなど偶発語だけのdrop fixtureを同時に置く。registry policyを変えたらfresh collectだけで終わらせず、shared filterを使う`clean-source-noise`のdry-runでlive/archiveの影響を定量化し、必要なartifact migrationを同じ変更単位でatomicに適用する。生成JSONの手編集で個別例外を作らない。fingerprintを変えるreleaseのdeploy handoffはR-027を弱めず、PR-head Queue consumerを先にdeployして旧consumerをdrainし、merge後に旧harnessのmarker mismatch（またはR-027の代替安全条件）を観測し、明示承認後にbridge/harnessをdeployする。post-mergeのharness deployだけで完了とは扱わない。

### LL-475: 最新N件のRSSと再収集時刻は取りこぼしのない新着履歴ではない
- **事象**: 主要更新RSSは`publishedAt`順の現在のHigh記事を最大100件表示していた。外部利用者が長期間取得しないと101件目以降を再生できず、既存記事が後から要約完了した場合も元記事の古い公開日だけでは「サイトで新たに読めるようになった時刻」を示せなかった。
- **根本原因**: `normalize()`は収集runごとに`collectedAt`を更新し、`publishedAt`は元記事の公開日、`generatedAt`はsnapshotの生成時刻である。いずれも「初めてHigh・要約済み・reader-facingに到達した」というimmutableなevent時刻ではなく、最新100件RSSはそもそも履歴の保持機構ではなかった。
- **対策**: Node Publisherがcaptured main SHAの直前indexを基準点にして、final snapshotで初めて適格となった記事を月別`data/updates`へ同一data-only commitでappendする。再収集・タイトル修正はcanonical source/topicで重複排除し、単調増加cursor、`observedAt`、元記事`sourcePublishedAt`を分離する。RSSは履歴の最新100件投影、無期限再生の正本は月別JSONとmanifestにする。
- **教訓**: 汎用新着追跡は外部サービスの投稿先でなく、イベント同一性、初出時刻、初回基準点、無期限の順序再生を先に定義する。静的siteではquery付きRSS/JSON URLだけで動的なsinceフィルタを実現できないため、月別range indexと保存済みcursorを公開契約にする。

### LL-479: 新規cursor APIは初期値を含むJSON wire型まで明示する
- **事象**: previewの`/updates/index.json`は初期cursorを`"0"`として返したが、利用者側が数値`0`を期待する余地があった。APIは発番後もcursorを文字列にしており、要件の「単調増加」だけではJSONの型が決まらない。
- **根本原因**: Publisherの内部sequenceはsafe integer、公開manifest・月別range・eventのcursorは`String(sequence)`なのに、READMEは保持・再生の順序だけを説明し、文字列型と辞書順比較の危険を明示していなかった。
- **対策**: READMEへ全cursor fieldの10進JSON文字列、初期値`"0"`、`count`だけ数値、文字列保存と`BigInt`等による数値順比較を記載した。空の初回状態、発番後のrangeとevent、built previewのwire型をunit/E2Eで固定する。
- **教訓**: cursor/IDのAPI契約は「単調」だけでなくwire型、初期値、比較方法まで公開し、`"10" < "2"`のような辞書順誤用を防ぐ。未初期化と発番後の両方のfixtureでJSONとしての型を検証する。

### LL-496: shard 全欠落と再シリアライズしたハッシュを移行済みsnapshotの証拠にしない
- **事象**: 4 shardの一部欠落は検出できたが、indexが移行済みを宣言した後に全4件が欠落すると、Web、Publisher、plain Node readerが凍結済み旧本文を正常な現行値として読み得た。WebはJSON importを再シリアライズしてSHA-256を照合したため、実ファイルbytesが変更されても同じJSON値ならindexのdigestと一致し得た。
- **根本原因**: ファイルの有無だけでlegacy/shard modeを決め、同じcommitのindex healthが宣言する保存modeを入力にしていなかった。また、JSONとして等価な内容とGitへcommitする正確なbyte列を同一視した。
- **対策**: 旧modeとshard modeをindex healthへ照合し、shard modeで全件欠落した場合もfail-closedにする。Webはraw importの実bytesをdigest検査し、Publisherとmigration、plain Node reader、CI snapshotも同じmode・全件inventory・digestを検証する。旧sourceは削除せず復旧に必要な明示手順だけで利用する。
- **教訓**: 非原子的な表示側fallbackで保存形式の移行を隠さない。旧fileが残っていても新modeが確定したら新集合の完全性が必須であり、indexが宣言したmode・個数・hashを実bytesで検証する。JSONの再シリアライズは元fileのintegrity proofにならない。

### LL-502: canonical勝者IDの交代前に現行shardの本文・対話を引き継ぐ
- **事象**: `github-copilot`/`github-blog-ai`と`openai-blog`/`openai-news`が同じcanonical URLを交互に収集すると、本文のある旧IDが最終live集合から外れ、新IDは本文・対話なしで公開された。OpenAIの21:30 UTCの実runでも旧shardの4件に有効なJA/EN6発言があるのに新ID側は欠落し、凍結した旧単一sidecarには元IDが無かった。
- **根本原因**: 記事のmergeはcanonical URLを主キーとするが、本文の保持とpruneは記事IDだけで判断した。migrationは旧IDから新IDへ本文だけを`NewBody`として渡し、chatを落としていた。単に旧IDを残しても新IDで本文を読めず、別IDに異なる有効記録があると先着順に片方を捨てる危険がある。
- **対策**: 前回indexと今回のretention対象のcanonical URLからaliasを作り、Queue候補選択より前と最終shard反映時に共通helperで既存body/chat/model/generatedAtを検証して移す。両IDの有効な記録が異なれば例外でpublishを停止し、同内容で片方にだけchatがある場合は検証済みのchatだけを補う。migrationも同じhelperを使い、保持対象外・別URLは従来どおりpruneする。GitHub/OpenAIのfeed交代を2run・双方向で再現し、現行shardの会話を保持する。
- **教訓**: 収集側がURLで同一性を決め保存側がIDで保持するなら、勝者ID変更はstorage migrationを伴う。破壊的pruneより前にimmutableな前回→最終snapshotのaliasを作り、保存済みrecordのprovenanceと衝突を確認する。凍結した旧sourceへのfallbackや再生成を既存本文の引き継ぎとして扱わず、Queue停止・復旧対象外・複数feedの往復を回帰fixtureに含める。
