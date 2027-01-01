# Tech Dashboard サイト仕様書 (Production v1.0)

> 本書は **https://techdb.studio344.net/** の **現状実装** を記述した仕様書です。
> 計画段階の草案は [`04-site-spec.md`](./04-site-spec.md) を参照。アーキテクチャ詳細は [`01-architecture.md`](./01-architecture.md) を参照。
>
> **最終更新**: 2026-05-23 / **本番コミット**: `main` ブランチ最新

---

## 1. 概要

**プロダクト名**: TECH Dashboard — Pulse of the AI Ecosystem
**目的**: AI 開発ツール / 基盤モデル / 研究の最新動向を **毎時自動収集・要約し、2〜3 時間ごとに公開** するワンストップ ポータル。
**想定ユーザ**: Copilot / Claude / Codex / Cursor / Local LLM などを業務で使う開発者・リサーチャ。
**スケール**: `harness/registry.ts` の有効データソース (`user-opml` はproduction対象外) / 13カテゴリ / index最大2000件 / **毎時実行**。
**URL**:
- 本番: https://techdb.studio344.net/ (Cloudflare Pages の pages.dev サブドメイン: https://tech-dashboard-6a7.pages.dev/)
- リポジトリ: https://github.com/Studio344/tech-dashboard
- data publisher: GitHub Actions `Publisher`
- Queue/KV bridge: https://tech-dashboard-harness.himiyosh.workers.dev

---

## 2. システム構成

```
[RSS / Anthropic / HN Algolia / VS Code / YouTube]
            ↓ hourly schedule (GitHub Actions)
       ┌────────────────────────┐
       │ Publisher (Node 22)    │  = Collect → Normalize → Dedupe
       │ immutable main SHA     │  → Full gates → data-only commit
       └─────────┬──────────────┘
                 ↓ push成功後だけGitHub OIDC
       ┌────────────────────────┐
       │ tech-dashboard-harness │  = Free KV/Queue bridge
       └─────────┬──────────────┘
                 ↓ Cloudflare Queue
       ┌───────────────────────────┐
       │ tech-dashboard-summarizer │  → Anthropic Claude API (claude-sonnet-5-5)
       └───────────────────────────┘
                 ↓ per-URL KV cache
       ┌────────────────────────┐
       │ github.com/Studio344/  │  main ブランチ
       │    tech-dashboard      │
       └─────────┬──────────────┘
                 ↓ push trigger (Cloudflare Pages Git Integration)
       ┌────────────────────────┐
       │  Cloudflare Pages      │  Astro 静的ビルド + Pagefind
       │  tech-dashboard        │  → 本番配信
       └────────────────────────┘
```

### 2.1 コンポーネント一覧

| コンポーネント | ランタイム | 役割 |
|---|---|---|
| **GitHub Actions `Publisher`** | Node.js 22 | 毎時6 batchローテーションでRSS収集、fallback、archive/stats、全品質ゲート、data-only commit (R-026 の間隔規則で 2〜3 時間に 1 回)、effects flush |
| **Worker `tech-dashboard-harness`** | Cloudflare Workers Free | GitHub Actions OIDCを検証し、allowlist済みKV read/writeとQueue送信を中継 |
| **Worker `tech-dashboard-summarizer`** | Cloudflare Workers Queue consumer | 1 message / invocation で Claude API 要約を生成し、KV に per-URL cache として保存。使える要約が既にKVにある時と、KVの日次書き込み上限に当たった後 (00:00 UTCまで、isolate単位) は生成せずack |
| **KV `SUMMARY_CACHE`** | Cloudflare KV | `s:{sha256(url)}` の per-URL summary cache と `og.v1` 画像キャッシュを管理 |
| **harness (ローカル実行版)** | Node.js 22 / TSX | `npm run collect` で同ロジックをローカル実行 (デバッグ用) |
| **web (Astro)** | Astro 5 + Pagefind | SSG 静的サイト。`data/index.json` をビルド時に読んで全画面生成 |
| **Worker `tech-dashboard-incremental-serving` (repository shadow only)** | Cloudflare Workers Free | 準備済みの専用private R2/D1へcontent-addressed detail HTMLをshadow保存する無効既定の別Worker。`mode=off`、`CUTOVER_APPROVED=0`、custom-domain routeなし、production未使用 |
| **pre-push hook** | `scripts/git-hooks/pre-push` | ローカル品質ゲートを実行し、`RUN_WORKER_DEPLOY=1` の `main` push に worker/ 差分がある場合だけ `wrangler deploy` を実行 |
| **MCP config** | VS Code Copilot Chat | `.vscode/mcp.json` で CF 公式 MCP 5 種を接続 |

### 2.2 定期実行

| 項目 | 値 |
|---|---|
| Schedule | `0 * * * *` (UTC) |
| 実行頻度 | **毎時 / 24 run×日** |
| main への data commit | 直前の data commit から 2 時間未満は見送り。2 時間以上で新着 URL が 1 件以上あれば commit。新着なしは 3 時間以上かつ差分ありで commit (R-026。定数は `worker/src/index.ts` の `DATA_COMMIT_MIN_INTERVAL_MS` / `DATA_COMMIT_QUIET_INTERVAL_MS`、上書き不可) |
| 見送り run の扱い | zero-file の snapshot CAS、effects flush、checked heartbeat まで実行。次回 run は直前の data commit 以降の全 batch を再収集し、差分を main baseline から再計算する。見送り run が KV から読み戻した要約と本文は main に残らない |
| ソースローテーション | Publisher対象ソース ÷ 6 batch (`hour % 6`)、個別ソースはおおむね6時間ごと |
| 1 実行あたり Queue 投入上限 | 要約は `ENQUEUE_MAX_NEW = 35`。本文は (共有枠 `ENRICHMENT_ENQUEUE_MAX_TOTAL` 53 − 要約の投入数 − cooldown で見送った要約の数) ÷ 6 の端数切り捨てで、最大 8 件（要約 1 件を 1、本文 1 件を 6 と数える。`worker/src/body-queue.ts`）。共有枠は 2027-01-02 に 35 から 53 へ常設で引き上げた（期限なし。根拠は `worker/src/enrichment-cap.ts`）。2026-12-26 から 2026-12-29 23:59:59 JST までは本文待ちの消化のため一時的に 65 だった |
| 1 実行あたり要約の KV 確認上限 | `KV_LOOKUP_CAP = 300`（同時 35 件）。確認しなかった記事は要約が無いものとして再投入するため、要約待ちの記事数より大きく保つ (下限は R-026、理由は LL-508) |
| 1 実行あたり og:image fetch 上限 | `OG_BUDGET_PER_RUN = 24`（同一ホスト 4 件まで、並列 4、5 秒 timeout。失敗は種類別に `og.v1` へ記録し back-off 後に再取得。詳細は `worker/src/og-image.ts`） |
| ソースあたり取得上限 | `PER_SOURCE_CAP = 15` (arxiv の 400+/日 を抑制) |
| index エントリ総数上限 | `INDEX_LIMIT = 2000` |
| Cloudflare bridge request | body size、job count、KV/Queue allowlistで制御 |

### 2.3 手動トリガ

```bash
# production publisher (毎時と同じ増分run。full_reconcileの既定値はfalse)
gh workflow run publisher.yml -f dry_run=false

# full reconciliationは明示する
gh workflow run publisher.yml -f dry_run=false -f full_reconcile=true

# data、Queue、KV、GitHub refを変更しない確認
gh workflow run publisher.yml -f dry_run=true
```

### 2.4 ヘルスメタ (`data/index.json#health`)

Publisherは実行のたびに`data/index.json`へ以下の`health`フィールドを埋め込み、[`/status`](https://techdb.studio344.net/status/)ページ上部のWorker Healthセクションで表示する。

```ts
interface WorkerHealth {
  lastRunAt: string;        // ISO 8601
  batchIndex: number;       // 1-6
  batchTotal: number;       // 6
  sourcesAttempted: number;
  sourcesOk: number;
  sourcesFailed: string[];
  summarized: number;
  summarizeErrors: number;
  summaryFallbacks?: number;
  bodyFallbacks?: number;
  fallbackTotal?: number;
  fallbackPercent?: number;
  kvLookupCap?: number;
  kvLookupCount?: number;
  // KV にあるのに、別の publisher contract fingerprint で書かれたために今回は使えなかった要約の数。
  // fingerprint が変わる release の直後の run で増え、その分の要約 job が再送されて共有枠を使う。
  summaryContractStaleCount?: number;
  queueMode?: "enabled" | "disabled" | "missing-binding";
  queueCap?: number;
  enqueueCandidates?: number;
  summaryQueueEnqueued?: number;
  summaryQueueBacklog?: number;
  summaryQueueDrainEstimateHours?: number;
  summaryQueueStartIndex?: number;
  summaryQueueCooldownCount?: number;
  bodyQueueMode?: "enabled" | "disabled" | "missing-binding" | "error";
  bodyRetentionEligible?: number;
  bodyBacklog?: number;
  bodyEnqueueCandidates?: number;
  bodyEnqueueCap?: number;
  bodyEnqueued?: number;
  bodyLookupCount?: number;
  chatLookupCount?: number;
  chatCompatibilityRejected?: number;
  chatRepairBlocked?: number;
  chatRepairCandidates?: number;
  chatRepairEnqueued?: number;
  chatRepairPendingIds?: string[];
  bodyPendingLookupCount?: number;
  bodyMerged?: number;
  bodyQueueDrainEstimateHours?: number;
  bodyBacklogTrend?: Array<{ at: string; backlog: number; merged: number }>;
  bodyMergePendingIds?: string[];
  enrichmentEnqueueCap?: number;
  enrichmentEnqueued?: number;
  enrichmentRemaining?: number;
  copilotOk: boolean;
  copilotError: string | null;
  ogCached: number;
  ogNewHits: number;
}
```

Queue telemetry の `backlog`、`candidate`、実 `enqueued`、`lookup`、`merged` は別の母集団である。`summaryQueueBacklog` は cooldown 中の記事 (`summaryQueueCooldownCount`) を含まず、`/status`、`/metrics.json`、本番監視は両方を足した件数を使う。optional field の欠落は 0 件ではなく未観測として扱う。`enrichmentEnqueued` と `enrichmentRemaining` は job の件数で、本文 1 件も 1 と数える。cooldown で空いた枠は本文 job に渡さないが、`enrichmentRemaining` には残り枠として数える。そのため `enrichmentRemaining` が残っていても、本文に回せる枠は無いことがある。本文に回せた件数の上限は `bodyEnqueueCap` で確認する。`bodyEnqueued` は既存本文の会話修復用 body job も含み、`chatRepairEnqueued` はその内数、`bodyBacklog` は本文を欠く記事だけを示す。`chatRepairCandidates` は今回のlookup窓で修復可能と確認した件数であり、本文に回せる枠 (`bodyEnqueueCap`) が0なら `chatRepairEnqueued=0` でも未処理のまま残る。`chatRepairBlocked > 0` は出典不足などで新版会話へ安全に修復できない状態であり、旧consumer drainの代替を提案する前に解消する。

ステータスラベル (表示ロジックは `web/src/pages/status.astro`):
- `healthy` — 直近 6h 以内に成功 / Copilot OK / 失敗 source なし
- `summarize disabled` — Copilot PAT 失効等 (収集は継続)
- `no run in 6h+` — Publisher が連続で停止
- `all sources failed` — attempted source が 1 件以上で `sourcesOk = 0`
- `(N) source error` — 個別ソース fetch 失敗

### 2.5 自動化サマリ

| 領域 | 仕組み | 頻度 / トリガー |
|---|---|---|
| データ収集 + Queue 要約 + og:image | GitHub Actions Publisher + OIDC Free bridge + Queue consumer | 毎時 (6 batchローテーション、検証済みrunだけeffectsをflush) |
| GitHub commit | Publisher → built-in `GITHUB_TOKEN` | allowlist済みdata差分を全品質ゲート後に1 commitへまとめる |
| サイト build / deploy | Cloudflare Pages Git Integration | `main` push を検知 |
| ローカル品質ゲート + Worker コード deploy | `scripts/git-hooks/pre-push` | push 前に unit / web build / E2E を実行し、`RUN_WORKER_DEPLOY=1` の `main` push に worker/ 差分がある場合だけ deploy |
| ヘルス監視 | bridge `/health` + publish run + data freshness / aggregate source outcome + summarizer + `/status` | 毎時外形監視。diagnostic dry-runは成功runから除外 |

**残る手動運用**: Queue consumerの`ANTHROPIC_API_KEY`登録・更新と、コード変更時の明示承認付きWorker deploy。Publisher commitはbuilt-in `GITHUB_TOKEN`、bridge認証はGitHub Actions OIDCを使うため、新しい長命repository secretは追加しない。Publisherはcommit前にbilingual summary fallbackを適用し、`data/index.json`の本文を必ず空にする。cache済みの有効な要約がindexに未反映の場合だけ`npm run summaries:apply-cache`で再反映する。本文は初回移行後に`data/bodies-[0-3].json`の専用経路で管理し、evergreen、importance 2/3、直近30日を保持する。移行前の`data/bodies.json`は凍結して残す。

### 2.6 Fully-free incremental serving shadow

第2段階のrepository実装は、full reconciliationで検証済みのproduction CSS/client asset shellを取得し、既存Astro detail pageからroute objectだけをpre-renderする。route objectはJA/ENを別々に生成し、専用R2のimmutable keyへ保存する。専用D1はgeneration metadataとactive/previous pointerを管理する。詳細は[07-incremental-serving-shadow.md](07-incremental-serving-shadow.md)を正とする。

この経路はmanual `workflow_dispatch`の`incremental_shadow=true`かつ`full_reconcile=true`でだけ実行できる。tracked Worker configは`off`、coverageは`detail-pages`だけ、cutoverは不許可である。productionはPages Git Integrationのまま維持し、R2/D1作成、Worker deploy、custom-domain route、Pages build-watch変更はいずれも別の明示承認を必要とする。

---

## 3. データモデル

### 3.1 `NormalizedEntry` (`harness/types.ts`)

```ts
interface NormalizedEntry {
  id: string;             // sha256(source + url) の短縮 ID
  source: string;         // ソース ID (例: "anthropic-news")
  category: Category;     // 14 分類
  sourceType: "blog" | "release" | "changelog" | "paper" | "community";
  url: string;
  title: string;          // 正規化済みタイトル (JA/EN 混在)
  titleJa?: string;       // 日本語タイトル (CJK 検出時のみ)
  titleEn?: string;       // 英語タイトル
  publishedAt: string;    // ISO 8601 (UTC)
  author?: string;
  tags: string[];         // 横断タグ (例: "mcp", "agent", "local")
  summaryJa?: string;     // Claude API 生成 (日本語 3 文)
  summaryEn?: string;     // Claude API 生成 (英語 3 文)
  bodyJa?: string;        // 日本語本文
  bodyEn?: string;        // 英語本文
  importance: 1 | 2 | 3;  // 3=Major release / 2=Feature / 1=Info
}
```

### 3.2 データストア

| パス | 内容 | 更新タイミング |
|---|---|---|
| `data/index.json` | 公開用 (最大 2000 件、`generatedAt` 付き) | Publisher実行ごと |
| `data/bodies-[0-3].json` | 記事IDのhashで4分割した本文。合計18MB/20MB、各9MB/10MBのtarget/hard ceiling | Publisher実行ごと (初回は旧sidecarを同一SHAから原子的に移行) |
| `data/bodies.json` | 移行前の本文source。移行後も削除せず凍結・復旧用に保持 | 移行前のみ |
| `data/archive/*.json` | warm/cold tierの月別永続archive。一覧表示用に本文`bodyJa` / `bodyEn`は保持しない | Publisher / `npm run collect`実行時 |
| `data/archive/_index.json` | archive月一覧と件数 | Publisher / `npm run collect`実行時 |
| `data/stats.json` | archive込みの記事数推移 / source集計 | Publisher / `npm run collect`実行時 |
| `data/raw/<source>.json` | 収集素材 (デバッグ用、ローカルのみ) | `npm run collect` 時 |
| `data/_summary-cache.json` | ローカル要約キャッシュ | ローカル実行時 |
| KV `s:{sha256(url)}` | Worker / Queue 要約キャッシュ (per-URL key) | summarizer Worker 実行時 |
| KV `summarizer.issue.v1` | 直近の要約失敗1件と、過去6時間に失敗したURLの一覧 `recentFailures` (最大250件、TTL 6時間)。Publisherは失敗から2時間以内のURLを再投入しない | summarizer Worker の失敗時と、直近に失敗した記事の要約が保存済みになった時 |
| KV `body.issue.v1` | 直近の本文生成の失敗1件と、過去6時間に失敗したURLの一覧 `recentFailures` (最大250件、TTL 6時間。`retry` / `rejected` / `deadLettered`)。Publisherは件数だけを読み `health.bodyFailures` に書く (再投入の抑止には使わない) | body Worker の失敗時と、直近に失敗した記事の本文が保存済みになった時 |
| KV `body.feature-outcomes.v1` | 編集品質 段階 2 (読み物型記事) を依頼された本文 job の結果を 1 記事 1 行で持つ一覧 `recent` (直近 7 日、最大 200 行、TTL 8 日。`applied` / `fallback` / `skipped` と理由、却下された文と検証者の理由 `details` 最大5件)。Publisherは理由と内訳コードごとの件数だけを読み `health.featureOutcomes` に書く ([09-editorial-quality-plan.md](09-editorial-quality-plan.md) 6.6) | body Worker が段階 2 を依頼された job を処理した時 (依頼の無い job では読み書きしない) |
| KV `cache.v1` | 旧 Worker 要約キャッシュ (read-only fallback) | migration 期間のみ |
| `data/_runs/audit-*.md` | 品質監査レポート | `quality-audit` Skill 実行時 |

`web/src/lib/metrics.ts` は `data/index.json`、`data/stats.json`、archive index、Worker health から Timeline / About の表示 metrics を組み立てる。`/metrics.json` は同じ値を JSON で公開し、`LiveMetrics.astro` が開いているページの `data-metric` 表示を定期 fetch で更新する。`data/stats.json` の `byDay` / `byMonth` は `bucketTimeZone: "Asia/Tokyo"` を持ち、JST の日付・月境界で集計する。`data/archive/*.json` の月別配置は保存構造として UTC 月を維持する。

data artifact のサイズ予算は `tests/data-schema.test.ts` で検証する。現行上限は `data/index.json` 8 MB、`data/stats.json` 500 KB、archive 月別 JSON 6 MB とする。`data/index.json` の上限と警告値 (7.5 MB) は `worker/src/index-payload.ts` を正本とし、警告値に達すると Publisher が残り bytes を GitHub Actions に警告する。上限を超えると data commit 前の検証が落ち、公開が止まる。`image.origSrc` は `image.src` と異なる場合だけ保存する。archive 月別 JSON は canonical URL で重複排除し、一覧表示に使わない本文フィールドを省く。

---

## 4. データソース

### 4.1 コレクタ種別

| コレクタ | ファイル | 対応ソース数 | 備考 |
|---|---|---|---|
| `rss` | `harness/collectors/rss.ts` | 45 | 汎用 RSS/Atom (Zenn / Qiita / DORA Insights 含む) |
| `anthropic` | `harness/collectors/anthropic.ts` | 2 | Anthropic News / Engineering (HTML scraping) |
| `vscode-updates` | `harness/collectors/vscode-updates.ts` | 1 | VS Code リリースノート |
| `hn-algolia` | `harness/collectors/hn-algolia.ts` | 1 | HN Algolia API |
| `youtube` | `harness/collectors/youtube.ts` | 1 | YouTube Channel Atom |
| `opml` | `harness/collectors/opml.ts` | 1 | ユーザ OPML (ローカルのみ) |

ソース定義は`harness/registry.ts`の`REGISTRY`オブジェクトに集約する。Publisher実行時はFS依存の`user-opml`を除外する。現行件数とcoverageは`/status`を単一情報源とする。

### 4.2 カテゴリ定義 (14 分類)

| # | Slug | 表示名 | 色 | Group |
|---|---|---|---|---|
| 1 | `copilot` | Copilot | `#5eead4` | coding |
| 2 | `claude` | Claude | `#fbbf24` | coding |
| 3 | `codex` | Codex | `#93c5fd` | coding |
| 4 | `gemini` | Gemini | `#60a5fa` | coding |
| 5 | `cursor` | Editor | `#cbd5e1` | coding |
| 6 | `cline` | Cline / Roo | `#c4b5fd` | coding |
| 7 | `opencode` | OpenCode | `#a5b4fc` | coding |
| 8 | `vscode` | VSCode | `#63a2ff` | platform |
| 9 | `local-llm` | Local LLM | `#f87171` | platform |
| 10 | `agent-fw` | Agent FW | `#34d399` | ecosystem |
| 11 | `mcp` | MCP | `#f472b6` | ecosystem |
| 12 | `tech-news` | Tech News | `#fb923c` | ecosystem |
| 13 | `research` | Research | `#fda4af` | research |

カテゴリは `harness/registry.ts` で `SourceDefinition.category` に付与される。メタ情報 (色・表示名・ group) は `web/src/lib/data.ts` の `CATEGORY_META` に定義。

### 4.3 ソース一覧 (カテゴリ別)

#### Coding (22 ソース)

| ID | 表示名 | 種別 | Tier | Feed URL |
|---|---|---|---|---|
| `anthropic-news` | Anthropic News | blog | 1 | anthropic.com/news |
| `anthropic-engineering` | Anthropic Engineering | blog | 1 | anthropic.com/engineering |
| `youtube-anthropic` | YouTube — Anthropic | youtube | 3 | YouTube Channel Atom |
| `openai-news` | OpenAI News | blog | 1 | openai.com/news/rss.xml |
| `openai-blog` | OpenAI Blog | blog | 1 | openai.com/blog/rss.xml |
| `google-deepmind` | Google DeepMind Blog | blog | 1 | deepmind.google/blog/rss.xml |
| `google-developers` | Google Developers Blog | blog | 1 | developers.googleblog.com |
| `github-blog-ai` | GitHub Blog (AI & ML) | blog | 1 | github.blog/ai-and-ml/feed |
| `github-copilot` | GitHub Copilot Blog | blog | 1 | github.blog/ai-and-ml/github-copilot/feed |
| `github-changelog` | GitHub Changelog | changelog | 1 | github.blog/changelog |
| `qiita-copilot` | Qiita GitHub Copilot tag | blog | 1 | qiita.com/tags/githubcopilot |
| `zenn-copilot` | Zenn GitHub Copilot topic | blog | 2 | zenn.dev/topics/githubcopilot |
| `zenn-claude` | Zenn Claude Code topic | blog | 2 | zenn.dev/topics/claudecode |
| `qiita-claude` | Qiita Claude Code tag | blog | 2 | qiita.com/tags/claudecode |
| `zenn-cursor` | Zenn Cursor topic | blog | 2 | zenn.dev/topics/cursor |
| `qiita-cursor` | Qiita Cursor tag | blog | 2 | qiita.com/tags/cursor |
| `continue-releases` | Continue.dev Releases | release | 2 | github.com/continuedev/continue |
| `cursor-changelog` | Cursor Changelog | changelog | 2 | cursor.com/changelog |
| `cline-releases` | Cline Releases | release | 2 | github.com/cline/cline |
| `aider-releases` | Aider Releases | release | 2 | github.com/Aider-AI/aider |
| `openhands-releases` | OpenHands Releases | release | 2 | github.com/All-Hands-AI/OpenHands |
| `autogen-releases` | Microsoft AutoGen Releases | release | 2 | github.com/microsoft/autogen |
| `langchain-releases` | LangChain Releases | release | 2 | github.com/langchain-ai/langchain |

#### Platform (7 ソース)

| ID | 表示名 | 種別 | Tier | Feed URL |
|---|---|---|---|---|
| `vscode-updates` | VS Code Updates | release | 1 | code.visualstudio.com/feed.xml |
| `qiita-vscode` | Qiita VSCode tag | blog | 2 | qiita.com/tags/vscode |
| `zed-releases` | Zed Editor Releases | release | 2 | github.com/zed-industries/zed |
| `huggingface-blog` | Hugging Face Blog | blog | 1 | huggingface.co/blog |
| `ollama-releases` | Ollama Releases | release | 1 | github.com/ollama/ollama |
| `zenn-llm` | Zenn LLM topic | blog | 2 | zenn.dev/topics/llm |
| `qiita-llm` | Qiita LLM tag | blog | 2 | qiita.com/tags/llm |

#### Ecosystem (5 ソース: agent-fw / mcp)

| ID | 表示名 | 種別 | Tier | Feed URL |
|---|---|---|---|---|
| `mcp-blog` | MCP Blog (標準化団体公式) | blog | 1 | blog.modelcontextprotocol.io/index.xml |
| `semantic-kernel-releases` | Semantic Kernel Releases | release | 2 | github.com/microsoft/semantic-kernel |
| `mcp-servers-releases` | MCP Servers Releases | release | 2 | github.com/modelcontextprotocol/servers |
| `zenn-mcp` | Zenn MCP topic | blog | 2 | zenn.dev/topics/mcp |
| `qiita-mcp` | Qiita MCP tag | blog | 2 | qiita.com/tags/mcp |

#### Tech News (9 ソース)

| ID | 表示名 | 種別 | Tier | Feed URL |
|---|---|---|---|---|
| `apple-newsroom` | Apple Newsroom | blog | 2 | apple.com/newsroom |
| `microsoft-source` | Microsoft Source | blog | 2 | news.microsoft.com/source |
| `google-keyword` | Google Keyword Blog | blog | 2 | blog.google |
| `meta-newsroom` | Meta Newsroom | blog | 2 | about.fb.com/news |
| `aws-news` | AWS News Blog | blog | 2 | aws.amazon.com/blogs/aws |
| `nvidia-blog` | NVIDIA Blog | blog | 2 | blogs.nvidia.com |
| `techcrunch` | TechCrunch | blog | 2 | techcrunch.com |
| `the-verge` | The Verge | blog | 2 | theverge.com |
| `ars-technica` | Ars Technica | blog | 2 | arstechnica.com |

#### Research (10 ソース)

| ID | 表示名 | 種別 | Tier | Feed URL |
|---|---|---|---|---|
| `microsoft-research` | Microsoft Research Blog | blog | 1 | microsoft.com/en-us/research/feed/ |
| `arxiv-cs-cl` | arXiv cs.CL | paper | 1 | rss.arxiv.org/rss/cs.CL |
| `arxiv-cs-se` | arXiv cs.SE | paper | 1 | rss.arxiv.org/rss/cs.SE |
| `arxiv-cs-ai` | arXiv cs.AI | paper | 2 | rss.arxiv.org/rss/cs.AI |
| `arxiv-cs-lg` | arXiv cs.LG | paper | 2 | rss.arxiv.org/rss/cs.LG |
| `zenn-ai` | Zenn AI tag | blog | 1 | zenn.dev/topics/ai |
| `simonw-blog` | Simon Willison's Weblog | blog | 2 | simonwillison.net |
| `dora-insights` | DORA Insights | blog | 2 | dora.dev/insights/index.xml |
| `hn-ai` | Hacker News — AI coding | community | 3 | hn.algolia.com (query: AI coding OR LLM OR MCP) |
| `user-opml` | User OPML (custom feeds) | blog | 3 | `file://data/user-opml.xml` (ローカルのみ) |

> **Tier の意味**: 1 = 一次情報源 (ベンダー公式) / 2 = 次次情報源 (サードパーティ) / 3 = コミュニティ・ユーザカスタム
>
> **evergreen ソース (R-022)**: `anthropic-engineering` / `github-blog-ai` / `github-copilot` はベストプラクティス/知見系のため `evergreen: true`。hot window 経過後も warm (個別URL) に留まり、cold (/archive 月次集約) / dropped にせず蓄積する。判定は `harness/half-life.ts` の `decideTier`、検証は `tests/half-life.test.ts` と `tests/data-schema.test.ts` の evergreen ゲート。
>
> **evergreen の live index eviction (R-022)**: live index の cap (`PER_SOURCE_CAP` / `CATEGORY_CAPS` / `INDEX_LIMIT`) は evergreen を考慮せずに evict する。evict された行は、feed に残っていれば後の run で再収集されて live に戻ることがある。ただし戻る保証はなく、戻った時点の summary は空である。live の外にある間、`archiveTier` は evict 時点のまま凍結する。そのため archive 書き出し側が `harness/publishers/archive-core.ts` で 2 点を保証する: (1) `compactArchiveEntry` は evergreen の hot 行から summary を剥がさない (LL-044 の「live index が保持している」前提が cap 相手には成り立たないため)、(2) `promoteEvictedEvergreenEntries` が live から外れた evergreen 行を即座に warm へ昇格し、hot window の残りを待たずに個別 URL を維持する。evergreen を cap から除外する方向は採らない — evergreen は無限に蓄積するため live index が膨張し、`INDEX_LIMIT` の publishedAt 降順 slice が新しいニュースを押し出す。
>
> **live に戻った記事の要約 (R-011 / R-013)**: 戻った行は、AI 要約が付くまで stand-in (定型文やタイトルの写し) のまま publish される。archive への merge (`harness/pipeline/entry-merge.ts` の `mergeEntryEnrichment`) は、保管中の AI 要約を stand-in で上書きしない。保管中の要約は merge 後の title と `contentSnippet` に対して publisher と同じ gate (汚染・source grounding・原文の写し) で判定し、通った言語だけを残す。両言語そろった新しい AI 要約が届いたら、そちらに入れ替える。tag は従来どおり live に合わせる。evergreen でない行が hot で戻った場合、archive は要約を持たない (LL-065)。

---

## 5. パイプライン

```
1. collect       各 collector 並列実行 → raw entries
2. normalize     URL 正規化 / CJK 検出 / タイトル分離
3. dedupe        tracking query を除いた canonical URL key で重複排除
4. per-source    最大 50 件/ソースにキャップ。直近 7 日の新着を tier 別の新着枠 (cap の 40% / 20% / 10%) で先に確保し、残りを重要度と鮮度で選ぶ (`worker/src/source-selection.ts`)
5. sort          publishedAt 降順で INDEX_LIMIT まで
6. cache-lookup  OIDC bridge 経由で KV の既存要約/本文を per-URL key で取得
7. fallback      summary 空欄を deterministic fallback で埋める。body filler は作らない
8. stage-effects Queue job と og.v1 KV write を RUNNER_TEMP に保存
9. categorize    URL / tag でカテゴリ判定
10. build        `data/index.json` / `data/bodies-[0-3].json` / `data/archive/*` / `data/stats.json` 生成
11. verify       typecheck / unit / schema / web build / E2E / secret scan
12. commit       main drift がなければ allowlist 済み data artifact を 1 commit にまとめて non-force push
13. flush        push 成功後だけ OIDC bridge 経由で Queue / KV effects を実行
```

### 5.1 要約 API

- エンドポイント: Anthropic Claude Messages API (`@anthropic-ai/sdk`、`worker/src/anthropic-client.ts`)。GitHub Copilot 経由は 2026-11-26 に廃止
- モデル: 本番の consumer は `claude-sonnet-5-5` (`wrangler.toml` の `SUMMARIZE_MODEL` / `BODY_MODEL`)。コード既定は `claude-opus-5-5` で、`claude-*` のみ受け付ける。effort は要約 medium、本文 high
- 認証: `ANTHROPIC_API_KEY` secret (必須)。未設定時は job が明示エラーで retry し、consumer `/health` が `ok: false` と `configError` を返す
- 出力: JSON `{ titleJa, summaryJa, summaryEn }` を期待。本文は専用 body consumer が別生成する
- 重要度 3 の新しい本文だけ、body consumer が元記事の全文から AI ライターの署名付きの読み物型記事 (日本語。考察は本文に織り込み、事実の文に出典番号を付ける)・要点 3 つ・英語の本文と要約を作り、別モデル (`BODY_VERIFY_MODEL`、本番は `claude-opus-5-5`) が全ての文を全文と照合する (編集品質 段階 2。`worker/src/feature-article.ts`、`worker/src/writers.ts`、`worker/src/editorial-stage2.ts`、[09-editorial-quality-plan.md](09-editorial-quality-plan.md) 6.5、6.6)。1 文でも通らなければ現行形式で作る。試行は月 `BODY_FEATURE_MONTHLY_CAP` 件まで。表示は Pages の build 変数 `AI_WRITERS_DISPLAY` / `AI_WRITERS_HIDE_IDS` で止められる (README「読み物型記事を止める」)

---

## 6. サイト画面仕様

### 6.1 画面一覧

| パス | 画面 | 主要コンポーネント |
|---|---|---|
| `/` | Timeline (トップ) | `DailySummary`, `TimelineList`, `Sidebar` |
| `/digest` | Digest (朝ダイジェスト、試作) | 前日 (日本時間) の主要更新を 1 ページに表示。まず読む 3 件 / あわせて確認 最大 7 件 (重要度 高は上限に関係なく全件) / あとから届いた重要な更新 / 少ない日は直前 3 日の更新 ([設計](./08-morning-digest-design.md)) |
| `/c/[slug]` | カテゴリ別 (14 種) | `CategoryHero`, `TimelineList` |
| `/categories` | カテゴリ一覧 | カテゴリグリッド + 7 日スパークライン |
| `/knowledge` | Knowledge | evergreen source 別の知見カード + 匿名公開いいね |
| `/e/[id]` | 記事詳細 | bilingual summary / optional body / 原文・共有・匿名公開いいね |
| `/status` | ステータス + ソース一覧 | `generatedAt` / 件数 / Worker health / source registry / ソース健全性 |
| `/sources` | 互換リダイレクト | `/status` へ誘導 |
| `/about` | About | サイト説明 / ライセンス |
| `/privacy` | Privacy & consent | bilingual disclosure / 広告選択 / local設定・匿名いいね削除 |
| `/page/[n]` | ページネーション | Timeline 2 ページ目以降 |
| `/t/[tag]` | タグ別 | 横断タグによる絞り込み |
| `/c/[slug]/page/[n]` | カテゴリページネーション | カテゴリ 2 ページ目以降 |
| `/t/[tag]/page/[n]` | タグページネーション | 10 件以上の生成対象タグ 2 ページ目以降 |
| `/arxiv` | arXiv | live 論文一覧 |
| `/glossary` | Glossary | AI / LLM 用語集 |
| `/archive`, `/archive/[month]` | Archive | 月一覧 / 要約付き warm・cold 記事一覧 |
| `/en/[path]` | 上記 HTML 画面の英語版 | Pages Function が同じ静的ページの head を英語化して配信 (README「共有・discovery metadata」) |
| `/rss.xml` | RSS 2.0 | 最新 50 件 |
| `/feed.json` | JSON Feed 1.1 | 最新 50 件 |
| `/metrics.json` | Dashboard metrics | Timeline / About の自動更新用 counts |
| `/cold-archive-search.json` | cold 記事の検索 index | cold 記事のタイトル・タグ検索用データ (schema v3、`no-store`) |
| `/cold-anchors/[0-f].json` | cold 記事の転送先 | 記事ページの無い cold 記事の ID → 月別 Archive 内の位置。`/e/[id]` の Pages Function だけが読む (16 ファイル、`no-store`。[08-cold-article-links.md](08-cold-article-links.md)) |
| `/sitemap.xml` | Sitemap XML | canonical かつ indexable な HTML route (実本文を持つ detail のみ。本文なし detail は到達可能だが `noindex, follow`) |
| `/robots.txt` | Robots directives | crawl 許可 + canonical Sitemap directive |

### 6.2 共通レイアウト (`Portal.astro`)

- **ヘッダ**: ロゴ / direct explore shortcut (`Categories` / `arXiv` / `Knowledge`) / `Menu` / **検索ボックス (Pagefind インライン)** / 言語トグル (JA/EN)
- **Knowledge レーン (`/knowledge`)**: evergreen ソース (R-022) のベストプラクティス / 知見をニュース Timeline から分離し、ソース別に蓄積表示する。desktop header と mobile tabbar の direct `Knowledge` shortcut から遷移し、`#site-menu` には重複表示しない (R-015)。
- **フッタ**: site-wide health / Privacy / build stack
- **言語切替**: `localStorage["td:lang"]` に保存し、ENはaddress barを`/en/<path>`へ同期。判定順は`/en/` path > 旧形式`?lang=` > 保存値 > JA。プリペイントで FOUC 回避
- **ファビコン**: `/favicon.svg` (レーダー + パルスドット)

### 6.3 Crawl discovery

- `web/src/lib/site.ts` の `SITE_URL` を canonical origin の唯一の正本とする。
- `/sitemap.xml` は Home、top-level destination、カテゴリ、生成済みページネーション、arXiv / Knowledge / Glossary、Archive 月、10件以上の生成対象タグ、そして **4つの本文shardに実本文を持つ** live / warm の記事詳細だけを重複なしで列挙する。
- 到達可能性 (route 生成) と索引可能性 (sitemap 収録 + `robots` meta) は別の決定である。`web/src/lib/detail-addressability.ts` が前者、`web/src/lib/detail-indexability.ts` が後者を持つ。実本文の無い addressable な detail は route を保ったまま `noindex, follow` を出し、本文が到着した時点で同じ URL のまま sitemap へ昇格する (redirect も URL 変更も発生しない)。
- redirect-only `/sources`、query URL、生成されない低頻度タグ、外部 URL、cold / dropped の記事詳細は含めない。
- `/digest/` は `noindex, follow` で配信し、sitemap とサイト内検索には含めない (毎日変わる要約の再掲のため)。
- 一覧上の cold / dropped は canonical source URL、untiered / hot / warm は内部 detail URL を共通 destination helper で選ぶ。新しいタブで開く source link は共有 `rel="noopener noreferrer nofollow"`、`↗`、表示言語別の visually-hidden 補足を持つ。production build は sitemap と実際の canonical HTML inventory の双方向 parity、redirect-only 非包含、標準 HTML parser が抽出・復号した実要素の `href` を各 HTML の canonical route 基準で解決し、内部 `/e/{id}/` link が実在する detail route を指すことを検証する。双方向 parity の唯一の免除は、標準 HTML parser で読み取った `<meta name="robots">` が `noindex` (または `none`) を宣言している canonical route であり、その場合だけ sitemap 非収録を許す。逆に `noindex` を宣言した route が sitemap にいる場合、および `content` 属性を欠く robots meta がある場合は build を fail-closed にする。
- `lastmod` は route の実更新時刻を保証できないため付与しない。50,000 URL または uncompressed 50 MB を超える場合は build を fail-closed にする。
- `/robots.txt` は crawl を許可し、`Sitemap: {SITE_URL}/sitemap.xml` を広告 publisher ID と無関係に公開する。実 publisher ID が無い `ads.txt` は生成しない。

### 6.4 トップ画面 (`/`)

| セクション | 内容 |
|---|---|
| **Banner** | H1「AI の脈動を、ひとつのダッシュボードに」+ タグライン |
| **DailySummary** | 今日 / 昨日 / 7 日件数 KPI、Last 7 days スパークライン、Top categories 7d、主要な更新 10 件 |
| **TimelineList** | 最新エントリ (カード UI、重要度バッジ、カテゴリ色、JA/EN 要約トグル) |
| **Sidebar** | カテゴリ別件数 + 各 7 日スパーク |

### 6.5 検索

- **エンジン**: [Pagefind](https://pagefind.app/) (ビルド時に `web/dist` を走査して静的インデックス生成)
- **cold 記事**: 個別ページを持たないため、`/cold-archive-search.json` をブラウザで照合し、`/archive/[month]` 内の該当記事へ案内する。以前の `/e/[id]/` を直接開いた場合も、月別 Archive に載っていれば同じ位置へ 302 で送る ([08-cold-article-links.md](08-cold-article-links.md))。形式、検証、サイズ上限は [04-site-spec.md](04-site-spec.md) §3.4 を正本とする
- **UI**: ヘッダの検索バーにインラインポップオーバー。タイプ中 120ms デバウンスで最大 10 件表示
- **操作**:
  - `/` キー: フォーカス
  - `Esc`: クリア + 閉じる
  - 外側クリック / フォーカス外: 閉じる
- **Dev 制約**: `npm run dev` ではインデックスが生成されないため、検証は `npm run preview` または本番環境を使用

### 6.6 匿名公開いいね

- **表示面**: Knowledge カードと記事詳細。
- **永続化**: Cloudflare Pages Functions から専用 D1 binding `REACTIONS_DB` を使用する。publisher data、Featured、Top 3、importance、taxonomy には影響しない。
- **匿名 voter**: `__Host-techdb_reaction_voter` HttpOnly cookie の UUID を server-side HMAC-SHA256 化し、生 UUID と IP address は D1 に保存しない。D1のactive identity rowが存在するhashだけをmutation可能にする。
- **identity bootstrap**: cookieなしのPOSTだけが新しいactive identityを作成する。既存cookieのactive rowが削除済みなら、同じPOSTは`409 identity_required`でcookieを失効させ、別requestより前にidentityを再生成しない。
- **mutation**: Turnstile 検証済みの desired-state `PUT` を使う。active identity確認、rate-limit更新、票変更、count読込を同一D1 transactionへまとめ、D1 の `(article_id, voter_hash)` primary key により再送を冪等にする。
- **deletion**: same-origin DELETEはactive identity、全票、rate-limit行を同一transactionで削除し、cookieを失効させる。DELETEが先に完了した場合、並行PUTは`409 identity_required`となりdataを再生成しない。`article_likes(voter_hash)` indexでcurrent-browser削除をboundedにする。
- **制限**: いいねは記事を保存せず、archive 後の route 維持、account、my page、cross-device sync を提供しない。cookie 削除や別 browser は別票になる。
- **Progressive enhancement**: batch count の取得に成功した control だけを表示する。site key 未設定、API 障害、invalid entry では control、Knowledge の説明、記事詳細の reaction panel を非表示かつ inert にし、主記事 link を遮らない。
- **UI**: heart ではなく thumbs-up icon と `aria-pressed` を持つ 44px 以上の button を使う。利用可能時の Knowledge 説明は mobile でも表示し、記事詳細では source/share utility と分離した専用 reaction panel を使う。
- **Count**: visible count は compact notation で card geometry を守り、accessible name と tooltip には locale に沿った exact count を保持する。
- **Failure recovery**: busy 中も focus を維持する。失敗時は optimistic state を rollback し、server truth を再取得後、rate limit、Turnstile、service、network の原因別 JA/EN toast を表示する。toast は fixed mobile tabbar と Turnstile challenge より上の semantic layer に置く。

### 6.7 Privacy と consent

- **正本**: `/privacy/`がStudio344、公開連絡先、日本での運営、data category、目的、第三者service、保持、利用者controlをJA/ENで公開する。
- **広告初期値**: 広告は明示opt-inまでOFF。version付きlocalStorage recordが未選択、壊れている、未知field/stateを含む、旧versionの場合はfail-closedでOFFにする。
- **host gate**: Google AdSense client scriptは`techdb.studio344.net`で明示opt-inがある場合だけ追加する。local previewとpages.devでは許可recordがあっても追加しない。
- **機能分離**: 読む、検索、Archive、RSS、JSON Feed、匿名いいねの既存functional dataは広告同意へ依存させない。外部media request、Cloudflare配信、Turnstile、任意広告を同一の同意として扱わない。
- **URL-visible state**: EN表示は`/en/` path (旧形式は`?lang=en`)、検索は`?q=`/`?tag=`を含み得るため、Cloudflareが通常の配信requestとして処理する。広告選択はlocalStorageだけに保持し、operator APIへ送らない。
- **保持と削除**: local設定はbrowser側で消去できる。anonymous-like cookieは最長1年。D1のactive identity、票、rate-limit行には自動削除期限を設定せず、same-origin `DELETE /api/reactions/identity`または運用上の削除で消去する。DELETEはD1とHMACに依存し、Turnstile設定には依存しない。
- **UI**: promptはnon-modalで両選択を同じ強度で表示する。controlはactive languageのaccessible name、44px以上の操作面、focus維持、mobile tabbarとの安全距離、保存/通信失敗の明示状態を持つ。

### 6.8 多言語表示

- JA/EN 要約はビルド時に両方埋め込み、DOM の `.i18n-ja` / `.i18n-en` を CSS `display` で切替
- `<html data-lang="ja">` / `<html data-lang="en">` に連動
- 検索インデックスは言語混在で生成 (日本語は stem なし、pagefind ログ警告は仕様通り)

---

## 7. デザイン

### 7.1 デザイントークン (`web/src/styles/portal.css`)

```css
--bg:        #0b1f1d    /* 背景 */
--surface:   #112925    /* カード */
--bg-2:      #1a3a35    /* パネル */
--border:    #1f4e47
--text:      #e6fffb
--muted:     #94b8b2
--accent:    #5eead4    /* Teal */
--accent-2:  #2dd4bf
--accent-bg: #1a5f5a
--success:   #34d399
--danger:    #f87171
--warning:   #fbbf24
```

### 7.2 レイアウト原則

- ダークモード固定 (将来ライト切替予定)
- Grid 2 列 (max-width 1280px) / sidebar 280px / content fluid
- 角丸 10〜14px / パネル間隔 12〜22px
- 等幅数字は `font-variant-numeric: tabular-nums`
- レスポンシブ: 720px 以下でサイドバー非表示、digest-body 1 列化

---

## 8. 配信・デプロイ

### 8.1 Cloudflare Pages

| 項目 | 値 |
|---|---|
| プロジェクト名 | Git Integration 付き新規 Pages project |
| 本番 URL | `techdb.studio344.net` |
| ビルドコマンド | `npm run build` (= `astro build && pagefind --site dist`) |
| 出力ディレクトリ | `dist` |
| Root directory | `web/` |
| Node バージョン | 22 (`web/.node-version`) |

### 8.2 デプロイ手段

| モード | コマンド / 手順 | 自動化度 |
|---|---|---|
| **A. Cloudflare Pages Git Integration** | Cloudflare dashboard で `Studio344/tech-dashboard` を接続 | 完全自動 (`main` push → Cloudflare build → Pages deploy) |
| **B. CLI 直接 (legacy)** | `cd web && npm run deploy:legacy` | 旧 Direct Upload project への手動実行 |

> 現在の方針は A。既存 Direct Upload project `tech-dashboard` は Git Provider 未接続 (`No`) のため、Git Integration 付き新規 Pages project を作成して custom domain を移行する。

---

## 9. 運用・監視

### 9.1 ログ・観測

| 項目 | 手段 |
|---|---|
| Publisher 実行ログ | GitHub Actions `Publisher` |
| Bridge 実行ログ | `npx wrangler tail tech-dashboard-harness` or CF ダッシュボード Observability |
| 要約生成のトークン使用量と成否 | `tech-dashboard-summarizer` の構造化ログ (`event: "summary-usage.v1"`、Workers Logs) を GitHub Actions「Diagnose Cloudflare」で集計。見方は [README](../README.md#要約生成のトークン使用量) |
| 収集品質 | `quality-audit` Skill → `data/_runs/audit-*.md` |
| サイト稼働 | CF Pages ダッシュボード |
| RSS / JSON Feed | `/rss.xml`, `/feed.json` で公開 |

### 9.2 シークレット

| キー | 用途 | 管理場所 |
|---|---|---|
| `ANTHROPIC_API_KEY` | Anthropic Claude API (要約・本文・記事対話) | Queue consumer (`worker-summarizer` / `worker-body`) のWrangler Secrets / `.env.local` (ローカル) |
| GitHub Actions OIDC | bridge認証 | GitHub発行の短命token。repository secret不要 |
| `GITHUB_TOKEN` | data-only commit | GitHub Actions built-in token |

---

## 10. ローカル開発

```bash
# ===== データ収集 (ローカル) =====
npm install                  # root 依存
npm run collect:dry          # ドライラン (data/ に書き込まない)
npm run collect              # 本番同等 (data/index.json 更新)

# ===== Web (Astro) =====
cd web && npm install
npm run dev                  # http://localhost:4321 (HMR)
npm run build                # dist/ + Pagefind インデックス
npm run preview              # build 後のプレビュー (検索検証用)
npm run deploy:legacy        # 旧 Direct Upload project への緊急手動反映

# ===== Worker =====
cd worker && npm install
npx wrangler dev             # http://localhost:8787/health
npm run deploy -- --dry-run  # Free bridge bundle確認
npx wrangler deploy          # 本番 Worker 更新
npx wrangler tail            # 実ログ tail

# ===== Production Publisher =====
gh workflow run publisher.yml -f dry_run=true
```

---

## 11. 既知の制約 / 将来課題

| 項目 | 現状 | 計画 |
|---|---|---|
| Pages Git 連携 | 新規 Git Integration project へ移行 | 初回 deploy 成功後に `techdb.studio344.net` を移行 |
| 検索の日本語 stem | Pagefind 未対応 | 必要なら kuromoji プラガブル化 |
| Claude API 要約のレート | Publisher 1 runあたり最大35件をQueue投入 | KV日次上限とbacklogを監視 |
| ライト/ダーク切替 | 固定ダーク | 設定保持付きトグル予定 |
| 記事詳細ページ | なし (外部リンク直結) | OG 画像 / クリッピング保存機能 |
| 通知 (Slack / メール) | なし | 重要度 3 エントリを webhook 配信予定 |

---

## 付録 A. エンドポイント一覧

| エンドポイント | メソッド | 認証 | 説明 |
|---|---|---|---|
| `/health` | GET | public | Free bridgeのmode、binding、OIDC設定を確認 |
| bridge operations | POST | GitHub Actions OIDC | allowlist済みKV read/write、Queue送信 |
| Publisher | GitHub Actions | repository permissions | `0 * * * *` / `workflow_dispatch` |

## 付録 B. コミット規約

- Publisher 生成: `chore(data): update tech dashboard <ISO>`
- 機能追加: `feat(<scope>): ...` / 修正: `fix(<scope>): ...`
- `[skip ci]` は使用しない (Cloudflare Pages Git Integration の build skip と混同しないため)
