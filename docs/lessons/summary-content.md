# Lessons: 要約・本文・題名・対話の品質

> 索引と追記の手順は [README.md](README.md)。

### LL-010: 許可モデルでも Copilot endpoint の利用可否を小 batch で確認する
- **事象**: `SUMMARIZE_MODEL=gpt-5.5` で補完 backfill を再実行したところ、Copilot Chat Completions endpoint が `unsupported_api_for_model` を返した。
- **根本原因**: 許可モデルであっても、現在使っている endpoint / アカウントで利用可能とは限らない。
- **対策**: 大量 backfill 前に `SUMMARIZE_MAX_NEW=1` の小 batch でモデルアクセスを smoke test する。`gpt-5.5` が使えない場合は許可モデル内の `claude-opus-4.7` で継続する。
- **教訓**: モデルポリシーと実 endpoint の対応状況は別ゲート。bulk 実行前に 1 件で確認する。

### LL-026: LLM body backfill が特定 URL で詰まっても filler を index に戻さない
- **事象**: 既存記事の `bodyJa` / `bodyEn` backfill 中、Opus 4.7 が一部 URL で長時間応答せず、batch が完了せずに `data/index.json` への反映が遅れた。
- **根本原因**: 長文 body 生成は URL / ソース / 入力内容によって model latency が大きく、retry しても同一 entry で詰まり続けることがある。cache は成功ごとに増えるが、index は batch 完了まで更新されない。
- **対策**: 本文生成は `data/bodies.json` を対象に resume 可能な小 batch で行う。未生成本文は空のまま要約と原文リンクを表示し、`--fill-missing-body` のような deterministic filler を index/cache へ書く旧経路は拒否する。
- **教訓**: 本文未生成は許容状態であり、偽本文で埋めない。要約の publish gate と本文 sidecar の coverage を分離し、長文生成の失敗で summary-first UI を止めない。

### LL-061: 空欄 0 件でも deterministic fallback backlog は品質 debt として可視化する
- **事象**: `data/index.json` の `summaryJa` / `summaryEn` / `bodyJa` / `bodyEn` は全件非空だったが、実測で 484 件が `「このエントリは ... AI 要約未生成」` 系の deterministic fallback のままだった。従来の `quality-audit` は「空欄なし」だけを見て 0 issues と報告していた。
- **根本原因**: R-013 / LL-028 で「UI 空欄を防ぐ」fallback gate を強化した一方で、「本物の AI 要約に置き換わっているか」を別指標として扱っていなかった。Queue summarizer の backlog / enqueue candidates / KV lookup cap も `/status` から見えず、運用上の詰まりを検知しづらかった。
- **対策**: `quality-audit` に deterministic fallback 件数・比率を追加し、10% 以上または 50 件以上で warning、70% 以上で critical とする。Worker health / `/status` / `/metrics.json` に `fallbackTotal`、`fallbackPercent`、`kvLookupCap`、`kvLookupCount`、`queueMode`、`queueCap`、`enqueueCandidates` を出す。
- **教訓**: 多言語 summary/body の品質ゲートは「非空」と「real AI enrichment」を分ける。fallback は UX safety net であって完了状態ではない。Queue / KV cap を持つ非同期 enrichment は backlog 指標を最初から UI と監査に出す。

### LL-074: Pending AI summaries must not occupy decision-critical slots
- **Incident**: Persona UX audit found Home Featured / Top-3 and article detail using deterministic fallback text such as pending AI summary as the most prominent decision content.
- **Root cause**: Data quality gates guaranteed non-empty summaries, but UI ranking treated deterministic fallback as equivalent to real AI enrichment. Status also showed collection health without an explicit summary backlog count.
- **Mitigation**: Shared fallback detection is used by Featured / Top-3 / article detail / metrics. Decision-critical slots prefer real summaries, article detail shows a pending state instead of boilerplate body, and Status exposes summary backlog metrics.
- **Lesson**: Non-empty content is not the same as trustworthy content. Ranking, share UI, and health dashboards must treat deterministic fallback as pending work, not as completed enrichment.

### LL-090: Featured/Top を低シグナル release が独占する (importance 過大付与 + 単純な最新 imp3 選択)
- **事象**: ユーザーから「最近 Zed の記事しか上がっていない」と指摘。実データを確認すると収集は健全 (直近24hで36ソース・402件、Zed は10件のみ) で Timeline 本体 (publishedAt 降順) も多様だったが、トップの **Featured (注目ヒーロー) カードが Zed の `nightly:` ビルドを表示**し続けていた。
- **根本原因**: 2 段の不具合の合わせ技。(a) `harness/pipeline/normalize.ts` の `scoreImportance` が release/changelog ソースで `v1.`/`v2.`/`v3.` を含むと importance 3 を付与するため、Zed の `-pre` (プレリリース)・`nightly:`・`collab-staging:`/`collab-production:`・`extension-cli:`・`glsl-vX:` など **CI/プレリリース系タイトルが17件も imp3** になっていた (Ollama の `-rc` も4件)。(b) `web/src/lib/data.ts` の `featured()` が「配列順 (publishedAt 降順) で最初の imp3 非fallback」をそのまま選ぶため、**頻繁に publish する Zed が最新 imp3 を取り続けて注目枠を独占**。Top-3 はソース重複排除があり多少耐性があったが、低シグナル除外はしていなかった。
- **対策**: (1) **web 層を堅牢化 (LL-083 流: 保存データに依存しない)**。`isLowSignalRelease()` を `data.ts` に追加し、`featured()` と Top-3 の `rankedPool` から除外。`featured()` は「実アナウンス/blog (imp3 非release) → 安定版 release → imp2 …」の優先順にして、単純な最新 imp3 選択をやめた。判定はタイトルから行うので、収集側が未修正でも Featured/Top はすぐ正しくなる (Cloudflare Pages 反映だけで効く)。(2) **収集側の是正**。`scoreImportance` で低シグナル release を imp2 に上限化し、将来の付与を正す (ただし完全反映は Worker 再デプロイが必要、R-008/LL-073)。(3) 検出は **whack-a-mole を避ける汎用ルール**: `nightly|canary|snapshot|collab-(staging|production)`、`[-_.](pre|preview|rc|alpha|beta)\d*`、そして **末尾が PR 番号 `(#\d+)` の per-commit CI 項目**。安定版 (`Zed Editor Releases v1.6.3`, `Cline Releases v3.89.2`, `Continue.dev ... -vscode`) は誤除外しないことを 16 ケースのユニットテストと e2e (Featured/Top に低シグナルが出ない) で固定。
- **教訓**: 「特定ソースばかり出る」症状は、まず **収集の偏り** と **表示/ランキングの選択ロジック** を分けて切り分ける (LL-083 と同型: 多くは表示側)。release feed は per-commit/nightly/pre を高頻度に出すので、importance 付与で stable と低シグナルを必ず区別する。ヒーロー/Top のような目立つ単一スロットは「最新の高 importance を1件」だと高頻度ソースが独占するため、ソース多様性か種別 (announcement 優先) を選択条件に入れる。検出ルールはソース固有タグの列挙 (whack-a-mole) でなく、`(#\d+)` 末尾のような構造的シグナルで汎用化する。検出 (web) と予防 (collector の score) を両方そろえ、片方 (collector) が未デプロイでも UI が壊れない多層防御にする。

### LL-101: 「新着が追加されない」の主因は publishable-only 表示ゲート (収集済みの38%を非表示) — listable + クロス言語フォールバックで解消
- **事象**: ユーザーから「新しい記事が一向に追加されない」と報告。本番トップの Timeline は TODAY 2件 / YESTERDAY 1件 / Jun17 3件 しか表示せず、収集が止まったように見えた。実際は収集は完全に正常 (origin/main は毎時更新、直近24hで553件収集、`sourcesOk=14/14`、生データの publishedAt は Jun19=46 / Jun18=57 / Jun17=81 件)。
- **根本原因**: サイト全体が `ALL_ENTRIES = RAW_ENTRIES.filter(isPublishableEntry)` (実 AI 要約済みのみ) でフィルタしており、**AI 要約待ちのエントリ (本番 628件 / 38%) を完全非表示**にしていた。要約キューの drain (≈30/h) が intake に追いつかず backlog が増加 (LL-087 時 456件→628件)、しかも新着ほど要約待ちなので recent days が 1-3件に潰れていた。さらに pending には 2 種あった: **Type 1** (英語ソースで `summaryEn` は実在するが `summaryJa` が boilerplate=`このエントリは…`) と **真の pending** (どの言語にも実要約なし)。Type 1 は本来「英語要約を JA ビューに原文フォールバック表示」すべきだが、`summaryForLang("ja")` が boilerplate を valid とみなして返し、`summaryForLangWithFallback` のクロス言語フォールバックが発火しなかった。これが「収集済みなのに見えない」の核心 (LL-074/083/087 と同系統、最悪化)。
- **対策 (表示=Cloudflare Pages のみ・即反映)**: (1) `isListableEntry`(publishable **または** 実タイトルを持つ pending) を導入し `ALL_ENTRIES` をこれに変更 → Timeline/カテゴリ/タグに新着が即表示。(2) `summaryForLang` を `isSummaryNoise`(空/boilerplate/タイトルecho) + synthetic 拒否に修正し、`summaryForLangWithFallback` を両言語とも `summaryForLang` 経由のクロス言語フォールバックに変更 → **Type 1 は JA ビューで実英語要約を「原文EN」バッジ付きで表示**、真の pending だけ「AI要約 生成中」状態。分類 (`isPublishableEntry`) は raw フィールド参照なので不変。(3) Featured/Top-3 は既存の `!isDeterministicFallbackEntry` 自己フィルタで publishable 維持、RSS/JSON feed は `PUBLISHABLE_ENTRIES` に限定、**Knowledge レーンは publishable-only 維持** (curated・カード均一高さ LL-096・要約品質重視)。(4) 詳細ページは `summaryAbsent`(全言語で実要約なし) と `bodyIsFallback`(本文未生成) を分離し、Type 1 で英語要約 TL;DR を出しつつ boilerplate 本文は出さない。(5) `metrics.liveEntries` は publishable 据え置き (`allTimeEntries >= liveEntries` 不変条件維持)、recency 系カウントは listed ベースで実態反映。
- **対策 (スループット=要承認 Worker deploy・R-008/LL-073)**: 要約キュー (`selectSummaryJobBatch`) を evergreen 優先 (LL-098) の次に **recent 優先** (cap の半分を最新 publishedAt に予約) + 残りを round-robin (LL-076 公平性維持) に変更 → 新着が 1-2 cron で実要約化。`KV_LOOKUP_CAP` 40→80 (subrequest-bound、後に LL-152 で 40 へ戻した)、`ENQUEUE_MAX_NEW` 30→35 (KV write 840+α/day < 1000 LL-043)。
- **教訓**: 「収集された」と「表示される」は別。automated publisher が継続更新する artifact で「新着が出ない」症状は、まず **収集実態 (origin/main の毎時 commit・collectedAt 直近24h・publishedAt 分布) と表示フィルタを分けて切り分ける** (LL-083/087 と同型・多くは表示側)。`filter(isPublishableEntry)` のような品質ゲートを**サイト全体の表示母集団**に掛けると、非同期 enrichment の backlog がそのまま「新着の不可視化」に直結する。pending を隠すのではなく、(a) 実タイトルがあれば listable にして出す、(b) 片言語だけ要約済みなら他言語へクロスフォールバック表示 (原文バッジ付き)、(c) どの言語にも無いときだけ明示的な「生成中」状態、を多層で用意する。boilerplate を valid 要約として返す helper があるとフォールバックが死ぬので、表示 helper は noise を必ず空に潰す。ローカル checkout が automated data で数日遅れると鮮度依存 e2e (TickerBar LL-082) が誤検知するので、検証は `git checkout origin/main -- data/` で fresh data を入れてから行う。

### LL-112: CI サイズ超過と「AI 要約が出ない」体感は同じ filler body が根源 — summary-first で両方解消
- **事象**: ユーザーから「GitHub Actions がずっと Failed」「記事の AI 要約が一向に出てこない」と 2 つの不満。調査すると (a) CI の `unit` job が `data artifact サイズ予算`(`tests/data-schema.test.ts`)で `data/index.json` = 8.12MB > 8MB により毎時 Worker push のたび red、(b) 要約自体は**実は 100% 本物**(全 1726 件で `summaryJa` pending 0 件、本番 `/metrics.json` も `fallbackPercent:0`/`summaryQueueBacklog:0`)だった。LL-101〜108 の修正は成功していた。
- **根本原因**: 両問題の根源は同一の**決定論的 filler body**。LL-106 で要約のみ生成に切替えた後も、collector の `applyDeterministicContentFallback` が空 body を filler (`...は ... 領域の更新です` / `completed from the existing summary and collection metadata`) で埋め続けていた。この filler が: (1) index.json の **43%(1.67MB)** を占めサイズ予算を超過、(2) 記事詳細で実要約の下に「**※ 本文は近日中に AI が生成して差し替わります**」と表示し続ける(本文 AI 生成は廃止済みなので**永遠に果たされない約束**)、(3) `isDeterministicFallbackEntry` が body needle を見ていたため**実要約を持つ 746 件(43%、最近の記事はほぼ全部)を非 publishable 化**し Featured/Top/feed から除外していた。ユーザーは「カードに要約は出るが、記事を開くと永遠に生成中」「最新が目立つ枠に出ない」を「AI が動いてない」と認識していた。LL-107 で worker 側の判定 (`needsGeneratedContent`/`hasRealCacheEntry`) は要約のみに直したが、**web の `isDeterministicFallbackEntry` と collector の body 生成、記事詳細の本文約束が body 前提のまま残っていた**(横展開漏れ)。
- **対策 (summary-first / ユーザー承認のうえ採用)**: (1) **collector**: `applyDeterministicContentFallback` の body filler 生成を停止 (`buildFallbackBody` 削除、body は空のまま)。(2) **web 分類**: `isDeterministicFallbackEntry` から body needle を除去し**要約のみ**で判定 → 実要約エントリが publishable に。本文表示専用に `hasRealBodyContent` を新設 (実 body のみ true、空/filler は false)。(3) **記事詳細**: 偽の「近日中に生成」を廃止。実 body があれば従来どおり prose 表示、無ければ要約を主役にし「AI 要約ダイジェスト + 元記事で全文を読む」リンクを出す。(4) **data 一次修復**: `scripts/strip-filler-body.mjs` (`npm run body:strip-filler`) で既存 index の filler body 746 件を空化 (8.12→6.44MB)。実 AI body 980 件は保持。(5) **metrics**: 全件 publishable 化で `liveEntries` が archive 由来 `allTimeEntries` を超え `allTimeEntries>=liveEntries` (LL-110) を破ったため `allTimeEntries=max(archive, live)` に clamp。(6) **KnowledgeCard**: 全件 publishable で evergreen カードが増え、`min-height` 由来の高さばらつき(tags 有無・タイトル行数)が露呈 → `height:152px` 固定 + title/sum 2 行 min-height で uniform 化 (LL-096 の意図を fixed-height で担保)。(7) **tests**: data-schema の body 必須ゲートを「filler body が残っていない」ゲートに、worker-content-fallback/web-data/e2e を summary-first に更新。R-012/R-013 を「要約必須・本文任意」に改訂。
- **教訓**: (1) ユーザーの「AI 要約が出ない」は要約の有無ではなく、**記事詳細の偽の生成予告**と**目立つ枠からの除外**が体感の正体だった。「データ上は要約 100%」と「ユーザー体感」を分けて、実際に詳細ページを開いて確認する (LL-074 系)。(2) 設計変更 (LL-106: 要約のみ生成) をしたら、その前提に依存する**全箇所**(生成・分類・UI 文言・テスト・ルール)を端から端まで横展開で揃える。1 箇所 (worker 判定) だけ直すと、別箇所 (web 分類・UI 約束・collector 生成) が古い前提のまま残り「対策したのに体感が変わらない」になる (LL-076→102, LL-104→107 と同型の非対称バグ)。(3) **果たせない約束を UI に出さない** (agentic §4.7): 「近日中に生成」のような未来の約束は、その機能を廃止したら即座に撤去する。fallback は安全網であって完了状態ではない。(4) 自動生成物の不変条件 (`allTime>=live`, カード uniform 高さ) は、母集団 (publishable 件数) が変わると露呈する。分類ロジックを変えたら依存する不変条件を再検証する。(5) e2e job は `needs: unit` なので unit が red の間は e2e が走らず、**latent な e2e 失敗 (Knowledge 高さ) が隠れる**。CI を緑に戻すと隠れていた失敗が出るので、unit 修復と同時に e2e 全体を回す。

### LL-118: 要約が「途切れて要約になっていない」真因は AI 未通過の生 snippet 機械切り (snippet-masquerade ゲート回避) — モデル問題ではなかった
- **事象**: ユーザーから「AI 要約が毎回途切れている。要約とはいえないレベルのまとめなのでモデルを変えるなり真剣に取り組んでほしい」と強い指摘。live 1740 件中 **909 件**が文の途中でブツ切れの「要約」だった。当初「モデルの長文生成失敗 (LL-106 系)」を疑ったが誤り。
- **根本原因**: 旧 `placeholderSummary()` (normalize.ts) が RSS の生 snippet を **summaryJa=120字 / summaryEn=200字で機械的に切り詰めて**保存し、JA ソースでは `summaryEn = raw.title` (日本語タイトル) を入れていた。これらは**非空・fallback マーカー無し**なので worker の `needsGeneratedContent()` が「要約完成済み」と誤判定 → AI 要約キューに一度も乗らず → 永久に途切れ snippet のまま固定。つまり 909 件は**一度も AI に渡っていない**生 RSS 抜粋で、モデルの生成失敗ではなく**完了判定のゲート回避 (masquerade)** が真因。LL-107 (要約のみ生成への切替) で生成・判定は揃えたが、`placeholderSummary` の「snippet を完成要約として出す」旧挙動が残っていた。
- **対策**: (1) `placeholderSummary` を `snippetContext()` に置換 — 表示用 `summaryJa`/`summaryEn` は**空**にし、生 snippet は新フィールド `contentSnippet` (AI 入力 context 専用・非表示) に温存。空要約は `needsGeneratedContent` が確実に拾う。(2) `summaryEn=title` バグ除去。(3) backfill: 既存 909 件を opus-4.8 (要約のみ・max_tokens 1600・concurrency 8) で再生成 → 完成バイリンガル要約 (JA 平均 104字・終端句点、空 0 件、masquerade 0 件)。(4) prompt は worker `buildSummaryPrompt` が `contentSnippet` を入力に使うよう拡張。
- **教訓**: 「途切れ要約」を見たらモデルを疑う前に**そもそも AI に渡っているか**を確認する。`length===120/200` ちょうど + 終端句読点なし + summaryEn===title は「機械切り snippet が要約のフリ」のシグネチャ。**非空 ≠ 完成** (agentic §4.7) — fallback/placeholder を非空にすると完了判定をすり抜けて永久に enrichment されない。完了判定 (`needsGeneratedContent`) を変えたら placeholder 生成側も「空 or 明示 pending」に揃える (LL-104/107 の生成/判定対称性と同型)。pipeline 修正は worker deploy まで本番の新規 entry に効かない (LL-073) ので、stale worker が再収集で masquerade を再投入しないようデプロイ必須。

### LL-139: body-file architecture 後はローカル harness の summarize も summary-only に揃える。queue/worker だけ直しても orchestrator が全件再処理する
- **事象**: body-file architecture (R-012 / LL-115) へ移行した後も、`harness/pipeline/summarize.ts` のローカル `summarize()` は `bodyJa/bodyEn` 欠落を incomplete とみなし、長文 bilingual body を要求する旧 `buildPrompt` を使い続けていた。結果として body-free index entry が every run で再要約対象になり、LL-106 の reasoning exhaustion 系失敗や高コスト生成をローカル経路だけで再導入し得る状態だった。
- **根本原因**: cloud path (worker prompt / summary queue / completion contract) は summary-only に更新されたが、local orchestrator path の prompt・completion・eligibility が**対称更新されていなかった**。queue/worker だけ直せば全経路が直ると思い込み、同じ summary contract を共有 helper に寄せる横展開が漏れた。
- **対策**: local harness は `worker/src/prompt.ts` の `buildSummaryPrompt` + `parseResponse` を直接再利用し、`SUMMARIZE_MAX_TOKENS` 既定を 1600 に下げる。`needsGeneratedContent` は summary-only (`summaryJa` / `summaryEn` 非空・非 fallback で完了)、`isCompleteSummaryResponse` は `titleJa + summaryJa + summaryEn` のみ必須にする。新規 cache record の `bodyJa/bodyEn` は空文字列で保持し、legacy cache body は読むだけで温存する。
- **教訓**: architecture contract を変えるときは **local path と cloud path の prompt / generation / completion / cache contract を対称化**する。queue/worker だけ summary-only にしても orchestrator が旧 contract のままなら、body-free index を「未完了」と誤判定して全件再処理する。shared prompt/parser を 1 箇所に寄せ、完了判定も同じ contract で揃えること。

### LL-149: 非空 summary に生成途中の junk が混ざると completion gate を通過する
- **事象**: `zed-releases` の英語要約に README 作業メモと release note template が混入したが、非空だったため生成済みとして扱われた。
- **根本原因**: completion 判定が blank と deterministic pending marker だけを見ており、unsafe content と bare title echo を検査していなかった。生成、queue、fallback、web 表示、data schema の判定も分散していた。
- **対策**: root pipeline に shared summary quality contract を追加し、contamination、pending、title echo、bilingual completeness を統一判定する。web は R-005 のため同じ静的 marker を同期し、汚染言語を他言語へ fallback する。
- **教訓**: **非空は生成完了の証拠ではない**。unsafe-content contract は生成完了、queue/cache、publish fallback、表示、artifact gate の全層で共有する。

### LL-164: 品質不合格 cache は再生成対象にするだけでなく read path からも除外する
- **事象**: summary cache の汚染を検出して再生成対象へ追加しても、同じ cache 値を output entry へ適用していたため、認証不在や生成失敗時に有効な既存要約が汚染値で上書きされた。
- **根本原因**: cache 品質判定を scheduling にだけ使い、cache read / apply の可否判定へ共有していなかった。
- **対策**: cache と entry を合成した候補が summary quality contract を満たす場合だけ output に適用する。不合格 cache は entry の現行値を保持したまま再生成対象へ入れ、生成不能時にも汚染を publish しないテストを追加する。
- **教訓**: validation は「後で直す対象の選定」だけでなく「今その値を利用してよいか」の gate にもする。同じ validation 結果を scheduling と read path で対称に使う。

### LL-170: summary 品質 gate は元記事 title を含め、全 cache apply 経路へ対称適用する
- **事象**: model response の title が翻訳されていると、summary が元記事 title の裸 echo でも response 内だけの比較では合格した。また `--force-summary` は contaminated/pending/title-echo cache を index へ強制適用できた。
- **根本原因**: 品質判定の title candidates に original entry context がなく、通常生成と cache apply、force apply が同じ validation contract を共有していなかった。
- **対策**: `hasUsableBilingualSummary` に original `title` / `titleJa` / `titleEn` を追加候補として渡し、通常生成、cache read、force apply の全経路で同じ gate を通す。不合格 cache は title、summary、importance、tags を一切適用しない。
- **教訓**: 生成物の自己整合だけでは source echo を検出できない。validation は元入力を含む end-to-end contract とし、強制オプションでも品質 gate を迂回させない。

### LL-180: 完成した model response でも未エスケープ引用符 1 組で全要約を破棄し得る
- **事象**: summarizer が単一 Qiita URL を 3 回連続で `incomplete summary` とし、global health を 503 にした。実 API は HTTP 200、`finish_reason=stop`、3 つの要約 field を含む 625 文字を返していたが、parser は全 field を空として扱った。
- **根本原因**: model が日本語 title 内の ASCII 引用符 (`"自白"`) を JSON string 内でエスケープせず返し、`JSON.parse` が失敗した。timeout、token 枯渇、認証障害ではなく、完成内容と JSON serialization の境界不一致だった。
- **対策**: summary prompt に string 内の ASCII 引用符を `\"` へ escape し、日本語 title では `「」` を優先する契約を追加した。parser は通常 parse、control character、trailing comma の復旧後に限り、次の構造 delimiter が続かない未エスケープ引用符だけを string 内 quote として限定復旧する。実際に失敗した形を regression test に固定した。
- **教訓**: `incomplete summary` は生成 field の欠落だけでなく serialization failure でも起こる。HTTP status、finish reason、content length、raw structure、parse result を分けて測り、完成内容を単一の JSON typo で全破棄しない。一方で tolerant parser は通常 parse を先に試し、構造 delimiter を根拠にした限定的な復旧に留める。

### LL-271: publishabilityは表示用summary品質contractと同じ判定を使う
- **事象**: raw summaryが非空でpending markerを含まないentryをpublishableと判定しても、表示helperはtitle echo、汚染文、version名だけの文字列をnoiseとして除外するため、publishableなのに表示可能な要約が無いentryが生まれた。
- **根本原因**: `hasGeneratedSummary()`と`isSummaryNoise()`が別々の完成条件を持ち、生成完了の判定と読者へ表示できる品質条件が非対称だった。
- **対策**: publishabilityのsummary判定を`isSummaryNoise()`へ統一し、両言語とも表示不能なentryはlistableなpendingとして扱う。正常な説明文がversion番号で終わる場合を誤除外しないfixtureも追加した。
- **教訓**: 非同期生成contentの完成条件は「非空」ではなく、実際の表示helperが利用可能と判断する品質contractへ揃える。生成、publish、ranking、表示の各層で完成条件を分岐させない。

### LL-278: mixed-script の言語判定は製品名と本文を同じ文字数で比較しない
- **事象**: 日本語の説明文に英語の製品名や API 名が複数含まれると、Latin 文字数が CJK 文字数を上回り、日本語要約を英語として扱っていた。first-clause 抽出も日本語文末の直後に ASCII punctuation が続く場合を不完全な文として落としていた。
- **根本原因**: language classifier が script の生文字数だけを比較し、短い日本語文が長い英語製品名を含む実用文を考慮していなかった。field 名も実言語の保証ではなく、実データには `summaryJa` / `summaryEn` の内容が入れ替わるケースと Hangul contamination があった。
- **対策**: `cjk * 3 >= latin`、または kana を含み `cjk >= latinWords * 2` の場合を日本語優勢と判定する。JA/EN の candidate は field 名で固定せず、両 field を requested language として品質検査し、Hangul を含む summary は利用不能にする。日本語本文に複数の英語製品名を含むケース、英語本文に短い日本語語句を含むケース、field 入れ替わり、Hangul contamination を unit test で固定した。
- **教訓**: mixed-script text の言語判定は単純な code point 数や field 名では決めない。本文の情報密度と製品名の長さが非対称であるため、script 文字数、Latin word run、kana の有無を組み合わせ、実際の内容で言語を確定する。判定変更は publishability、fallback、検索 index、feed の全 consumer で同じ helper を使って検証する。

### LL-284: decision surface は要約待ちを並べ替えるだけでなく候補から除外する
- **事象**: Daily Summary の主要記事は要約済みを先頭へ並べるだけで、候補が少ない日は要約待ち記事まで判断枠へ入った。右 rail の7日件数は表示中一覧基準だが母集団が見えず、Spotlightと通常cardはimportance badgeと理由文で同じ重要度を重複表示していた。記事詳細では別言語titleへのfallbackを属性だけで持ち、読者には見えなかった。
- **根本原因**: enrichment状態をranking順だけで扱い、decision slotのeligibility、集計scope、表示済みsignalの重複、言語provenanceを別々のUI contractとして定義していなかった。
- **対策**: Dailyの主要記事は`isPublishableEntry()`を通るentryだけに限定し、対象日に記事があっても要約済み候補が0件なら専用状態を表示する。右 railは表示中一覧と先頭200件という集計scopeを明記する。badgeで示すimportanceは理由文から除き、記事詳細のtitle fallbackは可視badge、AI説明は言語別の独立生成を明示する。
- **教訓**: 読む判断に使う枠ではpendingを後方へ送るだけでなく候補から除外する。数値は母集団、ranking理由は未表示のsignal、言語fallbackはprovenanceを読者へ明示し、同じ情報をbadgeと文章で二重表示しない。

### LL-292: URL slug の数字列を版番号と断定しない
- **事象**: URL の `gemma-4-12b` と title の `Gemma 4 12B` を照合した punctuation 復元が、モデルサイズを `Gemma 4.12B` へ誤変換した。
- **根本原因**: URL の digit-hyphen sequence を一律に版番号とみなし、title 側も非数字境界だけを確認していたため、単位 suffix の `B` を許容していた。
- **対策**: URL 側で数字列の直後が英字なら復元対象から除外し、title 側も英数字を含まない token 境界へ狭めた。`v4 7` の版番号復元と `Gemma 4 12B` の保持を同じ unit test で固定した。
- **教訓**: URL slug の punctuation 欠落を補う処理は、数字列の存在だけで version と断定しない。単位、モデルサイズ、容量 suffix を除外し、復元する token と保持する token の両側を実例で検証する。

### LL-298: version qualifier の復元は token 全体の一致を要求する
- **事象**: URL の `1.2-rc1` を根拠に qualifier を復元する処理が、title の長い版番号 `1.2.3` の prefix `1.2` に一致し、`1.2-rc1.3` へ破損させ得た。
- **根本原因**: base version の末尾を `\b` だけで判定し、数字と dot の境界も一致として許可していた。
- **対策**: base version の前後を英数字と dot を除く token 境界へ限定し、短い URL version が長い title version を書き換えない回帰テストを追加した。
- **教訓**: URL 由来の version 補完は substring や単語境界でなく version token 全体を照合する。復元対象と、それより長い prefix-mismatch の両方を fixture にする。

### LL-344: 全体Queueの稼働を個別記事の投入済み状態として表示しない
- **事象**: 要約Queue全体のbacklogが1件以上あると、実際にそのrunでenqueueされたかに関係なく、全ての要約待ちカードが`AI summary queued`と表示されていた。
- **根本原因**: artifactが持つaggregateなQueue mode、backlog、ETAを個別記事の状態へ流用した。実enqueueはrunごとの上限とcooldownを持つが、Web artifactには個別entryのenqueue IDが無いため、特定記事の投入済み状態を証明できなかった。
- **対策**: 個別カードは`AI要約 準備待ち`とし、補助文は`全体の要約処理は稼働中`へ分離した。個別ETAと投入済みの断定を除き、全体の進行状況はStatusへのlinkで確認する契約をsource testとE2Eへ固定した。
- **教訓**: aggregate telemetryは個別resourceの状態を証明しない。個別に`queued`や完了時刻を表示するにはentry IDを持つprovenanceが必要であり、無い場合は個別のpending状態と全体pipeline状態を別の文言とsurfaceで示す。

### LL-352: 手動enrichment修復はPublisher最終化へ共有しないと再び蓄積する
- **事象**: 日次監査で`titleEn`欠落が180/1,772件を超え、最新snapshotでは184件中180件を既存`titleen:fill`で安全に補完できた。CLIは以前から存在したが、毎回のNode Publisherは同じ補完を実行していなかった。
- **根本原因**: `summaryEn`生成後の手動migrationと、継続してartifactを作るPublisherの最終化契約が分離していた。手動apply後も新しい日本語community entryが増えるたびに`titleEn`欠落が再蓄積した。
- **対策**: `harness/pipeline/title-en.ts`へsentence-awareな導出とlegacy補正を集約し、手動CLIとPublisherが同じhelperを使うようにした。pending、contaminated、source title echo、導出後にsummaryをbare title echo化する1文要約は補完対象から除外する。
- **教訓**: 繰り返し生成されるartifactの品質修復を手動CLIだけへ置かない。安全なpure変換は生成器の最終artifact境界へ組み込み、CLI、Publisher、品質判定、回帰testを同じcontractへ揃える。

### LL-369: 判断用Tickerは要約待ちを並べ替えるだけでなく候補から除外する
- **事象**: Home Tickerが要約済み記事を先に並べても、枠に余裕があると`要約待ち / PENDING`の記事を後段へ入れ、最も目立つquick-scan面へ未完成状態を露出していた。
- **根本原因**: `selectTickerItems()`がpublishableをsort優先度として扱い、eligibility条件にしていなかった。順序を下げることと判断枠から除外することを同一視していた。
- **対策**: day選択前とTicker rankingの両方で`isPublishableEntry()`を必須条件にし、要約待ちはTimelineだけへ残した。カテゴリとrelease/importance badgeの境界には可視separatorを置き、compact metadataを連結語に見せない。
- **教訓**: Spotlight、Ticker、Daily boardなどのdecision surfaceでは、未完成contentを下位へ送るだけでは不十分である。eligibilityを明示して候補母集団から除外し、低活動時は未完成項目で枠を埋めず、要約済み候補がある最新日へ戻る。

### LL-373: 生成titleは原題の製品名を別製品へ置き換えない
- **事象**: AWS公式原題が`Amazon Quick`を示す2記事で、生成された日本語titleとJA/EN summaryが`Amazon QuickSight`へ置き換わり、同一card内の言語間で製品名が食い違った。公式記事はAmazon Quickをagentic AI workspace、Amazon Quick SightをそのBI dashboard機能として区別していた。
- **根本原因**: promptは製品名保持を要求していたが、生成結果のtitleとsummaryを原題の固有名詞へ照合するdeterministic guardがなかった。非空・要約品質gateは別製品名への置換を検出しない。初回helperはfull live entryを前提にし、summaryを省略するcompact hot archiveで`replace`を呼んでmigrationを停止した。さらに既存bodyだけをmerge前に除去しても、同じrunのKV cacheやlegacy transferから矛盾本文を再投入できた。前回送信済みpending jobの不適合cacheは通常candidate集合に入らず、拒否後に再enqueueされない経路も残った。
- **対策**: AWS MLの原題がAmazon Quickを指しQuick Sightを指さない場合、存在する生成titleとsummary内の`Amazon QuickSight` / `Amazon Quick Sight`だけを原題どおり`Amazon Quick`へ正規化する共通helperをPublisher最終化とmigrationで共有する。本文の先頭段落がAmazon QuickをQuickSightとして導入する場合、既存sidecar、KV cache hit、legacy transferの全入力で拒否し、merge後payloadも再検証する。拒否cacheはmissとしてbody Queueの再生成対象へ戻し、pending lookupで実体のある不適合cacheを確認した場合も即時再enqueueする。単純なpending missは従来どおり通常round-robinへ戻す。full live、compact archive、既存body、incoming body、pending cacheのfixtureと実data gateで再発を止める。
- **教訓**: LLMへ固有名詞保持を指示するだけでは製品名provenanceを保証できない。原題が明示するknown product familyは生成後にdeterministicに照合し、似た旧製品名や関連機能名への置換をpublish前に修復する。title/summaryだけを直して既存bodyを完成扱いに残さず、既存値、cache、migration transfer、最終payloadの全read/write境界へ同じvalidationを対称適用する。priority lookupと通常candidateが別集合の場合、拒否結果がどちらの再enqueue経路へ入るかも明示する。artifact横断helperは型上のfull recordだけを信じず、保存tierが省略できるfieldを実行時に確認してから変換する。

### LL-396: 要約待ちはQueue状態だけでなく判断可能なsource contextを持たせる
- **事象**: Homeの最新TimelineにAI要約待ちの記事が連続し、カードと詳細は「準備待ち」と元記事linkを正直に表示していたが、元記事を開くまで内容を判断できなかった。4 persona監査のDev LeadとAI Researcherが同じ根本原因を報告し、片手操作ではStatusへの回復linkも44x14pxだった。
- **根本原因**: 非同期enrichmentのtruthful stateを表示することと、読者が今読むかを判断できることを同一視していた。`contentSnippet`はAI入力用としてartifactに保持されていたがreader-facing UIへ出さず、aggregate Queueの稼働説明だけを個別cardへ表示していた。
- **対策**: markup除去、HTML entity decode、title echo拒否、長さ制限を行う共通helperでsource excerptを作り、pending card/detailへ「収集元の抜粋・AI要約ではない」とscope/lang属性付きで表示した。個別pendingと全体pipelineを文言で分離し、Status linkを44px以上へ拡張した。
- **教訓**: pending stateは「未完成と明示する」だけでなく、利用可能な一次contextから判断を続けられる必要がある。source excerptはAI summaryへ見せずprovenanceを明示し、title echoやfeed suffixを除去する。aggregate Queue telemetryを個別記事のqueued証拠へ流用せず、個別状態、全体処理、回復導線を別の意味単位にする。

### LL-429: decision slot は source だけでなく同一発表の話題重複を除外する
- **事象**: production相当dataのHomeで、SpotlightとTop 3の4枠中3枠が、AWS、Anthropic、The Vergeという異なるsourceからのClaude Opus 5発表記事だった。Dev LeadとAI Researcherの独立persona監査が同じ根本原因をHighとして報告した。
- **根本原因**: priority選定はentry ID、source、categoryの占有上限だけを持ち、異なるsourceが同じモデル発表を扱う場合のevent identityを比較していなかった。source diversityは満たしても、読者が比較できる話題の幅は増えていなかった。
- **対策**: explicit `clusterId`を優先し、fallbackでは収集元の原題で発表語とversion付きmodel identityが近接するheadlineだけを保守的に同一topicへ正規化する。生成titleの言い換えは採否へ使わず、原題に料金、移行、チュートリアル、分析などの実用・評価intentがある場合もclusterしない。version後のvariantはclosed allowlistへ限定せず、前置詞や発表語までの最大3 tokenをtopic identityへ含め、Pro/Flash Cyber、mini、Coder/VL、Deep Think、model sizeを別話題として保持する。model名が先に来る場合は発表語より後ろが空または一般提供を示す短い語だけの文末型に限定する。発表語が先でもmodel後にnative audio、computer use、coding agent、個別platformでのavailabilityなどが続く場合は機能・提供先の別話題として保持する。SpotlightのID/source/topicを除外してから候補上限を適用し、Top 3内もtopicを重複させず、source/category制約を緩和するfallbackでもtopic制約だけは維持する。実Opus 5の3表現、料金・分析記事、別variant、model機能発表の非cluster、現行dataの4枠topic uniquenessをunit/E2Eへ固定する。
- **教訓**: decision-criticalな複数枠の多様性は、entry、source、categoryだけでは保証できない。同じeventを複数mediaが報じるdashboardでは、high-confidenceなevent identityを独立したselection contractにし、fallbackで再導入しない。汎用token類似だけで過剰clusterせず、明示clusterまたはversion付き発表のように根拠が十分な場合だけ適用する。

### LL-443: promptにsource contextの受け口があってもQueue schemaとcache gateが運ばなければgroundingは成立しない
- **事象**: 公式Cursor changelogのtitle/snippetはインド向け月額₹649のCursor Start planを示していたが、公開summary/bodyはproject initialization機能として生成された。Perplexity Personal ComputerもMac版からWindowsへの展開であるsource contextに対し、新規製品発表としてsummary/bodyが公開された。
- **根本原因**: prompt builderは`contentSnippet`を受け取れる実装だったが、summary/body Queue job schemaがsnippetをpayloadへ含めずconsumerは実質title-onlyで生成していた。completion gateも非空、pending marker、title echo、既知contaminationだけを検査し、公式title/snippetとのmaterial contradictionをcache read/write、Publisher最終化、bodies sidecar mergeで検査していなかった。誤ったsummaryを本文promptのcontextに使ったため、同じ矛盾が長文へ増幅された。
- **対策**: Queue jobへ`contentSnippet`をend-to-endで伝播し、source context不足時は新規生成を行わない。料金plan・対象地域・価格/決済と、既存platformから別platformへの展開という高信頼factだけを対象に、LLM非依存のbounded grounding contractを追加した。consumer書込み、local/remote cache採用、Publisher fallback、body job選定、body cache、sidecar merge、transaction migrationを同じcontractへ接続し、Cursor StartとWindows展開fixtureをpending/source excerptへ戻した。変更前live 1,825件の全量測定ではmaterial conflictはissueの2件だけで、8件のbounded official-source keep sampleはfalse positive 0件だった。
- **教訓**: 「promptへsource欄がある」ことはgroundingの証拠ではない。source evidenceがjob schema、consumer validation、cache provenance、最終artifactまで実際に到達し、生成前と採用時の両方で同じcontractを通る必要がある。一般的な意味矛盾を正規表現で推測せず、公式evidenceから決定論的に取り出せるmaterial factへ範囲を限定し、既存有効summaryを広くpendingへ戻さないfalse-positive corpusを同時に固定する。

### LL-481: 保存済み対話の配役変更は新台本と旧台本のprovenanceを分ける
- **事象**: 記事末尾のソラ/博士の対話をポコとTECHガイドへ改める際、`data/bodies.json`には`a/b`の6発言だけを持つ旧配役の台本が1,030件あり、1件は英語で聞き手へ直接`Sora`と呼びかけていた。AI製品名のSoraに言及する別記事もあるため、名前の一括置換では記事の事実まで壊れる。
- **根本原因**: 保存schemaはspeaker keyだけで生成当時の配役versionを持たない。Webの名前・絵だけを置き換えても、旧台本の呼びかけや博士口調が残り、反対に「旧台本は文面を変えない」と表示しながらrender時に呼称を直すと説明と実装が矛盾する。
- **対策**: 保存JSONと記事本文は不変のまま、Web表示に限りspeaker keyと文頭/文末の明白な旧配役への呼びかけだけを整え、製品名Sora、引用、複合語は保持する。新規生成のWorker/Web personaはポコを疑問役、TECHガイドをサイト独自の回答役へ対称更新する。旧台本と試作イラストの状態は開発文書とdraft PRで管理し、読者向けにはAI対話の用途と根拠だけをJA/ENで簡潔に示す (LL-483)。小さなオリジナルSVG spriteをページ内で1回定義し、両話者で参照してmobileでも人物像を見せ、CSSは全detailで共有する。
- **教訓**: 生成済みcontentに配役versionが無いとき、絵とlabelの変更を「そのキャラクターが元から発言した」と扱わない。新台本のpromptと旧台本の表示provenanceを分け、台本・記事事実を上書きせず、旧名の修正は文脈が明白なvocativeだけに限定する。非公開画像を直接流用せず選ばれたデザインの特徴から独自に描き、試作状態は開発文書へ保持する。繰り返し表示する絵とCSSのstatic build負荷も計測する。

### LL-483: 対話を読む人へ制作過程や素材管理の内情を説明しない
- **事象**: 実PR Previewのポコ対話欄に「選ばれたデザインから描き起こした試作絵」「元画像は非掲載」「旧配役の台本」といった制作・保管の説明を表示し、利用者から「そんな説明はいらない。もっと適切な説明にして」と指摘された。
- **根本原因**: 非公開参照画像の公開権限と旧台本の保全を明記する開発・レビュー上の必要性を、記事の読みどころを知りたい読者への説明と混同した。AI対話の根拠を示す既存文の下へ制作経緯を重ねたため、情報が重複し読む目的から逸れた。
- **対策**: 制作・権利・旧台本の扱いはREADME、LL、draft PRへ保持し、読者向けにはポコと当サイトのTECHガイドが記事の要約と収集情報をもとに読みどころを語るAI生成の対話であることだけをJA/ENの一段で示す。不要になった段落とCSSを削除し、E2Eで両言語の説明と制作過程文言の不在を固定する。
- **教訓**: 透明性は内部の制作履歴を読者へ全部見せることではない。画面の説明は「これは何か、何を根拠に読めるか」へ絞り、素材の権利確認、試作状態、保存済み台本の移行契約は開発文書・PR reviewで管理する。
