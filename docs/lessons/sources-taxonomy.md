# Lessons: 収集元、keyword filter、カテゴリ、Knowledge 適格性

> 索引と追記の手順は [README.md](README.md)。

### LL-014: quality-audit の鮮度は collectedAt 基準にする
- **事象**: release / research / optional source が、最新記事の `publishedAt` だけで stale/error 扱いになり、収集自体は成功している source まで問題に見えた。
- **根本原因**: 監査したい「pipeline が最近その source を収集できたか」と、上流が最近記事を公開したかを同じ freshness 指標で扱っていた。
- **対策**: 鮮度監査は `collectedAt` を主指標にし、`publishedAt` は上流活動の参考値として併記する。`source.type` ごとに threshold を分け、registry にあるが data に未出現の source は情報扱い、data 側にだけ存在する source は warning とする。
- **教訓**: 監査の severity は source の更新頻度・任意性・運用上の意味に合わせる。pipeline health と upstream activity を混ぜない。

### LL-016: 日付なし collector は dashboard 上位を汚染しないようにする
- **事象**: VS Code release notes collector が `publishedAt: null` を返し、normalize が `collectedAt` を代入したため、過去の月次 release notes がすべて「今日の主要な更新」として表示された。
- **根本原因**: HTML index scrape では最近の release notes の実公開日を取れず、日付欠落を pipeline 側の収集時刻で補った。さらに主要更新 board の release grouping が version を含む title を同一系列としてまとめられていなかった。
- **対策**: VS Code は `feed.xml` の Atom `updated` を source of truth にし、future / Insiders entry を除外する。主要更新 board は release title の version/month token を除いた stem と source cap で同一 source の占有を防ぐ。
- **教訓**: `publishedAt` 欠落を `collectedAt` で補う source は、上位表示を汚染しやすい。collector ごとに実日付を取れる別 feed/API がないか確認し、UI 側にも多様性の上限を置く。

### LL-045: feed に per-item 日付が無い source は collector で URL から実日付を取りに行く
- **事象**: 1298 件中 28 件 (google-developers=26, anthropic-news=2) で `publishedAt === collectedAt` がミリ秒一致しており、4 月初旬公開の記事まで「本日の主要更新」「Timeline 今日」グループに混入していた。
- **根本原因**: Google Developers Blog の RSS feed は item レベルで `<pubDate>` / `<published>` / `<updated>` を一切持たず、channel の `<lastBuildDate>` しか提供しない。collector の `asDate()` が null を返した結果、`harness/pipeline/normalize.ts` の `publishedAt: raw.publishedAt ?? collectedAt` フォールバックが毎時 cron で「収集時刻 = 公開日」として永続化していた。Anthropic は 2026-05 から Next.js レイアウトに変わり `<time>` タグも `Published <date>` テキストも無い `<div class="body-3 agate">Apr 16, 2026</div>` のみになっていて、既存 `parsePublishedAt` が日付を取れなくなっていた。これらが UI 全体 (`groupByDay` / `TickerBar` / `DailySummary` / `stats.byDay`) を汚染。
- **対策**: (a) `SourceDefinition.fetchArticleDate?: boolean` を追加し、`google-developers` で有効化。RSS collector は item に日付が無い場合に記事 HTML を取得し、`<meta property="article:published_time">` → JSON-LD `datePublished` → `<time datetime>` の順で抽出 (1 run あたり 15 fetch 上限、8s timeout)。(b) Anthropic `parsePublishedAt` を更新し、新レイアウトの bare `Mon DD, YYYY` パターン (PostDetail hero) を抽出可能にした。(c) 一次データ修復: `scripts/refresh-publish-dates.mjs` を作成し、`publishedAt === collectedAt` の 28 件すべてを実 HTML から再取得して `data/index.json` を patch (28 件全成功)。(d) `tests/data-schema.test.ts` に `publishedAt === collectedAt` 件数の閾値ゲート (全体 5%、source あたり 5 件) を追加。
- **教訓**: feed が「publish 日付を含むことが当然」という前提は危険。新規 source を registry に追加するとき、まず raw feed の item ブロックに日付要素があるか確認し、無ければ `fetchArticleDate: true` を入れる。`<meta article:published_time>`、JSON-LD `datePublished`、`<time datetime>`、Anthropic 風の bare `Mon DD, YYYY` の 4 パターンを試せば大半のサイトはカバーできる。normalize の `collectedAt` フォールバックは「データ pipeline の sentinel」であり「正しい公開日」ではない — 28 件超は数の問題でなく仕組みの兆候として CI で fail させる。

### LL-055: broad feed は source registry で絞り、既存 data も同時修復する
- **事象**: 以前修正したはずのカテゴリ品質が戻り、VSCode に Zed 記事が混入、Research が arXiv / Zenn AI / Simon Willison で膨張、Tech News が TechCrunch / The Verge の一般ニュース・セール・宇宙ニュースを大量取得していた。
- **根本原因**: `harness/registry.ts` で `zed-releases` が `vscode` のまま、`zenn-ai` / `simonw-blog` が `research` のまま残っていた。さらに broad RSS feed に include / exclude / cap が無く、`PER_SOURCE_CAP=50` まで無関係記事を受け入れた。既存 `data/index.json` / archive / stats を同時修復するゲートも無かった。
- **対策**: `SourceDefinition` に `includeKeywords` / `excludeKeywords` / `maxEntriesPerRun` を追加し、RSS collector で deterministic にフィルタする。Zed は `cursor`、Zenn AI / Simon Willison は `local-llm` に再分類。arXiv と Tech News broad sources に relevance filter と per-run cap を設定し、既存 index / archive / stats を同ルールで修復。`tests/data-schema.test.ts` に Zed in VSCode、Research live count、Tech News noise の品質ゲートを追加。
- **教訓**: カテゴリ品質は UI ではなく collector / registry の責務。broad feed を追加・変更したら、future collection のフィルタと past data の修復、source-meta sync、data-schema gate を同一変更に含める。

### LL-057: カテゴリは parent group + child category + tags の3層で表示する
- **事象**: 製品名カテゴリを横並びにした結果、粒度が混ざり、`VSCode` に開発環境記事が混ざる・`Cursor` に Zed が入る・Tech News の受け皿が曖昧、などがユーザーに分かりづらく見えた。
- **根本原因**: `CATEGORY_META.name` が vendor / product / domain / news type を同じ階層で表していた。タグは存在するが、UI 上はカテゴリ1層だけに見えていたため、将来の Microsoft 365 Copilot や Claude Code のような子分類を表現しづらかった。
- **対策**: URL slug は維持しつつ、`CATEGORY_META.group` を大カテゴリ (`Microsoft / GitHub`, `Anthropic`, `AI Coding Tools`, `Industry & Policy` など) に再設計し、`CATEGORY_META.name` を子カテゴリ表示にする。個別プロダクト差分 (`zed`, `cursor`, `devcontainer`, `benchmark`, `gpu` 等) はタグで細分化する。
- **教訓**: taxonomy は「大カテゴリ = 読者の入口」「子カテゴリ = 収集/表示単位」「tags = 詳細フィルタ」で分ける。カテゴリ名だけで細分化しすぎず、UI では parent group を明示する。

### LL-066: 高ボリュームソースはカテゴリを独占しないよう perSourceCap とカテゴリキャップを併用する
- **事象**: research カテゴリが 256 件 (18%) で全カテゴリ 2 位。arXiv 4 ソース×50 件 + simonw-blog 50 件 + zenn-ai 50 件 = 200 件超が論文・ブログで埋まり、UI の多様性が損なわれていた。
- **根本原因**: `PER_SOURCE_CAP=50` がすべてのソースに均一適用されており、日次更新量が多い arXiv feed がキャップ上限まで毎日取得されていた。
- **対策**: `SourceDefinition` に `perSourceCap?: number` を追加し、arXiv 4 ソースを個別に制限 (cs.AI=25, cs.CL=20, cs.LG=20, cs.SE=15)。Worker の capping ロジックを `sourceDef.perSourceCap ?? PER_SOURCE_CAP` に切り替え。`CATEGORY_CAPS = { research: 120 }` を追加し、ソースキャップ後にカテゴリ上限でさらに絞り込む。
- **教訓**: 高ボリュームのフィードを追加するときは、同一カテゴリの他ソースとのバランスを考慮して `perSourceCap` を明示する。

### LL-077: Source keyword filters must also clean previously merged entries
- **Incident**: CI kept failing on Worker-generated `data/index.json` because an old `qiita-vscode` entry (`C言語のコンパイル時に文字化けが発生する`) reappeared after a cron run, even though the RSS collector had title-only VSCode filters.
- **Root cause**: The Worker filtered fresh collector output, but then merged it with prior `data/index.json` entries and kept old entries without reapplying the current source rules. A stale raw GitHub read or pre-filter artifact could therefore survive forever and fail data-schema quality gates.
- **Mitigation**: Share `matchesKeywordFilter()` in `harness/pipeline/source-filter.ts` and apply it to merged Worker entries before per-source/category caps.
- **Lesson**: Registry filter changes are migration rules, not only collection rules. Automated publishers must revalidate existing merged artifacts on every run.

### LL-081: テストのノイズ検出語と registry の excludeKeywords を単一ソース化する
- **事象**: ars-technica の宇宙ニュース「Tests suggest Russian satellites can jam GPS on a continental scale」が tech-news カテゴリに混入し、`tests/data-schema.test.ts` の「Tech News は consumer deal / space などのノイズを含めない」ゲートで CI (unit job) が毎時 fail。Worker が毎時 `data/index.json` を main へ push するたびに同じノイズが再投入され、2026-06-09 02:00 以降の CI run が連続 failure になっていた。
- **根本原因**: テストのノイズ検出正規表現には `russian satellites` / `international space station` 等の宇宙系キーワードがあったが、`harness/registry.ts` の `TECH_NEWS_EXCLUDE_KEYWORDS` には `satellite` / `space station` が無かった。収集・マージ時の `matchesKeywordFilter` を素通りして tech-news として保存され、テストだけが検出して fail するループになっていた。**品質ゲート (検出 = テストの正規表現) と収集フィルタ (予防 = registry) のキーワードが別管理で乖離していた**のが構造的な真因。
- **対策 (初期)**: `TECH_NEWS_EXCLUDE_KEYWORDS` に `satellite` / `space station` / `the view` / `shark finning` を追加し、`scripts/clean-source-noise.mjs` で既存 live/archive から該当ノイズを除去、Worker を再デプロイ。
- **対策 (構造的・恒久)**: 二重管理を排除するため、**registry の `excludeKeywords` を唯一のノイズ定義 (単一ソース) にした**。`tests/data-schema.test.ts` に「registry の excludeKeywords が live/archive に適用漏れしていない」テストを追加し、`REGISTRY` を import して各 source の `excludeKeywords` を直接参照する。`clean-source-noise.mjs` も同じ registry を参照する `npm run noise:clean` に統一。両者とも **title スコープのみ**で判定する (url を含めると `arstechnica.com/gadgets/` のサイトセクション名に `gadget` が部分一致し、Windows Update 等の有効記事を巻き込む false positive を生む。summary も AI 生成で偶然一致しやすい)。これで「registry に追加 → 既存データの適用漏れをテストが即検出 → `npm run noise:clean` で migration」という一方向フローになり、乖離が構造的に発生しない。
- **教訓**: 「検出 (テスト)」と「予防 (収集フィルタ)」で同じ概念のキーワードを別々に持たない。一方を単一ソースにし、もう一方はそれを参照する。ノイズ語の判定は title スコープに限定する (url のサイトセクション名・summary の AI 生成文は部分一致 false positive の温床)。registry の broad feed フィルタを変更したら `npm run noise:clean` で既存データを migration し、Worker を再デプロイする (LL-073)。新種ノイズはテストの正規表現ではなく registry の `*_EXCLUDE_KEYWORDS` に追加する。

### LL-086: ベストプラクティス知見ソースは evergreen 蓄積にし、feed の実在を curl で先に確認する
- **事象**: ユーザーから「各社ブログ/アナウンス (Anthropic news/learn, GitHub Copilot blog 等) の取得が弱い。ベストプラクティス知見はアーカイブせず蓄積したい」と要望。実測すると anthropic-news=7件 (collector limit=2/run)、anthropic-engineering=3件、github-blog-ai=14件で、`evergreen` フラグは型に存在するのに **一度も使われていなかった** (live 0 件)。
- **根本原因**: (a) `github-blog-ai` の feed URL `https://github.blog/category/ai-and-ml/feed/` が 301 redirect 化 (canonical は `/ai-and-ml/feed/`) し、毎 run 余分な redirect subrequest を消費。(b) GitHub Copilot 専用 feed `https://github.blog/ai-and-ml/github-copilot/feed/` (200/10件、CLI 記事を含む) が未登録。(c) Anthropic は RSS 無し (rss.xml/feed.xml 全て 404 の Next.js)、HTML スクレイパの limit=2 (inline summarize の subrequest 予算確保のため絞っていたが、現在は `SUMMARIZE_MAX_NEW=0` で予算が空いていた)。(d) `decideTier` は `evergreen` を「cold 閾値超過後の最後の安全網」でしか見ておらず、`normalize.ts` も `source.evergreen` を entry に伝播していなかった。
- **対策**: (1) `github-blog-ai` を canonical feed に修正。(2) `github-copilot` ソースを新規追加。(3) Anthropic collector limit 2→6。(4) `SourceDefinition.evergreen` を `normalize.ts` 経由で entry に stamp し、`decideTier` を「`hot` の次に `evergreen` を評価して `warm` 固定 (cold/dropped にしない)」へ変更。(5) `anthropic-engineering` / `github-blog-ai` / `github-copilot` を evergreen 指定。(6) `scripts/migrate-evergreen.mjs` で既存 17 件を再 stamp (cold/dropped 0 件)。(7) `tests/half-life.test.ts` (evergreen 不変条件) と `tests/data-schema.test.ts` (evergreen が live で cold/dropped にならない) を追加。(8) source-meta.ts / SPEC.md / R-022 を同期。
- **教訓**: 新 feed を足す前に必ず curl で「RSS の有無」「301 redirect の有無」「per-item 日付の有無 (LL-045)」を確認する。型に存在するフラグ (`evergreen`) が配線されているとは限らない — 生成パイプライン (normalize → entry → decideTier) を端から端まで追って実際に伝播するか確認する。「アーカイブせず蓄積」は decideTier の評価順序 (`hot` → `evergreen warm` → 通常減衰) で表現し、検知 (test) と予防 (生成器 + migration) を両方そろえる。Worker は Git Integration 非対象 (LL-073) なので、retention ロジック変更後は明示承認のうえ deploy しないと stale Worker が evergreen を stamp せず知見が cold/dropped に戻る。

### LL-092: ユーザー提示の「知見をキャッチしたい」は URL そのままでなく適切な公式 feed に翻訳する
- **事象**: ユーザーから Anthropic (`anthropic.com/engineering/...`) / Microsoft (`github.com/microsoft/ai-engineering-coach`) / Google (`cloud.google.com/blog/products/data-analytics/...`) の知見をキャッチできるか質問。調査すると Anthropic engineering は既にカバー済み (提示記事も live にあり)、Microsoft / Google は未カバーだった。
- **根本原因 / 調査**: (a) 提示 URL を**そのまま feed 化できるとは限らない**。`github.com/microsoft/ai-engineering-coach` は GitHub の教材リポで `releases.atom` が空、`commits.atom` はあるが個別コミットを記事化すると低シグナルノイズ (LL-091 と同型)。→ リポ追跡ではなく Microsoft の知見系公式 feed `devblogs.microsoft.com/foundry/feed/` (Agent design/memory/toolboxes/cost ガイド) に翻訳。(b) `cloud.google.com/blog/rss` は **200 を返すが JS-rendered SPA の HTML で `<item>` が 0 件** (LL-086 の「200 ≠ 有効 RSS」)。実 RSS は legacy の `cloudblog.withgoogle.com/rss/` (20件・per-item `pubDate` あり・提示の data-analytics 記事を含む)。ただし firmwide broad feed で security/threat-intel/public-sector/retail も混ざる。
- **対策**: (1) `microsoft-foundry` (category `copilot`) と `google-cloud-blog` (category `gemini`) を `evergreen: true` で追加。(2) Google Cloud は broad なので R-017 のフィルタを付与: `GCLOUD_RELEVANCE_KEYWORDS` (ai/ml/data/agent/developer/antigravity/bigquery 等) を include、`GCLOUD_EXCLUDE_KEYWORDS` (threat/apt/ransomware/public sector/healthcare/retail/weekly roundup 等) を exclude、`keywordFilterScope: "title"` (LL-081)、`maxEntriesPerRun: 8`。実 feed の代表9タイトルでフィルタを検証 (提示の open-knowledge-format / Antigravity は KEEP、threat/roundup は DROP)。(3) `source-meta.ts` を同期し web build を通す。(4) `tests/source-filter.test.ts` に Google Cloud フィルタと evergreen 設定の固定テストを追加 (174 unit PASS)。(5) 完全反映には Worker 再デプロイが必要 (R-008/LL-073)。それまで本番の Knowledge には新ソースは出ない。
- **教訓**: 「この URL をキャッチして」は「その URL を feed 登録する」ではない。(a) その情報源の**正しい配信形式** (公式 RSS / Atom / 教材リポなら別の公式 blog) を探す。GitHub の教材・ドキュメントリポは releases/commits が記事に向かないことが多い。(b) feed URL は `curl` で **HTTP 200 だけでなく実際に `<item>`/`<entry>` がパースできるか**を確認する (SPA は 200 で HTML を返す, LL-086)。(c) firmwide の broad blog は必ず relevance/noise フィルタ (R-017) を title スコープで付ける (LL-081)。(d) 収集対象追加は Worker 再デプロイまで本番に出ない点を完了条件に明記する。

### LL-097: Knowledge ソースの多様性を AI 各社以外のエンジニアリング知見に広げる
- **事象**: ユーザーから「Knowledge のソースも情報も減った気がする。良さそうなデータソースを探して」と要望。実測すると evergreen は 5 ソース・40 件 (github-copilot 11 / microsoft-foundry 10 / google-cloud-blog 8 / anthropic-engineering 6 / github-blog-ai 5) で、件数は減っていないが **GitHub/Microsoft/Google/Anthropic の AI ベンダーに偏り**、AWS/Meta/Netflix のような大規模エンジニアリング/ML infra 知見が欠けていた。
- **対策 / 調査**: 候補 feed を curl で実在確認 (LL-086: HTTP 200 でなく `<item>`/`<entry>` がパースできるか)。結果: AWS ML Blog (`aws.amazon.com/blogs/machine-learning/feed/`, AI エージェント/Bedrock 実務), Meta Engineering (`engineering.fb.com/feed/`, 大規模システム/ML infra), Netflix TechBlog (Medium feed `medium.com/feed/netflix-techblog` が実 RSS。`netflixtechblog.com/feed` は HTML, LL-086) を採用。Netflix の素の URL や Uber (`Not Acceptable`)、Lyft (HTML) は不採用。Simon Willison は既に `simonw-blog` で登録済みなので重複回避。3 ソースとも per-item 日付あり (LL-045 の fetchArticleDate 不要)、実収集で AWS 8/Meta 6/Netflix 6 件を確認。AWS は AI/ML 専門 feed でノイズ無しなのでフィルタ不要、`maxEntriesPerRun` で流量制御。カテゴリは AWS=`agent-fw` (エージェント開発寄り)、Meta/Netflix=`tech-news` (engineering/industry)。`source-meta.ts` 同期、`tests/source-filter.test.ts` の evergreen 設定テストに 3 ソースを追加 (174 unit PASS)。
- **教訓**: 「ソースが減った/物足りない」要望には、(1) まず実データで現状の**ソース分布の偏り**を確認する (件数だけでなく provider の多様性)。(2) 候補は curl で実在 + パース可否を確認し (LL-086)、既存登録との重複を `grep` で確認する。(3) AI ベンダー公式 blog だけでなく、AWS/Meta/Netflix 等の**大規模エンジニアリング/ML infra blog** は evergreen 知見として価値が高い。(4) Medium ホストの企業 blog は `medium.com/feed/<publication>` が実 RSS (自社ドメインの `/feed` は HTML のことが多い)。(5) 収集対象追加は **Worker 再デプロイ**まで本番に出ない (R-008/LL-073)。デプロイ後、次の毎時 cron で該当 batch のソースが収集され `/knowledge` に蓄積される。

### LL-099: RSS feed は最新 N 件しか返さない (ソース追加前の過去記事は構造的に収集不能) → 用語集で到達手段を補う
- **事象**: ユーザーから「[GitHub Copilot CLI が複数モデルファミリで second opinion を出す記事](https://github.blog/ai-and-ml/github-copilot/github-copilot-cli-combines-model-families-for-a-second-opinion/) がピックアップされていないのはなぜか」と質問。本番データにも現 feed にも該当記事が無い。
- **根本原因**: `github.blog` の RSS feed は **最新 10 件前後しか返さない** (過去記事は遡れない)。`github-copilot` ソースを registry に追加した時点 (2026-06) で、当該記事 (2026-04-06 公開) は既に feed の窓 (5/7〜6/16) から外れており、**収集機会が一度も無かった**。RSS の構造的限界であり、特定の URL を後から個別収集する機構も無い (Worker は毎時 feed から全件を再構築し `data/index.json` を上書きするため、手動 inject は LL-072 で次の cron に巻き戻る)。
- **対策**: (1) ユーザーには「RSS 窓の限界で個別記事の後付け収集は不可」と説明。(2) 鮮度で価値が減衰しない **AI/LLM 用語集ページ `/glossary`** を新設し (`web/src/lib/glossary.ts` = 約 50 語のキュレーション静的データ + `web/src/pages/glossary.astro`)、収集できない重要記事を**用語の一次情報リンクとして到達可能**にした (例: Rubber Duck Debugging 用語の link に second-opinion 記事を組込み)。用語集は feed 非依存の静的キュレーションなので RSS 窓の影響を受けない。プロンプト/コンテキスト/ハーネスエンジニアリング等のトレンド語を `trending` フラグでマークし、カテゴリ別・検索フィルタ付きで表示。ナビは menu-owned secondary destination (R-015)。
- **教訓**: (1) RSS/Atom feed は「最新 N 件」のスナップショットであり**アーカイブではない**。ソースを追加した瞬間に窓外の記事は永久に未収集になる。新ソース追加時は「いつから収集が始まるか (= 追加時点の feed 窓)」を意識し、それ以前の重要記事は別手段 (用語集リンク・手動キュレーション) で補う。(2) 個別記事を「なぜ出ないか」と問われたら、まず **(a) データに有るか (b) 現 feed に有るか** の 2 点を確認してから原因を切り分ける (収集ロジックのバグか、feed 窓の構造的限界かで対処が全く違う)。(3) feed で拾えない知見 (用語・ベストプラクティス・トレンド) は、feed 非依存の**静的キュレーションページ**で蓄積するのが堅い。

### LL-119: monorepo release feed の component タグは branding 漏れで "CLI" だけのタイトルになる
- **事象**: ユーザーから「"CLI" という記事が多く、何の CLI か分からない」と指摘。cline-releases の "CLI v3.0.31" / "sdk/core/v0.0.53" 等が製品名なしで表示されていた。
- **根本原因**: `decorateReleaseTitle()` が純バージョン (`VERSION_ONLY_RE`) のみ branding。monorepo feed は component-prefixed git tag (`CLI v3.0.31` `nightly-main-…`) を出すため対象外で製品名が付かなかった。
- **対策**: `decorateReleaseTitle` を export 化し regex (VERSION_DATE_RE/HAS_VERSION_RE/WORD_VERSION_RE/NIGHTLY_TS_RE) + `brandName()`/`prettyComponentTag()` で component タグも branding ("Cline CLI v3.0.31")。既存 84 件を `npm run titles:backfill` で migration、7 regression test 追加。
- **教訓**: release feed を追加したら版だけでなく component-prefix/nightly tag の命名も確認する。「製品名 + 種別 + 版」を必ず title に残す。

### LL-129: 短い ASCII keyword の substring 一致は `paid/air/trailer` を誤通過させ、token 境界だけでは `LLMs/agents/models` の正当複数形を落とす。filter/category 変更は fresh・prior merge・既存 artifact に対称適用する
- **事象**: `TECH_NEWS_RELEVANCE_KEYWORDS` に短い `ai` を含めたまま `includes()` で判定していたため、The Verge など broad feed で `paid`, `air`, `trailer` のような英数字語中の `ai` に誤一致し、consumer/gaming ノイズが tech-news に混入した。加えて token-aware 境界一致へ修正した直後、`llm` / `agent` / `model` のような singular keyword が `Code LLMs` / `information agents` / `foundation models` を拾えず、TRACER を含む正当な research / tech-news 記事を archive migration で落とした。さらに `hn-ai` の registry category を変更しても、prior merged entry や既存 live/archive artifact には旧 `research` が残り得た。
- **根本原因**: keyword filter が substring 一致からの脱却時に「ASCII keyword と英数字境界」は導入したが、「安全な一般的複数形」は考慮していなかった。つまり token-aware 化が singular 完全一致になり、`llm -> LLMs`, `agent -> agents`, `language model -> language models` のような自然な複数形を false negative にした。さらに registry 変更を fresh collect にしか効かせず、Worker の prior merge path と migration script が current registry filter/category を対称適用していなかった。
- **対策**: `harness/pipeline/source-filter.ts` を shared helper 化し、短い ASCII keyword/phrase は英数字境界一致を維持しつつ、最後の token にだけ安全な一般複数形 variant (`s` / `es` / `consonant+y -> ies`) を許可する。これで `AI` は `paid/air/trailer` に不一致のまま、`LLMs/agents/models/policies` などの正当複数形を保持できる。非 ASCII/JA keyword と URL/title scope は既存契約を維持する。Worker merge は current registry rule で prior merged entry を再 filter + re-stamp し、`scripts/clean-source-noise.mjs` も同じ helper/registry を使って live/archive を再評価・再分類する。
- **教訓**: broad feed の relevance/noise 判定は `includes()` を直書きしない。ASCII token 境界を入れるときは、`ai` のような短語の false positive だけでなく `llm/agent/model` の false negative も同時に防ぐ。検出 (tests) / 予防 (collector+Worker) / migration (既存 artifact 修復) を shared helper と registry の単一ソースに揃え、fresh data だけ直して prior merged data を放置しない。

### LL-130: broad tech-news feed は `keywordFilterScope: "title"` を明示しないと snippet が consumer title を relevance 通過させる
- **事象**: 本番 deploy 後の 00:00 cron で live registry violations は 0 なのに、`The QD-OLED gaming monitor that started it all got a big upgrade` (The Verge) と `SOND, a sleep tech startup from Bose’s former head of sleep, exits stealth with $7M` (TechCrunch) の known-bad 2 件が残存した。どちらもタイトル自体は consumer / gaming で不適切だが、snippet 内の AI / developer 語に引っ張られて include を通過していた。
- **根本原因**: `TECH_NEWS_RELEVANCE_KEYWORDS` / `TECH_NEWS_EXCLUDE_KEYWORDS` を共有する broad source に `keywordFilterScope: "title"` が明示されておらず、default の `title + contentSnippet + url` haystack が使われていた。shared helper 違反 0 でも、scope 自体が誤っていると policy gap は検出されない。
- **対策**: `apple-newsroom`, `microsoft-source`, `google-keyword`, `meta-newsroom`, `aws-news`, `nvidia-blog`, `techcrunch`, `the-verge`, `ars-technica` など shared TECH_NEWS filter 利用 source すべてに `keywordFilterScope: "title"` を明示し、registry test で invariant を固定する。known-bad title は snippet に AI/platform/developer 語を含めても drop する回帰テストを追加する。
- **教訓**: broad feed のノイズ判定は keyword 集合だけでなく **scope も policy の一部**。shared helper の violations=0 だけでは不十分で、deploy 後の known-bad sample scan で scope 漏れを補足する必要がある。shared filter を使う broad source には `keywordFilterScope: "title"` を必須 invariant として registry test で固定する。

### LL-131: title-only 化は snippet false-positive を止める一方、model family / security / cloud service 語彙不足で高信頼 false-negative を作る
- **事象**: `keywordFilterScope: "title"` を broad tech-news source に強制した後、Bose / gaming monitor の known-bad は消えたが、全量監査で高信頼 false-negative 19 件が残った。内訳は (A) 生成 AI / model / modality (`Muse Image`, `DiffusionGemma`, `MAI-Image`, `Gemma 4`)、(B) security / privacy (`backdoor`, `backdoored`, `exploit`, `malware`, `credential stealer`, `password vault`, `privacy`)、(C) cloud / infra / devops (`tech debt`, `S3`, `Interconnect`, `ECS`, `Aurora PostgreSQL`) の 3 系統だった。
- **根本原因**: title-only 化で snippet からの救済がなくなった結果、shared `TECH_NEWS_RELEVANCE_KEYWORDS` 自体の語彙が不足している source では、タイトルだけを見た時に AI / developer 記事だと判定できなかった。特に `DiffusionGemma` のような camel-case product family や、security / cloud サービス名は `ai` / `developer` の汎用語だけでは拾えない。shared helper 違反 0 でも、「必要語が registry に無い」場合は policy gap が残る。
- **対策**: source 固有タイトルの場当たり追加ではなく、shared `TECH_NEWS_RELEVANCE_KEYWORDS` に 3 系統を一般化する最小語彙 (`image generation`, `text generation`, `text-to-image`, `gemma`, `backdoor`, `backdoored`, `malware`, `exploit`, `credential stealer`, `password vault`, `privacy`, `tech debt`, `s3`, `interconnect`, `ecs`, `aurora postgresql`) を追加した。migration の前後で `origin/main` と current artifact を **canonical URL** で diff し、対象 19 URL が 19/19 残ることを機械確認したうえで apply した。回帰防止として 19 タイトルすべてを actual registry definitions ベースの table-driven test に固定した。
- **教訓**: title-only 化は必要だが、それだけで broad feed の品質は完結しない。**false-positive を減らした次の層で false-negative corpus を点検し、shared relevance 語彙を最小拡張する**のが恒久対策。migration は件数だけでなく canonical URL diff で「残すべき記事が残っているか」を確認する。keep corpus は推測でなく actual registry test に固定し、snippet 依存の救済に戻さない。

### LL-135: broad shared relevance に `code/tool/platform/processor` のような generic 単語を残すと consumer/automotive/marketing タイトルが通過する
- **事象**: shared `TECH_NEWS_RELEVANCE_KEYWORDS` の generic 単語だけで、`Quantum error correction can constantly recalibrate a processor`、`Like a cheat code for your car: We investigate ECU tuning`、`Cannes Lions 2026: Strengthen creative campaigns with new tools from YouTube`、`Airbnb-backed WeRoad raises $58M to take its group travel platform to the US` が broad feed live entry として通過した。
- **根本原因**: `code` / `tool` / `tools` / `platform` / `processor` / `processors` は title-only 判定でも意味が広すぎ、consumer / automotive / marketing の一般記事が tech-news relevance を満たしてしまう。一方で AWS Graviton / Bedrock や prompt-injection 記事のように、従来その generic 単語しか一致しない正当記事もあり、削除前に「その候補語だけで通る live entry」を列挙して保護しないと false negative を作る。
- **対策**: shared relevance から generic 単語を削除し、`prompt injection` / `graviton` / `bedrock` のような compound developer/security terms と named product families に置き換える。回帰防止として「候補語だけで通る keep corpus / drop corpus」を actual-registry table test に固定し、snippet に AI/developer 語があっても title scope では drop されることを確認する。
- **教訓**: broad shared relevance を削る前に、**削除候補語が唯一の一致になる実 entry を全列挙**する。generic 単語は source 固有 exclude で塞がず、shared relevance を compound term / product family へ狭める。検証は heuristic ではなく actual registry + actual title の table-driven test で keep/drop の両側を固定する。

### LL-141: raw filter を lossy normalization 後に fresh entries へ再適用すると valid article を落とす。collector contract には cap も含まれる
- **事象**: Worker が fresh normalized entries に current-rule filter を再適用していたため、RSS raw snippet では 800 文字以内に relevance keyword があって pass した記事が、normalize 後に `contentSnippet` 280 文字へ truncate された結果、keyword が見えなくなって drop されていた。あわせて `collectHnAlgolia()` は `maxEntriesPerRun` を無視していた。
- **根本原因**: raw collection 時点の filter 契約と、lossy normalization 後の entry shape を同一視し、fresh entries まで再 filter していた。snippet length を縮めた後に raw filter をもう一度掛ければ、collector が pass させた valid entry を false negative 化する。HN collector では cap も collector contract の一部なのに未適用だった。
- **対策**: current-rule reapply は **prior merged entries のみ**に限定し、fresh entries は「current collector + current registry で既に filter 済み」とみなしてそのまま merge する。prior normalized entries は `keywordFilterScope !== "title"` なら、lossy/truncated snippet のため **missing include だけでは destructive drop しない**。exclude hit は従来どおり safe に drop し、title-scope source は missing include drop を維持する。fresh collector 側も shared registry contract を自前で守る必要があるため、`collectHnAlgolia()` には RSS collector と同様に **shared keyword filter を cap 前に適用し、その後 `maxEntriesPerRun` で slice** する。`hn-ai` の filter scope は title-only に固定する。
- **教訓**: **lossy normalization の後に raw filter を再実行しない**。migration で再評価すべきなのは prior artifact だけで、fresh collector output は current collector contract を信頼する。ただし、その前提は「各 fresh collector が shared keyword filter と per-source cap を raw output に対して正しく適用している」こと。normalized prior は raw snippet を失っているため、**non-title scope の missing include は ‘未検証’ であって ‘不適格’ ではない**。collector contract には keyword filter だけでなく scope と cap の順序も含まれるので、全 collector で同じ制約を適用する。

### LL-144: lossy normalized prior では missing include だけで destructive drop しない
- **事象**: current-rule cleanup が normalized/compact prior entry に shared include filter を再適用すると、raw snippet にあった include hit が normalize 後の欠損/短縮 `contentSnippet` で消れ、valid prior article が migration/Worker merge で drop され得た。後に、`contentSnippet`欠落時へ生成済み`summaryJa` / `summaryEn`をfilter入力として補う実装があり、collectorが受理した記事をLLMの言い換えだけで後段migrationが削除できる経路も見つかった。
- **根本原因**: non-title scope source の include 判定は本来 `title + raw snippet + url` 契約だが、prior artifact は raw snippet を保持していない。lossy normalized context で include miss を「不適格」と断定し、さらに生成要約をraw snippetの代用にしていたのが過剰だった。
- **対策**: shared source-filter に decision helper を追加し、**raw title/urlと保存済みraw `contentSnippet`だけをfilter入力にする。生成title/summaryは採否へ使わない**。exclude hit は drop、title-scope の missing include は drop、non-title scope prior normalized の missing include は `missing-include-unverified` として preserve/restampする。fresh collector は raw/full context の strict contract を維持し、`hn-ai` は title-only scope に固定する。`tests/data-schema.test.ts` の artifact gate も同じ evaluator (`allowLossyMissingInclude:true`) に同期し、keep=false と category drift だけを violation にする。
- **教訓**: **lossy normalized context と生成enrichmentを destructive cleanup の根拠に使わない**。raw input が失われた後は missing include を「確認不能」と扱い、drop するのはraw title/snippet/urlのexclude hitかtitle-onlyのように証拠が十分な場合だけにする。fresh raw path、prior normalized path、artifact test gate の 3 者で同じ evaluator 契約を共有しないと、migration/Worker は通るのに test gate だけが過剰検出する drift が起こる。

### LL-153: HTML entity のまま保存した media URL は画像 CDN で 403 / text/plain になり ORB を起こす
- **事象**: Qiita の画像 URL に `&amp;` が残り、raw URL は 403 text/plain、`&` へ戻した URL は image/jpeg を返した。
- **根本原因**: feed / OGP の HTML entity を URL として保存し、ブラウザが誤った query を画像 CDN へ送っていた。
- **対策**: shared media URL normalizer で named / numeric entity を反復 decode し、RSS、Worker OGP、既存 artifact migration に対称適用する。percent-encoded path/query は decode しない。
- **教訓**: media URL は ingestion 時に HTML serialization だけを正規化し、既存データにも同じ migration を適用する。画像失敗時は status だけでなく Content-Type と ORB も確認する。

### LL-154: provider の既知 domain alias は canonical helper を全 pipeline で共有する
- **事象**: Netflix TechBlog の Medium publication URL と custom-domain URL が同じ記事を別 entry として live/archive に残した。
- **根本原因**: collector dedupe が独自の弱い canonicalizer を持ち、Worker merge、archive/stats、tests、migration の alias contract と一致していなかった。
- **対策**: known publication path だけを shared `canonicalUrlKey` で custom domain へ写像し、collector dedupe も同 helper を使う。migration で live/archive/stats/index/bodies を一括再構築する。
- **教訓**: domain alias の正規化は provider 固有範囲に限定し、生成、merge、保存、監査、migration の全層で同じ canonical key を使う。

### LL-165: canonical URL key は hostname だけでなく非 default port を含む authority を保持する
- **事象**: `canonicalUrlKey` が `URL.hostname` だけで key を作り、同一 host の `:8443` と `:9443` を同じ記事として dedupe していた。
- **根本原因**: 一般的な公開 URL に port が無い前提で authority を hostname へ縮退し、origin を区別する非 default port を落としていた。
- **対策**: `URL.port` が非空の場合は `hostname:port` を canonical authority に使い、異なる custom port が別 key になるテストを追加する。default port は URL parser の正規化に従い省略する。
- **教訓**: URL identity の正規化では tracking query や default port は除去してよいが、origin を変える authority 情報は保持する。

### LL-172: broad-feed の security 語彙と run severity は境界ケースを end-to-end で固定する
- **事象**: 有効な Windows Defender `0-day` 記事が Tech News の include vocabulary に一致せず migration で archive から消えた。全 source failure は audit severity では Critical なのに共有表示は Warning だった。
- **根本原因**: broad-feed の妥当な security 表現と aggregate health の全滅条件が、それぞれ単一ソースの filter/status contract に含まれていなかった。
- **対策**: registry の Tech News relevance に `0-day` / `zero-day` を追加して実タイトルを regression test に固定する。共有 run-health に `sourcesAttempted` / `sourcesOk` を渡し、fresh run でも `attempted > 0 && ok === 0` は ERR とする。
- **教訓**: filter false negative は実際に失われた title を fixture にし、severity は監査と UI が同じ aggregate telemetry から導出する。検出側だけ Critical にして表示側を Warning に残さない。

### LL-183: source format と source authority を同じ badge で表現しない
- **事象**: 記事カードは `blog` / `release` / `paper` を信頼性の badge のように表示し、記事詳細は registry tier を `一次情報` と読み替えていた。community blog と公式 blog の違いが短時間では判断できなかった。
- **根本原因**: 配信形式と情報源の権威性を 1 つの field / UI 表現へ押し込み、公式、論文、community、報道、aggregator の provenance を共通 contract にしていなかった。
- **対策**: `sourceAuthority()` を単一 helper にし、記事カード、Spotlight、詳細、Pagefind metadata を `official|paper|community|news|aggregator|source` で統一した。記事詳細では source 名と同じ byline に authority を置き、下方の metadata strip まで読まなくても判断できるようにした。`sourceType` は tooltip と内部 metadata に残し、authority と分離した。
- **教訓**: source の形式は「どう配信されたか」、authority は「誰が述べたか」である。判断面では authority を先に、記事詳細では title 直下に示し、形式と registry tier を信頼ラベルへ流用しない。

### LL-194: mutable release alias は観測済み slug だけでなく alias family 全体を除外する
- **事象**: `nightly` / `canary` 等は除外したが、同じ GitHub release URL 契約を持つ `extension-workflows` / `extension-cli` を見落とし、内容が更新される alias が live/archive に残った。
- **根本原因**: mutable URL policy を少数の実例リストとして扱い、release tag の alias family として collector、prior merge、migration、Web表示の全層へ対称適用していなかった。
- **対策**: shared root filter と R-005 準拠の Web guard の両方へ extension alias family を追加し、actual URL corpus を unit test に固定した。transaction migration で既存 live/archive/body sidecar を最新 main artifact 上から再構築した。
- **教訓**: URL の内容が時点で変わる alias は記事 identity として使わない。除外は観測した1件だけでなく provider の alias family を構造化して定義し、生成、merge、保存、表示、migration の全層を同じ test corpus で守る。

### LL-196: taxonomy classifier は汎用 framework 名だけで業界分類へ昇格させない
- **事象**: Hugging Face の PyTorch profiling tutorial が `PyTorch` だけで Tech News / platform 分類になり、Apache-2.0 の open model 記事も `Enterprise Documents` だけで同じ分類へ入った。
- **根本原因**: framework 名と汎用的な business adjective を enterprise/cloud platform signal と同列に扱い、記事の主目的である tutorial / open model より先に強い分類を確定していた。
- **対策**: platform classifier から `pytorch` と bare `enterprise` を除去し、`enterprise deployment/platform/inference` の compound intent だけを残した。実 tutorial と open model title corpus を Local Models の regression test に固定し、最新 artifact へ再分類 migration を適用した。
- **教訓**: 汎用 framework、language、library 名、business adjective は industry/platform taxonomy を単独で確定する根拠にしない。分類は compound intent や provider context を優先し、実タイトル corpus で false positive を守る。

### LL-260: broad feed の品質 gate は生成要約を source filter の入力にしない
- **事象**: scheduled Publisher が `Faithful by Design: Evaluating and Improving LLM-Generated Clinical Trial Summaries for Multi-Stakeholder Audiences` を収集した際、Research 品質テストが AI 生成要約内の `medical` を独自正規表現で検出し、registry filter を通過した LLM 評価論文を off-topic として拒否した。同じ snapshot で 2 回連続 Publisher が停止した。
- **根本原因**: source filter の単一情報源は registry と raw source fields なのに、data schema test が別の noise 語彙を持ち、収集後に生成された要約まで再判定していた。生成要約はモデルの言い換えで語彙が変わるため、source の採否契約として安定しない。
- **対策**: Research 固有 gate は live count cap だけを担当し、記事ごとの採否は直後の shared registry evaluator gate へ一本化した。実際に失敗した LLM 評価論文を keep fixture、明示的な medical title を drop fixture として source-filter test に固定した。
- **教訓**: broad feed の検出と予防は registry、shared filter、raw title/snippet/url の同じ契約を使う。AI 生成要約の語彙を独立した source noise 判定へ流用せず、件数 cap と記事採否を別の gate に分ける。

### LL-272: reader-facing category表示はslugを直接描画しない
- **事象**: Ticker、Daily Summary、compact rowが`local-llm`、`agent-fw`、`tech-news`などの内部slugをそのまま表示し、同じカテゴリでも他の画面の表示名と一致しなかった。
- **根本原因**: category metadataは存在していたが、各componentが`entry.category`を直接描画し、表示名解決を単一helperへ集約していなかった。
- **対策**: `categoryLabel()`を追加してshort/full labelをmetadataから解決し、該当するrender spotとaccessible nameを同じhelperへ統一した。未知slugだけは読みやすいtitle caseへfallbackする。
- **教訓**: taxonomy slugはURLと内部key専用にし、読者向け表示とaccessible nameはmetadata由来の共通helperを通す。source labelと同様、横断的な表示変換をcomponentごとに実装しない。

### LL-291: taxonomy の navigation label と page context label を同一視しない
- **事象**: Research category の navigation label を `Papers / Benchmarks` にした結果、page hero まで同じ名前になり、研究記事全体を扱うページの目的が論文と benchmark だけに見えた。
- **根本原因**: navigation で短く識別する表示名と、ページの意味を示す context label を同じ `category.name` から生成していた。説明文だけを `Research` へ直しても、最初に読む hero title が狭いままなら文脈は回復しない。
- **対策**: Research slug の page hero title と説明文は semantic label `Research` を使い、通常ページと pagination の両方で同じ helper 値を参照する。`Papers / Benchmarks` は category navigation や compact directory の識別用途に限定する。
- **教訓**: taxonomy metadata の短い navigation label を page title や文章へ機械的に埋め込まない。navigation label、page context、検索 alias は用途を分け、主要カテゴリの hero title と説明文を JA/EN の browser test で固定する。

### LL-297: standing label は実際の ranking 母集団の lane 名を表示する
- **事象**: arXiv detail の importance standing は arXiv entry だけで順位を計算していたが、表示 label は Research category の `Papers / Benchmarks` を使っていた。
- **根本原因**: ranking helper は lane-aware だった一方、説明文だけ category metadata から生成し、計算母集団と表示母集団が分岐していた。
- **対策**: standing label を breadcrumb や関連記事と同じ `laneName` から生成し、arXiv detail の JA/EN 表示が arXiv 母集団を示すことを E2E に固定した。
- **教訓**: ranking や比較の説明文は、計算に使った母集団と同じ helper から導出する。category と lane が異なる route では、数値だけ正しくても label が別集合を示せば誤解を生む。

### LL-309: broad feed は relevance hit があっても記事の主題が対象外なら除外する
- **事象**: `Hackers` を含む Neo Geo の Doom 移植記事、`AI` を含むdating service、Geminiの副業案内、AI写真講評、indie game developerへの投資記事がTech Newsに残った。一方、mobile network vulnerability、Anthropic の広告反応、Google Image Search の AI 更新も同じ監査候補に挙がった。
- **根本原因**: security、AI、Geminiなどのrelevance keywordがtitleにあれば、記事の主題がretro gaming、consumer dating、個人向け活用、ゲーム産業でも通過した。監査候補を一括でnoiseと扱うと、現行契約が明示的に保持するsecurityとAI industry / product updateまで除外する危険があった。
- **対策**: registry の title-scope exclude に `neo geo`、`dating service`、`dating app`、`side hustle`、`critique your photos`、`indie game developer`を追加し、実際に混入したタイトルをdrop corpusへ固定する。mobile network vulnerability、AI company coverage、AI search product updateは既存のsecurity / AI契約に一致するため保持する。
- **教訓**: broad feed の品質監査では relevance 語の存在と記事の主題を分けて確認する。明確な consumer domain は registry の具体的な title-scope exclude で防ぎ、securityや公式AI更新を外見上の話題だけでまとめて除外しない。

### LL-371: 専門feedでも周辺productの一般機能をカテゴリ適合とみなさない
- **事象**: AWS Machine Learning Blogの一般QuickSight機能、BI asset backup、DeepRacer端末のOS告知が、source既定の`agent-fw`と一律`bedrock` tagによりAgent Frameworksへ入った。Ars Technicaの`The Pentagon's Space Development Agency...`も、既存の`satellite` excludeにはtitleが一致せずTech Newsへ残った。
- **根本原因**: AWS ML feedを「AI/ML専門なのでfilter不要」とみなし、同じfeedに含まれる一般BI product機能、運用記事、隣接device告知を考慮していなかった。個別excludeだけでは新しい周辺product語彙を都度追加する状態になる。Tech News側はURL/summaryではなくtitle scopeを正しく使っていたが、実titleのagency固有語彙がregistry excludeに無かった。
- **対策**: AWS ML sourceへAI/ML、agent、model、Bedrock、SageMakerなどの肯定語をtitle scopeで要求し、一般QuickSight操作とDeepRacer OS告知を除外する。正当なQuick agentic workflow、AgentCore、Claude記事はkeep corpusで固定する。Tech News共通excludeへ`space development agency`を追加し、`noise:clean -- --apply`でlive/archive/bodies/statsを同一transactionで修復した。
- **教訓**: source名やfeed分類を記事単位の適合証拠にしない。専門feedでも周辺product記事を実corpusで監査し、肯定語と明示exclude、dropとkeepの両fixtureをregistry実定義へ固定する。title-only filterではsummary/tagに対象語があっても採否に使わない。

### LL-379: feed provenanceとcanonical publisherを同じsource labelへ潰さない
- **事象**: Google DeepMind RSSから収集したGenesis Mission記事は、元URLがGoogle Cloud Blogへ302移転し、canonical、`og:site_name`、titleもGoogle Cloud Blogを示していたが、全UIは収集feed由来のGoogle DeepMind Blogをpublisherとして表示していた。
- **根本原因**: `entry.source`をcollector provenanceとpublisher identityの両方へ流用し、redirect後のcanonical publicationをreader-facing source、CTA、検索metadata、JSON-LDへ反映する契約がなかった。
- **対策**: 検証済みのknown redirectを`source-meta.ts`の単一presentation helperへ集約し、カード、Ticker、Digest、Spotlight、詳細、Pagefind、JSON-LD、favicon、元記事CTAをcanonical publisherへ揃える。収集feedは記事詳細の`Collected via`として別表示し、同source railはfeed単位のまま維持する。
- **教訓**: feed sourceは「どこから収集したか」、canonical publisherは「誰が現在公開しているか」である。redirectを確認した記事では両者を分離し、reader-facing trust surfaceとmachine-readable metadataはcanonical側へ、collector healthと同feed関連記事はprovenance側へ接続する。

### LL-393: 同じnoise語でもregistry familyが別なら全filter集合へ適用されない
- **事象**: Tech News共通excludeへ`startup forum`を追加してGoogle Keyword Blogの記事を除外しても、別の`GCLOUD_EXCLUDE_KEYWORDS`を使うGoogle Cloud Blogの同種startup cohort記事はKnowledgeへ残った。`geforce now`を除外しても、titleに製品名がない`16 Games Hit the Cloud`はarchiveへ残った。
- **根本原因**: 1つの実例を1つのkeyword arrayへ追加すれば同じ概念の全sourceへ効くとみなし、sourceごとに異なるregistry filter familyとtitle表現をactual corpus全体で再検査していなかった。
- **対策**: Google Cloud evergreen filterにも`startup forum`を明示し、Tech Newsには製品名を省いたcloud-gaming titleとconnected-car cloudの実title phraseを追加した。drop fixtureと隣接する正当なagent/AI engineeringのkeep fixtureをactual registry定義で固定し、transaction migrationを再適用した。
- **教訓**: source採否の単一情報源はregistryだが、registry内に複数のfilter familyがある場合、同じ概念が自動共有されるとは限らない。新しいnoise patternは対象sourceが参照する実配列を確認し、全live/archive corpusで同概念の表記変種を再検索する。製品名だけに依存せず、title-scopeで高信頼な主題phraseをkeep/drop両fixtureへ固定する。

### LL-394: coverage auditはartifact側のflagged entryだけを母集団にしない
- **事象**: quality-auditのKnowledge coverageが`entry.evergreen === true`の行だけからsource表を作っていたため、registryではevergreenなのにentry stampが欠けたsourceや0 entryのsourceが表から完全に消えた。
- **根本原因**: 監査対象の異常を検出するためのflagを、監査母集団の選択条件にも使っていた。flag欠落が起きると検査対象自体が消え、正常に見える自己参照になった。
- **対策**: registryの全`evergreen: true` sourceを先に0件で初期化し、収集済みentry、evergreen flagged、bilingual readyを別々に加算する。0 entryとstamp欠落sourceも常に表へ残すfixtureを追加した。
- **教訓**: coverage auditの母集団は期待契約を定義するregistry/schemaから作り、artifact側の検査対象fieldで絞り込まない。存在、stamp、enrichment readyは別のcountとして表示し、異常時ほどrowが消えない設計にする。

### LL-406: 全feed一括分類のsourceはtitle+contentSnippetのINCLUDE/EXCLUDEルールで分割し、live+archive全corpusで検証する
- **事象**: `github-changelog` (category固定 `copilot`) と `google-developers` (category固定 `gemini`) がfeed全体を単一categoryへ一括分類していたため、Xcode runner、SSO/Settings、secret scanning、Dependabot、Visual Studio Subscription、GitHub Code Quality、GHES、npmのような無関係なGitHubプラットフォーム記事や、Google Pay決済・Sign in with GoogleセッションのようなGoogleの非AI記事が、それぞれCopilot/Geminiとして表示されていた。
- **根本原因**: `SourceDefinition.category`はsource単位の固定値で、`resolveCategory()`は`huggingface-blog`/`qiita-vscode`にだけper-entry override分岐を持っていたが、`github-changelog`/`google-developers`には無かった。両sourceとも実体は「複数トピックを扱うfeed」で、feed自体に`<category>`タグも無いため、title+contentSnippetのkeyword判定で分割する以外に手段が無かった。
- **対策**: `resolveCategory()`へ2branchを追加。`github-changelog`はcopilot/AI関連keyword (`copilot|gpt|gemini|gemma|claude|kimi|grok|openai|anthropic|mai-code|mcp|agents?|agentic|llm|opus|sonnet|haiku|ai credit|ai usage|ai adoption|model selection|models? in auto`) を要求するINCLUDE方式 (未match時はtech-news)、`google-developers`はGoogle Pay/Sign in with Google等の少数EXCLUDE方式 (未matchはgemini維持) にした。両方式ともlive+archive全192/58件のdeduped corpusで実titleを分類し、境界事例 (Claude Opus codename、AI credit、MCP entry内のGoogle Pay言及等) を手動検証してから確定した。既存artifactは`scripts/clean-source-noise.mjs --apply`で再分類し、canonical URL損失0・body損失0を確認した。`llm/llms`等7組のtag単数複数ゆれも`TAG_ALIASES`へ追加し、既存precedent (`agents->agent`, `benchmarks->benchmark`) と同様に多数派表記を正準形にした。
- **教訓**: feed全体を1つのcategoryへ固定すると、feedの話題が広いほど誤分類が蓄積する。`resolveCategory()`のper-source override分岐は既存のhuggingface-blog/qiita-vscode patternを踏襲し、新規sourceでも同じ場所に実装する。keyword判定はtitleのみ残る古いarchive entry (`contentSnippet`欠落) と、contentSnippetを持つ新しいlive entryの両方で機能する必要があるため、fixtureはlive50件だけでなくlive+archive全corpusをcanonical URLでdedupeしてから作る。tag alias同様、INCLUDE/EXCLUDEどちらの方式を選ぶかはfeedの話題分布 (大半が無関係 vs 大半が関連) で決め、既存artifactのmigrationとcanonical URL/body loss=0の検証を同じ変更に含める。

### LL-435: 生成要約の一般語をsource filterの採否根拠にしない
- **事象**: scheduled PublisherがSimon Willisonの正当なKimi K3 model/repository記事へAI要約を付けた後、data schemaのLocal LLM専用正規表現が要約内の`workflow`や`startup`等の一般語を検出し、shared registry filterを通過した記事を拒否した。
- **根本原因**: collector、Worker merge、migrationはraw title、raw contentSnippet、URLだけをshared registry filterへ渡していたが、追加のschema gateだけが生成後の`summaryJa`/`summaryEn`を独自語彙で再分類していた。生成要約はモデルの言い換えで語彙が変わるためsource採否の安定した証拠ではない。
- **対策**: 重複する生成要約ベースのgateを削除し、artifact全体は既存のshared registry evaluatorで検査する。実Kimi K3のraw itemをkeepし、raw title/snippetにbusiness、workflow、agent noiseがある場合はdropするactual registry fixtureを追加した。
- **教訓**: source品質gateはregistryとraw source fieldsの単一契約へ揃える。AI生成title/summaryを採否へ使わず、正当記事のkeepと真正noiseのdropを同じactual source定義で固定し、別の正規表現をdata schemaへ重ねない。

### LL-442: keyword filterのレビューはfallback行でなく実際のcompile経路を実行する
- **事象**: `g cloud` exclusionが`Scaling cloud`や`Rethinking cloud`へ部分一致するという独立レビュー指摘を受けたが、shared helperをexact headで実行すると両者は非一致で、`G Cloud 2`だけが一致した。
- **根本原因**: `keywordMatchesHaystack()`の最後にあるplain `includes()` fallbackだけを根拠にし、その前段でASCII keywordが英数字境界付きの正規表現へcompileされる実行経路を確認していなかった。既存keep fixtureもこの誤読を直接反証する`-ing cloud` titleを含んでいなかった。
- **対策**: exclusion自体を製品版名`g cloud 2`へさらに狭め、実corpusの`Rethinking cloud operations with agentic observability`と`Scaling cloud infrastructure for AI workloads`をkeep fixtureへ追加した。review時は`keywordMatchesHaystack()`をactual titleで直接実行し、どのbranchが使われたかを確認する。
- **教訓**: shared matcherの1行だけを読んで採否を断定しない。compile、boundary、fallbackを含む実行経路をactual corpusで再現し、drop fixtureと誤爆し得る境界keep fixtureを同時に固定する。

### LL-451: evergreen sourceとKnowledge掲載適格性を同一視しない
- **事象**: AWS ML BlogとGoogle Cloud Blogをsource単位でevergreenにした結果、実践how-toに混じってモデル提供開始、一般提供、preview、月次告知、award、event登録もKnowledge HTML/RSSへ恒久掲載された。
- **根本原因**: retentionのsource-level `evergreen`をentry単位のKnowledge掲載許可として流用し、raw title/snippetから時点依存の告知だけを除く境界が無かった。
- **対策**: raw title/snippet/source contextだけを使う共有helperで`knowledgeEligible:false`をstampし、Publisher、transaction migration、Web、RSS、quality-auditへ接続した。evergreen retentionと既存URL・要約・本文は維持し、`GA`はASCII token境界で`gap`へ一致させないactual-corpus keep/drop fixtureを追加した。Dev LeadとAI Researcherが同じ4件の過剰除外を報告したため、setup手順、API parameter、`azd deploy`とproduction-readinessのような狭いraw procedural evidenceだけを告知titleより優先する回帰guardも追加した。
- **教訓**: source-level retentionとreader-facing lane membershipは別の契約である。生成要約を採否へ使わず、実コーパスの告知dropとhow-to keepを同時に固定し、保存済みenrichmentを掲載判定変更の副作用で削除しない。titleが`Introducing`や`Launching`でも本文抜粋が具体的なsetup/implementationを示す場合はannouncement-onlyと断定せず、複数personaの実利用判断でfalse exclusionを検査する。`GA`のような短い頭字語はtoken境界だけでなくcaseも意味の一部なので、一般phraseと同じcase-insensitive matcherへ混ぜない。

### LL-452: 告知判定はtitle位置とsnippet先頭のcounter-signalを分ける
- **事象**: Knowledgeの告知判定がtitle先頭だけを見ていたため、`From query to action: Introducing ...`、`...: What's new ...`、`... New Capabilities Announced ...`とGartner Magic Quadrantの評価記事が残った。さらに`Today, we're announcing ... In this post, we show how to ...`や一般的な`This post covers ... how you access it`がdurable snippetとして保存済み除外を上書きした。
- **根本原因**: announcement patternが先頭anchorへ偏り、durable overrideはsnippet内の`how`だけを見て、その文脈が告知定型文から始まるかを確認していなかった。
- **対策**: punctuation境界を持つmid-title pattern、analyst positioning pattern、snippet先頭のannouncement boilerplate counter-signalを共有helperへ追加した。具体的なsetup、API parameter、CLI、実装手順は従来どおりdurable overrideとして維持し、actual corpusのdrop/keep両側を回帰testへ固定した。
- **教訓**: 告知除外を先頭語だけへ限定せず、title途中の高信頼なframingもboundedに検出する。一方、`how`の存在だけでdurableと断定せず、snippetが告知定型文から始まる場合はoverrideを無効化し、具体的なprocedural evidenceだけを救済根拠にする。

### LL-453: fresh判定とpersisted raw contextの境界を分けない
- **事象**: Google Cloud Blogの2記事は、raw RSS snippetの280文字より後ろに`generally available`があり、fresh normalizeでは`knowledgeEligible:false`になった一方、artifactへ保存した280文字snippetから同じ判定を再現できず、PublisherのKnowledge stamp gateが失敗した。次runのprior restampは短縮済みsnippetだけで再判定し、正しい除外markerを消せる状態だった。
- **根本原因**: source-owned metadataをpre-truncation inputから計算し、監査・migration・prior mergeが読むpersisted inputは別の短い境界にしていた。restampも既存の明示的な除外をhelperへ渡す前に取り除いていた。
- **対策**: raw source contextを800文字の単一境界で一度だけ正規化し、fresh stampとartifact persistenceの両方へ使う。prior/migrationは既存`knowledgeEligible:false`を同じhelperへ渡し、具体的なdurable title/snippet evidenceがある場合だけ解除する。実Google Cloudの告知2件と隣接するdurable guide、fresh canonical merge、lossy prior migrationを回帰testへ固定した。
- **教訓**: raw inputから決定する保存済みpolicy fieldは、判定入力と再検証可能なpersisted evidenceを同一のbounded valueから導出する。lossy compaction後のmissing evidenceを反証として扱わず、明示的な除外を消す場合は保存済みinput内の肯定的なcounter-evidenceを要求する。
