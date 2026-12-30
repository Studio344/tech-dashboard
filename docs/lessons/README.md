# Lessons Learned 索引

> `node scripts/lesson-checks.mjs index` で生成する。直接編集しない。

過去の障害と対策の全文を theme 別に置く。常時読み込まず、触る領域の file だけを読むか、`LL-xxx` で検索する。

## 追記の手順

1. 該当 theme の file 末尾へ `### LL-xxx: 題名` と事象・根本原因・対策・教訓を書く。番号は索引の最大値の次を使う。
2. `scripts/lesson-checks.registry.json` に分類を足す。`guarded` は守っているテストを、`manual` は機械検査できない理由を書く。
3. source の文字列で検査できる教訓は `new` とし、`scripts/lesson-checks.rules.json` に規則と違反サンプルを足す。
4. 恒久ルールにすべきものは `docs/rules/README.md` に R-xxx として足す。古くなった教訓とルールは更新または削除する。
5. `node scripts/lesson-checks.mjs index` と `npm test -- tests/lesson-checks.test.ts` を実行し、コードの修正と同じ commit に含める。

## theme

| file | 範囲 | 件数 |
|---|---|---|
| [deploy-cloudflare.md](deploy-cloudflare.md) | Cloudflare Pages / Worker の deploy、build、incremental serving | 26 |
| [worker-queue.md](worker-queue.md) | Worker、Queue consumer、KV、要約 backlog | 48 |
| [publisher-ci.md](publisher-ci.md) | Publisher、CI workflow、fingerprint | 33 |
| [data-schema.md](data-schema.md) | data/ の schema、archive、stats、migration | 41 |
| [sources-taxonomy.md](sources-taxonomy.md) | 収集元、keyword filter、カテゴリ、Knowledge 適格性 | 41 |
| [summary-content.md](summary-content.md) | 要約・本文・題名・対話の品質 | 27 |
| [search-seo-feeds.md](search-seo-feeds.md) | 検索、sitemap、metadata、RSS / JSON feed | 30 |
| [ui-layout.md](ui-layout.md) | layout、responsive、表示密度、指標の見せ方 | 86 |
| [ui-interaction-a11y.md](ui-interaction-a11y.md) | 操作、focus、読み上げ、motion | 39 |
| [i18n.md](i18n.md) | 日英表示、時刻と言語の表記 | 16 |
| [testing.md](testing.md) | unit / E2E の書き方と実行 | 51 |
| [git-agent-ops.md](git-agent-ops.md) | Git、hook、secret、agent の作業手順 | 43 |
| [privacy-reactions.md](privacy-reactions.md) | 同意、広告、リアクション API | 22 |

## 検査の状態

| 状態 | 意味 | 件数 |
|---|---|---|
| 既存テスト | 既存の test / hook / CI が違反を検出する | 374 |
| 静的検査 | `scripts/lesson-checks.mjs` が違反を検出する | 60 |
| 人が判断 | 判断や運用手順で、機械検査できない | 62 |
| 対象消滅 | 対象のコードや方針がもう無い | 7 |

## 全教訓

| ID | 教訓 | file | 状態 | 根拠 |
|---|---|---|---|---|
| LL-001 | Direct Upload の Pages project は Git Integration に変換不可 | deploy-cloudflare | 人が判断 | Cloudflare Pages project の作成方式は外部サービス側の設定で、リポジトリの文字列からは判定できない |
| LL-002 | Pages project 削除前に custom domain を外す | deploy-cloudflare | 人が判断 | Cloudflare API での project 削除手順 (運用手順) |
| LL-003 | `root_dir=web` build から repo root の runtime を import しない | deploy-cloudflare | 静的検査 | web/src と web/functions からの harness/worker import は現在 0 件。CI の web-build は npm 依存を持つ module を引いた時しか落ちず、import 自体を禁止する検査は無い |
| LL-004 | GitHub Actions は本リポジトリの billing で起動できない | publisher-ci | 対象消滅 | GitHub Actions に依存しない構成という対策は廃止済み。現在は .github/workflows/publisher.yml と .github/workflows/ci.yml が本番経路で、残る教訓 (成功 run の確認) は運用手順 |
| LL-005 | デプロイ完了報告前に実 URL を叩く | deploy-cloudflare | 既存テスト | tests/production-health.test.ts:335 (公開 URL が commit 済み index snapshot を出すことを health:prod が要求) |
| LL-006 | 同名 project の subdomain は再利用される | deploy-cloudflare | 人が判断 | Cloudflare の subdomain 再付与という外部サービスの挙動 |
| LL-007 | テスト PASS と Cloudflare Pages build PASS は別ゲート | deploy-cloudflare | 既存テスト | tests/worker-config.test.ts:337 (CI web-build job の build:web) と tests/worker-config.test.ts:468 (pre-push の build:web) |
| LL-008 | 長文生成 backfill は timeout / concurrency / model fallback を用意する | worker-queue | 既存テスト | tests/worker-anthropic-client.test.ts:146 (生成 client へ per-call timeout を渡す)、モデルは tests/worker-config.test.ts:104 |
| LL-009 | 巨大 `data/index.json` の merge conflict は構造マージと単一 backfill で処理する | git-agent-ops | 静的検査 | scripts/run-publisher.ts:671 と scripts/publisher-impact.ts:561 は maxBuffer 指定済みだが、外すことを検知する検査は無い。重複起動の確認手順は manual |
| LL-010 | 許可モデルでも Copilot endpoint の利用可否を小 batch で確認する | summary-content | 人が判断 | bulk 実行前に 1 件で endpoint の利用可否を試す運用手順 |
| LL-011 | secret を読む確認は subagent に委譲しない | git-agent-ops | 人が判断 | secret を読む作業を subagent へ委譲しないという運用判断 |
| LL-012 | backfill は最新 `origin/main` の data を基準に実行する | git-agent-ops | 人が判断 | backfill 前に origin/main との差を確認する運用手順 |
| LL-013 | pre-push の Worker deploy は明示 opt-in にする | deploy-cloudflare | 既存テスト | tests/worker-config.test.ts:22 (pre-push から RUN_WORKER_DEPLOY != 1 の判定行が消えると snippet 抽出が throw する) |
| LL-014 | quality-audit の鮮度は collectedAt 基準にする | sources-taxonomy | 既存テスト | tests/quality-audit.test.ts:63 |
| LL-015 | data merge / Worker merge は canonical URL で dedupe する | data-schema | 既存テスト | tests/data-schema.test.ts:1105 |
| LL-016 | 日付なし collector は dashboard 上位を汚染しないようにする | sources-taxonomy | 既存テスト | tests/vscode-updates.test.ts:24 と tests/daily-summary.test.ts:71 |
| LL-017 | secret scan は `.gitignore` だけに依存しない | git-agent-ops | 静的検査 | pre-push 側は tests/pre-push-data-freshness.test.ts:291 で保護済みだが、pre-commit の --staged scan を外しても落ちるテストは無い |
| LL-018 | secret / branch safety は実行 subagent に委譲しない | git-agent-ops | 人が判断 | secret / branch 操作を親エージェントが担うという運用判断 |
| LL-019 | モバイル固定導線は専用 E2E で遷移と focus を検証する | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:8245 (mobile viewport で tabbar 遷移、menu、Search focus を操作) |
| LL-020 | production Worker の publish 経路を local harness と別に検証する | publisher-ci | 既存テスト | tests/data-schema.test.ts:263 (Publisher が index だけを更新すると stats/archive との generatedAt 乖離で落ちる) |
| LL-021 | Worker の複数 data file 更新は 1 commit にまとめる | publisher-ci | 既存テスト | tests/publisher-runner.test.ts:389 (1 つの data commit に含める) と tests/worker-config.test.ts:182 (workflow の単一 commit) |
| LL-022 | カテゴリ推移グラフは `data/stats.json` を単一情報源にする | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:6626 (sidebar とカテゴリカードの trend 一致) |
| LL-023 | Sources と Status は運用確認面として分離しない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:6582 |
| LL-024 | listing scraper は空 summary と日付欠落を publish しない | data-schema | 既存テスト | tests/data-schema.test.ts:446 と tests/anthropic-collector.test.ts:5 |
| LL-025 | summary cache と live index の乖離を完了前に解消する | data-schema | 既存テスト | tests/data-schema.test.ts:481 と tests/apply-summary-cache-cli.test.ts:60 |
| LL-026 | LLM body backfill が特定 URL で詰まっても filler を index に戻さない | summary-content | 既存テスト | tests/apply-summary-cache-cli.test.ts:162 と tests/data-schema.test.ts:542 |
| LL-027 | CI success 後も stale Worker が invalid data を再投入する | publisher-ci | 既存テスト | tests/worker-content-fallback.test.ts:24 (publisher 側 fallback) と tests/data-schema.test.ts:446 |
| LL-028 | 「少なくとも 1 言語」 gate は JA UI で空欄表示を防げない | i18n | 既存テスト | tests/worker-content-fallback.test.ts:24 と tests/data-schema.test.ts:446 |
| LL-029 | title も bilingual 表示を保証する (EN UI でタイトル空白) | i18n | 静的検査 | helper 自体は tests/web-data.test.ts:629、一覧の空欄は tests/e2e/smoke.spec.ts:11526 で保護。ただし他の component / page が fallback 無しの titleForLang を直接描画することは検知されない |
| LL-030 | `export { ... } from "./..."` はローカル binding を作らない (Worker summarize 全失敗) | worker-queue | 静的検査 | worker/src/index.ts:1078 付近のコメントで注意しているだけ。CI の typecheck は root と worker/ のみで worker-summarizer / worker-body は対象外 |
| LL-031 | Worker wall-time に opus 4.7 の長文生成が収まらない | worker-queue | 人が判断 | 見出しのみで本文 (事象・対策・教訓) が無く、検査対象の契約を特定できない |
| LL-032 | 日次バーが Purge で縮むのは PER_SOURCE_CAP と hot tier 未 archive の合わせ技 | data-schema | 静的検査 | tests/history-core.test.ts:68 は option の動作だけを検証し、呼び出し側 (worker/src/index.ts:967、harness/publishers/archive-builder.ts:57) が includeHot を渡すことは未検査 |
| LL-033 | cron `scheduled()` 内では `ctx.waitUntil` ではなく `await` で実行する | worker-queue | 既存テスト | tests/worker-config.test.ts:90 (Worker cron は Publisher の dispatch だけで、harness を載せない) |
| LL-036 | Worker subrequest 上限超過の真因は archive Contents API ループ | worker-queue | 既存テスト | tests/worker-config.test.ts:90 (収集と archive 処理を Worker cron へ戻せない)。実測の手順は manual |
| LL-037 | Worker での summarize は CPU 時間 30s 上限に阻まれる | worker-queue | 既存テスト | tests/worker-config.test.ts:85 (Worker は bridge のみ、cpu_ms 指定なし) と tests/worker-config.test.ts:98 |
| LL-038 | Queue consumer の cache.v1 blob R/M/W は 30s CPU 予算を食う | worker-queue | 静的検査 | tests/kv-cache-key.test.ts:15 は key の形だけを検証。consumer が legacy の cache.v1 blob へ書き戻すことを止める検査は無い (現在の書き込みは 0 件) |
| LL-042 | per-URL KV を全エントリで読むと 1000 subrequest/inv を簡単に超える | worker-queue | 既存テスト | tests/worker-queue.test.ts:138 (lookup 不要 entry を除外) と tests/worker-config.test.ts:128 (KV_LOOKUP_CAP) |
| LL-043 | Workers KV 書き込みは 1000/day (free tier) の日次上限がある | worker-queue | 静的検査 | 件数上限は tests/worker-config.test.ts:157 で保護済み。日次上限エラーを ack する分岐は、worker-summarizer/src/index.ts 側を tests/worker-summary-requeue-guard.test.ts の「summarizer stops generating once the daily KV write cap is reached」が検証する。worker-body/src/index.ts 側にはテストが無い |
| LL-044 | archive / stats の主キーは ID ではなく canonical URL にする | data-schema | 既存テスト | tests/data-schema.test.ts:1118 と tests/history-core.test.ts:93 |
| LL-045 | feed に per-item 日付が無い source は collector で URL から実日付を取りに行く | sources-taxonomy | 既存テスト | tests/data-schema.test.ts:404 |
| LL-046 | モバイル固定 UI は DOM 子要素数と CSS 列数を二重管理しない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:8336 (5 項目の数・幅・右端と横スクロールなしを検証) |
| LL-047 | web build と Playwright webServer build を並列実行しない | testing | 人が判断 | 同じ web/dist を触る build と Playwright を並列実行しないという作業手順 |
| LL-048 | ページ上部バナーは個別カードではなく共通 PageHero にする | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:5681 |
| LL-049 | Categories は詳細カードだけでなく compact directory を先に置く | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:6172 |
| LL-050 | mobile で header nav の一部を page top に残さない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:8302 |
| LL-051 | top-level Archive にだけ breadcrumb が出る不一致を防ぐ | ui-layout | 対象消滅 | 方針が逆転済み。tests/e2e/smoke.spec.ts:5912 は home 以外の全 route に breadcrumb を要求し、web/src/pages/archive/index.astro:85 も breadcrumb を渡す |
| LL-052 | top-level PageHero は width / KPI grid を揃える | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:5864 |
| LL-053 | ナビ項目が増えても direct shortcut と secondary destination を分ける | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:8336 |
| LL-054 | direct shortcut は hamburger の active state / menu item から除外する | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:8361 と tests/e2e/smoke.spec.ts:8443 |
| LL-055 | broad feed は source registry で絞り、既存 data も同時修復する | sources-taxonomy | 既存テスト | tests/data-schema.test.ts:866 と tests/data-schema.test.ts:899 |
| LL-056 | Categories 表示は live index を主指標にし、archive stats を前面に出しすぎない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:6184 |
| LL-057 | カテゴリは parent group + child category + tags の3層で表示する | sources-taxonomy | 人が判断 | 大カテゴリ / 子カテゴリ / tag の粒度をどう分けるかという分類設計の判断 |
| LL-058 | 修正の回帰は「完了前の自己批判」でしか防げない | git-agent-ops | 人が判断 | 完了前の自己批判という作業手順 (.claude/skills/self-critique/SKILL.md) |
| LL-059 | 競争力はテストだけでなく persona journey で検証する | testing | 人が判断 | persona 視点での回遊レビューという判断作業 |
| LL-060 | worktree secret scan は未追跡ディレクトリをファイルとして読まない | git-agent-ops | 静的検査 | scripts/scan-secrets.mjs:176 に判定はあるが、tests/ に scanner 自体のテストは無い |
| LL-061 | 空欄 0 件でも deterministic fallback backlog は品質 debt として可視化する | summary-content | 既存テスト | tests/quality-audit.test.ts:383 |
| LL-062 | KV_LOOKUP_CAP=60 が fallback の永続化を引き起こす (Queue starve) | worker-queue | 既存テスト | tests/worker-queue.test.ts:152 |
| LL-063 | モバイル下部タブは主要導線に絞り、overflow UI には min-width:0 と fallback を持たせる | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:8332 (横スクロールなし) と tests/e2e/smoke.spec.ts:8803 (画像 fallback)。中央 Timeline ボタンの構成は LL-053 で廃止済み |
| LL-064 | OGP 画像バックフィルは YouTube は deterministic URL、その他は og:image/twitter:image 抽出で対応 | data-schema | 既存テスト | tests/worker-og-image.test.ts:95 と tests/worker-og-image.test.ts:113。元の scripts/fetch-missing-ogp.mjs は削除済み |
| LL-065 | archive の hot tier entry は summaryJa/summaryEn も除去してファイルサイズを管理する | data-schema | 既存テスト | tests/archive-evergreen-retention.test.ts:62 と tests/data-schema.test.ts:1174 |
| LL-066 | 高ボリュームソースはカテゴリを独占しないよう perSourceCap とカテゴリキャップを併用する | sources-taxonomy | 既存テスト | tests/data-schema.test.ts:888 |
| LL-067 | titleEn 欠落は summaryEn の先頭文から抽出して補完できる | i18n | 既存テスト | tests/fill-title-en-cli.test.ts:77 |
| LL-068 | モバイル中央アクションは同列配置のまま強調する | ui-layout | 対象消滅 | 中央の強調ボタン .mobile-home は web/src に存在しない (grep 0 件)。tabbar は同列 5 項目 |
| LL-069 | visual audit は duplicate controls と broken image fallback を直接検証する | ui-layout | 静的検査 | tests/e2e/smoke.spec.ts:8803 は home の featured / card だけが対象。他 component に onerror の無い外部画像を足しても検知されない |
| LL-070 | mobile first-view は「壊れていない」だけでなく余白量を測る | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:8880 |
| LL-071 | mobile 通常カードのサムネイルは補助情報として扱う | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:2959 |
| LL-072 | UX merge で data artifact を古い状態へ巻き戻さない | data-schema | 既存テスト | tests/data-schema.test.ts:239 と tests/data-schema.test.ts:263 |
| LL-073 | taxonomy 修正後に Worker を deploy しないと古い分類で再汚染される | deploy-cloudflare | 既存テスト | tests/publisher-runner.test.ts:77 (deploy 済み fingerprint が古いと Publisher が停止) |
| LL-074 | Pending AI summaries must not occupy decision-critical slots | summary-content | 既存テスト | tests/web-data.test.ts:982 と tests/web-data.test.ts:489 |
| LL-075 | Queue summarizer prompt must fit Worker time/token budget | worker-queue | 既存テスト | tests/worker-parse.test.ts:65 と tests/worker-config.test.ts:108 |
| LL-076 | Queue round-robin must advance by the enqueue cap, not by one entry | worker-queue | 既存テスト | tests/worker-queue.test.ts:530 |
| LL-077 | Source keyword filters must also clean previously merged entries | sources-taxonomy | 既存テスト | tests/worker-taxonomy.test.ts:45 |
| LL-078 | Decorative motion must still pass reduced-motion and focus semantics | ui-interaction-a11y | 静的検査 | tests/e2e/smoke.spec.ts:3026 は home の動きだけが対象。他 component に無限 animation を足しても検知されない |
| LL-079 | Queue-only Workers still need a fetch health endpoint | worker-queue | 既存テスト | tests/worker-queue.test.ts:654 と tests/worker-body.test.ts:412 |
| LL-080 | Repeated summarizer retries need producer-side cooldown | worker-queue | 既存テスト | tests/worker-queue.test.ts:430 |
| LL-081 | テストのノイズ検出語と registry の excludeKeywords を単一ソース化する | sources-taxonomy | 既存テスト | tests/data-schema.test.ts:899 |
| LL-082 | ローカル e2e の TickerBar テストはデータ鮮度依存で誤検知する | testing | 既存テスト | tests/worker-config.test.ts:430 (reuseExistingServer: false)。件数前提は tests/e2e/smoke.spec.ts:604 で count ガード済み |
| LL-083 | DailySummary の「LAST 7 DAYS」が stats プロップ未渡しで publishable-live fallback に潰れ、収集停止に見えた | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:2487 |
| LL-084 | カテゴリ trend/sparkline は live index ではなく stats.byDay を集計源にする (LL-083 の兄弟) | ui-layout | 静的検査 | tests/e2e/smoke.spec.ts:6626 は表示面どうしの一致だけを見るため、共有 helper の集計源が live index に戻っても通る |
| LL-085 | 増分 stats の rolling 30d は drift するので last30d ≤ total を clamp する | data-schema | 既存テスト | tests/data-schema.test.ts:1061 (全統計を live + archive の再集計と照合) と tests/worker-stats.test.ts:205。増分更新の buildIncrementalStats は廃止済み |
| LL-086 | ベストプラクティス知見ソースは evergreen 蓄積にし、feed の実在を curl で先に確認する | sources-taxonomy | 既存テスト | tests/half-life.test.ts:24 と tests/data-schema.test.ts:936。feed の実在確認は manual |
| LL-087 | 「記事が更新されない」の主因は表示バグで、要約バックログは Worker Queue に任せる (ローカル一括 drain は巻き戻し危険) | git-agent-ops | 人が判断 | 原因の切り分けと、ローカル一括 drain を採らない運用判断 |
| LL-088 | drain throttle は ENQUEUE_MAX_NEW ではなく KV_LOOKUP_CAP が subrequest を食う (sendBatch は1 subrequest) | worker-queue | 既存テスト | tests/worker-config.test.ts:154 (KV_LOOKUP_CAP >= ENQUEUE_MAX_NEW) |
| LL-089 | 編集前に対象ファイルが HEAD と一致するか確認する (stale working tree が LL を巻き戻す) | git-agent-ops | 人が判断 | commit 前に git diff で意図しない削除を確認する作業手順 |
| LL-090 | Featured/Top を低シグナル release が独占する (importance 過大付与 + 単純な最新 imp3 選択) | summary-content | 既存テスト | tests/e2e/smoke.spec.ts:3008 と tests/release-signal.test.ts:87 |
| LL-091 | lane ページに Timeline サイドバー + 重い EntryCard を流用すると破綻する | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:11912 |
| LL-092 | ユーザー提示の「知見をキャッチしたい」は URL そのままでなく適切な公式 feed に翻訳する | sources-taxonomy | 既存テスト | tests/source-filter.test.ts:844 and :853 (evergreen config + Google Cloud filters); choosing the right feed URL itself stays manual |
| LL-093 | 「空白を消す」に振りすぎて殺風景化 + Astro scoped style はコンポーネント境界を跨がない | ui-layout | 静的検査 | KnowledgeCard.astro owns the .kg-* card elements; knowledge.astro only owns .kg-src-id/.kg-src-favicon/.kg-head-favicon (web/src/pages/knowledge.astro:411) |
| LL-094 | 画像が無いカードに大きな fallback artwork を出すのは逆に無駄 + image フィールドの型を確認する | ui-layout | 静的検査 | image is an object ({src,...}); existing uses all go through .src (web/src/components/KnowledgeCard.astro:40) |
| LL-095 | ナビ位置 (左/右) はサイト全体で揃える + lane rail は簡素にしない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:11561 |
| LL-096 | サムネ有無でカードの寸法を変えない (一覧は全カード同一レイアウト) | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:12030 |
| LL-097 | Knowledge ソースの多様性を AI 各社以外のエンジニアリング知見に広げる | sources-taxonomy | 既存テスト | tests/source-filter.test.ts:845 (aws-ml-blog / meta-engineering / netflix-techblog stay evergreen); finding further sources is manual |
| LL-098 | Knowledge は収集済みでも AI 要約待ちで表示されない (evergreen を要約キュー優先にする) | worker-queue | 既存テスト | tests/worker-queue.test.ts:374 |
| LL-099 | RSS feed は最新 N 件しか返さない (ソース追加前の過去記事は構造的に収集不能) → 用語集で到達手段を補う | sources-taxonomy | 人が判断 | RSS window limits are external service behaviour; deciding what to curate is judgement |
| LL-100 | class の `display` は UA の `[hidden]{display:none}` を打ち消す → toggle/filter が無効化される | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:13729 (glossary counts rendered cards via offsetParent); other toggled elements are not covered generically |
| LL-101 | 「新着が追加されない」の主因は publishable-only 表示ゲート (収集済みの38%を非表示) — listable + クロス言語フォールバックで解消 | summary-content | 既存テスト | tests/web-data.test.ts:419 and :489 |
| LL-102 | 要約 backlog が drain しない真因は「merge 側 round-robin が 1件/時間」— enqueue 側だけ LL-076 で直し対称側を直し忘れていた | worker-queue | 静的検査 | tests/worker-queue.test.ts:528 only tests the roundRobinStart helper; a new hand-written one-item-per-hour window would pass |
| LL-103 | カテゴリ一覧は vendor グループ定義順でなくアルファベット順 + 絵文字アイコンにする (ナビは予測可能な順序を優先) | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:4074 and :12039 |
| LL-104 | 要約スタックの真因は summarizer の all-or-nothing 書き込み (body 未完で要約ごと破棄) | worker-queue | 既存テスト | tests/worker-queue.test.ts:1330 |
| LL-105 | 要約スタックの最深部は Copilot 認証失効 (IDE token expired) — `s:` KV キー 0 件で確定 | worker-queue | 対象消滅 | summarizer moved to the Claude API (tests/worker-anthropic-client.test.ts:198); no TOKEN_REFRESH_SKEW_MS or Copilot token cache remains in tracked files |
| LL-106 | 要約スタックの真因は「推論モデル × 長文本文要求」で API が choices:[] を返すこと（トークン/ヘッダは無実） | worker-queue | 既存テスト | tests/worker-queue.test.ts:853 |
| LL-107 | 要約バックログが drain しない真因は「本文必須の完了判定 vs 要約のみ生成」のミスマッチ | worker-queue | 既存テスト | tests/worker-queue.test.ts:190 and :267 |
| LL-108 | 「s: キー 0 件」は wrangler の local vs remote の罠 (--remote 必須)。summarizer は最初から正常だった | git-agent-ops | 静的検査 | no test checks --remote; current scripts pass it (scripts/kv-migrate.mjs:72, scripts/backfill-article-chats.mts:106) |
| LL-109 | Copilot device-flow の ghu_ は長命でトークン自動更新は不要だった（「8h 失効」は誤前提） | worker-queue | 対象消滅 | Copilot device-flow tooling was removed (LL-121 addendum); scripts/copilot-device-login.mjs is no longer tracked and generation uses ANTHROPIC_API_KEY |
| LL-110 | 増分 stats の totals も clamp する（allTime が live 件数を下回り CI red） | data-schema | 既存テスト | tests/data-schema.test.ts:1038 |
| LL-111 | GitHub API fetch に timeout が無く、publish 中の hang が "stuck pre-publish" を生む | worker-queue | 静的検査 | tests/worker-github-fetch.test.ts:79 covers only the helper. EXCLUDED because they violate today (real gap, not a legitimate exception): harness/collectors/rss.ts:198, harness/collectors/hn-algolia.ts:19, harness/collectors/vscode-updates.ts:117 fetch without a signal; remove the excludes once fixed |
| LL-112 | CI サイズ超過と「AI 要約が出ない」体感は同じ filler body が根源 — summary-first で両方解消 | summary-content | 既存テスト | tests/data-schema.test.ts:481 and tests/web-data.test.ts:463 |
| LL-113 | スクロールリビールは 1 要素に 1 機構だけ — IntersectionObserver と scroll-driven animation を二重がけしない | ui-interaction-a11y | 静的検査 | reveal is IntersectionObserver-only today (web/src/layouts/Portal.astro:2121); no test fails when a second mechanism or a negative margin is added |
| LL-114 | ページ別の max-width ハードコードはレイアウト drift を生む — 基底から継承して単一情報源にする | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:1544 |
| LL-115 | 記事全文(本文)の AI 生成は index ではなく別ファイル化 + クラウド常時生成 (body-file architecture) | data-schema | 既存テスト | tests/data-schema.test.ts:481 |
| LL-116 | 非同期 enrichment の「生成」と「反映 (merge)」は同一選択で対称化する (本文が生成されるのに反映されない) | worker-queue | 既存テスト | tests/worker-body-pipeline.test.ts:487 |
| LL-117 | クラウド enrichment の backlog が遅いときは「同一 worker contract のローカル一括 backfill」で加速する (body-file は additive merge なので安全) | worker-queue | 既存テスト | tests/worker-body.test.ts:573 (prompt contract); the local single-file backfill also refuses to run after shard migration (scripts/backfill-bodies.mjs:114) |
| LL-118 | 要約が「途切れて要約になっていない」真因は AI 未通過の生 snippet 機械切り (snippet-masquerade ゲート回避) — モデル問題ではなかった | summary-content | 既存テスト | tests/normalize.test.ts:48 |
| LL-119 | monorepo release feed の component タグは branding 漏れで "CLI" だけのタイトルになる | sources-taxonomy | 既存テスト | tests/normalize.test.ts:178 |
| LL-120 | 縮んではいけないロゴ/ticker 見出しは中間幅 (721-960px) で潰れる — 固定 + 中間 breakpoint で防ぐ | ui-layout | 静的検査 | tests/e2e/smoke.spec.ts:1820 checks header overlap and overflow but not that the logo keeps its width or stays on one line |
| LL-121 | ローカル要約 backfill は device-flow で ghu_ を発行する (gho_ は交換不可) | git-agent-ops | 対象消滅 | the lesson's own 2026-11-26 addendum; scripts/copilot-device-login.mjs and auth:* npm scripts no longer exist (package.json:7) |
| LL-122 | Timeline の「記事パネルが間延び」は右 rail 不在 — 既存の孤立 CSS を再利用し全 timeline 面に rail を設置 | ui-layout | 静的検査 | tests/e2e/smoke.spec.ts:1370 covers the home rail; an empty aside on another page is not checked generically |
| LL-123 | 生 source id (slug) の表示漏れは「カードだけ」直すと残る — 全 render spot を sweep する | i18n | 静的検査 | display goes through sourceLabel() (web/src/lib/source-meta.ts:139); no template-wide check for raw ids |
| LL-124 | Pages preview URLはbranch名やdeployment IDから推測しない | deploy-cloudflare | 人が判断 | preview URLs come from the Cloudflare PR comment/API at verification time |
| LL-125 | E2E は「先頭カード」を前提にしない。要件状態を持つカードを選んで検証する | testing | 人が判断 | whether a selector assumes a data state needs judgement; .first() is also used legitimately |
| LL-126 | Status の run 判定は hero/footer で単一 helper を共有し、同一ページ矛盾を E2E で検知する | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:11407 |
| LL-127 | 検証スキルは実行可能コマンドと現行ナビ不変条件に同期させる | git-agent-ops | 静的検査 | npm script 名の実在を検査する。ナビの不変条件との同期は人が確認する |
| LL-128 | グリッドの列再定義時は子要素の明示配置と境界幅検証を同時に行う | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:1989 |
| LL-129 | 短い ASCII keyword の substring 一致は `paid/air/trailer` を誤通過させ、token 境界だけでは `LLMs/agents/models` の正当複数形を落とす。filter/category 変更は fresh・prior merge・既存 artifact に対称適用する | sources-taxonomy | 既存テスト | tests/source-filter.test.ts:202 |
| LL-130 | broad tech-news feed は `keywordFilterScope: "title"` を明示しないと snippet が consumer title を relevance 通過させる | sources-taxonomy | 既存テスト | tests/source-filter.test.ts:798 |
| LL-131 | title-only 化は snippet false-positive を止める一方、model family / security / cloud service 語彙不足で高信頼 false-negative を作る | sources-taxonomy | 既存テスト | tests/source-filter.test.ts:705 |
| LL-132 | mutation CLI は no-arg も含めて fail-closed にし、同時 write は atomic rename で partial JSON を見せない | data-schema | 既存テスト | tests/clean-source-noise-cli.test.ts:64 and tests/fill-title-en-cli.test.ts:216; older one-shot scripts that overwrite directly are not covered |
| LL-133 | TS を import する CLI は repository の tsx 経由で起動し、Node20 smoke と docs/tests を一致させる | git-agent-ops | 静的検査 | 14 .mjs scripts in scripts/ import .ts modules and their launchers use tsx (package.json:13); web/scripts/preview.mjs also imports .ts but is started with plain node (web/package.json:10); nothing fails if one is switched to plain node |
| LL-134 | Truthful labels still mislead when identical words hide different semantics | ui-layout | 人が判断 | label semantics are judgement; no existing test for Featured/Top-3 source diversity was found |
| LL-135 | broad shared relevance に `code/tool/platform/processor` のような generic 単語を残すと consumer/automotive/marketing タイトルが通過する | sources-taxonomy | 既存テスト | tests/source-filter.test.ts:748 |
| LL-136 | verification skill は architecture contract が変わったら同時更新する | git-agent-ops | 人が判断 | keeping verification skills in step with architecture changes is a review procedure |
| LL-137 | filtered feed の `collectedAt` は source last-checked telemetry ではないので、quality audit は inactivity を Critical にしない | testing | 既存テスト | tests/quality-audit.test.ts:99 and :113 |
| LL-138 | target-language field を source-language fallback で埋めると provenance が壊れる。data mutator CLI は毎回 fail-closed + atomic write にする | i18n | 既存テスト | tests/fill-title-en-cli.test.ts:77 and :216 |
| LL-139 | body-file architecture 後はローカル harness の summarize も summary-only に揃える。queue/worker だけ直しても orchestrator が全件再処理する | summary-content | 既存テスト | tests/harness-summarize.test.ts:134 and :261 |
| LL-140 | taxonomy restamp / archive migration は downstream enrichment と related artifacts を上書きしない | data-schema | 既存テスト | tests/normalize.test.ts:427 and tests/clean-source-noise.test.ts:531 |
| LL-141 | raw filter を lossy normalization 後に fresh entries へ再適用すると valid article を落とす。collector contract には cap も含まれる | sources-taxonomy | 既存テスト | tests/worker-taxonomy.test.ts:204 and tests/hn-algolia.test.ts:83 |
| LL-142 | freshness の scope は article / source / run を分離して明示する | ui-layout | 既存テスト | tests/web-data.test.ts:294 and tests/quality-audit.test.ts:256 |
| LL-143 | shell helper の可搬性を前提にしない。宣言済みツールと portable scan を使う | git-agent-ops | 静的検査 | no current use of grep -P in tracked files outside the lessons document; hooks and skills run on macOS |
| LL-144 | lossy normalized prior では missing include だけで destructive drop しない | sources-taxonomy | 既存テスト | tests/source-filter.test.ts:100 and :173 |
| LL-145 | i18n toggle は heading だけでなく本文コンテナ自体を切り替える | i18n | 既存テスト | tests/e2e/smoke.spec.ts:4290 |
| LL-146 | multi-file mutator は per-file atomic では不十分。全出力を stage して batch rollback する | data-schema | 既存テスト | tests/clean-source-noise.test.ts:1149 |
| LL-147 | repair migration は input permissive / output strict を分けないと修復経路が到達不能になる | data-schema | 既存テスト | tests/clean-source-noise.test.ts:156 and :274 |
| LL-148 | Pagefind の近似候補を exact match 不在時に表示すると recovery state が偽装される | search-seo-feeds | 既存テスト | tests/e2e/smoke.spec.ts:10920 |
| LL-149 | 非空 summary に生成途中の junk が混ざると completion gate を通過する | summary-content | 既存テスト | tests/summary-quality.test.ts:18 and tests/harness-summarize.test.ts:230 |
| LL-150 | 後勝ちの重複 media query は非表示にした rail を再表示する | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:1370 |
| LL-151 | source freshness は選択記事の age ではなく source aggregate activity を参照する | ui-layout | 既存テスト | tests/web-data.test.ts:319 |
| LL-152 | subrequest budget は enrichment 合算と archive touched scope の両方で守る | worker-queue | 既存テスト | tests/worker-config.test.ts:141 and tests/worker-stats.test.ts:44 |
| LL-153 | HTML entity のまま保存した media URL は画像 CDN で 403 / text/plain になり ORB を起こす | sources-taxonomy | 既存テスト | tests/url.test.ts:29 |
| LL-154 | provider の既知 domain alias は canonical helper を全 pipeline で共有する | sources-taxonomy | 既存テスト | tests/url.test.ts:69 |
| LL-155 | dismiss 経路は 1 つの close contract に集約する | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:10998 and :11315 |
| LL-156 | archive migration は tier と canonical loser の enrichment sidecar を先に保全する | data-schema | 既存テスト | tests/clean-source-noise.test.ts:590 and :792 |
| LL-157 | multi-file transaction は committed marker を cleanup より先に永続化する | data-schema | 既存テスト | tests/clean-source-noise.test.ts:1446 and tests/clean-source-noise-cli.test.ts:97 |
| LL-158 | async search の close は世代 token で未完了 Promise を無効化する | search-seo-feeds | 既存テスト | tests/e2e/smoke.spec.ts:10956 and :10885 |
| LL-159 | subagent の read-only 指示は filesystem 境界ではない | git-agent-ops | 人が判断 | operational check of the worktree after a subagent finishes |
| LL-160 | health telemetry は snapshot 全体の完全性を先に検証する | testing | 既存テスト | tests/quality-audit.test.ts:200, :322 and :343 |
| LL-161 | focus 復帰は「opener が自分の副作用で消える」場合に可視 fallback を用意する | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:11355 |
| LL-162 | transaction journal と backup も target と同じ atomic contract で保護する | data-schema | 既存テスト | tests/clean-source-noise.test.ts:1390 and :1425 |
| LL-163 | migration transaction は recovery・read・write を同一の排他 ownership で囲む | data-schema | 既存テスト | tests/clean-source-noise.test.ts:1200 and :1249 |
| LL-164 | 品質不合格 cache は再生成対象にするだけでなく read path からも除外する | summary-content | 既存テスト | tests/harness-summarize.test.ts:153 |
| LL-165 | canonical URL key は hostname だけでなく非 default port を含む authority を保持する | sources-taxonomy | 既存テスト | tests/url.test.ts:47 |
| LL-166 | visual active と `aria-current="page"` は別の状態として判定する | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:8185 |
| LL-167 | bilingual DOM を検索 index に渡すときは title metadata を単一値で明示する | search-seo-feeds | 既存テスト | tests/e2e/smoke.spec.ts:4575 |
| LL-168 | 同じ data artifact を更新する migration/cache writer は共有 lock を使う | data-schema | 既存テスト | tests/clean-source-noise.test.ts:1273 and tests/apply-summary-cache-cli.test.ts:134 |
| LL-169 | body-file migration は index 本文を sidecar へ移してから strip する | data-schema | 既存テスト | tests/clean-source-noise.test.ts:978 |
| LL-170 | summary 品質 gate は元記事 title を含め、全 cache apply 経路へ対称適用する | summary-content | 既存テスト | tests/apply-summary-cache-cli.test.ts:60 and tests/summary-quality.test.ts:51 |
| LL-171 | 検索の Unicode 正規化と focus 復帰は script と起動経路を限定しない | search-seo-feeds | 既存テスト | tests/search-normalize.test.ts:9 and tests/e2e/smoke.spec.ts:8225 |
| LL-172 | broad-feed の security 語彙と run severity は境界ケースを end-to-end で固定する | sources-taxonomy | 既存テスト | tests/source-filter.test.ts:598 (0-day title), tests/worker-run-health.test.ts:57 (all sources failed = err) |
| LL-173 | custom agent の権限は mode と runtime tool の両方で設計する | git-agent-ops | 静的検査 | no test reads agent tool grants (tests/pr-branch-flow.test.ts:72 covers only branch flow) |
| LL-174 | CI の頻発失敗は artifact 上限、Worker fan-out、browser wait を別々に制御する | publisher-ci | 既存テスト | tests/worker-config.test.ts:621 (six batches), tests/data-schema.test.ts:598 and :554 (body retention and byte limits) |
| LL-175 | summary-only consumer は timeout と token budget も短い contract に揃える | worker-queue | 既存テスト | tests/worker-config.test.ts:101 (timeout / token budget pinned to the current Claude contract) |
| LL-176 | fixed mobile navigation の視覚位置と DOM / keyboard 順序を分離しない | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:8325 |
| LL-177 | operational status は表示文、programmatic scope、クリック領域を同じ意味単位にする | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:5053 (distinct scopes), tests/e2e/smoke.spec.ts:1170 (footer backlog) |
| LL-178 | rotating UI の E2E は DOM 先頭ではなく安定した操作面を選ぶ | testing | 静的検査 | no lint covers E2E selectors or the retry count |
| LL-179 | session 追跡型の PR tool は 2 本目の branch を自動で対象にしない | git-agent-ops | 人が判断 | operational use of a session-bound PR tool |
| LL-180 | 完成した model response でも未エスケープ引用符 1 組で全要約を破棄し得る | summary-content | 既存テスト | tests/worker-parse.test.ts:144 and :160 |
| LL-181 | 単一 entry の content failure と consumer runtime failure を同じ 503 にしない | worker-queue | 既存テスト | tests/worker-queue.test.ts:735 |
| LL-182 | health endpoint は binding を参照する前に存在確認する | worker-queue | 既存テスト | tests/worker-queue.test.ts:765 |
| LL-183 | source format と source authority を同じ badge で表現しない | sources-taxonomy | 既存テスト | tests/e2e/smoke.spec.ts:11438 |
| LL-184 | native dialog でも focus containment と復帰を操作経路ごとに検証する | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:8491 and :11355 |
| LL-185 | first-view の判断密度は先頭位置ではなく判断面の末端まで測る | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:4838 and :9064 |
| LL-186 | 検索の自然言語 intent と表示 label は taxonomy metadata を単一情報源にする | search-seo-feeds | 既存テスト | tests/e2e/smoke.spec.ts:10637 |
| LL-187 | static preview の E2E は変更後の build artifact を先に更新する | testing | 既存テスト | tests/worker-config.test.ts:430 (reuseExistingServer: false); choosing the right worktree stays procedural |
| LL-188 | Chrome DevTools MCP の profile lock は既存 browser process を特定して解消する | git-agent-ops | 人が判断 | local browser process handling |
| LL-189 | worktree secret scan と unit test は一時 directory を共有し得るため逐次実行する | testing | 人が判断 | order in which an operator runs commands |
| LL-190 | accessible name は visible label を置換せず補助説明を分離する | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:4091 (sidebar links have no aria-label), tests/e2e/smoke.spec.ts:4996 (focus anchor); general token contrast is not covered |
| LL-191 | 外部 favicon endpoint は Cookie、browser issue、全 render spot の実解像度まで監査する | ui-layout | 静的検査 | tests/web-favicon.test.ts:7 checks only the helper and tests/e2e/smoke.spec.ts:11490 only the article byline |
| LL-192 | Astro template の helper 移行は全 callsite 検索と production build で検証する | testing | 既存テスト | .github/workflows/ci.yml:159 and scripts/git-hooks/pre-push:107 (production Astro build) |
| LL-193 | Pagefind の exact search は上位 N 件の近似候補だけを hydrate しない | search-seo-feeds | 既存テスト | tests/e2e/smoke.spec.ts:10144 and :10623 |
| LL-194 | mutable release alias は観測済み slug だけでなく alias family 全体を除外する | sources-taxonomy | 既存テスト | tests/source-filter.test.ts:28, tests/web-data.test.ts:1014 |
| LL-195 | ranking の表示根拠は実スコアと同じ helper から導出する | ui-layout | 既存テスト | tests/web-data.test.ts:1065 |
| LL-196 | taxonomy classifier は汎用 framework 名だけで業界分類へ昇格させない | sources-taxonomy | 既存テスト | tests/normalize.test.ts:254 (PyTorch tutorial stays local-llm) |
| LL-197 | read-only QA agent に repository artifact を生成する gate を要求しない | git-agent-ops | 静的検査 | no test reads techdb-qa-engineer.agent.md |
| LL-198 | touch target の製品基準は mobile 実寸テストまで配線する | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:8914 |
| LL-199 | Pagefind の category result は indexed page ではなく canonical destination へ正規化する | search-seo-feeds | 静的検査 | tests/e2e/smoke.spec.ts:10637 mocks only canonical /c/{slug}/ URLs, so losing the /page/{n}/ normalization is not caught |
| LL-200 | harness の実測 CPU は Free plan 10ms 上限を超え、成功 run は 0.6-1.6 秒を使う | worker-queue | 既存テスト | tests/worker-config.test.ts:81 |
| LL-201 | repository 修正と Worker deploy の間に stale publisher が data を再汚染する | publisher-ci | 既存テスト | tests/worker-publisher-contract.test.ts:61 and :301 |
| LL-202 | generatedAt を全 JSON で無視すると metadata artifact だけ時刻が止まる | publisher-ci | 既存テスト | tests/worker-publisher-contract.test.ts:377 and :382 |
| LL-203 | 複数 file の apply_patch は後段 hunk 失敗前の変更を保持する | git-agent-ops | 人が判断 | behaviour of a patch tool |
| LL-204 | `npm exec --prefix` は Wrangler の config 探索 cwd を切り替えない | deploy-cloudflare | 静的検査 | no test or hook checks this launch form |
| LL-205 | publisher contract は start 時だけでなく commit の親 SHA でも再検証する | publisher-ci | 既存テスト | tests/worker-publisher-contract.test.ts:83 and :184 |
| LL-206 | worktree 全量 scanner と一時 file を作る test を並列実行しない | testing | 人が判断 | order in which an operator runs commands (same topic as LL-189) |
| LL-207 | taxonomy migration が live tags を変えたら archive の同一記事へ同期する | data-schema | 既存テスト | tests/data-schema.test.ts:352, tests/clean-source-noise.test.ts:521 |
| LL-208 | stale publisher の commit 拒否だけでは Queue / KV の副作用を防げない | worker-queue | 既存テスト | tests/worker-queue.test.ts:81 and :935, tests/worker-body.test.ts:214 |
| LL-209 | Pagefind build の timeout は実測時間と job 全体の予算に余裕を持たせる | publisher-ci | 静的検査 | tests/worker-config.test.ts:299 covers the CI job timeouts, but not the Playwright webServer timeout |
| LL-210 | data migration 後も全 artifact の U+FFFD を schema gate で検出する | data-schema | 既存テスト | tests/data-schema.test.ts:344 and :532 |
| LL-211 | contract 一致だけでは publisher の data snapshot race を閉じない | publisher-ci | 既存テスト | tests/worker-publisher-contract.test.ts:223 and :252 |
| LL-212 | Workers Free では Paid CPU limitを宣言できず、heavy publisherをNode jobへ移す必要がある | worker-queue | 既存テスト | tests/worker-config.test.ts:81 |
| LL-213 | publish前のQueue/KV副作用はdata commitと分離し、push成功後だけflushする | publisher-ci | 静的検査 | tests/publisher-runner.test.ts:164 covers an aborted harness, but no test checks that the workflow flushes only after a successful push |
| LL-214 | effect-only runもimmutable snapshot CASを通す | publisher-ci | 既存テスト | tests/worker-publisher-contract.test.ts:139, tests/publisher-runner.test.ts:145 and :419 |
| LL-215 | contract の許可拡張子を増やしたら negative fixture も未対応拡張子へ更新する | testing | 既存テスト | tests/worker-publisher-contract.test.ts:329 (fails if the fixture extension becomes allowed) |
| LL-216 | secret scanner が credential assignment と解釈する変数名を避ける | git-agent-ops | 既存テスト | scripts/git-hooks/pre-commit:17 (staged secret scan blocks the commit) |
| LL-217 | publisher の早期終了は final CAS と副作用破棄を迂回させない | publisher-ci | 既存テスト | tests/worker-publisher-contract.test.ts:177, tests/publisher-runner.test.ts:164 |
| LL-218 | production health は dry-run を成功実行に数えず aggregate source telemetry を検証する | publisher-ci | 既存テスト | tests/production-health.test.ts:149 and :269 |
| LL-219 | trust / status 表示は visual class だけでなく metadata と accessible relationship を揃える | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:5009 and :11467 |
| LL-220 | deploy認証のHTML 521はcredential再発行前にprovider API障害を確認する | deploy-cloudflare | 人が判断 | diagnosis of an external provider outage |
| LL-221 | 複数状態を検証するE2Eは先頭記事でなく必要状態のカードを選ぶ | testing | 人が判断 | whether a locator guarantees the needed state depends on what each test asserts |
| LL-222 | staged rolloutは特定ログでなく旧writerのpublish不能を実測する | deploy-cloudflare | 人が判断 | staged rollout procedure and live measurement |
| LL-223 | in-place checkout の並行 Git 操作は別 turn の変更を main へ持ち込む | git-agent-ops | 既存テスト | tests/protected-branch-guard.test.ts:73, :96, :137 and :145 |
| LL-224 | hook installer は `.git/hooks` へコピーせず `core.hooksPath` を切り替える | git-agent-ops | 静的検査 | no test reads scripts/install-hooks.sh |
| LL-225 | mobile grid の stretch と広すぎる sticky selector はカードと補助 panel を同時に壊す | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:6410 and :12131 |
| LL-226 | uniform card height は画像なし entry の placeholder slot を要求しない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:12020 and :12179 |
| LL-227 | state transition の E2E locator は変化前 class や label ではなく安定 identity へ固定する | testing | 人が判断 | whether a class or label changes during a test cannot be decided from the selector text |
| LL-228 | 条件付き UI の E2E は対象状態の存在と breakpoint 行列を fail-closed で検証する | testing | 既存テスト | tests/e2e/smoke.spec.ts:12036, :12037, :12083 and :12123 for the Knowledge case; other conditional tests need review |
| LL-229 | お気に入りを設計する前に記事 route の保持契約を確認する | privacy-reactions | 人が判断 | product scoping decision about content retention |
| LL-230 | Astro frontmatter import は browser script の binding にならない | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:12329 (controls become enabled in the browser) |
| LL-231 | async toggle の native disabled は focus を失わせる | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:12460 |
| LL-232 | public API の設定名と response envelope は exact contract test で固定する | privacy-reactions | 既存テスト | tests/reactions-api.test.ts:21 and :307 |
| LL-233 | third-party script loader は失敗した element と cached Promise を両方破棄する | privacy-reactions | 既存テスト | tests/e2e/smoke.spec.ts:13607 |
| LL-234 | request body の上限は全文 buffer 後でなく stream read 中に適用する | privacy-reactions | 既存テスト | tests/reactions-api.test.ts:666 |
| LL-235 | sibling action を持つ card は親を interaction group にし、reaction と保存を操作地点で区別する | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:12431 and :12323 |
| LL-236 | Turnstile の idempotency key を client input にしない | privacy-reactions | 既存テスト | tests/reactions-api.test.ts:215 |
| LL-237 | direct-entry control は visible context、動的言語、unavailable hit area を一体で検証する | privacy-reactions | 既存テスト | tests/e2e/smoke.spec.ts:13162 and :12595 |
| LL-238 | 検証コマンドは repository の runner と専用検索 tool を使う | testing | 静的検査 | no test or hook checks for a direct test runner launch |
| LL-239 | optional reaction は状態、意味、回復、件数境界を1つの製品契約として磨く | privacy-reactions | 既存テスト | tests/e2e/smoke.spec.ts:12194 and :13129 |
| LL-240 | popover の author display は閉状態を上書きするため明示 hidden contract を持たせる | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:12484, tests/reactions-client.test.ts:90 |
| LL-241 | sticky header がある hash navigation は実測済み target offset と選択状態を持たせる | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:12066 and :12077 |
| LL-242 | async mutation の失敗再同期は後続操作の世代を上書きしない | privacy-reactions | 既存テスト | tests/e2e/smoke.spec.ts:12757 |
| LL-243 | archive enrichment の union merge 後は final live taxonomy へ完全同期する | data-schema | 既存テスト | tests/history-core.test.ts:300 and :323, tests/data-schema.test.ts:352 |
| LL-244 | push の HTTP/2 framing failure は remote ref を照合してから HTTP/1.1 で再試行する | git-agent-ops | 人が判断 | recovery procedure for a transport failure |
| LL-245 | 匿名 identity の初回確立を mutation と同じ request にしない | privacy-reactions | 既存テスト | tests/reactions-api.test.ts:316 and :565, tests/e2e/smoke.spec.ts:13497 |
| LL-246 | local D1 は config、database ID、persist path、compatibility date を揃える | privacy-reactions | 静的検査 | no test reads web/wrangler.reactions.local.jsonc or the README local D1 steps |
| LL-247 | service-wide invalidation は focus ownership と accessible identity を含む | privacy-reactions | 既存テスト | tests/e2e/smoke.spec.ts:13304 and :12359, tests/reactions-api.test.ts:708 |
| LL-248 | focus 復帰先は可視 wrapper ではなく実際に focusable な trigger を保持する | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:12485 |
| LL-249 | mutation response 消失は authoritative read で成否を確定する | privacy-reactions | 既存テスト | tests/e2e/smoke.spec.ts:12661 |
| LL-250 | async operation の deadline は fetch だけでなく body read と lock acquisition にも必要 | privacy-reactions | 既存テスト | tests/reactions-client.test.ts:39 and :58 |
| LL-251 | visual toast と screen-reader announcement は独立した常設 surface に分ける | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:12331, :12333, :12477 and :12478 |
| LL-252 | browser mock は route だけでなく HTTP method contract も固定する | testing | 既存テスト | tests/e2e/smoke.spec.ts:444 and :464 |
| LL-253 | recovery message は曖昧な状態名ではなく利用者が取れる行動を明示する | privacy-reactions | 既存テスト | tests/e2e/smoke.spec.ts:12480 |
| LL-254 | Turnstile の challenge rejection と provider failure を同じ 403 にしない | privacy-reactions | 既存テスト | tests/reactions-api.test.ts:221, :243 and :264 |
| LL-255 | 44px touch target は subpixel 丸めを含む実寸で保証する | ui-interaction-a11y | 静的検査 | tests/e2e/smoke.spec.ts:12391 measures 44px, but retries: 1 can hide an intermittent subpixel or reveal-time miss |
| LL-256 | async 再照合は成功応答後にも世代を検証し、全体 deadline を共有する | privacy-reactions | 既存テスト | tests/e2e/smoke.spec.ts:12757 (stale success), tests/e2e/smoke.spec.ts:13113 (6.5s deadline) |
| LL-257 | programmatic status は現在文だけでなく全言語 copy を保持する | i18n | 既存テスト | tests/e2e/smoke.spec.ts:12522 |
| LL-258 | optional overlay を隠すときは予約領域も解放し、主 link の focus を明示する | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:12400 (ready 70px / focus ring), tests/e2e/smoke.spec.ts:13201 (unavailable 0px) |
| LL-259 | hydration 前の hidden control も SSR から inert にする | ui-interaction-a11y | 既存テスト | tests/reactions-client.test.ts:109 |
| LL-260 | broad feed の品質 gate は生成要約を source filter の入力にしない | sources-taxonomy | 既存テスト | tests/source-filter.test.ts:184 (generated summary is not filter input), tests/source-filter.test.ts:419 |
| LL-261 | decision density は下段panelだけでなく上段の可変metadataをstress testする | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:4954 (JA/EN footer, metadata height, ellipsis, safe gap) |
| LL-262 | fixed UIとの安全距離はviewport幅だけでなく高さとcontaining blockも検証する | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:2378 (height 844 width matrix), tests/e2e/smoke.spec.ts:685 (1440x900); the fixed-overlay half is covered by the LL-268 rule |
| LL-263 | 閉じたdisclosureの検証値を`innerText`で先取りしない | testing | 人が判断 | Whether an innerText() target is closed at that moment is runtime state; not decidable from text |
| LL-264 | 3列cardの1件だけが折り返すとGridの行高が全cardへ増幅する | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:2358 |
| LL-265 | 親flex itemの配分幅より子の最小幅が大きいと内部重なりをpage overflowが検出しない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:2360 (sibling DOMRect overlap) |
| LL-266 | 記事詳細の操作は主目的ごとに1つへ集約する | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:3503 (one source CTA with host, one copy action), tests/e2e/smoke.spec.ts:3551 (no freshness) |
| LL-267 | generated corpus依存のUI状態は存在を前提にしない | testing | 人が判断 | Whether a test assumes an optional corpus state needs judgement |
| LL-268 | viewport固定panelの祖先にtransformやcontainmentを置かない | ui-layout | 静的検査 | SourceDisclosure.astro:143 is position:fixed inside article.featured; no test measures the panel position. container-type is deliberately not in the rule because web/src/styles/hybrid.css:161 already sets it on the lead |
| LL-269 | DOMRectの検証用projectionはassertする全fieldを保持する | testing | 人が判断 | Needs to match projected fields against later asserts; a `?? 0` ban would hit legitimate uses (e.g. tests/e2e/smoke.spec.ts:9019) |
| LL-270 | responsive境界行列は標準desktopのfirst-view安全域を代替しない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:685 (1440x900 home smoke) |
| LL-271 | publishabilityは表示用summary品質contractと同じ判定を使う | summary-content | 既存テスト | tests/web-data.test.ts:424, tests/web-data.test.ts:387 |
| LL-272 | reader-facing category表示はslugを直接描画しない | sources-taxonomy | 静的検査 | tests/e2e/smoke.spec.ts:1128 covers only the Home ticker and board; every other component is unguarded |
| LL-273 | operational labelは同じ意味のmetricを表示する | worker-queue | 既存テスト | tests/e2e/smoke.spec.ts:5113 (ETA copy uses the enqueue cap), tests/e2e/smoke.spec.ts:1179 |
| LL-274 | mobile actionのbreakpointはprimary navigation contractへ揃える | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:3495 (390/621/720px) |
| LL-275 | 片言語の要約完成を表示待ちにせず、検索も同じ品質契約を使う | search-seo-feeds | 既存テスト | tests/web-data.test.ts:433, tests/e2e/smoke.spec.ts:10693 |
| LL-276 | decision surface は正常な運用情報、途中値の比較、重複 overview を置かない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:755 (no healthy badge), tests/e2e/smoke.spec.ts:2492 (partial label), tests/e2e/smoke.spec.ts:11585 (arXiv overview) |
| LL-277 | Playwright の text assertion は locator 件数と表示単位を実 DOM contract に合わせる | testing | 人が判断 | Match count and semantic text node depend on the rendered DOM; strict mode already fails by itself |
| LL-278 | mixed-script の言語判定は製品名と本文を同じ文字数で比較しない | summary-content | 既存テスト | tests/web-data.test.ts:225, tests/web-data.test.ts:236, tests/web-data.test.ts:247 |
| LL-279 | 検索の内部 key 非表示と source/category intent を同時に維持する | search-seo-feeds | 既存テスト | tests/e2e/smoke.spec.ts:10802 |
| LL-280 | multi-file patch は各 file 境界を明示して直後に配置を検索する | git-agent-ops | 人が判断 | Agent patch procedure |
| LL-281 | module 評価時に作る collection は依存 helper の初期化順まで固定する | testing | 既存テスト | tests/web-data.test.ts:124 (importing data.ts evaluates the eager collections) |
| LL-282 | Intl の表示区切りを固定文字列としてテストしない | testing | 人が判断 | Whether an expected string over-fixes Intl punctuation needs judgement |
| LL-283 | first-view の座標基準は安定状態と単一閾値で検証する | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:251 (shared helper and MOBILE_FIRST_DECISION_MAX_Y) |
| LL-284 | decision surface は要約待ちを並べ替えるだけでなく候補から除外する | summary-content | 既存テスト | tests/e2e/smoke.spec.ts:611, tests/web-data.test.ts:982, tests/daily-summary.test.ts:180 |
| LL-285 | 日次 metric の表示 timezone と当日 bucket は同じ境界にする | data-schema | 静的検査 | tests/daily-summary.test.ts:124 guards only the Daily Summary helper; a new surface that builds a UTC day key is not caught |
| LL-286 | cross-language fallback の label は操作でなく現在の生成状態を示す | i18n | 既存テスト | tests/e2e/smoke.spec.ts:4352, tests/e2e/smoke.spec.ts:4379 |
| LL-287 | media regression は natural size でなく描画後の親子 geometry を測る | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:4383 |
| LL-288 | title の言語 provenance は script 比率より収集時の `lang` を優先する | i18n | 既存テスト | tests/web-data.test.ts:563, tests/web-data.test.ts:580, tests/web-data.test.ts:679 |
| LL-289 | 重要度 signal を hero 内で重複表示しない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:11523 (no HOT pill), tests/e2e/smoke.spec.ts:4141 |
| LL-290 | language toggle は主要見出しだけでなく補助説明と side panel まで同じ契約にする | i18n | 既存テスト | tests/e2e/smoke.spec.ts:6686 (About), tests/e2e/smoke.spec.ts:7956 (Research) |
| LL-291 | taxonomy の navigation label と page context label を同一視しない | sources-taxonomy | 既存テスト | tests/e2e/smoke.spec.ts:7960 |
| LL-292 | URL slug の数字列を版番号と断定しない | summary-content | 既存テスト | tests/web-data.test.ts:721 |
| LL-293 | lane-aware detail は primary navigation の context まで伝播する | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:4490 |
| LL-294 | fallback E2E は production helper と canonical label を使う | testing | 人が判断 | Detecting a hand-written approximation of a production helper in a test needs review |
| LL-295 | activity totals と decision board は lane ごとに日付基準を分ける | data-schema | 既存テスト | tests/daily-summary.test.ts:162 |
| LL-296 | 進行中の当日 metric は stats でなく同じ live JST 集計を共有する | data-schema | 既存テスト | tests/e2e/smoke.spec.ts:2506 |
| LL-297 | standing label は実際の ranking 母集団の lane 名を表示する | sources-taxonomy | 既存テスト | tests/e2e/smoke.spec.ts:4503 |
| LL-298 | version qualifier の復元は token 全体の一致を要求する | summary-content | 既存テスト | tests/web-data.test.ts:776 |
| LL-299 | lane-aware detail は全ての補助導線を同じ destination へ揃える | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:4498 |
| LL-300 | trend の出典表示は実際の集計 branch と一致させる | data-schema | 既存テスト | tests/e2e/smoke.spec.ts:6671 |
| LL-301 | lane 分離の集計テストは実 corpus の当日分布に依存させない | testing | 既存テスト | tests/daily-summary.test.ts:138 |
| LL-302 | 日次表示と stats bucket は同じ timezone contract を共有する | data-schema | 既存テスト | tests/data-schema.test.ts:1037, tests/history-core.test.ts:405 |
| LL-303 | Node の診断 script は CommonJS と top-level await を混在させない | git-agent-ops | 人が判断 | Ad-hoc node -e command typed in a session; not repository text |
| LL-304 | 日単位 retention の境界を timestamp 差で切らない | data-schema | 既存テスト | tests/history-core.test.ts:412 |
| LL-305 | 複数状態の E2E は二値の else へ潰さない | testing | 人が判断 | Exhaustive branching over an enum in a test needs review; the original case is handled at tests/e2e/smoke.spec.ts:4653 |
| LL-306 | 補正した title 言語は表示と metadata で同じ helper を使う | i18n | 既存テスト | tests/e2e/smoke.spec.ts:4720 |
| LL-307 | 状態ラベルは観測している scope を超えて健全性を示唆しない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:2632 (TODAY/LATEST), tests/e2e/smoke.spec.ts:1202 (run detail) |
| LL-308 | 構造化データの headline、description、inLanguage は同じ言語に揃える | search-seo-feeds | 既存テスト | tests/e2e/smoke.spec.ts:4763 |
| LL-309 | broad feed は relevance hit があっても記事の主題が対象外なら除外する | sources-taxonomy | 既存テスト | tests/source-filter.test.ts:724 |
| LL-310 | archive migration は内容不変の月の generatedAt を更新しない | data-schema | 既存テスト | tests/clean-source-noise.test.ts:454 |
| LL-311 | 多言語で複製した navigation は全 instance と accessible name を同じ状態へ同期する | i18n | 静的検査 | tests/e2e/smoke.spec.ts:3333 covers only the article detail nav and TOC. web/src/pages/glossary.astro:155,160,166 already violate the lesson and are excluded until fixed |
| LL-312 | remote ref の更新と参照を並列実行しない | git-agent-ops | 人が判断 | Ordering of agent git commands |
| LL-313 | 狭い rail の状態内訳は `nowrap` の横並びへ固定しない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:5553 |
| LL-314 | 要約待ちの正直な状態はsocial metadataと構造化データにも伝播する | search-seo-feeds | 既存テスト | tests/web-social-metadata.test.ts:279, tests/e2e/publisher.spec.ts:433 |
| LL-315 | migrationの中間同期件数と永続成果物の差分を同一視しない | data-schema | 人が判断 | Interpretation of a migration report |
| LL-316 | 重複するmedia queryは宣言順だけでなくselector詳細度と有効範囲を揃える | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:8887 |
| LL-317 | 横overflowが0でもmobileの有効幅と縦密度は悪化し得る | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:8803 |
| LL-318 | mixed-content labelへ一括uppercaseを適用しない | ui-layout | 対象消滅 | The Spotlight rationale and .featured-rationale-time no longer exist (no `rationale` match in web/src) |
| LL-319 | decision cardは同じ判断signalをmetadataと理由文へ重複表示しない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:2269 |
| LL-320 | page overflowがなくてもflex item内部のlabelはclipし得る | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:1820 |
| LL-321 | compact HeaderとTickerのsqueeze zoneは同じ境界まで検証する | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:1948 |
| LL-322 | decision slotは同じ候補poolから選ぶだけでなく相互に重複排除する | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:576, tests/web-data.test.ts:862 |
| LL-323 | Heroの密度はmobileの余白とdesktopの最大contentを別々に測る | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:1706 |
| LL-324 | 高cardinalityの静的route削減はclean buildと決定論的な回収導線をセットにする | deploy-cloudflare | 静的検査 | The page threshold is guarded (tests/web-data.test.ts:1332), but no test requires build-astro.mjs to clear dist before the Astro phase |
| LL-325 | exact facet検索はindex値とURL intentを同じkeyへ正規化する | search-seo-feeds | 既存テスト | tests/e2e/smoke.spec.ts:9470 |
| LL-326 | compactなGrid panelは兄弟要素のstretchと状態selectorの詳細度まで測る | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:2638, tests/e2e/smoke.spec.ts:2857 (reduced motion) |
| LL-327 | 非同期enrichmentの共有枠は実enqueue件数で再配分し、次回lookup対象を引き継ぐ | worker-queue | 既存テスト | tests/worker-body-pipeline.test.ts:588, tests/worker-body-pipeline.test.ts:685 |
| LL-328 | enrichment telemetryはproducerからUIまで同じoptional contractで配線する | worker-queue | 既存テスト | tests/data-schema.test.ts:652 (canonical ETA field), tests/web-queue-health.test.ts:171, tests/free-plan-bridge.test.ts:248 |
| LL-329 | fixed footerのcompact境界は実contentの収まりで決める | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:2379 (footer height matrix), tests/e2e/smoke.spec.ts:3235 (detail note) |
| LL-330 | Astro frontmatterの未宣言propertyはbuild成功だけでは検出できない | worker-queue | 既存テスト | tests/web-queue-health.test.ts:223 |
| LL-331 | cross-platformのfont metrics差には寸法閾値でなくlayoutの安全余白を持たせる | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:2379, tests/e2e/smoke.spec.ts:1706 |
| LL-332 | 静的siteの未知routeは404 fileとHTTP statusをbuilt previewで検証する | deploy-cloudflare | 静的検査 | tests/e2e/smoke.spec.ts:498 and tests/e2e/publisher.spec.ts:1450 check the built preview, not a Cloudflare catch-all setting that would bring the soft-404 back |
| LL-333 | Pages buildがclone後に無出力で停止してもbuild cacheを単独原因と断定しない | deploy-cloudflare | 人が判断 | Provider build incident diagnosis |
| LL-334 | DOMRect同士の相対寸法は微小なsubpixel誤差を許容する | testing | 人が判断 | Whether a DOMRect comparison is relative geometry or a hard minimum needs judgement; the original assert uses the epsilon at tests/e2e/smoke.spec.ts:9123 |
| LL-335 | abbreviated commit SHAを復元ポイントへ手動展開しない | git-agent-ops | 人が判断 | Agent record-keeping procedure |
| LL-336 | GitHub-hosted runnerのshutdown signalをE2E assertion失敗と同一視しない | publisher-ci | 人が判断 | Runner infrastructure failure triage |
| LL-337 | baseline JSONの存在確認とpayload検証をtruthinessで兼用しない | data-schema | 既存テスト | tests/worker-stats.test.ts:91 |
| LL-338 | operational stateの名称とseverityを別の軸として扱う | worker-queue | 既存テスト | tests/worker-run-health.test.ts:79, tests/quality-audit.test.ts:256 |
| LL-339 | 親run依存の待機をQueue自身の障害として着色しない | worker-queue | 既存テスト | tests/web-queue-health.test.ts:190, tests/e2e/smoke.spec.ts:5084, tests/e2e/smoke.spec.ts:5224 |
| LL-340 | fixedなdisclosure contentはclosed状態をauthor CSSで明示する | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:4863 |
| LL-341 | async検索のcontainer表示を結果準備完了とみなさない | testing | 人が判断 | which ready state an async E2E must wait for is per-component judgement |
| LL-342 | shared Sidebarの幅変更はright rail有無の両variantへ対称適用する | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:4038 |
| LL-343 | current-day UIは低活動時の最新候補fallbackを持つ | ui-layout | 既存テスト | tests/web-data.test.ts:900 |
| LL-344 | 全体Queueの稼働を個別記事の投入済み状態として表示しない | summary-content | 既存テスト | tests/web-queue-health.test.ts:223 |
| LL-345 | telemetry未記録をエラー0件として正常化しない | worker-queue | 既存テスト | tests/worker-run-health.test.ts:50 |
| LL-346 | lane分離の件数は移動結果でなく到達先を示す | i18n | 既存テスト | tests/e2e/smoke.spec.ts:775 |
| LL-347 | SSRのfilter初期件数は実際のdefault branchから導出する | ui-layout | 既存テスト | tests/worker-run-health.test.ts:54 |
| LL-348 | 高cardinalityなAstro buildではroute単位logをCIへ流し続けない | deploy-cloudflare | 静的検査 | heartbeat is asserted at tests/worker-config.test.ts:344, but no test asserts the --silent flag at web/scripts/build-astro.mjs:253 |
| LL-349 | E2Eの数値contractはtemplate由来の前後空白を意味差として扱わない | testing | 人が判断 | whether surrounding whitespace is meaningful depends on each template; anchored numeric toHaveText is still legitimately used at tests/e2e/smoke.spec.ts:5102 |
| LL-350 | vendored skillはcanonical parityとrepository外参照を分けて検証する | git-agent-ops | 人が判断 | vendored skill parity needs SHA-256 comparison against upstream, not a text pattern |
| LL-351 | 後段rankingは必要な候補母集団を確保してから早期終了する | search-seo-feeds | 既存テスト | tests/e2e/smoke.spec.ts:10067 |
| LL-352 | 手動enrichment修復はPublisher最終化へ共有しないと再び蓄積する | summary-content | 静的検査 | tests/fill-title-en-cli.test.ts covers the helper only; no test references the Publisher call at worker/src/index.ts:1831 |
| LL-353 | Publisher E2Eは直前の検証済みstatic buildを再利用する | publisher-ci | 既存テスト | tests/worker-config.test.ts:445 |
| LL-354 | 分離CI job間は検証済みWeb build artifactを明示的に引き渡す | publisher-ci | 既存テスト | tests/worker-config.test.ts:564 |
| LL-355 | highlight surface は item ranking だけでなく source と platform の集中上限を持つ | ui-layout | 既存テスト | tests/web-data.test.ts:937 |
| LL-356 | 複数processや全artifact走査を行うtestはfull suite基準の個別timeoutを持つ | testing | 静的検査 | individual budgets exist (tests/fill-title-en-cli.test.ts:231, tests/data-schema.test.ts:925) but nothing keeps them or blocks a relaxed global timeout |
| LL-357 | 静的pageのviewport行列は幅ごとに再navigationしない | testing | 人が判断 | loops that navigate per width still exist (e.g. tests/e2e/smoke.spec.ts:1657, 1742, 1949), so a pattern cannot separate required reloads from wasteful ones |
| LL-358 | E2Eの状態contractは関連styleとdeadline開始点を製品処理へ限定する | testing | 人が判断 | choice of deadline start point and style snapshot is per-test judgement |
| LL-359 | 無関係なE2E timeoutが移動するときはhost負荷と対象testを分離する | testing | 静的検査 | triage itself is manual, but the ban on relaxing default timeout/retries is unguarded; tests/worker-config.test.ts:444 checks workers only |
| LL-360 | pre-pushも直前の検証済みWeb buildをE2Eへ再利用する | git-agent-ops | 既存テスト | tests/worker-config.test.ts:472 |
| LL-361 | optional rail の有無で同じpage familyの主カラム幅を変えない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:6075 |
| LL-362 | dashboard metric は値と同時に母集団・期間・分母を表示する | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:5974 |
| LL-363 | PlaywrightのboundingBoxはDOMRectと同じpropertyを持たない | testing | 静的検査 | tsconfig.json:20 includes harness only, so tests/e2e is never type-checked and box.left on a Playwright BoundingBox is not caught statically |
| LL-364 | visualization用の最小値を事実値のlabelへ流用しない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:8066 |
| LL-365 | localized表示文字列をE2Eの数値source of truthにしない | testing | 人が判断 | numeric parsing of purely numeric text is still legitimate (tests/e2e/smoke.spec.ts:6613); whether a string is localized needs judgement. The original Status field is covered at tests/e2e/smoke.spec.ts:5191 |
| LL-366 | shared componentの品質fieldをoptionalにすると未適用routeが残る | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:6015 |
| LL-367 | collection recencyをpublication recencyの言葉で表示しない | i18n | 既存テスト | tests/web-data.test.ts:1275 |
| LL-368 | 静的buildの相対時刻は閲覧時に再計算する | ui-layout | 静的検査 | tests/e2e/smoke.spec.ts:1058 checks the hydrator on selected elements only; a new relativeTime() label without the hydration attribute is not detected |
| LL-369 | 判断用Tickerは要約待ちを並べ替えるだけでなく候補から除外する | summary-content | 既存テスト | tests/web-data.test.ts:982 |
| LL-370 | view-timeの時刻更新は依存するrun/Queue状態まで同じtickで再評価する | worker-queue | 既存テスト | tests/e2e/smoke.spec.ts:1058 |
| LL-371 | 専門feedでも周辺productの一般機能をカテゴリ適合とみなさない | sources-taxonomy | 既存テスト | tests/source-filter.test.ts:490 |
| LL-372 | artifact migrationは最終sidecarから派生health telemetryも再計算する | data-schema | 既存テスト | tests/data-schema.test.ts:616 |
| LL-373 | 生成titleは原題の製品名を別製品へ置き換えない | summary-content | 既存テスト | tests/data-schema.test.ts:856 |
| LL-374 | 緊急Direct Uploadはbuild前後のorigin/main CASを必須にする | deploy-cloudflare | 既存テスト | tests/legacy-pages-deploy.test.ts:61 |
| LL-375 | data-only Publisher と code CI の E2E 責務を分ける | publisher-ci | 既存テスト | tests/worker-config.test.ts:449 |
| LL-376 | runner中断の再開単位はActions job境界で決まる | publisher-ci | 既存テスト | tests/worker-config.test.ts:334 |
| LL-377 | Archiveのraw保存行と閲覧可能記事を同じ件数labelで表さない | data-schema | 既存テスト | tests/e2e/smoke.spec.ts:8060 |
| LL-378 | mobile fixed controlはtabbarとの実hit-testingで検証する | ui-interaction-a11y | 既存テスト | tests/e2e/article-reading.spec.ts:1161 |
| LL-379 | feed provenanceとcanonical publisherを同じsource labelへ潰さない | sources-taxonomy | 既存テスト | tests/source-meta.test.ts:37 |
| LL-380 | 同一detail内のnavigation集合は相互に重複排除する | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:3160 |
| LL-381 | Archiveのbrowsable判定は遷移先のaddressabilityまで保証する | search-seo-feeds | 既存テスト | tests/e2e/smoke.spec.ts:8119 |
| LL-382 | Archive dedupeは月内だけでなく全月をflattenしてから再bucketする | data-schema | 既存テスト | tests/data-schema.test.ts:1138 |
| LL-383 | downstream bridgeのfingerprintはdata commit前にpreflightする | publisher-ci | 既存テスト | tests/publisher-runner.test.ts:77 |
| LL-384 | 高負荷static buildは同じrunnerへのblind retryで解消しない | publisher-ci | 既存テスト | tests/worker-config.test.ts:328 |
| LL-385 | 数千routeのAstro buildはserial prerenderと重複HTMLを実測してから並列度を上げる | deploy-cloudflare | 既存テスト | tests/worker-config.test.ts:359 |
| LL-386 | 新規remote branchのsecret scanへ単一commitを渡すと全到達履歴を再走査する | git-agent-ops | 既存テスト | tests/worker-config.test.ts:457 |
| LL-387 | 同一previewへ複数Playwright workerを当てると高負荷環境で無関係testが同時timeoutする | testing | 既存テスト | tests/worker-config.test.ts:444 |
| LL-388 | pre-pushの変更検出を`@{u}`へ依存すると初回`-u` pushで差分を失う | git-agent-ops | 既存テスト | tests/worker-config.test.ts:466 |
| LL-389 | Astro concurrency 2は16GB ARM runnerでRSS 15GBへ達する | publisher-ci | 既存テスト | tests/worker-config.test.ts:376 |
| LL-390 | V8 old-spaceの大きい上限はstatic generationのRSS上限にならない | publisher-ci | 既存テスト | tests/worker-config.test.ts:346 |
| LL-391 | 複数worktreeのPlaywright previewは固定portを共有しない | testing | 既存テスト | tests/worker-config.test.ts:430 |
| LL-392 | Queueのcandidate、実enqueue、merge、未観測を同じ数値へ潰さない | worker-queue | 既存テスト | tests/quality-audit.test.ts:424 |
| LL-393 | 同じnoise語でもregistry familyが別なら全filter集合へ適用されない | sources-taxonomy | 既存テスト | tests/source-filter.test.ts:480 |
| LL-394 | coverage auditはartifact側のflagged entryだけを母集団にしない | sources-taxonomy | 既存テスト | tests/quality-audit.test.ts:498 |
| LL-395 | Pagefindのfacet件数はlive indexだけでなくindexed detail corpus全体で数える | testing | 人が判断 | choosing an E2E fixture population that equals the indexed corpus is test-design judgement |
| LL-396 | 要約待ちはQueue状態だけでなく判断可能なsource contextを持たせる | summary-content | 既存テスト | tests/web-source-excerpt.test.ts:6 |
| LL-397 | 検索順位は結果だけでなくmatch provenanceと比較順を表示する | search-seo-feeds | 既存テスト | tests/e2e/smoke.spec.ts:10021 |
| LL-398 | 複合linkのaccessible nameを一部の子要素だけへ固定しない | ui-interaction-a11y | 静的検査 | no Lighthouse/axe or accessible-name check for card and ranking links was found in tests; current links carry no aria-label override |
| LL-399 | exact facet検索を一般検索と同じPromiseの成否へ依存させない | search-seo-feeds | 既存テスト | tests/e2e/smoke.spec.ts:9374 |
| LL-400 | 別worktreeの検証は全commandでtarget pathを明示する | git-agent-ops | 人が判断 | operator procedure: explicit target path for every cross-worktree command |
| LL-401 | semantic conflict解決後はhelper定義と全consumerのscopeを実行時に検証する | git-agent-ops | 人が判断 | lexical reachability after a semantic merge needs scope analysis or running the test, not a text pattern |
| LL-402 | rankingに使うtrust signalは検索結果にも可視化する | search-seo-feeds | 既存テスト | tests/e2e/smoke.spec.ts:10773 |
| LL-403 | `pipefail`下で大きなfile listを`grep -q`へpipeしない | git-agent-ops | 静的検査 | tests/worker-config.test.ts:492 and :517 reject only `git diff ... \| grep` forms (worker/ in pre-push); other producers piped to grep -q and new two-way exit-code checks in hooks are not covered |
| LL-404 | 表示言語のURL共有はlocalStorage優先度・truthfulな同期・既存query保持を1つのcontractにする | i18n | 既存テスト | tests/web-lang-url.test.ts:39 (優先順位)、:87 (描画前の script)、:111 (query と hash の保持) |
| LL-405 | 過去に2回rejectされたUI要素の再導入は、視認性だけでなく可視breakpointの一致で判定する | ui-layout | 人が判断 | product judgement on re-introducing a twice-rejected UI element |
| LL-406 | 全feed一括分類のsourceはtitle+contentSnippetのINCLUDE/EXCLUDEルールで分割し、live+archive全corpusで検証する | sources-taxonomy | 既存テスト | tests/normalize.test.ts:307 |
| LL-407 | Worker deploy の edge propagation は immediate な /health 確認では判定できない | deploy-cloudflare | 既存テスト | tests/verify-worker-deploy.test.ts:208 |
| LL-408 | 一時git repoへspawnするtestは親processのGIT_DIR等を明示的にcleanしないと、git hook内実行時にだけ落ちる | testing | 静的検査 | existing helpers clean GIT_* (tests/worker-config.test.ts:42, tests/pre-push-data-freshness.test.ts:17) but nothing fails when a new git subprocess in tests inherits the environment |
| LL-409 | child sessionからGit作業を引き取る前にprocess停止を実測する | git-agent-ops | 人が判断 | session handoff procedure (process stop and Git state must be measured) |
| LL-410 | 静的buildが知り得ないruntime bindingは同一origin read-onlyのbooleanだけendpointで確認する (LL-100再発込み) | privacy-reactions | 既存テスト | tests/reactions-api.test.ts:879 |
| LL-411 | 本文 retention は boolean gate だけでは無限に増える。実バイト予算の別レイヤーを priority tier で決定論的に enforcement する | data-schema | 既存テスト | tests/worker-body-pipeline.test.ts:1659 |
| LL-413 | modal dialog の外に見せた操作面は backdrop 越しに再操作できない | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:8245 |
| LL-414 | crawl discovery は仕様書や配信側の robots 補完ではなく build artifact と route parity で保証する | search-seo-feeds | 既存テスト | tests/web-sitemap-dist-validator.test.ts:196 |
| LL-415 | text LCP最適化はspeedだけでなくAX treeを比較し、安全なresource削減を選ぶ | ui-layout | 静的検査 | tests/e2e/smoke.spec.ts:2441 checks external fonts on Home only; content-visibility and the font stack order are unguarded |
| LL-416 | privacy controlは目的別dependencyと実際のtransport・retentionを分離する | privacy-reactions | 既存テスト | tests/reactions-api.test.ts:437 |
| LL-417 | identity削除と並行POST/PUTはactive identityへfail-closedに接続する | privacy-reactions | 既存テスト | tests/reactions-api.test.ts:467 |
| LL-418 | consent撤回は全tabの実行済みscriptと永続的なreturn pathまで閉じる | privacy-reactions | 既存テスト | tests/web-privacy-consent.test.ts:176 |
| LL-419 | package feed proxy 由来のlockfileはresolved hostとintegrity algorithmをpublish前に正規化する | git-agent-ops | 既存テスト | tests/lockfile-provenance.test.ts:40 |
| LL-420 | Astro client scriptのgeneric arrowはstrict compilerでTSX tagと解釈され得る | deploy-cloudflare | 既存テスト | .github/workflows/ci.yml:159 (production Astro build fails on the ambiguous syntax; also run by scripts/git-hooks/pre-push:111) |
| LL-421 | document-startのCLS probeはDocumentを監視し、geometryを最初のanimation frameで採取する | testing | 静的検査 | correct usage at tests/e2e/smoke.spec.ts:134, but nothing blocks observing documentElement at document-start |
| LL-422 | `hidden`をCSSだけで上書きするとclient failure時にvisible+inertのdead UIを作る | privacy-reactions | 既存テスト | tests/web-privacy-consent.test.ts:152 (+ tests/e2e/smoke.spec.ts:6961) |
| LL-423 | static HTMLのquery状態はclient更新だけではsocial crawlerへ届かない | search-seo-feeds | 既存テスト | tests/web-localized-metadata.test.ts:79 |
| LL-424 | HTML opening tagを`[^>]*`で抽出するとquoted属性内の`>`で壊れる | search-seo-feeds | 既存テスト | tests/web-localized-metadata.test.ts:29 (langgraph>=1.2.2 fixture; full corpus in tests/e2e/publisher.spec.ts:604) |
| LL-425 | bounded social descriptionは文字数sliceより完全文を優先する | search-seo-feeds | 既存テスト | tests/web-social-metadata.test.ts:42 |
| LL-426 | 見た目で覆われたcontrolはTab・pointer・AXから自動的には消えない | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:11041 |
| LL-427 | fixed overlayを移動したら子panelのviewport予算も再計算する | ui-layout | 既存テスト | tests/web-clarity-contract.test.ts:96 (+ tests/e2e/smoke.spec.ts:11211) |
| LL-428 | Playwright testからJSON-backedなWeb data moduleを直接importしない | testing | 静的検査 | No existing check on E2E imports; current E2E files import only JSON-free web/src/lib modules |
| LL-429 | decision slot は source だけでなく同一発表の話題重複を除外する | summary-content | 既存テスト | tests/web-data.test.ts:1213 (+ tests/e2e/smoke.spec.ts:821) |
| LL-430 | SSG endpointのresponse headerは静的artifactへ保持されない | search-seo-feeds | 既存テスト | tests/web-feeds.test.ts:521 (+ tests/production-health.test.ts:363) |
| LL-431 | prerender済みendpointのqueryは別contentを生成しない | search-seo-feeds | 静的検査 | tests/web-feeds.test.ts:433 only pins the literal /rss.xml?category= in selected sources; nothing stops another feed URL with a query or a static endpoint reading the request |
| LL-432 | mobile密度調整は継続利用の主要actionを一律に隠さない | ui-layout | 既存テスト | tests/web-feeds.test.ts:385 (+ tests/e2e/smoke.spec.ts:5696) |
| LL-433 | mobile密度のための`display:none`はページ目的をaccessibility treeからも消す | ui-interaction-a11y | 既存テスト | tests/web-feeds.test.ts:401 |
| LL-434 | XML entity escapeの前にXML 1.0の文字集合をcode point単位で検証する | search-seo-feeds | 既存テスト | tests/web-feeds.test.ts:736 |
| LL-435 | 生成要約の一般語をsource filterの採否根拠にしない | sources-taxonomy | 既存テスト | tests/source-filter.test.ts:343 |
| LL-436 | category RSSはHTML laneと同じmembership predicateを共有する | search-seo-feeds | 既存テスト | tests/web-feeds.test.ts:639 (+ tests/e2e/publisher.spec.ts:1607) |
| LL-437 | primary laneの購読feedはcategory列挙へ暗黙依存させない | search-seo-feeds | 既存テスト | tests/web-feeds.test.ts:659 (+ tests/e2e/smoke.spec.ts:11775) |
| LL-438 | first-use同意面は全viewportで通常flowに置き、判断面との非交差を直接測る | privacy-reactions | 既存テスト | tests/web-privacy-consent.test.ts:158 |
| LL-440 | 表示modeの操作面は切替buttonだけでなく各panel内の導線まで検証する | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:11707 |
| LL-441 | 完全文優先のdescription短縮では先頭の状態文だけを独立させない | search-seo-feeds | 既存テスト | tests/web-social-metadata.test.ts:279 |
| LL-442 | keyword filterのレビューはfallback行でなく実際のcompile経路を実行する | sources-taxonomy | 既存テスト | tests/source-filter.test.ts:667 (drop fixture at :661) |
| LL-443 | promptにsource contextの受け口があってもQueue schemaとcache gateが運ばなければgroundingは成立しない | summary-content | 既存テスト | tests/source-grounding.test.ts:52 (+ tests/worker-queue.test.ts:236) |
| LL-444 | remote enrichment後のidentityとtelemetryは同じfinal snapshotから導出する | worker-queue | 既存テスト | tests/worker-queue.test.ts:328 (+ tests/web-social-metadata.test.ts:390) |
| LL-445 | 検索結果の種類をdestination URLだけから推定しない | search-seo-feeds | 既存テスト | tests/web-cold-archive-search.test.ts:99 (+ tests/e2e/smoke.spec.ts:10580) |
| LL-446 | flex pill内の固定iconは外枠とtextの両方に縮小境界を持たせる | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:10410 (EN archive, every DOMRect inside the viewport) |
| LL-447 | 補助検索indexはprimary検索と並行取得するだけでなく先行結果を即描画する | search-seo-feeds | 既存テスト | tests/e2e/smoke.spec.ts:10513 |
| LL-448 | actual corpus parityは未出現のcanonical branchを保護しない | testing | 既存テスト | tests/web-cold-archive-search.test.ts:80 |
| LL-449 | compactnessを絶対panel高だけで検証しない | testing | 既存テスト | tests/web-clarity-contract.test.ts:116 |
| LL-450 | mobileの可変個数actionはintrinsic幅のflex wrapへ任せない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:5838 |
| LL-451 | evergreen sourceとKnowledge掲載適格性を同一視しない | sources-taxonomy | 既存テスト | tests/knowledge-eligibility.test.ts:243 (+ :257, :270) |
| LL-452 | 告知判定はtitle位置とsnippet先頭のcounter-signalを分ける | sources-taxonomy | 既存テスト | tests/knowledge-eligibility.test.ts:319 |
| LL-453 | fresh判定とpersisted raw contextの境界を分けない | sources-taxonomy | 既存テスト | tests/knowledge-eligibility.test.ts:300 (+ tests/data-schema.test.ts:1004) |
| LL-454 | ローカル合成ジャーニーの経過時間をCI合否へ使わない | testing | 既存テスト | tests/decision-journey.test.ts:179 |
| LL-455 | providerの実上限と無関係な総HTML proxyを毎時buildの合否にしない | publisher-ci | 既存テスト | tests/web-build-resource-policy.test.ts:73 (+ tests/worker-config.test.ts:199) |
| LL-456 | protected developという一般規則だけではfeature→develop→mainを実装できない | git-agent-ops | 既存テスト | tests/pr-branch-flow.test.ts:30 (+ :58) |
| LL-457 | body consumerにもentry/runtime issue scopeを横展開する | worker-queue | 既存テスト | tests/worker-body.test.ts:410 (+ :435, :460) |
| LL-458 | upload差分とsource-level増分生成を同一視しない | publisher-ci | 既存テスト | tests/publisher-impact.test.ts:163 (+ :113) |
| LL-459 | generation identity、renderer shell、route objectを別のcontent identityにする | deploy-cloudflare | 既存テスト | tests/incremental-shadow-client.test.ts:295 (+ tests/incremental-serving-worker.test.ts:707) |
| LL-460 | 固定行数clampは将来のfeedタイトル全文表示を保証しない | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:9961 |
| LL-461 | R2へ渡す変換streamはContent-Length headerだけでは既知長にならない | deploy-cloudflare | 既存テスト | tests/incremental-serving-worker.test.ts:808 |
| LL-462 | session固有の必須PR clearanceは品質gateを補強せず運用停止を増やす | git-agent-ops | 既存テスト | tests/pr-branch-flow.test.ts:66 |
| LL-463 | R2 uploadのread-backはedge response headerではなく実bytesで検証する | deploy-cloudflare | 既存テスト | tests/incremental-shadow-client.test.ts:134 |
| LL-464 | browser journeyの検索queryへ可視provenance badgeを混ぜない | testing | 静的検査 | tests/decision-journey.test.ts:78 covers the identifier filter, but badge removal in scripts/decision-journey.ts:199 has no unit test; E2E notices only when the chosen card carries a badge |
| LL-465 | full bootstrapのjob wall-clockと内部resource guardを同一のtimeoutにしない | publisher-ci | 既存テスト | tests/worker-config.test.ts:235 |
| LL-466 | 数千objectのcontent-addressed uploadは一過性1件をbounded retryで吸収する | deploy-cloudflare | 既存テスト | tests/incremental-shadow-client.test.ts:189 (+ :235, :258) |
| LL-467 | GitHub schedule の欠落は起動時刻の分布で原因を判定してから直す | publisher-ci | 既存テスト | tests/publisher-dispatch.test.ts:172 and tests/worker-config.test.ts:172 pin the Cron dispatch and the schedule; the advice to check the start-time distribution first stays manual |
| LL-468 | 要約済みと公開許可を同じ配信gateへ潰さない | search-seo-feeds | 既存テスト | tests/major-update-ledger.test.ts:193 |
| LL-469 | 高密度の判断枠へ共有buttonを足すとmetadataと要約幅が失われる | ui-layout | 既存テスト | tests/e2e/article-share.spec.ts:46 |
| LL-470 | Astro componentのclient script追加はincremental detailのasset shell契約も変える | publisher-ci | 既存テスト | tests/incremental-renderer.test.ts:168 |
| LL-471 | visually-hiddenな共有buttonの言語spanも表示言語と同じ階層で隠す | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:10410 (EN archive, every DOMRect including the body-level live region) |
| LL-472 | 古いsnapshotの7日chartが全0件でも、表示とstatsの一致が正しければ成功である | testing | 人が判断 | tests/e2e/smoke.spec.ts:2525 already compares with stats.byDay; whether a newly written assertion is an activity floor needs judgement |
| LL-473 | incremental shadowのsemantic hashへAstro dev属性とasset間改行を含めない | publisher-ci | 既存テスト | tests/incremental-renderer.test.ts:94 |
| LL-474 | clipboard失敗時のnative promptは視覚的な回復導線の代わりにならない | ui-interaction-a11y | 既存テスト | tests/e2e/article-share.spec.ts:225 (window.prompt throws at :233) |
| LL-475 | 最新N件のRSSと再収集時刻は取りこぼしのない新着履歴ではない | data-schema | 既存テスト | tests/major-update-ledger.test.ts:108 (+ tests/data-schema.test.ts:1083) |
| LL-476 | Webの型だけを共有するときもdata loaderへのimportはWorker型チェックを巻き込む | publisher-ci | 既存テスト | .github/workflows/ci.yml:122 runs typecheck:worker; worker/tsconfig.json:24 includes run-publisher.ts, which imports the ledger, and worker/tsconfig.json:6 has no DOM lib |
| LL-477 | developの古い生成dataは鮮度例外で隠さずmainの単一snapshotを検証する | publisher-ci | 既存テスト | tests/worker-config.test.ts:591 (+ tests/ci-current-data.test.ts:278) |
| LL-478 | Timelineのfilter済みcardはDOMに残るため共有E2Eで先頭nodeを操作しない | testing | 静的検査 | Nothing checks E2E locators for filtered cards; article-share.spec.ts currently uses :visible |
| LL-479 | 新規cursor APIは初期値を含むJSON wire型まで明示する | data-schema | 既存テスト | tests/e2e/publisher.spec.ts:1576 (+ tests/web-feeds.test.ts:596) |
| LL-480 | 共有E2Eは可視先頭カードでなく共有先の種類を指定する | testing | 静的検査 | The manual-copy test selects an internal detail target at tests/e2e/article-share.spec.ts:237; nothing prevents that selector from being loosened, and it would then fail only on some data |
| LL-481 | 保存済み対話の配役変更は新台本と旧台本のprovenanceを分ける | summary-content | 既存テスト | tests/worker-article-chat.test.ts:101 (+ :70) |
| LL-482 | 選ばれた非公開デザイン参照と元画像の公開許可を分ける | git-agent-ops | 人が判断 | Permission to publish source images and visual approval of the drawing are human decisions |
| LL-483 | 対話を読む人へ制作過程や素材管理の内情を説明しない | summary-content | 既存テスト | tests/e2e/smoke.spec.ts:13864 |
| LL-484 | 対話の説明を画像横のGrid列に固定すると語中で折り返す | ui-layout | 既存テスト | tests/e2e/smoke.spec.ts:13780 (notes geometry at :13980, :14087) |
| LL-485 | 記事の字間とメタデータはsource CSSでなく実表示・実母集団を測る | ui-layout | 既存テスト | tests/e2e/article-reading.spec.ts:138 |
| LL-486 | 記事幅は実 CSS viewport と各レールの矩形から判断し、共通 header の子要素への誤適用を防ぐ | ui-layout | 既存テスト | tests/e2e/article-reading.spec.ts:156 (+ :1185, :1384) |
| LL-487 | 固定の「ページ上部へ」は読書中の実文字に重なる場合がある | ui-interaction-a11y | 既存テスト | tests/e2e/article-reading.spec.ts:633 (+ :1109) |
| LL-488 | 「トップに戻る」はトップページへの遷移に見える | i18n | 既存テスト | tests/e2e/article-reading.spec.ts:716 (+ tests/e2e/smoke.spec.ts:3317) |
| LL-489 | FABのhover tooltipはボタンと別の表示矩形を持つ | ui-interaction-a11y | 既存テスト | tests/e2e/article-reading.spec.ts:995 |
| LL-490 | 固定FABの座標と可視性は別の受入条件である | ui-interaction-a11y | 既存テスト | tests/e2e/article-reading.spec.ts:633 |
| LL-491 | 読書中の固定操作は本人が重なりを許容したら「常時可視」を優先する | ui-interaction-a11y | 既存テスト | tests/e2e/article-reading.spec.ts:801 (+ :905) |
| LL-492 | job fingerprint のechoは会話を生成したconsumer codeの証明ではない | worker-queue | 既存テスト | tests/worker-body-pipeline.test.ts:1225 (+ :1247, tests/worker-body.test.ts:107) |
| LL-493 | bridge-last rolloutの事前gateへ新版Publisherの実処理結果を要求しない | deploy-cloudflare | 人が判断 | Order of release gates and production read-back is an operational decision |
| LL-494 | 保存予算で除外中の本文 Queue に全件の有限 ETA を示さない | worker-queue | 既存テスト | tests/web-queue-health.test.ts:21 (+ :29) |
| LL-495 | developの古い生成dataは文書だけのpre-pushを止めず、変更範囲で鮮度を判定する | git-agent-ops | 既存テスト | tests/pre-push-data-freshness.test.ts:135 (+ :256) |
| LL-496 | shard 全欠落と再シリアライズしたハッシュを移行済みsnapshotの証拠にしない | data-schema | 静的検査 | Helpers and Publisher/CI paths are tested (tests/body-shards.test.ts:54, tests/ci-current-data.test.ts:193), but no test covers the Web reader's raw import and mode check in web/src/lib/bodies.ts:37-60 |
| LL-497 | Web unitの旧file mockは実shard globと独立にしないとfull suiteだけ失敗する | testing | 静的検査 | No check on mocks of the body data files; tests/web-data.test.ts:74 correctly mocks the reader |
| LL-498 | 新しいworktreeではunitが通ってもhookのroot Playwright binaryが無い場合がある | git-agent-ops | 人が判断 | State of node_modules in a new worktree is local environment, not repository text; scripts/git-hooks/pre-push:133 already stops the push when the binary is missing |
| LL-499 | GitHub Actionsのbranch-filtered runs一覧をPublisher鮮度の正本にしない | publisher-ci | 既存テスト | tests/production-health.test.ts:55 |
| LL-500 | 合成exact検索はsitemap掲載対象だけを選び、候補ありの失敗を隠さない | testing | 既存テスト | tests/decision-journey.test.ts:89 (+ :114) |
| LL-501 | quality-audit CLI の型は root typecheck の検査範囲外 | testing | 人が判断 | tsconfig.json:20 still includes only harness/**/*.ts, so the CLI must be type-checked by hand; a require rule on that include would fail today |
| LL-502 | canonical勝者IDの交代前に現行shardの本文・対話を引き継ぐ | data-schema | 既存テスト | tests/worker-body-pipeline.test.ts:927 (+ :1167) |
| LL-503 | 検証で必ず落ちる要約jobをQueue retryとDLQに回さず、落ちた理由を残す | worker-queue | 既存テスト | tests/worker-queue.test.ts:1223 (+ tests/source-grounding.test.ts:167) |
| LL-504 | 失敗の印は全件に持たせ、印を書けない失敗は印に頼らず止める | worker-queue | 既存テスト | tests/worker-summary-requeue-guard.test.ts:142 (+ :177, :246, :257, :390, tests/publisher-commit-throttle.test.ts:365) |
| LL-505 | releaseのたびに作り直す生成物をfingerprintの対象フォルダに置かない | publisher-ci | 既存テスト | tests/generate-entry-id-redirects.test.ts:290 (+ :91, :115, :442, tests/pr-branch-flow.test.ts:66) |
| LL-506 | Pages Functionで静的HTMLを全文デコードすると、無料枠のCPU時間を超える | deploy-cloudflare | 既存テスト | tests/web-english-pages.test.ts:98 (+ :106) |
| LL-507 | `preventScroll`付きのfocusは、ページの拡大中に入力欄を画面の外へ残す | ui-interaction-a11y | 既存テスト | tests/e2e/smoke.spec.ts:8934 |
| LL-508 | data commitを間引いたら、KVから要約を読み戻す上限も見直す | worker-queue | 既存テスト | tests/publisher-commit-throttle.test.ts:664 (+ :673, :694, :704) |
| LL-509 | 発行元の写真の上に置く部品は、写真の中の文字と重ならない隅だけに限る | ui-layout | 既存テスト | tests/mobile-card-picture-led.test.ts:166 (+ :148, :203), tests/mobile-list-card-picture-led.test.ts:134 |
| LL-510 | マークアップを消す変更は、その class の CSS 規則も同じ変更で消す | ui-layout | 既存テスト | tests/portal-css-unused-classes.test.ts:173 (+ :192) |
