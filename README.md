# Tech Dashboard - AI Ecosystem Update Portal

AI 関連アップデート (Copilot / Claude / Codex / Gemini / Editor / Cline / VSCode / OpenCode / Local LLM / Agent FW / MCP / Tech News / Research の **13 カテゴリ**) を **一括で追跡** できるポータルサイト。Harness Engineering のプラクティスに沿って、AI エージェントが自律的に情報収集・正規化・公開を行う。

**現状**: GitHub Actions の Node publisher が registry の有効 source を **毎時自動収集** (6 バッチローテーション) し、Cloudflare の OIDC bridge 経由で Queue / KV を利用します。Astro 静的サイト生成、全体 RSS (`/rss.xml`)・主要更新 RSS (`/rss/major.xml`)・月別カーソルJSON (`/updates/index.json`)・カテゴリ別 RSS (`/rss/<category>.xml`)・JSON Feed 配信、Cloudflare Queue 分離の Anthropic Claude API (claude-opus-5-5) 要約パイプライン、Pagefind 全文検索、品質監査 Skill、AI Scrum 開発運用 Skill、UI 表示ガード Skill、Modern Web Guidance Skill、og:image 自動取得 (KV キャッシュ) まで動作可能です。現在の source 件数・coverage は `/status` を単一情報源として確認してください。

## 🔭 運用ステータス早見表 (Single Source of Truth)

「いま何が自動で動いていて、何が手動か」をここで一目で把握できるようにします。詳細手順は後段の各セクションを参照。

### 自動化されている処理

| 処理 | 実行主体 | トリガ | 失効時の影響 | 監視 |
|---|---|---|---|---|
| ソース収集 (registry sources) | GitHub Actions `Publisher` (Node 22) | Cron `0 * * * *` (毎時) を 6 batch ローテーション | データ更新が止まる。runtime fingerprint または snapshot 不一致時は publish を自動停止 | Publisher workflow / `/status` |
| 日本語/英語要約 (`summary*`) | Publisher → OIDC bridge → Queue `tech-dashboard-summarizer` → Anthropic Claude API (claude-sonnet-5-5, effort=medium) | 検証済み publish 後に最大 `ENQUEUE_MAX_NEW` 件/run を投入、consumer は 1 message/invocation | 既存表示は維持。LLM 失敗時は deterministic fallback で空欄を防止 | `health.fallbackTotal` / `health.summaryQueueBacklog` / `health.summaryQueueCooldownCount` / `health.summaryQueueDrainEstimateHours`。トークン使用量と成否は[要約生成のトークン使用量](#要約生成のトークン使用量) |
| 記事本文 (`data/bodies-[0-3].json`) | Publisher → OIDC bridge → Queue `tech-dashboard-body` → Anthropic Claude API (claude-sonnet-5-5, effort=high) | 本文は index と分離し、記事 ID の hash で4 shardへ配置する。evergreen、importance 2/3、直近 `BODY_RETENTION_DAYS` 日を保持候補にし、合計18MB・各9MBの運用targetを超える時だけ importance 1 → 2 → 3 → evergreen の順で最古から pruneする (LL-411)。旧 `data/bodies.json` は初回のlossless移行後も復旧用に凍結して保持 | 対象外・budget prune・本文無しの記事は要約と原文リンクを表示 | `health.bodyBacklog` / `health.bodyBudgetBytes` / `health.bodyShardBytes` / `health.bodyShardDigests` |
| summary deterministic fallback | Publisher / `scripts/apply-summary-cache.mjs` | data commit 前、または緊急修復時 | LLM timeout / 旧 cache 欠落時でも live index の summary 欠落を防止 | `health.summaryFallbacks` / `tests/data-schema.test.ts` |
| og:image 取得 | Publisher → OIDC bridge → KV | 毎時最大 1 件。data 検証と push 成功後だけ `og.v1` を更新 | サムネが no-image fallback になる | `health.ogCached` |
| `data/index.json` / `data/archive/*` / `data/stats.json` 更新 commit | Publisher workflow → built-in `GITHUB_TOKEN` | 全品質ゲート後、差分があるときのみ data allowlist を 1 commit にまとめる | サイトに反映されない、記事数推移が古いまま | GitHub Actions `Publisher` |
| サイト build / deploy | Cloudflare Pages (Git Integration) | `main` の push 検知 | サイトが古いまま | Cloudflare Pages dashboard |
| Worker コード deploy | GitHub Actions「Deploy Workers」(`.github/workflows/deploy-workers.yml`) | `workflow_dispatch` のみ。consumers (main / develop) → bridge (main) の順に手動実行。secret は environment `cloudflare-production` (main / develop 限定、承認者なし) | Worker 側のロジック修正が反映されない | run の最終 step (`secret list` で key の有無、bridge は `verify-worker-deploy.mjs`) |
| summary pipeline の読み取り診断 | GitHub Actions「Diagnose Cloudflare」(`.github/workflows/diagnose-cloudflare.yml`、`scripts/diagnose-cloudflare.mjs`、`scripts/summary-usage.mjs`) | `workflow_dispatch` のみ (main / develop)。deploy 用 token で要約と本文それぞれの Queue と DLQ の滞留、直近の期間に DLQ へ移ったメッセージ数、KV の日別書き込み数、Worker の実行 status、summarizer のログ ([要約生成のトークン使用量と成否](#要約生成のトークン使用量)の記録を含む)、[本文生成のトークン使用量](#本文生成のトークン使用量)の記録を読むだけで、何も書き換えない | 要約が KV に入らない原因 (consumer 未処理か KV 書き込み失敗か) を切り分けられない | run の Step Summary の Verdicts と各 section の OK / FAILED |
| Worker コード deploy 補助 (手元) | `scripts/git-hooks/pre-push` | `RUN_WORKER_DEPLOY=1 git push` かつ `main` push に `worker/` 差分あり | Worker 側のロジック修正が反映されない | push 時の出力 (deploy 成功後 `node scripts/verify-worker-deploy.mjs` で fingerprint 伝播を bounded polling 確認、非 blocking) |

本文 Queue の `health.bodyBacklog` は本文待ちの件数、`health.bodyBudgetEvictedIds` は保存容量の上限により**run をまたいで生成対象から除外中**の ID 集合です（今回 prune した件数ではありません）。Status は両方を区別して表示します。`/metrics.json.bodyQueueBudgetExcludedCount` は未記録なら `null`、空集合なら `0`、除外中なら重複を除いた件数です。除外がある間、`/metrics.json.bodyQueueDrainEstimateHours` は `null` とし、Status でも全件が処理されるかのような有限 ETA を出しません。Publisher が保存する `health.bodyQueueDrainEstimateHours` は変更しません。

Status と `/metrics.json.bodyQueueDrainEstimateHours` の本文の消化見込みは、新しく本文待ちになる記事を引いた正味の値です（`web/src/lib/queue-health.ts` の `bodyNetDrain`）。Publisher は data を commit した run ごとに `{ at, backlog, merged }` を `health.bodyBacklogTrend` に残し（直近 24 時間、最大 48 件）、サイトは「本文待ちの増減 + 取り込んだ本文数」から 1 時間当たりの流入を出して、1 run の本文上限 (`health.bodyEnqueueCap`) から引きます。標本が 6 時間分に満たない間は `null`（「目安を計算中」）、流入が上限以上のときは `null` と `bodyQueueNotShrinking: true`（「新着が上回り、減っていません」）です。`health.bodyQueueDrainEstimateHours` は本文待ち ÷ 上限のままで、表示には使いません。

### 手動運用 (年 1 回程度)

| 作業 | コマンド | 期日の気付き方 |
|---|---|---|
| `ANTHROPIC_API_KEY` 登録・更新 (必須) | GitHub Actions「Deploy Workers」を target `consumers`、`update_anthropic_key` にチェックで手動実行 (手元なら `cd worker-summarizer && npx wrangler secret put ANTHROPIC_API_KEY` と `worker-body` で同じ操作) | consumer `/health` が `ok: false` と `configError` を返す、または Anthropic の認証エラーが issue に出る |
| (shadow) detail-only増分配信の検証 | `docs/07-incremental-serving-shadow.md` の手順 | 専用private R2/D1とshadow Workerは準備済み。既定はoffで、deploy/bootstrapは明示承認時だけ |
| (緊急) 手動収集 | `npm run collect` | バックログ滞留時 (例: 1h に 5 件以上の新着) |
| (緊急) cache 済み要約の再反映 | `npm run summaries:apply-cache` | `data/_summary-cache.json` に有効な bilingual summary があるのに `data/index.json` 側が未反映の時 |
| (緊急) 不足要約のバルク補充 | `SUMMARIZE_MAX_NEW=400 npx tsx --env-file-if-exists=.env.local scripts/resummarize.mjs` | 過去エントリの `summaryJa` / `summaryEn` がまとめて欠けている時 |
| (migration) 旧 index 本文の sidecar 移行 | `npm run body:migrate` | **4 shard導入前だけ**。導入後は旧単一ファイルへの書戻しを拒否 |
| (緊急) og:image バックフィル | `node --experimental-strip-types scripts/backfill-og.mjs` | `image.source = "fallback"` が大量に残る時 |
| (緊急) リリースタイトル整形バックフィル | `node --experimental-strip-types scripts/backfill-release-titles.mjs` | バージョン番号のみのタイトルを補正したい時 |

### 構成情報の SoT (Source of Truth)

| 種別 | 場所 |
|---|---|
| 絶対ルール (常時読み込む要点、R-001 / R-027 全文) | [.github/copilot-instructions.md](.github/copilot-instructions.md) |
| 絶対ルールの詳細 / Pages 設定値 | [docs/rules/README.md](docs/rules/README.md) |
| Lessons Learned (LL-xxx) | [docs/lessons/README.md](docs/lessons/README.md)。静的検査は `node scripts/lesson-checks.mjs check` |
| 自動化アーキテクチャ決定の経緯 | `/memories/repo/automation-decision.md` |
| Publisher cron / quality gate | [.github/workflows/publisher.yml](.github/workflows/publisher.yml) |
| Free bridge / Queue / KV binding | [worker/wrangler.toml](worker/wrangler.toml) |
| Incremental serving shadow / R2 / D1 binding | [worker/wrangler.incremental.toml](worker/wrangler.incremental.toml) |
| サイト URL (canonical) | [web/src/lib/site.ts](web/src/lib/site.ts) |
| Sitemap の route 列挙 / protocol 上限 | [web/src/lib/sitemap.ts](web/src/lib/sitemap.ts) |
| Fully-free incremental serving shadow | [docs/07-incremental-serving-shadow.md](docs/07-incremental-serving-shadow.md) |
| ソース定義 (registry) | [harness/registry.ts](harness/registry.ts) |
| カテゴリ / 型定義 | [harness/types.ts](harness/types.ts) |

### データフロー (1 図に集約)

```
                ┌───────────────────────────────────────────────┐
               │ GitHub Actions Publisher (hourly, 6 batch)   │
               │  ├ immutable main SHA から baseline read     │
               │  ├ collect + normalize + dedupe + tag        │
               │  ├ hourly impact/schema/CAS                  │
               │  ├ daily/manual full Astro/Pagefind/E2E      │
               │  └ data-only non-force push                  │
                └───────────────┬───────────────────────────────┘
                               │ push 成功後だけ GitHub OIDC
                                ▼
                Cloudflare Free bridge → Queue / KV effects
                               │
                               ▼
                 Studio344/tech-dashboard:main (1 data commit)
                               │
                               ▼
              Cloudflare Pages Git Integration が build (root=web)
                                │
                                ▼
                   https://techdb.studio344.net/  (本番)
                   https://tech-dashboard-6a7.pages.dev/
```

> **Pages のデプロイは GitHub Actions から行いません。** Publisher workflow は data の収集、検証、commit と OIDC bridge 経由の Queue / KV effects だけを担当し、Pages deploy は Cloudflare Pages Git Integration が行います ([.github/copilot-instructions.md](.github/copilot-instructions.md) R-001 参照)。例外は Worker の deploy と `ANTHROPIC_API_KEY` / `GITHUB_DISPATCH_TOKEN` の登録で、手動実行専用の「Deploy Workers」workflow だけが行います。
> `.github/workflows/ci.yml` は **テスト目的のみ** で、Publisher workflow も Pages / Worker の deploy は行いません。

### 主要更新の新着履歴、RSS、記事シェア

- **履歴の正本はJSON**: `/updates/index.json`に`baselineSnapshotAt`、`latestCursor`、各月の`firstCursor`/`lastCursor`/`href`を公開します。`latestCursor`、月別の`firstCursor`/`lastCursor`、各eventの`cursor`は**10進数のJSON文字列**です（初期値は`"0"`、eventは`"1"`から）。`count`はJSON数値のままです。利用側は最終処理済みcursorを文字列で保持し、大小比較は辞書順でなく`BigInt(cursor)`などの数値順で行います。新しい月の`/updates/YYYY-MM.json`を取得して、最終処理済みcursorより大きいeventをsequence順に処理します。月別履歴は期限で削除しません。静的配信なので`?since=`などのqueryは月別取得の代用になりません。前回cursorが`"0"`なら全月を順に再生できます。
- Publisherの最初の実行では、**実行前のmain snapshot**に既にある適格記事を基準点へ登録し、その実行の新着からsequence 1で記録します。2回目以降、実効重要度 High (3/3)、実要約あり、詳細へ到達可能、hot/warm、元記事の公開日がsnapshot時刻以前、という条件を満たす記事だけをappendします。同一元記事・同一モデル発表、通常のpatch/prerelease、要約待ち、off-topic記事は出しません。`observedAt`は初めて適格になったPublisher snapshot時刻、`sourcePublishedAt`は元記事の公開日です。検索向け`publicationHold/noindex`は記事の閲覧可否ではないため、新着配信の禁止条件にはしません。
- `/rss/major.xml`は**上記履歴のうち、要約と解説本文が揃った記事のeventの最新100件だけ**をRSSへ投影します（`docs/09-editorial-quality-plan.md` 4.4）。本文がまだ無い記事のeventは月別JSONにだけ残り、本文が載るとRSSにも出ます。GUIDはstableなevent ID、`pubDate`は`observedAt`、`link`は当サイトの詳細です。RSSだけでは長期間未取得時に取りこぼすため、完全な再生にはJSONの月別cursorを使います。既存の全体RSS`/rss.xml`は変更せず、OPML`/feeds.opml`に両方を掲載します。
- 全体RSS・カテゴリ別RSS・arXiv・Knowledge・JSON Feedの各項目は、`link`(JSON Feedは`url`)が当サイトの詳細`/e/<id>/`です。項目の識別子はリンク先と分けています。RSSの`<guid isPermaLink="false">`は元記事URL、JSON Feedの`id`は記事IDで、どちらもリンク先を変えても動かしません(動かすと購読者に全件が再配信されます)。元記事URLは本文末尾の「元記事: URL」と、JSON Feedの`external_url`に残します。実装は`web/src/lib/rss.ts`の`feedItemSiteUrl` / `feedItemBodyText`です。
- 朝ダイジェスト`/digest/`（試作）は、前日（日本時間）の主要更新を1ページにまとめます。遅れて届いたHighの記事は、上記履歴の`observedAt`で判定して翌朝のページに載せます。選定ルールは[朝ダイジェスト 設計](docs/08-morning-digest-design.md)を参照してください。
- 記事詳細と主要カードのシェアは端末の共有シートを使い、非対応時はタイトルとURLをコピーします。クリップボードも使えない場合は手動コピー用ダイアログを開きます。元記事へ直接遷移するカードは元記事を共有し、当サイトの詳細は表示言語に対応するURL (英語なら`/en/e/<id>/`) を共有します。
- 記事詳細に有効な AI 対話がある場合は、選ばれた非公開の外見参照からこのサイト用に独自に描き起こしたポコ（疑問を持つ聞き手）と、TECH Dashboard 独自の編集キャラクター「TECHガイド」（回答役）のイラストで表示します。参照画像そのものはリポジトリや Web に含めず、ポコの SVG は承認済み公式素材ではなく試作です。保存済みの旧配役の対話は上書きせず、明らかな旧名への呼びかけだけ表示時に整えます。要約・本文・対話の事実は変更せず、対話や本文が無い記事に偽のキャストや生成予告は表示しません。
- **外部サービスへの自動投稿は未接続です。** RSSをそのまま転送せず、汎用eventのconsumer側で最終cursor、送信済みID、レート制限、失敗時の再試行・停止を管理します。通常記事の詳細URLは保持期間後に消える可能性があるため、外部への自動送信を有効化する前に恒久リンクを整備してください。
>
> 第2段階の増分配信は、専用R2へcontent-addressedなdetail HTMLを生成し、専用D1 pointerでshadow generationを切り替える**無効既定の検証経路**だけを追加しています。productionは引き続きPagesです。Workers Static Assetsの差分uploadをsource-level増分生成とは扱わず、全route family、search、traffic、CPU、rollbackのcutover gateが揃うまでPages buildを止めません。

## ドキュメント構成

| #   | ドキュメント                                                            | 概要                                         |
| --- | ----------------------------------------------------------------------- | -------------------------------------------- |
| PRODUCT | [プロダクト基準](PRODUCT.md)                                        | 5 分以内の読む・共有判断と WCAG 2.2 AA の成功基準 |
| CHANGELOG | [変更履歴](CHANGELOG.md)                                           | 利用者向け・データ・運用基盤の主要な変更履歴 |
| 00  | [Harness Engineering リサーチ](docs/00-research-harness-engineering.md) | Anthropic / OpenAI の原典を元にした原則整理  |
| 01  | [システム設計書](docs/01-architecture.md)                               | アーキテクチャ・データモデル・データフロー   |
| 02  | [Agent / Skill / Hook / Prompt 構成](docs/02-agents-skills-hooks.md)    | ハーネスの内部構成と責務分割                 |
| 03  | [UI/UX デザイン案](docs/03-design-mockup.md)                            | 画面構成・ワイヤーフレーム・デザイントークン |
| SPEC | [本番サイト仕様 (現状)](docs/SPEC.md)                                | カテゴリ/ソース/表示仕様の現行定義 (`/status` と registry を併読) |
| 04  | [サイト仕様書 v1.0 (草案)](docs/04-site-spec.md)                        | 計画段階の草案 (現状は SPEC.md が正)         |
| 05  | [AI Scrum Harness 適用設計](docs/05-ai-scrum-harness.md)                | Orchestrator / サブエージェント運用方針      |
| 06  | [Worker 分割設計](docs/06-worker-split-design.md)                       | Free publisher、OIDC bridge、Queue 分離、publisher contract |
| 07  | [Fully-free incremental serving shadow](docs/07-incremental-serving-shadow.md) | detail-only増分生成、R2/D1 shadow、無料枠、cutover/rollback gate |
| 08  | [朝ダイジェスト 設計](docs/08-morning-digest-design.md)                  | `/digest/` の選定ルール、画面、決めてほしいこと |
| 08b | [cold 記事の個別URLの扱い (提案・未承認)](docs/08-cold-article-links.md) | ページの無くなった記事のリンクを月別アーカイブへ送る案 |
| 09  | [編集品質の引き上げ 段階計画](docs/09-editorial-quality-plan.md)         | 掲載ゲート、複数ソース統合、文章量と考察、速報性、画像の実測と段階計画 |
| 02c | [ユーザカスタマイズ](docs/02-customization.md)                          | OPML / YouTube / HN クエリの追加方法         |

モック: [`docs/mockups/`](docs/mockups/) (mockup-D が確定デザイン)

## クイックスタート

```bash
# ============ 初回セットアップ ============
npm install                  # ルート依存
bash scripts/install-hooks.sh # pre-commit / pre-push hook (secret scan / typecheck / test / web build / worker deploy 補助) を有効化

# ============ ハーネス (ルート) ============
npm run typecheck            # 型チェック
npm run collect              # registry の有効 source を収集 → data/index.json 生成
npm run collect:dry          # ドライラン (ファイル書き込みなし)
npm run publisher:contract -- --dry-run # harness runtime fingerprint の同期確認

# ============ Web サイト ============
cd web
npm install
npm run dev                  # http://localhost:4321 で開発サーバ
npm run build                # dist/ に静的ビルド + Pagefind インデックス

# ============ 品質監査 ============
npx tsx .claude/skills/quality-audit/run.ts
#   → data/_runs/audit-<ts>.md に Markdown レポート出力
npx tsx .claude/skills/quality-audit/run.ts --stdout --no-write
#   → 9 観点の完全な Markdown レポートを標準出力へ表示。data/_runs/ に書き込まない
# --stdout 単独は表示と保存の両方。--no-write 単独・未知/重複引数はエラー。

# ============ AI Scrum 開発運用 ============
# Claude Code / Copilot Agent から /skill ai-scrum を実行

# ============ UI 表示ガード ============
# Claude Code / Copilot Agent から /skill ui-display-guard を実行

# ============ Modern Web Guidance ============
# 初回導入 / 更新: developer.chrome.com/docs/modern-web-guidance の推奨 CLI
npx -y modern-web-guidance@latest install

# HTML / CSS / client-side JS / アクセシビリティ / パフォーマンス / セキュリティの変更前に Chrome の最新ガイドを検索
npx -y modern-web-guidance@latest search "optimize LCP image priority" --skill-version 2026_05_16-c5e7870
npx -y modern-web-guidance@latest retrieve "optimize-image-priority"
# 広めの UI 変更では基礎 guide も先に確認する
npx -y modern-web-guidance@latest retrieve "accessibility,css,performance,security"
```

### 品質ゲート: テスト & Git Hooks

実装変更で壊しやすい箇所を 3 層で守ります。

| 層 | コマンド | 内容 | 速度 |
|---|---|---|---|
| Typecheck | `npm run typecheck` | TypeScript 型チェック | 速い |
| Worker Typecheck | `npm --prefix worker run typecheck && npm --prefix worker-summarizer run typecheck && npm --prefix worker-body run typecheck` | Cloudflare Worker / Queue consumer の型チェック | 速い |
| Unit | `npm test` | Vitest による関数単位の検証 (要約 JSON パース、Web ロジック、`data/index.json` スキーマ) | 速い (~1s) |
| Web build | `npm run build:web` | Cloudflare Pages と同じ Astro + Pagefind build を実行し、30秒 heartbeat、phase別 CPU/RSS・route familyを記録。Cloudflare Freeの20,000 filesから2,000 filesの安全余裕を引いた18,000 files、20分build ceilingから2分の余裕を引いた18分、sitemap/canonical HTML parity (`noindex` 宣言ページのみ非収録を許容し、逆に `noindex` が sitemap にいる場合は失敗)、redirect除外、内部detail link実在をfail-closedで検証 | 中程度 |
| E2E | `npm run test:e2e` | Playwright (Chromium) でトップ表示・記事詳細・言語切替を検証 | 中程度 (~30s + build) |
| 5分判断ジャーニー | `node --import tsx scripts/measure-decision-journey.ts` | production Web buildを1回だけ生成してPlaywright previewへ再利用し、desktop/mobileのHome判断面、sitemap掲載済み（本文がありindexableな）Timeline記事のexact検索または該当記事が無い場合の正直な0件回復、RSS/OPML発見、実404回復、optionalな要約待ち状態を計測。indexableな記事が検索で見つからなければ失敗します。step到達、操作上限、document navigation列、viewport/scroll、正確な回復経路を合否判定に使います。経過msは現行runのstdout JSONにだけ情報値として出し、履歴baselineへ保存、過去runと比較、delta警告・失敗には使いません。JSONは64KiB以下、`fieldData:false`でありfield dataやCore Web Vitalsではありません。検証済みの`web/dist`を再利用する場合だけ`--reuse-build`を指定 | 中程度 |
| Secret scan | `npm run secrets:scan` | tracked file の secret / private key / 高リスクファイル名を検証 | 速い |
| Worktree secret scan | `npm run secrets:scan:worktree` | tracked + untracked non-ignored file を検証し、ignored local secret store は値を読まず path だけ警告 | 速い |
| Dependency audit | `npm run audit:all` | root / web の npm advisory を確認。既知 advisory がある間は CI では soft gate として扱う | 速い |
| 全部 | `npm run test:all` | Typecheck → Unit → Web build → E2E をまとめて実行 | |

Git hook は `bash scripts/install-hooks.sh` で 1 回有効化します。

`npm test` は `web/src/lib/*` を import するテストを含むため、`web/node_modules` が無い場合は `scripts/ensure-web-deps.mjs` が自動で `npm --prefix web ci` を実行します。これにより fresh clone 直後でも root 側の unit test が CI と同じ前提で動きます。

| Hook | 実行内容 | スキップ |
|---|---|---|
| `pre-commit` | `main` / `master` / `develop` への直接 commit 拒否 → staged file の secret scan → `.ts/.tsx` がステージされていれば `npm run typecheck` | Typecheck のみ `SKIP_TYPECHECK=1 git commit` |
| `pre-push` | protected branch への直接 push 拒否 → push 対象 commit range の secret scan → `npm test` (unit) → `npm run build:web` → Publisher Playwright E2E (生成Home・記事詳細・metrics・Archive・404) → `RUN_WORKER_DEPLOY=1` の場合のみ `wrangler deploy`。develop 向けの文書・規則のみの PR は下記の鮮度警告を適用。warm/cold・exact tag・navを含む全PlaywrightはPR CIで必須 | `SKIP_TESTS=1` / `SKIP_WEB_BUILD=1` / `SKIP_E2E=1`。Worker deploy は `RUN_WORKER_DEPLOY=1 git push` |

Secret scan は値を表示せず、検出種別・ファイル位置・ハッシュだけを出します。ローカル作業ツリー全体を確認する場合は `npm run secrets:scan:worktree`、全履歴を手動確認する場合は `npm run secrets:scan:history` を使います。

ローカルの `pre-push` に限り、単一の作業ブランチからの差分が**現在の `origin/develop` を祖先とする文書・規則のみ**なら、古い develop index の36時間超過を明示的な警告に留めます。対象はルートの Markdown、`docs/`・`.github/agents|instructions|knowledge/`・`.claude/knowledge|rules|skills/` の Markdown と、鮮度ポリシー自身の `scripts/git-hooks/pre-push`、`scripts/pre-push-data-freshness.mjs`、`tests/data-schema.test.ts`、`tests/pre-push-data-freshness.test.ts` だけです。hook は remote develop の実 SHA と追跡 ref、push ref、作業ツリー、**develop からの累積 PR 差分**を照合し、判定できない場合や `data/**`、Web・Publisher・Worker 等の code / unknown path が含まれる場合は通常の36時間 gate を維持します。secret scan は従来どおり push 対象 commit range で実行し、unit の他の schema 検査、Web build、該当 E2E も省きません。`ALLOW_STALE_DATA=1` は hook から unit test へ渡しません。

protected branch への直接 commit / push は通常禁止です。当該セッションでユーザーが直接書き込みを明示承認した場合だけ、`ALLOW_PROTECTED_BRANCH_WRITE=1` を指定できます。作業ブランチと PR を使う通常作業では指定しません。

通常のPRは `working branch -> develop`、production releaseは `develop -> main` の2段階です。GitHub default branchはscheduled Publisherのため`main`に維持するので、PR作成時は `gh pr create --base develop --head <branch>` を明示します。main向けrelease PRはancestryを保つmerge commit (`gh pr merge --merge`) を使い、squash/rebaseしません。`main -> develop`はhotfix/release後のbacksync PRだけに使います。Publisherのdata-only main commitはdevelopへ複製しません。

in-place session では branch と index が全 turn で共有されます。Git mutation を行う前に session automation と先行 turn を停止し、current branch、status、push 先 ref を直前に再確認してください。

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) は **検証目的のみ**で、デプロイは行いません。main/develop pushと両branch向けPRでbranch-flow gateを実行し、feature→mainを拒否します。push / PR ごとに dependency audit (soft gate) + `typecheck + npm test + npm run build:web + npm run test:e2e` を実行し、Cloudflare Pages の build 失敗を事前に検知します。

develop は Publisher の生成dataを受け取らないため、develop pushとPRのCIは `scripts/ci-current-data.mjs` でremote mainの**同一immutable SHA**から `index`、`bodies`、全archive月とindex、`stats`、公開承認manifestをpinします。unit・Web build・E2Eは同じartifactを検証し、PR自身の`data/updates/_index.json`は保持します。mainのindexが36時間を超えて古い場合やPRが生成dataを意図的に変更した場合は上書きせず失敗します (backsyncで取り込んだdataは、mainの履歴に同じパス・同じ内容の版があれば、その後mainが進んでいても変更に数えません。mainの履歴にない内容は拒否します)。main pushのCIはそのcommit自身のdataを検証します。`ALLOW_STALE_DATA=1`はCIで使いません。

通常の GitHub review と任意の code review / security review は、変更リスクに応じて引き続き利用できます。ただし session 固有の承認コメントや repository variable を使う専用 clearance は CI / merge の必須条件にしません。

現時点の dependency audit 既知事項:

| 範囲 | Advisory | 対応方針 |
|---|---|---|
| root | なし (`npm audit --json` total=0) | 継続監視のみ |
| web | `esbuild >=0.27.3 <0.28.1` low (Astro 6 系の依存として残存) | `astro@7` への semver-major 移行で解消可能。現タスクでは互換性維持のため Astro 6.4.8 まで更新 |

### 環境変数 (要約パイプライン)

要約 (`worker-summarizer/`)、本文と記事対話 (`worker-body/`)、ローカルの `npm run collect` とバックフィル系スクリプトは、すべて **Anthropic Claude API** (`claude-opus-5-5`) だけで生成します (実装: `worker/src/anthropic-client.ts`)。GitHub Copilot 経由の呼び出しは 2026-11-26 に廃止しました。本番 Worker は収集と publish に専念し、Queue consumer が 1 entry ずつ生成します。

```bash
# 本番 Queue consumer (キーは対話プロンプトで入力。コマンドラインやチャットに貼らない)
cd worker-summarizer && npx wrangler secret put ANTHROPIC_API_KEY
cd ../worker-body && npx wrangler secret put ANTHROPIC_API_KEY

# ローカル (.env.local は .gitignore 済み)
ANTHROPIC_API_KEY=sk-ant-...
```

キーが無い場合の挙動:

- Queue consumer は job ごとに「`ANTHROPIC_API_KEY is not configured`」の明示エラーで retry し (最終的に DLQ)、`/health` は `ok: false`、HTTP 503、`configError` を返します。`npm run health:prod` も同じ理由で失敗します。
- バックフィル系スクリプト (`scripts/backfill-*.mjs`) は API を呼ぶ前に同じエラーで終了します。
- ローカルの `npm run collect` だけは警告を出して要約フェーズをスキップします (ローカル dev を妨げないため)。

調整値 (Worker では `wrangler.toml` の `[vars]`、ローカルでは `.env.local`):

| 変数 | 既定 | 用途 |
|---|---|---|
| `SUMMARIZE_MODEL` / `BODY_MODEL` | `claude-opus-5-5` (本番の 2 consumer は `wrangler.toml` で `claude-sonnet-5-5`) | 使用モデル。`claude-` で始まらない ID は明示エラー |
| `SUMMARIZE_MODEL_FALLBACKS` / `BODY_MODEL_FALLBACKS` | なし | API エラー時に順に試す Claude モデル (comma 区切り) |
| `SUMMARIZE_EFFORT` / `BODY_EFFORT` | `medium` / `high` | 思考の深さ (`low`〜`max`)。不正値は job を失敗させる |
| `SUMMARIZE_MAX_TOKENS` / `BODY_MAX_TOKENS` | `16000` | 思考 + 回答の合計上限 |
| `SUMMARIZE_TIMEOUT_MS` / `BODY_TIMEOUT_MS` | `120000` / `180000` | 1 回の API 呼び出しの上限 |
| `ENQUEUE_MAX_NEW` | `35` | Publisher 1 run 当たりの要約 Queue 投入上限 (`scripts/run-publisher.ts` で指定) |
| `KV_LOOKUP_CAP` | `300` | 要約が KV に出来上がっているかを Publisher が 1 run で確認する記事数の上限 (`scripts/run-publisher.ts` で指定)。確認しなかった記事は要約が無いものとして再投入するため、要約待ちの記事数より大きく保つ (下限は R-026) |
| `ENRICHMENT_ENQUEUE_MAX_TOTAL` | `53` | 要約と本文が共有する 1 run 当たりの生成枠。要約 1 件を 1、本文 1 件を 6 と数えるので、本文は 1 run に最大 8 件 (`worker/src/body-queue.ts`)。値は `scripts/run-publisher.ts` が run ごとに `enrichmentEnqueueCapAt` (`worker/src/enrichment-cap.ts`) から取る。2027-01-02 に `35` から常設で引き上げた（期限なし）。`65` は 2026-12-29 23:59:59 JST までの一時的な値で、すでに終わっている |

安全側の挙動: 安全分類による拒否はサーバー側 fallback (`fallbacks: "default"`) で別モデルが再実行し、最終的な拒否や `max_tokens` 切れは例外として model chain / Queue retry に戻します (途中で切れた本文や JSON を KV に書かない)。課金は Anthropic の API 料金です。要約生成が使ったトークン数は、次の節の方法で確認できます。

### 要約生成のトークン使用量

要約 Worker (`tech-dashboard-summarizer`) は、Queue の配信 1 回ごとに、使ったトークン数と結果を 1 件の構造化ログ (`event: "summary-usage.v1"`) として Workers Logs に残します (実装: `worker-summarizer/src/usage-log.ts`)。保存されなかった回答に使ったトークンも数えます。

GitHub Actions「Diagnose Cloudflare」を手動実行すると、Step Summary の `Summary generation usage (last Nh)` に次の集計が出ます (実装: `scripts/summary-usage.mjs`)。N は実行時に指定する `hours` (1〜72、既定 24) です。要点は Verdicts にも出ます。

- 配信の結果 (`outcome`) ごとの件数と、モデルの呼び出し回数
- 種類 (入力、出力、cache)、モデル、日 (UTC) ごとのトークン数
- 保存されなかった回答に使ったトークンの割合と、その理由
- 集計期間内に保存した、または保存済みだった記事の要約を、もう一度生成して保存した件数
- 保存されなかった回答にトークンを多く使った記事

| `outcome` | 意味 |
|---|---|
| `stored` | KV に要約がある。新しく生成して保存したか、使える要約が既にあったので生成しなかった |
| `rejected` | 要約は返ったが、内容の自動検証に通らなかった。保存せず、Publisher が 2 時間以上あとに投入し直すのを待つ |
| `deferred` | 生成したが、KV の 1 日の書き込み上限に達していて保存できなかった。以後、上限が戻る日本時間 9 時 (UTC 0 時) までは生成せず、次の `paused` になる。ただし新しい実行環境 (isolate) は上限を知らないため、1〜2 件生成してまた `deferred` になる |
| `paused` | 書き込み上限に達したと分かっているので、生成しなかった。トークンは使っていない。要約は、上限が戻ったあとの Publisher の投入で生成する (Cloudflare の Queue 設定の Paused とは別) |
| `retry` | それ以外の失敗 (API エラー、timeout、途中で切れた回答、項目が欠けた回答など)。Queue に戻し、再配信の上限を超えると、失敗した job をためる別の Queue (DLQ) に入る |

生成しなかった配信も 1 件として記録し、`calls` は空になります。使える要約が既にあって生成を省いた回数は、集計の `deliveries by outcome` の `stored` から `calls by result` の `stored` を引いた数です。書き込み上限のために生成しなかった回数は、`paused` の件数です。

合計が実際より少ない可能性があるときは、次の語で始まる文が、集計の先頭と、Verdicts の使用量の文の後ろに出ます。

| 表示 | 意味 |
|---|---|
| `INCOMPLETE` | Cloudflare が数えた件数より、読めた記録が少ない (記録が多いときなど) |
| `UNREADABLE` | 形式が想定と違う記録があり、そのトークンを数えていない |
| `UNKNOWN` | 使用量が返らなかった呼び出しがある (timeout など)。課金されている可能性がある |
| `UNLOGGED` | 正常に終わらなかった実行がある。記録を残せなかった可能性がある |

1 件の記録には、記事 (`url`、`entryId`、`source`)、何回目の配信か (`delivery`)、合計 (`callCount`、`totalTokens`、`unstoredTokens`)、呼び出しごとの `calls[]` (`model`、`result`、`reasons`、モデル別の `usage`) が入ります。合計は、Cloudflare ダッシュボードの Query Builder で足し上げるための値です (Workers Logs の保存期間は 7 日)。`calls[].result` は `stored` (保存した)、`unwritten` (検証は通ったが KV に書けなかった)、`rejected` (項目が欠けたか、検証に通らなかった)、`failed` (API エラー、timeout、拒否、途中で切れた回答) のいずれかです。

数え方と範囲:

- 安全分類の拒否で別モデルが再実行したときは、答えたモデルだけでなく、動いた全モデルのトークンを数えます。
- 拒否や `max_tokens` 切れで捨てた回答も、API が返した使用量を記録します。timeout、接続エラー、HTTP エラーでは使用量が返らないため、0 ではなく `usage: null` と記録します。このうち HTTP エラーは課金されません。
- 数えるのはトークンだけで、金額は出しません。
- 記録のために API 呼び出しや KV への読み書きは増やしていません。KV の無料枠は 1 日 1,000 回の書き込みで、保存できなかった要約は作り直しになるためです。
- ローカルの `npm run collect` とバックフィル系スクリプトは、まだ記録していません。

### 本文生成のトークン使用量

本文 Worker (`tech-dashboard-body`) も同じ仕組みで、Queue の配信 1 回ごとに 1 件の構造化ログ (`event: "body-usage.v1"`) を残します (実装: `worker-body/src/usage-log.ts`)。「Diagnose Cloudflare」の `Body generation usage (last Nh)` に、要約と同じ集計に加えて次の 2 つが出ます。

- `by kind of call`: 呼び出しの種類ごとのトークン数。`body-ja` / `body-en` (現行形式の本文)、`chat` (記事対話)、`feature-ja` (編集品質 段階 2 の読み物型記事と要点)、`stage2-body-en` (段階 2 の英語の本文・要約)、`stage2-verify` (別モデルによる照合)。古い記録には `stage2-body-ja` / `stage2-analysis` (2026-12-27 より前の段階 2) も出ます
- `editorial stage 2, deliveries by result`: 段階 2 を試した配信の結果。`applied` (読み物型で保存)、`fallback` (現行形式で保存) と、その理由 (`verification-rejected`、`unusable-feature-ja:<理由>`、`feature-monthly-cap` など)。古い記録には `no-analysis` も出ます

記録の形は要約と同じで、`calls[]` に `kind` が、記録に `stage2` (`status`、`reason`、全文の文字数、書き手 `writer`、照合した文の数、不支持とされた文の数) が加わります。`outcome` は `stored` / `deferred` / `retry` の 3 つです。本文 Worker の実行 status は読んでいないため、記録が 0 件のときは「実行回数は不明」と出ます。

### 編集品質 段階 2 (重要度 3 のみ)

重要度 3 の記事の**新しい本文**だけ、元記事の全文 (12,000 字まで) を材料にして、AI ライターの署名が付いた日本語の**読み物型記事** (3,500〜4,500 字が上限の帯。全文が短ければ短く)、要点 3 つ、英語の本文と要約を作ります (実装: `worker/src/feature-article.ts`、`worker/src/writers.ts`、`worker/src/editorial-stage2.ts`、`worker-body/src/index.ts`。計画と費用: [docs/09-editorial-quality-plan.md](docs/09-editorial-quality-plan.md) 6.5、6.6)。2026-12-27 より前の段階 2 にあった別項目の考察 (`analysisJa` など) は作らなくなり、考察・感想・背景・展望は本文の流れに入ります。考察つきで保存済みの記事は、そのままの表示で残ります。

- **書き手**は 3 名で、記事のタグ・配信形式・カテゴリから機械的に決まります (`assignWriter`。モデルは選びません)。深町レン (主筆。経緯の中に出来事を置く)、回路ミナ (技術解説。ツールとリリースの記事)、待田ソウ (検証。ベンチマーク・セキュリティ・法務・研究の記事)。書き手は文体と読み方の型だけで、経歴も体験もありません。「使ってみた」「取材した」のような表現がある回答は破棄します。実在の書き手や媒体の名前は、プロンプトにも署名にも出しません。ページの署名は「アバター＋名前」で (AI が生成した文章であることと、書き手が実在の人物ではないことは、ページ末尾の注記に書きます)、名前の横に担当は書きません (担当は `worker/src/writers.ts` の `roleJa` としてプロンプトにだけ渡します)。アバター (`web/public/avatars/`) は実在の人物に似せていないイラストで、署名は 3 体の得意ジャンル・特徴・文体をまとめた AI ライター紹介 (`/writers/`、`web/src/pages/writers.astro`) へリンクします。
- **事実と考察の見分け**: 事実を述べた文は文末に出典番号 (`[1]` が元記事、`[2]` 以降がこのサイトの過去記事。最大 3 件) を付け、考察の文は番号を付けずに「編集部としては」などの言い回しで書きます。記事ページは番号を出典一覧へのリンクにします。他の人の意見は、出典に書かれているものだけを番号つきで書きます。
- **独立確認**: 書いたモデルとは別のモデル (`BODY_VERIFY_MODEL`) が、書き手と共有しない呼び出しで、全文と過去記事に照らして**全ての文** (要点、読み物型記事、英語の本文と要約) を確認します。不支持の文が 1 つでもあれば、その記事は現行形式 (段階 2 より前の本文と要約) で作ります。照合の回答が読めないときも通過にはしません。照合の前に、要点の数、長さ、見出しの数、箇条書き、出典番号の範囲と数、体験の表現、考察の言い回しの有無を機械的に確かめます。
- 全文が取れない、または 1,200 字未満の記事は現行形式のままです。重要度 2 以下、既に本文がある記事、記事対話の修復 job は対象外で、作り直しません。
- 段階 2 を試すのは投入 1 回につき 1 度だけです (Queue の再配信では試しません)。呼び出しは 1 回の試行で最大 3 回 (読み物型記事、英語、照合) です。
- **月の上限**: 試行の数を UTC の月ごとに KV (`body.feature-count.v1:YYYY-MM`) で数え、`BODY_FEATURE_MONTHLY_CAP` に達したら、その月の残りは現行形式で作ります。照合で戻った試行も数えます。数を読めない、または書けないときは試しません。同時に処理された job では上限を 1〜数件超えることがあります。
- **英語版**は読み物型にしていません。英語の本文と要約 (照合済み) を表示し、署名の位置に「By the AI newsroom」と出します。
- **挿絵**: 元記事の画像は表示せず、冒頭とカードには自前の図柄を出します (2027-01-02 から)。元記事の画像が無い読み物型記事には、`web/src/lib/ai-illustrations.json` に登録した挿絵を「画像: AI生成（イメージ）」の注記つきで出す枠があります。**画像を生成する処理はこのリポジトリにありません** (登録は 0 件で、枠は何も表示しません)。挿絵の画風 (深町=版画風、回路=等角図解風、待田=切り絵風) と禁止事項 (写真風、実在の人物・製品・ロゴ、画像内の文字) は `worker/src/writers.ts` に記録しています。

| 変数 (`worker-body/wrangler.toml`) | 値 | 用途 |
|---|---|---|
| `BODY_EDITORIAL_STAGE2` | `1` | `1` 以外にすると段階 2 を止め、全ての job が現行形式になる |
| `BODY_VERIFY_MODEL` | `claude-opus-5-5` | 照合するモデル。`BODY_MODEL` / `BODY_MODEL_FALLBACKS` と同じモデルを指定すると job を失敗させる |
| `BODY_VERIFY_EFFORT` | `medium` | 照合の思考の深さ |
| `BODY_FEATURE_MONTHLY_CAP` | `60` | 読み物型記事を試す回数の月の上限 (UTC)。`0` にすると 1 件も試さない。数字以外は job を失敗させる |

現在の設定は本文 Worker の `/health` の `editorialStage2` で確認できます (止めているときは `null`)。

#### 読み物型記事を止める (キルスイッチ)

捏造が見つかったときは、まず表示を止めます。表示の停止は Cloudflare Pages の build 変数で、Worker の deploy は要りません。

| 止めるもの | 方法 | 効果 |
|---|---|---|
| 全ての読み物型記事の表示 | Pages の build 変数 `AI_WRITERS_DISPLAY=off` を設定して再 deploy | 読み物型記事のページは、本文が無い記事と同じ表示 (index の要約と元記事へのリンク) になる。署名、本文、出典一覧、挿絵は出ない。カード、robots meta、sitemap も同じ判定を通る |
| 特定の記事の表示 | Pages の build 変数 `AI_WRITERS_HIDE_IDS=<記事ID>,<記事ID>` を設定して再 deploy | その記事だけ上と同じ表示になる |
| これからの生成 | `worker-body/wrangler.toml` の `BODY_EDITORIAL_STAGE2` を `1` 以外に、または `BODY_FEATURE_MONTHLY_CAP` を `0` にして本文 Worker を deploy | 以後の job は現行形式になる |

- `AI_WRITERS_DISPLAY` は `off` / `0` / `false` / `no` / `stop` で止まります。それ以外の値と未設定は「表示する」です。
- 止めてもデータは消しません。変数を外して再 deploy すると戻ります。止めている間、英語版のそのページも要約だけになります (同じレコードの本文を出さないため)。
- 読み物型でない記事 (署名の無い従来の本文、考察つきの古い段階 2) は、どの変数でも変わりません。
- 実装は `web/src/lib/ai-writers.ts` (`aiWritersDisplayPolicy`) と `web/src/lib/bodies.ts` (`bodyForEntry`) です。

## デプロイ & 自動更新 (GitHub Actions Publisher + Cloudflare Pages)

通常運用では GitHub Actions Publisher が `data/index.json`、`data/bodies-[0-3].json`、`data/archive/*`、`data/stats.json` を検証して main に commit し、Cloudflare Pages の Git Integration が更新を検知してサイトを build / deploy します。初回移行に限り同一main SHAの旧 `data/bodies.json` から全件を4 shardとindexのSHA-256 inventoryへ同一data-only commitで移し、旧sourceは変更・削除しません。Queue / KV effects は data 検証と push の成功後だけ、GitHub Actions OIDC で認証した Free bridge へ送信します。

```
[GitHub Actions Publisher] ──毎時実行、commitは2〜3時間に1回──→ [data-only commit]
  │ (収集 + schema/impact/CAS gate)                        │ push to main
  │                                                        ↓
  ├── GitHub OIDC → [Cloudflare Free bridge]     [Cloudflare Pages Git Integration]
  │                    ├ Queue                              ↓ 単一production build
  │                    └ OG Cache (KV)            [Cloudflare Pages 本番サイト]
  ├── 毎日 02:17 UTC: full Astro/Pagefind/E2E reconciliation
  └── main drift / test failure / push failure 時は effects を送らない
```

毎時runは変更dataからroute impact manifestを作り、変更detail IDと、再計算が必要なpagination/category/tag/feed/sitemap/search/global shellを明示します。GitHub Actionsでは毎時の全static renderを行わず、全体driftは毎日のfull reconciliationとPR CIで検出します。productionはこのmigration sliceでもPages Git Integrationを維持するため、Pages build失敗時は直前の成功deploymentが残ります。

> **Workers Static Assetsへの次段階**: 同じ検証済みartifactを1回だけdeployする構成は、repository側のdual-publish/preview/rollback契約と、least-privilege Cloudflare API token・custom-domain parityの外部設定を別PRで検証してから切り替えます。このsliceは新しいCloudflare resource/secretを要求せず、現行productionを上書きしません。

> **構成決定の経緯**: 旧 `tech-dashboard` プロジェクトは Direct Upload 型で Git Integration へ切替不可だったため、いったん削除して同名で Git Integration 付きの新プロジェクトを再作成済みです (詳細は [.github/copilot-instructions.md](.github/copilot-instructions.md) の R-001 と [docs/lessons/deploy-cloudflare.md](docs/lessons/deploy-cloudflare.md) の LL-001)。

### 1. Cloudflare Pages (サイトビルド + デプロイ)

**本番 URL**: https://techdb.studio344.net/

Pages プロジェクトは Cloudflare dashboard で **Create application** → **Pages** → **Import an existing Git repository** から作成します (現行プロジェクトは構築済み)。

| 設定項目 | 値 |
|---|---|
| Git repository | `Studio344/tech-dashboard` |
| Production branch | `main` |
| Framework preset | `Astro` |
| Root directory | `web` |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Node.js version | `22` (`web/.node-version`) |
| Production deployments | Enabled |
| Preview deployments | 任意 |

custom domain `techdb.studio344.net` は新プロジェクトに移行済みです。再構築が必要な場合のみ、API token (`Pages Write`) で同じ設定を再現できます。

#### 共有・discovery metadata

各ページは言語ごとに1つのURLを持ちます。日本語版は`/status/`、英語版は同じpathに`/en`を付けた`/en/status/`です。静的ファイルは日本語版だけを生成し、`/en/`へのrequestはPages Function (`web/functions/en/[[path]].ts`) が同じ静的HTMLを読み、`<html lang>`とheadのlocalization marker (title、description、canonical、Open Graph、Twitter Card) を英語値へ置換して返します。英語版を静的生成しないのは、HTMLが倍になり`web/scripts/build-output-policy.mjs`のfile数・build時間の上限を圧迫するためです。

- **hreflang**: canonicalを持ち`noindex` propの無いページは、日本語版・英語版とも同じ`ja` / `en` / `x-default` (日本語版) の3本を出力する。
- **canonical**: それぞれ自分自身のURLを指す。
- **robots**: 元の静的ページの値をそのまま引き継ぐ。`noindex`の記事詳細は英語版も`noindex`で、解除は`web/src/lib/detail-index-policy.ts`の`DETAIL_INDEX_MODE`1か所で両言語に効く (`none` / `editorial` / `bodied`。条件と手順は[docs/10-noindex-adsense-readiness.md](docs/10-noindex-adsense-readiness.md))。
- **sitemap**: 日本語版だけを収録する。英語版はhreflangから発見される。
- **互換**: 以前の`?lang=en`付きURLは引き続き英語で開き、browserのaddress barは`/en/`へ置き換わる。Home・記事詳細ではPages Functionが従来どおり英語headを返し、canonicalは`/en/`側を指す。
- **`/en/`に無いもの**: feed、画像、JSON、低頻度tagのrecovery pageは英語版を持たず、元のURLへ302で移動する。必須markerを置換できないページは500 (`no-store`) でfail-closedにする。

URLの組み立てと言語判定は`web/src/lib/lang-url.ts`が正本です。`npm --prefix web run preview`は`astro preview`の前段で同じPages Functionを動かすため、`/en/`をlocalとE2Eでも確認できます。

元記事画像が無い記事とHomeは、repository内で決定論的に生成する`/social/tech-dashboard-v1.png`を使用します。画像は1200x630のPNGで、absolute custom-domain URL、content type、寸法、JA/EN alt metadataをOpen GraphとTwitter Cardへ出力します。元記事画像がある場合はそのabsolute URLを維持し、未確認のtypeや寸法を推測しません。SVG/AVIFなどsocial cardで扱えないことが分かっている形式は同じbrand PNGへfallbackします。

#### Privacy と任意広告

`/privacy/` は、運営主体、連絡先、日本での運営、localStorage、検索URL、外部media、Cloudflare、匿名いいね、Google AdSense、保持期間、利用者controlを日本語・英語で公開する正本です。記事閲覧、検索、Archive、RSS、JSON Feed は広告同意なしで利用できます。

- 広告選択はversion付きの`td:privacy-consent:v1` recordとしてbrowserのlocalStorageだけへ保存する。未選択、壊れたrecord、未知field/state、旧versionは全て広告OFFとして扱う。
- Google AdSenseは`techdb.studio344.net`で利用者が明示的に許可した場合だけclient scriptを追加する。local previewと`tech-dashboard-6a7.pages.dev`では、localStorageに許可recordがあっても読み込まない。
- rootの`/ads.txt`は`web/src/lib/site.ts`の`ADSENSE_CLIENT_ID`からauthorized seller lineを生成し、publisher IDの重複設定を持たない。
- 表示言語はlocalStorageに加えて共有可能な`/en/` pathへ反映され、検索URLは`?q=`/`?tag=`を含む場合がある。これらのURLは通常の配信requestとしてCloudflareへ届くため、browser内だけに留まる広告選択とは区別して説明する。
- local設定の消去と、現在のbrowser識別子に紐づくactive identity・匿名いいね・rate-limit行の削除は`/privacy/`から実行できる。これらのD1行には自動削除期限を設定していないため、このcontrolまたは運用上の削除まで保持される。

#### 匿名公開いいね (Pages Functions + D1)

Knowledge カードと記事詳細のいいねは、同一 origin の Pages Functions と専用 D1 を使います。お気に入り、アカウント、マイページ、記事保存は含みません。いいねは記事 route の保持期間を延長せず、live index から外れた記事を再公開しません。

本番で有効にする前に、Cloudflare Pages project へ次を設定します。コードを merge しただけでは、binding と key が無いためコントロールは利用不可のままです。設定状態は `/status` の「匿名いいねの設定状態」カードで確認できます (詳細は本セクション末尾)。

| 種別 | 名前 | 用途 |
|---|---|---|
| D1 binding | `REACTIONS_DB` | active匿名identity、記事ごとの匿名票、rate-limit state |
| Encrypted secret | `REACTION_HMAC_SECRET` | browser cookie の UUID を保存前に HMAC-SHA256 化 |
| Encrypted secret | `TURNSTILE_SECRET_KEY` | mutation ごとの Turnstile Siteverify |
| Build variable | `PUBLIC_TURNSTILE_SITE_KEY` | Astro がいいねコントロールへ埋め込む公開 site key |

```bash
# 1. 専用 D1 を作成し、表示された database ID を安全に控える
npx wrangler d1 create tech-dashboard-reactions

# 2. Wrangler が表示した d1_databases block を untracked の設定へ保存し、
#    production D1 へ schema を適用する
npx wrangler d1 execute REACTIONS_DB \
  --config web/.wrangler/reactions-production.jsonc \
  --remote \
  --file=web/migrations/0001_reactions.sql

npx wrangler d1 execute REACTIONS_DB \
  --config web/.wrangler/reactions-production.jsonc \
  --remote \
  --file=web/migrations/0002_reaction_identities.sql
```

`web/wrangler.reactions.local.jsonc` を `web/.wrangler/reactions-production.jsonc` へコピーし、all-zero の `database_id` を `d1 create` が表示した ID へ、`database_name` を作成時の名前へ置き換えます。binding は `REACTIONS_DB` のまま使います。このファイルは `.wrangler/` 配下のため Git には追加しません。Cloudflare dashboard の Pages project settings で `REACTIONS_DB` を作成済み D1 へ bind し、production の secret と build variable を登録します。Turnstile widget の許可 hostname には、実際に機能を有効にする custom domain と pages.dev domain だけを登録します。設定後は新しい Pages deployment が必要です。

ローカルでは公開 site key を `web/.env.local`、2 つの secret を gitignored の `web/.dev.vars` に置きます。最初に migration と Pages preview で同じ `--persist-to` directory を指定し、同じローカル D1 を共有します。`pages dev` だけを起動しても schema は自動適用されません。

```bash
cd web

# 1. local-only config で D1 binding を解決し、schema を適用する
npx --yes wrangler@4.85.0 d1 execute REACTIONS_DB \
  --config wrangler.reactions.local.jsonc \
  --local \
  --persist-to .wrangler/state/reactions \
  --file=migrations/0001_reactions.sql

npx --yes wrangler@4.85.0 d1 execute REACTIONS_DB \
  --config wrangler.reactions.local.jsonc \
  --local \
  --persist-to .wrangler/state/reactions \
  --file=migrations/0002_reaction_identities.sql

# 2. 同じ永続化 directory と D1 を Pages Functions へ bind する
npx --yes wrangler@4.85.0 pages dev dist \
  --compatibility-date 2026-05-01 \
  --d1 REACTIONS_DB=00000000-0000-0000-0000-000000000000 \
  --persist-to .wrangler/state/reactions
```

`wrangler.reactions.local.jsonc` の all-zero ID はローカル専用です。`--remote` では使いません。上記手順は schema 適用後の `GET /api/reactions`、identity bootstrap、D1 の identity/vote/rate-limit 行が意図した状態になることをローカルで確認します。

API contract:

- `GET /api/reactions?ids=<comma-separated ids>` は最大 50 記事の count と current browser の状態を返す。
- `POST /api/reactions/identity` は匿名 cookie とactive identity rowだけを確立する。票、count、rate-limit state は変更しない。既存cookieのhashにactive rowがなければ`409 identity_required`とcookie失効を返し、同じrequestではidentityを再生成しない。cookie失効後の別requestだけが新しいUUIDを発行できる。
- `DELETE /api/reactions/identity` はsame-origin requestだけを受け付け、現在のbrowser識別子に紐づくactive identity、全票、rate-limit行を1つのD1 transactionで削除してHttpOnly cookieを失効させる。削除にはD1とHMAC secretだけを使い、Turnstile設定には依存しない。cookieが無い場合も冪等に成功する。
- `PUT /api/reactions/:id` は確立済み cookie と `{ liked, turnstileToken }` の desired state を受け取る。cookie が無い場合は `409 identity_required` を返し、toggle command ではないため再送しても冪等。
- reaction mutationはactive identity確認、rate-limit更新、票変更、count読込を同一D1 transactionへまとめる。DELETEが先に完了したidentityは票やrate-limit行を再生成できない。
- `GET /api/reactions/config` は D1 binding・HMAC secret・Turnstile secret・public site key が「設定済みかどうか」を boolean だけで返す (`{ config: { databaseBinding, hmacSecret, turnstileSecret, publicSiteKey, configured } }`)。値そのものは一切返さない。Astro の静的 build は Pages Function の runtime binding を知り得ないため、この読み取り専用 same-origin endpoint が唯一の truthful な設定確認手段であり、`/metrics.json` のような build-time artifact へ推測値を書かない。
- browser UUID は `__Host-techdb_reaction_voter` HttpOnly cookie に保持し、生値と IP address は D1 に保存しない。
- cookie 削除や別 browser は別票として扱う best-effort contract。公開 count を identity や人気ランキングへ流用しない。
- `article_likes(voter_hash)` indexはcurrent-browser削除をfull-table scanにせず、existing D1へ`0002_reaction_identities.sql`を適用してから対応codeを本番反映する。

UI contract:

- いいねは progressive enhancement として扱い、batch count を正常取得できた control だけを表示する。設定不足や API 障害時は、無効な button や記事 link を遮る hit area を残さない。
- Knowledge では常時表示の説明、記事詳細では source/share utility と分離した専用 reaction panel を使い、匿名・非保存・非ランキングを操作地点で明示する。
- 大きな visible count は `1.2K` / `1M` のように短縮するが、accessible name と tooltip には locale に沿った正確な件数を保持する。
- mutation 失敗時は optimistic state を戻して server truth を再取得し、rate limit、Turnstile、service、network の原因に応じた JA/EN toast を表示する。keyboard focus は操作した button に維持する。
- `/status` は `GET /api/reactions/config` を progressive enhancement で読み、SSR 直後は neutral な「確認中 / Checking」を表示する。応答が揃うと「設定済み / Configured」(ok tone) か「未設定 / Not configured」(neutral tone、未設定の項目を JA/EN で列挙) のどちらかを表示し、endpoint に到達できない場合だけ別の neutral な「確認できません / Check unavailable」を表示して「未設定」と区別する。欠落・未到達のどちらも ERR/WARN 相当の色にはしない (この機能は安全に degrade する任意機能であり、障害ではないため)。テキスト更新は 1 回だけ解決する読み取りなので `aria-live` は使わず、既存の `aria-labelledby`/`aria-describedby` パターンで見出しと詳細文を関連付ける。

```bash
export CLOUDFLARE_ACCOUNT_ID=0438e47e5e23f7acd006da2e594f3559

curl "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/pages/projects" \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "tech-dashboard",
    "production_branch": "main",
    "build_config": {
      "build_command": "npm run build",
      "destination_dir": "dist",
      "root_dir": "web"
    },
    "source": {
      "type": "github",
      "config": {
        "owner": "himiyosh",
        "owner_id": "61819920",
        "repo_name": "tech-dashboard",
        "repo_id": "1216606051",
        "production_branch": "main",
        "production_deployments_enabled": true,
        "preview_deployment_setting": "all",
        "pr_comments_enabled": true
      }
    }
  }'

curl "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/pages/projects/tech-dashboard/domains" \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"techdb.studio344.net"}'
```

#### 手動デプロイ

通常運用では使用しません。移行前の旧 Direct Upload project へ緊急反映する場合のみ、以下を実行します。

```bash
cd web && npm run deploy:legacy
# → 旧 project tech-dashboard へ direct upload
```

### 2. GitHub Actions Publisher と Cloudflare Free bridge

multi-megabyte の data artifact を扱う重い処理は `.github/workflows/publisher.yml` の Node 22 job で実行します。`worker/` の `tech-dashboard-harness` は Workers Free で動く軽量 bridge で、scheduled handler や GitHub publish token を持ちません。bridge は GitHub Actions OIDC の署名と claims を検証し、allowlist 済み Queue / KV 操作だけを中継します。

```bash
cd worker
npm install
npx wrangler login                              # bridge deploy の初回認証

# KV ネームスペース (構築済み: id=6d67debb991742efadfec473a121f5fc)
# 新規環境では: npx wrangler kv namespace create SUMMARY_CACHE
# → 出力された id を worker/wrangler.toml の [[kv_namespaces]] id に反映

# Free bridge の検証と明示デプロイ
npm run deploy -- --dry-run
npx wrangler deploy
```

Publisher workflow は `0 * * * *` (毎時) で起動し、`17 2 * * *` (毎日 02:17 UTC / 11:17 JST) にfull reconciliationを追加実行します。registry の有効 source を 6 バッチでローテーション収集するため、**個別 source の再収集はおおむね 6 時間周期**です。runner は開始時に checkout と remote main の HEAD SHA を一致確認し、その immutable SHA から publisher contract、index、bodies、archive、stats を読みます。生成後に main が進んでいれば stale snapshot の commit と effects flushを中止し、次 run へ持ち越します。

**実行は毎時ですが、main への data commit は間引きます** (R-026、2026-12-24)。data commit 1 件ごとに Cloudflare Pages が全ページを再 build するためです。直前の data commit (`data/index.json` の `generatedAt`) から 2 時間未満の run は commit しません。2 時間以上経ち、main に無い URL の記事が 1 件以上あれば commit します。新着が無い場合は 3 時間以上経ち、差分がある時だけ commit します。サイトの更新はおおむね 2〜3 時間に 1 回になります。commit を見送った run も snapshot の確認と Queue / KV effects の flush は行うため、要約と本文の生成は毎時進みます。ただし、見送った run が KV から読み戻した要約と本文は main に残りません。commit する run が、出来上がった要約と本文を KV からもう一度読んで反映します (要約の読み戻しの上限は `KV_LOOKUP_CAP`、LL-508)。見送った run が集めた記事は main に残らないので、各 run は直前の data commit 以降の全 batch を取り直します (commit を見送った直後の run は 2〜4 batch 分を収集します)。間隔は `worker/src/index.ts` の `DATA_COMMIT_MIN_INTERVAL_MS` / `DATA_COMMIT_QUIET_INTERVAL_MS` だけで決まり、workflow input や repository variable では変えられません。

**起動は Cloudflare Cron Trigger から行います。** GitHub の `schedule` イベントはこのリポジトリで大きく遅延・間引きされ(2026-08-30〜09-13 は 1 日 24 回中 5〜9 回、開始時刻は 0〜59 分に均等に分散)、サイトの更新が平均 3 時間おきになっていました。bridge Worker (`tech-dashboard-harness`) の `*/30 * * * *` Cron が `worker/src/publisher-dispatch.ts` を実行し、最新の Publisher run(event 問わず)が実行中・待機中でなく、かつ 50 分以上前に作成されていれば `workflow_dispatch` で main を起動します。GitHub 側の遅れた schedule run はタイマーをリセットするだけなので実行が積み重ならず、約 1 時間に 1 回に揃います。dispatch は毎回 `dry_run=false` と `full_reconcile` を明示して送ります。毎時は `full_reconcile=false` (data 差分 gate だけ) で、02:17 UTC 以降の最初の dispatch だけ `full_reconcile=true` (full reconciliation) にします。その日の 02:17 UTC 以降に `Publisher / reconcile` の run (GitHub 側の `17 2 * * *` schedule や手動実行を含む) が既にあれば繰り返しません。lookup 失敗・dispatch 失敗・実行中 run で起動できなかった場合は 08:17 UTC まで次の tick へ持ち越します。input なしの `workflow_dispatch` は増分 run です (`full_reconcile` の既定値は `false`)。この Cron は HTTP 呼び出し最大 2 回だけで KV / Queue / harness を使わないため、Workers Free の 10ms CPU 上限(LL-200)内に収まります。

有効化には GitHub の fine-grained personal access token が必要です(Resource owner は `Studio344`、このリポジトリのみ、Repository permissions の **Actions: Read and write**)。発行した token を environment `cloudflare-production` の secret `DISPATCH_TOKEN` に登録し (GitHub は `GITHUB_` で始まる secret 名を受け付けないため。bridge 側には workflow が `GITHUB_DISPATCH_TOKEN` の名前で登録します)、GitHub Actions「Deploy Workers」を target `bridge`、`update_dispatch_token` にチェックで main から手動実行します (手元なら `worker/` で `npx wrangler secret put GITHUB_DISPATCH_TOKEN`)。リポジトリの owner が変わると以前の token は届かなくなるため、発行し直します。未登録の間、各 tick は何もしません(ログに `skipped (no-token)`)。token の期限切れ時も同じ状態になり、Worker Health の `publisher run is stale` で検知できます。

毎時のdata差分runはsecret scan、data schema、Publisher/impact regression、route-family growth、snapshot CASを通し、生成対象のdata fileだけをstageしてnon-force pushします。impact manifestは変更detail/body ID、archive月、category/tag、全件再計算が必要なaggregate familyを`$RUNNER_TEMP`へ記録します。毎日・manual full reconciliationは追加でroot/Worker typecheck、全unit、Astro + Pagefind build、Publisher E2Eを実行します。Queue と `og.v1` KV write は `$RUNNER_TEMP` の bundleへ遅延し、data push成功後だけ bridgeへ flushします。data差分がない runも final snapshot CASとcontract確認後に Queue / KV effectsだけをflushできます。collapse guardやCAS失敗時は effects bundleを保存しません。新しい repository secretは不要です。GitHub commitは built-in `GITHUB_TOKEN`、bridgeは専用 audienceのGitHub Actions OIDCを使います。

Claude API の要約は `worker-summarizer/` が 1 message / invocation で生成し、per-URL KV cacheに保存します。同じ要約の作り直しを減らすため、生成の前にKVを読み、Publisherが使える要約が既にあれば生成せずにackします。失敗した記事は`summarizer.issue.v1`の`recentFailures`に最大250件、6時間残し、Publisherは失敗から2時間(`SUMMARY_RETRY_COOLDOWN_MS`)、そのURLを再投入しません。KVの1日の書き込み上限に当たったisolateは、00:00 UTCまで生成せずにackします(isolateのメモリだけで覚えるため、新しいisolateは1〜2件生成してから止まります)。Queue consumerは summary-only contract (`titleJa + summaryJa + summaryEn`) で、`SUMMARIZE_TIMEOUT_MS=120000`、`SUMMARIZE_MAX_TOKENS=16000` (思考込み) とします。本文は `data/bodies-0.json`〜`data/bodies-3.json` に分離し、同じ記事IDは常に同じshardへ入ります。evergreen、importance 2/3、直近30日の保持gateとは別に、**合計18,000,000 bytes (hard 20,000,000)・各shard 9,000,000 bytes (hard 10,000,000)** を実serial化で測り、importance 1 → 2 → 3 → evergreen の順に決定論的にpruneします。evergreenは最後にpruneされますが免除ではありません (LL-411)。Publisher、Web build、手動data migrationは4 shardの完全性、index.healthの保存modeと**実ファイルbytes**のSHA-256 inventoryを検証します。移行前だけ旧単一ファイルをWebが読み、indexが4 shardを宣言した後は全shardが消えても旧本文へfallbackしません。旧単一ファイルは凍結して復旧用に残します。旧9MBのbudget-evicted IDは初回移行時に解除し、新しい枠内で通常のbounded Queueへ戻します。

異なるfeedが同じcanonical URLの記事を収集した場合、Publisherとarchiveの統合は内容を新しい方から取りつつ、ID・収集元・カテゴリーは既に公開済みの行を保ちます(`withEstablishedIdentity`、記事URL `/e/<id>/` を動かさないため)。過去に入れ替わった旧IDは、そのIDのページが無いときだけ、`web/redirects/entry-id-redirects.data.ts`の表に従って現IDへ301します。表は`npm run redirects:refresh`で更新します (手順は下の「記事IDの転送表」)。Pages FunctionsのバンドラがJSON import属性を扱えない場合があるため、JSONではなくTypeScriptモジュールにしています。掲載から外れた記事を別の収集元が拾い直した場合、Publisherは掲載中の記事としか照合しないため、掲載側のIDは新しくなります (archive側は元のIDのまま)。旧IDのページがarchive側に残っていなければ、次に表を更新してreleaseするまで旧IDは404になります。保持する収集元のfilterが新しい本文を落とす場合など、それでも勝者IDが変わる場合、Publisherは前回indexと今回の保持対象をcanonical URLで照合し、現在のshardにある検証済み本文・JA/ENの6発言対話・model・生成日時を新IDへ移してから旧IDをpruneします。両IDに異なる有効なrecordがあれば任意の優先順位で片方を捨てず、data publishをfail-closedで停止します。本文Queueが停止中でも安全なID移行はshardへ保存します。最終保持対象にいない記事の本文は従来どおりpruneし、凍結済み旧ファイルを自動fallbackや再生の入力にはしません。手動の`noise:clean`も同じID移行・衝突判定を共有します。

**移行の検証・release順序:** `node --import tsx scripts/verify-body-shard-migration.mts --main-sha <git ls-remoteで得た40桁のmain SHA> --measure-pack` は同一immutable mainのlegacy record全件を投影し、本文・6発言chat・model・生成日時を含む各recordのSHA-256と集合を照合します。`--measure-pack`は直近13 snapshotを**リポジトリ外の2つの一時git repoだけ**で再生し、両方へ`git gc`してpack sizeを比較します (試算であり実repoの将来容量ではない)。旧sourceを消さず、初回の承認済みPublisher runが4 shardとindex healthを**1つのCAS commit**で生成し、次runから本文を取り込みます。PRはdevelopへ統合してもproduction Workerをdeployしません。別途承認したdevelop→main releaseではR-027に従いQueue consumer→旧in-flight drain→main merge→旧writer停止確認→別承認のFree bridge更新→Publisher・Pagesのread-back順です。新shardのlossless parityとproduction build成功を確認するまで旧 `data/bodies.json` は削除しません。rollback時も新規本文を失う旧9MB版へ黙って戻さず、最新main SHAのshardを検証したうえで別の承認済み復旧手順を取ります。Cloudflare accountのbuild件数・費用はローカル計測から断定しません。

4 shardへの切替後、単一ファイルへ直接書く旧 `npm run body:migrate` と `scripts/backfill-bodies.mjs` は書戻しを拒否します。本文の追加はPublisherのbounded Queue、既存本文の修復は4 shard対応のtransaction migrationを使い、凍結した旧sourceへ新しい本文を戻しません。

要約は summarizer Worker 側の `SUMMARIZE_TIMEOUT_MS` (既定 120000 ms) で timeout します。Queue retry と次回 Publisher run の cache 再読みにより、一時的な API timeout / 5xx による欠落を次 run へ持ち越しにくくしています。

**手動トリガ** (緊急で回したい時):

```bash
# 増分 run (毎時と同じ。full_reconcile の既定値は false)
gh workflow run publisher.yml -f dry_run=false
# full reconciliation (typecheck、全unit、Astro + Pagefind build、Publisher E2E) は明示する
gh workflow run publisher.yml -f dry_run=false -f full_reconcile=true
# 全buildを省略して書き込みを行わないimpact/data確認
gh workflow run publisher.yml -f dry_run=true -f full_reconcile=false
```

進行状況は GitHub Actions の `Publisher` workflow で確認します。`dry_run=true` は data、Queue、KV、GitHub refを変更しません。

#### Worker コードの明示デプロイ (pre-push hook)

bridge と Queue consumer は Cloudflare Pages Git Integration の対象外のため、該当 `worker*/src/**` を変更したら明示承認付きの `wrangler deploy` が必要です。`scripts/git-hooks/pre-push` は品質ゲートを通したうえで、明示指定された場合だけ deploy します。クローン後 1 度だけ:

```bash
bash scripts/install-hooks.sh
```

Worker を反映する push では、ユーザーが main への直接 push と Worker deploy の両方を明示承認した場合に限り、`ALLOW_PROTECTED_BRANCH_WRITE=1 RUN_WORKER_DEPLOY=1 git push` を使います。`main` への push に `worker/` 差分がある場合だけ `npx wrangler@4.85.0 deploy` が走ります。通常は作業ブランチを PR で mergeし、Workerを別途承認済みdeploy commandで反映します。

`.github/workflows/publisher.yml`、`scripts/run-publisher.ts`、`scripts/publisher-impact.ts`、その `web/src/lib/**` critical dependencies、`harness/**`、`worker/src/**`、`worker/wrangler.toml`、Worker/root package files、Worker tsconfig を変更した PR では、commit 前に fingerprint を更新します。

```bash
npm run publisher:contract -- --apply
npm run publisher:contract -- --dry-run  # CURRENT を確認
```

fingerprint を変える変更はまずdevelopへ統合し、production Workerはまだ変更しません。develop→mainのrelease PR exact headが確定した後、次の順序を固定します。

0. `npm run worker:freshness -- --ref origin/main` で 3 つの Worker(`tech-dashboard-summarizer` / `tech-dashboard-body` / `tech-dashboard-harness`)の最新 deploy がソースの最新 commit より新しいことを確認する。`STALE` の Worker は必ずこの手順で deploy する(consumer は Pages にも pre-push hook にも自動 deploy されない。2026-08-13〜09-04 は consumer が未 deploy のまま放置され、対話生成と本文長の改善が本番に届かなかった)。
1. CI 合格済み PR head の `tech-dashboard-summarizer` と `tech-dashboard-body` を明示承認のうえ先に deployする。
2. 旧 consumer の in-flight 処理が残っていないことを確認し、記事IDの転送表を確認して (下記) PR を mergeする。
3. 旧 harness が新 markerとの mismatchで data publishを停止したことを確認する。
4. 明示承認のうえ `tech-dashboard-harness` を Free bridgeへdeployする。`wrangler deployments list` が 100% と報告した直後でも、release verifierからの `/health` が最大 60 秒ほど旧fingerprintを返すことがある。immediateな1回の応答だけで判断せず、`node scripts/verify-worker-deploy.mjs` (bounded polling、既定120s timeout / 5s interval / 3回連続一致) で観測経路の安定収束を確認してから次へ進む。これは全edge PoPの収束証明ではない。
5. bridge `/health`、Publisher workflow、data commit、Queue drain、Pages productionを順に確認する。

**記事IDの転送表 (releaseのたびに、mergeの直前):** 旧IDから現IDへの301は、mainのdata履歴から作る `web/redirects/entry-id-redirects.data.ts` で決まります。mainのdataは2〜3時間ごとに進むため、release PRをmergeする直前に、最新のdevelopで確認します。fingerprintを変えないreleaseでも同じです。

```bash
npm run redirects:refresh -- --dry-run  # CURRENT (終了コード0) ならそのまま。CHANGEDは終了コード2
npm run redirects:refresh -- --apply    # CHANGEDの時だけ。書き換わった表はdevelopへのPRで入れる
```

`origin/main` は自動でfetchします。対応関係が同じならファイルを書き換えません。表はPublisher fingerprintの対象外なので、手順1の後に更新してもconsumerのdeployをやり直す必要はありません。

release PRのCI (`feature → develop → main branch flow`) も同じ `--dry-run` を実行し、CHANGEDなら失敗します。CHANGEDの時は、変わった行 (`added` / `re-pointed` / `removed`) と次の手順も出力します。CIの後にもmainのdataは進むので、mergeの直前にもう一度確認します。

普段の実行は2026-11-20以降の履歴だけを読みます。記事ページを始めた2026-05-07からの入れ替わりは一度調べて表に入れてあります。既にある行は、旧IDのページが戻った時を除いて消えません。全期間を調べ直す時は `--since 2026-05-07` を付けます (1〜2分)。

出力に次の見出しがあっても、エラーではありません。転送だけでは直らないIDやURLの一覧です。古くなった記事の扱いの案は [docs/08-cold-article-links.md](docs/08-cold-article-links.md) にあります。

- `Redirects whose target has no page now`: 転送先の記事ページが今は無い行 (要約待ちで、これからページができる記事も含む)
- `Moved URLs with nowhere to go`: 転送先が無く、表に入れられないURL
- `Left out, published under several URLs`: 複数の記事のURLで公開されたことがあるID。どの記事のものか決められないので、新しい転送には使わない (ある時だけ出る)

**記事対話の互換性ガード:** 新規に採用する対話はjob由来の `publisherContractFingerprint` **と** consumerコード由来の `articleChatRevision` がreleaseとexact一致した `b:` cacheに限ります。新版body consumerは旧/無印jobの本文を処理しても新版Poko対話を作りません。通常本文とchat-only lookupで旧cacheの対話を拒否しても、既存 `data/bodies.json` のrevisionなしJA/EN6発言・実本文は維持します。本文があるが対話が無い場合は出典が十分なら本文Queueの**同じ共有上限**内で最大5件/runを修復用に再送します (`chatRepairEnqueued` / `chatRepairPendingIds`)。新しい本文も待っている時は枠を分け合い、修復に使えるのは枠の半分 (端数切り捨て) か、新しい本文を入れて余る枠の、多い方までです (枠が5件なら、新しい本文に3件、修復に2件)。前回の修復でも対話が出来なかった記事は後に回します。`bodyEnqueued`にはこの修復用body jobも含まれ、`bodyBacklog`は本文を欠く記事だけを示します。旧 `scripts/backfill-article-chats.mts --apply` の直接KV書込みは出自を証明できず拒否します。`worker-body/src/**` と `worker-summarizer/src/**` もfingerprint更新対象です。

**PRE-MERGE: 旧consumer drainの代替は今回の会話prompt/persona差分だけの未承認案です。** 既定は上記手順2を維持します。代替を別途判断するためのcode-safety証拠は、immutable mainとrelease exact headでguard以外のconsumer差分が会話prompt/personaだけであること、旧binary+新fingerprintのRED→GREENで通常cache、chat-only graft、最終merge、旧/無印job、KV上書きから旧会話を新規publishできないこと、既存sidecarのJA/EN6発言と本文が同じIDで維持されることです。別途承認されたcandidate consumer deployの後にbody `/health` のcode由来 `articleChatRevision` とrelease markerを照合します。この段階の旧bridgeは新版Publisherをブロックするので、**新版cache→本番sidecar graftはPRE-MERGE条件にしません**。証拠やprovider read-backを得られなければ従来の旧drain gateでSTOPします。安全PRはmain merge・いずれのWorker deploy・Cloudflare権限変更の承認を兼ねません。

**POST-MERGE / bridge（それぞれ別承認後）:** 新Publisherの処理が開始できてから、immutable main snapshotの全chat欠落IDと既存の6発言IDを記録し、不適合cacheを拒否したIDの新版revision付きcache→後続Publisherの**同一ID** sidecar graftを実read-backします。本文と既存JA/EN6発言の不変、修復の実送信・反映進捗も確認します。`chatRepairBlocked>0`、本文に回せる枠 (`bodyEnqueueCap`) がなく修復が進まない、既存6発言の消失、同一IDのread-back不能なら**production完了を宣言せず**、追加反映を停止して承認済みrollback手順を検討します。新Publisher/bridgeが動く前にこの実結果を要求したり、無承認でdata/mainを戻したりしません。

#### 監視 / ヘルスチェック

`chatRepairCandidates` はそのrunのbounded lookup窓で修復可能な会話件数であり、`chatRepairEnqueued` は実際に送信できた内数です。`chatRepairBlocked=0` や送信>0も全欠落IDの修復・sidecar到達の証拠ではありません。候補があっても本文に回せる枠 (`bodyEnqueueCap`) が0ならPOST-MERGEの修復は未了と判断し、単一runの数字を全件read-backの代用にしません。

Publisher は実行ごとに `data/index.json` の `health` フィールドにメタデータ (`lastRunAt` / `batchIndex` / `sourcesOk` / `sourcesFailed[]` / `copilotOk` / `fallbackTotal` / `queueMode` / `excerptFetchCandidates` / `excerptFetchAttempted` / `excerptFetched` / `excerptFetchUnavailable` / `excerptFetchDeferred` / `excerptFetchPrioritized` / `excerptFetchUnlockable` / `excerptBodyBatchPinned` / `excerptBodyBatchEnqueued` / `enqueueCandidates` / `summaryQueueBacklog` / `summaryQueueEnqueued` / `summaryQueueDrainEstimateHours` / `summaryQueueCooldownCount` / `bodyQueueMode` / `bodyRetentionEligible` / `bodyBacklog` / `bodyEnqueueCandidates` / `bodyEnqueueCap` / `bodyEnqueued` / `bodyLookupCount` / `bodyMerged` / `bodyQueueDrainEstimateHours` / `bodyMergePendingIds` / `enrichmentEnqueueCap` / `enrichmentEnqueued` / `enrichmentRemaining` / `summaryFallbacks` / `bodyFallbacks` / `ogCached` 等) を埋め込みます。candidate、実 enqueue、lookup、merge は別指標で、field が無い場合は 0 件ではなく未観測です。Web の Queue 表示はこの artifact health を正本とします。要約の待ち件数は `summaryQueueBacklog` に cooldown 中の `summaryQueueCooldownCount` を足して表示し、残り時間の目安も同じ件数から計算します。`enabled` かつ待ち件数 0 の場合だけ処理待ちなしと表示します。run 停止中は保存済み ETA を確定値として表示しません。Node Publisher は `heartbeat.v1` を bridge の KV write へ送らず、Free bridge の write allowlist は `og.v1` のみに保ちます。サイトの [https://techdb.studio344.net/status/](https://techdb.studio344.net/status/) 上部の **Worker Health** セクションで一目で確認できます。

- `run ok` — 直近 run が正常（source freshness は別指標）
- `run warn` — summarize disabled / source error / backlog 増加など要確認
- `run err` — `no run in 6h+` など実行停止に近い状態
- `Fresh sources X/Y` — retained entry の鮮度を示す source activity 指標

`https://tech-dashboard-harness.himiyosh.workers.dev/health` は bridgeのbindingとOIDC設定が揃っていれば `status=bridge` を返し、欠落時は `HTTP 503` でfail-closeします。Publisherの鮮度と成否はGitHub Actions APIの定期runと`Publisher / publish`だけを対象にし、診断用`Publisher / dry-run`は成功runとして数えません。data freshnessに加え、`data/index.json`のaggregate source telemetryも外形監視します。

Queue consumer単体の疎通はsummarizer/body各`/health`で確認できます。秘密値は返さず、binding/model/timeout設定と直近の失敗 (`issue`) を公開します。summarizerは、直近6時間に失敗した記事の件数 `recentFailureCount` も返します (後で成功した記事を含むことがあります)。その内訳は `recentFailures` (`retry` = 再試行待ち、`rejected` = 検証で不採用、`deadLettered` = 3回目の配信でも失敗し dead-letter queue へ移った記事。件数だけで URL は返しません) で、Publisher も同じ内訳を毎回 `data/index.json` の `health.summaryFailures` に書きます (marker を読めなかった回は項目ごと省きます)。bodyも同じ内訳を `/health` の `recentFailures` で返し、Publisher が `health.bodyFailures` に書きます (`body.issue.v1` の `recentFailures`、最大250件・6時間。`rejected` = 抜粋が薄い、または検証で不採用になりackした本文job)。bodyは、重要度 3 の記事で読み物型記事 (編集品質 段階 2) を試した結果も `/health` の `featureOutcomes` で返し、Publisher が `health.featureOutcomes` に書きます (`body.feature-outcomes.v1`、直近 7 日・最大 200 件。`applied` / `fallback` / `skipped` の件数と、`reasons` に理由ごとの件数。理由の読み方は [docs/09-editorial-quality-plan.md](docs/09-editorial-quality-plan.md) 6.6。読めなかった回は `/health` では `null`、`data/index.json` では項目ごと省きます)。DLQ に今たまっている件数そのものは Cloudflare の API でしか分からないため、「Diagnose Cloudflare」で確認します。同一entryのcontent生成失敗はrepeatしてもwarning/HTTP 200、認証・binding・timeout等のruntime failureだけをrepeat時にHTTP 503とします。

本番監視は `.github/workflows/worker-health.yml` が成功したPublisher完了後と6時間ごとの`:23`に `npm run health:prod` を実行します。workflowの完了、bridge、data freshness、summarizer、summary Queueの滞留に加え、public `/metrics.json.indexGeneratedAt`がcommitted `data/index.json.generatedAt`へ追いついたことを確認します。滞留は、`summaryQueueBacklog` と cooldown 中の `summaryQueueCooldownCount` の合計が `queueCap` を超えると警告、2倍以上で失敗です。滞留の原因は3つ考えられます。(1) 出来上がった要約をPublisherが読み戻せていない、(2) 要約が届いていない (Queueの配信がPausedのまま止まっているか、要約Workerが保存できていない。後者はDiagnose Cloudflareの結果で分かります)、(3) 新着が一度に大量に入ったか、releaseで未反映の要約が無効になった (以後のdata commitで解消します)。エラー文は、KVの確認が上限 `KV_LOOKUP_CAP` で止まっていれば (1) を先に、そうでなければ (2) と (3) を挙げます。Publisher直後だけ最大15分bounded waitし、定期checkは即時fail-closedです。Publisher失敗時の同内容のHealth failureを毎時重ねません。手元からも同じチェックを実行できます。

```bash
npm run health:prod
```

### 3. 自動化サマリ

| 領域 | 仕組み | 頻度 / トリガ |
|---|---|---|
| データ収集 + Queue 要約 + og:image | GitHub Actions Publisher + OIDC Free bridge + Queue consumer | 毎時 (impact/data gate、registry sourceを6 batchローテーション、検証済みrunだけeffectsをflush) |
| GitHub commit | Publisher workflow → built-in `GITHUB_TOKEN` | allowlist済みdata fileを全品質ゲート後に1 commitへまとめる |
| Full reconciliation | GitHub Actions Publisher / PR CI | 毎日02:17 UTC、manual、code change PRでAstro + Pagefind + E2E |
| サイト build / deploy | Cloudflare Pages Git Integration | `main` pushを検知し単一production build。Static Assets cutoverまでは現行経路を維持 |
| Worker コード deploy | `scripts/git-hooks/pre-push` | `RUN_WORKER_DEPLOY=1 git push` かつ `main` push に worker/ 差分あり |
| ヘルス監視 | bridge `/health` + Publisher run + committed/public snapshot parity + summarizer + `/status` | 成功Publisher完了後 + 6時間ごと`:23`、サイト訪問時にも確認 |

**残る手動運用**: Queue consumer の `ANTHROPIC_API_KEY` 登録・更新と、コード変更時の明示承認付き Worker deploy。Publisher commit と bridge 認証には長命な repository secret を追加しません。

### 4. Cloudflare MCP サーバー (任意)

VS Code / Copilot Chat から Cloudflare を直接操作できる公式 MCP 群を `.vscode/mcp.json` に登録済み。認証は Cloudflare アカウントで OAuth。

| MCP サーバー | 用途 |
|---|---|
| `cloudflare-docs` | Cloudflare ドキュメント検索 |
| `cloudflare-bindings` | Workers / Pages の bindings 管理 |
| `cloudflare-observability` | Worker ログ / メトリクス照会 |
| `cloudflare-radar` | Cloudflare Radar (ネット動向) |
| `cloudflare-browser-rendering` | Browser Rendering API |

VS Code で MCP 拡張 or Copilot Chat を開き、初回は OAuth 認可画面が出ます。参考: https://blog.cloudflare.com/ja-jp/thirteen-new-mcp-servers-from-cloudflare/

## プロジェクト構造

```
tech-dashboard/
├─ PRODUCT.md                # プロダクト目的・成功指標・アクセシビリティ基準
├─ skills-lock.json          # skills CLI が管理する Modern Web Guidance の導入 lock
├─ .github/agents/           # TechDB の監査・実装・QA・ペルソナ custom agents
├─ .github/skills/hallmark/  # pinned Hallmark UI design skill + attribution
├─ docs/                     # 設計ドキュメント
│  └─ mockups/               # HTML モック (mockup-D が確定)
├─ harness/                  # ハーネス本体 (TypeScript)
│  ├─ orchestrator.ts        # 外側ループ (並列 collect → normalize → dedupe → tag → summarize → publish)
│  ├─ registry.ts            # ソース定義テーブル (件数は /status と registry を参照)
│  ├─ types.ts               # 共通型 (Category / NormalizedEntry / SourceDefinition)
│  ├─ collectors/
│  │  ├─ rss.ts              # 汎用 RSS/Atom/RDF コレクター
│  │  ├─ vscode-updates.ts   # VS Code Atom feed collector
│  │  ├─ anthropic.ts        # Anthropic News / Engineering HTML スクレイパー
│  │  ├─ hn-algolia.ts       # Hacker News Algolia API
│  │  ├─ opml.ts             # ユーザ OPML インポート
│  │  └─ youtube.ts          # YouTube チャンネル RSS
│  ├─ pipeline/
│  │  ├─ normalize.ts        # RawEntry → NormalizedEntry
│  │  ├─ dedupe.ts           # URL 正規化ベース重複排除
│  │  ├─ tag.ts              # キーワードベースのタグ補完
│  │  └─ summarize.ts        # 許可モデルによる要約 + 重要度判定 (API キー任意)
│  └─ publishers/
│     ├─ index-builder.ts    # data/index.json & raw スナップショット
│     ├─ archive-builder.ts  # data/archive/*.json と archive index
│     ├─ archive-core.ts     # Worker / Node 共有の archive 純粋ロジック
│     ├─ stats-builder.ts    # data/stats.json
│     └─ stats-core.ts       # Worker / Node 共有の stats 純粋ロジック
├─ web/                      # Astro 静的サイト
│  ├─ functions/             # Pages Functions (/en/ 英語版 / localized metadata / 匿名公開いいね API)
│  ├─ migrations/            # Pages D1 schema + active identity / voter index migration
│  ├─ src/
│  │  ├─ layouts/Portal.astro
│  │  ├─ components/{Sidebar,EntryCard,ArticleLike,DailySummary,DayDigest,TickerBar,TrendChart,Pager,CompactRow,CategoryHero,LiveMetrics}.astro
│  │  ├─ lib/data.ts         # data/index.json を型付きで読み込む
│  │  ├─ lib/reactions-client.ts # いいね count hydration / optimistic update / rollback
│  │  ├─ lib/reaction-config-health.ts # 匿名いいねconfig健全性のpure display derivation
│  │  ├─ lib/reaction-config-client.ts # /api/reactions/config への bounded runtime fetch
│  │  ├─ lib/privacy-consent.ts # versioned広告同意 + production host gate
│  │  ├─ lib/privacy-consent-client.ts # consent同期 + AdSense遅延load
│  │  ├─ lib/privacy-controls.ts # local設定 / current-browser reaction削除
│  │  ├─ lib/stats.ts        # data/stats.json を型付きで読み込む
│  │  ├─ lib/metrics.ts      # Timeline / About 用の自動更新 metrics SoT
│  │  ├─ lib/freshness.ts    # source type 別 freshness 判定 (UI / quality-audit 共有)
│  │  ├─ lib/source-meta.ts  # web 自己完結用の sources メタ複製 (R-005)
│  │  ├─ lib/site.ts         # canonical URL 単一情報源 (R-004)
│  │  ├─ lib/detail-addressability.ts # JSON-free な live/hot/warm detail route policy (到達可能性)
│  │  ├─ lib/detail-indexability.ts   # sitemap 収録 + robots meta を決める索引可能性 policy (現在は DETAIL_INDEX_MODE="none" で全件 noindex。実測は npm run index:readiness)
│  │  ├─ lib/body-quality.ts          # JSON-free な「実本文か filler か」述語 (bodies.ts / e2e が共有)
│  │  ├─ lib/sitemap.ts      # indexable route 列挙 + 50,000 URL / 50 MB fail-closed serializer
│  │  ├─ styles/portal.css   # 全 CSS (モバイル最適化済み)
│  │  └─ pages/
│  │     ├─ index.astro      # ポータルトップ (Top-3 メダル / DailySummary 等)
│  │     ├─ digest.astro     # 朝ダイジェスト (前日の主要更新、試作)
│  │     ├─ c/[slug].astro   # カテゴリ別 (14 ページ)
│  │     ├─ rss/[category].xml.ts # カテゴリ別 RSS (valid category のみ)
│  │     ├─ t/[tag].astro    # タグ別
│  │     ├─ status.astro, categories.astro, about.astro, privacy.astro, sources.astro (redirect)
│  │     └─ {rss.xml,feed.json,metrics.json,sitemap.xml,robots.txt,ads.txt}.ts  # Feed / metrics / discovery / authorized sellers
│  ├─ .node-version          # Cloudflare Pages build 用 Node 22 ピン
│  └─ astro.config.mjs
├─ .claude/skills/
│  ├─ ai-scrum/             # AI Scrum 開発運用スキル (SKILL.md)
│  ├─ quality-audit/         # 品質監査スキル (SKILL.md + run.ts)
│  ├─ ui-display-guard/      # モバイル/レスポンシブ UI 表示ガードスキル (SKILL.md)
│  └─ modern-web-guidance/   # Chrome Modern Web Guidance 検索スキル (SKILL.md + guides)
├─ worker/                   # Cloudflare Workers Free OIDC bridge + shared publisher core
│  ├─ src/free-plan-bridge.ts # GitHub OIDC 検証 → allowlist 済み KV / Queue 転送
│  ├─ src/index.ts           # Node publisher と共有する収集・merge core
│  ├─ wrangler.toml          # Free bridge の KV / Queue / OIDC 設定
│  └─ package.json
├─ scripts/
│  ├─ run-publisher.ts                 # GitHub Actions Node publisher / deferred effects flush
│  ├─ backfill-og.mjs                  # data/index.json の og:image を一括バックフィル
│  ├─ backfill-release-titles.mjs      # version-only タイトル ("v3.8.0" 等) に source 名を前置
│  ├─ apply-summary-cache.mjs          # 品質 gate 済みの要約を data/_summary-cache.json から data/index.json へ再反映
│  ├─ resummarize.mjs                  # 既存エントリの不足要約/本文を Claude API で一括補充 (緊急用)
│  ├─ diagnose-cloudflare.mjs          # summary pipeline の読み取り診断 (GitHub Actions「Diagnose Cloudflare」)
│  ├─ summary-usage.mjs                # 上の診断で使う、要約生成と本文生成のトークン使用量と成否の集計
│  ├─ scan-secrets.mjs                 # redacted secret scanner (current / staged / history / range)
│  ├─ install-hooks.sh                 # repo-managed git hooks 有効化
│  ├─ git-hooks/pre-commit             # staged secret scan + TypeScript 型チェック
│  └─ git-hooks/pre-push               # push range secret scan + quality gate + opt-in worker deploy
└─ data/                     # 成果物 (git-as-DB)
  ├─ index.json             # サイト配信用 (最新 2000 件 / og:image 付き)
  ├─ stats.json             # archive 込みの記事数推移 / source 集計
  ├─ archive/               # warm/cold tier の月別永続 archive
   ├─ raw/                   # 生データ (.gitignore, 監査用ローカル保持)
   ├─ _runs/                 # 実行レポート + 監査レポート (.gitignore)
   ├─ _summary-cache.json    # ローカル要約キャッシュ (.gitignore、Worker では KV を使用)
   └─ user-opml.xml          # ユーザ個別 OPML (.gitignore)
```

`tests/data-schema.test.ts` は data artifact のサイズ予算も検証します。現在の上限は `data/index.json` 8 MB、`data/stats.json` 500 KB、archive 月別 JSON 6 MB です。`data/index.json` が 7.5 MB に達すると、Publisher の run に残りの bytes が警告として出ます。8 MB を超えると data commit の前の検証が失敗し、新しい記事が公開されなくなります。本文生成が増えた場合でも、build と GitHub API payload の肥大化を test gate で検知します。

## フェーズ進捗

| フェーズ                 | 内容                                              | 状態   |
| ------------------------ | ------------------------------------------------- | ------ |
| P0 設計                  | ドキュメント群 + サイト仕様 v1.0                  | ✅ 完了 |
| P1 MVP                   | Tier 1 コア 15 ソース + Astro サイト + daily cron | ✅ 完了 |
| P2 Tier 2 + LLM          | Tier 2 残り + Claude Sonnet Queue 要約 + Pagefind 検索 | ✅ 完了 |
| P3 Feed + 監査           | RSS/JSON Feed + /status + quality-audit skill     | ✅ 完了 |
| P4 Tier 3 + カスタマイズ | HN / YouTube / OPML + ユーザカスタマイズ基盤      | ✅ 完了 |

### 広告ユニットの有効化 (AdSense 承認後)

審査承認後、AdSense 管理画面「広告 > 広告ユニットごと」でディスプレイ広告ユニットを作成し、発行された数値 slot ID を `web/src/lib/ad-slots.ts` の定数へ設定するだけで有効化されます。

| 定数 | 掲載位置 |
| --- | --- |
| `ADSENSE_SLOT_ARTICLE_BOTTOM` | 記事詳細: AI 解説本文の下、関連記事の上 |
| `ADSENSE_SLOT_ARCHIVE_MONTH` | 月別 Archive: 記事一覧の下 |

- 空文字列の間は `AdSlot.astro` がマークアップを一切描画しません (審査中は空白領域も出ません)。
- 設定後も表示は既存の opt-in 同意ゲートの内側です。**本番ドメインかつ同意「許可」のときだけ** 表示し `adsbygoogle.push` します (`shouldLoadAdvertising`)。preview / pages.dev / localhost では同意があっても読み込みません。
- 表示は fail-closed です: `html:not([data-advertising-consent="allowed"]) .ad-slot` を CSS で強制非表示にしているため、JS 経路が変わっても同意なしで漏れません。ラベルは実際に広告が入ったとき (`data-ad-status="filled"`) だけ表示します。
- CLS 対策として枠の高さを予約し (desktop 100px / mobile 280px)、在庫なし・未承認・script ブロックで一定時間 fill しなかった unit は `data-ad-collapsed` により畳みます。
- 不正な値 (プレースホルダ、`ca-pub-` の貼り間違い、桁数違い) は `isRenderableAdSlotId` が fail-closed で弾き、`tests/ad-slots.test.ts` が検出します。
- 同意ゲートの実挙動 (未決定/拒否は hidden かつ push 0、許可で表示かつ push 1 回) は `tests/e2e/smoke.spec.ts` の "ad slots stay hidden without consent" が固定します。
- 承認後の確認は、同意「許可」を与えた実ブラウザで本番ドメインを開いて行ってください (crawler や通常の fetch では広告は読み込まれません)。
