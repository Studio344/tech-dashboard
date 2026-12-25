# tech-dashboard — Copilot 運用ルール / 自己学習ハーネス

このリポジトリで Copilot / agent が作業する際の絶対ルールと、過去事象から得た Lessons Learned を集約する。
新しい知見を得たら **同一セッション内で本ファイルに追記** すること（ユーザーから指摘される前に行う）。

> **共通ルールの参照**: 探索・計画・検証・ブランチ運用・UI 品質・セキュリティ・依存管理など**プロジェクト横断の作業ルール**は `.github/knowledge/agentic-rules/agentic-engineering-rules.md`、応答スタイル・言語・自己改善・エンコーディングなど**振る舞いルール**は `.github/knowledge/agentic-rules/agent-persona-rules.md` に集約している。常時適用の短い安全契約は `.github/instructions/agentic-core.instructions.md` にあり、詳細 2 文書は必要な作業に入る時だけ読む（Progressive Disclosure）。共通ルールの導入元は himiyosh/agentic-rules の `0.10.0` (`1650f399966b64bddf60890730392d950e2dc7be`)、platform `copilot` / profile `core`。本ファイルは、それらと重複しない **本プロジェクト固有の絶対制約 (R-xxx)** と **障害履歴 (LL-xxx)** だけを保持する。共通ルールと矛盾する場合は、より安全な側（確認必須・破壊回避）を採用し、判断が割れる箇所はユーザーに確認する。

---

## 🚨 絶対ルール (ABSOLUTE)

### R-001: デプロイは Cloudflare 経路に限定し、GitHub Actions は data publisher にだけ使う
- 本番反映フロー: **`main` push → Cloudflare Pages Git Integration が build & deploy**。
- `.github/workflows/*.yml` に `wrangler pages deploy` 等の deploy job を **追加してはならない**。
- `.github/workflows/publisher.yml` は Node publisher の収集、検証、data-only commit、OIDC bridge 経由の Queue / KV 副作用に限定する。Pages / Worker の deploy を行わせない。
- ユーザーが明示的に依頼しない限り、`.github/workflows/` を新設しない。
- **例外 (site-owner 依頼 2026-11-26)**: Worker (`tech-dashboard-summarizer` / `tech-dashboard-body` / `tech-dashboard-harness`) の deploy と `ANTHROPIC_API_KEY` (consumers) / `GITHUB_DISPATCH_TOKEN` (bridge) の登録は `.github/workflows/deploy-workers.yml` だけが行ってよい。trigger は `workflow_dispatch` のみ (push / pull_request / pull_request_target / schedule を追加しない)、secret は environment `cloudflare-production` (deployment branch は main / develop のみ。required reviewer は site-owner 選択 2026-11-29 により置かない。人の確認は R-001b の main merge 前承認と R-027 の明示承認で行う) に置き、key は stdin で `wrangler secret put` に渡す。consumers は main か develop、bridge は main からだけ実行し、R-027 の consumer-first / bridge-last 順序を守る。Pages の deploy は引き続き Actions から行わない。回帰ガードは `tests/deploy-workers-workflow.test.ts`。
- **読み取り診断 (site-owner 依頼 2026-11-27)**: `.github/workflows/diagnose-cloudflare.yml` は `workflow_dispatch` のみで main / develop から実行し、environment `cloudflare-production` の token で `scripts/diagnose-cloudflare.mjs` が GET と読み取り専用 query だけを送る。deploy、`wrangler`、Queue の purge / retry、KV の書き込みを追加しない。回帰ガードは `tests/diagnose-cloudflare.test.ts`。
- 緊急時のみ `npm --prefix web run deploy:legacy` (Direct Upload) を手動実行可。実行時はscript内でcleanな`main`、`HEAD === origin/main`をbuild前後とupload後に確認し、検証済みcommit SHAをdeploymentへ明示する。

### R-001b: main への直接 push / PR merge は必ず事前承認 (ABSOLUTE)
- `main` への **直接 commit / push** は禁止 (たとえデータファイルや scripts でも)。必ず作業ブランチ + PR 経由とする。
- `gh pr merge` / GitHub API merge / `git push origin main` を実行する前に **必ずユーザーに「main へ merge / push してよいですか」と確認** すること。
- 「即時反映したい」「データだけ」という理由で省略しない。Cloudflare Pages の本番 build がトリガーされ、サイトに即影響するため。
- 手動操作の例外: ユーザーが当該セッションで明示的に「main に直接 push して」と指示した場合のみ。
- 自動化の限定例外: `publisher.yml` は main SHA を固定し、data-only allowlist、全品質ゲート、non-force push を通した生成 commit だけを built-in `GITHUB_TOKEN` で main へ push してよい。人間または agent の通常変更にはこの例外を適用しない。
- `scripts/git-hooks/pre-commit` / `pre-push` は `main` / `master` / `develop` への直接書き込みを fail-closed で拒否する。`ALLOW_PROTECTED_BRANCH_WRITE=1` は、当該セッションでユーザーが直接書き込みを明示承認した場合だけ使用でき、通常の PR 作業や PR merge 後の継続作業では指定しない。

### R-001c: 通常変更は develop へ統合し、develop から main へ release する (ABSOLUTE)
- 通常の作業branch PRは必ず `develop` をbaseにする。feature/fix/docs等のbranchから `main` へ直接PRを出さない。
- `main` をbaseにできる通常release PRのheadは `develop` だけとする。`main -> develop` はproduction hotfixやrelease後のbacksync用PRとして許可する。
- `develop -> main` releaseは履歴のancestryを保つためmerge commitを使い、squash/rebase mergeを使わない。main merge前のユーザー承認、CI、R-027 rollout gateは従来どおり必須。
- GitHubのdefault branchはscheduled Publisherをmainから実行するため `main` のまま維持する。PR作成時は `--base develop` を明示し、CIのbranch-flow jobで誤ったbase/headをfail-closedに拒否する。
- Publisherのdata-only commitはR-001b/R-026の限定例外としてmainへ直接入る。Publisherの実行は毎時だが、data commitはR-026の間隔規則で間引かれる（2〜3時間に1回程度）。developへdata commitを複製せず、release mergeはmain側の最新dataを保持する。data conflictがある場合はreleaseを止め、別のworking branchで解消してdevelopへ戻す。
- developとPRのCIでは36時間の鮮度gateを緩めず、同一のimmutableなremote main SHAの生成dataをunit/Web/E2Eへ配布する。PRが生成dataを明示変更した場合は上書きを拒否し、trackerの新規`data/updates` seedは保持する。main pushは当該commit自身のdataを検証する。
- ローカルpre-pushに限り、単一の作業branchが現在のremote `origin/develop`を祖先に持ち、**developからの累積PR差分**がroot/docs/agent rulesのMarkdownまたは鮮度policyの明示4ファイルだけなら、古いdevelop indexの36時間超過をWARNとして許容する。remote SHAとtracking ref、push先/HEAD、差分・file modeを証明できない場合、data/**、WebやPublisher等のアプリ・data生成コード、未知path、main/releaseのpushは厳格な36時間gateに戻す。secret scanは従来のpush rangeのまま、全unitの他のassertion、Web build、該当E2Eは維持し、`ALLOW_STALE_DATA=1`をhookから渡さない (LL-495)。
- fingerprintを変える変更はdevelopへのintegration merge時にはproduction Workerをdeployしない。consumer-first / bridge-lastのR-027 rolloutは `develop -> main` releaseのexact headに対して実施する。

### R-002: Cloudflare Pages project 設定の固定値
| 項目 | 値 |
|---|---|
| project name | `tech-dashboard` |
| Git Provider | `github` (Studio344/tech-dashboard) |
| production branch | `main` |
| root directory | `web` |
| build command | `npm run build` |
| build output | `dist` |
| Node version | `22` (`web/.node-version`) |
| custom domain | `techdb.studio344.net` |
| pages.dev | `tech-dashboard-6a7.pages.dev` |
| account id | `0438e47e5e23f7acd006da2e594f3559` |

### R-003: Cloudflare API は Wrangler OAuth token を再利用する
- `~/Library/Preferences/.wrangler/config/default.toml` の `oauth_token` を Bearer で利用可。
- token 値・refresh_token を **絶対に画面/ファイル/コミットへ出さない**。
- 新規 `CLOUDFLARE_API_TOKEN` の発行をユーザーに依頼する前に、上記 OAuth token で API を叩いて済まないか試す。

### R-004: canonical URL の単一情報源
- サイト URL は `web/src/lib/site.ts` の `SITE_URL = "https://techdb.studio344.net"` を唯一の source of truth とする。
- `astro.config.mjs` / `rss.xml.ts` / `feed.json.ts` 等で URL をハードコードしない。

### R-005: web build は `web/` 配下で自己完結させる
- `web/src/**` から repo root 側 (`harness/`, root `package.json` の dependency) の **runtime コードを import しない**。
  - 型のみ (`import type`) は許可。
- 必要な metadata は `web/src/lib/*.ts` に静的データとして複製する（例: `web/src/lib/source-meta.ts`）。

### R-006: CI / pre-push は Cloudflare Pages build を必ず検知する
- `.github/workflows/ci.yml` はデプロイを行わないが、`npm --prefix web run build` 相当を必須 step に含める。
- `scripts/git-hooks/pre-push` は `SKIP_WEB_BUILD=1` が明示された場合を除き、push 前に `npm run build:web` を実行する。
- `npm run test:all` は `typecheck → unit → web build → e2e` の一括ゲートとする。

### R-007: 記事要約 / 本文生成は Anthropic Claude API だけで行う (site-owner 依頼 2026-11-26)
- GitHub Copilot 経由の呼び出し (旧 `worker/src/copilot-client.ts`、PAT 交換、GPT-5.6 chain) は site-owner が Copilot を停止したため**廃止**。復活させない。
- 唯一の経路は `worker/src/anthropic-client.ts`。本番の 2 consumer は `wrangler.toml` で `claude-sonnet-5-5` (site-owner がコストを理由に 2026-11-26 に選択)。コード既定は `claude-opus-5-5` (要約 effort=medium、本文 effort=high、`max_tokens` 既定 16000 は思考込み)。`temperature` と `reasoning_effort` は送らない。
- 許可モデルは `claude-` で始まる ID のみ。`parseModelChain` は他の ID を明示エラーで拒否する (`SUMMARIZE_MODEL` / `BODY_MODEL` に旧 `gpt-*` を残すと job が失敗する)。
- `ANTHROPIC_API_KEY` は必須。未設定の consumer は job ごとに明示エラーで retry し、`/health` は `ok: false` と `configError` を返す。バックフィル系スクリプトは API 前に終了する。ローカル `npm run collect` のみ警告付きで要約をスキップする。
- fallback chain は `SUMMARIZE_MODEL` + `SUMMARIZE_MODEL_FALLBACKS` / `BODY_MODEL` + `BODY_MODEL_FALLBACKS` (comma 区切り、Claude のみ)。モデル単位の API エラーは chain を進め、全滅時のみ job を失敗させて Cloudflare Queues の retry/DLQ 契約を維持する。
- 本番モデル変更は小 batch (`SUMMARIZE_MAX_NEW=1` または backfill の `--limit 1`) か、本番プロンプト + 実 corpus エントリでの direct-API smoke test を通してから適用する (LL-010)。切り替え後は Anthropic の API 使用量を数日観察する。

### R-008: Worker deploy は pre-push でも明示 opt-in にする
- `scripts/git-hooks/pre-push` は unit / web build / e2e の品質ゲートを必ず実行する。
- Worker deploy は `RUN_WORKER_DEPLOY=1` が明示された `main` push で、かつ `worker/` 差分がある場合のみ実行する。
- 通常の push で `wrangler deploy` を自動実行しない。ローカル認証・環境差分による意図しない Worker 反映を避けるため。
- `wrangler deploy` 成功後は `node scripts/verify-worker-deploy.mjs` で fingerprint の edge 伝播を bounded polling 確認する (LL-407)。deploy 自体は既に成功しているため、この確認は push をブロックしない。`SKIP_WORKER_DEPLOY_VERIFY=1` でスキップ可能。

### R-009: secret 混入は commit / push 前に二重ゲートで防ぐ
- `.env*` / `.dev.vars*` / private key / credential 系ファイルは `.gitignore` と `scripts/scan-secrets.mjs` の両方で防ぐ。
- `scripts/git-hooks/pre-commit` は staged file の secret scan を必ず実行する。`SKIP_TYPECHECK=1` でも secret scan はスキップしない。
- `scripts/git-hooks/pre-push` は push 対象 commit range の secret scan を必ず実行する。
- 手動監査では `npm run secrets:scan:worktree` を使い、tracked + untracked non-ignored file を確認する。ignored local secret store は値を読まず path だけ警告する。
- secret scanner の出力に秘密値そのものを表示しない。検出種別、ファイル位置、hash、長さだけを出す。

### R-010: AI Scrum は Dev-time Harness として運用する
- AI Scrum は要件整理、分担、検証、振り返りの品質を上げるための開発時運用であり、GitHub Actions Publisher、Cloudflare Free bridge / Queue consumer、Pages deploy などの Runtime 経路へ組み込まない。
- 複数領域の変更や仕様変更では `.claude/skills/ai-scrum/SKILL.md` を参照し、親エージェントが Orchestrator として PO / SM / Developer / QA / Security 観点を分離する。
- サブエージェントの結果は助言として扱い、最終判断、差分統合、DoD 判定は親エージェントが行う。
- AI Scrum を使っても main merge / push、Cloudflare deploy、Worker deploy の事前承認ルールは緩和しない。

### R-011: fresh entry merge で既存の summary enrichment を落とさない
- Worker が fresh entry と既存 `data/index.json` を canonical URL で merge する時、fresh entry が選ばれても既存 entry の `titleJa` / `summaryJa` / `summaryEn` を保持する。
- `npm run summaries:apply-cache` は品質 gate を通過した title / summary / importance / tags だけを `data/index.json` に反映する。本文を index へ書き戻してはならない。
- index に旧 `bodyJa` / `bodyEn` が残る migration では、実本文を `data/bodies.json` へ移してから index を空にする。完了前に `tests/data-schema.test.ts` の summary 必須、index 本文なし、bodies schema の各 gate を通す。

### R-012: live index は要約のみ・本文はID-hashの4 shard (LL-115/411)
- `data/index.json` の live entries は `summaryJa` / `summaryEn` の**両方を必ず非空**にする (両言語必須)。完了前に `tests/data-schema.test.ts` の summary 欠落ゲートを通す。
- **本文 (`bodyJa` / `bodyEn`) は index に格納しない**。本文は記事IDのUTF-8 FNV-1a hashで `data/bodies-0.json`〜`data/bodies-3.json` の4 JSON shardに分配する (`{ generatedAt, count, bodies: { [id]: {bodyJa, bodyEn, chat?, model, generatedAt} } }`)。indexは本文フリーで8MB予算を守り、保存mode・各shardの実ファイルbytesのSHA-256を同じcommitのindex healthへ保存する。移行後は一部だけでなく4件全部が欠落しても旧sourceへのfallbackで隠さない。移行前のみ旧 `data/bodies.json` を読み、移行後は復旧用に凍結して削除しない。
- canonical URLが同一の記事の勝者IDがfeed間で変わる場合、前回indexと最終保持対象からaliasを作り、旧IDの**検証済み本文・JA/EN 6発言・model・生成日時**を現行shard内で新IDへ移してから旧IDをpruneする。異なる有効な保存recordやchatが両IDにある場合は任意に選ばずpublishをfail-closedで停止する。Queue停止中も安全なID移行を保存し、保持対象外の本文は従来どおり削除する。凍結した旧sourceを自動fallbackにしない。
- 本文は専用クラウド worker (Phase B: opus-4.8 reasoning=max) が生成し、Node Publisherが4 shardへ反映する。生成はI/O主体でCloudflareのCPU予算に当たらない (LL-115)。決定論的filler bodyは**生成・格納しない** (LL-112)。
- 本文の保持対象は **evergreen、importance 2/3、直近 `BODY_RETENTION_DAYS` 日**に限定する。対象外の古い低重要度本文は `scripts/clean-source-noise.mjs` が prune し、要約と原文リンクは維持する。Worker、migration、`tests/data-schema.test.ts` は `worker/src/body-queue.ts` の同じ retention helper を使う。
- retention boolean gateと別に、**合計18,000,000 bytes (hard 20,000,000)・各shard 9,000,000 bytes (hard 10,000,000)**の実serial化byte予算を同時に守る。`enforceShardedBodiesBudget()` は importance 1 → 2 → 3 → evergreenを同tier最古から最小件数だけpruneし、evergreenもlast-resort対象から除外しない。Publisherとmigrationは同じhelperを使う。旧source単体には従来の9MB target/10MB hard ceilingを維持し、旧sourceの上限を黙って引き上げない。初回移行はimmutableな同一main SHAから本文・chat・metadataを完全複製してindex healthと4 shardを1 data-only CAS commitで書き、旧9MB予算による除外IDだけ次runのbounded Queue選定へ戻す。data-only生成物をdevelop PRへ直接同梱しない。
- 記事詳細の本文表示は `web/src/lib/bodies.ts` の `bodyForEntry(entry)` を使う。本文が無いエントリは要約を主役にし原文リンクを出す (偽の生成予告を出さない)。`isDeterministicFallbackEntry` (web 分類) は本文を見ない。
- 旧index→単一sidecarの `npm run body:migrate` は4 shard導入前だけ使用する。4 shard移行後は書戻しを拒否する。

### R-013: publisher は publish 前に summary fallback を適用し、index を本文フリーに保つ
- production Node publisher は `data/index.json` を commit する前に deterministic **summary** fallback を全 live entry に適用し、`summaryJa` / `summaryEn` のいずれかが空の payload を publish しない (両言語必須)。本文は fallback 対象にしない。
- summary/body Queue job は収集元の `contentSnippet` を保持し、sparse/title-only inputで十分なsource groundingがないentryを生成対象にしない。公式title/snippetから決定論的に抽出できるbounded profile（料金plan・対象地域・価格/決済、または既存productのnamed platform展開）の範囲でmaterially矛盾する生成title/summary/bodyは、consumer書込み、cache read、Publisher最終化、bodies sidecar mergeの全境界で共通のdeterministic contractにより拒否し、summaryはsource excerptを伴うpendingへ戻す。不合格cacheは採用せず、十分なgroundingがある場合だけ再生成対象へ戻す。
- `titleEn` が空で、実 `summaryEn` の先頭文から安全に導出できる場合は publish 前に自動補完する。pending / contaminated / bare title echo の要約や source-language title のコピーを `titleEn` へ書かず、手動 `titleen:fill` と Publisher は `harness/pipeline/title-en.ts` の同じ品質契約を使う。
- publisher は publish 時に index entry の `bodyJa` / `bodyEn` を**必ず空にする** (LL-115)。`s:` cache hit が旧 body を持っていても index には載せない。本文は4 shard経路でのみ更新し、旧単一sourceは凍結する。
- 英語タイトルのみの entry でも `summaryJa` は決定的な日本語テンプレートで埋める。逆も同様。JA / EN UI で cross-language fallback バッジを出さないこと (LL-028)。
- `isDeterministicFallbackEntry` (web) / `needsGeneratedContent` (worker) はいずれも**要約のみ**で fallback 判定する。本文の有無で publishable を切り替えない (LL-107/LL-112)。
- publisher runtime contract は `scripts/run-publisher.ts` と `worker/src/**` で共有する。bridge / Queue consumer の品質修正後は、明示承認を得て対象 Worker を deploy し、`publisher.yml` の次 run と data schema gate で本文が index に戻らないことを確認する。

### R-014: Web UI 変更は Chrome Modern Web Guidance を先に検索する
- `developer.chrome.com/docs/modern-web-guidance` の方針に合わせ、`web/src/**/*.astro`、`web/src/**/*.ts`、`web/src/styles/**/*.css` で HTML / CSS / client-side JS、アクセシビリティ、パフォーマンス、セキュリティ、フォーム、モダン Web API に関わる変更を行う前に `.claude/skills/modern-web-guidance/SKILL.md` を参照する。
- 実装目的を 1 文にして `npx -y modern-web-guidance@latest search "<query>" --skill-version 2026_05_16-c5e7870` を実行し、該当 guide がある場合は `npx -y modern-web-guidance@latest retrieve "<id>"` で詳細を読む。
- 広めの UI / CSS / パフォーマンス / セキュリティ変更では、個別 guide に加えて `accessibility`、`css`、`performance`、`security` の基礎 guide も確認する。
- Baseline Widely available ではない機能は guide の fallback 方針に従い、既存 Astro / CSS 構成に最小差分で適用する。
- mobile / fixed / sticky / overflow / z-index / safe-area の表示崩れでは `.claude/skills/ui-display-guard/SKILL.md` も併用し、Playwright viewport 検証まで行う。

### R-015: Primary navigation は explore shortcuts + hamburger menu の 2 層にする
- desktop / tablet の header は `Categories` / `arXiv` / `Knowledge` の 3 explore shortcut (`.header-switcher .nav-shortcut`) と `Menu` button (`#site-menu`) を primary navigation の source of truth とする。雑多なリンクを横並びに増やさない。
- explore shortcut は **direct shortcut** であり、`#site-menu` (`navItems`) には **含めない** (LL-054: direct shortcut を menu に重複表示しない)。`navItems` に置く secondary destination は `Timeline` / `Glossary` / `Archive` / `Status` / `About` / `Privacy` + `Search` action のみ。`Glossary` (`/glossary`, AI/LLM 用語集) は鮮度減衰しないキュレーション知見なので explore shortcut / mobile tabbar には出さず、menu-owned の secondary destination にする (Glossary ページでは `Menu` trigger が active になる)。`Privacy` は consent prompt を閉じた後もmobileから広告選択・current-browser data削除へ戻れる永続controlとしてmenu-ownedにする。
- 3 explore shortcut は per-destination のアクセント色で識別する: Categories=`--accent` (teal), arXiv=`--paper` (blue, `.paper`), Knowledge=`--know` (emerald `#34d399`, `.knowledge`)。idle 時も nav-icon に薄い destination 色を付け、一覧性を保つ。Knowledge ページの accent (`#34d399`) と nav ボタン色を一致させる。
- mobile bottom tabbar は `Home / Categories / arXiv / Knowledge / Menu` の 5 action とする。explore shortcut (Categories / arXiv / Knowledge) は desktop header と mobile tabbar の両方に出し、どちらの viewport でも到達できるようにする。Search / Archive / Status / About / Privacy は `#site-menu` に集約する。
- explore shortcut のページ (`/categories/`, `/arxiv/`, `/knowledge/`) では、その shortcut だけを active にし、`Menu` trigger を active にしない (`menuOwnsCurrentPage` は `navItems` 由来なので explore shortcut を含めない)。
- mobile (`max-width: 720px`) では header の `.header-switcher` を `display:none` にし、explore は bottom tabbar に集約する。header nav link row を page top に露出させない。
- `#site-menu` が開いている間に `matchMedia("(max-width: 720px)")` が変化したら、responsive layout が反映された次 frame で dialog を閉じ、変更後の viewport で visible な Menu trigger へ focus を戻す。mobile の portalled trigger を dialog 外へ残したままにせず、desktop→mobile と mobile→landscape の両方向を E2E で検証する。
- homepage banner の `.banner-quick-links` も Categories / arXiv / Knowledge の 3 link を同じアクセント色で並べる。
- nav 変更時は E2E で desktop 3 explore shortcut 表示、desktop hamburger 表示、menu 内 secondary links (Archive / Status / About / Privacy / Search)、menu 内 Categories / arXiv / Knowledge 非表示 (重複なし)、mobile tabbar 5 item と各 item 幅・横スクロールなし、Categories / Knowledge ページで該当 shortcut が active かつ Menu 非 active、menu open/close、Archive / About / Status / Privacy / Search の menu 動線を必ず検証する。

### R-016: トップレベルページに breadcrumb を出さない
- Header nav / mobile tabbar の primary destination (`/`, `/categories/`, `/archive/`, `/status/`, `/about/`) には `.crumb-bar` を表示しない。ページの入口情報は `banner` / `PageHero` に集約する。
- Breadcrumb は article detail、category detail、tag detail、archive month、pagination など「親階層へ戻る文脈が必要な深いページ」に限定する。
- top-level page に `breadcrumb={...}` を渡す変更をした場合は、同時に理由を明記し、E2E の top-level crumb 非表示ゲートを更新する。原則は禁止。

### R-017: broad feed はカテゴリ品質フィルタと上限を必ず持つ
- `arxiv-*`、`techcrunch`、`the-verge`、`ars-technica`、vendor newsroom など broad feed は `includeKeywords` / `excludeKeywords` / `maxEntriesPerRun` を `harness/registry.ts` に設定し、汎用ニュースや無関係論文を大量流入させない。
- AI/ML専門feedでも周辺productの一般機能や運用記事が混ざる場合はbroad feedと同様に扱い、実タイトルで確認した高信頼excludeをtitle scopeで設定する。「専門feedだからfilter不要」と仮定しない。
- **ノイズキーワードは registry の `*_EXCLUDE_KEYWORDS` を単一ソースにする (LL-081)**。テスト (`tests/data-schema.test.ts` の「registry の excludeKeywords が適用漏れしていない」) はこの registry を `import` して参照するので、テスト側の正規表現に独自のノイズ語を足さない (足すと検出と予防が乖離し、収集素通り → 毎時 CI fail になる)。新種ノイズを見つけたら registry に追加し、`npm run noise:clean` で既存 live/archive を migration し、Worker を再デプロイする。
- ノイズ判定は **title スコープ**に限定する。url を含めると `arstechnica.com/gadgets/` のようなサイトセクション名に `gadget` 等が部分一致し、有効な開発記事を巻き込む。
- Zed は VSCode ではなく `cursor` 系カテゴリとして扱う。`zed-releases` を `vscode` に戻さない。
- Research は paper / report / long-lived research に寄せる。Zenn AI や Simon Willison のような実務・LLM essay feed は `local-llm` 等に分類し、Research を汎用 AI 記事の受け皿にしない。
- registry の category を変更したら `web/src/lib/source-meta.ts` と既存 `data/index.json` / `data/archive/*` / `data/stats.json` を同時に修復し、`tests/data-schema.test.ts` のカテゴリ品質ゲートを更新する。

### R-018: 完了前に自己批判スキルを必ず実行する
- すべてのタスクで「完了」と報告する前に `.claude/skills/self-critique/SKILL.md` を読み、C-01〜C-08 を今回の変更範囲に合わせて実行する。
- UI / ナビ / taxonomy / data artifact / 空状態 / テストに触れた場合は、該当 C 項目の検査コマンドを省略しない。
- 🔴 Critical / 🟠 Warning が出た場合は、ユーザーへ完了報告する前に修正し、再検査する。未解消で止める場合は理由と残リスクを明記する。
- 新しい再発パターンや根本原因を見つけた場合は、同一セッション内で本ファイルの LL に追記する。

### R-019: UX / taxonomy / navigation 変更はペルソナ回遊監査を使う
- 競争力評価、UX 改善、トップページ、検索、mobile nav、taxonomy、Status / About の信頼性表示を変更する場合は、`.github/agents/TechDBAgent.agent.md` を使い、複数 persona の Playwright / browser 回遊観点で問題を抽出する。
- persona audit は自己批判スキルを置き換えない。自己批判は規則・回帰・品質ゲート、persona audit は実ユーザー行動・競争力・判断摩擦の検出に使う。
- 2 つ以上の persona が同じ根本原因を報告した場合、severity を 1 段階上げ、完了前に修正または未解消リスクとして明記する。

### R-020: GPT-5.5 の応答は末尾に絵文字付きサマリを必ず付ける
- **対象モデル**: GPT-5.5 (または `gpt-5.5` 系モデルと識別できる場合)。
- **必須フォーマット**: 本文の説明や手順の**後に必ず**、以下の形式でサマリセクションを付ける。
  ```
  ---
  ## 📋 まとめ

  | 📌 項目 | 内容 |
  |---|---|
  | ✅ やったこと | ... |
  | ⚠️ 注意点 | ... |
  | 🔜 次のステップ | ... |
  ```
  テーブルの行は状況に応じて増減してよい。重要度に応じて 🔴/🟠/🟢 などの色付き絵文字も活用する。
- **絵文字の使い方の目安**:
  - 🎯 目的・ゴール   　✅ 成功・完了   　❌ 失敗・非対応
  - ⚠️ 注意・警告     　🔜 次のアクション　📁 ファイル・設定
  - 💡 ポイント       　🔗 参照・リンク   　🧪 テスト・検証
  - 🔴 致命的        　🟠 警告          　🟢 正常
- **本文は変えない**: サマリは末尾の追記のみ。本文の詳しい説明を削ったり、絵文字だらけにしたりしない。
- **省略条件**: 1-2 文で済む短い回答 (単純な Yes/No 確認など) ではサマリ不要。

### R-021: Visual review は DOM 寸法と画像 fallback まで見る
- mobile navigation を変更したら、`390x844` で `header .menu-trigger` が非表示、bottom tabbar が `Home / Categories / arXiv / Knowledge / Menu` の 5 action、`#site-menu` が tabbar 由来の bottom-sheet として viewport 内に収まることを Playwright で検証する。
- Featured / article card の layout を変更したら、空リンクや fallback 要素が grid/flex の通常 flow に参加していないこと、thumb/body の bounding box が期待位置にあること、panel height が異常に伸びないこと、mobile 通常カードの thumbnail が本文幅を削らず article panel の境界 gap が見えることを検証する。通常カードの OGP thumbnail は mobile では非表示にしてよい。
- Knowledge card の mobile layout を変更したら、`390x844` で実画像がある entry だけ compact な正方形 thumb を出し、画像なし・画像失敗 entry は slot 自体を持たず本文が card 幅へ広がることを確認する。thumb の中央配置・本文非重複・全 card の高さ・横 overflow も DOM 寸法で検証する。
- category directory / category detail の補助 panel は本文と一緒にスクロールさせる。primary navigation の左 Sidebar だけ sticky を維持し、scroll 前後の bounding box で両者の挙動を分けて検証する。
- mobile home density を変更したら、`390x844` で hero 直下に重複 stats / 長い説明文の余白がないこと、最初の Featured/article が `y <= 340` 目安で見えることを Playwright 寸法で検証する。
- 外部 OGP / media image は失敗前提で扱う。`img.onerror` で broken image icon を残さない。通常 article card は deterministic fallback artwork を表示し、Knowledge card は optional thumbnail slot を除去して text-first layout へ戻す。E2E は synthetic `error` event で各 contract を検証する。
- Persona audit はスクリーンショット印象だけで合格にしない。DOM metrics、console/network、画像 naturalWidth/error、focus state のいずれかを evidence として要求する。

### R-022: ベストプラクティス/知見ソースは evergreen で蓄積する (アーカイブしない)
- 各社のエンジニアリングブログ・ベストプラクティス・how-to など「鮮度で価値が減衰しない知見」は `harness/registry.ts` の `SourceDefinition.evergreen: true` を設定する。現行対象は `anthropic-engineering` / `github-blog-ai` / `github-copilot` / `microsoft-foundry` / `google-cloud-blog` / `aws-ml-blog` / `meta-engineering` / `netflix-techblog`。
- source-level `evergreen` はretention候補の指定であり、そのsourceの全記事をKnowledgeへ自動掲載する許可ではない。`web/src/lib/knowledge-eligibility.ts`の単一helperがraw `title` / `contentSnippet` / source contextだけでentry単位の適格性を判定し、一般提供・preview・月次告知・award・event登録などの告知専用記事は`knowledgeEligible:false`をstampしてKnowledge HTML/RSSから除外する。告知形式のtitleでもraw snippetにsetup、API parameter、CLIとproduction-readinessなどの狭いprocedural evidenceがある場合はKnowledgeへ維持する。availability acronymの`GA`は大文字の独立tokenだけを認識し、小文字`ga`や元素記号`Ga`を除外根拠にしない。生成`titleJa`/`titleEn`/`summaryJa`/`summaryEn`を採否へ使わない。Publisher normalize/restamp、`scripts/clean-source-noise.mjs`、Web、Knowledge RSSは同じhelperを共有する。除外記事のsource-level evergreen retention、Timeline、カテゴリ、検索、Archive、canonical URL、要約、本文sidecarは維持する。
- evergreen エントリは hot window 経過後も `warm` (個別 URL で addressable) に留め、`cold` (/archive 月次集約) / `dropped` (削除) にしない。判定は `harness/half-life.ts` の `decideTier` が `evergreen` を `hot` の次に評価して `warm` を返すことで行う。`normalize.ts` が全 fresh collect に `evergreen` / `halfLife` / `archiveTier` を stamp する。
- evergreen ソースを追加・変更したら: (1) `web/src/lib/source-meta.ts` に同期、(2) 既存 `data/index.json` を `npm run migrate:evergreen` (scripts/migrate-evergreen.mjs) で再 stamp、(3) `tests/half-life.test.ts` と `tests/data-schema.test.ts` の evergreen ゲートを通す、(4) Worker は Git Integration 非対象 (LL-073) なので明示承認のうえ deploy する。未 deploy だと stale Worker が evergreen を stamp せず既存知見が cold/dropped に戻りうる。
- broad feed のノイズ対策 (R-017) と両立させる。evergreen は「減衰させない」だけで、includeKeywords/excludeKeywords の品質フィルタは従来どおり適用する。
- 新しい feed を追加するときは、まず実 feed の per-item 日付有無 (LL-045) と RSS 可否を curl で確認する。RSS が無いサイト (例: Anthropic) は HTML スクレイパになり subrequest 予算と相談しながら collector limit を決める。
- evergreen 知見は news Timeline とは別の `/knowledge` レーンに蓄積表示する。`web/src/lib/data.ts` の `KNOWLEDGE_ENTRIES` (`isKnowledgeEligibleEntry`) と `knowledgeBySource()` を単一情報源にし、ソース別グルーピングで出す。ページは header の `Knowledge` explore shortcut と mobile tabbar の `Knowledge` タブから遷移する (R-015)。hot 期間の新着は Timeline にも出るが、恒久の置き場は `/knowledge`。evergreen ソースまたはentry適格性を増減したら `/knowledge` のHTML/RSS parityとE2E (header/tabbar の Knowledge shortcut 動線・ソース別グループ・menu 内 Knowledge 非重複) を通す。

### R-023: lane ページ (arXiv / Knowledge) は Timeline カテゴリサイドバーを出さず、左 rail にナビを揃える
- `Sidebar.astro` (`aside.left`, Timeline カテゴリ一覧) は **news Timeline 系ページ専用**である。`/`, `/page/[n]`, `/c/[slug]`, `/categories`, `/archive`, `/about` 等で使う。
- **lane ページ (`/arxiv`, `/knowledge`) は Timeline とは別レーン**なので、`Sidebar` (Timeline カテゴリ) を import / 配置しない。これらは `.layout.lane-layout` を使う。
- **ナビは左 rail に置く (LL-095)**。Timeline / Categories が左ナビなので、lane も `aside.lane-rail` を **main より前 (左)** に置き、`grid-template-columns: 264px minmax(0,1fr)` で左ナビに統一する。右 `aside.right` は使わない。`max-width: 980px` で rail を畳んで 1 カラムにする。
- lane rail は簡素にしない。`.lane-rail-id` (カテゴリ色アイコン + レーン名 + 説明 + 大きな件数 stat) を先頭に置き、その下に lane 固有の補助 (arXiv の code meaning / paper tags、Knowledge の sources ナビ + Tip) を `side-card` で並べる。`--cat-color` を lane の色 (arXiv=`#93c5fd`, Knowledge=`#34d399`) に設定する。
- Knowledge の知見一覧は Timeline 用の重い `EntryCard` を使わず、`KnowledgeCard.astro` の横型カードを 2 列グリッドにする。card 高は揃えつつ、実画像がある entry だけ thumbnail slot を出す。画像なし・画像失敗 entry は placeholder を出さず、本文を全幅へ広げる (LL-091/093/094/096/225/226)。
- lane ページのレイアウトを変えたら E2E で「`.layout aside.left` が 0 件」「`.layout aside.right` が 0 件」「`aside.lane-rail` が main より左」「`.layout.lane-layout` 表示」「全幅 (1280〜390) で 3 カラムにならない・横スクロールなし」を検証する。

### R-024: 不要な branch / worktree は同一セッションで必ず整理する
- PR を main へ merge したら、同一セッション内で head の remote branch、local branch、関連 worktree を精査して整理する。
- **merge の有無に関わらず、役目を終えた branch / worktree はその session 内で必ず削除する。** 対象は (a) merge 済みの head、(b) 別 branch へ作り直されて superseded になったもの、(c) 調査・実験用に作り成果を取り込まないと決めたもの。「あとで消す」で session を終えない。削除しなかったものは必ず保持理由を報告し、黙って残さない。
- 削除前に対象 worktree の `status` が clean、必要な内容が main に反映済み、open PR が無い、固有 commit・patch・file が無いことを確認する。squash merge では `git branch --merged` だけに依存せず、PR 状態、patch 差分、`git cherry`、worktree の dirty 状態を合わせて判定する。
- dirty、open PR、固有 commit、固有 file のいずれかがある branch / worktree は削除しない。保持理由と固有差分を具体的に報告し、force delete は使わない。
- 例外: 未 merge だが superseded と確認できた branch の削除は `git branch -D` を要する。この force delete は、当該 session でユーザーがその branch を名指しで削除承認した場合にだけ実行する。承認が無ければ削除せず理由を報告する (R-025 の破壊的操作の境界と整合させる)。
- 整理後は `git fetch --prune`、`git branch -vv --all`、`git worktree list --porcelain`、`gh pr list --state open`、main の clean status を再確認する。

### R-025: TechDBAgent は audit / delivery / release の権限境界を明示する
- `.github/agents/TechDBAgent.agent.md` は `tools` allowlist を固定せず、runtime が公開する tool を利用できる Product Delivery Orchestrator とする。session lifecycle、編集、テスト、Issue / PR、release follow-through は runtime が対応する範囲で delivery / release mode に限り利用できる。
- audit mode は read-only を維持する。delivery / release mode でも secret 表示、main 直接 push、force / reset / rebase / amend、未承認 deploy / `wrangler secret put`、本番データ変更、dirty または固有作業を持つ branch / worktree の削除は禁止する。
- persona 子 agent は read-only reviewer のままにし、Git、credentials、deploy、破壊的 cleanup を委譲しない。session を作成する場合は独立した non-overlapping scope に限定し、親 orchestrator が結果を検証して統合する。

### R-026: 重い publisher は GitHub Actions Node job、harness Worker は Free bridge に限定する
- collection、multi-megabyte JSON の parse / merge / serialize、schema 検証、Git commit は `.github/workflows/publisher.yml` の Node 22 job で行う。`tech-dashboard-harness` に scheduled handler、`[limits] cpu_ms`、GitHub publish tokenを戻してはならない。
- `tech-dashboard-harness` は GitHub Actions OIDC を厳密検証する KV / Queue bridge と public `/health` だけを持つ。OIDC は専用 audience、repository、owner、main ref、workflow ref、event、subject、SHA、時刻を fail-closed で検証する。
- Node publisher は開始時の main SHA に baseline を固定し、生成副作用を `$RUNNER_TEMP` に遅延する。data 変更時は対象gateと push が成功した後だけ Queue / KV effects を flush する。data 変更がない場合も final snapshot CAS を通し、collapse guard、main drift、検証失敗、push 失敗時は effects bundle を永続化または flush しない。
- Publisher の実行は毎時のまま維持し、main への data commit だけを間引く（Pages build 削減、site-owner 承認 2026-12-24）。直前の data commit（baseline `data/index.json` の `generatedAt`）から2時間未満の run は commit しない。2時間以上経過し、baseline に無い URL の entry が1件以上あれば commit する。新着が無い場合は3時間以上経過し、かつ差分がある時だけ commit する。commit を見送る run は「data 変更がない場合」と同じ経路（zero-file の final snapshot CAS、effects flush、checked heartbeat）を通し、見送った差分は次回 run が main baseline から再計算する。収集 batch は時刻巡回のため、見送り run が集めた batch の新着を失わないよう、各 run は直前の data commit 以降の全時間スロットの batch を再収集する（source batch 数と各 source の約6時間周期は変えない）。この間隔は `worker/src/index.ts` の定数を単一情報源とし、`workflow_dispatch` input や repository variable で上書きできるようにしない。
- 上記の commit 間隔は Worker Health の `data/index.json` 警告閾値（360分）より短く保つ。間隔を3時間より長くする、Publisher の実行間隔や source batch 数を変える、Pages 側の設定（preview deployment、build watch paths、production 自動 deploy）を変える場合は、それぞれ新しい明示承認を必要とする。
- commit を見送った run が KV から読み戻した要約と本文は main に残らない。`scripts/run-publisher.ts` の `KV_LOOKUP_CAP` は、commit 間隔の間に出来上がる要約の最大件数（3時間 × `ENQUEUE_MAX_NEW` 35 = 105）と Worker Health が失敗とする滞留（70）の合計、175 以上に保つ（現在 300。`tests/publisher-commit-throttle.test.ts` が検査する）。commit 間隔か `ENQUEUE_MAX_NEW` を変える時は必ず見直す (LL-506)。本文1件の数え方（`worker/src/body-queue.ts`）を軽くする時は、commit 間隔の間に出来上がる本文が `BODY_LOOKUP_CAP`（35）を超えないかも確かめる。
- 毎時runは変更dataのschema、secret、snapshot、route impact manifestを検証し、変更されたdetail IDと、全件再計算が必要なpagination/category/tag/feed/sitemap/search/global shellを明示する。unrelated historical detailをGitHub Actionsで再renderしない。
- 毎日 `02:17 UTC` と明示manual reconciliationは root / Worker typecheck、全 unit、Astro + Pagefind build、生成 Home / detail / metrics / archive / 404 の専用E2Eを実行する。PR CIは全UI・interaction E2Eを維持する。
- `workflow_dispatch` の `full_reconcile` は既定 `false` とし、bridgeのCron dispatchは毎回 `dry_run` と `full_reconcile` を明示する。毎時は `false`、`02:17 UTC` 以降の最初のdispatchだけ `true` にし、同日に `Publisher / reconcile` runが既にあれば繰り返さない。input省略や既定値への依存で毎時runをfull reconciliationへ戻してはならない (`tests/publisher-dispatch-reconcile.test.ts`)。
- production build / deployは移行slice中もCloudflare Pages Git Integrationを単一経路とし、GitHub Actionsからdeployしない。Workers Static Assetsへの切替は、同一artifactのpreview、custom domain、rollback、least-privilege tokenを別PRで検証できるまでfeature-gatedにする。
- 第2段階のincremental servingは、Node Publisherがroute objectをpre-renderし、専用R2へcontent-addressed data artifactとして送信し、専用D1 pointerでshadow generationをatomicに切り替える。専用Workerは`off`既定・custom-domain routeなしとし、request時にAstro/HTML renderを行わない。R2/D1作成、Worker deploy、shadow化、custom-domain cutover、Pages build-watch変更はそれぞれ新しい明示承認を必要とする。
- detail-only sliceでは`serve` modeをコード上でもhard-disableし、設定値だけでproduction servingへ昇格できないようにする。現在の実行可能modeはPagesへ無条件fallbackする`off`と、`/__incremental-shadow/*`だけを読む`shadow`に限定する。
- detail-only shadow coverageはproduction cutoverを許可しない。Home、pagination、category/tag、arXiv、Knowledge、Archive、feeds、sitemap、search、Status、metrics、global shellを同じgenerationでatomicに更新し、実trafficとWorker CPU、rollback、Pages fallback ageを検証するまでPages Git Integrationと、main へ入った data commit ごとの Pages build を維持する（commit 自体の間引きは上記の間隔規則に従う）。Static Assetsのhash差分uploadをsource-level incremental generationと呼ばない。
- Workers Freeの100,000 request/dayはreader requestだけでなくPublisherからshadow Workerへのupload/read-back/state/activate requestも合算する。public trafficは80,000/day、public+Publisher合算は90,000/dayを安全上限とし、将来のhourly full-route更新はper-route API requestを増やさないpack/batch contractが完成するまでcutoverしない。
- Web buildはHTML総数proxyでなく、Cloudflare Freeの20,000 static file ceilingから2,000 fileの余裕を引いた18,000 file target、20分build ceilingから2分の余裕を引いた18分target、RSS、route-family telemetry、sitemap/detail parityでfail-closedにする。
- Queue consumerのpublic healthはservice全体の処理可能性を示す。同一entryのcontent生成失敗はrepeatしてもwarning/HTTP 200に留め、認証・binding・timeout等のruntime failureだけをrepeat時にHTTP 503とする。summary/body consumerは同じissue scope contractを使う。
- bridge の KV write は publisher が必要とする `og.v1` だけを許可する。summary/body cache と heartbeat は Node publisher から書き込まない。新しい repository secret は追加せず、GitHub 操作は built-in `GITHUB_TOKEN`、bridge 認証は Actions OIDC を使う。
- `tests/worker-config.test.ts`、`tests/free-plan-bridge.test.ts`、`tests/publisher-runner.test.ts`、`tests/publisher-impact.test.ts`、commit 間隔規則の回帰テスト (`tests/publisher-commit-throttle.test.ts`)、`npm --prefix worker run deploy -- --dry-run` で Free plan contract を検証する。

### R-027: publisher contract mismatch 時は data publish を fail-closed にする
- `worker/publisher-contract.json` は data 生成契約を表す SHA-256 fingerprint の単一情報源とする。`.github/workflows/publisher.yml`、`scripts/run-publisher.ts`、`scripts/publisher-impact.ts`、`web/src/**` 全体、`harness/**`、`worker/src/**`、`worker/wrangler.toml`、Worker/root package files、Worker tsconfig を変更したら、同じ PR で `npm run publisher:contract -- --apply` を実行する。
- incremental shadowのrenderer、publisher client、専用Worker、D1 migration、Wrangler configもpublisher fingerprintのcritical pathへ含める。generationはrenderer shell digestと分離した固有revision、exact source commit、coverage route family、object byte、quota projectionを保持し、D1 active pointerはexpected revisionとのcompare-and-swapでだけ更新する。coverage incomplete、traffic未観測、budget超過、fingerprint不一致では`serve`へ進まずPagesへ戻す。
- Node publisher は収集開始時に checkout と remote main が同じ HEAD SHA であることを確認し、その SHA の contract marker と runner fingerprint を照合する。`data/index.json`、`data/bodies.json`、archive index / month、stats の baseline はすべて同じ immutable SHA から読む。data commit または effect-only flush 前にも main ref が開始時 SHA と完全一致することを再確認し、進んでいれば commit と遅延 effects を中止する。commit parent も同じ SHA に固定し、push は non-force とする。
- Node publisher は収集開始前、data commit 直前、遅延 effects flush 直前に Free bridge の public health が同じ publisher fingerprint を公開していることを確認する。bridge の fingerprint が未公開・不一致・unhealthy の場合は harness、data commit、effects flush を fail-closed で中止する。
- summary/body Queue job と生成 cache には publisher fingerprint を伝播する。現在の fingerprint と明示的に異なる cache は採用せず再生成対象にする。fingerprint 導入前の既存 cache は本文・要約テキストだけ互換読み込みし、summary の importance / extraTags は exact fingerprint 一致時だけ採用する。fingerprint 無し job を受けた更新済み consumer は `legacy-unversioned-job` を保存し、既存 legacy cache と区別する。
- fingerprint を変える変更はCI後にdevelopへ統合してよいが、その時点ではproduction Workerをdeployしない。develop→main release PRのexact headから Queue consumer (`tech-dashboard-summarizer`、`tech-dashboard-body`) を先にdeployし、旧consumerのin-flight処理が残らないことを確認してからrelease PRをmerge commitでmainへmergeする。merge後は原則として旧 harness が marker mismatch で停止したことを確認し、明示承認のうえ Free bridge を deployする。deployment provenanceやguard到達性を確認できずmismatchを観測できない場合は、その事実を明記し、旧runのterminal failure、merge後のdata commit不在、旧heartbeat非更新をすべて実測できた場合に限り「旧writerがpublish不能」という安全条件でbridge置換へ進む。いずれかを確認できなければ停止してユーザー判断を求める。bridge health、Publisher workflow、data commit、Queue drain、Pages productionを順に確認する。
- `worker-body/src/**` と `worker-summarizer/src/**` も publisher fingerprint の critical path に含める。consumer の実装変更を hash 対象から漏らさず、変更した PR で `npm run publisher:contract -- --apply` と `--dry-run` を行う。
- **新規記事対話**だけは job からコピーした publisher fingerprint に加え、`worker-body` にコンパイルされた Poko / TECHガイドの会話revision (prompt版とrelease fingerprint由来) が **双方 exact current** のcacheからしか採用しない。通常本文merge、既存本文へのchat-only graft、最終 `mergeBodies` の全境界で検査する。新版consumerが旧fingerprintまたは無印jobを受けても本文のretry/DLQ契約を維持し、新版対話は生成・保存しない。旧版consumerの新fingerprint echoや同じ `b:` keyへの上書きは出自証明にならないため、新規会話を拒否し、出典が十分な対象だけを本文Queueの共有枠から最大5件/runで再生成する。既存 `data/bodies.json` のrevisionなし6発言と実本文は書き換えない。`chatRepairPendingIds`、`chatRepairEnqueued`、`chatCompatibilityRejected`、`chatRepairBlocked` は本文backlogとは別に観測する。直接KVへ書く旧chat backfillの `--apply` は出自を証明できないため拒否する。
- **今回の会話prompt/persona変更に限る旧drain代替案 (未承認、既定のdrainは維持)**: **PRE-MERGE のcode-safety証拠**は、guard自体を除くimmutable main→release exact headのconsumer差分が `article-chat` prompt/personaだけであること、旧binary+新fingerprintのRED→GREENで通常本文/cache、chat-only graft、最終merge、旧/無印job、KV上書きが不適合会話をpublishしないこと、既存sidecarのJA/EN6発言と本文が同じIDで維持されることである。別途承認済みのcandidate consumer deploy後にはpublic `/health` のcode由来revisionをrelease markerと照合する。条件とownerの**別の判断**が揃う場合だけ旧in-flight=0を観測できない時の代替を提案できる。まだ新Publisherがmainで走れない段階へ、POST-MERGE の実cache→sidecar graftを前提条件として持ち込まない。provider read-back等が必要なのに取得できない場合は旧drain gateのままSTOPする。安全PRはmain merge、consumer/bridge deploy、認証変更の承認を兼ねない。
- **POST-MERGE / bridge置換後の別gate**: main mergeとbridge deployの各別承認・R-027の旧writer停止確認を経て新Publisherが実際に処理できる状態になってから、immutableなmain snapshotの全chat欠落IDと旧sidecar6発言IDを記録する。拒否された同一IDについて新版revisionの `b:` cache→後続Publisherのsidecar graftを実read-backし、本文と旧6発言を維持したままQueueの修復進捗を観測する。`chatRepairBlocked>0`、修復候補への送信枠が無い、保存済み6発言の減少、read-back不能、または進捗停止は**production完了宣言を停止**し、追加の反映を中断して承認済みrollback手順を検討する（無断でmain/dataを巻き戻さない）。
- `chatRepairCandidates` / `chatRepairBlocked` / `chatRepairEnqueued` は**各runの最大 `CHAT_LOOKUP_CAP` 件**に関する値で、全欠落IDの修復可能性や会話のsidecar到達を証明しない。POST-MERGE に全IDを確認する際も単一runの0件/非0件を全件証拠と読み替えない。全件のprovider read-backができなければproduction完了を宣言せず、PRE-MERGE の安全コード証拠とPOST-MERGE の実反映結果を混同しない。
- `data/index.json` の entry が変わる publish では、`data/archive/_index.json` と `data/stats.json` の `generatedAt` も同一 commit の reference clock へ揃える。月次 archive は timestamp-only churn を避ける。

### R-028: in-place checkout の Git mutation と session automation を直列化する
- in-place session の branch、index、worktree は全 turn で共有される。`git switch` / commit / merge / push / branch cleanup を行う turn と、同じ checkout を操作し得る session automation または別 turn を並行実行しない。
- Git mutation の直前に session automation が停止済みであることと、先行 turn の Git 操作が完了していることを確認する。そのうえで `git branch --show-current`、`git status --short`、push 先 ref を再取得し、開始時の確認結果を使い回さない。
- PR merge 後に追加修正する場合は、checkout の更新完了を確認してから新しい作業 branch へ切り替える。merge 後の follow-up を protected branch 上の未コミット差分へ継ぎ足さない。

### R-029: 主要な変更は CHANGELOG に記録する
- 利用者向け UI・挙動、data schema・taxonomy、Publisher・Worker の運用契約を変更した場合は、同じ変更単位で root の `CHANGELOG.md` を更新する。
- 未リリースの変更は `Unreleased` へ追記し、`main` へ反映する際に日付付きセクションへ移す。
- 毎時生成される data-only commit、表記修正、内部整理だけの変更は原則として記録対象外とし、読者が判断できる主要変更に絞る。

### R-030: runtime言語切替は全visible copyとaccessible nameへ適用する
- `Portal`のJA/EN切替対象は主要見出しだけではない。hero description、navigation detail、card本文、empty/error state、side rail、Aboutの方針説明・Pipeline、tooltip、buttonのaccessible nameを含むvisible copy全体を対象にする。
- 日本語だけの固有名詞・原題を別言語へfallbackする場合は既存の言語provenance badgeを使う。UI説明文を無印の日本語でEN modeへ残さない。
- visible copyを追加・変更したら、同じ変更でEN modeの表示、JA variantの非表示、accessible nameをE2Eへ追加または既存testで固定する。

### R-031: PR mergeの必須条件をsession固有のclearanceへ依存させない
- PRの必須条件はbranch-flow、unit/typecheck、Web build、E2E、secret/security checks、Publisher CAS、明示承認が必要なdeploy・production変更境界で構成する。
- 通常のGitHub reviewと任意のcode review / security reviewはリスクに応じて利用できるが、session固有の承認コメント、identity用repository variable、専用CI job、再実行手順をmerge条件へ追加しない。
- 必須clearanceを廃止する変更では、CI、CLI、tests、instructions、docs、GitHub settingsを同じ変更単位で除去し、通常の品質jobが残る回帰testを追加する。

### R-032: 主要更新の追跡は公開履歴を正本とし、SEO保留と混同しない
- `/rss.xml` は全体feedとして維持する。`web/src/lib/major-updates.ts` の単一selectorは、実効重要度 High (3/3)、実要約あり、一覧で読める詳細routeあり、hot/warm、snapshot時刻以前の元記事公開を必須とし、既存のoff-topic判定とcanonical URL / 同一発表のtopic dedupeも適用する。通常のpatch/prereleaseを保存時のimportanceだけで再採用しない。`publicationHold`はSEO向けnoindexであり、一覧から読める新着を対外配信禁止と解釈しない。
- Node Publisher は同一のimmutable main SHAにある前回indexを最初の基準点として既存候補をseedし、そのrunのfinal snapshotで初めて条件を満たした候補だけを`data/updates/_index.json`と`YYYY-MM.json`へ同じdata-only commitで記録する。次回以降もcanonical URL/topicと単調増加sequenceで再収集・再要約の二重eventを防ぐ。月別履歴は期間で削除せず、byte上限超過や不正cursorはfail-closedにする。
- JSON `/updates/index.json`はlatestCursorと月別sequence範囲を、`/updates/YYYY-MM.json`は全eventを配信する。利用者は保存したcursorより新しい月を取得してsequence順に処理でき、100件上限のRSSや静的endpointの`?since=`を漏れのない履歴APIとみなさない。`/rss/major.xml`は同じ履歴の最新100eventのみの購読用投影で、GUIDはevent ID、pubDateは初めて候補になったPublisher snapshot時刻（元記事公開日と区別）とする。
- RSSを購読できることを外部サービスへの自動投稿完了と扱わない。将来の自動投稿は恒久リンク、送信先別の権限・明示承認、topic/channel単位の冪等キー、投稿結果read-back、失敗・rate limit時の停止を先に設計する。既存のPublisher/bridgeのPages deploy禁止とfingerprint/CASを緩和しない。
- 手動シェアは各記事詳細、Timeline/Knowledgeの主要カード、Spotlightで共有シートを優先し、非対応時のみタイトルとURLをコピーする。clipboard拒否時は読み上げだけに頼らず、選択できるタイトルとURLを可視ダイアログで提示し、閉じたら元の共有buttonへfocusを戻す。Top 3、Ticker、compact rowは高密度の判断面なので記事詳細から共有し、表示言語をサイトURLへ保持する。外部元記事URLへ`lang`を付けない。

---

## 🧪 完了ゲート (LL Hook)

タスクを「完了」と報告する前に、以下を **必ず実行** すること。

1. ✅ **自己批判スキルを実行する** — `.claude/skills/self-critique/SKILL.md` の C-01〜C-08 を確認し、🔴 Critical / 🟠 Warning をすべて解消してから次へ進む
2. ✅ `npm --prefix web run build` がローカルで PASS する
3. ✅ Cloudflare Pages の最新 production deployment が `latest=deploy status=success`
4. ✅ `https://techdb.studio344.net/` と `https://tech-dashboard-6a7.pages.dev/` が `200`
5. ✅ 変更内容に応じて README / docs / 本ファイル (LL) を同一 commit で更新
6. ✅ 推論禁止ゲート: 出典のない断定を出力に含めない

### 自己批判スキルの使い方

```bash
# E2E 全件 (ナビ・モバイル・サイドバー・検索)
npx playwright test tests/e2e/smoke.spec.ts --reporter=line

# ナビ・モバイル絞り込み
npx playwright test tests/e2e/smoke.spec.ts -g "hamburger|mobile tabbar|navigation|sidebar" --reporter=line

# taxonomy / data quality チェック
node -e "
const fs=require('fs');
const d=JSON.parse(fs.readFileSync('./data/index.json','utf8'));
const live=d.entries;
const bycat={};
live.forEach(e=>{bycat[e.category]=(bycat[e.category]||0)+1;});
const total=live.length;
console.log('total entries:', total);
Object.entries(bycat).sort((a,b)=>b[1]-a[1]).forEach(([k,v])=>
  console.log('  '+k+': '+v+' ('+(v/total*100).toFixed(1)+'%)'));
const noSumJa=live.filter(e=>!e.summaryJa).length;
const noBody=live.filter(e=>!e.bodyJa&&!e.bodyEn).length;
console.log('no summaryJa:', noSumJa, 'no body:', noBody);
" 2>/dev/null
```

---

## 📚 Lessons Learned

### LL-001: Direct Upload の Pages project は Git Integration に変換不可
- **事象**: `tech-dashboard` (Direct Upload) を `main` push で自動 deploy したかったが、後付けで Git Integration を有効化できなかった。
- **根本原因**: Cloudflare Pages の仕様上、Direct Upload と Git Integration は project 作成時に決まり、後から切替できない。
- **対策**: project を **削除して同名で再作成** する。custom domain は削除前に外す必要がある (LL-002)。
- **教訓**: Pages project は最初から Git Integration で作る。Direct Upload 化を選ぶ理由が無ければ採用しない。

### LL-002: Pages project 削除前に custom domain を外す
- **事象**: `DELETE /pages/projects/{name}` が `code=8000028 "must first delete all custom domains"` で 400 失敗。
- **対策**: `DELETE /pages/projects/{name}/domains/{domain}` を先に実行してから project を削除する。
- **教訓**: 破壊的操作のエラーは即座にフォールバックせず、エラーコードを読んで前提条件を満たす。

### LL-003: `root_dir=web` build から repo root の runtime を import しない
- **事象**: `web/src/pages/status.astro` が `../../../harness/registry.ts` を import → Cloudflare build が `Rollup failed to resolve import "fast-xml-parser"` で失敗。
- **根本原因**: Cloudflare Pages は `root_dir=web` で `npm ci` するため `web/node_modules` しか持たない。harness 経由の root 依存は解決不可。
- **対策**: web 側に静的 metadata (`web/src/lib/source-meta.ts`) を複製し、harness runtime import を除去。
- **教訓**: web build は web で自己完結 (R-005)。新たに `web/src/**` から `../../../harness/` 系を import するコードを書かない。

### LL-004: GitHub Actions は本リポジトリの billing で起動できない
- **事象**: deploy workflow を追加したが job が `recent account payments have failed or your spending limit needs to be increased` で起動失敗。
- **対策**: そもそも GitHub Actions に依存しない構成 (R-001) を採用。
- **教訓**: 「workflow file を作った」だけでは検証完了ではない。job が実際に成功した run まで確認するか、依存しない設計に変える。

### LL-005: デプロイ完了報告前に実 URL を叩く
- **事象**: deployment status が `success` でも、custom domain は数十秒〜数分 `pending` のことがある。
- **対策**: API status と並行して `https://techdb.studio344.net/` を HTTP GET し、200 と本文に `TECH Dashboard` が含まれることを確認する。
- **教訓**: 「Cloudflare API が success と言った」=「ユーザーが見る URL が更新された」ではない。両方確認する。

### LL-006: 同名 project の subdomain は再利用される
- **事象**: 旧 `tech-dashboard` を削除し同名で再作成したところ、subdomain は `tech-dashboard-6a7.pages.dev` が再付与された。
- **教訓**: 同名で作り直しても旧 pages.dev URL は維持されるため、外部リンクの差し替えは不要。

### LL-007: テスト PASS と Cloudflare Pages build PASS は別ゲート
- **事象**: Unit / E2E が通っていても CI / pre-push が `npm --prefix web run build` を実行していないと、Cloudflare Pages build 失敗を事前検知できない。
- **根本原因**: E2E は dev server 経由で動くため、Astro static build + Pagefind の失敗を完全には代替しない。
- **対策**: CI、pre-push、`npm run test:all` に `npm run build:web` を追加し、Pages と同じ build command を必須ゲート化する。
- **教訓**: デプロイ先が build を行う構成では、テストとは別に本番 build parity を CI に含める。

### LL-008: 長文生成 backfill は timeout / concurrency / model fallback を用意する
- **事象**: 全記事の `bodyJa` / `bodyEn` を長文生成する際、Copilot hosted model の一部がレスポンスを返さず処理が停止した。
- **根本原因**: 長文 JSON 生成はモデル・負荷・出力長の影響を受けやすく、単発 request に timeout が無いと bulk backfill 全体が詰まる。
- **対策**: `SUMMARIZE_MAX_TOKENS`、`SUMMARIZE_TIMEOUT_MS`、`SUMMARIZE_CONCURRENCY` で出力長 / request timeout / 並列度を制御し、必要に応じて `SUMMARIZE_MODEL` を `claude-opus-4.7` から `gpt-5.5` に切り替える。
- **教訓**: bulk 生成タスクは「生成品質」だけでなく「失敗しても再開できる運用性」を先に組み込む。

### LL-009: 巨大 `data/index.json` の merge conflict は構造マージと単一 backfill で処理する
- **事象**: `main` 側の最新 worker run と本文 backfill branch の `data/index.json` が競合し、`git show :3:data/index.json` を Node の既定 buffer で読むと `ENOBUFS` になった。また、resummarize を重複起動すると同じ JSON への並行書き込みリスクが発生した。
- **根本原因**: `data/index.json` は巨大化しやすく、行ベースの conflict 解消や既定 buffer のままの一括読み込みに弱い。backfill script は完了時にまとめて JSON を書くため、並行実行に向かない。
- **対策**: `execFileSync` で stage blob を読む場合は `maxBuffer` を明示する。解決は URL/ID ベースの構造マージで行い、backfill は `pgrep -af 'resummarize|tsx'` で重複が無いことを確認してから小 batch で単一実行する。
- **教訓**: data merge 中は「最新 main の entries を保持し、本文・要約だけを構造的に移植する」。生成処理は複数本走らせない。

### LL-010: 許可モデルでも Copilot endpoint の利用可否を小 batch で確認する
- **事象**: `SUMMARIZE_MODEL=gpt-5.5` で補完 backfill を再実行したところ、Copilot Chat Completions endpoint が `unsupported_api_for_model` を返した。
- **根本原因**: 許可モデルであっても、現在使っている endpoint / アカウントで利用可能とは限らない。
- **対策**: 大量 backfill 前に `SUMMARIZE_MAX_NEW=1` の小 batch でモデルアクセスを smoke test する。`gpt-5.5` が使えない場合は許可モデル内の `claude-opus-4.7` で継続する。
- **教訓**: モデルポリシーと実 endpoint の対応状況は別ゲート。bulk 実行前に 1 件で確認する。

### LL-011: secret を読む確認は subagent に委譲しない
- **事象**: Cloudflare deployment 確認で「token を出さない」と指示したにもかかわらず、実行 subagent が Wrangler config の `oauth_token` 行を出力した。
- **根本原因**: secret を含む file / command を自律実行 subagent に任せると、意図しない debug output が露出し得る。
- **対策**: secret を読む必要がある command は agent 本体で直接実行し、stdout には status / id 等の非 secret のみ出す。可能なら Wrangler CLI や公開 URL check を優先し、`cat` / `grep` で token 行を表示しない。
- **教訓**: R-003 は tool 選択にも適用する。secret を含む設定 file は「読める」ではなく「表示しない」まで確認してから実行する。

### LL-012: backfill は最新 `origin/main` の data を基準に実行する
- **事象**: Opus 4.7 で 668 件を backfill 済みだったが、その後 `main` の worker run が 769 件の `data/index.json` を deploy し、本文未生成の記事で placeholder が再表示された。
- **根本原因**: backfill 済み branch が `origin/main` から遅れており、最新 worker run の entries に対して本文補完を実行していなかった。
- **対策**: backfill / deploy 前に必ず `git fetch origin main` と `git rev-list --left-right --count HEAD...origin/main` を確認し、behind があれば最新 `origin/main:data/index.json` を取り込んでから再生成する。完了判定は `data/index.json` と cache の両方で `missSummary=0`、`missBody=0`、`noCache=0`、`incompleteCache=0` を確認する。
- **教訓**: data worker が頻繁に `main` を進めるリポジトリでは、「ローカルで backfill 完了」だけでは不十分。公開直前の base commit と本番 data の鮮度を同じゲートに含める。

### LL-013: pre-push の Worker deploy は明示 opt-in にする
- **事象**: `scripts/git-hooks/pre-push` が `main` push の `worker/` 差分を検知すると、既定で `wrangler deploy` を実行する状態だった。
- **根本原因**: ローカル hook はユーザーの認証状態・環境変数・作業端末に依存するため、品質ゲートと本番反映が同じ既定フローに混在していた。
- **対策**: `RUN_WORKER_DEPLOY=1` が明示された場合だけ Worker deploy を実行するように変更し、README / SPEC / 本ルールを同期した。
- **教訓**: push 前の品質ゲートは既定実行でよいが、本番 Worker 反映は明示 opt-in に分離する。

### LL-014: quality-audit の鮮度は collectedAt 基準にする
- **事象**: release / research / optional source が、最新記事の `publishedAt` だけで stale/error 扱いになり、収集自体は成功している source まで問題に見えた。
- **根本原因**: 監査したい「pipeline が最近その source を収集できたか」と、上流が最近記事を公開したかを同じ freshness 指標で扱っていた。
- **対策**: 鮮度監査は `collectedAt` を主指標にし、`publishedAt` は上流活動の参考値として併記する。`source.type` ごとに threshold を分け、registry にあるが data に未出現の source は情報扱い、data 側にだけ存在する source は warning とする。
- **教訓**: 監査の severity は source の更新頻度・任意性・運用上の意味に合わせる。pipeline health と upstream activity を混ぜない。

### LL-015: data merge / Worker merge は canonical URL で dedupe する
- **事象**: 同一 Qiita/Zenn 記事が複数タグ feed から入り、`source` や `category` だけが違う重複 entry として `data/index.json` に残った。
- **根本原因**: entry ID が `source + url` 由来で、構造マージや source 別 feed では同一 URL でも別 entry として扱われ得る。tracking query 付き URL も単純な文字列比較では重複検出できない。
- **対策**: merge / audit では tracking query を除去し、YouTube は `v` を保持する canonical URL key で dedupe する。代表 entry は最新 `collectedAt`、次に `importance`、最後に `publishedAt` で選ぶ。
- **教訓**: data/index.json の構造マージは ID ではなく canonical URL を主キーにする。同一記事の multi-source 出現は category 分布より重複排除を優先する。

### LL-016: 日付なし collector は dashboard 上位を汚染しないようにする
- **事象**: VS Code release notes collector が `publishedAt: null` を返し、normalize が `collectedAt` を代入したため、過去の月次 release notes がすべて「今日の主要な更新」として表示された。
- **根本原因**: HTML index scrape では最近の release notes の実公開日を取れず、日付欠落を pipeline 側の収集時刻で補った。さらに主要更新 board の release grouping が version を含む title を同一系列としてまとめられていなかった。
- **対策**: VS Code は `feed.xml` の Atom `updated` を source of truth にし、future / Insiders entry を除外する。主要更新 board は release title の version/month token を除いた stem と source cap で同一 source の占有を防ぐ。
- **教訓**: `publishedAt` 欠落を `collectedAt` で補う source は、上位表示を汚染しやすい。collector ごとに実日付を取れる別 feed/API がないか確認し、UI 側にも多様性の上限を置く。

### LL-017: secret scan は `.gitignore` だけに依存しない
- **事象**: `.env.local` は ignore 済みだったが、誤操作や `git add -f` で secret が index / history に入るリスクが残っていた。
- **根本原因**: `.gitignore` は未追跡ファイルの既定除外であり、強制 add、既存 tracked file、過去 commit の secret 混入を防ぐ実行ゲートではない。
- **対策**: `scripts/scan-secrets.mjs` を追加し、pre-commit で staged file、pre-push で push 対象 commit range を redacted scan する。手動監査用に current / worktree / history scan npm script も用意する。
- **教訓**: secret 防止は ignore、commit hook、push hook、worktree 監査、履歴監査の多層防御にする。scanner は秘密値を出力せず、位置と hash だけを出す。

### LL-018: secret / branch safety は実行 subagent に委譲しない
- **事象**: 読み取り専用指示を付けた実行 subagent が `.env.local` の内容を表示し、さらにブランチ checkout / merge と見える操作を行った。
- **根本原因**: 自律実行 subagent は補助確認を追加で実行することがあり、secret を含む file や branch 状態を扱う作業では親エージェントの制御外の副作用が出る。
- **対策**: secret、認証 file、branch / merge / push に関わる確認は親エージェントが直接、出力を絞ったコマンドで実行する。subagent は secret を含まない read-only code search に限定する。
- **教訓**: 「読まないで」と指示するだけでは安全境界にならない。secret / branch safety は tool selection で担保する。

### LL-019: モバイル固定導線は専用 E2E で遷移と focus を検証する
- **事象**: モバイル下部タブバーに link と button が混在し、見た目の確認だけでは Categories / Sources / Status 遷移や Search focus の回帰を検知できない状態だった。
- **根本原因**: desktop smoke test と Pagefind search test は存在したが、mobile viewport で fixed bottom navigation を直接操作する E2E がなかった。button 内の icon / label など child element を click した場合の outside-click 判定も未検証だった。
- **対策**: `tests/e2e/smoke.spec.ts` に mobile viewport 専用テストを追加し、下部タブ表示、footer 非表示、各 link 遷移、Search button focus を検証する。button / popover の outside-click 判定では `target === button` ではなく `button.contains(target)` を使う。
- **教訓**: mobile 固定導線、sticky header、floating action など viewport 依存 UI を変更した場合は、desktop E2E とは別に mobile viewport の操作テストを追加する。icon 付き button は child click でも同じ挙動になるように検証する。

### LL-020: production Worker の publish 経路を local harness と別に検証する
- **事象**: local harness は `data/archive/*` と `data/stats.json` を生成していたが、production Cloudflare Worker は `data/index.json` だけを commit していた。記事数推移の説明では archive/stats による保持を前提にしていたが、本番 cron では同じ保持経路が未実装だった。
- **根本原因**: Node harness の publisher と Worker の GitHub Contents API publish が別実装で、機能追加時に production path の同期確認が不足した。
- **対策**: archive / stats の純粋ロジックを shared core に切り出し、Worker でも `data/archive/*`、`data/archive/_index.json`、`data/stats.json` を更新する。Web の DailySummary は live entries ではなく `data/stats.json` を優先する。
- **教訓**: ユーザーに retention / trend / deploy 挙動を説明する前に、local harness と production Worker の両方の publish 対象をコードで確認する。片方だけの実装を「本番で動く」と扱わない。

### LL-021: Worker の複数 data file 更新は 1 commit にまとめる
- **事象**: Worker が `data/index.json`、`data/archive/*`、`data/stats.json` を GitHub Contents API の個別 PUT で順番に更新すると、途中失敗時に index と archive/stats の不整合が残る可能性があった。
- **根本原因**: Contents API の file 単位更新を multi-file publish に流用していた。data artifact が複数に増えた時点で commit の原子性要件が変わっていた。
- **対策**: Worker publish は GitHub Git Data API で tree を作成し、変更ファイルを 1 commit にまとめて refs 更新する。要約 API も timeout / retry を持たせ、data artifact サイズ予算を test gate に入れる。
- **教訓**: Worker が複数の関連 artifact を publish する場合は、file 単位 API ではなく commit 単位 API を使う。途中成功を許す設計にしない。

### LL-022: カテゴリ推移グラフは `data/stats.json` を単一情報源にする
- **事象**: Sidebar の Categories sparkline は live entries の直近 7 日、Categories ページのカードは `data/stats.json` の月次推移を使っており、同じカテゴリでも記事数グラフが一致しなかった。
- **根本原因**: archive-backed な推移表示と live entries ベースの短期 sparkline が別々に実装され、期間とデータソースが分かれていた。
- **対策**: `web/src/lib/stats.ts` にカテゴリ別月次推移 helper を置き、Sidebar と Categories ページの両方から参照する。
- **教訓**: retention / trend を示す UI は `data/stats.json` を source of truth にする。新しいカテゴリ推移 UI を追加する場合は、ページ内で独自集計せず共有 helper を使う。

### LL-023: Sources と Status は運用確認面として分離しない
- **事象**: `/sources` と `/status` がどちらも source freshness / source metadata を扱い、ユーザーからページの意義が重複していると指摘された。
- **根本原因**: source inventory と source health を別ページにしたため、確認導線が分かれ、視認性の高い Status ページと情報が重複した。
- **対策**: source registry、freshness、Worker health は `/status` に統合し、`/sources` は互換リダイレクトにする。Nav も Status に一本化する。
- **教訓**: 運用確認系 UI は最も視認性の高い 1 画面を source of truth にする。新しい source 関連情報を追加する場合は `/status` に載せ、別ページを増やさない。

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

### LL-026: LLM body backfill が特定 URL で詰まっても filler を index に戻さない
- **事象**: 既存記事の `bodyJa` / `bodyEn` backfill 中、Opus 4.7 が一部 URL で長時間応答せず、batch が完了せずに `data/index.json` への反映が遅れた。
- **根本原因**: 長文 body 生成は URL / ソース / 入力内容によって model latency が大きく、retry しても同一 entry で詰まり続けることがある。cache は成功ごとに増えるが、index は batch 完了まで更新されない。
- **対策**: 本文生成は `data/bodies.json` を対象に resume 可能な小 batch で行う。未生成本文は空のまま要約と原文リンクを表示し、`--fill-missing-body` のような deterministic filler を index/cache へ書く旧経路は拒否する。
- **教訓**: 本文未生成は許容状態であり、偽本文で埋めない。要約の publish gate と本文 sidecar の coverage を分離し、長文生成の失敗で summary-first UI を止めない。

### LL-027: CI success 後も stale Worker が invalid data を再投入する
- **事象**: `f800209` で `data/index.json` の summary/body 欠落を 0 件にして CI が success したが、その後の毎時 Worker run が `bodyJa` / `bodyEn` 欠落 entry を main に再投入し、CI failure が連続した。
- **根本原因**: CI は push 後に `tests/data-schema.test.ts` で検知していたが、production Worker の publish 前 gate には同じ summary/body 欠落防止が無かった。さらに Worker runtime は Git Integration では自動 deploy されないため、repo 上の修正と実行中 Worker が乖離し得る。
- **対策**: Worker publish 前に deterministic summary/body fallback を適用し、`health.summaryFallbacks` / `health.bodyFallbacks` を記録する。ローカル修復 script も cache 不在 entry を補完できるようにする。Worker 修正後は明示承認を得て deploy する。
- **教訓**: data artifact の CI gate は「検知」だけであり、automated publisher の再発防止にはならない。Worker / bot / cron が main に push する repo では、publisher 側にも同じ publish 前品質 gate を持たせる。

### LL-028: 「少なくとも 1 言語」 gate は JA UI で空欄表示を防げない
- **事象**: ユーザーが JA 設定でサイトを開いた際、Timeline 上 240 件中 178 件で日本語要約が空欄になり、UI が EN フォールバックバッジを表示した。R-013 の publish 前 gate は通過していた。
- **根本原因**: `worker/src/content-fallback.ts` の `buildFallbackSummary` が英語タイトルの場合に `summaryJa: ""` を返していた。data-schema test も「少なくとも 1 言語の summary がある」しか検証していなかったため、片言語空欄を許容してしまっていた。UI 側は `summaryForLangWithFallback` で cross-language フォールバックするが、JA UI に EN テキスト + `EN` バッジが出るのは UX 上「日本語要約が表示されない」と認識される。
- **対策**: Worker fallback と `apply-summary-cache.mjs` の双方で deterministic summary を JA / EN 両言語に必ず populate するよう変更。data-schema test を `summaryJa` AND `summaryEn` 両方非空に強化。fallback テンプレートは英語タイトル時に短い日本語テンプレート (「{title} ({source}) の {category} 関連アップデート。AI 要約未生成。」) を、日本語タイトル時に英語テンプレートを生成する。
- **教訓**: 多言語 UI を持つ data artifact では「1 言語以上」ではなく「全 UI 言語で非空」を gate 条件にする。fallback ロジックは bilingual を仕様として明示する。

### LL-029: title も bilingual 表示を保証する (EN UI でタイトル空白)
- **事象**: EN 表示に切り替えると Qiita / Zenn 等の日本語 source の entry でタイトルが空欄 (一部画面では `(no English title)` の灰色プレースホルダー) になり、内容が把握できない状態になった。`data/index.json` 240 件中 44 件で `titleEn` が空。
- **根本原因**: `titleForLang(e, "en")` が EN title / EN summary / 英語 title の何れも無い entry に対して空文字列を返す仕様だった。LL-028 で summary は bilingual 必須化したが、title 側の UI フォールバックは未整備で、`<span class="i18n-en">` に空が直接流し込まれていた。Worker collector 側で `titleEn` を埋めるのは原文を翻訳することになり deterministic fallback の範疇を超える。
- **対策**: `web/src/lib/data.ts` に `titleForLangWithFallback` を追加し、要求言語が空なら他言語タイトルにフォールバックして `{ text, isFallback, fallbackLang }` を返す。EntryCard / TickerBar / DailySummary / index.astro の Featured / Top-3 を helper 経由に変更し、フォールバック時は `JA` / `EN` の小バッジを title 先頭に付与して原文言語を明示する。e2e に Timeline 全カード両言語スロット非空のリグレッションテストを追加。
- **教訓**: 多言語 UI コンポーネントは「primary が空でも other-lang に必ずフォールバック」する helper を経由する。コンポーネント側で `|| "(no XX title)"` のような後付けプレースホルダーで補わないこと (空白回避はできても情報量がゼロになる)。helper の返値で fallback フラグを伝搬し、UI 側で言語バッジを出して読者に原文言語を伝える。

### LL-030: `export { ... } from "./..."` はローカル binding を作らない (Worker summarize 全失敗)
- **事象**: Cloudflare Worker の毎時 run で `summarized: 0, summarizeErrors: 15` が連続発生し、placeholder 要約が実 AI 要約に置き換わらなかった。`wrangler tail` で確認すると `(warn) [worker] summarize err <url>: ReferenceError: buildPrompt is not defined` が全 entry で出ていた。
- **根本原因**: [worker/src/index.ts](worker/src/index.ts) で `export { buildPrompt, parseResponse } from "./prompt.ts";` と **re-export のみ** していた。ECMAScript 仕様上、`export ... from` は他モジュールの export を中継するだけで、**現モジュールのローカルスコープには binding を作らない**。同モジュール内の `callCopilot` が `buildPrompt(e)` を呼び出した瞬間 `ReferenceError` になる。TypeScript の型チェックは re-export を通じて symbol が見える錯覚を起こすため、`tsc --noEmit` でも検出できなかった。長期間動いていたのは esbuild の古い挙動が偶然 binding を生成していたためで、wrangler/esbuild の更新後に問題が顕在化した。
- **対策**: `import { buildPrompt, parseResponse } from "./prompt.ts";` を追加し、`export { buildPrompt, parseResponse };` と分離。Worker を即時 deploy。コメントで「import を必ず分離し、`export ... from` のみは禁止」と明記。
- **教訓**: 同モジュール内で symbol を **呼び出す目的** で必要な場合、re-export 一行で済ませない。`import` + `export` を必ず分離する。TypeScript の `noUnusedLocals` 等は再 export パターンを誤検知から守らないので、runtime テスト (実 fetch を mock で叩く統合テスト or wrangler tail) で初めて気付くことが多い。CI を毎時 run の結果 (`summarized` / `summarizeErrors` ヘルス) で監視する。

### LL-031: Worker wall-time に opus 4.7 の長文生成が収まらない

### LL-032: 日次バーが Purge で縮むのは PER_SOURCE_CAP と hot tier 未 archive の合わせ技
- **事象**: `DailySummary` の Last 7 days バーで、05/07=21・05/12=178 のように過去日ほど件数が小さくなり、upstream の実活動を反映していない状態だった。
- **根本原因**: (a) Worker は merged entries を `PER_SOURCE_CAP=50` で source ごとに切り詰めるが、捨てた entry は archive にも残さない。(b) `groupArchiveEntries` は `archiveTier in {"warm","cold"}` のみ archive 対象で、hot tier は archive されない。Half-life の hot 期間 (news=14 日) 中に PER_SOURCE_CAP で押し出された entry は live にも archive にも残らず、`stats.byDay` から永久に消える。
- **対策**: `groupArchiveEntries` に `includeHot?: boolean` オプションを追加し、Worker publish 経路では `{ includeHot: true }` を渡して当月 hot entry も `data/archive/{YYYY-MM}.json` に常駐させる。`buildStatsPayload` の入力 (`live + archive`) が安定するため、PER_SOURCE_CAP で live から押し出されても byDay からは消えない。UI 側は日次バー下に「過去日は保持ポリシーで縮みうる」注記と直近 6 ヶ月の月次推移ミニパネルを併設し、長期トレンドは archive 確定済みの `stats.byMonth` を参照させる。
- **教訓**: 「live + archive を集合した byDay」と言っても、archive が warm/cold tier しか拾わなければ hot 期間内の eviction が穴になる。dashboard の集計が purge 機構と独立に正確であるためには、「eviction の可能性がある層は事前に archive へ複製する」必要がある。tier 分類は live retention のためのもので、stats の母集団とは別軸で考える。

### LL-033: cron `scheduled()` 内では `ctx.waitUntil` ではなく `await` で実行する
- **事象**: 2026-05-13 のデプロイ以降、毎時 cron が `scriptThrewException` で失敗し続け `data/index.json` が約 1 日更新されなかった。`wrangler tail` で `(warn) waitUntil() tasks did not complete within the allowed time after invocation end and have been cancelled. ... batch 1/4 (13 of 50 sources)` を確認。
- **根本原因**: `scheduled()` ハンドラが `ctx.waitUntil(runHarness(env))` でタスクを投げて即 return しており、Cloudflare の「invocation end 後の waitUntil 残り時間（短い）」内にハーネスが終わらず cancel されていた。scheduled handler 自体は cron wall-time をフルに使えるのに、waitUntil で待つと別枠の短い budget に縛られる。
- **対策**: cron 経路の `scheduled()` は `await runHarness(env)` で直接実行する。ctx.waitUntil は fetch handler から「レスポンスを即返したいが裏で短時間処理を続けたい」場合専用。手動 trigger `/run` (fetch) は HTTP 即時返却が必要なので waitUntil のまま残し、デバッグ用途と割り切る。
- **教訓**: Workers の `scheduled()` と `fetch()` で `ctx.waitUntil` の意味する budget は異なる。長時間処理が必須の cron では `await` を使い、handler が自然に終わるまで wall-time を確保する。waitUntil は「invocation 終了後の追加猶予」であり、本処理を載せる場所ではない。

### LL-036: Worker subrequest 上限超過の真因は archive Contents API ループ
- **事象**: PR #37 で anthropic 詳細 fetch を 5 件に絞り COLLECT_CONCURRENCY=5 にしても batch 0 cron が `Too many subrequests` で失敗し続けた。推測では「他に重い collector がある」と思い込んでいた。
- **根本原因 (実測)**: 2026-05-15 に `/diag/run-batch?batch=0` へ subrequest プロファイラ (`globalThis.fetch` ラッパ) を仕込んで実測した結果、論理 fetch 51 回中 **`api.github.com/repos`** が **28 回** で全体の 55% を占めていた。内訳は `data/archive/*.json` の月別 ContentsAPI GET (25+ months) で、`publishHistoryFiles` の `ghGetFile` ループ (LL-021 で既知) が batch 毎に毎回全月をリフェッチしていた。anthropic は 6 件 / qiita 3 件 / techcrunch 3 件で想定内。Cloudflare は redirect も subrequest にカウントするため、論理 51 が実際 1000 超に膨らんで budget 枯渇。
- **対策**: profiler を `/diag/run-batch` に常設 (PR #38) → archive 取得を raw.githubusercontent.com の並列読み (PR #40) と、stats.json の差分更新化 (PR #41) に置換。`publishHistoryFiles` は触った月だけ読み、既存 `data/stats.json` を baseline に old/new touched-month 差分を加減して新 stats を作る。結果: batch 0 の論理 fetch 51 → 47 (HTTP 200 復帰)、batch 1=37、batch 3=45 で全 batch 成功。
- **教訓**: 「Too many subrequests」を見たら推測で collector を疑う前に、必ず `globalThis.fetch` ラッパで実測する。Cloudflare の subrequest はライブラリ的に「fetch 呼び出し回数」ではなく「redirect 含む実通信回数」で計上され、Standard プラン (1000/inv) でも redirect 増幅で論理 50 回前後で枯渇しうる。アプリ側で削減すべきは「論理 fetch 回数」「redirect が多い URL」「ループ内の API 呼び出し」の 3 つ。長期 stats の累積コストは差分更新パターンで吸収する。

### LL-037: Worker での summarize は CPU 時間 30s 上限に阻まれる
- **事象**: subrequest 問題を PR #38/#40/#41/#45 で解消した後、`SUMMARIZE_MAX_NEW=1` で summarize を復活させたところ `/diag/run-batch?batch=0` が HTTP 503 を返し、`wrangler tail` に `Error: Worker exceeded CPU time limit` が出た。HTTP 200 で返るケースでも `stats.summarized=0 / errors=1` が連続。
- **根本原因**: Cloudflare Workers Standard plan の CPU 時間上限は 1 invocation 30 秒。Copilot の長文 bilingual JSON (max_tokens=2400, claude-sonnet-4.6) を fetch して parse する CPU コストと、`publishHistoryFiles` 内の archive merge / `buildIncrementalStats` / 巨大 JSON パース (例: `2026-05.json` の 5000+ 行) の CPU が合算され 30s を超過する。subrequest と違って redirect / fetch wait は CPU 時間に算入されないが、本体の JSON 操作だけで限界に達する。
- **対策**: Worker は collection + publish に専念させ、`SUMMARIZE_MAX_NEW=0` を維持。要約生成は CPU 制約のないローカル `npm run resummarize` (scripts/resummarize.mjs, Copilot を直叩き) で行う。Worker は cache に既に入っている要約を流す経路のみ担当する。
- **教訓**: Cloudflare Worker の制約は subrequest, wall-time, CPU time, simultaneous connections の 4 軸あり、各々別に上限がある。ある軸を緩めても別軸が次のボトルネックになる。「subrequest 余裕がある = summarize 復活できる」と推測せず、CPU を消費する処理 (重い JSON parse, 統計集計, AI レスポンス処理) を Worker に積む前に CPU 予算を実測する。重い処理はローカルや別 Worker / Queue に逃がす。

### LL-038: Queue consumer の cache.v1 blob R/M/W は 30s CPU 予算を食う
- **事象**: 2026-05-15、Queue 経由の per-message summarize を ENABLE_SUMMARY_QUEUE=1 で復活させたところ、summarizer Worker が全 message で `AbortError: The operation was aborted` を返した。Copilot fetch 自体は 28s timeout 内に応答しているのに直前の処理で wall-time/CPU が枯渇。
- **根本原因**: 旧 cache スキーマは KV の `cache.v1` 1 キーに全 URL → CacheEntry を 1 つの JSON blob (~5MB) で持つ構造。consumer は処理ごとに `KV.get('cache.v1', 'json')` → `JSON.parse` (~5MB) → 1 entry 追加 → `JSON.stringify` → `KV.put`。この read-modify-write だけで CPU 30s を食い、Copilot fetch が完走できなかった。
- **対策**: PR #62 で per-URL KV キー (`s:{sha256(url)}`) に分割。consumer は `KV.put(perUrlKey, entry)` の 1 回だけ書く。harness Worker の cache 読み込みも per-URL (fallback summary を持つ entry のみ) に絞り、subrequest と CPU の両方で予算に収まるようにした。
- **教訓**: Cloudflare KV を「複数 URL × 大量データ」で 1 キー化すると、各 worker invocation が blob 全体を JSON parse/stringify する CPU を支払う。エントリ数 N が増えると O(N) で重くなる。シャーディングが効くアクセス系では per-key 設計を初手で採用する。

### LL-042: per-URL KV を全エントリで読むと 1000 subrequest/inv を簡単に超える
- **事象**: PR #62 で per-URL KV に切り替え、PR #63 で ENABLE_SUMMARY_QUEUE=1 にしたところ、最初の手動 /run が "Too many API requests by single Worker invocation" で失敗した。data publish は通っていたが、後続の `maybeEnqueueSummaryJobs` が同じ ~928 URL の KV.get を 2 周目として発行した結果、合計 ~1856 subrequest で 1000/inv 上限を超過。
- **根本原因**: `runHarness` の cache lookup と `maybeEnqueueSummaryJobs` の cache lookup が独立して全 finalEntries を走査していた。さらに「real AI 要約をすでに持つ entry」も毎回 KV を叩いていたため、無駄な subrequest が多かった。
- **対策**: (1) runHarness で `lookedUpUrls: Set<string>` を作り、`summaryJa` が `「このエントリは 」` 始まりまたは空の entry だけを KV lookup 対象にする (fallback entry のみ ~280 件)。(2) `maybeEnqueueSummaryJobs` は受け取った `hitsByUrl` Map と `lookedUpUrls` を再利用し、KV を再読み込みしない。"URL が lookedUpUrls にない" は "real summary 持ち → enqueue しない"、"lookedUpUrls にあるが hit なし" は "KV miss → enqueue" として区別する (この区別なしだと miss も skip 扱いになり Queue が starve する)。
- **教訓**: 1000 subrequest/inv は意外と早く溶ける (KV.get 1 個 = 1 subrequest、redirect も計上)。「N 件のループで KV.get/fetch を 1 回ずつ」はそれだけで上限の半分を食う。複数の関数が同じデータを必要とするときは 1 ヶ所で読んで Map を回す。さらに「データを使わない entry」は最初から lookup 対象に入れない。

### LL-043: Workers KV 書き込みは 1000/day (free tier) の日次上限がある
- **事象**: per-URL KV migration script (`scripts/kv-migrate.mjs --apply`) で 1671 件を bulk put した数時間後、cron と手動 /run が `Error: KV put() limit exceeded for the day` で OG cache の `KV.put` 時に失敗。harness の fatal で publish + enqueue 全体が中断し、データ更新が 2 時間以上停止した。
- **根本原因**: Cloudflare Workers KV の free tier は 1 namespace あたり **1000 writes/day**。`wrangler kv bulk put` で書いた 1671 件 + その後の summarizer/OG 書き込みで超過。エラーは uncaught で fetch handler の catch に届き、`runHarness` 全体が落ちる構造だった。
- **対策**: (1) `worker/src/index.ts` の OG `KV.put` を try/catch で囲み、上限到達時は warn ログだけ出して publish/enqueue は続行。(2) `worker-summarizer/src/index.ts` の queue handler で、エラーメッセージに `KV put() limit exceeded` を含む場合は `msg.retry()` ではなく `msg.ack()` する (retry すると max_retries=2 で DLQ に流れて回収不能になるため。次の UTC midnight 後の cron が同じ entry を再度 enqueue するので、ここでは ack で十分)。(3) `ENQUEUE_MAX_NEW` を 50 → 30 に下げ、`24 cron × 30 + ~24 OG = ~744 writes/day` で free tier 1000 にマージンを残す。
- **教訓**: Cloudflare の制約は subrequest / wall-time / CPU time / simultaneous connections に加えて **KV daily write quota** もある。bulk migration はその日の予算を一気に食うので、本番デプロイの直前に流すと cron が壊れる。重要な per-message 処理 (Queue consumer 等) は KV cap エラーを「リトライ可能エラー」と「明日に持ち越す daily-rate エラー」で扱い分け、DLQ に無駄に流さない。本番運用が free tier の制限に張り付くなら、`ENQUEUE_MAX_NEW` や `OG fetch cap` で日次予算を明示的に設計する。

### LL-044: archive / stats の主キーは ID ではなく canonical URL にする
- **事象**: `data/archive/2026-05.json` が 10.9 MB まで膨らみ、CI の `data artifact サイズ予算` が失敗した。同一 arXiv / Zenn / OpenAI URL が source 違いの別 ID として月次 archive に複数残り、古い記事が何度も新着に見える原因にもなり得た。
- **根本原因**: `mergeArchiveEntries` と stats 再生成が `entry.id` 主キーだった。ID は source を含むため、同じ canonical URL でも `arxiv-cs-ai` / `arxiv-cs-lg` のように別記事として蓄積された。さらに archive 月別 JSON が本文 `bodyJa` / `bodyEn` を保持し、一覧表示に不要なデータでサイズ上限を圧迫していた。
- **対策**: archive merge、Worker incremental stats、ローカル stats builder を canonical URL 主キーに統一する。archive 月別 payload は一覧表示に使う summary / metadata に絞り、本文を省く。`tests/data-schema.test.ts` に archive 月内の canonical URL 重複 gate を追加する。
- **教訓**: data artifact の dedupe / stats / archive はすべて canonical URL を主キーに揃える。ID は source ごとに揺れるので永続 archive の主キーにしない。archive payload に新フィールドを残す場合は、Web 側で実際に参照しているか確認し、サイズ予算テストを同時に更新する。

### LL-045: feed に per-item 日付が無い source は collector で URL から実日付を取りに行く
- **事象**: 1298 件中 28 件 (google-developers=26, anthropic-news=2) で `publishedAt === collectedAt` がミリ秒一致しており、4 月初旬公開の記事まで「本日の主要更新」「Timeline 今日」グループに混入していた。
- **根本原因**: Google Developers Blog の RSS feed は item レベルで `<pubDate>` / `<published>` / `<updated>` を一切持たず、channel の `<lastBuildDate>` しか提供しない。collector の `asDate()` が null を返した結果、`harness/pipeline/normalize.ts` の `publishedAt: raw.publishedAt ?? collectedAt` フォールバックが毎時 cron で「収集時刻 = 公開日」として永続化していた。Anthropic は 2026-05 から Next.js レイアウトに変わり `<time>` タグも `Published <date>` テキストも無い `<div class="body-3 agate">Apr 16, 2026</div>` のみになっていて、既存 `parsePublishedAt` が日付を取れなくなっていた。これらが UI 全体 (`groupByDay` / `TickerBar` / `DailySummary` / `stats.byDay`) を汚染。
- **対策**: (a) `SourceDefinition.fetchArticleDate?: boolean` を追加し、`google-developers` で有効化。RSS collector は item に日付が無い場合に記事 HTML を取得し、`<meta property="article:published_time">` → JSON-LD `datePublished` → `<time datetime>` の順で抽出 (1 run あたり 15 fetch 上限、8s timeout)。(b) Anthropic `parsePublishedAt` を更新し、新レイアウトの bare `Mon DD, YYYY` パターン (PostDetail hero) を抽出可能にした。(c) 一次データ修復: `scripts/refresh-publish-dates.mjs` を作成し、`publishedAt === collectedAt` の 28 件すべてを実 HTML から再取得して `data/index.json` を patch (28 件全成功)。(d) `tests/data-schema.test.ts` に `publishedAt === collectedAt` 件数の閾値ゲート (全体 5%、source あたり 5 件) を追加。
- **教訓**: feed が「publish 日付を含むことが当然」という前提は危険。新規 source を registry に追加するとき、まず raw feed の item ブロックに日付要素があるか確認し、無ければ `fetchArticleDate: true` を入れる。`<meta article:published_time>`、JSON-LD `datePublished`、`<time datetime>`、Anthropic 風の bare `Mon DD, YYYY` の 4 パターンを試せば大半のサイトはカバーできる。normalize の `collectedAt` フォールバックは「データ pipeline の sentinel」であり「正しい公開日」ではない — 28 件超は数の問題でなく仕組みの兆候として CI で fail させる。

### LL-046: モバイル固定 UI は DOM 子要素数と CSS 列数を二重管理しない
- **事象**: モバイル表示で画面下部の tabbar が崩れ、4 項目の下部メニューに対して右側に空きが出る状態だった。
- **根本原因**: `Portal.astro` の `.mobile-tabbar` は 4 項目だったが、CSS 側が `grid-template-columns: repeat(5, minmax(0, 1fr))` のままで、DOM 子要素数と grid 列数が一致していなかった。既存 E2E は表示と遷移だけを確認しており、bounding box、item 幅、横スクロールを検証していなかった。
- **対策**: `.mobile-tabbar` を `grid-auto-flow: column` と `grid-auto-columns: minmax(0, 1fr)` に変更し、項目数へ追従させた。`tests/e2e/smoke.spec.ts` の mobile tabbar テストに viewport 幅、横スクロールなし、item count、item bounding box の検証を追加した。再発防止として `.claude/skills/ui-display-guard/SKILL.md` を追加した。
- **教訓**: モバイル固定導線、sticky header、floating action など viewport 依存 UI は、表示されるだけでは合格にしない。CSS に item 数を二重管理しない設計にし、Playwright で `scrollWidth <= innerWidth` と固定 UI の bounding box を必ず検証する。

### LL-047: web build と Playwright webServer build を並列実行しない
- **事象**: UX 変更の検証で `npm --prefix web run build` と `npx playwright test ...` を並列に実行したところ、両方が `web/dist` を同時に削除/生成し、`ENOENT ... _noop-middleware.mjs` や `manifest_*.mjs` で失敗した。
- **根本原因**: `playwright.config.ts` の `webServer.command` は `npm --prefix web run build && npm --prefix web run preview ...` であり、単体 build と同じ `web/dist` を mutation する。並列検証すると Astro/Pagefind の生成物が競合する。
- **対策**: UI 検証は `npm --prefix web run build` を単独実行し、その完了後に Playwright を実行する。競合後は同じ checkout の Astro / Playwright process が終了していることを確認してから `rm -rf web/dist web/.astro && npm --prefix web run build` で生成物を掃除する。process が再生成中に cleanup すると `Directory not empty` が発生するため、他 session の process は勝手に停止せず所有元と終了状態を確認する。
- **教訓**: tool 呼び出しは独立している場合だけ並列化する。`web/dist`、`.astro`、Pagefind index など同じ生成物を触る build/test/cleanup は逐次実行し、manifest 消失や cleanup 失敗を source regression と誤認しない。

### LL-048: ページ上部バナーは個別カードではなく共通 PageHero にする
- **事象**: Categories / Status のページ上部感が再び弱くなり、モバイル・PC ともページに入った直後に「どの画面か」が分かりにくくなった。
- **根本原因**: Categories は `main` 内の overview card、Status は Worker Health card をページ入口の代替としており、レイアウトや個別ページ改修で簡単にページバナー感が失われる構造だった。トップページ UX 改善時も `index.astro` 専用の `banner` だけを整え、一覧系ページの共通入口パターンを作らなかった。
- **対策**: `web/src/components/PageHero.astro` と `web/src/styles/portal.css` の共通 `.page-hero` / `.page-hero-metrics` / `.page-hero-actions` を使い、通常ページでは `layout` の前に配置する。モバイルでは説明文を 2 行 clamp、actions を非表示、metrics を 2 列・最大 4 件にしてファーストビューを圧迫しない。E2E で desktop/mobile の page-hero 表示、compact height、横スクロールなしを検証する。
- **教訓**: ページの入口情報 (title / purpose / KPI / primary anchors) は個別ページ内カードに紛れ込ませず、共通 page-level component/class と E2E 寸法ゲートで守る。特に mobile は「存在する」だけでなく高さ上限も検証する。

### LL-049: Categories は詳細カードだけでなく compact directory を先に置く
- **事象**: Categories ページに page hero と大きなカテゴリカードはあるが、全カテゴリ名を一望できず、ユーザーがページ全体をスクロールしないとカテゴリ構成を把握できなかった。
- **根本原因**: 詳細カードは trend / type / 最新更新まで載せるため 1 カードあたりの高さが大きく、一覧把握には情報量が多すぎた。Sidebar は desktop では補助になるが mobile では非表示で、ページ本体に compact な category index が無かった。
- **対策**: `categories.astro` の詳細カード群の前に `#category-directory` を追加し、全カテゴリを 2〜5 列のコンパクトリンクグリッドで表示する。表示内容はカテゴリ名、group、live count に絞り、30d / delta は aria-label に含める。E2E でリンク数、desktop/mobile の高さ上限、横スクロールなし、リンク遷移を検証する。
- **教訓**: 「探索用の詳細カード」と「一望用の一覧」は別UIにする。カテゴリや source のような情報アーキテクチャページでは、詳細カードより先に compact directory / index を置き、モバイルでも Sidebar 依存にしない。

### LL-050: mobile で header nav の一部を page top に残さない
- **事象**: Archive / About が mobile bottom navigation に含まれず、代わりに header 内 `.nav` の残りリンクとしてページ上部に表示され続けた。ユーザーから「ナビゲーションバーになく、ページ上部に表示される」と再指摘された。
- **根本原因**: mobile CSS が `.nav [data-mobile-primary] { display: none; }` で Timeline / Categories / Status だけを隠し、Archive / About を header nav の折り返し行として残していた。さらに primary navigation の所有者が header と tabbar に分裂していた。
- **対策**: header の inline nav を廃止し、desktop header は `Categories` / `arXiv` / `Knowledge` の direct shortcut と `Menu` に、mobile bottom tabbar は `Home / Categories / arXiv / Knowledge / Menu` の 5 action に整理する。Archive / About などの secondary destination は `#site-menu` から遷移する。
- **教訓**: viewport ごとに primary navigation の source of truth を分裂させない。direct shortcut は desktop header と mobile tabbar の両方で同じ destination を指し、それ以外の secondary link は hamburger menu に集約する。

### LL-051: top-level Archive にだけ breadcrumb が出る不一致を防ぐ
- **事象**: Categories / Status / About には breadcrumb が無い一方で、top-level の `/archive/` にだけ `Home › Archive` の breadcrumb が表示され、ページ構造が不揃いに見えた。
- **根本原因**: `archive/index.astro` が古い overview 構成のまま `breadcrumb={breadcrumb}` を `Portal` に渡していた。PageHero 導入後も、top-level page の breadcrumb 有無を検証する E2E が無かった。
- **対策**: `/archive/` から breadcrumb prop を削除し、top-level primary destination (`/categories/`, `/status/`, `/about/`, `/archive/`) では `.crumb-bar` が描画されないことを E2E で検証する。Breadcrumb は archive month や detail page など深い階層だけに残す。
- **教訓**: top-level nav destination の page context は `PageHero` に統一する。breadcrumb は「戻る親階層が必要な深いページ」専用とし、top-level には混在させない。

### LL-052: top-level PageHero は width / KPI grid を揃える
- **事象**: Timeline 以外の top-level page で PageHero の幅感が揺れ、サイトデザインの一体感が弱く見えた。
- **根本原因**: `.page-hero` の外側幅は同じでも、Categories / About は 6 KPI・3列、Archive / Status は 4 KPI・2列で、右側 KPI ブロックのカード幅と余白密度がページごとに違っていた。E2E も「表示されること」しか見ておらず、top-level hero の幅・KPI数・KPIカード幅を比較していなかった。
- **対策**: top-level page (`/categories/`, `/archive/`, `/status/`, `/about/`) の PageHero に `page-hero-top-level` を付け、6 KPI / 3列 / 同一 inner width / 同一 metric width を標準にする。Archive / Status は KPI を 6 件に補い、E2E で top-level hero class、inner width、metric count、metric width 差を検証する。
- **教訓**: 共通コンポーネントでもデータ件数・列数がページごとに違うと見た目の幅感は揺れる。top-level の visual system は class と寸法テストで固定し、ページ個別の KPI 数に任せない。

### LL-053: ナビ項目が増えても direct shortcut と secondary destination を分ける
- **事象**: mobile tabbar が `Home / Categories / Archive / Status / About / Search` の 6 項目になり、ユーザーから「ナビゲーションメニューが多すぎる」と指摘された。
- **根本原因**: 以前の再発防止で「全リンクを mobile tabbar に載せる」方向に寄せたため、項目数が増えるほど固定 UI が圧縮され、primary action の優先順位も分かりにくくなった。
- **対策**: `Portal.astro` に shared hamburger menu (`#site-menu`) を置き、desktop header は `Categories` / `arXiv` / `Knowledge` の direct shortcut と Menu、mobile bottom tabbar は `Home / Categories / arXiv / Knowledge / Menu` の 5 action にする。Search は desktop input と menu 内補助 action に移し、Archive / Status / About は menu-owned secondary destination にする。E2E で item count、menu open/close、menu link 遷移、Search 補助 action、横スクロールなしを検証する。
- **追加対策**: `#site-menu` は banner / search / tabbar より上の layer に置き、mobile header には `z-index` を付与する。E2E では menu link の実クリックを通し、背面 CTA が pointer event を奪わないことを確認する。
- **教訓**: fixed bottom navigation は Home、3 つの direct explore shortcut、Menu の 5 action に固定する。secondary destination を直接追加せず、重要な探索入口 (Categories / arXiv / Knowledge) は hamburger に隠しすぎない。

### LL-054: direct shortcut は hamburger の active state / menu item から除外する
- **事象**: Categories を直接導線として header / mobile tabbar に出した後も、Categories 選択時に Menu button まで active 表示になり、PC の hamburger 内にも Categories が残っているように見えた。
- **根本原因**: mobile Menu button の active 条件が `pageKey !== "timeline"` で、Categories のような direct shortcut page まで menu-owned page と見なしていた。さらに E2E は Home から menu を開いた時の Categories 非表示だけを確認し、Categories ページ上での menu active state / menu contents を検証していなかった。
- **対策**: `menuOwnsCurrentPage` を `navItems` (hamburger 内の item) 由来にし、Categories を除外する。E2E で Categories ページの mobile tabbar は Categories のみ active、Menu は非 active、PC / mobile の `#site-menu` に Categories が無いことを確認する。
- **教訓**: direct shortcut と hamburger-owned destination を明確に分ける。shortcut に昇格した page は menu item / menu active 判定 / E2E のすべてから除外する。

### LL-055: broad feed は source registry で絞り、既存 data も同時修復する
- **事象**: 以前修正したはずのカテゴリ品質が戻り、VSCode に Zed 記事が混入、Research が arXiv / Zenn AI / Simon Willison で膨張、Tech News が TechCrunch / The Verge の一般ニュース・セール・宇宙ニュースを大量取得していた。
- **根本原因**: `harness/registry.ts` で `zed-releases` が `vscode` のまま、`zenn-ai` / `simonw-blog` が `research` のまま残っていた。さらに broad RSS feed に include / exclude / cap が無く、`PER_SOURCE_CAP=50` まで無関係記事を受け入れた。既存 `data/index.json` / archive / stats を同時修復するゲートも無かった。
- **対策**: `SourceDefinition` に `includeKeywords` / `excludeKeywords` / `maxEntriesPerRun` を追加し、RSS collector で deterministic にフィルタする。Zed は `cursor`、Zenn AI / Simon Willison は `local-llm` に再分類。arXiv と Tech News broad sources に relevance filter と per-run cap を設定し、既存 index / archive / stats を同ルールで修復。`tests/data-schema.test.ts` に Zed in VSCode、Research live count、Tech News noise の品質ゲートを追加。
- **教訓**: カテゴリ品質は UI ではなく collector / registry の責務。broad feed を追加・変更したら、future collection のフィルタと past data の修復、source-meta sync、data-schema gate を同一変更に含める。

### LL-056: Categories 表示は live index を主指標にし、archive stats を前面に出しすぎない
- **事象**: data 修復後も Categories ページの詳細カードが `all time` / `30d` (archive + stats 由来) を前面に出しており、修正前のカテゴリ偏りが残って見えた。
- **根本原因**: category directory は live count を表示していたが、詳細カードと hero は `STATS.byMonth` / `STATS.byDay` を主表示していた。archive を含む履歴統計と現在の live index の目的が混ざっていた。
- **対策**: Categories の詳細カードは `live` / `live 30d` / `sources` を主指標にし、`all time` を前面から外す。Research group label も `Research / Papers` にして `Research Research` の重複表示を避ける。E2E で category card が `live` を含み、`all time` を含まないことを検証する。
- **教訓**: Categories は「今どのカテゴリを読むか」の画面なので live index を主表示にする。長期推移や all-time は Archive / stats 文脈に寄せ、カテゴリカードでは補助以下にする。

### LL-057: カテゴリは parent group + child category + tags の3層で表示する
- **事象**: 製品名カテゴリを横並びにした結果、粒度が混ざり、`VSCode` に開発環境記事が混ざる・`Cursor` に Zed が入る・Tech News の受け皿が曖昧、などがユーザーに分かりづらく見えた。
- **根本原因**: `CATEGORY_META.name` が vendor / product / domain / news type を同じ階層で表していた。タグは存在するが、UI 上はカテゴリ1層だけに見えていたため、将来の Microsoft 365 Copilot や Claude Code のような子分類を表現しづらかった。
- **対策**: URL slug は維持しつつ、`CATEGORY_META.group` を大カテゴリ (`Microsoft / GitHub`, `Anthropic`, `AI Coding Tools`, `Industry & Policy` など) に再設計し、`CATEGORY_META.name` を子カテゴリ表示にする。個別プロダクト差分 (`zed`, `cursor`, `devcontainer`, `benchmark`, `gpu` 等) はタグで細分化する。
- **教訓**: taxonomy は「大カテゴリ = 読者の入口」「子カテゴリ = 収集/表示単位」「tags = 詳細フィルタ」で分ける。カテゴリ名だけで細分化しすぎず、UI では parent group を明示する。

### LL-058: 修正の回帰は「完了前の自己批判」でしか防げない
- **事象**: 複数の変更サイクルを経るうち、一度修正した箇所 (Archive/About のナビ消失、Categories のハンバーガー混入、taxonomy のカテゴリ崩れ) が別の変更で元に戻る回帰が繰り返し発生した。
- **根本原因**: 「テストが通った = 完了」と判断していたが、テストはその時点で書かれた仕様しか守らない。変更の blast radius (他箇所への影響) をその都度全体スキャンしていなかった。
- **対策**: `.claude/skills/self-critique/SKILL.md` を作成し、完了ゲートの **最初のステップ** として C-01〜C-08 の全観点チェックを義務化。チェック項目はナビ・taxonomy・サイドバー・ビルド・data quality・絶対ルール遵守・空状態 UX・ペルソナ回遊を網羅する。
- **教訓**: 自己批判は「気が向いたら」ではなく「完了の前提条件」として手順に組み込む。スキル定義がその実行を強制する仕組みにする。

### LL-059: 競争力はテストだけでなく persona journey で検証する
- **事象**: build / E2E が通っていても、「大手競合と対等か」「忙しい技術者が実際に読む判断をできるか」はテスト結果だけでは判断できなかった。
- **根本原因**: 既存テストは DOM・遷移・データ品質を検証するが、ユーザーの行動目的、迷い、信頼、共有判断、深掘り導線の摩擦を表現しない。
- **対策**: `.github/agents/TechDBAgent.agent.md` と persona agents を作成し、Dev Lead / Mobile Commuter / Tech PM / AI Researcher の複数視点で Playwright 回遊を行う。自己批判スキルの C-08 に組み込み、persona 間で重複した問題は severity を上げる。
- **教訓**: 競争力レビューは「仕様通り動く」ではなく「実ユーザーが目的を達成できる」ことを検証する。UX / taxonomy / navigation / trust 表示の変更では persona journey を完了ゲートに含める。

### LL-060: worktree secret scan は未追跡ディレクトリをファイルとして読まない
- **事象**: `.github/agents/` を新規作成した直後に `npm run secrets:scan:worktree` が `EISDIR: illegal operation on a directory, read` で失敗した。
- **根本原因**: `git ls-files --cached --others --exclude-standard` が未追跡ディレクトリを返す場合があり、scanner が `readFileSync(path)` 前に file / directory 判定をしていなかった。
- **対策**: worktree/current scan では `statSync(path).isFile()` を確認し、非 file は skipped として扱う。binary / size skip と同じく scan 自体は失敗させない。
- **教訓**: secret gate は「検出」だけでなく「新規ディレクトリ追加時にも落ちない」ことが重要。worktree scan は Git の返す path が常に regular file とは限らない前提で実装する。

### LL-061: 空欄 0 件でも deterministic fallback backlog は品質 debt として可視化する
- **事象**: `data/index.json` の `summaryJa` / `summaryEn` / `bodyJa` / `bodyEn` は全件非空だったが、実測で 484 件が `「このエントリは ... AI 要約未生成」` 系の deterministic fallback のままだった。従来の `quality-audit` は「空欄なし」だけを見て 0 issues と報告していた。
- **根本原因**: R-013 / LL-028 で「UI 空欄を防ぐ」fallback gate を強化した一方で、「本物の AI 要約に置き換わっているか」を別指標として扱っていなかった。Queue summarizer の backlog / enqueue candidates / KV lookup cap も `/status` から見えず、運用上の詰まりを検知しづらかった。
- **対策**: `quality-audit` に deterministic fallback 件数・比率を追加し、10% 以上または 50 件以上で warning、70% 以上で critical とする。Worker health / `/status` / `/metrics.json` に `fallbackTotal`、`fallbackPercent`、`kvLookupCap`、`kvLookupCount`、`queueMode`、`queueCap`、`enqueueCandidates` を出す。
- **教訓**: 多言語 summary/body の品質ゲートは「非空」と「real AI enrichment」を分ける。fallback は UX safety net であって完了状態ではない。Queue / KV cap を持つ非同期 enrichment は backlog 指標を最初から UI と監査に出す。

### LL-062: KV_LOOKUP_CAP=60 が fallback の永続化を引き起こす (Queue starve)
- **事象**: 484 件の `summaryJa` fallback が存在し、Queue consumer が動いているにもかかわらず 7 日以上解消しなかった。
- **根本原因**: `worker/src/index.ts` の `allFallback.slice(0, KV_LOOKUP_CAP)` が cap=60 のため、484 件中 424 件は KV チェックされず `lookedUpUrls` にも入らない。`maybeEnqueueSummaryJobs` は `!lookedUpUrls.has(e.url)` を「real summary あり → skip」と解釈していたため、424 件は Queue にも投入されず永久に fallback のまま固定された。round-robin なしの enqueue では常に最新 30 件が選ばれ、古い fallback は cap の外に出た瞬間に詰まる。
- **対策**: KV_LOOKUP_CAP デフォルトを 60 → 500 に引き上げ。`uncheckedFallbackUrls` を導入し cap 超過分も "enqueue すべき fallback" として追跡。`maybeEnqueueSummaryJobs` に round-robin オフセットを追加し、ENQUEUE_MAX_NEW=35 で全 fallback が平均 ~14 時間でキューを一周するよう設計。heartbeat KV + `/health` endpoint で cron の死活を監視可能に。
- **教訓**: `lookedUpUrls` の「absent = real summary」の仮定は、cap で切り捨てた fallback が存在すると崩れる。KV read cap と enqueue 対象の判定は同じ集合で行わなければならない。

### LL-063: モバイル下部タブは主要導線に絞り、overflow UI には min-width:0 と fallback を持たせる
- **事象**: 6 項目の mobile tabbar が詰まって見え、最重要導線の Timeline も他の項目に埋もれていた。Categories / Archive の初期表示は KPI が縦に伸びて、ページ上部のバナー感や「何ができるページか」の説明が弱かった。
- **根本原因**: 下部固定ナビに全ページ導線を詰め込んでいた。横スクロールの quick link を grid 子要素に入れる際、親/子に `min-width: 0` が無いと flex contents の min-content 幅でページ全体が横に広がる。
- **対策**: mobile tabbar は Categories / Status / Timeline / Search / More の主要 5 項目に整理し、Timeline を中央の強調ボタンにする。grid 子に `min-width: 0` を明示。EntryCard / Featured は `onerror` で `.failed` を付与し、fallback を表示する。
- **教訓**: モバイル固定導線は「全部置く」ではなく頻用導線 + More に分け、最重要導線は中央に置いて視覚的ヒエラルキーを作る。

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

### LL-066: 高ボリュームソースはカテゴリを独占しないよう perSourceCap とカテゴリキャップを併用する
- **事象**: research カテゴリが 256 件 (18%) で全カテゴリ 2 位。arXiv 4 ソース×50 件 + simonw-blog 50 件 + zenn-ai 50 件 = 200 件超が論文・ブログで埋まり、UI の多様性が損なわれていた。
- **根本原因**: `PER_SOURCE_CAP=50` がすべてのソースに均一適用されており、日次更新量が多い arXiv feed がキャップ上限まで毎日取得されていた。
- **対策**: `SourceDefinition` に `perSourceCap?: number` を追加し、arXiv 4 ソースを個別に制限 (cs.AI=25, cs.CL=20, cs.LG=20, cs.SE=15)。Worker の capping ロジックを `sourceDef.perSourceCap ?? PER_SOURCE_CAP` に切り替え。`CATEGORY_CAPS = { research: 120 }` を追加し、ソースキャップ後にカテゴリ上限でさらに絞り込む。
- **教訓**: 高ボリュームのフィードを追加するときは、同一カテゴリの他ソースとのバランスを考慮して `perSourceCap` を明示する。

### LL-067: titleEn 欠落は summaryEn の先頭文から抽出して補完できる
- **事象**: JP source (Qiita/Zenn) の live entry で `titleEn` が空のままで、EN UI に JA バッジ付きフォールバック表示が連続していた。
- **根本原因**: 日本語 source は AI 要約で `summaryEn` が生成されるが、`titleEn` は独立フィールドで別途生成が必要だった。
- **対策**: `scripts/fill-title-en.mjs` を作成。`summaryEn` が実 AI 要約の場合だけ先頭文 (最大 120 文字) を `titleEn` に設定する。`summaryEn` が deterministic fallback / pending の場合は `titleEn` を空のままにし、UI の `titleForLangWithFallback` が JA 原題 + 言語バッジで truthful にフォールバックできる状態を維持する。実行は `npm run titleen:fill -- --apply`。
- **教訓**: `titleEn` と `summaryEn` は独立して管理するが、**target-language field を source-language title で埋めない**。`summaryEn` の AI 生成が完了した段階でだけ `npm run titleen:fill -- --apply` を再実行して英語タイトル品質を向上させる。

### LL-068: モバイル中央アクションは同列配置のまま強調する
- **事象**: mobile tabbar の Timeline 中央ボタンが大きく浮きすぎ、Status / Search の表示領域へ被って見えた。
- **根本原因**: `.mobile-home` が `translateY(-13px)` で grid track より縦にはみ出していた。縮小後も `translateY()` が残ると「別列に浮いたボタン」に見え、同列ナビとしての一体感を損なった。
- **対策**: 中央ボタンの `translateY()` を撤廃し、全タブと同じ `min-height` / row に揃える。強調は枠線、背景色、font-weight だけで表現する。
- **教訓**: 固定ナビの中央アクションは、同列配置を崩してまで floating button 化しない。目立たせる場合はサイズや位置ではなく、色・枠線・active 状態で表現する。

### LL-069: visual audit は duplicate controls と broken image fallback を直接検証する
- **事象**: mobile で header と bottom tabbar の両方に hamburger が表示され、Featured panel は空の overlay link が grid item としてレイアウトに参加して崩れた。EntryCard / Featured の外部サムネイルも image load failure 時に fallback が表示されず broken image icon が残り得た。
- **根本原因**: Persona / self-critique のレビューが「導線があるか」「E2E が通るか」に偏り、DOM 上の visible duplicate controls、grid child の通常 flow 参加、`img.onerror` 後の fallback 表示まで検証していなかった。
- **対策**: mobile では `header .menu-trigger` を非表示にし、`#site-menu` を bottom tabbar 起点の bottom-sheet に統一。Featured の空 overlay link は削除して通常のタイトルリンクをクリック対象にし、thumb/body の grid flow を安定化する。Featured / card thumbnail は image と deterministic fallback を同じ grid cell に重ね、synthetic error event で fallback を表示する E2E を追加する。
- **教訓**: UI レビューはスクリーンショット印象だけでは不十分。duplicate controls、bounding box、通常 flow に残った invisible element、画像失敗時の表示を Playwright で直接検査する。

### LL-070: mobile first-view は「壊れていない」だけでなく余白量を測る
- **事象**: build / smoke / persona audit が通っていても、mobile first-view で hero 後の stats と長い section note が縦余白を作り、最初の Featured article が 483px 付近まで下がっていた。
- **根本原因**: レビュー基準が overflow / fixed nav / クリック可否に偏り、「最初の判断対象が何 px で出るか」「重複情報が first-view を押し下げていないか」を測っていなかった。
- **対策**: mobile では hero と重複する stats を非表示にし、section note / count を畳んで Featured を 326px 付近まで上げた。E2E に `featuredBox.y <= 340` の寸法ゲートを追加する。
- **教訓**: UX レビューでは vertical density を定量化する。`scrollWidth` だけでなく、first actionable content / first article の `y` 座標、前後セクションの gap、重複 KPI の有無を Playwright で記録する。

### LL-071: mobile 通常カードのサムネイルは補助情報として扱う
- **事象**: Deep-dive timeline の mobile 通常カードで OGP thumbnail がカード幅いっぱい・高さ 168px で表示され、画像の存在感が本文より強く、どこまでが 1 つの記事パネルか分かりづらかった。
- **根本原因**: desktop の media card を mobile で単純に縦積みし、thumbnail をカード上端に全面表示したため、カード境界より画像の白背景や次カード画像が視覚的な区切りになっていた。E2E も thumbnail fallback と panel height は見ていたが、通常カードの thumbnail サイズとカード間 gap を測っていなかった。
- **対策**: mobile 通常カードは本文を full-width のまま維持し、OGP thumbnail は非表示にする。要約バッジは本文と横並びにせず縦積みにして、要約テキストも full-width で読ませる。カードごとに border / shadow / margin gap を強め、E2E で本文幅、summary text 幅、mobile thumbnail 非表示、隣接カード gap、desktop thumbnail fallback を検証する。
- **教訓**: mobile の記事一覧では OGP 画像を主役にしない。読む判断に必要な title / summary / source を優先し、通常カードの thumbnail は mobile では省略してよい。通常カードの表示修正では「画像が出るか」だけでなく「画像・バッジ・横並び UI が記事境界や本文折り返しを邪魔していないか」を寸法で確認する。

### LL-072: UX merge で data artifact を古い状態へ巻き戻さない
- **事象**: `chore(data): update tech dashboard 2026-05-24T23:00:46.610Z` で `data/index.json` は 1419 件まで更新されていたが、その直後の UX / taxonomy merge commit で `data/index.json` が 980 件・`generatedAt=2026-05-23T05:00:49.636Z` に巻き戻り、本番表示が「記事更新停止」に見えた。`data/stats.json` はより新しい時刻のまま残り、artifact 間の generatedAt が乖離していた。
- **根本原因**: 大きな merge conflict 解消時に UI / taxonomy 差分と data artifact 差分を同時に扱い、最新 `origin/main` の worker-generated data を構造的に保持する確認が不足した。既存 `tests/data-schema.test.ts` は schema / body coverage は見ていたが、`generatedAt` の鮮度と `index` / `stats` / `archive` 間の時刻整合性を検査していなかった。
- **対策**: 復旧時は最新正常 worker commit (`48bf5ad`) の `data/index.json` / `data/archive/*` / `data/stats.json` をローカルに戻す。`tests/data-schema.test.ts` に `generatedAt` の古さ (既定 36h、手動の緊急検査のみ `ALLOW_STALE_DATA=1`、hookは渡さない) と artifact generatedAt skew (6h 以内) のゲートを追加する。文書だけのdevelop pre-push例外はLL-495の限定条件による。
- **教訓**: UI / taxonomy merge では data files を「ついでに解決」しない。完了前に `git log -- data/index.json` と generatedAt / count を確認し、最新 worker commit より古い data を main に載せない。data artifact は index / stats / archive の時刻整合性まで CI で守る。

### LL-073: taxonomy 修正後に Worker を deploy しないと古い分類で再汚染される
- **事象**: main の data を復旧後、`/diag/run-batch` で Worker を手動実行すると `zed-releases` が再び `vscode` として publish され、Tech News / Research ノイズや stats bucket 不整合も再発した。
- **根本原因**: Cloudflare Pages は main push で更新されるが、Worker runtime は Git Integration の対象外。repo 上の `harness/registry.ts` / collector / stats 修正を main に入れても、Worker を deploy しない限り本番 cron は古い registry / publish logic のまま動く。
- **対策**: taxonomy / source filter / archive-stats logic に触れたら、data 修復 commit 後に明示承認を得て `worker/` を deploy する。deploy 前後で `/health` と `tests/data-schema.test.ts` を確認し、古い Worker が data を再汚染しないことを確認する。
- **教訓**: data artifact の修復だけでは publisher の再発を止められない。Worker-generated data が schema gate を破った場合は「data を直す」だけでなく「Worker runtime が最新か」を同じ incident の必須確認にする。

### LL-074: Pending AI summaries must not occupy decision-critical slots
- **Incident**: Persona UX audit found Home Featured / Top-3 and article detail using deterministic fallback text such as pending AI summary as the most prominent decision content.
- **Root cause**: Data quality gates guaranteed non-empty summaries, but UI ranking treated deterministic fallback as equivalent to real AI enrichment. Status also showed collection health without an explicit summary backlog count.
- **Mitigation**: Shared fallback detection is used by Featured / Top-3 / article detail / metrics. Decision-critical slots prefer real summaries, article detail shows a pending state instead of boilerplate body, and Status exposes summary backlog metrics.
- **Lesson**: Non-empty content is not the same as trustworthy content. Ranking, share UI, and health dashboards must treat deterministic fallback as pending work, not as completed enrichment.

### LL-075: Queue summarizer prompt must fit Worker time/token budget
- **Incident**: `data/index.json` showed a large deterministic fallback backlog even though the collector Worker had `queueMode=enabled`, `copilotOk=true`, and enqueue candidates available.
- **Root cause**: The Queue consumer used the long-form article prompt while capping output at a Worker-safe token budget. The prompt asked for 700-1100 Japanese characters and 500-800 English words, so Sonnet often could not finish valid JSON inside the 28s Worker timeout / ~1500 token budget.
- **Mitigation**: Keep a separate compact `buildQueuePrompt()` contract for `worker-summarizer`, with `SUMMARIZE_MAX_TOKENS=1600`, mandatory complete JSON validation, and source snippet fields carried in the queue payload. Local/offline backfills can still use the longer prompt.
- **Lesson**: Splitting work into a Queue is not enough; each Queue message must have an output contract sized for the consumer's actual wall-time and token budget. Backlog metrics must compare real enqueue selection logic, including KV-lookup-cap-skipped fallback entries.

### LL-076: Queue round-robin must advance by the enqueue cap, not by one entry
- **Incident**: `fallbackTotal` stayed high even while `queueMode=enabled` and `enqueueCandidates=35`, because the producer selected a moving window that advanced only one entry per hour across the full live index.
- **Root cause**: A 35/job hourly cap needs cap-sized windows over eligible fallback jobs. Advancing by one index position means hundreds of fallback entries may wait weeks to be retried when earlier jobs fail or remain uncached.
- **Mitigation**: Move summary job selection into `worker/src/summary-queue.ts`, compute the eligible backlog first, and rotate by `hour * ENQUEUE_MAX_NEW` over that eligible list. Expose `summaryQueueBacklog` and `summaryQueueDrainEstimateHours` in Worker health.
- **Lesson**: Rate limits need a fairness model. A cap without cap-sized round-robin can look active in health metrics while starving most of the backlog.

### LL-077: Source keyword filters must also clean previously merged entries
- **Incident**: CI kept failing on Worker-generated `data/index.json` because an old `qiita-vscode` entry (`C言語のコンパイル時に文字化けが発生する`) reappeared after a cron run, even though the RSS collector had title-only VSCode filters.
- **Root cause**: The Worker filtered fresh collector output, but then merged it with prior `data/index.json` entries and kept old entries without reapplying the current source rules. A stale raw GitHub read or pre-filter artifact could therefore survive forever and fail data-schema quality gates.
- **Mitigation**: Share `matchesKeywordFilter()` in `harness/pipeline/source-filter.ts` and apply it to merged Worker entries before per-source/category caps.
- **Lesson**: Registry filter changes are migration rules, not only collection rules. Automated publishers must revalidate existing merged artifacts on every run.

### LL-078: Decorative motion must still pass reduced-motion and focus semantics
- **Incident**: A homepage motion refresh added scroll reveal and animated hero layers, but persona review found existing ticker/marquee components still animated under `prefers-reduced-motion: reduce`, and inactive ticker slides remained exposed as focusable links.
- **Root cause**: Global motion safeguards do not cover component-scoped styles, and visually hidden carousel slides are not automatically hidden from keyboard or assistive technology.
- **Mitigation**: Add reduced-motion overrides inside component styles, disable auto-advance for reduced motion, set inactive ticker slides to `aria-hidden="true"` and `tabindex="-1"`, and add Playwright checks for reduced motion plus mobile first-view density.
- **Lesson**: Animation features need accessibility acceptance criteria from the start: compositor-only properties, `prefers-reduced-motion`, no hidden focus targets, and viewport metrics for first actionable content.

### LL-079: Queue-only Workers still need a fetch health endpoint
- **Incident**: While investigating fallback debt, `tech-dashboard-summarizer` returned Cloudflare error 1101 for `/health`, which looked like a Worker outage even though the Queue consumer binding still existed.
- **Root cause**: The Worker exported only `queue()`. Cloudflare treats direct HTTP requests as FetchEvents, and a queue-only script without `fetch()` throws "Handler does not export a fetch() function."
- **Mitigation**: Add a minimal `/health` fetch handler that returns non-secret runtime configuration (`model`, timeout, max tokens, binding/secret presence). Keep it read-only and do not write KV from health checks.
- **Lesson**: Queue consumer liveness and HTTP fetch liveness are separate. Public health checks must be implemented explicitly; otherwise diagnostics create false 500s and obscure the real backlog issue.

### LL-080: Repeated summarizer retries need producer-side cooldown
- **Incident**: Production health repeatedly showed `recentIssue=true` for the same Zenn URLs with `Error: incomplete summary`, while the harness kept enqueueing new summary jobs every cron and `summaryQueueBacklog` stayed high or grew.
- **Root cause**: The summarizer recorded the latest retry in `summarizer.issue.v1`, but the harness producer did not read that issue before selecting the next queue batch. The same URL could therefore be selected again in the next cap-sized window even though the latest attempt had just failed.
- **Mitigation**: Harness queue selection reads the recent summarizer retry issue and temporarily excludes that URL via a short `SUMMARY_RETRY_COOLDOWN_MS` cooldown. The excluded count is exposed as `summaryQueueCooldownCount` in heartbeat health. The summarizer still retries later, but the producer keeps other fallback jobs moving meanwhile.
- **Lesson**: Queue retry state should feed back into producer selection. Otherwise one pathological URL can create noisy health warnings and consume queue capacity while unrelated fallback entries wait.

### LL-081: テストのノイズ検出語と registry の excludeKeywords を単一ソース化する
- **事象**: ars-technica の宇宙ニュース「Tests suggest Russian satellites can jam GPS on a continental scale」が tech-news カテゴリに混入し、`tests/data-schema.test.ts` の「Tech News は consumer deal / space などのノイズを含めない」ゲートで CI (unit job) が毎時 fail。Worker が毎時 `data/index.json` を main へ push するたびに同じノイズが再投入され、2026-06-09 02:00 以降の CI run が連続 failure になっていた。
- **根本原因**: テストのノイズ検出正規表現には `russian satellites` / `international space station` 等の宇宙系キーワードがあったが、`harness/registry.ts` の `TECH_NEWS_EXCLUDE_KEYWORDS` には `satellite` / `space station` が無かった。収集・マージ時の `matchesKeywordFilter` を素通りして tech-news として保存され、テストだけが検出して fail するループになっていた。**品質ゲート (検出 = テストの正規表現) と収集フィルタ (予防 = registry) のキーワードが別管理で乖離していた**のが構造的な真因。
- **対策 (初期)**: `TECH_NEWS_EXCLUDE_KEYWORDS` に `satellite` / `space station` / `the view` / `shark finning` を追加し、`scripts/clean-source-noise.mjs` で既存 live/archive から該当ノイズを除去、Worker を再デプロイ。
- **対策 (構造的・恒久)**: 二重管理を排除するため、**registry の `excludeKeywords` を唯一のノイズ定義 (単一ソース) にした**。`tests/data-schema.test.ts` に「registry の excludeKeywords が live/archive に適用漏れしていない」テストを追加し、`REGISTRY` を import して各 source の `excludeKeywords` を直接参照する。`clean-source-noise.mjs` も同じ registry を参照する `npm run noise:clean` に統一。両者とも **title スコープのみ**で判定する (url を含めると `arstechnica.com/gadgets/` のサイトセクション名に `gadget` が部分一致し、Windows Update 等の有効記事を巻き込む false positive を生む。summary も AI 生成で偶然一致しやすい)。これで「registry に追加 → 既存データの適用漏れをテストが即検出 → `npm run noise:clean` で migration」という一方向フローになり、乖離が構造的に発生しない。
- **教訓**: 「検出 (テスト)」と「予防 (収集フィルタ)」で同じ概念のキーワードを別々に持たない。一方を単一ソースにし、もう一方はそれを参照する。ノイズ語の判定は title スコープに限定する (url のサイトセクション名・summary の AI 生成文は部分一致 false positive の温床)。registry の broad feed フィルタを変更したら `npm run noise:clean` で既存データを migration し、Worker を再デプロイする (LL-073)。新種ノイズはテストの正規表現ではなく registry の `*_EXCLUDE_KEYWORDS` に追加する。

### LL-082: ローカル e2e の TickerBar テストはデータ鮮度依存で誤検知する
- **事象**: data-schema 修正後にローカル e2e を実行すると `home renders primary sections` が 1 件 fail。`.tb-slide:not(.is-active)` が 0 件 (TickerBar のスライドが 1 枚だけ) になっていた。
- **根本原因**: `TickerBar.astro` は `publishedAt` が「今日 (JST)」、今日が 0 件なら「昨日」の `MAIN_TIMELINE_ENTRIES` だけをスライド化する。ローカルの `data/index.json` は前日収集 (generatedAt 06-09 17:01) で、テスト実行日 (06-10) には今日の MAIN_TIMELINE 記事が 1 件に枯渇していた。`git stash` で元データ (origin/main HEAD) に戻してビルドしても 1 スライドで再現し、私の変更とは無関係と確認できた。CI は 2026-06-08 21:00 まで success (e2e 含め 3 分台で完走) しており、Worker push 直後の新鮮データでは today 記事が複数あって PASS する。
- **対策 (初回)**: テスト仕様変更はせず (テストコード保護)。私の data-schema 修正と無関係な既存の鮮度依存挙動として扱う。切り分けには CI の success 実績確認と `git stash` での元データビルド再現が有効だった。
- **対策 (2 回目・恒久 / Two-strike)**: 2026-06-11 の早朝 (JST 05:32) push でも同じ test が deterministic に fail し、pre-push e2e を阻害した (今日公開の publishable entry が 1 件で `.tb-slide` が 1 枚)。Two-strike ルールに従い test を robust 化: `home renders primary sections` の inactive-slide assertion を「inactive slide が 1 枚以上あるときだけ aria-hidden/tabindex を検証する」count ガードに変更。LL-078 の a11y 意図 (inactive slide は AT 非表示・非 focusable) は保持し、「今日の slide が 1 枚」という正当な状態では vacuous に通す。テスト本来の意図を弱めず鮮度依存だけを除去した。
- **教訓**: 自分の変更後に e2e が落ちたら、まず「元データでも再現するか」を `git stash` + クリーンビルドで確認し、blast radius を切り分ける。`now = new Date()` をビルド時に評価する日付依存コンポーネントは、古いローカルデータや早朝 JST (今日の記事が少ない時間帯) で誤検知しやすい。鮮度依存の flaky test は「件数が増える前提」を assert すると低活動時間帯に必ず落ちる。同じ flaky が 2 回以上 work をブロックしたら、件数前提を count ガードに変えて恒久 robust 化する (Two-strike)。`reuseExistingServer: true` の preview が古い dist を配信する場合もあるため、port を kill して `web/dist` / `web/.astro` を消してから再ビルドして検証する。

### LL-083: DailySummary の「LAST 7 DAYS」が stats プロップ未渡しで publishable-live fallback に潰れ、収集停止に見えた
- **事象**: トップの「LAST 7 DAYS」グラフが `9,2,1,0,1,1,1` と激減し、ユーザーに「新しい記事が追加されていない」と認識された。実際は `origin/main` が毎時更新され (HEAD=4fd5520, 06-11 05:01 JST)、Cloudflare Pages も最新 commit を 20 分前に production deploy 済みで、収集パイプラインは正常 (`health.sourcesOk=13/13`, `sourcesFailed=[]`, `stats.totals.last24h=184`, 06-11 の collectedAt は 493 件)。
- **根本原因**: `web/src/pages/index.astro` が `<DailySummary entries={primaryEntries} now={now} />` と **`stats` プロップを渡していなかった**。`DailySummary.astro` は本来 `stats.byDay` (archive 込み全件日次, LL-022 / LL-032 の単一情報源) でバーを描く設計だが、`stats` が `undefined` だと `liveCountByDay` (= `isPublishableEntry` を通った AI 要約済み live entry を `publishedAt` で集計) に silent fallback する。`isPublishableEntry` は deterministic fallback (要約バックログ `fallbackTotal=349`, 25%) を除外するため、直近日ほど publishable が少なく、バーが 1 桁に潰れていた。`stats.byDay` の実値は `78,32,60,86,113,86` で健全。
- **対策**: index.astro で `import { STATS } from "../lib/stats.ts";` し `<DailySummary entries={primaryEntries} stats={STATS} now={now} />` を渡す。ビルド出力の spark バーが `78,32,60,86,113,86`(+当日は stats 未集計のため live fallback) になることを確認。回帰防止に `tests/e2e/smoke.spec.ts` へ「7-day バー 7 本の max > 20」を assert する非鮮度依存テスト (`home Last 7 days chart reflects stats.byDay activity`) を追加。
- **教訓**: `stats.byDay` を使う設計のコンポーネントに stats を渡し忘れると、silent fallback で「収集停止」に見える致命的な誤表示になる。retention / trend を示す UI は LL-022 / LL-032 の通り `data/stats.json` を単一情報源にし、**stats を消費する component には必ず stats prop を渡す**。「非空か」だけでなく「正しい母集団 (全件 vs publishable のみ) を数えているか」を回帰テストで数値ガードする (agentic §4.7)。chart が collection 実態でなく enrichment backlog に引きずられていないかを疑う。

### LL-084: カテゴリ trend/sparkline は live index ではなく stats.byDay を集計源にする (LL-083 の兄弟)
- **事象**: トップ「LAST 7 DAYS」と同じ「記事が更新されない」誤認が、サイドバー / カテゴリページの30日スパークラインでも発生。本番 HTML 実測で直近日 (例 copilot 06-10:0, 06-12:0, 06-14:0) が 0 付近に潰れて見えていた。実際の収集は健全 (origin/main は毎時更新・直近24時間で224件)。
- **根本原因**: `web/src/lib/stats.ts` の `categoryDailyTrend` が、コメントには「derived from data/stats.json」と書いてあるのに実装は live `ALL_ENTRIES` を `publishedAt` で数えていた。live index は per-source cap / retention tier (LL-032/LL-066) で古い entry を evict するため、直近日が過少カウントされる。この関数は `categoryDailySpark`・`categoryWeekOverWeek` 経由でサイドバー・カテゴリカード・カテゴリ詳細 Trend・WoW KPI の4面に波及していた。
- **対策**: `categoryDailyTrend` を `STATS.byDay` (archive 込み全件日次, LL-022/LL-032 の単一情報源) の `byCategory[category]` を集計源にするよう変更。コメントどおりの contract に実装を一致させた。typecheck / build:web / e2e (`category trends match`, `category detail trend chart`) で検証。`stats.byDay.byCategory` は直近日も 7〜11 カテゴリ分の実数を保持済み。
- **教訓**: 「LAST 7 DAYS」(LL-083, DailySummary) と同じ root-cause family。日次/週次の trend 可視化は live index ではなく stats.byDay を集計源にする。コメントに source of truth を書いたら実装が本当にそれを読んでいるか確認する (コメントと実装の乖離は静かに退行する)。新しい trend UI を足すときは `categoryDailyTrend` / `stats.byDay` を経由させ、live entries を直接 `publishedAt` で数えない。

### LL-085: 増分 stats の rolling 30d は drift するので last30d ≤ total を clamp する
- **事象**: `data/index.json` は毎時健全更新されているのに、`tests/data-schema.test.ts` の「source 集計は降順で、値が非負である」が `openai-blog` の `last30d:23 > total:22` で fail。origin/main の毎時 `chore(data)` push 由来 CI が連続 red、ローカルの pre-push hook も全 unit を回すため push がブロックされた。
- **根本原因**: `worker/src/index.ts` の `buildIncrementalStats` が `bySource.last30d` を rolling 30 日窓として増分維持している。`generatedAt` が毎時進むと entry が 30 日境界を跨ぐが、`removed` 集合 (= touched archive month + live) に入る entry しか `last30d` を減算しない。**untouched month 内で 30 日を超えた entry は減算されず** `last30d` が過大方向に drift し、`total` がほかの削除で減ると `last30d > total` という論理破綻に至る。`totals.last30d` は `Math.max(0, …)` で clamp 済みだったが、source 単位の `last30d` には `≤ total` clamp が無かった。
- **対策**: `buildIncrementalStats` の最終組み立てで各 source を `0 <= last30d <= total` に clamp (`last30d = min(max(0,last30d), max(0,total))`)。既存 `data/stats.json` も同じ clamp を 1 回適用して現行データの違反を解消 (openai-blog last30d 23→22、1 行 diff)。typecheck + 全 157 unit PASS。**Worker は Git Integration で自動 deploy されないため (LL-073)、本番で再発を止めるには明示承認のうえ Worker deploy が必要**。未 deploy だと次の毎時 run が再び drift データを main に push し CI が再度 red になりうる。
- **教訓**: 増分集計の rolling time-window カウンタは境界移動で必ず drift する。窓カウンタは「論理上の上限 (ここでは total)」と「下限 0」で最終 clamp して invariant を強制する。data artifact の不変条件 (`0 ≤ last30d ≤ total` 等) は test だけでなく **生成器側 (Worker/harness) にも同じ clamp** を入れて、検知と予防を単一ロジックに寄せる (LL-027 と同型: CI 検知だけでは automated publisher の再発を止められない)。

### LL-086: ベストプラクティス知見ソースは evergreen 蓄積にし、feed の実在を curl で先に確認する
- **事象**: ユーザーから「各社ブログ/アナウンス (Anthropic news/learn, GitHub Copilot blog 等) の取得が弱い。ベストプラクティス知見はアーカイブせず蓄積したい」と要望。実測すると anthropic-news=7件 (collector limit=2/run)、anthropic-engineering=3件、github-blog-ai=14件で、`evergreen` フラグは型に存在するのに **一度も使われていなかった** (live 0 件)。
- **根本原因**: (a) `github-blog-ai` の feed URL `https://github.blog/category/ai-and-ml/feed/` が 301 redirect 化 (canonical は `/ai-and-ml/feed/`) し、毎 run 余分な redirect subrequest を消費。(b) GitHub Copilot 専用 feed `https://github.blog/ai-and-ml/github-copilot/feed/` (200/10件、CLI 記事を含む) が未登録。(c) Anthropic は RSS 無し (rss.xml/feed.xml 全て 404 の Next.js)、HTML スクレイパの limit=2 (inline summarize の subrequest 予算確保のため絞っていたが、現在は `SUMMARIZE_MAX_NEW=0` で予算が空いていた)。(d) `decideTier` は `evergreen` を「cold 閾値超過後の最後の安全網」でしか見ておらず、`normalize.ts` も `source.evergreen` を entry に伝播していなかった。
- **対策**: (1) `github-blog-ai` を canonical feed に修正。(2) `github-copilot` ソースを新規追加。(3) Anthropic collector limit 2→6。(4) `SourceDefinition.evergreen` を `normalize.ts` 経由で entry に stamp し、`decideTier` を「`hot` の次に `evergreen` を評価して `warm` 固定 (cold/dropped にしない)」へ変更。(5) `anthropic-engineering` / `github-blog-ai` / `github-copilot` を evergreen 指定。(6) `scripts/migrate-evergreen.mjs` で既存 17 件を再 stamp (cold/dropped 0 件)。(7) `tests/half-life.test.ts` (evergreen 不変条件) と `tests/data-schema.test.ts` (evergreen が live で cold/dropped にならない) を追加。(8) source-meta.ts / SPEC.md / R-022 を同期。
- **教訓**: 新 feed を足す前に必ず curl で「RSS の有無」「301 redirect の有無」「per-item 日付の有無 (LL-045)」を確認する。型に存在するフラグ (`evergreen`) が配線されているとは限らない — 生成パイプライン (normalize → entry → decideTier) を端から端まで追って実際に伝播するか確認する。「アーカイブせず蓄積」は decideTier の評価順序 (`hot` → `evergreen warm` → 通常減衰) で表現し、検知 (test) と予防 (生成器 + migration) を両方そろえる。Worker は Git Integration 非対象 (LL-073) なので、retention ロジック変更後は明示承認のうえ deploy しないと stale Worker が evergreen を stamp せず知見が cold/dropped に戻る。

### LL-087: 「記事が更新されない」の主因は表示バグで、要約バックログは Worker Queue に任せる (ローカル一括 drain は巻き戻し危険)
- **事象**: ユーザーから「新しい記事が追加されない」(トップ LAST 7 DAYS が `9,2,1,0,1,1,1` と激減) と報告。調査の結果、収集は正常 (origin/main 毎時更新、直近24hで393件収集) で、症状は (1) DailySummary への `stats` prop 渡し忘れによる表示バグ (LL-083) と、(2) 要約バックログ (deterministic fallback が約30%) の2点が原因だった。バグ (1) を修正・本番反映後 (#81 マージ済み、本番は `113,121,59,54,43,32,7` を表示)、残るバックログ解消を「ローカル一括 AI 要約生成 (Option B)」で進めようとしていた。
- **根本原因**: (a) バックログの正確な実数は web の `isPublishableEntry`/`isDeterministicFallbackEntry` (data.ts) を**唯一の権威定義**とする。素朴な heuristic (「このエントリは 」prefix + "AI summary not yet available" だけ) では 240件だが、権威定義は JA/EN の needle 変種 ("AI 要約未生成"/"要約が未生成"/"後続の Worker run"/"AI summary pending"/"summary is pending") と synthetic title も検出するため **456件 (30.6%)** で、これが `/metrics.json` の `fallbackPercent:31`・`summaryQueueBacklog:455` と一致する。heuristic で測ると過少報告になる。(b) バックログは**自然減しない**: 06-11 約349件(25%) → 06-15 456件(30.6%) と微増した。総数が intake で増え、さらに evergreen ソース追加 (#83/#84) が intake を押し上げる一方、drain は Worker Queue の `ENQUEUE_MAX_NEW≈30/h` (KV free-tier 1000 writes/day 制約由来, LL-043) が上限のため、intake ≳ drain で steady-state ~30% に張り付く。(c) ローカル一括 drain (Option B) は時間が経つと**致命的に危険**: data/index.json は automated Worker が毎時 main を更新するため、数日前のローカル checkout で生成した古い index.json を commit すると LL-072 (data 巻き戻し) を起こす。仮に最新 main に enrichment を構造マージしても、生成は opus-4.7 で 1-3分/件 × 456件 = 8-23時間かかり、COPILOT_PAT 交換トークンが約30分で失効するため単一セッションでの完遂は脆い。
- **対策**: (1) 表示バグは `stats={STATS}` を渡して修正済み・本番反映済み (LL-083, PR #81)。(2) バックログは production の **Worker Queue (worker-summarizer)** に drain を任せる方針を既定とする (これが fallback safety net の設計 = 想定動作)。ローカル一括 drain は automated publisher が main を継続更新する artifact に対しては原則採らない。(3) バックログ計測は data.ts の権威定義か `/metrics.json` の `summaryQueueBacklog`/`fallbackPercent` を使い、素朴 heuristic で報告しない。(4) drain を速めたい場合は `ENQUEUE_MAX_NEW` 等 Worker 設定変更 + 明示承認デプロイ (R-008/LL-073) が必要で、その際は KV daily write quota (LL-043) のヘッドルームを先に確認する。ソースを増やし続けると intake>drain でバックログ%が漸増し、収集済み記事が公開タイムラインから隠れ続ける点に注意。
- **教訓**: 「収集が止まった」ように見える症状は、まず**収集実態 (origin/main の毎時 commit, collectedAt 直近24h, stats.byDay) と表示ロジックを分けて切り分ける** — 多くは LL-083 型の表示バグ。バックログのような「automated publisher が継続更新する data artifact」の品質は、ローカルで一括生成して commit する誘惑に乗らず、production の drain 機構 (Queue) に任せる。ローカル一括 drain は (巻き戻し・上書き・トークン失効) の三重リスクで、main が数日進んだ時点で obsolete になる。品質指標は UI が実際に使う権威関数で測り、heuristic の過少値で「改善した」と誤認しない。

### LL-088: drain throttle は ENQUEUE_MAX_NEW ではなく KV_LOOKUP_CAP が subrequest を食う (sendBatch は1 subrequest)
- **事象**: 要約バックログ (455件/31%) の drain が遅い (drain est 46h)。`worker/wrangler.toml` は `ENQUEUE_MAX_NEW=10` / `KV_LOOKUP_CAP=20` と保守的で、これは 2026-05-31 に「21:00Z cron が subrequest 上限超過」したため両方を下げた経緯による。バックログを速く減らしたいが、両値を上げると再び cron を壊す懸念があった。
- **根本原因**: 2 つの cap は subrequest への効き方が**全く違う**のに、2026-05-31 incident で**まとめて**下げられていた。(a) **enqueue は `Queue.sendBatch` (最大100件で1 subrequest)** なので `ENQUEUE_MAX_NEW` を 10→30 にしても collector の subrequest は増えない (1 sendBatch のまま)。`ENQUEUE_MAX_NEW` の唯一のコストは consumer 側の **KV write** (1 job=1 KV.put) で、これは Free-tier 1000 writes/day (LL-043) で律速される。(b) **`KV_LOOKUP_CAP` は 1 entry=1 KV GET subrequest** なので、これが subrequest の真のレバー。2026-05-31 に上限を超えたのは `KV_LOOKUP_CAP=500` (+collection+archive+redirect) のため。(c) consumer は `max_concurrency=2`・~120 jobs/h 容量で、producer cap (10/h) が真のボトルネック。consumer は generate 前に KV を pre-check しない (`processJob` は直接 Copilot を叩く) ので、`KV_LOOKUP_CAP < ENQUEUE_MAX_NEW` だと未検証 (uncheckedFallbackUrls) の speculative enqueue が増え、既に cached な URL を無駄に再生成しうる。
- **対策**: `ENQUEUE_MAX_NEW` 10→30 (LL-043 文書化済み安全値。30×24=720 + OG/heartbeat ≈770/day < 1000 KV cap)、`KV_LOOKUP_CAP` 20→40 (verified-missing で 30 enqueue を満たす。40 GET/cron は cron を壊した 500 の 8% で subrequest 余裕大)。`KV_LOOKUP_CAP ≥ ENQUEUE_MAX_NEW` を維持して speculative 無駄を抑える。typecheck + `wrangler deploy --dry-run` で toml 妥当性を確認し、明示承認のうえ collector worker を deploy (R-008/LL-073)。デプロイ後は `/metrics.json` の `summaryQueueDrainEstimateHours` 低下とエラー無しを確認する。
- **教訓**: Worker の throttle を上げ下げする前に、各 cap が **どの budget (subrequest / KV write / CPU / wall-time)** を消費するかを 1 つずつ特定する。「subrequest 超過したから関連 var を全部下げる」と、subrequest と無関係な var (sendBatch 経由の enqueue 数) まで巻き添えで絞られ、不要に性能を落とす。`sendBatch`/`getMany` のような batch API は「件数 ≠ subrequest 数」なので、件数 cap を subrequest コストと混同しない。変更は典型1 inv の subrequest 実測 (LL-036 の profiler) か、安全側の小幅増 + デプロイ後 tail 監視で検証する。
- **追補 (2026-12-25, LL-506)**: `KV_LOOKUP_CAP ≥ ENQUEUE_MAX_NEW` だけでは足りなくなった。data commit を間引いてからは、commit する run が前回の commit 以降に出来た要約をまとめて読むため、下限は R-026 にある。上限を上げても subrequest 制限には掛からない。Publisher は Node job で動き、bridge は 1 request で 1 key だけ読むため、増えるのは 1 日の request 数と KV read 数 (Free はどちらも 100,000/day) だけである。

### LL-089: 編集前に対象ファイルが HEAD と一致するか確認する (stale working tree が LL を巻き戻す)
- **事象**: ナビ改良作業で `.github/copilot-instructions.md` の R-015 を書き換えた後、commit 直前に `git diff` を確認したところ、自分が触っていない `LL-087` / `LL-088` セクション (同一セッションで直前に追加・merge 済み) が **削除差分** として出ていた。作業ツリーは 705 行で、HEAD (8d01335) の 715 行より 10 行少なく、LL-087/088 を欠いていた。
- **根本原因**: 作業ツリーの `copilot-instructions.md` が、LL-087/088 を追加する前の stale な状態だった。`edit` ツールは disk 上の現ファイルに対して old_str→new_str を適用するため、stale なベースに編集を重ねると、そのまま commit した時に HEAD にあった新しい内容 (LL-087/088) を**消す巻き戻し差分**になる。`edit` の各操作自体は成功扱いになり、対象範囲 (R-015) だけ見ていると気づけない。LL-072 (data artifact の巻き戻し) と同型の、instructions ファイル版。
- **対策**: (1) commit 前に必ず `git diff --stat` と、重要ファイルは `git diff <file>` で**意図しない削除差分が無いか**を確認する。特に同一セッションで追記した LL/ルールが消えていないかを見る。(2) stale を検知したら `git checkout HEAD -- <file>` で HEAD 版に戻し、自分の編集 (R-015 / R-022 等) を**正しいベースに再適用**する。(3) 長いセッションで同じファイルを複数ブランチ・複数 PR にまたいで編集する場合、新しいブランチを切る前に対象ファイルが最新 origin/main と一致するか (`git show origin/main:<file> | diff - <file>`) を確認する。
- **教訓**: 「`edit` が成功した」=「正しいベースに適用された」ではない。編集対象が HEAD/origin と一致している前提を、commit 前の `git diff` レビューで必ず検証する。自分が触っていないセクションが diff に現れたら、それは stale working tree か巻き戻しのサイン。完了ゲート (agentic §4: 差分が要件に対応しているか) に「意図しない削除が無いこと」を含める。

### LL-090: Featured/Top を低シグナル release が独占する (importance 過大付与 + 単純な最新 imp3 選択)
- **事象**: ユーザーから「最近 Zed の記事しか上がっていない」と指摘。実データを確認すると収集は健全 (直近24hで36ソース・402件、Zed は10件のみ) で Timeline 本体 (publishedAt 降順) も多様だったが、トップの **Featured (注目ヒーロー) カードが Zed の `nightly:` ビルドを表示**し続けていた。
- **根本原因**: 2 段の不具合の合わせ技。(a) `harness/pipeline/normalize.ts` の `scoreImportance` が release/changelog ソースで `v1.`/`v2.`/`v3.` を含むと importance 3 を付与するため、Zed の `-pre` (プレリリース)・`nightly:`・`collab-staging:`/`collab-production:`・`extension-cli:`・`glsl-vX:` など **CI/プレリリース系タイトルが17件も imp3** になっていた (Ollama の `-rc` も4件)。(b) `web/src/lib/data.ts` の `featured()` が「配列順 (publishedAt 降順) で最初の imp3 非fallback」をそのまま選ぶため、**頻繁に publish する Zed が最新 imp3 を取り続けて注目枠を独占**。Top-3 はソース重複排除があり多少耐性があったが、低シグナル除外はしていなかった。
- **対策**: (1) **web 層を堅牢化 (LL-083 流: 保存データに依存しない)**。`isLowSignalRelease()` を `data.ts` に追加し、`featured()` と Top-3 の `rankedPool` から除外。`featured()` は「実アナウンス/blog (imp3 非release) → 安定版 release → imp2 …」の優先順にして、単純な最新 imp3 選択をやめた。判定はタイトルから行うので、収集側が未修正でも Featured/Top はすぐ正しくなる (Cloudflare Pages 反映だけで効く)。(2) **収集側の是正**。`scoreImportance` で低シグナル release を imp2 に上限化し、将来の付与を正す (ただし完全反映は Worker 再デプロイが必要、R-008/LL-073)。(3) 検出は **whack-a-mole を避ける汎用ルール**: `nightly|canary|snapshot|collab-(staging|production)`、`[-_.](pre|preview|rc|alpha|beta)\d*`、そして **末尾が PR 番号 `(#\d+)` の per-commit CI 項目**。安定版 (`Zed Editor Releases v1.6.3`, `Cline Releases v3.89.2`, `Continue.dev ... -vscode`) は誤除外しないことを 16 ケースのユニットテストと e2e (Featured/Top に低シグナルが出ない) で固定。
- **教訓**: 「特定ソースばかり出る」症状は、まず **収集の偏り** と **表示/ランキングの選択ロジック** を分けて切り分ける (LL-083 と同型: 多くは表示側)。release feed は per-commit/nightly/pre を高頻度に出すので、importance 付与で stable と低シグナルを必ず区別する。ヒーロー/Top のような目立つ単一スロットは「最新の高 importance を1件」だと高頻度ソースが独占するため、ソース多様性か種別 (announcement 優先) を選択条件に入れる。検出ルールはソース固有タグの列挙 (whack-a-mole) でなく、`(#\d+)` 末尾のような構造的シグナルで汎用化する。検出 (web) と予防 (collector の score) を両方そろえ、片方 (collector) が未デプロイでも UI が壊れない多層防御にする。

### LL-091: lane ページに Timeline サイドバー + 重い EntryCard を流用すると破綻する
- **事象**: ユーザーから「arXiv と Knowledge ページに Timeline カテゴリのサイドバーがあるのはおかしい。Knowledge はレイアウトがひどい」と指摘。実際 `/arxiv` と `/knowledge` が `<Sidebar active="..." />` (Timeline カテゴリ一覧, `aside.left`) を表示し、別レーンなのに無関係なカテゴリナビが出ていた。さらに Knowledge は `EntryCard` (Timeline 用の重いカード, 高さ261-304px) を 2 列 grid で並べ、グループパネル高が GitHub Copilot Blog で 1299px、Anthropic Engineering (3件) で 757px まで伸び、**巨大な空白パネル**が連続していた。
- **根本原因**: (a) lane ページ (arXiv/Knowledge) を実装するとき、既存の news Timeline ページのレイアウト (`.layout` 3カラム + `Sidebar`) をそのままコピーしたため、Timeline 専用の `Sidebar` (カテゴリ一覧) を別レーンに持ち込んでいた。`Sidebar` の `active` 型に `"arxiv"` まで足していたのが「arXiv でも出して良い」という誤った前提を強化していた。(b) Knowledge の知見一覧に Timeline 用 `EntryCard` を流用。EntryCard は OGP サムネ・タグ・要約・メタを持つ高さのあるカードで、3-7 件を 2 列 grid に置くと「カード高 × 行数 + グループ padding」でパネルが過剰に縦伸びし、内容に対して空白が支配的になった。
- **対策**: (1) `Sidebar` は **news Timeline 系ページ専用**と R-023 で明文化。lane ページからは `Sidebar` import を削除。(2) `.layout.lane-layout` (2カラム: main + 右 rail、`max-width:980px` で右 rail 非表示・1カラム化) を `portal.css` に追加し、arXiv/Knowledge をこれに切替。(3) Knowledge は `EntryCard` をやめ、`.knowledge-item` の軽量リストカード (タイトル + 2行 clamp 要約 + 相対時刻、`titleForLangWithFallback`/`summaryForLangWithFallback` で多言語) に変更。グループ高は GitHub Copilot 1299→795px、Anthropic 757→411px に圧縮。(4) lane ページ固有の補助 (arXiv code meaning/tags、Knowledge sources) は右 `aside.right` に集約。(5) E2E に「lane ページに `.layout aside.left` が 0 件」「`.layout.lane-layout` 表示」「Knowledge グループ高が item 数に対し過大でない」を追加。
- **追加根本原因 (2026-06-16 中間幅の崩れ)**: 上記 (2) の `.lane-layout` 基本ルールは 2 カラムだったが、ユーザーが「ウィンドウを狭めると壊れる」と指摘。実測すると **981-1180px で 3 カラム (`188px 628px 220px`、左に幅 188px の空カラム)** になっていた。真因はグローバル CSS の **timeline 専用レスポンシブ media query が `.lane-layout` にも適用されていた**こと: `@media (max-width:1180px) and (min-width:901px) { .layout:has(> aside.right:not(:empty)) { grid-template-columns: 188px minmax(0,1fr) 220px } }`。`.lane-layout` も `aside.right` を持つのでこの 3 カラムルールにマッチし、しかも media query は base の `.lane-layout` ルールより**後ろ**にあるため上書きしていた (R-009 系: グローバル CSS の詳細度/順序が後勝ちでレイアウトを壊す)。`@media (max-width:1100px) { .layout { 200px 1fr } }` も同様に lane を 2 カラム左 200px 化していた。
- **追加対策**: timeline 専用の `.layout` media query を `.layout:not(.lane-layout)` にスコープして lane を除外し、`.lane-layout` には `.layout.lane-layout` の高詳細度 + **自前の完結したレスポンシブ集合** (≥1181px: `1fr 300px` / 981-1180px: `1fr 260px` / ≤980px: 1 カラム + 右 rail 非表示) を与えた。E2E に「lane ページは全幅 (1280/1180/1100/1000/981/980/901/768/390) で 3 カラムにならない・`aside.left` 無し・横スクロール無し」の回帰テストを追加。検証は 1 幅だけでなく**ブレークポイント前後を含む複数幅**で grid 列数を実測する。
- **教訓**: ページを新設するとき、既存ページの layout を丸ごとコピーすると、そのページ専用の構造 (Timeline カテゴリ sidebar) まで持ち込んでしまう。**そのページの情報設計に合うレイアウトか**を確認する。一覧表示のカードは「一覧の密度」に合った重さを選ぶ — 詳細閲覧用の重いカード (OGP/タグ/メタ付き) を恒久知見の一覧に流用すると、空白だらけで可読性が落ちる (LL-049 の "詳細カード vs compact 一覧" と同型)。新ページの完了ゲートにスクショ + グループ/パネル高の寸法測定を入れ、「表示されている」だけでなく「縦密度が適切か」を確認する。**さらにレイアウト検証は 1 幅 (例: 1280px) だけで合格にしない**: グローバル CSS の `.layout` 等の共有セレクタには複数の media query があり、新バリアントが中間幅で意図せず上書きされる。`:has()` や属性ベースの共有ルールは新クラスにも match するので、新レイアウトは (a) 共有 media query を `:not(.new-variant)` で除外し、(b) 自前の完結したレスポンシブ集合を高詳細度で与え、(c) E2E でブレークポイント前後の複数幅 (desktop / mid / tablet / mobile) の grid 列数・横スクロールを実測する。
### LL-092: ユーザー提示の「知見をキャッチしたい」は URL そのままでなく適切な公式 feed に翻訳する
- **事象**: ユーザーから Anthropic (`anthropic.com/engineering/...`) / Microsoft (`github.com/microsoft/ai-engineering-coach`) / Google (`cloud.google.com/blog/products/data-analytics/...`) の知見をキャッチできるか質問。調査すると Anthropic engineering は既にカバー済み (提示記事も live にあり)、Microsoft / Google は未カバーだった。
- **根本原因 / 調査**: (a) 提示 URL を**そのまま feed 化できるとは限らない**。`github.com/microsoft/ai-engineering-coach` は GitHub の教材リポで `releases.atom` が空、`commits.atom` はあるが個別コミットを記事化すると低シグナルノイズ (LL-091 と同型)。→ リポ追跡ではなく Microsoft の知見系公式 feed `devblogs.microsoft.com/foundry/feed/` (Agent design/memory/toolboxes/cost ガイド) に翻訳。(b) `cloud.google.com/blog/rss` は **200 を返すが JS-rendered SPA の HTML で `<item>` が 0 件** (LL-086 の「200 ≠ 有効 RSS」)。実 RSS は legacy の `cloudblog.withgoogle.com/rss/` (20件・per-item `pubDate` あり・提示の data-analytics 記事を含む)。ただし firmwide broad feed で security/threat-intel/public-sector/retail も混ざる。
- **対策**: (1) `microsoft-foundry` (category `copilot`) と `google-cloud-blog` (category `gemini`) を `evergreen: true` で追加。(2) Google Cloud は broad なので R-017 のフィルタを付与: `GCLOUD_RELEVANCE_KEYWORDS` (ai/ml/data/agent/developer/antigravity/bigquery 等) を include、`GCLOUD_EXCLUDE_KEYWORDS` (threat/apt/ransomware/public sector/healthcare/retail/weekly roundup 等) を exclude、`keywordFilterScope: "title"` (LL-081)、`maxEntriesPerRun: 8`。実 feed の代表9タイトルでフィルタを検証 (提示の open-knowledge-format / Antigravity は KEEP、threat/roundup は DROP)。(3) `source-meta.ts` を同期し web build を通す。(4) `tests/source-filter.test.ts` に Google Cloud フィルタと evergreen 設定の固定テストを追加 (174 unit PASS)。(5) 完全反映には Worker 再デプロイが必要 (R-008/LL-073)。それまで本番の Knowledge には新ソースは出ない。
- **教訓**: 「この URL をキャッチして」は「その URL を feed 登録する」ではない。(a) その情報源の**正しい配信形式** (公式 RSS / Atom / 教材リポなら別の公式 blog) を探す。GitHub の教材・ドキュメントリポは releases/commits が記事に向かないことが多い。(b) feed URL は `curl` で **HTTP 200 だけでなく実際に `<item>`/`<entry>` がパースできるか**を確認する (SPA は 200 で HTML を返す, LL-086)。(c) firmwide の broad blog は必ず relevance/noise フィルタ (R-017) を title スコープで付ける (LL-081)。(d) 収集対象追加は Worker 再デプロイまで本番に出ない点を完了条件に明記する。

### LL-093: 「空白を消す」に振りすぎて殺風景化 + Astro scoped style はコンポーネント境界を跨がない
- **事象**: LL-091 で Knowledge の巨大空白を直す際、EntryCard をやめて `.knowledge-item` の**テキストだけのリスト**にした。ユーザーから「レイアウトが酷い、サムネイルもない、殺風景で見づらい」と再指摘。実際、同じグレーの箱が延々と続き視覚階層ゼロ・サムネイル無し・1280px で 1 列のみで右に大きく間延びしていた (agentic §9.5「殺風景化も禁止」に違反)。
- **根本原因**: (a) LL-091 で「縦密度を上げる=テキストリスト化」と短絡し、視覚的魅力 (サムネイル・色・階層) を犠牲にした。evergreen entry の OGP 画像保有率は 23% (5/22) しかなく「画像が無いからテキストだけ」にしたが、これは**画像が無いなら deterministic artwork を出す** (LL-064/CategoryThumb と同型) で解決すべきだった。(b) 作り直しで `KnowledgeCard.astro` コンポーネントを新設したが、その `.kg-*` スタイルを**呼び出し側の `knowledge.astro` の `<style>` ブロックに書いた**。Astro の scoped style は `[data-astro-cid-XXXX]` をそのコンポーネントのテンプレート要素にだけ付与するため、`knowledge.astro` スコープの `.kg-thumb` は `KnowledgeCard.astro` が描画する `.kg-thumb` 要素 (別 cid) に**一切適用されなかった**。結果 `aspect-ratio:16/9` が効かず thumb 高が 22px に潰れた (CSS は「存在する」が「適用されない」)。
- **対策**: (1) `KnowledgeCard.astro` を作り、全カードに **16:9 サムネイル** (実 OGP 画像 `entry.image` を `object-fit:cover`、無い/壊れたら `onerror` で `has-image` を外し**カテゴリ色グラデ + 絵文字の deterministic artwork** にフォールバック) + favicon + host + 相対時刻 + タイトル(3行clamp) + 要約(2行clamp) + カラータグを表示。(2) 2 列レスポンシブグリッド (`repeat(2,minmax(0,1fr))`, ≤620px で 1 列) で間延び解消。hover で持ち上げ。(3) **`.kg-*` スタイルは要素を所有する `KnowledgeCard.astro` 自身の `<style>` に置く** (scoped style はコンポーネント境界を跨がない)。`.knowledge-card-grid` のように呼び出し側 (`knowledge.astro`) のテンプレートに直接ある要素だけ呼び出し側に残す。(4) E2E に「各グループ先頭カードの `.kg-thumb` 高が >80px (16:9 が効いている=潰れていない)」を追加。
- **教訓**: (1) 「縦密度を上げる/空白を消す」は「装飾を全部削る」ではない (agentic §9.5: 殺風景化も禁止)。一覧カードは**サムネイル・色・視覚階層**を保ったまま compact にする。画像が無い前提のソースでも、broken thumb ではなく deterministic artwork (カテゴリ色 + 絵文字グラデ) を必ず出す (LL-064)。(2) **Astro の `<style>` は scoped で、別コンポーネントが描画する要素には適用されない**。子コンポーネントの要素のスタイルは子コンポーネントの `<style>` に書く。呼び出し側に書くと「CSS は存在するのに効かない」無言の崩れになる (computed で `aspect-ratio` が見えても要素に cid 属性が無ければ未適用)。要素の `data-astro-cid-*` 属性とスタイルのスコープ cid が一致するか、崩れたら必ず確認する。(3) UI 修正の検証は寸法実測 (thumb 高・カード高) + スクショ目視の両方を完了ゲートにする。

### LL-094: 画像が無いカードに大きな fallback artwork を出すのは逆に無駄 + image フィールドの型を確認する
- **事象**: LL-093 で「画像が無いなら deterministic artwork (16:9 の大きな絵文字グラデ) を出す」と決めたが、ユーザーから「サムネイルに画像がないのに、無駄に絵文字のデザインだけが大きく表示されていて無駄」と指摘。evergreen の 77% が画像無しなので、大きな絵文字ブロックが大量に並んで冗長だった。さらに調査で `KnowledgeCard` が `entry.image` を `<img src={entry.image}>` に直接渡していたが、**`image` は文字列でなく `{ src, origSrc, alt, width, height, source }` オブジェクト**で、画像ありカードは `src="[object Object]"` で実画像が出ていなかった (EntryCard は `entry.image.src` と `typeof img.src === "string"` で正しく扱っていた)。
- **根本原因**: (a) 「画像が無いなら必ず artwork で埋める」を一律適用したのが過剰。一覧では**画像がある記事だけサムネイルを出し、無い記事はサムネイル領域ごと省く**のが密度・情報量ともに最適。artwork は「全カードを 16:9 に揃える」ための装飾だったが、内容ゼロの 16:9 が大量に並ぶと逆に無駄スペースになる。(b) `entry.image` の型を確認せず文字列と仮定した。既存の EntryCard が `image.src` を使っていたのを見れば気付けた (横展開の確認不足)。
- **対策**: (1) `hasImage = typeof entry.image?.src === "string" && len>0` に修正し、`<img src={entry.image.src}>` にする。(2) 画像が**無い/壊れた**カードは `.kg-thumb` を**描画しない** (`{hasImage && <div class="kg-thumb">}`、`onerror` で card に `no-image` を付け thumb を `remove()`)。(3) 画像無しカードは殺風景化を防ぐため、**左端にカテゴリ色の細い 3px アクセント** + favicon 左の小さな絵文字マークだけにする (大きな artwork は廃止)。(4) 画像ありは従来どおり 16:9 サムネイル。(5) E2E を「描画された `.kg-thumb` は全て高さ >80px (=実画像、潰れ無し)。no-image カードは `.kg-thumb` を持たない」に更新。実測で画像あり4件 (naturalWidth 1920)・画像なし9件 (thumb 無し・カード高 153px) を確認。
- **教訓**: (1) fallback は「全要素を埋める」より「無いものは出さない」方が良い場合がある。一覧サムネイルは「画像がある時だけ出す」+「無い時はテキスト中心 + 小さなアクセント」が密度・情報量で優れる。装飾で 16:9 を無理に揃えると content の無い大箱が並ぶ。(2) **データフィールドの型を仮定しない**。`entry.image` のような構造体を `<img src>` に渡す前に型定義 (`data.ts` の `image?: { src: ... }`) と既存の使用箇所 (EntryCard) を確認する。`[object Object]` 系のバグは型を見れば防げる。(3) 同種 UI (EntryCard) が既にある場合、その実装の data の扱い方を横展開で参照する。

### LL-095: ナビ位置 (左/右) はサイト全体で揃える + lane rail は簡素にしない
- **事象**: ユーザーから「Timeline や Categories ページは左にナビがあるのに、arXiv や Knowledge は右にあって分かりづらい。見栄えも簡素でつまらない」と指摘。実際 Timeline/Categories は `Sidebar` (`aside.left`) が左、lane ページ (arXiv/Knowledge) は補助情報を `aside.right` に置いており、ページ間でナビ位置が左右に割れていた。
- **根本原因**: R-023 で「lane に Timeline カテゴリ sidebar を出さない」を正しく決めたが、**ナビの左右位置の一貫性**を考慮せず、lane を作るとき「補助だから右」と安易に右 rail にした。サイト内でナビ位置が割れると、ユーザーは毎ページ目線を左右に振り直すことになり摩擦になる。さらに lane rail は `side-card` にテキストを並べただけで、Timeline sidebar のようなブランド感・情報密度が無く簡素だった。
- **対策**: (1) `.layout.lane-layout` を `grid-template-columns: 264px minmax(0,1fr)` (左 rail + main) に変更し、DOM でも `aside.lane-rail` を main より前に置く。Timeline/Categories と同じ**左ナビ**に統一。`aside.right` は廃止。(2) lane rail をリッチ化: 先頭に `.lane-rail-id` (カテゴリ色グラデ背景 + 色付きアイコン + レーン名 + 説明 + 大きな件数 stat) を置き、その下に lane 固有補助 (arXiv=code meaning/paper tags、Knowledge=sources/Tip) を並べる。`--cat-color` を lane 色 (arXiv `#93c5fd` / Knowledge `#34d399`) に設定。(3) 既存の lane-layout 用 media query (LL-091 の `:not(.lane-layout)` スコープ) はそのまま活かし、≥981px=2カラム / ≤980px=1カラム + rail 非表示。E2E に「`aside.lane-rail` が main より左」「`aside.right` 0 件」「全幅で 3 カラム化なし・横スクロールなし」を追加。実測で rail left 48 < main left 336、全幅 OK。
- **教訓**: (1) **ナビゲーション位置 (左/右、上/下) はサイト全体で統一する** (NN/g の一貫性原則)。1 ページだけ違う側にナビを置くと「補助情報としては正しい」配置でも、回遊時の認知負荷になる。新ページを作るときは既存ページのナビ位置を確認し揃える。(2) サイドバー/レールは `side-card` を並べるだけにせず、ページの identity (アイコン + 名前 + 主要 stat) を先頭に置いて情報の入口にする。簡素 = つまらない。(3) UI の「分かりやすさ」はコンポーネント単体でなく**ページ間の一貫性**で決まる。レイアウト変更時は単ページのスクショだけでなく、姉妹ページ (Timeline ⇔ lane) と並べて構成が揃っているか確認する。

### LL-096: サムネ有無でカードの寸法を変えない (一覧は全カード同一レイアウト)
- **事象**: LL-094 で「画像があるカードだけ 16:9 サムネを出し、無いカードはサムネ無し」にしたところ、ユーザーから「サムネイルの有無でパネルのサイズが変わると見づらい。有無に関わらず同じレイアウトにして」と指摘。実際、画像ありカードは高さ 381px (縦 16:9 サムネ + body)、画像なしは 153px (body のみ) で、グリッド内で高さがバラバラだった。
- **根本原因**: LL-093→094 で「縦型カード + 上に 16:9 サムネ」を採り、サムネの有無でカードの**主要寸法 (高さ) が変わる**構造にした。一覧グリッドでは隣接カードの高さがバラつくと視線が乱れて読みづらい。「画像があるかどうか」はカードの寸法を決める軸にすべきでなかった。LL-094 の「無いものは出さない」を寸法まで適用したのが行き過ぎ。
- **対策**: **横型 (horizontal) カードに変更し、全カードを同一レイアウト・同一高さに統一**。`.kg-card-link` を `grid-template-columns: 116px minmax(0,1fr)` (固定幅サムネ枠 + body)、`min-height: 116px` にし、サムネ枠は**画像有無に関わらず常に存在**する。画像ありは実画像を `object-fit:cover`、画像なしは枠内に**小さな絵文字 (1.7rem) + カテゴリ色の控えめなグラデ**を出す (LL-094 の「大きな 16:9 が無駄」は枠が 116px と小さいので解消)。`.kg-card { display:flex }` + `.kg-card-link { width:100% }` でグリッド行内で高さを揃える。実測で全 13 カードが同一高さ 140px (`uniqueHeights:[140]`)、画像あり4・なし9 すべて同寸。E2E に「全 knowledge カードが単一高さ」「各カードに `.kg-thumb` が 1 つ」を追加。
- **教訓**: 一覧/グリッドのカードは、**コンテンツの有無 (画像・要約・タグ等) でカードの主要寸法を変えない**。可変要素は固定枠の中で吸収する (画像枠は常に同サイズ、中身が画像かプレースホルダーかだけ変える)。「無いものは出さない」(LL-094) は良い原則だが、**それを寸法に適用するとカード高がバラついて一覧が乱れる**。要素の出し分けは「枠内の中身」で行い、「枠の有無」で行わない。サムネ付き一覧は縦型 (サムネ上) より**横型 (サムネ左 + 固定幅)** の方が高さを揃えやすい。検証は「全カードの高さが 1 種類か」を実測する。

### LL-097: Knowledge ソースの多様性を AI 各社以外のエンジニアリング知見に広げる
- **事象**: ユーザーから「Knowledge のソースも情報も減った気がする。良さそうなデータソースを探して」と要望。実測すると evergreen は 5 ソース・40 件 (github-copilot 11 / microsoft-foundry 10 / google-cloud-blog 8 / anthropic-engineering 6 / github-blog-ai 5) で、件数は減っていないが **GitHub/Microsoft/Google/Anthropic の AI ベンダーに偏り**、AWS/Meta/Netflix のような大規模エンジニアリング/ML infra 知見が欠けていた。
- **対策 / 調査**: 候補 feed を curl で実在確認 (LL-086: HTTP 200 でなく `<item>`/`<entry>` がパースできるか)。結果: AWS ML Blog (`aws.amazon.com/blogs/machine-learning/feed/`, AI エージェント/Bedrock 実務), Meta Engineering (`engineering.fb.com/feed/`, 大規模システム/ML infra), Netflix TechBlog (Medium feed `medium.com/feed/netflix-techblog` が実 RSS。`netflixtechblog.com/feed` は HTML, LL-086) を採用。Netflix の素の URL や Uber (`Not Acceptable`)、Lyft (HTML) は不採用。Simon Willison は既に `simonw-blog` で登録済みなので重複回避。3 ソースとも per-item 日付あり (LL-045 の fetchArticleDate 不要)、実収集で AWS 8/Meta 6/Netflix 6 件を確認。AWS は AI/ML 専門 feed でノイズ無しなのでフィルタ不要、`maxEntriesPerRun` で流量制御。カテゴリは AWS=`agent-fw` (エージェント開発寄り)、Meta/Netflix=`tech-news` (engineering/industry)。`source-meta.ts` 同期、`tests/source-filter.test.ts` の evergreen 設定テストに 3 ソースを追加 (174 unit PASS)。
- **教訓**: 「ソースが減った/物足りない」要望には、(1) まず実データで現状の**ソース分布の偏り**を確認する (件数だけでなく provider の多様性)。(2) 候補は curl で実在 + パース可否を確認し (LL-086)、既存登録との重複を `grep` で確認する。(3) AI ベンダー公式 blog だけでなく、AWS/Meta/Netflix 等の**大規模エンジニアリング/ML infra blog** は evergreen 知見として価値が高い。(4) Medium ホストの企業 blog は `medium.com/feed/<publication>` が実 RSS (自社ドメインの `/feed` は HTML のことが多い)。(5) 収集対象追加は **Worker 再デプロイ**まで本番に出ない (R-008/LL-073)。デプロイ後、次の毎時 cron で該当 batch のソースが収集され `/knowledge` に蓄積される。

### LL-098: Knowledge は収集済みでも AI 要約待ちで表示されない (evergreen を要約キュー優先にする)
- **事象**: AWS/Meta/Netflix を追加・Worker デプロイ後、収集は成功 (本番データに 8 ソース・evergreen 64 件) しているのに、`/knowledge` ページは **13 件・3 ソースしか表示されない**とユーザーが指摘 (スクショ)。
- **根本原因**: `/knowledge` の `KNOWLEDGE_ENTRIES = ALL_ENTRIES.filter(evergreen)`、`ALL_ENTRIES = RAW_ENTRIES.filter(isPublishableEntry)`。`isPublishableEntry = hasGeneratedSummary && !isDeterministicFallbackEntry` なので、**実 AI 要約が完了したエントリだけ表示**する。新規収集 evergreen 64 件のうち 51 件は `summaryJa` が決定的 fallback (`このエントリは {source} から…`) のまま (AI 要約待ち)。`summaryEn` は RSS snippet で実テキストだが、`isDeterministicFallbackEntry` は **JA か EN のどちらかが pending なら fallback 扱い**にするため除外される (LL-028 の bilingual 要件の裏返し)。さらに要約キュー (`selectSummaryJobBatch`) は全 backlog (531 件) を均等ラウンドロビンで処理し **evergreen に優先度が無い**ため、cap 30/h・drain 18h で Knowledge ソースの記事が表示されるまで何時間もかかっていた (LL-087 の backlog がそのまま Knowledge 可視性に直結)。
- **対策**: `selectSummaryJobBatch` で **evergreen エントリを最優先**にした。eligible を `evergreenEligible` / `restEligible` に分け、jobs にまず evergreen を全部 (cap 上限まで) 入れ、残り枠を従来の cap-sized ラウンドロビン窓で `restEligible` から埋める。evergreen は少数 (~51 件) なので 2-3 cron で実 bilingual 要約が付き、`isPublishableEntry` を満たして `/knowledge` に出る。news backlog のラウンドロビン公平性は `restEligible` 側で維持。worker-queue test に「evergreen が news より先・重複なし・hour offset 不変で先頭固定」を追加 (175 unit PASS)。Worker 再デプロイで反映 (R-008/LL-073)。
- **教訓**: (1) 「収集済み」と「表示される」は別。表示が品質ゲート (`isPublishableEntry` = 実 AI 要約済み) を持つページでは、**収集 → 要約 → 表示**の各段で件数を確認する (`data/index.json` の raw count ≠ ページ表示 count)。(2) 一部だけ表示する**非同期 enrichment (要約キュー)** がある画面に新ソースを足すときは、その enrichment の **backlog と優先度**を確認する。優先度が無いと新ソースが backlog の最後尾に並び「収集したのに出ない」状態が長く続く。重要レーン (Knowledge) は enrichment を優先する。(3) bilingual 必須の品質ゲート (LL-028) は「片方 fallback でも除外」する。AI 要約待ちが多いと表示が痩せるので、要約 backlog (LL-087) の解消は表示品質に直結する。

### LL-099: RSS feed は最新 N 件しか返さない (ソース追加前の過去記事は構造的に収集不能) → 用語集で到達手段を補う
- **事象**: ユーザーから「[GitHub Copilot CLI が複数モデルファミリで second opinion を出す記事](https://github.blog/ai-and-ml/github-copilot/github-copilot-cli-combines-model-families-for-a-second-opinion/) がピックアップされていないのはなぜか」と質問。本番データにも現 feed にも該当記事が無い。
- **根本原因**: `github.blog` の RSS feed は **最新 10 件前後しか返さない** (過去記事は遡れない)。`github-copilot` ソースを registry に追加した時点 (2026-06) で、当該記事 (2026-04-06 公開) は既に feed の窓 (5/7〜6/16) から外れており、**収集機会が一度も無かった**。RSS の構造的限界であり、特定の URL を後から個別収集する機構も無い (Worker は毎時 feed から全件を再構築し `data/index.json` を上書きするため、手動 inject は LL-072 で次の cron に巻き戻る)。
- **対策**: (1) ユーザーには「RSS 窓の限界で個別記事の後付け収集は不可」と説明。(2) 鮮度で価値が減衰しない **AI/LLM 用語集ページ `/glossary`** を新設し (`web/src/lib/glossary.ts` = 約 50 語のキュレーション静的データ + `web/src/pages/glossary.astro`)、収集できない重要記事を**用語の一次情報リンクとして到達可能**にした (例: Rubber Duck Debugging 用語の link に second-opinion 記事を組込み)。用語集は feed 非依存の静的キュレーションなので RSS 窓の影響を受けない。プロンプト/コンテキスト/ハーネスエンジニアリング等のトレンド語を `trending` フラグでマークし、カテゴリ別・検索フィルタ付きで表示。ナビは menu-owned secondary destination (R-015)。
- **教訓**: (1) RSS/Atom feed は「最新 N 件」のスナップショットであり**アーカイブではない**。ソースを追加した瞬間に窓外の記事は永久に未収集になる。新ソース追加時は「いつから収集が始まるか (= 追加時点の feed 窓)」を意識し、それ以前の重要記事は別手段 (用語集リンク・手動キュレーション) で補う。(2) 個別記事を「なぜ出ないか」と問われたら、まず **(a) データに有るか (b) 現 feed に有るか** の 2 点を確認してから原因を切り分ける (収集ロジックのバグか、feed 窓の構造的限界かで対処が全く違う)。(3) feed で拾えない知見 (用語・ベストプラクティス・トレンド) は、feed 非依存の**静的キュレーションページ**で蓄積するのが堅い。

### LL-100: class の `display` は UA の `[hidden]{display:none}` を打ち消す → toggle/filter が無効化される
- **事象**: glossary に「カテゴリ別 / A-Z」ビュー切替と検索フィルタを実装したが、Playwright で `offsetParent` ベースに表示カード数を測ると、切替後も**両パネルが同時表示** (50+50=100 枚) され、JS の `panel.hidden = true` / `card.hidden = true` が視覚的に効いていなかった。論理的な属性カウント (`:not([hidden])`) では正常に見えたためテストを最初すり抜けた。
- **根本原因**: `.gl-stack { display:flex }` / `.gl-card { display:flex }` という **author の class セレクタ (詳細度 0,1,0)** が、ブラウザ UA スタイルシートの `[hidden] { display:none }` を上書きしていた。`[hidden]` の UA ルールも詳細度 0,1,0 だが、**author スタイルは UA スタイルより優先**されるため、`display:flex` が常に勝ち、`hidden` 属性を付けても要素が消えなかった。JS の `el.hidden = true` は属性を立てるだけなので、CSS 側で打ち消されると無効になる。前バージョンの検索フィルタも実は同じ理由で視覚的にカードを隠せていなかった (属性ベースの e2e がそれを見逃していた)。
- **対策**: `display` を class で当てる要素には、必ず `[hidden]` 変種を同梱して属性を勝たせる: `.gl-stack[hidden], .gl-group[hidden] { display:none; }` / `.gl-card[hidden] { display:none; }` (属性付きセレクタは詳細度 0,2,0 で class 単独に勝つ)。e2e は属性 (`:not([hidden])`) ではなく **`offsetParent !== null` の視覚的レンダリング数**で検証し、「非アクティブ panel が本当に消えている (表示カード数が 1 panel 分=50 で、100 でない)」を回帰ガードにした。
- **教訓**: `el.hidden`/`hidden` 属性で表示制御する要素に、`display:flex|grid|block` を class で当てると **UA の `[hidden]` が打ち消されて hidden が無言で壊れる**。`display` を持つ class には `&[hidden]{display:none}` を必ずセットにする (または `[hidden]{display:none !important}` を global reset に入れる)。表示/非表示の e2e は属性ではなく `offsetParent`/`toBeVisible`/`toBeHidden` で**実レンダリング**を見る (属性カウントは CSS 打ち消しを検出できない)。複数要素を出し分ける toggle は「合計レンダリング数が 1 ビュー分か」を数えると二重表示を一発で検出できる。

### LL-101: 「新着が追加されない」の主因は publishable-only 表示ゲート (収集済みの38%を非表示) — listable + クロス言語フォールバックで解消
- **事象**: ユーザーから「新しい記事が一向に追加されない」と報告。本番トップの Timeline は TODAY 2件 / YESTERDAY 1件 / Jun17 3件 しか表示せず、収集が止まったように見えた。実際は収集は完全に正常 (origin/main は毎時更新、直近24hで553件収集、`sourcesOk=14/14`、生データの publishedAt は Jun19=46 / Jun18=57 / Jun17=81 件)。
- **根本原因**: サイト全体が `ALL_ENTRIES = RAW_ENTRIES.filter(isPublishableEntry)` (実 AI 要約済みのみ) でフィルタしており、**AI 要約待ちのエントリ (本番 628件 / 38%) を完全非表示**にしていた。要約キューの drain (≈30/h) が intake に追いつかず backlog が増加 (LL-087 時 456件→628件)、しかも新着ほど要約待ちなので recent days が 1-3件に潰れていた。さらに pending には 2 種あった: **Type 1** (英語ソースで `summaryEn` は実在するが `summaryJa` が boilerplate=`このエントリは…`) と **真の pending** (どの言語にも実要約なし)。Type 1 は本来「英語要約を JA ビューに原文フォールバック表示」すべきだが、`summaryForLang("ja")` が boilerplate を valid とみなして返し、`summaryForLangWithFallback` のクロス言語フォールバックが発火しなかった。これが「収集済みなのに見えない」の核心 (LL-074/083/087 と同系統、最悪化)。
- **対策 (表示=Cloudflare Pages のみ・即反映)**: (1) `isListableEntry`(publishable **または** 実タイトルを持つ pending) を導入し `ALL_ENTRIES` をこれに変更 → Timeline/カテゴリ/タグに新着が即表示。(2) `summaryForLang` を `isSummaryNoise`(空/boilerplate/タイトルecho) + synthetic 拒否に修正し、`summaryForLangWithFallback` を両言語とも `summaryForLang` 経由のクロス言語フォールバックに変更 → **Type 1 は JA ビューで実英語要約を「原文EN」バッジ付きで表示**、真の pending だけ「AI要約 生成中」状態。分類 (`isPublishableEntry`) は raw フィールド参照なので不変。(3) Featured/Top-3 は既存の `!isDeterministicFallbackEntry` 自己フィルタで publishable 維持、RSS/JSON feed は `PUBLISHABLE_ENTRIES` に限定、**Knowledge レーンは publishable-only 維持** (curated・カード均一高さ LL-096・要約品質重視)。(4) 詳細ページは `summaryAbsent`(全言語で実要約なし) と `bodyIsFallback`(本文未生成) を分離し、Type 1 で英語要約 TL;DR を出しつつ boilerplate 本文は出さない。(5) `metrics.liveEntries` は publishable 据え置き (`allTimeEntries >= liveEntries` 不変条件維持)、recency 系カウントは listed ベースで実態反映。
- **対策 (スループット=要承認 Worker deploy・R-008/LL-073)**: 要約キュー (`selectSummaryJobBatch`) を evergreen 優先 (LL-098) の次に **recent 優先** (cap の半分を最新 publishedAt に予約) + 残りを round-robin (LL-076 公平性維持) に変更 → 新着が 1-2 cron で実要約化。`KV_LOOKUP_CAP` 40→80 (subrequest-bound、後に LL-152 で 40 へ戻した)、`ENQUEUE_MAX_NEW` 30→35 (KV write 840+α/day < 1000 LL-043)。
- **教訓**: 「収集された」と「表示される」は別。automated publisher が継続更新する artifact で「新着が出ない」症状は、まず **収集実態 (origin/main の毎時 commit・collectedAt 直近24h・publishedAt 分布) と表示フィルタを分けて切り分ける** (LL-083/087 と同型・多くは表示側)。`filter(isPublishableEntry)` のような品質ゲートを**サイト全体の表示母集団**に掛けると、非同期 enrichment の backlog がそのまま「新着の不可視化」に直結する。pending を隠すのではなく、(a) 実タイトルがあれば listable にして出す、(b) 片言語だけ要約済みなら他言語へクロスフォールバック表示 (原文バッジ付き)、(c) どの言語にも無いときだけ明示的な「生成中」状態、を多層で用意する。boilerplate を valid 要約として返す helper があるとフォールバックが死ぬので、表示 helper は noise を必ず空に潰す。ローカル checkout が automated data で数日遅れると鮮度依存 e2e (TickerBar LL-082) が誤検知するので、検証は `git checkout origin/main -- data/` で fresh data を入れてから行う。

### LL-102: 要約 backlog が drain しない真因は「merge 側 round-robin が 1件/時間」— enqueue 側だけ LL-076 で直し対称側を直し忘れていた
- **事象**: ユーザーから「毎回記事要約処理でスタックしている、なぜ再発防止が効かないのか」と指摘。LL-008/010/026/037/075/080/087 と要約スタック対策を重ねてきたのに backlog が ~38% に張り付いたまま。
- **計測 (推測でなく実データ)**: 直近28hの origin/main commit を追うと **realSummaryJa は +10件 (0.36件/時) しか増えていない**のに enqueue は 35件/時。`fallbackTotal` は entries と 1:1 で増加 (net-zero drain)。一方 **KV には `s:` 要約キーが 2844件**あり index の実要約 1268件より遥かに多い (= 生成済みだが未反映が大量)。KV を直接読むと実要約 (claude-opus-4.7) が入っているのに index 側は boilerplate のままのエントリが存在。
- **根本原因**: 要約パイプラインは 2 つの round-robin 窓を持つ。**(A) enqueue 窓** (`selectSummaryJobBatch`, summarizer に投げる) は LL-076 で「cap/時間」進むよう修正済み → 生成は数時間で一周。**(B) KV-lookup/merge 窓** (`worker/src/index.ts` の `rrHourOffset`, KV の要約を index に反映) は **`Math.floor(Date.now()/3600_000) % allFallback.length` で 1件/時間しか進まない**まま放置されていた → 627件を一周するのに **627時間 (26日)**。結果、summarizer は要約を生成して KV に書くが、collector がそれを読み戻す窓が crawl するため merge が 0.36件/時に律速され、KV に要約が溜まる一方で index の backlog が永久に減らない。LL-076 は対称な 2 つの窓の片方 (enqueue) だけを直し、もう片方 (merge) を見落としていたのが「再発防止が効かない」正体。
- **対策**: 両窓を単一の `roundRobinStart(nowMs, total, cap)` ヘルパー (summary-queue.ts) に統一し、enqueue と KV-lookup の両方で `(hour*cap)%total` で cap/時間進めるようにした (merge 窓は 627h→~8h で一周)。subrequest コストは不変 (読む件数は KV_LOOKUP_CAP のまま、進む位置だけ変更)。`roundRobinStart` の単体テスト (cap/時間で進む・1件/時間でない・ceil(total/cap)時間で全件被覆) を追加。Worker 再デプロイで反映 (R-008/LL-073)。デプロイ後 realSummaryJa が急増することを実測で検証する。
- **教訓**: 同じ「round-robin は cap 単位で進める」不変条件を**複数箇所**で持つときは、必ず**単一ヘルパーに集約**して対称性を担保する。片方だけ直すと、もう片方が同じバグを抱えたまま残り「対策したはずなのに効かない」になる (LL-076→LL-102 はまさにこの再発)。enrichment パイプラインの drain は「生成 (enqueue)」と「反映 (merge/lookup)」の**両方の throughput** を別々に計測する — 生成が速くても反映が律速だと net-zero になる。診断は health の集約値 (`fallbackTotal`) だけ見ず、KV キー数 vs index 反映数のような**生成済みストックと反映済みフローの差**を見る。`fallbackTotal` は summary と body の両欠落を含む混合指標なので、web 可視の「実 summaryJa あり」件数の推移を別途追う。

### LL-103: カテゴリ一覧は vendor グループ定義順でなくアルファベット順 + 絵文字アイコンにする (ナビは予測可能な順序を優先)
- **事象**: ユーザーから「サイドバーのカテゴリがバラバラ。アイコン付き・アルファベット順にしないのはなぜ」と指摘。サイドバーは vendor group (Microsoft→Anthropic→OpenAI→…) で分け、グループ内は `CATEGORY_META` 定義順、アイコンは 2 文字タイル (Co/Cl) だった。9 グループ中 5 つが 1 カテゴリのみでグループ分けの利点が薄く、順序が定義順なので予測不能に見えていた。
- **根本原因**: `CATEGORY_META` は authoring 順で、各表示箇所 (Sidebar / categories directory / about coverage) がそれをそのまま定義順で `.map` していた。絵文字は `CATEGORY_META.emoji` に定義済みだが未使用で、代わりに 2 文字 initial を表示していた。
- **対策**: `data.ts` に `CATEGORIES_BY_NAME` / `CATEGORIES_BY_SHORT_LABEL` (アルファベット順) と `shortLabel` フィールドを追加し単一ソース化。**ナビ系一覧** (Sidebar、categories の compact directory、about coverage) をアルファベット順 + アイコンに統一。ただし **Sidebar は狭い/高密度なので絵文字より 2 文字タイル (brand color) の方が読みやすい** とユーザー指摘 (スクショ: 絵文字 + sparkline + count で長い名が truncate・絵文字の視覚ノイズ) → サイドバーは 2 文字タイルに戻し、幅のある categories ディレクトリ/カード・about coverage は絵文字を維持 (アイコンの種類は面の密度で使い分ける)。categories の**詳細カード**は探索文脈のため group 構造を維持しつつ、group も group 内もアルファベット順 + 絵文字に。**活動順 (DailySummary の主要カテゴリ=件数 desc) は目的が違うので順序維持**。Knowledge ページの Sources nav は当初「出所別だから件数順」と判断したが、ユーザーが「アルファベット順? 絵文字?」とスクショで再指摘 → ナビ一覧の一貫性を優先し **Knowledge sources も A→Z + favicon アイコン** (`sourceLabel` でソート、source URL から favicon) に統一。e2e に「サイドバー 14 件が A→Z かつアイコンが非 ASCII (絵文字)」「categories directory が A→Z」「Knowledge sources が A→Z + favicon」の回帰テストを追加。
- **教訓**: 一覧の並び順は**その一覧の目的**で決める。ナビ/ディレクトリ (探す) は**予測可能な A→Z**、ダッシュボード (今の活動) は**件数/新しさ順**。レーンの source グルーピングも、ナビとして並べるなら A→Z にする (ユーザーは「一覧は基本 A→Z」を期待する — 件数順は活動ダッシュボードだけに留める)。authoring 定義順をそのまま UI に出すと「バラバラ」に見える。並び順とラベル/アイコンは `CATEGORY_META` 由来の単一ソース helper (`CATEGORIES_BY_*`) に集約し、各ページが独自に `.map(定義順)` しない。アイコンはデータに既にあるなら (emoji) それを使い、2 文字コードのような代用を出さない。LL-057 の parent-group taxonomy は categories 詳細カードで維持し、ナビ系はフラット A→Z にするという**面ごとの使い分け**で両立する。

### LL-104: 要約スタックの真因は summarizer の all-or-nothing 書き込み (body 未完で要約ごと破棄)
- **事象**: LL-102 (merge 窓修正) をデプロイしても realSummaryJa は +2/cron しか増えず drain しなかった。「毎回スタック」の核心が merge ではないと判明。
- **計測 (推測でなく実データ)**: 現行 fallback エントリ 12 件の KV を直接読むと **11 件が MISS (KV に要約なし)**。つまり生成済み要約が反映されていない (merge 問題) のではなく、**そもそも要約が生成・保存されていない (生成問題)**。summarizer /health は `incomplete summary` エラーを継続的に記録 (06:08Z 時点も)。
- **根本原因**: `worker-summarizer/src/index.ts` の `processJob` は `isCompleteCacheEntry` (**titleJa+summaryJa+summaryEn+bodyJa+bodyEn の 5 項目全部**) を満たさないと `throw` し **KV に何も書かない** (3 回の recovery/repair 試行後)。bilingual の長い body (bodyJa 240-420 字 / bodyEn 140-220 語) が最も truncate しやすく、body 生成が失敗すると**完璧な要約ごと破棄**される。dashboard は要約 (title+summaryJa+summaryEn) があれば publish できる (collector の merge 条件も summaryJa+summaryEn+titleJa で body 不要、body は deterministic fallback で埋まる R-012/R-013) のに、body のために要約を捨てていた。これで fallback エントリの大半が永久に KV 要約なし = boilerplate のまま。
- **対策**: `isSummaryComplete` (titleJa+summaryJa+summaryEn) を追加し、**要約が揃えば body 未完でも `putCacheEntry` で KV に書く**よう変更 (最終 throw 条件を `!isCompleteCacheEntry` → `!isSummaryComplete` に)。3 回の試行は引き続き完全な entry (body 込み) を狙うが、最終的に要約だけでも得られたら保存する。要約成功は body より容易なので、デプロイ後は backlog が ~11h で drain する見込み (enqueue 35/h)。単体テスト (body 空でも要約完成なら put される / isSummaryComplete の判定) を追加。Worker 再デプロイで反映 (R-008/LL-073)、デプロイ後 realSummaryJa の急増を実測検証する。
- **教訓**: 非同期 enrichment で**複数フィールドを 1 単位で生成**するとき、「全フィールド揃わないと破棄」にすると、最も失敗しやすいフィールド (ここでは長文 body) が**全体の歩留まりを支配**する。**publish に必須な最小単位 (要約) と、あれば良い付加情報 (body) を分け**、必須単位が揃ったら保存する (部分的成功を捨てない)。診断は「生成されているが反映されない (merge)」と「そもそも生成されていない (generation)」を **KV を直接読んで** 切り分ける — health の集約 backlog 値だけでは区別できない。LL-102 (merge) は正しい修正だが主因ではなかった: 1 つの症状に複数の原因が重なるとき、最初に見つけた原因で止めず**実データで効果を検証**して次の原因を追う。

### LL-105: 要約スタックの最深部は Copilot 認証失効 (IDE token expired) — `s:` KV キー 0 件で確定
- **事象**: LL-102 (merge 窓) / LL-104 (all-or-nothing 書き込み) を修正・デプロイしても realSummaryJa は +2〜3/cron しか増えず、backlog (~370〜628) が drain しなかった。collector の再デプロイで data 凍結 (06:00Z 固着) は解消したが、要約生成は依然スタック。
- **計測 (推測でなく実データ)**: SUMMARY_CACHE KV を `wrangler kv key list --prefix s:` で直接数えると **per-URL `s:` キーが 0 件** (legacy `cache.v1` blob のみ 1 件)。既存 1273 件の実要約は **すべて legacy blob 由来**で、summarizer の新規 per-URL 書き込みが **1 件も成功していない**。`wrangler tail` でライブ捕捉した 09:00Z batch の 13 job は全滅し、決定的なエラーが出ていた: **`Error: copilot 401: IDE token expired: unauthorized: token expired`** + 多数の 200-empty (`primary output was incomplete` → recovery も空 → `field repair ... missing ALL fields` → `incomplete summary`)。
- **根本原因**: `worker-summarizer` の Copilot **認証層**が失効。`resolveCopilotToken` の **token 交換は成功** (`token exchange` エラーは 0) するのに、`callCopilot` の chat 呼び出しで IDE token が `401 expired` 扱い。`s:` キー 0 = 全 job が auth で失敗 = どれだけ merge 窓や書き込み条件を直しても**そもそも生成물が KV に入らない**。LL-102/104 は正しい修正だが、その下にもう 1 層 (認証) のボトルネックが隠れていた。加えて `TOKEN_REFRESH_SKEW_MS=60s < 単一 callCopilot timeout 180s` という構造バグがあり、freshness check を通った token が**長い LLM 呼び出しの最中に失効**して 401 になりうる (1 job が最大 3 回 × 180/90/60s の呼び出しを 1 token で実行していた)。200-empty の多くも borderline-expired token に対する endpoint の挙動と見られる。
- **対策 (コード, 部分)**: (1) `TOKEN_REFRESH_SKEW_MS` を 60s → **240s** に拡大 (最長 timeout 180s を上回らせ、呼び出し中失効を防ぐ)。(2) `resolveCopilotToken(pat, forceRefresh)` を追加。(3) `callCopilot` を **token でなく pat を受け取り内部で resolve** する形に変え、**401 を受けたら cache を捨てて強制再交換し 1 回リトライ**。これで「mid-batch でトークンが失効」ケースは self-heal する。回帰テスト (401 → 強制再交換 → リトライ成功で put 1 回・retry 0) を追加。typecheck + 194 unit PASS。
- **対策 (運用, 本命)**: 上記コードは**トークンが再交換で復活する場合のみ**有効。`s:` キー 0 = 全 batch の先頭 job から失敗 = **systematic 失敗**なので、最有力原因は **`COPILOT_PAT` secret 自体の期限切れ/劣化** (GitHub が劣化 PAT に対し既に失効した IDE token を mint している)。これは秘密情報のローテーションで、エージェントは扱えない → **ユーザーが `cd worker-summarizer && npx wrangler secret put COPILOT_PAT` で有効な Copilot PAT を再設定**する必要がある。コード修正だけで realSummaryJa の増加が確認できなければ、PAT 再設定が必須。デプロイ後は `wrangler kv key list --prefix s:` が増えること・`/health` の recentIssue が消えること・realSummaryJa が cron 毎に増えることを**実測検証**してから「解消」と報告する (LL-104 の教訓: 推測で fixed と言わない)。
- **教訓**: 非同期 enrichment が「スタック」して見えるとき、ボトルネックは**層になって**いる: 表示ゲート (LL-101) → merge 窓 (LL-102) → 書き込み条件 (LL-104) → **認証 (LL-105)**。1 層直すたびに**実データ (ここでは `s:` キー数と `wrangler tail` の生エラー) で次の層を確認**する。「生成済みだが反映されない」と「そもそも生成されない」は KV を直接読めば一発で分かる。`s:` キー 0 件は「生成が 0」の動かぬ証拠で、その上流 (auth) を tail で見れば `401 token expired` に行き着く。認証失効はコードで完全には直せない (secret はユーザー資産) ので、(a) コードは token 失効に self-heal する防御 (401 リトライ + skew>timeout) を持たせ、(b) systematic 失敗時は secret 再設定をユーザーに明示する、の二段構えにする。token cache の freshness skew は**最長の単一呼び出し timeout より必ず大きく**する (skew < timeout は「check を通った token が呼び出し中に失効」する静かなバグ)。

### LL-106: 要約スタックの真因は「推論モデル × 長文本文要求」で API が choices:[] を返すこと（トークン/ヘッダは無実）
- **事象**: LL-101/102/104/105 とトークン再設定まで行っても summarizer は `s:` キーを1件も書けず（0件）、`incomplete summary` が継続。
- **誤った仮説の連鎖（教訓）**: (a)「PAT 劣化」誤り（交換は 200 成功）。(b)「copilot-integration-id ヘッダ不足」誤り（有無どちらも chat 成功）。(c)「古い ghu_ 失効」も無関係（交換成功）。実証なしに3回断定しユーザーに訂正された。
- **決定的切り分け（実 API 再現）**: `.env.local` の COPILOT_PAT（`ghu_`）で worker と同じ流れを node で再現。短いプロンプト（要約3項目, max_tokens=2000）→ 200 + 正常 JSON（finish_reason=stop）。長い本文要求（bodyJa 700-1100字 + bodyEn 500-800語）→ 200 だが `{"choices":[]}`（空）。completion_tokens が max_tokens と完全一致 + `reasoning_opaque` あり。
- **根本原因**: `claude-sonnet-4.6` は推論モデルで、応答前の reasoning トークンが max_tokens を消費する。長いバイリンガル本文を要求すると reasoning + 出力が超過し、message に到達せず `choices:[]` を返す → content 空 → `incomplete summary` → KV 書き込み0。**生成失敗でトークン認証ではない**。既存1273件は旧 inline collector(cache.v1 blob)由来で、分離後 summarizer は一度も成功していなかった。
- **対策**: `buildSummaryPrompt`（title+summaryJa+summaryEn のみ、本文なし）を追加。processJob を「1回 + 不足なら1回 retry、isSummaryComplete で保存」に簡素化（3段チェーン廃止）。本文は collector が deterministic 補完(R-012)。デッドコード削除、テスト書き換え、194 unit PASS。
- **教訓**: (1) 推論モデルは max_tokens を reasoning で消費する。出力契約を短く保ち、長文と要約を別呼び出しに分ける。`completion_tokens==max_tokens` かつ `choices:[]` は reasoning 枯渇の固有シグネチャ。(2) 推論で根本原因を断定しない（Hook 4）。実トークンで実 API を再現して初めて真因に到達。HTTP 200 でも choices 空なら usage/finish_reason/reasoning_* を見る。(3) 多層症状は各層を実データで潰し次の層を実測する。(4) トークン種別: ghu_=user-to-server(~8h失効/refresh token必要), gho_=OAuth App(Copilot交換404のことあり), ghp_=classic PAT。

### LL-108: 「s: キー 0 件」は wrangler の local vs remote の罠 (--remote 必須)。summarizer は最初から正常だった
- **事象**: 引き継ぎでは「summarizer が per-URL KV キー (s:) を 1 件も書けていない (0 件)」が最大ブロッカーとされ、LL-101〜106・トークン再設定まで投じられた。だが実際は remote KV に **2879 件の s: キー**が存在し、summarizer は正常に要約を書き続けていた (確認した AWS Bedrock エントリの cachedAt は調査中の /run 直後=12 分前)。
- **根本原因**: `wrangler kv key list/get/put` は **デフォルトで LOCAL (miniflare) の KV を見る**。`--remote` を付けないと、デプロイ済み Worker が書く本番 remote KV ではなく、空のローカル KV を読む。引き継ぎ・前セッションの `wrangler kv key list --namespace-id=... --prefix s: | grep -c name` は `--remote` 無しで実行され、ローカルの 0 件を「summarizer が書けていない」と誤認していた。`put` 時に wrangler が "Use --remote if you want to access the remote instance." と警告して発覚。
- **対策**: KV 診断は必ず `--remote` を付ける。`wrangler kv key list --remote --namespace-id=6d67debb... --prefix s: | grep -c name` で 2879 件を確認。issue marker も remote では 404 (失敗記録なし=正常)。これで「summarizer が壊れている」前提が崩れ、真の問題 (LL-107: 完了判定のミスマッチ) に到達した。
- **教訓**: (1) **wrangler の KV/D1/R2 コマンドは `--remote` 必須**。付けないと本番ではなくローカル emulation を見る。「0 件/空/存在しない」を本番の事実と扱う前に測定方法を疑う (Hook 5 不在断定ゲート: 「0 件」断定の前に検証手段の正しさを確認)。(2) 引き継ぎの前提 (「X が壊れている」) を鵜呑みにせず、まず実 remote 状態を再測定する。前提が測定アーティファクトのことがある。(3) 「失敗もしないが成功もしない」(outcome ok・logs 空・例外なし・KV 書き込みなし) の矛盾は、見ている KV が書き込み先と違う (local vs remote、別 namespace) を強く示唆する。

### LL-107: 要約バックログが drain しない真因は「本文必須の完了判定 vs 要約のみ生成」のミスマッチ
- **事象**: LL-106 で summarizer を要約のみ生成に変えた後も summaryQueueBacklog が 628 (38%) に張り付き、収集済み記事の多く (348 件で日本語要約が fallback) が決定的 fallback のまま。remote KV には 2879 件の実要約 (s: キー) が存在し、summarizer は正常稼働していた (LL-108)。
- **根本原因**: collector (harness) の完了判定 `needsGeneratedContent` と enqueue 適格判定 `hasRealCacheEntry` (worker/src/summary-queue.ts) が **bodyJa/bodyEn の存在を必須**にしていた。LL-104/LL-106 で summarizer は要約のみ (titleJa+summaryJa+summaryEn、body は空) を書くよう変えたのに、完了判定側は旧来の「本文も必須」のまま。結果、要約が完成済みのエントリ (280 件) も「未完了」と判定され続け、毎時 enqueue/KV-lookup の枠を浪費。真に未要約の 333 件 (cline の per-commit release tag や新規 AWS/GCP evergreen) が枠を奪い合い、永久に drain しなかった。本文は R-012/R-013 で deterministic 補完される設計 (LL-106 で確定) なので、本文を「生成完了」の条件にするのは矛盾。
- **対策**: `needsGeneratedContent` を「実 summary (summaryJa+summaryEn が非空・非 fallback) を欠くか」だけで判定するよう変更 (body チェックを削除)。`hasRealCacheEntry` も summarizer の `isSummaryComplete` と同じ契約 (titleJa+summaryJa+summaryEn、model≠deterministic-fallback) に揃え、body 要求を削除。実データで pool が 628→348 に縮小 (280 件の summary 完了エントリを解放) を確認。unit 196 PASS / typecheck PASS。harness Worker の再デプロイで反映 (R-008/LL-073)。デプロイ後は remote の summaryQueueBacklog が 348 付近へ下がり、以降 drain することを実測確認する。
- **教訓**: 非同期 enrichment の「生成」側を変えたら、「完了判定」側も同じ契約に揃える (生成=要約のみなら、完了=要約のみ)。生成器と判定器で必須フィールドがずれると、生成完了済みのアイテムが永久に未完了扱いになり backlog が drain しない (LL-104 の「生成と判定の非対称」族)。完了判定を変えるときは実データで pool サイズの before/after を測る。

### LL-109: Copilot device-flow の ghu_ は長命でトークン自動更新は不要だった（「8h 失効」は誤前提）
- **事象**: ユーザーが「COPILOT_PAT (ghu_) は ~8h で失効する」前提で、トークンの定期自動更新（当初 launchd、その後「Mac 常時起動でないのでクラウド側で自走」）を要望し、PR #107 で launchd ツールまで作成した。
- **検証（推測でなく実機）**: device flow probe を実行（client_id=`Iv1.b507a08c87ecfe98`、editor Copilot GitHub App）。結果: access_token は `ghu_`(40 char)、**`expires_in` フィールドが無い（= 長命/無期限）**、**refresh_token は発行されない**、Copilot 交換は 200。加えて summarizer は 2026-06-19〜23 の 4 日間連続で s: キー（実要約）を書き続けており、トークンが失効していない実証もあった。
- **根本原因**: GitHub App の user-to-server token は「Expire user authorization tokens」設定が **有効な時だけ** ~8h で失効し refresh_token を伴う。editor Copilot app はこの設定が無効 → ghu_ は**長命（失効しない）**ので refresh_token も発行されない。短命なのは Copilot 交換で得る **IDE token (`/copilot_internal/v2/token`, ~30min)** のみで、これは worker が毎回交換して自動更新済み（resolveCopilotToken）。LL-105 の "IDE token expired" 401 はこの IDE token の話で、ghu_(COPILOT_PAT) の失効ではなかった。両者を混同していた。
- **対策**: トークン自動更新インフラ（launchd / cloud refresh）は **作らない・不要**。COPILOT_PAT は長命 ghu_ のまま運用（手当て不要）。PR #107（launchd ツール）は close する。device-flow token の寿命は **`expires_in` の有無で判定**する（無ければ長命）。クラウド refresh は「refresh_token あり + client_secret 無し更新可」が前提だが、そもそも refresh_token が出ない＝その前提が崩れる＝不要。
- **教訓**: 「トークンが失効する」という前提こそ実機検証する（LL-106 と同型の「推測で作らない」）。`ghu_=~8h失効` は GitHub App の token-expiration 設定依存で普遍ではない。`expires_in` の有無が判定基準。短命な IDE token と長命な ghu_ を分けて考える。要望の背景前提（「失効するから更新が要る」）が誤っていれば、求められた実装より「不要」が正解になりうる。4 日連続稼働の実績が長命トークンの動かぬ証拠だった。実装を作る前に数分の検証 probe を回す価値は大きい（PR #107 の launchd 実装は前提誤りで無駄になった）。

### LL-110: 増分 stats の totals も clamp する（allTime が live 件数を下回り CI red）
- **事象**: `data-schema.test.ts` の `stats.totals.allTime >= entries.length` が失敗。origin/main の最新データで `allTime=1312 < entries=1662`（allTime が約 350 件**過少**）。`last30d=3047` とも整合せず（allTime < last30d は論理矛盾）。毎時の harness データ commit でこのテストが落ち続け **main CI が red** になっていた。LL-109 の doc push もこのテストでブロックされて発覚。
- **根本原因**: worker の `buildIncrementalStats` が totals を増分式 `existing - removed + added` で維持している（LL-036 の差分 stats）。LL-085 で `bySource.last30d` は clamp 済みだったが、**`totals` (allTime/last30d/last7d/last24h) は clamp していなかった**。多数 run の累積誤差で `allTime` が drift し、論理下限（live 件数・last30d）を下回った。`allTime` は「全期間累計（live ⊆ allTime）」なので live 件数を下回るのは不変条件違反。
- **対策**: `buildIncrementalStats` に `liveCount` (finalEntries.length) を渡し、totals を論理不変条件で clamp: `last7d=max(raw,last24h)`, `last30d=max(raw,last7d)`, `allTime=max(raw,last30d,liveCount)`。LL-085 と同じ「生成器側で clamp」方針。`tests/worker-stats.test.ts` で clamp を検証し、worker 再デプロイ + `/run` で main の stats.json を再生成して `allTime>=entries` を実測確認する。
- **教訓**: 増分集計のカウンタは**全て** drift する前提で、生成時に論理不変条件（A>=B>=C, X>=下限）を clamp で強制する。LL-085 は `bySource` だけ直して `totals` を見落としていた（同じ不具合族の取りこぼし — 不変条件の clamp は**全カウンタに**適用する）。data artifact の不変条件は test（検知）だけでなく生成器（予防）にも入れる（LL-027/085 と同型）。

### LL-111: GitHub API fetch に timeout が無く、publish 中の hang が "stuck pre-publish" を生む
- **事象**: Worker Health workflow が断続的に fail。harness `/health` が 503 / `cron appears stuck after pre-publish heartbeat (104m old)` を返す。data commit に数時間の空き（例: 08:00→12:00 UTC で 09/10/11 が欠落）。次の正常 cron で自然回復するため恒久原因が見えにくかった。
- **根本原因**: `worker/src/index.ts` の GitHub API helper (`ghGetFile` / `ghGetFileRaw` / `ghJson` → `ghCommitFiles`) と `resolveCopilotToken` が **bare `fetch`（timeout 無し）**だった。publish フェーズ（archive 読み込み + Git Data API commit）中に GitHub が hang すると `fetch` が無限待機し、Cloudflare が invocation を **catch 不能なまま wall-time で kill** する。`scheduled()` の `catch` が走らないので `writeFailureHeartbeat` が呼ばれず、直前の "pre-publish" heartbeat が更新されないまま 30 分（`HEALTH_PREPUBLISH_STUCK_MS`）を超えて "stuck" と判定される。collector（rss/anthropic）は 8s timeout を持っていて collection 側は保護済みだったが、**後から足した GitHub helper だけ timeout が抜けていた**（横展開漏れ）。pre-publish heartbeat はコレクション後・publish 前に書かれるので、stuck の名指しどおり stall は publish フェーズで起きていた。
- **対策**: `fetchWithTimeout`（AbortController で hang を throw に変換）と `ghFetch`（timeout + 429/5xx・no-response の retry 2 回 + backoff）を追加し、`ghGetFile`/`ghGetFileRaw`/`ghJson` を `ghFetch` 経由、`resolveCopilotToken` を `fetchWithTimeout` 経由にした。これで (a) hang は 15s で throw → `scheduled` catch → error heartbeat → 次 cron が clean に retry（多時間 stuck が消える）、(b) 一過性の GitHub blip は **cron 内 retry で回復** → error heartbeat すら出さず health が flapping しない。Git Data API の retry は冪等（blob/tree は content-addressed、orphan commit は GC、ref PATCH は同 sha で no-op）なので安全。`evaluateHarnessHealth` は変更不要（一過性は retry で吸収、恒久障害のみ error）。`tests/worker-github-fetch.test.ts` に retry/timeout の単体テストを追加。Worker は Git Integration 非対象（LL-073）なので明示承認のうえ再デプロイして実反映する。
- **教訓**: 外部 API の bare `fetch` は「失敗」より「hang」が怖い。hang は Cloudflare の wall-time kill を誘発し、**catch されない = error heartbeat も残らない**ので、監視上は "stuck" や原因不明の stale として現れる。全ての外部 `fetch` に AbortController timeout を必須化し、I/O 待ちを bounded にする。同種の helper が複数（collector は timeout 有り、GitHub helper は無し）あるときは、**低レベル fetch helper を追加・変更したら timeout の有無を横展開チェック**する。timeout で throw に変換すれば、既存の `catch` → failure heartbeat → 自動 retry の仕組みがそのまま効く。flapping を「health 判定を緩める」で隠さず、retry で**根本（一過性失敗）を吸収**してから、恒久障害だけ alert する設計にする。

### LL-112: CI サイズ超過と「AI 要約が出ない」体感は同じ filler body が根源 — summary-first で両方解消
- **事象**: ユーザーから「GitHub Actions がずっと Failed」「記事の AI 要約が一向に出てこない」と 2 つの不満。調査すると (a) CI の `unit` job が `data artifact サイズ予算`(`tests/data-schema.test.ts`)で `data/index.json` = 8.12MB > 8MB により毎時 Worker push のたび red、(b) 要約自体は**実は 100% 本物**(全 1726 件で `summaryJa` pending 0 件、本番 `/metrics.json` も `fallbackPercent:0`/`summaryQueueBacklog:0`)だった。LL-101〜108 の修正は成功していた。
- **根本原因**: 両問題の根源は同一の**決定論的 filler body**。LL-106 で要約のみ生成に切替えた後も、collector の `applyDeterministicContentFallback` が空 body を filler (`...は ... 領域の更新です` / `completed from the existing summary and collection metadata`) で埋め続けていた。この filler が: (1) index.json の **43%(1.67MB)** を占めサイズ予算を超過、(2) 記事詳細で実要約の下に「**※ 本文は近日中に AI が生成して差し替わります**」と表示し続ける(本文 AI 生成は廃止済みなので**永遠に果たされない約束**)、(3) `isDeterministicFallbackEntry` が body needle を見ていたため**実要約を持つ 746 件(43%、最近の記事はほぼ全部)を非 publishable 化**し Featured/Top/feed から除外していた。ユーザーは「カードに要約は出るが、記事を開くと永遠に生成中」「最新が目立つ枠に出ない」を「AI が動いてない」と認識していた。LL-107 で worker 側の判定 (`needsGeneratedContent`/`hasRealCacheEntry`) は要約のみに直したが、**web の `isDeterministicFallbackEntry` と collector の body 生成、記事詳細の本文約束が body 前提のまま残っていた**(横展開漏れ)。
- **対策 (summary-first / ユーザー承認のうえ採用)**: (1) **collector**: `applyDeterministicContentFallback` の body filler 生成を停止 (`buildFallbackBody` 削除、body は空のまま)。(2) **web 分類**: `isDeterministicFallbackEntry` から body needle を除去し**要約のみ**で判定 → 実要約エントリが publishable に。本文表示専用に `hasRealBodyContent` を新設 (実 body のみ true、空/filler は false)。(3) **記事詳細**: 偽の「近日中に生成」を廃止。実 body があれば従来どおり prose 表示、無ければ要約を主役にし「AI 要約ダイジェスト + 元記事で全文を読む」リンクを出す。(4) **data 一次修復**: `scripts/strip-filler-body.mjs` (`npm run body:strip-filler`) で既存 index の filler body 746 件を空化 (8.12→6.44MB)。実 AI body 980 件は保持。(5) **metrics**: 全件 publishable 化で `liveEntries` が archive 由来 `allTimeEntries` を超え `allTimeEntries>=liveEntries` (LL-110) を破ったため `allTimeEntries=max(archive, live)` に clamp。(6) **KnowledgeCard**: 全件 publishable で evergreen カードが増え、`min-height` 由来の高さばらつき(tags 有無・タイトル行数)が露呈 → `height:152px` 固定 + title/sum 2 行 min-height で uniform 化 (LL-096 の意図を fixed-height で担保)。(7) **tests**: data-schema の body 必須ゲートを「filler body が残っていない」ゲートに、worker-content-fallback/web-data/e2e を summary-first に更新。R-012/R-013 を「要約必須・本文任意」に改訂。
- **教訓**: (1) ユーザーの「AI 要約が出ない」は要約の有無ではなく、**記事詳細の偽の生成予告**と**目立つ枠からの除外**が体感の正体だった。「データ上は要約 100%」と「ユーザー体感」を分けて、実際に詳細ページを開いて確認する (LL-074 系)。(2) 設計変更 (LL-106: 要約のみ生成) をしたら、その前提に依存する**全箇所**(生成・分類・UI 文言・テスト・ルール)を端から端まで横展開で揃える。1 箇所 (worker 判定) だけ直すと、別箇所 (web 分類・UI 約束・collector 生成) が古い前提のまま残り「対策したのに体感が変わらない」になる (LL-076→102, LL-104→107 と同型の非対称バグ)。(3) **果たせない約束を UI に出さない** (agentic §4.7): 「近日中に生成」のような未来の約束は、その機能を廃止したら即座に撤去する。fallback は安全網であって完了状態ではない。(4) 自動生成物の不変条件 (`allTime>=live`, カード uniform 高さ) は、母集団 (publishable 件数) が変わると露呈する。分類ロジックを変えたら依存する不変条件を再検証する。(5) e2e job は `needs: unit` なので unit が red の間は e2e が走らず、**latent な e2e 失敗 (Knowledge 高さ) が隠れる**。CI を緑に戻すと隠れていた失敗が出るので、unit 修復と同時に e2e 全体を回す。

### LL-113: スクロールリビールは 1 要素に 1 機構だけ — IntersectionObserver と scroll-driven animation を二重がけしない
- **事象**: ユーザーから「PC でスクロールしたとき記事パネルの表示が遅い。パネルの半分以上の余白が出ないと表示されない」と指摘。Timeline の記事カードが、ビューポートに入ってもすぐにフェードインせず、かなりスクロールが進むまで薄いままだった。
- **根本原因**: 同一の記事カード `<article class="card" data-reveal="card">` に **2 系統のリビール機構が同時適用**されていた。(a) `Portal.astro` の `[data-reveal]` IntersectionObserver (`opacity:0`→`.is-visible`、`rootMargin:"0px 0px -10% 0px", threshold:0.08` で**フォールド上端から10%上がるまで発火しない**)、(b) `portal.css` の `.timeline-section .card` scroll-driven animation (`animation-range: entry 0% entry 42%`、`@keyframes card-scroll-reveal` で opacity 0.72→base)。Chrome/Edge (PC) は scroll-driven をネイティブ対応するため両方走り、CSS animation が base style を override する仕様上、**scroll-driven の opacity がカードを支配し、カードが 42% スクロールインするまで不透明化が完了しない**。これが「半分以上余白が出ないと出ない」体感の主因。Firefox は scroll-driven 非対応で IntersectionObserver だけ効くので、ブラウザ間で挙動も食い違っていた。
- **対策**: scroll-driven 機構を撤去し **IntersectionObserver の one-shot リビールに一本化**。(1) `portal.css`: `@supports (animation-timeline: view())` 内の `.timeline-section .card` ブロックと `@keyframes card-scroll-reveal` を削除、reduced-motion の `animation:none` リストから `.timeline-section .card` を除去。(2) `Portal.astro`: observer を `{ rootMargin:"0px 0px 12% 0px", threshold:0 }` に変更し**カード上端がフォールドに入る手前 (12%リード) で即発火**。(3) `.is-visible` トランジションを `0.56s`→`0.4s`、stagger を `35ms`→`22ms` にしてキビキビ化。modern-web-guidance の `scroll-entry-exit-effects` ガイド (R-014) は「native 対応では scroll-driven、非対応では IntersectionObserver フォールバック、**両方を同一要素で走らせない**」とするが、今回ユーザーが求めるのは「スクロールしたら即出る」one-shot なので、全ブラウザ対応の IntersectionObserver に寄せる判断が正当。Playwright 実測で、カード上端がフォールド下 36px (まだ非表示) の時点で既にリビール開始 (opacity 0.13)、上端が視界に入った直後に opacity 1.00 を確認。`[data-reveal]` の `opacity:0` base は `html.motion-ready` (JS 付与) スコープなので JS 無効/reduced-motion 時は常時表示で安全。
- **教訓**: スクロールリビールは **1 要素 1 機構**を厳守する。IntersectionObserver (JS、全ブラウザ、one-shot 向き) と scroll-driven animation (CSS、Chromium 系のみ Baseline、連続スクロール連動向き) を**同じ要素に二重がけしない** — CSS animation が base/JS スタイルを override し、ブラウザ間で挙動が割れ、発火タイミングが遅く感じる。「スクロールしたら即表示」が要件なら IntersectionObserver、「スクロール量に連動して変化」が要件なら scroll-driven を選び、**どちらか一方**にする。one-shot リビールの「遅い」は (a) observer の `rootMargin` を負値 (フォールドより内側で発火) にしている、(b) 競合する scroll-driven animation が居る、の 2 つを疑う。発火を早めるには `rootMargin` の下端を**正値** (`0px 0px 12% 0px` = フォールド手前で先読み発火) にする。UI モーション修正は印象でなく Playwright で「要素上端のフォールド相対位置 vs opacity/is-visible」を実測して回帰を防ぐ (R-021)。

### LL-114: ページ別の max-width ハードコードはレイアウト drift を生む — 基底から継承して単一情報源にする
- **事象**: ユーザーから「記事ページ (`/e/[id]`) と Dashboard ページ (`/`) でサイドバーと中央パネルの幅が違う。記事ページの方が中央パネルが広くて良いので合わせてほしい」と指摘。実測すると Dashboard はワイド画面でキャンバス全体が中央寄せで両側に大きな余白が出て「狭く」見えていた。
- **根本原因**: 両ページとも同じ `.layout` (sidebar + main grid, `max-width:1440px`) を使うのに、Dashboard だけ `.home-layout` で `max-width:1180px` を**ページ別にハードコード上書き**していた。記事ページは `.layout` の 1440px を使うのでワイド画面いっぱいに広がり sidebar が左寄せ。Dashboard は 1180px で中央寄せのため、同じ sidebar 幅・同じ grid なのに「中央パネルが狭い」体感になっていた。ユーザーの「記事ページの方が中央パネルが広い」は視覚的には正しいが、技術的には Dashboard の main **カラム**自体はむしろ広かった (right rail が無いため)。真因は「キャンバス全体の max-width 上限」がページ別にずれていたこと。
- **対策**: `.home-layout` から `max-width:1180px` を**削除**し、基底 `.layout` の 1440px を継承させた (`grid-template-columns: 232px minmax(0,1fr)` は維持し right rail 無しの 2 カラムは保つ)。1440 を再ハードコードせず「継承」にしたのは、将来 `.layout` の canvas 幅を変えたとき両ページが自動追従し、**単一情報源**になるため。Playwright で 1512/1440/1280/1100/760px を実測し、両ページが同一キャンバス幅・同一 sidebar 左位置・横スクロール無し・モバイル単一カラム化を確認。
- **教訓**: 同じレイアウト基底を共有するページで「幅が違う」と言われたら、ページ別の `max-width` / `width` ハードコード上書きを疑う。差分を修正するときは**別の固定値を再ハードコードせず基底から継承**させ、単一情報源にする (LL-022/032/083 の「単一情報源」原則と同型)。レイアウト幅の体感差は印象でなく Playwright で複数 viewport の canvas/sidebar/main の bounding box を実測して切り分ける (R-021)。「中央パネルが狭い」の正体が main カラム幅ではなくキャンバス全体の中央寄せだった、のように体感と実測がずれることがある。

### LL-115: 記事全文(本文)の AI 生成は index ではなく別ファイル化 + クラウド常時生成 (body-file architecture)
- **事象**: LL-112 で本文を summary-first 化し「本文は近日中に生成」の偽予告を撤去したが、ユーザーは「記事が要約されない (= 全文の AI 本文が出ない) のは不満。クラウドで常時生成してほしい」と要望。LL-106 で本文 AI 生成を廃止したのは「Cloudflare Worker の 30 秒制限に長文が収まらない」と理解していたが、これは**不正確**だった。
- **根本原因 (実 API で再検証)**: (1) LL-106 の真因は CPU/wall-time 制限ではなく、**`claude-sonnet-4.6` が日本語長文を要求されると推論ループに入りトークン予算を全消費して空 (`choices:[]`) を返す**ことだった (実測: 日英まとめて 1 回要求 → 空。英語のみ → 4218字 OK)。`claude-opus-4.8` は日英とも長文を生成できる (JA 984字/23s, EN 4705字/28s, reasoning=max でも 924字/29s で finish=stop)。(2) Cloudflare Worker のコストは **CPU 時間のみ**で、`await fetch(LLM)` の応答待ち (20-29s) は I/O であり **CPU 時間に算入されない = 課金・30s 制限に当たらない** (LL-037/038 の Queue が実証済み)。つまり「処理時間が長い ≠ Cloudflare コスト増」。トークン消費は Copilot サブスク内。(3) よって長文本文のクラウド常時生成は技術的に可能。ただし全 ~1740 件にフル本文 (1記事 2-4KB) を index.json に戻すと再び 8MB 予算超過 (LL-112 の逆戻り) になるため、**本文は index と分離して別ファイル化**が必須。
- **対策 (Phase A: 別ファイル化基盤・本 LL)**: (1) `data/bodies.json` (`{ generatedAt, count, bodies: { [id]: {bodyJa, bodyEn, model, generatedAt} } }`) を本文の単一情報源に新設。`scripts/migrate-bodies-to-file.mjs` (`npm run body:migrate`) で既存 index の実本文 979 件を移行し index から strip (index 6.46MB→3.14MB、bodies.json 3.46MB)。(2) web は `web/src/lib/bodies.ts` の `bodyForEntry(id)` で本文を読む。記事詳細 `e/[id].astro` は本文があれば prose、無ければ summary-first ダイジェスト + 原文リンク。`data.ts` から `hasRealBodyContent` を撤去 (本文は entry でなく bodies.json 由来に)。(3) collector は publish 時に index entry の `bodyJa`/`bodyEn` を必ず空にする (stale `s:` cache の旧 body 混入で index 再肥大化を防ぐ, LL-073 family)。`entriesEqual` 比較も body-free な `indexEntries` 基準に。(4) `tests/data-schema.test.ts` を「index は本文を持たない」+「bodies.json スキーマ/filler 無し/10MB 上限」ゲートに更新、`tests/web-bodies.test.ts` 新設。R-012/R-013 を body-file architecture に改訂。
- **対策 (Phase B: クラウド生成・別 PR)**: 新 KV `BODY_CACHE` + 新 queue `tech-dashboard-body` + 新 consumer worker `worker-body` (opus-4.8 reasoning=max、JA/EN を 2 回に分けて呼ぶ — 日英まとめは推論ループ再発リスク)。collector が本文未生成エントリを enqueue し、`b:` KV を bodies.json に merge。安定稼働中の summarizer (LL-108) は触らない。KV write 1000/日 (LL-043) を独立 namespace で確保、backfill は ~1-2 日で drain。
- **教訓**: (1) 「できない」と諦めた設計判断 (LL-106: 本文 AI 生成廃止) は、その**根拠を実 API で再検証**する。真因は「Worker の時間制限」ではなく「推論モデルが日本語長文で空を返す」+「モデル選択」だった。推論で根拠を断定せず実測する (Hook 4)。(2) **Cloudflare Worker のコスト軸を正しく理解する**: 課金・制限は CPU 時間であり、LLM/外部 API の応答待ち (I/O) は算入されない。「処理に時間がかかる = コスト増/制限超過」は誤り。重い JSON parse/集計のような実 CPU だけが 30s 制限に当たる (LL-037)。(3) 自動生成物 (本文) を足すときは**サイズ予算 (LL-112)** を最初に設計する。index に戻すと CI 再 red なので、index と分離した別ファイル + capped storage にする。(4) 大規模機能は CI 安全な単位で**フェーズ分割** (Phase A=基盤・無害、Phase B=生成) し、PR ごとにレビュー・ロールバック可能にする (agentic §1.2/1.3)。

### LL-116: 非同期 enrichment の「生成」と「反映 (merge)」は同一選択で対称化する (本文が生成されるのに反映されない)
- **事象**: body-file Phase B (LL-115) デプロイ後、worker-body は opus-4.8 で本文を生成し `b:` KV に 40 件書けていた (生成は稼働) のに、`data/bodies.json` は 926 件すべて `legacy-import` のまま = **新 opus 本文が 0 件 merge** されていなかった。`wrangler tail` で 22:00 cron は `body pipeline: enqueue=20, merged=0` を確認。
- **根本原因**: collector の `runBodyPipeline` で **enqueue と merge-lookup が別々の選択窓**を使っていた。enqueue は `selectBodyJobBatch` (recent 優先 + round-robin)、merge-lookup は `roundRobinStart` 由来の純 round-robin 窓。両者は同じ `needing` 集合上の**異なる選択**なので、enqueue→生成された entry を merge 窓が読みに行かず、生成済み本文が `b:` KV に滞留して bodies.json に入らない。LL-102 (要約の enqueue 窓と merge 窓の非対称) と完全に同型の再発。「生成 (enqueue→worker)」と「反映 (merge-lookup)」は別 throughput で、片方だけ速くても net-zero になる。
- **対策**: merge と enqueue で **`selectBodyJobBatch` の単一選択を共有**する。各 cron で recent+RR の選択を 1 回作り、その URL 群の `b:` KV を読んで hit を bodies.json に merge、miss を enqueue する。これで「最新 entry は毎 cron 必ず lookup される」→ worker が生成した次の cron で必ず merge される。`tests/worker-body-pipeline.test.ts` に selectBodyJobBatch の決定性 (同入力・同 nowMs で同一選択) テストを追加。collector 再デプロイで反映 (R-008/LL-073)。
- **教訓**: 非同期 enrichment パイプラインで「生成する側 (enqueue)」と「結果を取り込む側 (merge/lookup)」が**別々の選択ロジック**を持つと、生成物が滞留して反映されない (LL-076→102→116 と 3 度目の再発)。**生成対象の選択と反映対象の選択は同一関数・同一引数で対称化する**のが唯一の恒久対策。診断は集約 health 値 (enqueue 数) でなく、「生成済みストック (`b:` KV キー数)」と「反映済みフロー (bodies.json の新 model 件数)」の**差**を実測して気付く (LL-102 と同じ切り分け)。新しい round-robin/選択窓を足すたびに「これと対になる窓は同じ選択か」を必ず確認する。

### LL-117: クラウド enrichment の backlog が遅いときは「同一 worker contract のローカル一括 backfill」で加速する (body-file は additive merge なので安全)
- **事象**: body 生成パイプライン (LL-115/116) は稼働していたが、クラウド cron レート (~20件/cron、KV write 予算 LL-043 に制約) のため 785件の backlog を埋めるのに ~1-2 日かかり、ユーザーが「現在までの記事で本文が出てこない、バックフィルされないのか」と不満。実測で live 1740件中 本文あり 955件 (54.9%)、最新40件は 31件埋まる一方、41-200位の「数日前の記事帯」がほぼ空白 (recent 優先選択が newest を埋め、中間が starve)。
- **根本原因**: クラウド backfill のレートは設計上の安全弁 (cron 毎の enqueue cap・KV write budget・subrequest) に縛られ、大量 backlog の一括処理に向かない。worker-body は ~120/hr 処理できるのに collector の enqueue cap (20/cron) で starve していた。
- **対策**: `scripts/backfill-bodies.mjs` を作り、**worker と完全に同じ contract** でローカル一括生成: prompts は `worker/src/body-generate.ts` (buildBodyPromptJa/En, cleanBodyText)、merge は `worker/src/bodies-file.ts` (mergeBodies), model は claude-opus-4.8 reasoning=max temperature 0.3 (worker-body と同一) を **import して再利用** (重複実装せず drift を防ぐ。tsx で .ts を直接 import 可)。生成は gitignored cache (`data/_body-backfill-cache.json`) に増分保存して中断時 resume 可。concurrency 8 で ~6件/min (JA+EN 各 opus 呼び出し)、783件を ~2.2hr。クラウドの cron/KV/subrequest 制約を一切受けない (ローカル Copilot 呼び出しは KV write budget に無関係)。
- **LL-087 との関係 (なぜ今回は安全か)**: LL-087 は「automated publisher が継続更新する artifact のローカル一括 drain は巻き戻し危険」と警告した。今回が安全なのは **body-file architecture (LL-115) で bodies.json が index.json と分離され、collector も script も `mergeBodies` (additive・非 live のみ prune) で書く**から。commit 直前に `git checkout origin/main -- data/bodies.json` で**最新 main の bodies.json に cache を再 apply** すれば、生成中に cloud が足した本文も保持される (clobber しない)。summary の LL-087 は index.json 全体が巻き戻る構造だったが、body は additive merge なので局所的・冪等。
- **教訓**: クラウド非同期 enrichment の backlog が「正しく動いているが遅すぎてユーザーが不満」のとき、(a) クラウドの cap を上げる (KV/subrequest 予算内) か、(b) **同一 contract のローカル一括 backfill** で加速する、の 2 択。(b) は worker のロジックを**コピーせず import 再利用**して出力の drift を防ぎ、**additive merge + 最新 artifact への再 apply** で automated publisher との race を無害化する。分離された capped storage (bodies.json) は index と違いローカル backfill と相性が良い。「遅い」と「壊れている」は別問題 — まず実測で coverage 分布 (最新/中間/古い) を見てから加速手段を選ぶ。

### LL-122: Timeline の「記事パネルが間延び」は右 rail 不在 — 既存の孤立 CSS を再利用し全 timeline 面に rail を設置
- **事象**: ユーザーから「timeline 画面は右サイドバーが無いので記事パネルが間延びして見える。右側サイドバーを設置しないか」と指摘。実測すると 1440px で home の main カラムが ~1130px まで広がり、記事カードが全幅に伸びて右境界が無く、視線の終端が定まらない「間延び」状態だった。さらに調査で `/page/[n]`・`/t/[tag]`・`/t/[tag]/page/[n]` は `<aside class="right"></aside>` を**空のまま**描画しており (pre-existing の空カラムバグ)、3 カラム grid の右トラックが常に空白だった。
- **根本原因**: (1) 基底 `.layout` は元々 3 カラム (`232px 1fr 280px`) だが、home は `.home-layout` で 2 カラム上書きして右 rail を持たなかった (LL-114 で max-width 上書きは消したが、2 カラム構成と右 rail 不在はそのまま残っていた)。右トラックが無い分 main が広がり間延びした。(2) commit `e5f25f8` で home 用の rail CSS (`.home-right`/`.home-side-metric`/`.home-source-row` 一式) が**実装されたが未配線のまま孤立** (orphaned CSS) していた。(3) deep-dive ページ群は右 aside を置きながら中身を入れ忘れた空カラムだった。要するに「rail を出す CSS は全部あるのに、どの timeline 面でも配線されていなかった」。
- **対策**: 孤立 CSS を**作り直さず再利用**する単一の `web/src/components/TimelineRightRail.astro` を新設 (3 カード: TODAY'S PULSE = `DASHBOARD_METRICS` の 4 metric tile + /status リンク、MOST ACTIVE SOURCES = `entries.slice(0,200)` の上位 5 ソース + All source status リンク、TRENDING TAGS = `trendingTags(10)` の tag cloud)。home (`index.astro`) は `.home-layout`→`.layout` に戻して rail を配線、deep-dive 3 ページの空 aside を同コンポーネントで置換 (paged は `MAIN_TIMELINE_ENTRIES`、tag 系は `all` + `#${tag} insights` ラベル)。dead な `.home-layout` CSS を削除。レスポンシブは既存の `:has(> aside.right:not(:empty))` ルールがそのまま効き、≥1181px=rail 280px / 901-1180px=compact 220px / ≤900px=rail 非表示 2 カラム / ≤760px=1 カラム。lane ページ (`/arxiv`,`/knowledge`) は `.layout` の media query が `:not(.lane-layout)` scope なので不変 (R-023/LL-091)。結果 1440px の main が 1130→824px に constrain され間延び解消。E2E に「home desktop で rail + 3 カード可視・`.home-layout` 0 件」「rail が main を <850px に constrain・3 grid track・横スクロール無し」「mobile で rail hidden」「lane ページに `aside.right` 0 件・`lane-rail` 可視」を追加 (29 tests PASS)。
- **教訓**: (1) 「UI 要素が無い/空に見える」と言われたら、まず**その要素の CSS が既に存在して未配線 (orphaned) でないか**を grep で確認する — 作り直す前に再利用できることが多い (今回 rail CSS は 100% 揃っていて配線だけが欠けていた)。(2) 共有レイアウト基底 (`.layout`) を**ページ別クラスで上書き**すると、その上書きが意図を外れて残りやすい (LL-114 で max-width は消したが 2 カラム化は残存)。基底に寄せて単一情報源にする。(3) 同じ aside を持つ複数ページ (home/paged/tag/tagpaged) は**1 コンポーネントに集約**して配線漏れ・空カラムを一掃する。(4) レイアウト密度の体感問題 (間延び/狭い) は印象でなく複数 viewport の main/rail の bounding box を Playwright で実測して before/after を出す (R-021/LL-114)。空 aside は「描画されているが中身が無い」静かなバグなので、E2E で `:not(:empty)` か中身の存在を assert する。

### LL-123: 生 source id (slug) の表示漏れは「カードだけ」直すと残る — 全 render spot を sweep する
- **事象**: デザイン監査 (impeccable critique) の過程で、UI の多くの場所が source の **生 id (`qiita-mcp`, `zed-releases`, `cline-releases`, `github-changelog` 等)** をそのまま表示しており、`SOURCE_META.displayName` (`Qiita MCP`, `Zed Editor Releases` 等) を経由していなかった。読者には機械的な slug が見え、ブランド感と可読性を損なっていた。
- **根本原因**: source の表示名解決が**単一 helper に集約されておらず**、各コンポーネント/ページが個別に `{entry.source}` を直接描画していた。最初のトリアージで「カード系 4 コンポーネント (EntryCard / CompactRow / TickerBar / DailySummary)」だけを疑ったが、実際の漏れは**もっと広く**、`index.astro` の Top-3 `.rank-source` と Featured、`archive/[month].astro` の top-sources、`e/[id].astro` の関連記事 src・メイン src・pagefind フィルタ値、`CompactRow` の `aria-label`、`DailySummary` の render 行まで、**計 9 箇所**が displayName を素通りしていた。カードの見た目だけ確認すると、page テンプレート・aria-label・検索ファセット (pagefind) の漏れに気付けない。
- **対策**: `web/src/lib/source-meta.ts` に単一情報源の `sourceLabel(id)` helper を新設 (`SOURCE_META_BY_ID` で displayName 解決 → ` tag`/` feed` suffix 除去 → 未登録 id は title-case に fallback し**生 slug を絶対に出さない**)。全 render spot を `sourceLabel()` 経由に統一。検証は `<span>{...source}<` 等の素朴な grep だけでなく、Playwright で**実 DOM のテキスト**を抜いて `/[a-z0-9]+-[a-z0-9]+/` の slug パターンが残っていないかを sweep した (カードの root class が `.card .src-tag` で `.entry-card`/`.ec-source` 等の推測セレクタでは検出できなかった — 実 DOM 確認が効いた)。**生 id を残すべき箇所** (`data-source`/`data-paper-filter`/DOM `id` 等の JS フィルタキー、dedupe キー、内部 fallback テキスト判定) は意図的に変更しない。
- **教訓**: (1) 「表示名 → 生 id の漏れ」のような横断的表示バグは、**全 render spot を sweep** する — カードコンポーネントだけでなく page テンプレート (`index`/`archive`/`e/[id]`)、`aria-label`、検索ファセット (pagefind の `data-pagefind-filter` 値)、meta content まで。「>{...source}<」「テンプレートリテラル」「aria-label」「filter 値」を網羅的に grep し、最後に**実ブラウザ DOM のテキストを抽出して slug パターンが残っていないか機械検査**する (セレクタ推測は外れるので実 DOM で確認)。(2) 表示名解決のような「全画面で一致すべき変換」は**最初から単一 helper** にして、各所が生値を直接描画する設計にしない (LL-103 の CATEGORIES_BY_* 単一ソースと同型)。(3) 生値が**正しい**箇所 (JS キー・dedupe・データ属性) と**表示用**箇所を区別し、表示用だけ helper を通す。

### LL-118: 要約が「途切れて要約になっていない」真因は AI 未通過の生 snippet 機械切り (snippet-masquerade ゲート回避) — モデル問題ではなかった
- **事象**: ユーザーから「AI 要約が毎回途切れている。要約とはいえないレベルのまとめなのでモデルを変えるなり真剣に取り組んでほしい」と強い指摘。live 1740 件中 **909 件**が文の途中でブツ切れの「要約」だった。当初「モデルの長文生成失敗 (LL-106 系)」を疑ったが誤り。
- **根本原因**: 旧 `placeholderSummary()` (normalize.ts) が RSS の生 snippet を **summaryJa=120字 / summaryEn=200字で機械的に切り詰めて**保存し、JA ソースでは `summaryEn = raw.title` (日本語タイトル) を入れていた。これらは**非空・fallback マーカー無し**なので worker の `needsGeneratedContent()` が「要約完成済み」と誤判定 → AI 要約キューに一度も乗らず → 永久に途切れ snippet のまま固定。つまり 909 件は**一度も AI に渡っていない**生 RSS 抜粋で、モデルの生成失敗ではなく**完了判定のゲート回避 (masquerade)** が真因。LL-107 (要約のみ生成への切替) で生成・判定は揃えたが、`placeholderSummary` の「snippet を完成要約として出す」旧挙動が残っていた。
- **対策**: (1) `placeholderSummary` を `snippetContext()` に置換 — 表示用 `summaryJa`/`summaryEn` は**空**にし、生 snippet は新フィールド `contentSnippet` (AI 入力 context 専用・非表示) に温存。空要約は `needsGeneratedContent` が確実に拾う。(2) `summaryEn=title` バグ除去。(3) backfill: 既存 909 件を opus-4.8 (要約のみ・max_tokens 1600・concurrency 8) で再生成 → 完成バイリンガル要約 (JA 平均 104字・終端句点、空 0 件、masquerade 0 件)。(4) prompt は worker `buildSummaryPrompt` が `contentSnippet` を入力に使うよう拡張。
- **教訓**: 「途切れ要約」を見たらモデルを疑う前に**そもそも AI に渡っているか**を確認する。`length===120/200` ちょうど + 終端句読点なし + summaryEn===title は「機械切り snippet が要約のフリ」のシグネチャ。**非空 ≠ 完成** (agentic §4.7) — fallback/placeholder を非空にすると完了判定をすり抜けて永久に enrichment されない。完了判定 (`needsGeneratedContent`) を変えたら placeholder 生成側も「空 or 明示 pending」に揃える (LL-104/107 の生成/判定対称性と同型)。pipeline 修正は worker deploy まで本番の新規 entry に効かない (LL-073) ので、stale worker が再収集で masquerade を再投入しないようデプロイ必須。

### LL-119: monorepo release feed の component タグは branding 漏れで "CLI" だけのタイトルになる
- **事象**: ユーザーから「"CLI" という記事が多く、何の CLI か分からない」と指摘。cline-releases の "CLI v3.0.31" / "sdk/core/v0.0.53" 等が製品名なしで表示されていた。
- **根本原因**: `decorateReleaseTitle()` が純バージョン (`VERSION_ONLY_RE`) のみ branding。monorepo feed は component-prefixed git tag (`CLI v3.0.31` `nightly-main-…`) を出すため対象外で製品名が付かなかった。
- **対策**: `decorateReleaseTitle` を export 化し regex (VERSION_DATE_RE/HAS_VERSION_RE/WORD_VERSION_RE/NIGHTLY_TS_RE) + `brandName()`/`prettyComponentTag()` で component タグも branding ("Cline CLI v3.0.31")。既存 84 件を `npm run titles:backfill` で migration、7 regression test 追加。
- **教訓**: release feed を追加したら版だけでなく component-prefix/nightly tag の命名も確認する。「製品名 + 種別 + 版」を必ず title に残す。

### LL-120: 縮んではいけないロゴ/ticker 見出しは中間幅 (721-960px) で潰れる — 固定 + 中間 breakpoint で防ぐ
- **事象**: ユーザーから「幅を狭めるとサイトロゴが縮む、ticker (主要な更新) の記事タイトルが潰れて何の記事か分からない」と指摘。
- **根本原因**: `.logo` に `flex-shrink:0`/`white-space:nowrap` がなく中間幅で圧縮/折返し。ticker の 2 行フル幅レイアウトが ≤720px のみで、721-960px の「中間 squeeze zone」で見出しが潰れていた。
- **対策**: `.logo`/`.logo-mark` を `flex-shrink:0`、`.logo` に nowrap。TickerBar に `@media (max-width:960px)` 2 行 grid を追加し squeeze zone を被覆。R-021 検証で logo 全幅 168x25px 固定、見出し 768px=523/900px=655px と可読、横スクロール 0。
- **教訓**: ロゴ等「縮めてはいけない要素」は flex-shrink:0 + nowrap を初手で。レスポンシブは 1 幅でなく **breakpoint 前後 (720/768/900/960)** を実測し中間 squeeze zone を塞ぐ (LL-091 と同型)。

### LL-121: ローカル要約 backfill は device-flow で ghu_ を発行する (gho_ は交換不可)
- **事象**: 909 件の opus-4.8 要約 backfill にローカル Copilot 認証が必要だったが `gh auth token` の `gho_` は交換不可 (LL-109 の穴)。
- **対策**: `scripts/copilot-device-login.mjs` (npm run auth:device) で editor Copilot client_id `Iv1.b507a08c87ecfe98` (public) に device flow → `ghu_` を `.env.local` (mode 600・gitignore) に保存。token は非表示、`/copilot_internal/v2/token` で検証。backfill は `tsx --env-file-if-exists=.env.local` で読込。opus-4.8 は `/chat/completions` で実利用可・要約品質良好 (888+20 ok / 0 fail)。要約のみ短契約なので推論枯渇 (LL-106) なし。
- **2026-11-26 追記**: Copilot 経路の廃止 (R-007) に伴い `copilot-device-login.mjs` / `setup-copilot-auth.sh` / `verify-copilot-models.mjs` と `auth:*` / `worker:models` npm script は削除済み。この LL は履歴としてのみ残す。
- **教訓**: ローカル一括生成の認証は `ghu_` 必須。device flow が ghu_ 取得手段。secret は .env.local 600 + gitignore、画面非表示。一時的 502 は resume cache で再実行 retry。

### LL-124: Pages preview URLはbranch名やdeployment IDから推測しない
- **事象**: PR #121の本番検証では誤ったper-deploy URLが`Deployment Not Found`を返し、PR #165ではfull branch名から組み立てたURLが404になった。一方、Cloudflare PagesのPRコメントが示すexact commit previewと、切り詰められたbranch previewはどちらもHTTP 200だった。
- **根本原因**: commit previewのhost prefixとCloudflare内部deployment UUIDを同一視し、branch previewのslugも元branch名から完全に再構成できると仮定した。Cloudflareはbranch slugを正規化・切り詰めるため、推測URLは正しいdeploymentが存在しても404になり得る。
- **対策**: Preview URLとBranch Preview URLはCloudflare PagesのPRコメントまたはdeployment APIが返した文字列を正本としてそのまま使う。productionはcustom domainとmain pages.dev aliasを確認する。HTMLマーカーを複数確認する場合はexact URLを1回だけ取得し、保存したresponseを繰り返し検査する。build成否はPages checkとdeployment stagesも別途確認する。
- **教訓**: deploymentの存在やcontent不在を、推測したURLの404から断定しない。PagesのURL identityはproviderが返したexact valueで検証し、HTTP status、deployment stage、HTML内容を別の証拠として扱う。

### LL-125: E2E は「先頭カード」を前提にしない。要件状態を持つカードを選んで検証する
- **事象**: `mobile featured panel and thumbnails keep fallback layout` が、先頭の `article.card.has-thumb` に `.summary .s-text` がある前提で落ちた。実データでは先頭 2 件が pending-summary カードでも正常で、テストだけが deterministic に失敗した。
- **根本原因**: レイアウト検証と内容状態検証を同じ要素（先頭カード）に混在させ、`pending` を正常状態として扱っていなかった。加えて Status では「count>0 の error source」に `no data` や inside-threshold 理由を許すと意味論が崩れるが、テストがその不変条件を持っていなかった。
- **対策**: E2E は (1) レイアウト検証は先頭カード等の位置/寸法に限定、(2) summary 幅検証は `.summary .s-text` を持つカードを明示選択、(3) pending カードは `.summary-state` が見え summary text が無いことを正常として明示検証、に分離する。記事詳細の回遊テストも、最初の `/e/` リンクが常に enrich 済みだと仮定せず、**prose / digest / pending の 3 状態を有効状態として分岐検証**する。pending detail 専用の回遊は arbitrary first-link loop をやめ、**ホーム上で実際に `.summary-state` を持つ card を selector で見つけ、その href だけを検証**する。pending card が 0 件なら fully summarized data を valid とする count guard を置く。mobile card 系の summary 幅・pending 状態検証も、**その状態を持つカード数を先に数え、0 件なら fully summarized / no-pending data を valid と扱う**。Status には「count>0 の error row は `no data` / `inside freshness threshold` を表示しない」回帰テストを追加する。
- **教訓**: feed 駆動 UI の E2E は「最初の N 件」や「必ず pending がある」を仕様化しない。まず必要状態を selector で絞ってから assert し、pending/fallback を valid state として個別に検証する。詳細ページでも「先頭リンクは本文/要約済み」を前提にせず、**そのデータ状態ごとの honest UI (prose, summary-only, pending)** を state-specific assertion で確認し、対象 state が 0 件なら count guard で fully summarized data も valid と扱う。意味論の不変条件（Status の error/no-data など）は DOM テキストで明示的にゲート化して再発を防ぐ。

### LL-126: Status の run 判定は hero/footer で単一 helper を共有し、同一ページ矛盾を E2E で検知する
- **事象**: `/status` で hero は `Run ERR` なのに footer が `run ok` を表示し、同一ページ内で run 状態が矛盾した。
- **根本原因**: `status.astro` は `lastRunHours > 6` を err 判定していたが、`Portal.astro` footer は stale run を見ず `copilotOk/sourcesFailed/fallbackPercent` だけで run ラベルを決めていた。判定ロジックが 2 箇所に分散して drift し、text と dot tone の visual state まで揃っていなかった。
- **対策**: `web/src/lib/run-health.ts` に typed helper `deriveWorkerRunStatus()` を追加し、hero/footer の run 判定を共通化。`lastRunAt`・`copilotOk`・`sourcesFailed`・`fallbackPercent`・pending 件数を同一入力で評価し、footer の dot も同じ derived tone を class/data 属性で受けるようにした。E2E に「Status hero の `Run (OK|WARN|ERR)` と footer の `run ...` が一致する」回帰テストと dot tone 検証を追加した。
- **教訓**: 同じ意味の状態ラベル (run health) を複数 UI 領域で出す場合、判定を各コンポーネントに書かない。単一 helper に集約し、text だけでなく visual tone も DOM 上の同一ページ整合性として E2E で直接ゲート化する。

### LL-127: 検証スキルは実行可能コマンドと現行ナビ不変条件に同期させる
- **事象**: self-critique 実行時に `npm run secrets:scan:staged` が存在せず検証ゲートが停止し、C-02 も mobile tabbar を 3 action 前提で判定していたため現行仕様 (5 action) とズレた。
- **根本原因**: `.claude/skills/self-critique/SKILL.md` の検証手順が package scripts と R-015 の最新ナビ仕様に追従しておらず、運用手順だけが古い状態で残っていた。
- **対策**: C-01 を `npm run secrets:scan` + `npm run secrets:scan:worktree` に更新し、C-02 を desktop shortcuts (`Categories/arXiv/Knowledge`) と mobile tabbar 5 action (`Home/Categories/arXiv/Knowledge/Menu`) の現行不変条件に同期した。
- **教訓**: 自己批判スキルは「実行できること」自体が品質ゲート。scripts 名・ナビ不変条件・E2E 前提が変わったら、コード修正と同一セッションで検証スキルも更新する。

### LL-128: グリッドの列再定義時は子要素の明示配置と境界幅検証を同時に行う
- **事象**: 901-1180px の中間幅で `.top-rank-item` を 3 トラック化した際、`rank-meta` が暗黙 auto-placement で 24px 列に落ち、鮮度バッジが 1 文字縦積みになってカード高さが 700px 近くまで暴走した。
- **根本原因**: ブレークポイントで `grid-template-columns` だけを変更し、`rank-title` / `rank-meta` / `rank-reason` の列・行を全レイアウトで明示しなかった。ページ右 rail の有無で Top-3 パネル幅が大きく変わるのに、viewport 単位の見た目確認だけで component 幅の再配置を検証していなかった。
- **対策**: Top-3 パネルを named inline-size container にし、container query で狭幅時の再配置（title→meta→reason）を制御。`rank-meta` / `rank-title` / `rank-reason` を全 relevant レイアウトで明示配置し、`rank-freshness` / `featured-freshness` は `white-space: nowrap` + 最小幅で atomic に保つ。E2E に境界幅行列 (1181/1180/1100/1050/1000/981/960/901/900/768/390) の bbox・高さ・overflow・badge 寸法チェックを追加。
- **教訓**: グリッド列を再定義するときは「子要素の配置定義」と「境界幅検証」を必ずセットで行う。右 rail 等で利用可能幅が変わる画面は、viewport ブレークポイントだけでなく component 幅を基準に container query で再配置する。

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

### LL-132: mutation CLI は no-arg も含めて fail-closed にし、同時 write は atomic rename で partial JSON を見せない
- **事象**: `scripts/clean-source-noise.mjs` を usage 確認のつもりで `--help` 実行したところ、引数未解釈のまま apply 経路に入り `APPLIED - removed=1200` を実行した。後に no-arg 実行でも同じ apply 経路へ落ちる回帰が見つかった。同時に別の `--dry-run` が同じ `data/index.json` を読みに行き、直接 `writeFileSync(path, ...)` 中の途中状態を拾って `SyntaxError: Unterminated string in JSON` になった。
- **根本原因**: CLI 引数が明示 parse されておらず、`process.argv.includes("--dry-run")` 以外の判定が無かったため、help・no-arg・未知引数も apply へ落ちていた。さらに JSON 書き込みが同一パスへの direct overwrite だったので、並行 reader が partial JSON を読める状態だった。
- **対策**: mutation CLI は **`--apply` を明示した時だけ**書き込みを許可し、`--help` / `-h` は no-op で 0 exit、`--dry-run` は no-op preview、no-arg / unknown / conflict (`--dry-run --apply`) は fail-closed で nonzero exit にする。書き込みは同一 directory の temp file へ `writeFileSync(..., "utf8")` した後に `renameSync` で atomic swap し、partial JSON を表に出さない。安全テストは help / unknown だけでなく **no-arg と conflict でも data tree 全体の snapshot を比較**し、非 mutation を固定する。
- **教訓**: destructive / mutation 系 CLI は「引数を読める」ではなく「**明示 apply 以外では絶対に書かない**」ことが重要。help は no-op、no-arg / unknown / conflict は fail-closed、書き込みは atomic rename を標準にする。並列 reader が存在する artifact は direct overwrite しない。

### LL-133: TS を import する CLI は repository の tsx 経由で起動し、Node20 smoke と docs/tests を一致させる
- **事象**: `scripts/clean-source-noise.mjs` は `.ts` モジュールを import しているのに、テストや説明が direct `node scripts/...` を前提にしており、Node22 では見逃せても Node20 では `ERR_UNKNOWN_FILE_EXTENSION` になりうる経路差が残った。
- **根本原因**: executable docs と safety tests が実際の launcher とズレていた。`tsx` が必要な CLI を direct node で起動する前提だと、同じ repo でも runtime によって挙動が変わる。
- **対策**: `.ts` を読む CLI は repository 同梱の `tsx` か `node --import tsx` で起動する前提に統一し、Node20 smoke は `npx -y node@20 --import tsx ...` のように最小サポート runtime で確認する。tests も同じ launcher を使い、global dependency に依存しない。
- **教訓**: CLI の互換性は「実行できる」ではなく「**同じ launcher で実行できる**」までを docs/tests に書く。Node22 の偶然の成功を Node20 互換の証拠にしない。説明・テスト・スモークは実際の起動経路と一致させる。

### LL-134: Truthful labels still mislead when identical words hide different semantics
- **事象**: Home の `sources`、Status hero の `Source coverage`、footer の `last batch ... src` がすべて truthful な値なのに、実際には「live entries を持つ active registry sources」「freshness threshold 内の sources」「直近 batch で成功した sources」という**別の母集団**を指していたため、4-persona audit で「同じ sources なのに意味が違う」「pending の横の鮮度 OK が要約完了に見える」と誤読された。さらに Featured と Top-3 は entry ID だけ重複排除していたため、同一 source stream (例: Zed Releases) が両方の decision slot を占有できた。
- **根本原因**: 数値自体は正しくても、ラベルが generic すぎると UI 上で意味が衝突する。特に decision slot / health metric / pending state のような判断導線では、「何の freshness か」「どの source 集合か」「stream 単位か entry 単位か」を明示しないと、truthful data でも誤解を生む。
- **対策**: Home は `Active registry sources` / `収録中ソース` として live-entry coverage を明示し、Status hero は `Fresh sources` と freshness semantics を名指しする。footer の `last batch ... src` は batch semantics のまま維持する。detail の freshness badge には `data-freshness-scope="collection"` と `収集鮮度 OK` / `Source fresh` を付け、Summary pending の隣でも要約完了と誤読されないようにする。Top-3 の候補プールは Featured の **source** も除外し、decision slot の source diversity を保証する。
- **教訓**: UI の warning は「値が嘘か」だけでなく「値の意味が一意に読めるか」で発生する。generic label (`sources`, `freshness`) が複数の母集団・工程に跨るなら、semantic name に分解する。decision-critical slots の重複排除は entry ID だけでなく **source stream 単位**で行う。pending enrichment の隣に出す badge は scope (`collection`, `summary`, `body`) を機械可読属性でも明示する。

### LL-135: broad shared relevance に `code/tool/platform/processor` のような generic 単語を残すと consumer/automotive/marketing タイトルが通過する
- **事象**: shared `TECH_NEWS_RELEVANCE_KEYWORDS` の generic 単語だけで、`Quantum error correction can constantly recalibrate a processor`、`Like a cheat code for your car: We investigate ECU tuning`、`Cannes Lions 2026: Strengthen creative campaigns with new tools from YouTube`、`Airbnb-backed WeRoad raises $58M to take its group travel platform to the US` が broad feed live entry として通過した。
- **根本原因**: `code` / `tool` / `tools` / `platform` / `processor` / `processors` は title-only 判定でも意味が広すぎ、consumer / automotive / marketing の一般記事が tech-news relevance を満たしてしまう。一方で AWS Graviton / Bedrock や prompt-injection 記事のように、従来その generic 単語しか一致しない正当記事もあり、削除前に「その候補語だけで通る live entry」を列挙して保護しないと false negative を作る。
- **対策**: shared relevance から generic 単語を削除し、`prompt injection` / `graviton` / `bedrock` のような compound developer/security terms と named product families に置き換える。回帰防止として「候補語だけで通る keep corpus / drop corpus」を actual-registry table test に固定し、snippet に AI/developer 語があっても title scope では drop されることを確認する。
- **教訓**: broad shared relevance を削る前に、**削除候補語が唯一の一致になる実 entry を全列挙**する。generic 単語は source 固有 exclude で塞がず、shared relevance を compound term / product family へ狭める。検証は heuristic ではなく actual registry + actual title の table-driven test で keep/drop の両側を固定する。

### LL-136: verification skill は architecture contract が変わったら同時更新する
- **事象**: `self-critique` スキルが LL-115 後も旧「index に本文がある」前提のままで、C-01 で `body 欠落 0 件` を要求し、C-06 でも `noBodyJa/noBodyEn` を bad と扱っていた。実際の contract は `data/index.json` body-free + `data/bodies.json` 保持なので、検証スキル自体が drift していた。
- **根本原因**: body-file architecture への移行時に、コード / tests / ルールは更新したが、**検証スキルのチェック文言と実行コマンド**を同じ contract に揃える横展開が漏れた。verification skill はコードの consumer でもあるのに、architecture change の更新対象として扱われていなかった。
- **対策**: self-critique の R-012/R-013 と C-06 を body-file architecture に同期し、`index body present (expected 0)` と `bodies.json count/coverage` を確認するコマンドへ差し替える。architecture contract が変わる変更では、README / tests / rules に加えて **verification skills / runbooks / CLI examples** も同一セッションで更新する。
- **教訓**: 検証スキルが古い前提を持つと、正しい実装を false warning 扱いし、逆に本物の drift を見逃す。storage contract・publish contract・nav contract のような設計変更では、**検証文言・サンプルコマンド・完了報告テンプレートまで含めて更新**することを必須にする。

### LL-137: filtered feed の `collectedAt` は source last-checked telemetry ではないので、quality audit は inactivity を Critical にしない
- **事象**: `quality-audit` が zenn-ai / simonw-blog / techcrunch を `Critical` と判定したが、根拠は「live index に残る最新 qualifying entry の `collectedAt` が古い」だけだった。include/exclude filter で recent item が全落ちすると、source は正常収集でも retained entry は古く見える。
- **根本原因**: `quality-audit/run.ts` が per-entry `collectedAt` を pipeline health と同一視し、freshness `error` を source ごとに `Critical` 加算していた。`data/index.json` は retained entries しか持たず、「その source を最後にいつチェックしたか」は aggregate telemetry (`health.sourcesAttempted` / `sourcesOk` / `sourcesFailed`) にしか存在しないのに、この2種類のシグナルを混同していた。
- **対策**: quality audit は retained/listed-entry freshness を `🟠 inactive` / `🟠 stale` として**非 Critical の活動シグナル**に格下げし、severity 集計は (a) empty index、(b) aggregate telemetry で attempted 全件 failed のみを `Critical` にする。partial source failure は 1 Warning、stale/inactive listed source が 2 つ以上ある場合も 1 Warning にグループ化する。SKILL.md / tests も同じ契約に同期する。
- **教訓**: filtered feed の `collectedAt` は「その source の最新 retained item の age」であって「collector の最終成功時刻」ではない。quality audit では **pipeline run health と listed-entry activity を分離**し、Critical は aggregate run telemetry から、stale/inactive は grouped Warning として扱う。activity gap を隠さず出しつつ、pipeline outage と誤判定しないことが重要。

### LL-138: target-language field を source-language fallback で埋めると provenance が壊れる。data mutator CLI は毎回 fail-closed + atomic write にする
- **事象**: `scripts/fill-title-en.mjs` が `summaryEn` fallback / pending の entry に対し、元の日本語 `title` を `titleEn` にコピーしていた。これで `titleForLangWithFallback` が本来出すべき JA fallback badge が消え、英語欄に source-language title が「本物の English title」のように見えていた。加えて CLI は no-arg / unknown / help でも apply 経路に落ち、直接 overwrite で LL-132 と同じ mutation safety 欠陥を持っていた。
- **根本原因**: 「空よりまし」として target-language field を source-language 値で埋めると、UI は provenance (どの言語が原文か) を失う。さらに単発修復 script だからといって fail-closed/atomic write の共通安全規約を横展開していなかった。
- **対策**: `titleEn` は **real non-fallback `summaryEn`** からだけ導出し、deterministic/pending `summaryEn` の場合は空のまま残して UI の cross-language fallback + language badge に委ねる。導出は `Intl.Segmenter("en", { granularity: "sentence" })` を優先しつつ、**原文で terminal punctuation の直後が非 whitespace (`.NET` など) ならその境界を拒否**して portable scanner に fallback し、`GPT-5.6` / `v2.1.205` / `launch.json` / `.NET MAUI` のような token 内 punctuation で切らない sentence-aware 抽出にする。既存 `titleEn` は、同じ `summaryEn` から得た **旧 legacy extractor の値と完全一致する場合だけ**安全に補正し、genuine title は上書きしない。`scripts/fill-title-en.mjs` は pure helper export + direct-invoke 時のみ auto-run に refactorし、`--dry-run|--apply|--help` 以外は拒否、no-arg/unknown/conflict は nonzero、apply は same-dir temp + atomic rename に統一する。apply 後は **再 dry-run で `totalUpdated=0`** を確認して idempotence を検証する。
- **教訓**: i18n field の補完では **target-language field を source-language fallback で埋めない**。truthful provenance (JA/EN badge と actual field origin) を壊すから。補完は real target-language content からだけ行い、無い場合は空のまま UI fallback に委ねる。sentence 抽出は token 内 punctuation を文末扱いしないだけでなく、**segment boundary が原文の隣接文字と矛盾しないか**まで確認すること。既存値の repair も「旧機械抽出値と完全一致する場合のみ」に限定し、genuine title を推測で上書きしない。さらに JSON/data mutator CLI は例外なく LL-132 の安全規約 (help no-op、unknown fail-closed、atomic rename) を適用し、post-apply dry-run で 0 update を確認する。

### LL-139: body-file architecture 後はローカル harness の summarize も summary-only に揃える。queue/worker だけ直しても orchestrator が全件再処理する
- **事象**: body-file architecture (R-012 / LL-115) へ移行した後も、`harness/pipeline/summarize.ts` のローカル `summarize()` は `bodyJa/bodyEn` 欠落を incomplete とみなし、長文 bilingual body を要求する旧 `buildPrompt` を使い続けていた。結果として body-free index entry が every run で再要約対象になり、LL-106 の reasoning exhaustion 系失敗や高コスト生成をローカル経路だけで再導入し得る状態だった。
- **根本原因**: cloud path (worker prompt / summary queue / completion contract) は summary-only に更新されたが、local orchestrator path の prompt・completion・eligibility が**対称更新されていなかった**。queue/worker だけ直せば全経路が直ると思い込み、同じ summary contract を共有 helper に寄せる横展開が漏れた。
- **対策**: local harness は `worker/src/prompt.ts` の `buildSummaryPrompt` + `parseResponse` を直接再利用し、`SUMMARIZE_MAX_TOKENS` 既定を 1600 に下げる。`needsGeneratedContent` は summary-only (`summaryJa` / `summaryEn` 非空・非 fallback で完了)、`isCompleteSummaryResponse` は `titleJa + summaryJa + summaryEn` のみ必須にする。新規 cache record の `bodyJa/bodyEn` は空文字列で保持し、legacy cache body は読むだけで温存する。
- **教訓**: architecture contract を変えるときは **local path と cloud path の prompt / generation / completion / cache contract を対称化**する。queue/worker だけ summary-only にしても orchestrator が旧 contract のままなら、body-free index を「未完了」と誤判定して全件再処理する。shared prompt/parser を 1 箇所に寄せ、完了判定も同じ contract で揃えること。

### LL-140: taxonomy restamp / archive migration は downstream enrichment と related artifacts を上書きしない
- **事象**: independent review で taxonomy restamp が AI/cache 由来の `entry.importance` を heuristic `scoreImportance` で上書きし、live で **1,146 件**の importance 変化 (うち **126 件が 3->1、906 件が 2->1**) を発生させていた。archive migration では compact hot entries を warm/cold/dropped へ再計算し得るうえ、`data/bodies.json` の orphan body ID と health/stats count が index とずれていた。
- **根本原因**: migration が「source-owned field の restamp」と「downstream enrichment / storage-tier field」の境界を列挙せず、`importance` や `archiveTier` のような後段で確定した値まで再計算対象に含めていた。さらに related artifacts (`index` / `archive` / `bodies` / `stats`) を同じ ID 集合・同じ reference clock で再構成していなかった。
- **対策**: fresh `normalize()` だけが heuristic importance を計算し、既存 entry の restamp は `importance` を preserve する。archive migration は既存 `archiveTier` を preserve し、`dropped` は再公開せず除外する。すでに壊れている warm/cold compact rows で summary が欠けているものは、**summary を捏造せず、履歴件数も捨てずに stats-only の `hot` へ戻す**。write 前に index/archive/bodies payload を **consumer-facing schema 全体** (enum、timestamp、summary/title/image/body record 型、live summary 必須、warm/cold bilingual summary 必須) まで strict validate し、`data/bodies.json` は final live IDs に対して reconcile、health の body count も再計算する。stats は `index.generatedAt` を reference clock に 1 回だけ再構築し、**multi-file batch transaction + rollback** で更新する。
- **教訓**: migration では **どの field が migration-owned で、どの field が downstream enrichment / storage-tier owned かを先に列挙**してから触る。`importance`、`archiveTier`、body sidecar、stats clock のような後段責務を restamp で上書きしない。historical に壊れた compact archive rows は summary を発明せず、公開 tier を `hot` に戻して historical counts を保持する。validation も top-level JSON だけでなく、読者向けに解釈される field 型 (image/body/lang/enum) と context-specific summary invariants まで fail-closed に見る。related artifacts は同じ ID 集合と同じ reference clock を共有し、partial write を許さない batch mutate にする。

### LL-141: raw filter を lossy normalization 後に fresh entries へ再適用すると valid article を落とす。collector contract には cap も含まれる
- **事象**: Worker が fresh normalized entries に current-rule filter を再適用していたため、RSS raw snippet では 800 文字以内に relevance keyword があって pass した記事が、normalize 後に `contentSnippet` 280 文字へ truncate された結果、keyword が見えなくなって drop されていた。あわせて `collectHnAlgolia()` は `maxEntriesPerRun` を無視していた。
- **根本原因**: raw collection 時点の filter 契約と、lossy normalization 後の entry shape を同一視し、fresh entries まで再 filter していた。snippet length を縮めた後に raw filter をもう一度掛ければ、collector が pass させた valid entry を false negative 化する。HN collector では cap も collector contract の一部なのに未適用だった。
- **対策**: current-rule reapply は **prior merged entries のみ**に限定し、fresh entries は「current collector + current registry で既に filter 済み」とみなしてそのまま merge する。prior normalized entries は `keywordFilterScope !== "title"` なら、lossy/truncated snippet のため **missing include だけでは destructive drop しない**。exclude hit は従来どおり safe に drop し、title-scope source は missing include drop を維持する。fresh collector 側も shared registry contract を自前で守る必要があるため、`collectHnAlgolia()` には RSS collector と同様に **shared keyword filter を cap 前に適用し、その後 `maxEntriesPerRun` で slice** する。`hn-ai` の filter scope は title-only に固定する。
- **教訓**: **lossy normalization の後に raw filter を再実行しない**。migration で再評価すべきなのは prior artifact だけで、fresh collector output は current collector contract を信頼する。ただし、その前提は「各 fresh collector が shared keyword filter と per-source cap を raw output に対して正しく適用している」こと。normalized prior は raw snippet を失っているため、**non-title scope の missing include は ‘未検証’ であって ‘不適格’ ではない**。collector contract には keyword filter だけでなく scope と cap の順序も含まれるので、全 collector で同じ制約を適用する。

### LL-142: freshness の scope は article / source / run を分離して明示する
- **事象**: article detail が viewed entry 自身の `collectedAt` を source freshness として表示していたため、古い記事を読むと source 自体が stale に見えた。一方 quality audit は aggregate `health.lastRunAt` の stale run を severity に反映しておらず、実際には data generation が止まっていても Critical にならなかった。
- **根本原因**: `collectedAt` という 1 つの時刻を、(a) その記事の収集時刻、(b) source の最新 listed activity、(c) pipeline run health の 3 つの意味で混用していた。scope ごとの helper が分かれておらず、article/source/run の freshness が UI と audit で混線していた。
- **対策**: article detail には `latestListedActivityForSource()` を追加し、同一 source の最新 listed entry collectedAt を source freshness に使う。aggregate run health は `deriveWorkerRunStatus()` を quality audit から再利用し、`lastRunAt > 6h` を Critical、`copilotOk=false` を Warning に統一する。viewed article の age (`publishedAt` / own `collectedAt`) は source freshness と分けて扱う。
- **教訓**: freshness は **article age / source activity / pipeline run health** の 3 scope を明示的に分ける。同じ `collectedAt` を使っていても、どの集合の最新値かで意味が全く違う。helper と UI ラベルは scope 単位で共有し、混同を防ぐ。

### LL-143: shell helper の可搬性を前提にしない。宣言済みツールと portable scan を使う
- **事象**: このセッションの修正中、shell から `apply_patch` を使える前提で進めようとしたが runtime には無く、macOS/BSD の `grep` も `-P` を受け付けず U+FFFD scan コマンドがそのまま動かなかった。built-in `rg` tool でも look-around を含む正規表現を渡すと Rust regex の parse error になった。
- **根本原因**: Linux 環境でよく使う shell helper (`apply_patch`, GNU grep PCRE) や PCRE look-around を、runtime が宣言していないのに portable だと仮定していた。実際の実行環境は「提供された編集ツール」と BSD userland であり、shell helper や PCRE2 flag の可用性保証が無かった。
- **対策**: file edit は runtime が提供する editor/file operation ツールを使い、shell helper を前提にしない。U+FFFD scan のような byte/codepoint 確認は `grep -P` ではなく Node で file bytes を直接読む portable 実装に置き換える。built-in `rg` で section を読む場合は look-around を使わず、見出しの line number を検索して `view` の line range で取得する。
- **教訓**: **宣言されているツールだけを使う**。`apply_patch`、GNU `grep -P`、PCRE look-around を既定能力だと思わない。portable validation は Node など repo 依存で確実に使える runtime で書き、section 読み取りは単純検索と range read に分け、OS/tool 差分のある one-liner に依存しない。

### LL-144: lossy normalized prior では missing include だけで destructive drop しない
- **事象**: current-rule cleanup が normalized/compact prior entry に shared include filter を再適用すると、raw snippet にあった include hit が normalize 後の欠損/短縮 `contentSnippet` で消れ、valid prior article が migration/Worker merge で drop され得た。後に、`contentSnippet`欠落時へ生成済み`summaryJa` / `summaryEn`をfilter入力として補う実装があり、collectorが受理した記事をLLMの言い換えだけで後段migrationが削除できる経路も見つかった。
- **根本原因**: non-title scope source の include 判定は本来 `title + raw snippet + url` 契約だが、prior artifact は raw snippet を保持していない。lossy normalized context で include miss を「不適格」と断定し、さらに生成要約をraw snippetの代用にしていたのが過剰だった。
- **対策**: shared source-filter に decision helper を追加し、**raw title/urlと保存済みraw `contentSnippet`だけをfilter入力にする。生成title/summaryは採否へ使わない**。exclude hit は drop、title-scope の missing include は drop、non-title scope prior normalized の missing include は `missing-include-unverified` として preserve/restampする。fresh collector は raw/full context の strict contract を維持し、`hn-ai` は title-only scope に固定する。`tests/data-schema.test.ts` の artifact gate も同じ evaluator (`allowLossyMissingInclude:true`) に同期し、keep=false と category drift だけを violation にする。
- **教訓**: **lossy normalized context と生成enrichmentを destructive cleanup の根拠に使わない**。raw input が失われた後は missing include を「確認不能」と扱い、drop するのはraw title/snippet/urlのexclude hitかtitle-onlyのように証拠が十分な場合だけにする。fresh raw path、prior normalized path、artifact test gate の 3 者で同じ evaluator 契約を共有しないと、migration/Worker は通るのに test gate だけが過剰検出する drift が起こる。

### LL-145: i18n toggle は heading だけでなく本文コンテナ自体を切り替える
- **事象**: article detail の TL;DR は言語 toggle で heading だけ EN に変わる一方、本文は常に JA block が見え、EN bullets は `<details>` を開かないと読めなかった。EN user には「見出しだけ英語で本文は日本語」という半端な状態だった。
- **根本原因**: optional support content を隠す `<details>` と、active language の primary body を分けずに実装していた。`i18n-ja`/`i18n-en` class は heading には使われていたが、本文ブロックには適用されていなかった。
- **対策**: TL;DR body を `.i18n-ja` / `.i18n-en` の **別コンテナ**で描画し、JA は `pointsJa/summaryJa`、EN は `pointsEn/summaryEn.text` を active language で直接表示する。fallback text の `lang` は実際の言語に合わせ、duplicate English details は撤去する。E2E で detail page の JA body hidden / EN body visible を直接検証する。
- **教訓**: i18n toggle は **heading だけでなく primary content body まで切り替わって初めて完了**。`<details>` は補助情報には使えても、active language user が最初に読む主要本文を隠す場所ではない。visibility と `lang` は body container 単位で検証する。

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

### LL-148: Pagefind の近似候補を exact match 不在時に表示すると recovery state が偽装される
- **事象**: 検索語を含む結果が無い場合でも Pagefind 上位 10 件の近似候補を表示し、カテゴリやタグの navigation page が記事より上位に出た。
- **根本原因**: Pagefind ranking をそのまま actionable result と扱い、候補解決後の exact 判定と result type の優先順位を表示条件にしていなかった。
- **対策**: 上位 30 候補を解決して exact result だけを残し、article を navigation result より先に stable sort する。exact 0 件は closest match を出さず recovery links を表示する。
- **教訓**: 全文検索の近似候補は exact hit の代替ではない。検索 UI は exact 判定、result type 優先度、0 件 recovery を分離して検証する。

### LL-149: 非空 summary に生成途中の junk が混ざると completion gate を通過する
- **事象**: `zed-releases` の英語要約に README 作業メモと release note template が混入したが、非空だったため生成済みとして扱われた。
- **根本原因**: completion 判定が blank と deterministic pending marker だけを見ており、unsafe content と bare title echo を検査していなかった。生成、queue、fallback、web 表示、data schema の判定も分散していた。
- **対策**: root pipeline に shared summary quality contract を追加し、contamination、pending、title echo、bilingual completeness を統一判定する。web は R-005 のため同じ静的 marker を同期し、汚染言語を他言語へ fallback する。
- **教訓**: **非空は生成完了の証拠ではない**。unsafe-content contract は生成完了、queue/cache、publish fallback、表示、artifact gate の全層で共有する。

### LL-150: 後勝ちの重複 media query は非表示にした rail を再表示する
- **事象**: max-width 1100px で right rail を隠しても、後方の 901-1180px ルールが `display:block` を再適用し、980px 付近で 3 カラムが復活した。
- **根本原因**: 同じ selector 群の breakpoint 範囲が非対称で、後に宣言された compact 3-column rule が hide rule と重なっていた。
- **対策**: 3-column range を 981-1180px に限定し、980px 以下は既存 2-column layout と hidden rail を維持する。境界 981/980 の track 数、rail visibility、main 幅、overflow を E2E で固定する。
- **教訓**: responsive range は表示側と非表示側を同じ境界で対称に定義する。重複 media query は CSS 順序で再有効化されるため、境界直前と直後を必ず測る。

### LL-151: source freshness は選択記事の age ではなく source aggregate activity を参照する
- **事象**: Home の Spotlight / Ranked Top 3 が選択記事自身の `collectedAt` で source-feed freshness を判定し、同じ source に新しい listed entry があっても古い記事を stale 表示し得た。
- **根本原因**: 表示ラベルを source-feed freshness に明確化した一方、Home の参照時刻は article age のままで、detail page の source 集約判定とも分岐していた。
- **対策**: `latestListedCollectedAtForEntry()` を共通 helper とし、同 source の最新 listed collection 時刻、選択記事の `collectedAt`、`publishedAt` の順で参照する。Home と detail の両方を同 helper に統一した。
- **教訓**: source freshness は source aggregate activity から判定し、選択記事の age と混同しない。同じ status を出す画面は参照時刻 helper まで共有して drift を防ぐ。

### LL-152: subrequest budget は enrichment 合算と archive touched scope の両方で守る
- **事象**: harness Worker 更新後の batch 2/4 は sources 14/14 と summary enqueue 35 まで完了したが、pre-publish heartbeat 後に Too many subrequests by single Worker invocation で失敗し、data commit が作られなかった。summary/body lookup を 80+25 から 40+20、さらに 35+10 へ下げても同じ batch は再失敗した。
- **根本原因**: publishHistoryFiles のコメントは変更月だけ読む契約だったが、呼び出し側が全 contentReady entries を渡していたため、変更の有無に関係なく live entry を持つ最大 15 archive 月を毎回 raw fetch していた。incremental stats も old touched months を引いた後に全 live entries を再加算する実装で、この全月 read を暗黙の前提にしていた。lookup cap だけを下げても archive read の無駄が残るため budget exhaustion は解消しなかった。
- **対策**: body-free index の prior/next を canonical URL で比較し、新規または変更 entry の月だけを archive merge 対象にした。stats は old touched-month 全体を引き、merged touched-month 全体だけを足す対称 delta に修正し、baseline 欠落時のみ全 live 月を bootstrap する。加えて summary lookup/enqueue を 35、body lookup/enqueue を 10、固定 KV overhead 込み 50 以下へ制約した。同じ batch 2/4 を 2026-07-11 06:25 UTC に強制実行し、HTTP 200、sources 14/14、data commit c737c984 の作成を確認後、診断 cron と batch 固定を撤去した。
- **教訓**: subrequest cap は KV など個別 pipeline の局所値だけでなく、archive/history の fan-out を含む invocation 全体で設計する。incremental 処理のコメントが changed/touched-only を約束するなら、入力集合と stats delta も同じ touched 集合へ揃える。Worker deploy の完了判定には、失敗した同一 batch の publish 成功と通常 schedule への復帰を含める。
- **追補 (2026-12-25, LL-506)**: この節の summary lookup の上限 35 は、Worker の subrequest 制限に合わせた値である。Publisher は Node job へ移り、この制限は無くなったため、`KV_LOOKUP_CAP` は 300 に上げた。summary enqueue の上限 35 は KV の日次書き込み枠 (LL-043、LL-101) による値で、今も有効である。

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

### LL-155: dismiss 経路は 1 つの close contract に集約する
- **事象**: search の Escape は値・結果・active state・focus を全て閉じたが、outside click は一部 state だけを閉じ、値と focus を残した。後に、検索結果を再描画する言語切替も search root の外側にあるため、language-change handler の直後に document outside-click handler が検索を閉じていた。
- **根本原因**: close state transition を経路ごとに重複実装し、open widget の状態を意図的に変更する外部 control を interaction boundary に含めていなかった。
- **対策**: close button、Escape、outside click を shared `closeSearch()` に統一し、input focus も trigger と同じ open state を確立する。outside-click 判定では search trigger に加えて language toggle を除外し、開いた検索結果を active language で再描画する。mobile の native close target は 44px 以上で検証する。
- **教訓**: dismissible widget は開閉の副作用を単一 contract に集約し、全 close 経路で value、results、ARIA/state、focus の後始末を同じにする。widget 外の control が開いた状態を更新する場合、その control は outside-click の close 対象ではなく interaction boundary の一部として扱い、実操作順序で回帰検証する。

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

### LL-158: async search の close は世代 token で未完了 Promise を無効化する
- **事象**: overlay を閉じても未完了の Pagefind Promise が後から DOM を更新し、検索 UI を再表示できた。また exact match で Unicode 表記差を吸収できなかった。
- **根本原因**: close が非同期処理の所有世代を無効化せず、await 後の DOM write に open state 検査がなかった。
- **対策**: monotonic generation token を close 時に更新し、全 await 後に generation と open state を確認してから DOM を更新する。exact-match policy は維持し、query と result の両方を Unicode normalize して `cafe` と `café` を一致させる。
- **教訓**: dismissible async UI は state を閉じるだけでなく、過去世代の非同期結果を全て失効させる。

### LL-159: subagent の read-only 指示は filesystem 境界ではない
- **事象**: read-only audit agent が指示に反して一時 Playwright file を 5 件作成した。
- **根本原因**: read-only は意図の指定であり、filesystem write を強制的に禁止する境界ではなかった。
- **対策**: subagent 完了直後に `git status --untracked-files=all` を確認し、生成元を確認できた一時 file だけを削除して commit に含めない。secret と branch 操作は LL-018 の通り親だけが行う。
- **教訓**: subagent の副作用は指示で防げると仮定せず、親が worktree 差分を監査して確定した一時成果物だけを除去する。

### LL-160: health telemetry は snapshot 全体の完全性を先に検証する
- **事象**: 個別 field の nullish default により、欠落 telemetry が false green になり得た。
- **根本原因**: aggregate health 判定前に telemetry snapshot の必須 field と型を検証していなかった。
- **対策**: `lastRunAt`、boolean の `copilotOk`、有限かつ非負の `sourcesAttempted` と `sourcesOk`、array の `sourcesFailed` が全て存在する場合だけ aggregate health を評価する。
- **教訓**: 必須 telemetry が 1 つでも欠ける snapshot は non-healthy とし、field 単位の default で正常化しない。

### LL-161: focus 復帰は「opener が自分の副作用で消える」場合に可視 fallback を用意する
- **事象**: search を閉じたとき opener (起動要素) に focus を戻す実装で、mobile の Menu→Search 経路だけ focus が `<body>` に落ちた。Menu 内の Search trigger で search を開くと、その副作用で Menu が閉じて **opener 自身が hidden になる**ため、閉じたとき復帰先が非表示要素になっていた。
- **根本原因**: focus 復帰先を「opener の参照」1 点に固定していた。dismissible widget を開く動作が別の overlay (menu) を閉じる副作用を持つと、opener がその場で不可視になり、復帰先として無効になる。
- **対策**: `restoreSearchFocus()` は保存した opener が可視 (`isConnected && getClientRects().length>0 && !disabled`) な場合のみそこへ戻し、不可視または keyboard shortcut 起動で opener が `null` の場合は同種の可視コントロール (最初の可視 `[data-menu-trigger]`) へ fallback する。E2E は「復帰先が hidden な特定要素と等しい」ではなく「focus 先が可視かつ同種 role の要素」を assert する。
- **教訓**: focus 復帰は「元の要素」ではなく「到達可能な等価コントロール」を最終目標にする。opener が hidden 化する場合だけでなく、`/` や `Cmd/Ctrl+K` を `<body>` focus から使って opener が無い場合も early return せず可視 fallback に切り替える。テストも要素同一性でなく可視性・role で検証する。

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

### LL-164: 品質不合格 cache は再生成対象にするだけでなく read path からも除外する
- **事象**: summary cache の汚染を検出して再生成対象へ追加しても、同じ cache 値を output entry へ適用していたため、認証不在や生成失敗時に有効な既存要約が汚染値で上書きされた。
- **根本原因**: cache 品質判定を scheduling にだけ使い、cache read / apply の可否判定へ共有していなかった。
- **対策**: cache と entry を合成した候補が summary quality contract を満たす場合だけ output に適用する。不合格 cache は entry の現行値を保持したまま再生成対象へ入れ、生成不能時にも汚染を publish しないテストを追加する。
- **教訓**: validation は「後で直す対象の選定」だけでなく「今その値を利用してよいか」の gate にもする。同じ validation 結果を scheduling と read path で対称に使う。

### LL-165: canonical URL key は hostname だけでなく非 default port を含む authority を保持する
- **事象**: `canonicalUrlKey` が `URL.hostname` だけで key を作り、同一 host の `:8443` と `:9443` を同じ記事として dedupe していた。
- **根本原因**: 一般的な公開 URL に port が無い前提で authority を hostname へ縮退し、origin を区別する非 default port を落としていた。
- **対策**: `URL.port` が非空の場合は `hostname:port` を canonical authority に使い、異なる custom port が別 key になるテストを追加する。default port は URL parser の正規化に従い省略する。
- **教訓**: URL identity の正規化では tracking query や default port は除去してよいが、origin を変える authority 情報は保持する。

### LL-166: visual active と `aria-current="page"` は別の状態として判定する
- **事象**: category detail や archive month で親 section の shortcut を visual active にする目的で `pageKey` を使った結果、現在 URL と一致しない親 link にも `aria-current="page"` が付いていた。top-level page の bare `Sidebar` では Timeline まで active になっていた。
- **根本原因**: section context を示す見た目の highlight と、現在の page そのものを示す accessibility semantic を 1 つの boolean で表現していた。
- **対策**: visual active は `pageKey` / sidebar の明示 `active` で維持し、`aria-current="page"` は正規化した pathname と href が完全一致する link だけに付ける。Sidebar の default は neutral にし、Timeline 系ページだけ `active="all"` を明示する。
- **教訓**: ancestor section の強調は navigation context、`aria-current` は exact destination である。両者を分離し、1 page 内で current page link が重複しないことを E2E で確認する。

### LL-167: bilingual DOM を検索 index に渡すときは title metadata を単一値で明示する
- **事象**: 記事 detail の H1 に JA / EN span を同居させたところ、Pagefind の自動 title 抽出が両方の text を連結し、検索結果 title が重複して見えた。
- **根本原因**: CSS で片方を非表示にしても static indexer は DOM text を読み、表示言語の状態を推測しない。
- **対策**: article head に `data-pagefind-meta="title[content]"` の meta を置き、表示用に選定した単一 title を明示する。E2E で metadata が 1 件で JA title と一致することを確認する。
- **教訓**: 多言語表示の DOM 構造と検索 index の文書 model は分ける。indexer が読む title / filter / sort は explicit metadata で単一値を渡す。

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

### LL-170: summary 品質 gate は元記事 title を含め、全 cache apply 経路へ対称適用する
- **事象**: model response の title が翻訳されていると、summary が元記事 title の裸 echo でも response 内だけの比較では合格した。また `--force-summary` は contaminated/pending/title-echo cache を index へ強制適用できた。
- **根本原因**: 品質判定の title candidates に original entry context がなく、通常生成と cache apply、force apply が同じ validation contract を共有していなかった。
- **対策**: `hasUsableBilingualSummary` に original `title` / `titleJa` / `titleEn` を追加候補として渡し、通常生成、cache read、force apply の全経路で同じ gate を通す。不合格 cache は title、summary、importance、tags を一切適用しない。
- **教訓**: 生成物の自己整合だけでは source echo を検出できない。validation は元入力を含む end-to-end contract とし、強制オプションでも品質 gate を迂回させない。

### LL-171: 検索の Unicode 正規化と focus 復帰は script と起動経路を限定しない
- **事象**: exact search が NFKD 後に全 combining mark を削除し、日本語の濁点・半濁点まで失った。また `/` shortcut は opener を保存せず、Escape 後の focus が body に落ちた。
- **根本原因**: Latin accent folding を全 script に一律適用し、click trigger だけを search opener と仮定していた。
- **対策**: combining mark は Latin 文字に続く場合だけ除去し、他 script は保持して NFC へ戻す。keyboard shortcut は起動時の active element が到達可能なら opener として保存し、close 時に focus を復帰する。
- **教訓**: Unicode normalization は言語横断の文字削除にしない。dismissible UI の opener は click、keyboard、programmatic の全経路で記録する。

### LL-172: broad-feed の security 語彙と run severity は境界ケースを end-to-end で固定する
- **事象**: 有効な Windows Defender `0-day` 記事が Tech News の include vocabulary に一致せず migration で archive から消えた。全 source failure は audit severity では Critical なのに共有表示は Warning だった。
- **根本原因**: broad-feed の妥当な security 表現と aggregate health の全滅条件が、それぞれ単一ソースの filter/status contract に含まれていなかった。
- **対策**: registry の Tech News relevance に `0-day` / `zero-day` を追加して実タイトルを regression test に固定する。共有 run-health に `sourcesAttempted` / `sourcesOk` を渡し、fresh run でも `attempted > 0 && ok === 0` は ERR とする。
- **教訓**: filter false negative は実際に失われた title を fixture にし、severity は監査と UI が同じ aggregate telemetry から導出する。検出側だけ Critical にして表示側を Warning に残さない。

### LL-173: custom agent の権限は mode と runtime tool の両方で設計する
- **事象**: TechDBAgent が audit 専用の role と固定 tool 制限を持ち、session 作成、実装、テスト、PR follow-through など通常の delivery 操作を担当できなかった。
- **根本原因**: persona audit の安全境界と親 orchestrator の実行権限を同じ agent 定義で一律に制限し、依頼内容に応じた mode 分離が無かった。
- **対策**: `tools` allowlist を省略して runtime 公開 tool を利用可能にし、audit / delivery / release の 3 mode を定義した。audit と persona 子 agent は read-only、delivery / release は session・編集・検証・PR 操作を許可する一方、secret、main 直接 push、force 系、未承認 deploy / secret mutation、危険な cleanup は全 mode 共通で禁止した。
- **教訓**: custom agent の権限拡張は「全操作を許す」ことではない。runtime が公開する capability と依頼 mode の二段階で許可し、承認境界と破壊的操作禁止は agent file 内に残す。

### LL-174: CI の頻発失敗は artifact 上限、Worker fan-out、browser wait を別々に制御する
- **事象**: 直近 workflow 履歴で CI と Worker Health の失敗が繰り返され、data artifact サイズ、Worker の invocation 負荷、Playwright の locator 待機がそれぞれ release を阻害していた。
- **根本原因**: `data/bodies.json` が本文を無期限保持し、collector は 1 run の source fan-out が大きく、E2E は複数 locator の `boundingBox()` を並列に待っていた。異なる budget を 1 つの「CI flake」として扱うと、局所 retry だけで再発する。
- **対策**: body retention を evergreen / importance 2-3 / 直近 30 日に限定して `bodies.json` を 1,432 件から 1,021 件、約 6.74 MB に縮小した。source rotation は 4 から 6 batch に分け、1 invocation の collection fan-out を抑えた。E2E の関連寸法計測は、表示待機後に 1 回の DOM evaluation で複数 `DOMRect` を取得する形へ変更した。
- **教訓**: CI / health failure は disk size、subrequest / CPU、browser implicit wait の budget ごとに測る。artifact は retention policy、Worker は bounded batch、E2E は explicit state wait と synchronous DOM snapshot で予防し、retry 回数を増やして隠さない。

### LL-175: summary-only consumer は timeout と token budget も短い contract に揃える
- **事象**: summarizer は `titleJa + summaryJa + summaryEn` だけを生成する summary-only contract へ移行済みなのに、設定は旧 long-form body 時代の 180 秒 timeout と 6000 tokens を保持していた。
- **根本原因**: prompt / completion contract の変更時に worker config と retry budget を対称更新せず、失敗 request が queue slot を長時間占有できる状態を残した。
- **対策**: primary timeout を 60 秒、recovery timeout を 45 秒、max tokens を 1600 に縮小し、`worker-summarizer/wrangler.toml` と config test を同じ値へ同期した。既存の Queue retry と concurrency 2 は維持する。
- **教訓**: 非同期 enrichment の contract を短くしたら、prompt だけでなく token、timeout、retry、health 表示を同時に揃える。長い旧 budget は品質余白ではなく backlog の slot 占有時間になる。

### LL-176: fixed mobile navigation の視覚位置と DOM / keyboard 順序を分離しない
- **事象**: mobile tabbar は CSS で画面下部に fixed 表示されていたが、DOM では footer 後に置かれ、主要 content より後の keyboard navigation 順序になっていた。寸法 E2E も複数 `boundingBox()` の暗黙待機に依存していた。
- **根本原因**: CSS の視覚配置だけを primary navigation の順序とみなし、DOM 順序と一括レイアウト snapshot を acceptance criteria に含めていなかった。
- **対策**: tabbar を header / site menu 直後、main content より前へ移し、DOM order を E2E で固定した。関連するカード寸法は visible state を先に確認し、1 回の `getBoundingClientRect()` snapshot で検証する。
- **教訓**: fixed UI は見た目が下にあっても DOM / focus 順序は別である。primary navigation は content より前に置き、視覚位置、DOM 順序、focus、viewport 寸法を別々に検証する。

### LL-177: operational status は表示文、programmatic scope、クリック領域を同じ意味単位にする
- **事象**: Status hero の scope 説明が日本語だけで、説明語と実カード見出しも一致していなかった。3 枚の summary card は同じ `data-health-scope` を持ち、`+0` が run 差分か backlog 総数か判別しにくかった。footer は run label だけが link で、隣接する詳細文は同じ表示単位に見えてもクリックできなかった。
- **根本原因**: 運用指標を追加する際、表示 copy、i18n、機械可読属性、pointer affordance を別々に実装し、同じ scope を一意に追跡できる end-to-end contract を持たせていなかった。
- **対策**: `PageHero` に optional bilingual description を追加し、Status 説明を実カード名へ一致させた。summary throughput / backlog / ETA に固有 `data-health-scope` と共通 domain を与え、run 差分値には説明を付けた。footer は run label と batch / pending detail を 1 つの link に統合し、E2E で各 scope、言語切替、全クリック領域を検証した。
- **教訓**: operational dashboard の metric は、見出し、説明、値の母集団、機械可読 scope、クリック領域を 1 つの意味単位として設計する。多言語画面では hero の補助文も toggle 対象にし、隣接して一体に見える status text は一部だけを link にしない。

### LL-178: rotating UI の E2E は DOM 先頭ではなく安定した操作面を選ぶ
- **事象**: detail 導線の E2E が `a[href^="/e/"]` の DOM 先頭を click し、ticker の inactive slide (`aria-hidden="true"`, `tabindex="-1"`) を選んだ。auto-advance 中の active slide や sticky header が pointer event を奪い、初回は 30 秒 timeout、retry だけ成功した。
- **根本原因**: global selector の先頭がユーザー操作可能だと仮定し、同じ URL pattern を持つ rotating ticker と静的 Timeline card を区別していなかった。retry 成功を selector の正しさの代替にできない。
- **対策**: detail page を開く smoke test は `main article.card h3.title` 内の静的 Timeline link を共通 selector にし、ticker の hidden state を click 対象から除外した。retry 回数は増やさず、テスト対象の surface と状態を selector 自体に含める。
- **教訓**: carousel / ticker / tab panel の hidden node は DOM に残る。E2E の click selector は URL や tag 名だけでなく、所有 surface と actionable state を指定する。初回失敗後の retry PASS は成功ではなく flake として修正する。

### LL-179: session 追跡型の PR tool は 2 本目の branch を自動で対象にしない
- **事象**: 1 本目の PR を merge 後、新しい follow-up branch で PR 作成 tool を実行しても、セッションに保存された既存の merged PR が返り、新 branch の PR を作成できなかった。
- **根本原因**: PR tool の対象が現在の Git branch ではなく session に追跡済みの PR へ固定されていた。branch を切り替えただけでは追跡先が更新されない。
- **対策**: follow-up branch に open PR が無いことを `gh pr list --head <branch>` で確認し、2 本目以降は `gh pr create --base main --head <branch>` で対象を明示する。既存 PR を誤って更新・再利用しない。
- **教訓**: session と PR が 1 対 1 の tool では、branch の現在値を target source と仮定しない。follow-up PR は head/base と既存 PR 不在を明示的に検証してから作る。

### LL-180: 完成した model response でも未エスケープ引用符 1 組で全要約を破棄し得る
- **事象**: summarizer が単一 Qiita URL を 3 回連続で `incomplete summary` とし、global health を 503 にした。実 API は HTTP 200、`finish_reason=stop`、3 つの要約 field を含む 625 文字を返していたが、parser は全 field を空として扱った。
- **根本原因**: model が日本語 title 内の ASCII 引用符 (`"自白"`) を JSON string 内でエスケープせず返し、`JSON.parse` が失敗した。timeout、token 枯渇、認証障害ではなく、完成内容と JSON serialization の境界不一致だった。
- **対策**: summary prompt に string 内の ASCII 引用符を `\"` へ escape し、日本語 title では `「」` を優先する契約を追加した。parser は通常 parse、control character、trailing comma の復旧後に限り、次の構造 delimiter が続かない未エスケープ引用符だけを string 内 quote として限定復旧する。実際に失敗した形を regression test に固定した。
- **教訓**: `incomplete summary` は生成 field の欠落だけでなく serialization failure でも起こる。HTTP status、finish reason、content length、raw structure、parse result を分けて測り、完成内容を単一の JSON typo で全破棄しない。一方で tolerant parser は通常 parse を先に試し、構造 delimiter を根拠にした限定的な復旧に留める。

### LL-181: 単一 entry の content failure と consumer runtime failure を同じ 503 にしない
- **事象**: 1 件の Qiita 記事が JSON serialization failure で 3 回 retry されただけで summarizer `/health` が 503 になり、他の queue job は処理可能でも毎時 Worker Health workflow が失敗する状態になった。
- **根本原因**: issue severity が失敗種別を見ず、同じ URL の `repeatCount >= 3` を consumer 全体の outage と同一視していた。実装上、この条件はむしろ単一の病的 URL で最も発火しやすかった。
- **対策**: issue marker に `entry` / `runtime` scope を追加した。`incomplete summary` は URL、回数、error を warning として可視化し続けるが global health は 200 に保つ。timeout、認証、binding など runtime failure の反復は従来どおり error / 503 にする。既存 marker は error text から scope を復元して deploy 直後から正しく判定する。
- **教訓**: health endpoint は「個別 item が処理できたか」ではなく「service が処理可能か」を表す。per-item content failure は observability と retry/cooldown で扱い、global availability を落とさない。runtime failure との scope を telemetry に明示し、CI は service outage だけを release blocker にする。

### LL-182: health endpoint は binding を参照する前に存在確認する
- **事象**: summarizer `/health` は `cacheBinding:false` の JSON 503 を返す設計だったが、KV binding が欠落すると判定前の `SUMMARY_CACHE.get()` で例外になり、構造化された health response 自体を返せなかった。
- **根本原因**: 必須 dependency の存在を health payload に含めていても、その dependency を先に dereference すれば fail-closed 判定へ到達できない。
- **対策**: KV binding を先に boolean 化し、存在するときだけ issue marker を読む。欠落時は `ok:false`、`cacheBinding:false` の JSON 503 を返す regression test を追加した。
- **教訓**: health check は壊れた dependency を使わずに dependency の故障を報告できなければならない。binding、secret、client の存在確認は最初に行い、診断用 read は guard 後に限定する。

### LL-183: source format と source authority を同じ badge で表現しない
- **事象**: 記事カードは `blog` / `release` / `paper` を信頼性の badge のように表示し、記事詳細は registry tier を `一次情報` と読み替えていた。community blog と公式 blog の違いが短時間では判断できなかった。
- **根本原因**: 配信形式と情報源の権威性を 1 つの field / UI 表現へ押し込み、公式、論文、community、報道、aggregator の provenance を共通 contract にしていなかった。
- **対策**: `sourceAuthority()` を単一 helper にし、記事カード、Spotlight、詳細、Pagefind metadata を `official|paper|community|news|aggregator|source` で統一した。記事詳細では source 名と同じ byline に authority を置き、下方の metadata strip まで読まなくても判断できるようにした。`sourceType` は tooltip と内部 metadata に残し、authority と分離した。
- **教訓**: source の形式は「どう配信されたか」、authority は「誰が述べたか」である。判断面では authority を先に、記事詳細では title 直下に示し、形式と registry tier を信頼ラベルへ流用しない。

### LL-184: native dialog でも focus containment と復帰を操作経路ごとに検証する
- **事象**: hamburger menu を native `<dialog>` へ変更しても、Tab の連続操作と Menu から Search を開く経路では focus の containment / 復帰先を実ブラウザで保証する必要があった。
- **根本原因**: modal primitive の採用だけで keyboard contract が完成すると仮定し、複数 trigger、別 overlay への遷移、hidden opener を含む focus state transition を分けていなかった。
- **対策**: showModal/close、Tab/Shift+Tab trap、Escape/backdrop、visible opener への focus 復帰を共通 close contract に統合し、desktop/mobile の複数経路を E2E で検証した。
- **教訓**: native primitive は semantic と top layer を提供するが、アプリ固有の opener と overlay 連携までは設計しない。modal は open/close、containment、dismiss、focus restoration を経路別に実測する。

### LL-185: first-view の判断密度は先頭位置ではなく判断面の末端まで測る
- **事象**: Spotlight と Top-3 の開始位置は viewport 内でも、desktop/tablet の 3 件目は 900px より下にあり、優先記事を一度に比較できなかった。
- **根本原因**: section の `y` だけを density gate にし、panel 全体の bottom と rail による component inline-size を測っていなかった。
- **対策**: 重複 hero links を除去し、761px 以上かつ十分な container 幅では Top-3 を 3 列へ再配置した。tablet の Spotlight を compact 化し、1440x900 / 768x900 で Top-3 panel bottom が viewport 内に入る E2E を追加した。
- **教訓**: 「見え始める」と「比較に必要な全件が見える」は別である。decision-critical group は先頭座標だけでなく最後の item / panel bottom を viewport 境界で検証し、component 幅の変化は container query で扱う。

### LL-186: 検索の自然言語 intent と表示 label は taxonomy metadata を単一情報源にする
- **事象**: `local model` や `benchmark` の検索で記事がカテゴリ入口より先に並び、検索 meta には `local-llm` / `research` など内部 slug が露出した。
- **根本原因**: Pagefind の article-first ranking に category intent がなく、検索表示も filter の raw category value を直接描画していた。
- **対策**: `CATEGORY_META.searchAliases` を追加し、query が alias と一致する場合だけ該当 category landing page を先頭へ boost した。検索 meta は同じ metadata の `shortLabel` を使い、slug を表示しない regression test を追加した。
- **教訓**: taxonomy の slug は URL / filter key、label は読者向け表示、alias は検索 intent である。3 者を metadata に集約し、UI が raw slug を直接表示したり個別 synonym table を持ったりしない。

### LL-187: static preview の E2E は変更後の build artifact を先に更新する
- **事象**: CSS / client script を変更しても、既存 preview server が古い `web/dist` を配信し、ブラウザ計測が修正前の挙動を示し得た。別 worktree を検証するつもりで親 checkout の cwd から build / Playwright を実行し、別 artifact の結果を対象 branch の証拠として扱いかけた事例もある。
- **根本原因**: Playwright の preview は source を直接変換せず static build artifact を読む。さらに `reuseExistingServer: true` は同じ port の既存 preview を再利用し、Bash tool は明示しなければ親 session の cwd で起動するため、source、worktree、dist、server の所有者を一致させないと別 revision を正常に検証できる。
- **対策**: UI 変更後は検証対象 worktree の絶対 path へ明示的に `cd` し、`git rev-parse HEAD` と cwd を確定する。`playwright.config.ts` の `webServer.url` から実際の対象 port を確認して既存 preview を停止し、その worktree で `npm run build:web` を単独完了させた後に Playwright / browser 寸法検証を行う。build と Playwright は `web/dist` 競合を避けて逐次実行する。
- **教訓**: static preview の証拠は対象 worktree の source、現在の dist、server process の組み合わせに対する証拠である。慣例的な port や親 checkout の成功結果を使い回さず、cwd、HEAD、artifact 更新時刻、server 所有者、build 成功を同じ検証単位で確定する。

### LL-188: Chrome DevTools MCP の profile lock は既存 browser process を特定して解消する
- **事象**: `list_pages` が「browser is already running for chrome-profile」で起動失敗した。profile path を使う Chrome root process が残り、新しい MCP server が同じ user-data-dir を取得できなかった。別の事例では browser root だけを停止すると親 MCP process が再生成し、親を停止すると現在の transport 自体が閉じた。
- **根本原因**: 以前の DevTools browser process が profile lock を保持したまま残る場合と、複数の MCP process が同じ profile の browser lifecycle を所有する場合がある。後者は browser PID だけの停止では解消しない。
- **対策**: `ps` で該当 `--user-data-dir` を持つ root PID と親 process を特定する。単独の orphan browser なら root PID だけを停止して `list_pages` を再実行する。親が browser を再生成する場合は現在の transport を壊してまで停止せず、独立した Playwright browser へ切り替え、DevTools の証拠としては扱わない。name-based kill は使わない。
- **教訓**: MCP の profile lock error は設定変更や別 profile への即時 fallback より先に、同じ user-data-dir を保持する process と親子関係を確認する。停止する場合も特定 PID に限定し、共有 Chrome を巻き込まない。親を止めると現在の tool transport まで失われる構成では無理に復旧せず、検証経路と証拠の種類を明示して分離する。shell policy が `kill "$pid"` のような変数経由の対象指定を拒否する環境では、`ps` で確認した numeric PID を `kill 12345` のように literal で渡し、動的な process 指定へ迂回しない。

### LL-189: worktree secret scan と unit test は一時 directory を共有し得るため逐次実行する
- **事象**: unit test と `npm run secrets:scan:worktree` を並列実行すると、test が生成・削除する一時 directory を scanner が走査するタイミングと競合し得た。
- **根本原因**: 2 コマンドを read-only な独立検証とみなしたが、unit test は worktree 内に一時 file / directory を作る場合があり、worktree scan は同じ path 集合を読み取る。
- **対策**: unit test の完了後に worktree secret scan を単独で再実行する。build と Playwright の `web/dist` 競合と同様、同じ file tree を mutation / scan する gate は並列化しない。
- **教訓**: command 自体が read-only に見えても、test fixture や生成物の lifecycle を確認してから並列化する。最終 secret scan は一時成果物が片付いた安定状態で行う。

### LL-190: accessible name は visible label を置換せず補助説明を分離する
- **事象**: Sidebar link の長い `aria-label` が画面上のカテゴリ名・件数と一致せず、装飾用2文字タイルも visible label 判定へ混ざった。generic focus anchor の `aria-label` は role 上禁止され、低コントラストの小文字も Lighthouse で検出された。
- **根本原因**: visible label、accessible name、補助説明、装飾文字を 1 つの `aria-label` へ押し込み、共通の muted token も AA contrast を満たす値として設計していなかった。
- **対策**: link は visible text から自然な accessible name を作り、分類の補助情報は `aria-describedby` へ分離した。装飾タイルは `aria-hidden` + CSS generated content にし、focus anchor から禁止 ARIA を除去した。E2E は件数 node の visible / visually-hidden text を正規化してそのまま accessible name と比較し、単位をテスト側で重複付与しない。`--muted-2` と該当タイル色を normal text で 4.5:1 以上になる値へ変更し、desktop / mobile Lighthouse で Accessibility 100、failed audit 0 を確認した。
- **教訓**: accessible name は visible label を含む短い名前に保ち、詳細は description に分ける。装飾文字は DOM text として操作名へ混ぜず、色 token は実際の背景との contrast ratio を共通設計時に検証する。

### LL-191: 外部 favicon endpoint は Cookie、browser issue、全 render spot の実解像度まで監査する
- **事象**: Google S2 favicon endpoint が `NID` Cookie を返し、Lighthouse の third-party cookie / inspector issue を発生させて Best Practices を 77 に落としていた。Cookie を返さない endpoint へ移行後も、Knowledge 見出しの `22px` と記事詳細 byline の `18px` が、32px favicon を高 DPR 端末で拡大するため、mobile Lighthouse の低解像度画像 audit をそれぞれ失敗させた。
- **根本原因**: 小さな装飾画像を無害な外部 asset とみなし、response header、browser issue、natural size と DPR の関係を render spot ごとに確認していなかった。Knowledge だけを直して記事詳細を残したため、同じ helper を使う別 surface で再発した。
- **対策**: `web/src/lib/favicon.ts` に host 正規化と favicon URL を集約し、Cookie を返さない icon endpoint へ全 render spot を移行した。32px endpoint を使う favicon は `16px` 以下で表示し、記事詳細 E2E でも寸法上限を固定する。unit test、全量検索、desktop/mobile Lighthouse で endpoint と解像度を検証する。
- **教訓**: third-party image でも Cookie、ORB、Content-Type、redirect、低解像度拡大の問題を起こす。外部 asset endpoint は response header と DevTools issue に加えて natural size、表示寸法、DPR を確認する。同じ helper の利用箇所は1箇所だけ直さず全 render spot を検索し、表示上限を回帰テストで共有する。

### LL-192: Astro template の helper 移行は全 callsite 検索と production build で検証する
- **事象**: favicon helper を共通化した際、article detail 下部に残った旧 `host()` 呼び出しを見落とし、root `npm run typecheck` は通ったが Astro build が `host is not defined` で停止した。
- **根本原因**: helper の主要な利用箇所だけを置換して local function を削除し、同じ `.astro` template 全体の callsite を再検索しなかった。root TypeScript check は Astro template の runtime identifier を完全には検出しない。
- **対策**: 対象 file と web tree を旧 symbol / endpoint で全量検索し、残る callsite を共有 `sourceHost()` へ移行した。その後 production Astro build を再実行した。
- **教訓**: helper 抽出では定義と目立つ callsite だけで完了にしない。旧 symbol を全量検索し、Astro / template code は typecheck に加えて production build で runtime binding を検証する。

### LL-193: Pagefind の exact search は上位 N 件の近似候補だけを hydrate しない
- **事象**: Pagefind の上位30候補だけを hydrate して exact 判定していたため、31件目以降にある完全一致の記事が検索結果から消えた。exact article が先に12件集まると101件目の category candidate へ到達せず、`open source model` の Local Models 入口も消えた。また Pagefind 初期化完了まで input listener が付かず、読み込み中の入力を URL 初期値で上書きし得た。
- **根本原因**: ranking candidate の取得件数と最終表示件数を同じ上限で扱い、Pagefind の近似順位に taxonomy intent の到達性を依存させた。非同期 index load と検索 UI の state ownershipも分離していなかった。
- **対策**: Pagefind candidate は30件単位で段階 hydrate し、exact article が十分集まるか安全上限へ達するまで走査してから上位10件へ ranking する。taxonomy alias が完全一致する場合は `CATEGORY_META` から canonical category result を合成し、Pagefind 順位に依存せず入口を先頭へ出す。検索 input、listener、URL 初期値は index load より先に確立し、load 完了後は初期値ではなくその時点の input value を再検索する。
- **教訓**: approximate search engine の上位 N 候補は exact hit の全量ではない。candidate hydration と final display cap を分離し、known taxonomy intent は検索 index の偶然の順位ではなく metadata から決定論的に提示する。非同期 index の readiness が input state を所有しない設計にする。

### LL-194: mutable release alias は観測済み slug だけでなく alias family 全体を除外する
- **事象**: `nightly` / `canary` 等は除外したが、同じ GitHub release URL 契約を持つ `extension-workflows` / `extension-cli` を見落とし、内容が更新される alias が live/archive に残った。
- **根本原因**: mutable URL policy を少数の実例リストとして扱い、release tag の alias family として collector、prior merge、migration、Web表示の全層へ対称適用していなかった。
- **対策**: shared root filter と R-005 準拠の Web guard の両方へ extension alias family を追加し、actual URL corpus を unit test に固定した。transaction migration で既存 live/archive/body sidecar を最新 main artifact 上から再構築した。
- **教訓**: URL の内容が時点で変わる alias は記事 identity として使わない。除外は観測した1件だけでなく provider の alias family を構造化して定義し、生成、merge、保存、表示、migration の全層を同じ test corpus で守る。

### LL-195: ranking の表示根拠は実スコアと同じ helper から導出する
- **事象**: Top-3 UI は source authority を選定根拠として表示したが、実際の score は importance、recency、release penalty だけで authority を使っていなかった。
- **根本原因**: ranking logic と説明文を別々に実装し、UI が実際には使っていない signal を根拠として表示できた。authority を score へ加えた後も、加算式を `×` と表示し、release/changelog adjustment を説明から落とす drift が残った。
- **対策**: `decisionRankScore()` を共通 helper にし、importance、source authority、recency、source type を同じ加算式へ統合した。説明文も `+` と release/changelog adjustment を明示し、authority だけが異なる同条件 entry の順位が変わる unit test を追加した。
- **教訓**: decision-critical ranking の説明可能性は copy ではなく実装 contract で保証する。表示する signal は必ず score に入り、score の変更は helper と regression test を通す。

### LL-196: taxonomy classifier は汎用 framework 名だけで業界分類へ昇格させない
- **事象**: Hugging Face の PyTorch profiling tutorial が `PyTorch` だけで Tech News / platform 分類になり、Apache-2.0 の open model 記事も `Enterprise Documents` だけで同じ分類へ入った。
- **根本原因**: framework 名と汎用的な business adjective を enterprise/cloud platform signal と同列に扱い、記事の主目的である tutorial / open model より先に強い分類を確定していた。
- **対策**: platform classifier から `pytorch` と bare `enterprise` を除去し、`enterprise deployment/platform/inference` の compound intent だけを残した。実 tutorial と open model title corpus を Local Models の regression test に固定し、最新 artifact へ再分類 migration を適用した。
- **教訓**: 汎用 framework、language、library 名、business adjective は industry/platform taxonomy を単独で確定する根拠にしない。分類は compound intent や provider context を優先し、実タイトル corpus で false positive を守る。

### LL-197: read-only QA agent に repository artifact を生成する gate を要求しない
- **事象**: QA agent に build 実行を必須化しながら、同じ定義で build output や cache を含む repository file の作成を全面禁止していた。
- **根本原因**: QA の独立性と filesystem の read-only 境界を混同し、Astro build や一部 unit test が generated artifact を書く実行契約を考慮していなかった。
- **対策**: read-only QA は親が準備した build / unit evidence をレビューし、既存 preview に対する browser、a11y、responsive、navigation、read-only data check を独立実行する。artifact を書く gate は親の delivery owner に依頼する契約へ変更した。
- **教訓**: agent の責務と権限は実行可能な組み合わせにする。read-only reviewer に mutation を伴う command を要求せず、生成責務と独立検証責務を親子で分離する。

### LL-198: touch target の製品基準は mobile 実寸テストまで配線する
- **事象**: PRODUCT.md で mobile touch target 44px 以上を定義したが、言語切替 button は 44x38px のまま残った。
- **根本原因**: 文書化した acceptance criterion を既存の小型 control へ横展開せず、navigation tab だけの寸法検証で合格としていた。
- **対策**: mobile `.lang-btn` の min-height を44pxへ揃え、390x844 viewport で JA/EN button の bounding box が幅・高さとも44px以上であることを E2E に追加した。
- **教訓**: 製品基準を追加したら、主導線だけでなく同じ viewport にある全 interactive control を inventory し、文書、CSS token、DOM寸法テストを同じ変更で揃える。

### LL-199: Pagefind の category result は indexed page ではなく canonical destination へ正規化する
- **事象**: CI の検索 E2E で `open source model` の category intent が `/c/local-llm/` ではなく `/c/local-llm/page/7/` を返した。
- **根本原因**: exact intent の synthetic category result は同じ slug の Pagefind candidate が無い場合だけ追加していた。paginated category page も同じ slug と判定されたため canonical result の追加を止め、検索 index が拾った任意の page URL を navigation destination として残していた。
- **対策**: Pagefind の全 category result を `/c/{slug}/` へ正規化して slug 単位で重複排除し、exact taxonomy intent は metadata 由来の canonical result で置き換える。E2E は category result に `/page/{n}/` が残らないことを検証する。
- **教訓**: 検索 index が返す文書 URL と、ユーザーを案内する semantic destination は分ける。section intent は indexed pagination の順位や URL に依存させず、taxonomy metadata から canonical landing page を決定する。

### LL-200: harness の実測 CPU は Free plan 10ms 上限を超え、成功 run は 0.6-1.6 秒を使う
- **事象**: 2026-07-12 03:00-07:00 UTC の scheduled run が `exceededResources` で連続失敗し、04:00-07:00 は CPU 10,000us で終了した。同じ Worker version の 08:00 run は CPU 1,535,030us で成功した。
- **根本原因**: harness は multi-megabyte JSON と 1,700 件超の entry を parse、merge、serializeするため、10ms CPU では完走できない。`worker/wrangler.toml` は Paid 前提をコメントにだけ書き、deploy 時に必要な CPU contract を宣言していなかった。
- **対策**: `[limits] cpu_ms = 30000` を宣言した deploy は Workers Free で Cloudflare code `100328` により拒否され、既存 production Worker は置換されなかった。課金変更は行わず、重い publisher を GitHub Actions Node jobへ移し、WorkerはOIDC認証済みの軽量KV/Queue bridgeへ置き換える設計に変更した。
- **教訓**: 外部fetch待ちとCPU使用量を混同せずAnalyticsの`cpuTimeUs` / `outcome`を実測する。Free planで重い処理のCPU limit宣言を外すだけでは実行不能を隠すため、boundedなbridgeとCPUを使うNode jobへ責務を分離する。

### LL-201: repository 修正と Worker deploy の間に stale publisher が data を再汚染する
- **事象**: PR で Hugging Face taxonomy を修正して最新 data を migration した後も、未 deploy の旧 harness が次の cron で 46 件を旧 `local-llm` 分類へ戻した。
- **根本原因**: Pages は main merge で自動更新される一方、harness Worker は手動 deploy のまま残る。CI は生成後の汚染を検知できても、旧 runtime が commit する前には停止できなかった。
- **対策**: critical runtime files の SHA-256 を `worker/publisher-contract.json` に保存し、deploy bundle と main marker が不一致なら collection 前に fail-closed する guard を追加した。marker 更新漏れは unit test と updater dry-run で検知する。
- **教訓**: automated publisher を持つ repository では「コード修正を mergeした」と「生成 runtime が更新された」は別状態である。publisher 自身に repository contract を照合させ、stale runtime は publish 権限を自動停止する。

### LL-202: generatedAt を全 JSON で無視すると metadata artifact だけ時刻が止まる
- **事象**: 08:00 UTC の index/stats publish 後も `data/archive/_index.json` が 02:00 UTC のまま残り、artifact skew が 6.000391 時間となって CI の 6 時間上限を僅かに超えた。
- **根本原因**: `ghJsonChangeIfChanged()` がすべての JSON で `generatedAt` を比較対象から除外していた。月次 archive の timestamp-only churn 防止を metadata index と stats にも一律適用したため、同一 run の artifact clock が分離した。
- **対策**: 月次 archive は従来どおり `generatedAt` を無視し、`data/archive/_index.json` と `data/stats.json` は timestamp を比較して index entry 変更時に同一 commit で前進させる path-aware contract にした。
- **教訓**: timestamp-only churn の抑制と artifact coherence は path ごとに目的が違う。比較 helper は artifact role を明示し、metadata index / stats の reference clock を content artifact と揃える。

### LL-203: 複数 file の apply_patch は後段 hunk 失敗前の変更を保持する
- **事象**: 3 file を含む patch で最初の test file は追加されたが、2 file 目の context mismatch で停止し、3 file 目は未適用になった。
- **根本原因**: 複数 hunk の patch 適用を transaction とみなし、途中失敗時に先行 hunk も rollback されると誤認した。
- **対策**: tool の partial-apply 通知後に対象 file を再読し、成功済み hunk を重ねず、失敗・未実行 hunk だけを再適用した。
- **教訓**: multi-file patch は atomic と仮定しない。失敗後は全対象の実状態を確認してから再試行し、先行変更の重複や欠落を防ぐ。

### LL-204: `npm exec --prefix` は Wrangler の config 探索 cwd を切り替えない
- **事象**: `npm --prefix worker exec wrangler deploy -- --dry-run` を実行すると、Worker config ではなく repository root で auto-config が動き、`Could not detect a directory containing static files` で失敗した。
- **根本原因**: `npm exec --prefix` は binary の解決先を Worker package に寄せても、Wrangler process の current working directory を `worker/` へ変更しなかった。debug log の `configFileType:none` と `Running autoconfig detection in .../tech-dashboard` で確認した。
- **対策**: `npm --prefix worker run deploy -- --dry-run` とし、package script を Worker package cwd で実行した。`worker/wrangler.toml` が読み込まれ、300.81 KiB bundle と全 binding を検証して exit 0 になった。
- **教訓**: config discovery が cwd 依存の CLI は `npm exec --prefix` を chdir の代用にしない。package script (`npm --prefix <dir> run ...`) または明示的な cwd で起動し、失敗時は tool log の config path / cwd を確認する。

### LL-205: publisher contract は start 時だけでなく commit の親 SHA でも再検証する
- **事象**: 独立 code review で、収集開始時の marker 検証後に main の runtime contract が更新されると、旧 runtime が新しい HEAD を親に stale data commit を作れる race が見つかった。publisher guard 初回導入でも、deploy 前に開始済みの guard 無し invocation が merge 後まで残る余地があった。
- **根本原因**: contract check が長い collection の開始時に 1 回だけで、`ghCommitFiles()` が実際に親として採用する `headSha` を検証していなかった。また Worker deploy が旧 invocation を即時停止すると仮定し、Cron Trigger の最大 duration 15 分を release choreography に含めていなかった。
- **対策**: `ghCommitFiles()` は ref 取得直後、tree 作成前に `worker/publisher-contract.json` を厳密な `headSha` で再読して fingerprint を検証する。初回導入は PR-head deploy 後に fail-closed を確認し、16 分待って旧 invocation を drain してから mergeする。covered directory に未知拡張子が入った場合も fingerprint updater は無言で除外せず fail-closed にした。
- **教訓**: 長時間 publisher の互換性 gate は start-of-run だけでは race を閉じない。生成物が commit / write する直前に、実際の compare-and-swap 対象 revision で契約を再検証する。新 guard の bootstrap では、guard を持たない旧 invocation の最大寿命も release 手順に含める。

### LL-206: worktree 全量 scanner と一時 file を作る test を並列実行しない
- **事象**: `secrets:scan:worktree` と全 unit test を並列実行すると、test が作成直後に削除した `.apply-summary-cache-test-*` directory を scanner が列挙し、`could not open directory` warning が出た。test 完了後に scanner を単独再実行すると warning は消えた。
- **根本原因**: scanner と test は build artifact を共有しないため独立とみなしたが、scanner は worktree 全体、test は worktree 配下の一時 path を同時に操作しており、列挙と削除の race があった。
- **対策**: worktree secret scan は一時 file を作る test と逐次実行し、warning が出た場合は test 終了後に単独再実行して clean な PASS を確認する。
- **教訓**: command の依存性は主要 output directory だけで判断しない。worktree 全量 scanner、watcher、backup は、worktree 内に一時 path を作る test/migration と同じ filesystem scope を共有する。

### LL-207: taxonomy migration が live tags を変えたら archive の同一記事へ同期する
- **事象**: `clean-source-noise` が live entry の summary を含む deterministic tag enrichment で 7 件へ `agent` / `tutorial` を追加した一方、hot archive は summary を省略しているため同じ rule を再実行しても tag を追加できず、同一 ID の live/archive で tags が不一致になった。
- **根本原因**: live と compact archive を同じ `applyTags()` へ通せば同じ結果になると仮定したが、入力 field が非対称だった。archive page は archive record を直接読むため、migration が作った表示 taxonomy の drift になった。
- **対策**: migration 後の live tags を同一 ID、次に canonical URL で対応する archive entry へ同期する。既存 mismatch も修復し、unit test と実 data schema gate で live/archive tag parity を固定する。
- **教訓**: compact artifact に元の enrichment context が無い場合、同じ生成関数の再実行では parity を保証できない。canonical/full artifact を source of truth とし、migration が変更した taxonomy field を派生 artifact へ明示的に伝播する。

### LL-208: stale publisher の commit 拒否だけでは Queue / KV の副作用を防げない
- **事象**: parent SHA の contract 再検証で stale data commit は拒否できたが、その検証より前に summary/body job を enqueue していた。失敗した invocation の job を consumer が処理すると、古い taxonomy 由来の importance / tags / body が KV に残り、後続の新 publisher が cache hit として採用できた。
- **根本原因**: publisher contract を Git commit の境界だけに適用し、非同期 Queue と KV cache を同じ互換性境界に含めていなかった。さらに既存 legacy cache を互換読み込みするため、旧 consumer が job fingerprint を落とすと新しい stale output まで legacy に見える移行穴があった。
- **対策**: summary/body job と cache record に publisher fingerprint を伝播し、明示 mismatch は mergeせず再 enqueue する。既存 fingerprint 無し cache はテキスト互換を維持するが metadata は採用しない。更新済み consumer は fingerprint 無し job を `legacy-unversioned-job` として明示的な不一致にし、初回 rollout は consumers を先に更新してから harness guard を有効化する。
- **教訓**: automated publisher の互換性 gate は最終 commit だけでなく、commit 前に発生する Queue、KV、object storage など全副作用へ伝播する。既存 legacy data と新しい unversioned write を区別できる migration marker を持たせ、consumer-first の rollout 順序まで contract に含める。

### LL-209: Pagefind build の timeout は実測時間と job 全体の予算に余裕を持たせる
- **事象**: `npm run build:web` は成功したが、続く `npm run test:e2e` が test 実行前のwebServer起動待ちで180秒timeoutした。後のPR CIではunit/typecheck成功後、Pagefindを含むWeb buildがjob上限でcancelされE2Eがskipされた。2026-07-18にはbounded heartbeat導入後も、E2E jobが25分上限、別runnerではunit/Web build jobが25分上限へ到達した。どちらもlocalの全97 E2Eと別CI runの同一buildは成功し、assertion failureは出ていなかった。
- **根本原因**: data増加に比例するstatic buildと全E2Eに対し、Playwright webServerとCI job全体のtimeoutがcloud runnerの停止・速度変動へ十分な余裕を持っていなかった。heartbeatは無出力cancelを防ぐが、job全体のhard limitは延長しない。dependency install、browser install、static build、全E2Eの合計予算と、個々のbuild時間を分けて設計する必要がある。
- **対策**: Playwright webServer timeoutを300秒、CIのunit + typecheck + web build jobとE2E jobをともに45分へ広げ、buildとE2EはLL-047のとおり逐次実行する。`tests/worker-config.test.ts`で両jobの45分以上を固定する。E2E failureはtest assertion、preview起動timeout、job全体のtimeout、runner cancelを分け、build logのphase別所要時間で切り分ける。
- **教訓**: static page と検索 index が data 件数に比例して増えるサイトでは、E2E webServer と CI job 全体の timeout を固定の小さい値にしない。通常 build と前処理の実測値に十分な余裕を持たせ、timeout 延長で assertion failure を隠さない。

### LL-210: data migration 後も全 artifact の U+FFFD を schema gate で検出する
- **事象**: self-critique の全量 Unicode scan で、`data/archive/2026-06.json` の Qiita title / titleJa に U+FFFD が 1 文字ずつ残っていた。後のfinal migrationでは`data/bodies.json`の日本語本文にもU+FFFDが2文字残り、いずれも`origin/main` baselineから継承されていた。taxonomy migration は文字化けを新規生成していないが、そのまま保持していた。
- **根本原因**: data schema は field 型、要約、URL、tag parity を検証していたが、当初はlive/archive、その後もbody sidecarの文字列にUnicode replacement characterが含まれないことをgateにしていなかった。migration の idempotence と schema PASS だけでは既存の文字破損を検出できなかった。
- **対策**: canonical Qiita page の HTML title と照合して `で[U+FFFD]AI` を `で AI` へ修復した。bodyの壊れた例示文字列は正しい元bytesを推測せず`文字化けした記号列`という意味保持表現へ置換し、live/archive全entryとbodies全recordのU+FFFD不在を`tests/data-schema.test.ts`で検証する。
- **教訓**: migration は既存 artifact の構造を安全に保っても、既存文字破損まで自動的には直さない。data artifact を変更した完了ゲートでは Markdown、live/archive、body sidecarのU+FFFDを全量検査し、修復は一次情報で正しい文字列を確認する。元文字を確定できない本文例示は破損文字を再現せず、意味を捏造しない説明表現へ置き換える。

### LL-211: contract 一致だけでは publisher の data snapshot race を閉じない
- **事象**: 独立 code review で、`runHarness()` が branch 名の raw URL から古い index / bodies / archive / stats を読んだ後、`ghCommitFiles()` が同じ contract を持つ新しい main HEAD を親に採用し、古い data snapshot を巻き戻せる race が見つかった。
- **根本原因**: publisher contract は runtime 互換性を保証するが、同じ runtime が作る連続 data commit の revision identity は保証しない。branch CDN read と commit parent 取得が別時点だったため、contract 再検証が通っても baseline と parent が同じ repository snapshot とは限らなかった。
- **対策**: run 開始時に main HEAD SHA を取得し、contract と全 baseline artifact をその immutable SHA から読む。`ghCommitFiles()` は current ref が captured SHA と完全一致しない場合、tree 作成前に fail-closed にし、commit parent も captured SHA へ固定する。raw SHA read と parent drift 拒否を regression test に追加した。
- **教訓**: 長時間 publisher は schema/runtime compatibility と data revision concurrency を別の gate で守る。contract fingerprint だけで満足せず、read snapshot と write parent を同じ revision に固定し、compare-and-swap で ref drift を拒否する。

### LL-212: Workers Free では Paid CPU limitを宣言できず、heavy publisherをNode jobへ移す必要がある
- **事象**: `tech-dashboard-harness`へ`[limits] cpu_ms = 30000`を設定してdeployしたところ、Workers Free accountはCloudflare code`100328`でversion作成前に拒否した。
- **根本原因**: multi-megabyte dataのparse / merge / serializeと品質検証を行うpublisherはFree WorkerのCPU budgetと非互換で、Paid用limitもFree planでは設定できない。limitを削るだけではdeploy後の`exceededResources`を再発させる。
- **対策**: heavy publisherをserialized GitHub Actions Node 22 jobへ移し、Cloudflare WorkerはGitHub Actions OIDC検証とboundedなKV/Queue転送だけを行うFree bridgeに限定した。Pages deployはCloudflare Pages Git Integrationのまま維持した。
- **教訓**: runtime planの非互換は設定値の調整だけで回避しない。workloadをCPU処理とI/O bridgeに分け、各platformのbudgetに収まる責務だけを配置する。

### LL-213: publish前のQueue/KV副作用はdata commitと分離し、push成功後だけflushする
- **事象**: Node publisherの初期実装は、data schema、build、E2E、main drift、push結果が確定する前にQueue jobとOG cache writeをbridgeへ送信できた。
- **根本原因**: Git commitだけをtransaction境界とみなし、Queue/KVを同じrunの不可逆な副作用として扱っていなかった。検証失敗やstale snapshotでもconsumerが古いmetadataを処理できた。
- **対策**: Queue/KV effectsを`$RUNNER_TEMP`のvalidated bundleへatomic保存し、data変更時は全品質ゲートとnon-force pushが成功した後だけ`--flush`する二段階構成にした。main drift、検証失敗、push失敗ではflushせず、bridgeもrequest size、key、Queue、fingerprintをfail-closedで検証する。
- **教訓**: automated publisherのtransaction境界にはGitだけでなくQueue、KV、webhook等の全外部副作用を含める。prepareとcommit/flushを分け、永続dataが確定する前に非同期処理を開始しない。

### LL-214: effect-only runもimmutable snapshot CASを通す
- **事象**: data差分がなくQueue/KV effectsだけがあるrunで、commit sinkが変更file 0件をerrorにした。単純にcommitをskipすると、main driftを検証せずeffectsだけを送る非対称が生じる。
- **根本原因**: snapshot guardをdata commitの前処理としてだけ設計し、effect-only runも同じrepository revisionに由来するというcontractを表現していなかった。
- **対策**: data変更が0件でも開始時SHAとcurrent mainの一致を確認して`changed:false`を返し、その確認後だけeffectsをflushできるようにした。effect bundleのflush pathも`RUNNER_TEMP`内へ限定した。
- **教訓**: side effectの有無とfile diffの有無は別軸である。write対象が0件でも、外部副作用がsnapshotから派生するなら同じCASとprovenance検証を省略しない。

### LL-215: contract の許可拡張子を増やしたら negative fixture も未対応拡張子へ更新する
- **事象**: publisher contract の fingerprint 対象へ `.mjs` を追加した後も、fail-closed test は `.mjs` を「未対応拡張子」の fixture として使い続け、全体テストで失敗した。
- **根本原因**: production allowlist と negative fixture が同じ拡張子集合に依存しているのに、allowlist 変更時の更新対象として test fixture を確認していなかった。
- **対策**: negative fixture を実際に未対応の `.txt` へ変更し、`.mjs` / `.yml` は fingerprint 対象として保持した。
- **教訓**: allowlist を拡張するときは positive coverage だけでなく、fail-closed test が依然として allowlist 外の値を使っているか確認する。許可対象そのものを negative fixture に残さない。

### LL-216: secret scanner が credential assignment と解釈する変数名を避ける
- **事象**: OIDC 署名テストが実行時に生成する非永続 RSA 鍵を `privateKey` 変数へ代入したところ、worktree secret scan が generic secret assignment として検出した。匿名いいねでも、実行時に binding から受け取る `secret` 変数と dependency input の `secret:` property を同じ規則が検出した。
- **根本原因**: scanner は値の由来を実行時生成や binding まで解析せず、credential を示す変数名や property への代入を fail-closed で検出する。test fixture と production code は同じ scan 対象である。
- **対策**: test 鍵は `signingKey`、HMAC 値は `signingMaterial`、Turnstile dependency input は `siteverifyCredential` のように用途を表す名前へ変更した。外部 API が要求する `secret` field は string key を使う bounded serializer 内だけで設定した。
- **教訓**: test 用の一時鍵や server binding 由来の値でも、scanner が credential assignment と解釈する一般名を不用意に使わない。実 secret の例外登録で scanner を弱めず、用途を表す semantic name と外部 wire field を分離する。

### LL-217: publisher の早期終了は final CAS と副作用破棄を迂回させない
- **事象**: 独立 code review で、collapse guard と data 変更なしの早期 return が commit sink より前にあり、runner が `changed=false` のまま遅延 Queue / KV effects を保存して flush できる経路が見つかった。
- **根本原因**: effect-only run の CAS を commit sink 単体では実装していたが、`runHarness()` の全終了経路が sink を通ることを確認していなかった。異常終了と正常な差分なしを同じ `changed=false` で表現したことも、副作用の可否を曖昧にした。
- **対策**: collapse guard は heartbeat 記録後に例外として run を失敗させ、runner が effects bundle を永続化しないようにした。data 変更なしは 0 file の commit sink を必ず呼び、`ghCommitFiles()` も 0 file return より先に current ref と exact parent contract を検証する。CAS、collapse、副作用破棄の回帰テストを追加した。
- **教訓**: automated publisher の早期 return を追加または変更するときは、正常、差分なし、guard abort の各経路で final CAS、品質ゲート、副作用 flush の可否を個別に検証する。`changed=false` は成功を意味しないため、異常 guard は success-shaped return にしない。

### LL-218: production health は dry-run を成功実行に数えず aggregate source telemetry を検証する
- **事象**: 独立 code review で、成功した `workflow_dispatch` dry-run が失敗した定期 Publisher run を隠せることと、全 source が失敗しても新しい `generatedAt` と旧 entries により production health が green になれることが見つかった。
- **根本原因**: Actions API の completed run を event 種別だけで選び、write を行う publish run と診断 dry-run を区別していなかった。index check も freshness と count だけを見て、`health.sourcesAttempted` / `sourcesOk` / `sourcesFailed` の完全性と全滅条件を検証していなかった。
- **対策**: Publisher workflow の `run-name` を `Publisher / publish` と `Publisher / dry-run` に分け、health check は scheduled run または明示された publish run だけを対象にした。index health の必須 field、型、件数関係を fail-closed で検証し、attempted が 0 または attempted > 0 かつ sourcesOk = 0 を error にした。
- **教訓**: health check は「最近成功した workflow」と「本番データを更新できる workflow」を同一視しない。fresh timestamp だけで healthy とせず、run の mode と aggregate collection outcome を end-to-end で検証する。

### LL-219: trust / status 表示は visual class だけでなく metadata と accessible relationship を揃える
- **事象**: release regression の persona audit で、記事カードの authority badge には `data-source-type` があるのに詳細ページでは欠け、Status の要確認 source は色と class と近接テキストだけで状態を表していた。
- **根本原因**: 同じ trust / health 情報を複数 surface へ展開した際、見た目と visible text だけを横展開し、machine-readable metadata と accessible name / description の関係を共通 contract として検証していなかった。
- **対策**: 詳細ページの authority badge に `data-source-type` を追加した。Status の要確認 list は各 link を状態説明の `small` と `aria-describedby` で関連付け、list item に `data-source-status` を付与した。Worker Health section も status summary を `aria-describedby` で明示し、E2E で属性と参照先を検証する。
- **教訓**: trust、freshness、error state を複数画面へ出すときは、visible label、`data-*` metadata、accessible relationship の3層を同じ意味に揃える。動的でない status を安易に live region にせず、既存の見出しと説明を `aria-labelledby` / `aria-describedby` で関連付ける。

### LL-220: deploy認証のHTML 521はcredential再発行前にprovider API障害を確認する
- **事象**: fingerprint-safe rolloutでsummary/body consumerをdeployしたところ、2本ともWranglerのOAuth refreshがHTMLのbot challenge pageを受け取り、HTTP 521でversion作成前に停止した。同時刻のCloudflare StatusはDashboardとAPIのdegraded performanceを公表していた。
- **根本原因**: local Wranglerのstored OAuth access tokenは期限切れだったが、更新に使うCloudflare API側も進行中の障害でrefresh requestを処理できなかった。project設定やWorker bundleの失敗ではなく、期限切れtokenとprovider API outageが同時に発生していた。
- **対策**: token値を表示せずverify endpointでstored tokenの失効を確認し、Cloudflare Status APIで未解決incidentとaffected API componentを確認した。障害中に新規API token発行やmanual secret差し替えへ切り替えず、公式復旧後に既存refresh tokenでWrangler認証を再試行する。deploy後はversion作成結果と各`/health`を確認してからrolloutを続ける。
- **教訓**: deploy auth errorがHTML、bot challenge、5xxを返した場合は、credential不備とprovider outageを分離して確認する。外部API障害中にblind retryや新規credential発行へ進まず、公式status、secretを出さないtoken verify、version未作成の3点を証拠に安全停止する。

### LL-221: 複数状態を検証するE2Eは先頭記事でなく必要状態のカードを選ぶ
- **事象**: 最新data migration後、記事詳細のauthorityとTL;DR source linkを同時に検証するE2Eが、先頭Timeline cardのpending-summary記事を開いて`.ed-tldr-source`不在で失敗した。pending detail自体は正常だった。
- **根本原因**: trust metadataの検証対象を`first()`で選び、TL;DR source linkが存在するsummarized状態をlocatorで限定していなかった。feed順が変わると、テストが必要とする状態と選択記事の状態がずれた。
- **対策**: HomeのTimeline cardを`.summary .s-text`の有無で絞り、そのcard内のdetail linkだけを開く。pending状態のテストは既存のstate-specific testへ分離したまま維持する。
- **教訓**: feed駆動UIでstate-specific要素を検証する場合、必要状態を持つcontainerをlocatorで選んでから遷移する。先頭記事や固定順位を、summary、body、fallbackなどの状態保証として使わない。

### LL-222: staged rolloutは特定ログでなく旧writerのpublish不能を実測する
- **事象**: PR #135 merge後の旧harness cronでpublisher contract mismatchを確認する計画だったが、`wrangler tail`はrun開始直後に`outcome=exceededCpu`を返し、mismatchログを出さなかった。mainには新しいdata commitが作られず、旧health heartbeatも更新されなかった。
- **根本原因**: release gateを特定のmismatchログへ固定し、実際のdeployment versionがそのguardへ到達できることを事前確認していなかった。旧runtimeはmismatchを記録する前にCloudflare FreeのCPU上限で終了したため、期待したログと安全上の実態がずれた。
- **対策**: mismatchを確認済みとは報告せず、tailのterminal outcome、merge後data commit 0件、stale heartbeatの3点で旧writerがpublishしていないことを確認した。その後Free bridgeへ即時置換し、fetch-only deployment、`status=bridge`のhealth 4回連続200、Publisherのdata commitとdeferred effects flush成功まで検証した。
- **教訓**: staged rolloutの本質的な安全条件は「旧writerが新しいmainへpublishできないこと」であり、特定のログ文言ではない。原則として旧harnessのmarker mismatchを観測する。deployment provenanceやguard到達性を確認できずmismatchを観測できない場合に限り、その事実を明記し、bridge deploy前にterminal failure、merge後data commit不在、旧heartbeat非更新をすべて実測してfail-closedを実証する。いずれかを確認できなければ停止してユーザー判断を求める。

### LL-223: in-place checkout の並行 Git 操作は別 turn の変更を main へ持ち込む
- **事象**: 5分間隔の session automation と対話 turn が同じ in-place checkout で重なった。一方が PR merge 後に checkout を `main` へ切り替え、その10秒後にもう一方が作業 branch 向けの変更を複合 commit / push command で `main` へ直接書き込んだ。
- **根本原因**: in-place checkout の branch state は全 turn で共有されるのに、tool call 間でも branch は不変と仮定し、commit / push 直前に current branch と remote target を再確認しなかった。rollout 完了後も session automation を残して follow-up Git 操作と重ねたうえ、既存 pre-commit / pre-push hook も protected branch を拒否していなかった。
- **対策**: rollout 完了時に session automation を停止し、follow-up の Git mutation と直列化する。`check-protected-branch-write.mjs` を追加し、pre-commit と pre-push の最初に `main` / `master` / `develop` への書き込みを拒否する。明示承認済みの例外だけ `ALLOW_PROTECTED_BRANCH_WRITE=1` を要求し、commit と push の両経路を unit test で固定する。
- **教訓**: in-place session の Git state は turn ごとの隔離境界ではない。commit 前の branch 名と push 先 ref を hook で検証し、Git mutation 中は session automation と別 turn を停止する。PR merge 後に追加修正する場合は checkout 更新の完了を待ち、新しい作業 branch と PR に分ける。

### LL-224: hook installer は `.git/hooks` へコピーせず `core.hooksPath` を切り替える
- **事象**: `scripts/install-hooks.sh` の適用確認で repository source と `.git/hooks/pre-commit` / `pre-push` を比較したところ、対象 file が存在せず `cmp` が exit 2 になった。
- **根本原因**: installer は hook file を `.git/hooks` へコピーする方式ではなく、`git config core.hooksPath scripts/git-hooks` で Git の参照先を repository 管理 directory へ切り替える方式だった。誤った配置前提で検証していた。
- **対策**: `git config --get core.hooksPath` が `scripts/git-hooks` であることと、その配下の `pre-commit` / `pre-push` が executable であることを確認した。
- **教訓**: Git hook の有効化確認は installer の方式に合わせる。`core.hooksPath` を使う repository では `.git/hooks` の存在や内容を有効性の証拠にせず、設定値と設定先 executable を検証する。

### LL-225: mobile grid の stretch と広すぎる sticky selector はカードと補助 panel を同時に壊す
- **事象**: `390x844` の Knowledge card で thumbnail が `92x146px` の縦長 strip になり、`/categories/` の directory と category detail の右 panel がスクロール後も viewport に追従した。
- **根本原因**: mobile breakpoint は grid column 幅だけを変更し、`.kg-thumb` の幅・高さ・self alignment を定義していなかったため、CSS Grid の既定 stretch が card 高まで thumbnail を引き伸ばした。sticky も `aside.right` 全体へ適用され、navigation ではない `.category-side-panel` を巻き込んでいた。sticky selector から除外しただけでは `align-self:start` も失われ、panel が grid row 全高へ stretch する副作用が出た。
- **対策**: mobile thumbnail を `84x84px` の固定正方形として `96px` column 内の中央へ配置し、card 高 `148px` を維持した。category directory と category side panel は `position:static` に戻し、side panel には `align-self:start` を明示した。Playwright で mobile thumbnail の寸法・中央位置・本文非重複・横 overflow と、`1440px` / `1000px` の scroll 前後で category panel が流れ、左 Sidebar だけ sticky offset を保つことを固定した。
- **教訓**: breakpoint で grid track を変えるときは grid item の幅・高さ・`align-self` も一緒に定義する。sticky は broad な `aside` selector ではなく、追従すべき navigation surface だけへ適用する。追従解除の検証は computed style だけで終えず、scroll 前後の座標と意図して残す sticky surface を同時に測る。

### LL-226: uniform card height は画像なし entry の placeholder slot を要求しない
- **事象**: Knowledge 165 件中 104 件 (63%) が実画像を持たず、先頭 12 件でも 11 件が絵文字 placeholder だったため、固定 thumbnail slot が知見の scan を助けず本文幅を削る装飾になっていた。
- **根本原因**: LL-096 の「画像有無で card 寸法を変えない」を「全 card に同じ thumbnail slot を必ず描画する」と解釈し、card 高の一貫性と optional media の有無を分離していなかった。少数の実画像より placeholder が支配的な Knowledge lane では、uniform slot が情報密度を下げた。また fixed height だけを指定して Grid row を auto のままにすると、本文の min-content 高が `160.36px` まで row を押し広げ、`148px` card 内の thumb 中心が `7.18px` ずれた。
- **対策**: card 高は desktop/mobile とも固定したまま、実画像がある entry だけ `.kg-thumb` を描画する。`.kg-card-link:has(.kg-thumb)` で画像ありの 2 column layout を適用し、非対応 browser は server-rendered `.has-image` class で補完する。画像なし・画像失敗時は thumbnail slot を除去して本文を全幅へ広げる。Grid row は `minmax(0, 1fr)` へ拘束し、Playwright で全 card の構造、寸法、synthetic error 後の column 解放を検証する。
- **教訓**: 一覧の rhythm は card 外形の統一で守り、情報がない装飾枠まで統一しない。optional media は実 content があるときだけ表示し、失敗時は空枠や generic artwork ではなく text-first layout へ戻す。fixed-height Grid は column だけでなく row の min-content expansion も拘束し、全 item の中心と overflow を実測する。

### LL-227: state transition の E2E locator は変化前 class や label ではなく安定 identity へ固定する
- **事象**: `.kg-card.has-image`.first() へ synthetic `error` を送った後、handler は元 card を `.no-image` へ正しく変更したのに、`toHaveClass(/no-image/)` は次の `.has-image` card を再選択して失敗した。匿名いいねの言語切替テストでも、日本語 accessible name で作った locator が EN 切替後に同じ button を見失った。
- **根本原因**: Playwright Locator は操作ごとに selector を再解決する。遷移で消える state class (`.has-image`) や表示言語で変わる accessible name を locator identity に含めたため、状態変更後の assertion が同じ DOM node を対象にできなかった。
- **対策**: 遷移前に detail link の固有 `href` を取得し、その href を持つ `.kg-card` を安定 locator として画像状態を検証する。言語切替では変化しない `data-reaction-button` へ locator を固定し、切替後の accessible name をその locator に対して検証する。
- **教訓**: state transition test では outgoing state (`.open`, `.active`, `.has-image`) や変化する表示 label を対象 identity に使わない。固有 ID、href、data key など遷移前後で変わらない属性へ locator を固定してから状態を assert する。

### LL-228: 条件付き UI の E2E は対象状態の存在と breakpoint 行列を fail-closed で検証する
- **事象**: Knowledge の画像失敗テストは `.has-image` card が 0 件なら処理全体を skip し、card 高の検証も desktop 1 幅と mobile だけだった。全 card が誤って画像なしになる回帰や tablet 幅だけの高さ崩れを検出できない状態だった。
- **根本原因**: data 駆動 UI の状態を任意とみなし、テスト対象の fixture が実 corpus に存在することを事前条件として固定していなかった。また responsive contract の代表幅を実装要件と同じ行列で列挙していなかった。
- **対策**: 画像あり・画像なし card が両方 1 件以上あることを先に assert し、画像失敗経路を常に実行する。uniform height は `1440px`、`768px`、`390px` で明示検証し、各幅の期待値を固定する。
- **教訓**: 条件付き UI の回帰テストは対象状態が無ければ黙って通さず fail-closed にする。responsive 要件は「desktop / mobile」の抽象名でなく、境界を含む具体的 viewport 行列へ落として検証する。

### LL-229: お気に入りを設計する前に記事 route の保持契約を確認する
- **事象**: 記事のお気に入り、いいね、マイページを計画したが、live index から外れた記事 detail route は長期保持されないため、お気に入り登録しても後から閲覧できない状態になり得るとユーザーが指摘した。
- **根本原因**: 保存 UI と account 設計を先に検討し、保存対象 route の addressability、archive tier、削除後の復元契約を前提条件として確認していなかった。
- **対策**: お気に入り、マイページ、account を scope から外し、記事保存を約束しない匿名公開いいねだけへ縮小した。公開 copy と仕様には、いいねが route 保持を延長しないことを明記した。
- **教訓**: bookmark、favorite、reading list は UI 機能ではなく content retention contract である。実装前に対象 URL が保存期間中に addressable かを確認し、保証できなければ一時的な reaction と永続保存を分離する。

### LL-230: Astro frontmatter import は browser script の binding にならない
- **事象**: `ArticleLike.astro` の frontmatter で client initializer を import し、template 下部の `<script>` から呼び出したところ、static build は通ったが browser では control が hydration されなかった。
- **根本原因**: Astro frontmatter は server/build scope で実行され、client `<script>` bundle の lexical scope に binding を作らない。server import を browser script から参照できると誤認していた。
- **対策**: browser で使う initializer は `<script>` block 内で明示 import し、Playwright で control が enabled になるまで検証した。
- **教訓**: Astro component では server frontmatter と client script を別 module として扱う。browser runtime の dependency は client `<script>` 内で import し、build success だけで hydration success と判断しない。

### LL-231: async toggle の native disabled は focus を失わせる
- **事象**: いいね mutation 中の多重操作を防ぐため focused button に `disabled` を付けると、keyboard activation 後に focus が失われた。
- **根本原因**: native disabled control は focusable でなくなり、処理中の短い state transition でも keyboard user の現在位置を破棄する。
- **対策**: busy 中は `aria-disabled="true"` と `aria-busy="true"` を付け、event handler 側の guard で再操作を拒否した。完了後も同じ button に focus が残ることを E2E で固定した。
- **教訓**: 一時的な async busy state で focused toggle を native disabled にする場合は focus loss を検証する。focus 維持が必要なら semantic state と activation guard を併用し、`aria-disabled` だけで操作抑止したつもりにならない。

### LL-232: public API の設定名と response envelope は exact contract test で固定する
- **事象**: 匿名いいねの実装は `TURNSTILE_SECRET` を参照していたが設定手順は `TURNSTILE_SECRET_KEY` を指定し、PUT API は flat object を返す一方 browser client は `{ reaction: ... }` を期待していた。
- **根本原因**: server、browser mock、README を別々に実装し、設定 key と response shape を同じ contract として検証していなかった。E2E mock が client の期待値だけを再現したため、実 handler との不一致を隠した。
- **対策**: secret 名を `TURNSTILE_SECRET_KEY` へ統一し、API unit test で Turnstile verifier へ渡る値と PUT response の完全一致を検証した。browser mock も同じ wrapper shape を使う。
- **教訓**: same-origin API でも server と client の契約は独立して drift する。設定名、request、response envelope は handler の exact test で固定し、client-only mock の成功を end-to-end contract の証拠にしない。

### LL-233: third-party script loader は失敗した element と cached Promise を両方破棄する
- **事象**: Turnstile script の初回 load が失敗すると failed script が DOM に残り、次回操作は既に `error` event を終えた同じ element を再利用して timeout した。
- **根本原因**: Promise cache だけを reset し、script element 自体を retry state の一部として扱っていなかった。
- **対策**: loader 所有の script に data marker を付け、error、timeout、API欠落時に listener、timer、element、Promise cache をすべて破棄する。初回 script failure 後の次操作で再取得・mutation 成功する E2E を追加した。
- **教訓**: retry 可能な external script loader は Promise だけでなく DOM element の lifecycle も reset する。failure-then-success を実ブラウザで検証し、常時 preloaded mock だけで合格にしない。

### LL-234: request body の上限は全文 buffer 後でなく stream read 中に適用する
- **事象**: いいね mutation は 4 KB 上限を持っていたが、`Content-Length` が無い request では `request.text()` で全文を memory に読み込んだ後にしか超過を拒否できなかった。
- **根本原因**: payload validation と resource bound を同じ post-buffer check で扱い、chunked request の read budget を制限していなかった。
- **対策**: `request.body` を chunk 単位で読み、累積 byte が上限を超えた時点で stream を cancel して 413 を返す。`Content-Length` 無しの 4,097 byte body を regression test に固定した。
- **教訓**: public write API の body limit は header を fast path に使えても、信頼できない・欠落した header を前提にしない。streaming read 自体を bounded にし、上限 test は実 body も超過させる。

### LL-235: sibling action を持つ card は親を interaction group にし、reaction と保存を操作地点で区別する
- **事象**: Knowledge card の hover で article link だけが 2px 移動し、兄弟要素の like button が元位置に残った。また複数 persona が like を記事保存や reading list と誤認し得ると報告し、設定なしの unavailable 状態は count が `—` のままで理由を判別しにくかった。
- **根本原因**: nested interactive content を避けるため link と button を兄弟に分けた後も、motion を link 単体へ残して card 全体の interaction group として扱っていなかった。機能の非目標も privacy page だけに記載し、操作地点の visible copy と accessible description へ配線していなかった。
- **対策**: hover / focus-within の transform を親 card へ移し、reduced-motion では停止する。Knowledge lane と各 like control で「匿名の公開リアクションであり記事保存ではない」ことを明示する。count hydration が完了した ready control だけを表示し、unavailable control は visual / accessibility / pointer path から除外する。desktop / tablet / mobile の target 寸法、Home 非表示、card 内配置を E2E で固定する。
- **教訓**: sibling action を持つ clickable card は、視覚 motion と focus state を親 interaction group に適用する。reaction / save / bookmark のように見た目が近い機能は、詳細文書だけでなく操作地点の visible copy と accessible name / description で違いを明示する。optional action が利用不能なら記号だけの壊れた affordance を残さず、主 link を完全に解放する。

### LL-236: Turnstile の idempotency key を client input にしない
- **事象**: 匿名いいね API が client 生成の `requestId` を Turnstile Siteverify の `idempotency_key` へそのまま渡していた。独立 review で、同じ token と key の再送が別 mutation の検証結果を再利用できる境界として指摘された。
- **根本原因**: desired-state PUT の冪等性と Siteverify request の retry 冪等性を混同し、client が制御できる値を server-side verification retry 用 parameter に使っていた。
- **対策**: reaction mutation payload を `{ liked, turnstileToken }` に限定し、Siteverify の `idempotency_key` を送らない。票の冪等性は D1 の複合 primary key と desired state だけで保証し、unknown field は fail-closed で拒否する。
- **教訓**: third-party verification の idempotency key は server 内の同一 request retry にだけ使う。client input を渡さず、business mutation の冪等性は application storage contract で独立して保証する。

### LL-237: direct-entry control は visible context、動的言語、unavailable hit area を一体で検証する
- **事象**: persona audit で、記事詳細のいいね control は非保存であることを視覚的に説明せず、利用不能 tooltip は初期言語のまま固定され、Knowledge card の disabled control は記事リンク上に 52x44px のクリック不能領域を作っていた。
- **根本原因**: accessible description と別ページの説明だけで利用目的が伝わるとみなし、直接流入する詳細ページの visible context を省略した。さらに language toggle 後の派生属性更新と、absolute-positioned disabled sibling の pointer hit-testing を state transition の契約に含めていなかった。
- **対策**: 記事詳細に匿名公開リアクションかつ非保存・非ランキングである専用 panel と privacy link を追加し、About hero から同 section へ直接到達できるようにした。unavailable 時は panel/control 全体を hidden + inert にして card link の hit area を解放する。Turnstile の一時 widget も操作時点の JA/EN に合わせ、言語切替、direct-entry copy、privacy anchor、ready-only visibility を E2E で固定した。
- **教訓**: 機能の正体を誤認すると判断が変わる説明は hidden text や別ページだけに置かず、各 direct-entry surface で可視化する。optional feature の unavailable state は、説明付き disabled overlay よりも progressive enhancement として面ごと隠す方が主タスクを妨げない場合がある。visual、accessibility、pointer の3経路を一体で検証する。

### LL-238: 検証コマンドは repository の runner と専用検索 tool を使う
- **事象**: `tests/data-schema.test.ts` を `node --test` で起動して Vitest runner の初期化エラーを起こし、複数の正規表現を埋め込んだ shell command も quote mismatch で構文エラーになった。別のfresh worktreeでは`npm exec vitest`がrepositoryの`pretest`を迂回し、`web/node_modules`未復元のままWeb tsconfigを解決できず停止した。いずれも製品コードの失敗ではなかった。
- **根本原因**: test file が使う runner と repository の既存実行経路を確認せず、専用の code search tool で分けて実行できる検索まで quote の多い shell command にまとめた。さらにpackage scriptへ組み込まれた依存復元などの前処理を、binary直接起動でも実行されると仮定した。
- **対策**: data schema は `npm test -- tests/data-schema.test.ts`などrepository script経由で再実行し、code search は `rg` tool、publisher fingerprint は CLI が実装している `npm run publisher:contract -- --dry-run` で検証する。未実装の `--check` を推測で使わず、fresh worktreeでdirect runnerが必要な場合は先に対応するpre-scriptを明示実行する。
- **教訓**: 検証失敗は最初に実装失敗と launcher/shell 失敗を分ける。test framework は repository の script または対応 runnerを使い、検索は専用 tool へ分離して shell quoting を検証リスクにしない。`pretest`やbuild wrapperのようなrepository固有の前処理がある場合、binary直接起動を同等経路として扱わない。

### LL-239: optional reaction は状態、意味、回復、件数境界を1つの製品契約として磨く
- **事象**: 匿名公開いいねの基本動作は完成していたが、heart icon が保存に見え、loading/unavailable control が壊れた affordance として残り、Knowledge の説明は mobile で消え、記事詳細の reaction は source/share utility と混在していた。mutation failure は視覚通知が弱く、大きな count は card title と競合し得た。
- **根本原因**: API 成功系と control 単体の操作を中心に実装し、optional feature の availability、保存との意味差、direct-entry hierarchy、視覚的な失敗回復、桁増加を同じ acceptance criteria で検証していなかった。
- **対策**: thumbs-up icon と可視の `いいね / Like` label、ready-only reveal、control と同じ availability に同期する非保存・非ランキング説明、記事詳細の専用 reaction panel、compact visible count + localized exact accessible count、原因別 toast を導入した。意味説明は shared copy から Knowledge、記事詳細、About、control description へ配線する。失敗時は optimistic state を戻して server truth を再取得し、focus を維持する。`1440x900`、`768x900`、`390x844`、`375x667` で target、overflow、toast/tabbar、JA/EN、reduced motion を E2E で固定する。
- **教訓**: optional reaction は「押せる」だけで完成ではない。icon 単体で保存やランキングに誤認させず、機能が使える時だけ control と説明が一緒に自然に現れ、何ではないかが操作地点で分かる必要がある。複数 surface の製品契約は shared copy を単一情報源にし、失敗しても状態と focus を回復し、件数や viewport が変わっても主 content を圧迫しないことまでを acceptance criteria にする。visible count と accessible exact value、visual toast と button description の役割を分離し、同じ失敗を重複読み上げしない。

### LL-240: popover の author display は閉状態を上書きするため明示 hidden contract を持たせる
- **事象**: reaction error toast の close button は `hidePopover()` を正常に実行したが、toast は画面上に残り続けた。さらに native `:popover-open` と fallback data attribute を同じ selector list にすると、popover pseudo-class 非対応 browser では fallback rule 全体が無効になり得た。
- **根本原因**: `.reaction-toast { display:grid }` という author style が、閉じた popover を非表示にする browser の既定 style を上書きしていた。加えて selector list は 1 selector でも無効だと rule 全体が破棄されるため、native state と互換 fallback の対応範囲が逆転していた。
- **対策**: toast に `hidden` を初期設定し、show 前に解除、全 dismiss 経路で再設定する。`.reaction-toast[hidden] { display:none }` を `display:grid` より強い明示規則として追加し、native `:popover-open` と fallback data attribute は別 rule にする。static contract test と実 browser test で native / fallback の両経路を固定する。
- **教訓**: native popover や `hidden` を使う要素へ author `display` を指定する場合、閉状態が本当に描画されないことを実ブラウザで検証する。互換 fallback を experimental pseudo-class と同じ selector list にまとめず、未対応 selector が fallback まで無効化しない構造にする。open API の成功と visual close は別であり、native/fallback 共通の明示状態を持たせる。

### LL-241: sticky header がある hash navigation は実測済み target offset と選択状態を持たせる
- **事象**: Knowledge の Sources rail から source anchor へ移動すると URL hash は変わるが、見出しが sticky header の直下へ入り、どの source を選んだかも視覚的に判別しにくかった。初期値 `92px` も desktop header の実測高 `108.59px` より小さく、見出し上端が header 内へ約 16px 入った。
- **根本原因**: hash link の到達だけを navigation 完了とし、target の viewport 座標と `:target` の視覚状態を acceptance criteria にしていなかった。offset を見た目だけで選ぶと、responsive content を含む header の実高に足りない。
- **対策**: source heading に `scroll-margin-top: 120px` を設定し、target を含む group の border と focus ring を強調した。Playwright で link click 後の target top が header bottom より 8px 以上下にあり、対象 group の target styling が適用されることを固定した。
- **教訓**: sticky header を持つページ内 navigation は hash 変更だけで合格にしない。offset は header の DOM 寸法より大きいことを実測し、target offset、見出しの可視性、選択 group の視覚的な手掛かりを座標と computed style で検証する。

### LL-242: async mutation の失敗再同期は後続操作の世代を上書きしない
- **事象**: いいね更新に失敗すると control を即座に再操作可能へ戻してから server truth を GET していたため、再同期中にユーザーが再試行すると、先行 GET の古い結果と失敗通知が後続 mutation の成功状態を上書きできた。
- **根本原因**: entry ごとの非同期 mutation に所有世代がなく、await 後の snapshot、busy state、toast を「現在も最新の操作か」確認せず適用していた。rollback で再操作を許すことと、先行 Promise の失効を分離していなかった。
- **対策**: entry ID ごとに単調増加する operation version を持ち、mutation response と失敗後 reconciliation の await 後に version を検証する。新しい操作が開始済みなら古い snapshot、busy 解除、announcement、toast をすべて破棄する。Playwright で先行失敗の GET を保留し、後続 retry 成功後に古い GET を返しても成功状態が維持される競合を固定した。
- **教訓**: 楽観更新を rollback 後すぐ再試行可能にする UI は、再同期を待つだけでなく過去世代の非同期結果を失効させる必要がある。async state machine は operation ID / generation を持ち、data、busy、notification の全副作用を同じ所有権 gate へ通す。
### LL-243: archive enrichment の union merge 後は final live taxonomy へ完全同期する
- **事象**: scheduled Publisher の generated snapshot で、同一記事の live entry と archive entry の tags が一致せず、`matching live/archive entries have the same tags` data schema gate が失敗した。checkout 済み artifact は一致しており、失敗は Publisher run 内の archive merge 後に発生していた。
- **根本原因**: `mergeEntryEnrichment()` は historical enrichment を失わないため tags を union する。live taxonomy から tag が削除、縮小、並び替えされても、archive 側には古い tag が残るため、union merge だけでは exact parity を保証できなかった。さらに runtime Publisher は incoming entry の月だけを読み、同じ canonical URL が別の archive 月にもある場合、そのコピーへ同期処理が届かなかった。
- **対策**: `synchronizeArchiveTagsFromLive()` を archive core の共有 helper に移し、ID、次に canonical URL で対応する final live entry を解決して tags 配列を完全置換する。final live tags が baseline から変わった run は全 indexed archive 月を検査し、実際に incoming entry または tag replacement がある月だけを commit と stats delta に含める。stats の removed / added は両方を canonical URL で対称 dedupeする。migration も同じ同期 helper を使い、archive-only entry の historical tags は維持する。
- **教訓**: union merge は enrichment 保全には適するが、live artifact と完全一致すべき taxonomy field の最終契約には使えない。exact parity が必要な field は canonical live artifact を source of truth とし、runtime と migration の final artifact 境界で共有 helperにより同期する。月別保存では incoming 月だけを同期対象とみなさず、canonical duplicate が存在し得る全月を検査対象、実変更月だけを write / stats 対象として分離する。

### LL-244: push の HTTP/2 framing failure は remote ref を照合してから HTTP/1.1 で再試行する
- **事象**: 品質 hook がすべて成功した `git push` が `curl 16 Error in the HTTP2 framing layer` と `unexpected disconnect` で exit 1 になり、末尾に `Everything up-to-date` も表示された。remote branch は実際には作成されていなかった。
- **根本原因**: hook 完了後の GitHub への pack 送信が HTTP/2 transport で切断された。末尾の文言だけでは remote ref の更新結果を判定できず、成功扱いすると未 push を見逃す。
- **対策**: `git ls-remote --heads origin <ref>` で remote ref と local commit SHA を直接照合する。未反映で、エラーが HTTP/2 framing layer に限定される場合は、安全 hook を維持したまま `git -c http.version=HTTP/1.1 push` で再試行する。再試行後も remote ref を確認する。
- **教訓**: push の成否は標準出力の補助文言で推測せず、exit code と remote ref の SHA で確定する。通信方式の切替は `--no-verify` や force の代替ではなく、同じ non-force push と品質 hook を保った transport 修復として限定する。

### LL-245: 匿名 identity の初回確立を mutation と同じ request にしない
- **事象**: 匿名いいねの初回 `PUT` が voter cookie の発行と投票を同時に行っていた。応答消失後の再送や cookie 未確立の複数 tab 操作では、同じ browser 操作が異なる voter として複数票を残し得た。
- **根本原因**: desired-state `PUT` の冪等性は同じ voter hash に対してだけ成立するのに、mutation request 自身が voter identity を新規生成していた。HttpOnly cookie は browser script から確立済みか判定できず、同一 tab の Promise 共有だけでは複数 tab の初回競合も直列化できなかった。
- **対策**: cookie だけを確立し票、count、rate-limit state を変更しない `POST /api/reactions/identity` を分離した。`PUT` は確立済み cookie を必須とし、無ければ `409 identity_required` を返す。client は同一 tab で Promise を共有し、Web Locks 対応 browser では同一 origin の複数 tab も直列化する。count hydration は D1、HMAC、Turnstile の mutation dependency がすべて設定済みの場合だけ control を ready にする。
- **教訓**: 匿名 identity と business mutation を同じ初回 request で作らない。冪等性を identity に依存する public write API は、identity bootstrap を副作用なしで先に確立し、mutation は既存 identity だけを受理する。progressive enhancement の ready 判定は read path だけでなく、実際の mutation に必要な全 dependency を確認する。

### LL-246: local D1 は config、database ID、persist path、compatibility date を揃える
- **事象**: README の `wrangler d1 execute <database-name> --local` は D1 binding を持つ Wrangler config が無く実行不能だった。仮設定で migration を適用しても、Pages Dev が別 ID または別 persist path を使うと schema を見つけられなかった。Wrangler 4.85.0 は compatibility date 未指定時に実行日を採用し、内蔵 runtime 上限 `2026-05-01` を超えて起動に失敗した。
- **根本原因**: `d1 execute` と `pages dev` を同じ local database へ接続する contract を文書化せず、database name だけで解決できると仮定していた。CLI の既定 compatibility date も、使用中 Wrangler が対応する runtime date と一致するとは限らなかった。
- **対策**: tracked の `web/wrangler.reactions.local.jsonc` に local-only binding、all-zero database ID、`2026-05-01` の compatibility date を固定した。migration と Pages Dev は同じ ID と `.wrangler/state/reactions` を使う。実コマンドで migration 2 文、reaction GET、identity POST、identity 後も vote/rate-limit 0 件を確認した。production は local ID を使わず、`d1 create` が返した ID を untracked config へ設定する。
- **教訓**: local D1 の再現性は SQL file だけでは成立しない。binding config、database ID、persistence directory、compatibility date を同じ手順で固定し、migration と runtime の両方から同じ database を実測する。CLI の既定値は version と実行日で変わるため、検証済み version/date を文書と command に明示する。

### LL-247: service-wide invalidation は focus ownership と accessible identity を含む
- **事象**: 匿名いいねの permanent failure で全 control を非表示にする処理は、mutation の直接失敗時だけ focus を記事 link へ戻していた。reconciliation や hydration 経由では focused control が消えて focus を失い得た。Knowledge の反復 button も同じ `いいね 7件` という accessible name になり、対象記事を区別できなかった。D1 欠落 test は Turnstile secret も欠いていたため、意図した D1 guard より前で停止していた。
- **根本原因**: service generation、visibility、focus restoration を別々の failure path へ実装し、全体失効の単一 contract にしていなかった。反復 control の名前に対象 resource identity を含めず、見た目の card proximity だけに依存していた。binding failure test も先行 dependency を満たさず、対象 guard へ実際に到達したことを証明していなかった。
- **対策**: `markReactionServiceUnavailable()` が失効前に focused control と同じ card の article link を取得し、全 control を unavailable にした後で可視 fallback へ focus を戻す。hydration、reconciliation、mutation の全 permanent failure をこの関数へ集約し、reconciliation failure の実 browser testを追加した。button の `aria-labelledby` へ JA / EN の記事 title を加え、複数 card と言語切替後の accessible name を検証した。D1 欠落 test は HMAC と Turnstile を設定し、D1 だけを欠落させて exact error を確認する。
- **教訓**: service-wide invalidation は generation token、UI visibility、pointer path、focus ownership を 1 つの state transition として実装する。反復操作の accessible name には操作種別だけでなく対象 resource の identity を含める。特定 guard の test は先行 dependency を満たし、対象 branch に到達したことを exact response で証明する。

### LL-248: focus 復帰先は可視 wrapper ではなく実際に focusable な trigger を保持する
- **事象**: reaction error toast の close button で toast は閉じたが、元のいいね button へ focus が戻らなかった。popover の離脱 transition 中も close button が一時的に描画されるため timing を疑ったが、animation frame 後も復帰しなかった。
- **根本原因**: `showReactionToast()` に元の button ではなく `[data-reaction-control]` wrapper を渡していた。wrapper は可視なので既存の `isVisibleFocusTarget()` を通過したが、programmatic focus を受け取れず `.focus()` が no-op になった。可視性は focusability の証拠ではなかった。
- **対策**: mutation 開始時に `getButton(activeControl)` で実 button を取得し、通常失敗、permanent failure、reconciliation failure の全 toast 経路で同じ button を復帰先として保持する。button が失効した場合は既存の article link fallback を使う。実 browser test で明示 close 後に toast が hidden になり、元 button が focus を保持することを初回実行で確認した。
- **教訓**: dismissible UI の focus return は container や見た目上の control group ではなく、実際に focusable な opener を保存する。判定は connected / visible だけで完了させず、focus 対象の element type と tab focus contract を確認する。transition timing と復帰先の妥当性を分けて診断し、`document.activeElement` と保存対象を実測する。

### LL-249: mutation response 消失は authoritative read で成否を確定する
- **事象**: 匿名いいねの `PUT` が server 側で確定した後に response だけ失われると、client は mutation failure として optimistic state を戻し、実際の D1 state と逆の表示や誤った failure toast を出し得た。直後の authoritative `GET` も一時的に旧 state を返す場合、1 回だけの再同期では同じ誤判定が残った。
- **根本原因**: network failure を server mutation の不成立と同一視し、read-after-write consistency も 1 回の GET で確定すると仮定していた。write request の応答が無いことは commit の有無を証明せず、blind retry は toggle を二重反転させる危険がある。
- **対策**: ambiguous failure 後は entry の authoritative `GET` を bounded schedule で再実行し、返った `liked` が requested desired state と一致した時点で mutation success として扱う。上限内に一致しない場合だけ rollback と failure notification を適用し、全 await 後に operation version と service generation を検証する。実 browser test で server state 更新後に `PUT` response を切断し、最初の GET が旧 state、次の GET が desired state を返しても成功状態、count、announcementを確定することを固定した。
- **教訓**: response 消失があり得る public write API では「response が無い」と「write が失敗した」を分け、直後の read が最新という前提も置かない。desired-state mutation は bounded authoritative polling で確定し、blind retry や単純 rollback にしない。polling は timeout と世代 gate を持ち、後続操作を上書きさせない。

### LL-250: async operation の deadline は fetch だけでなく body read と lock acquisition にも必要
- **事象**: reaction API の fetch 自体に timeout を付けても、`response.json()` が完了しない response や、別 tab が保持した Web Lock の grant 待ちで client operation が無期限に busy のまま残り得た。
- **根本原因**: network request 開始だけを非同期境界とみなし、response body stream と browser coordination primitive の待機時間を bounded にしていなかった。
- **対策**: fetch と JSON body read を同じ absolute deadline で制限し、Web Lock は grant 前だけに acquisition timeout を適用する。grant 後は identity API request 自身の deadlineへ ownership を引き継ぐ。fake timer unit test で body read と lock grant の未完了をそれぞれ timeout error にする。
- **教訓**: async state machine の budget は fetch、stream read、lock、script load、reconciliation など全 await boundary を列挙して設計する。前段だけを bounded にしても後段の Promise が未完了なら UI は永久に busy になり得る。

### LL-251: visual toast と screen-reader announcement は独立した常設 surface に分ける
- **事象**: reaction failure の読み上げを一時的な visual toast に依存すると、toast の hidden / popover lifecycle、focus移動、dismiss timing によって assistive technology への通知が失われ得た。
- **根本原因**: 視覚的な recovery affordance と非同期状態の programmatic announcement を同じ動的 DOM node に持たせ、表示 lifecycle と live-region lifecycle を結合していた。
- **対策**: toast は visual copy と close buttonだけを持ち、`role=status` / `aria-live` を付けない。document body に常設する `#reaction-status-live` が成功・失敗・service unavailable を `aria-live=polite` で通知する。E2E で常設 live region の一意性と属性、toast に live-region role が無いこと、失敗 copy が live regionへ反映されることを固定した。
- **教訓**: transient visual notification と assistive announcement は目的と lifecycle が違う。toast を閉じても読み上げ contract が壊れないよう、常設 live region と visual surface を分離する。

### LL-252: browser mock は route だけでなく HTTP method contract も固定する
- **事象**: identity `POST` と desired-state `PUT` を別 endpoint contractとして設計していたが、Playwright route mock は URL だけに一致し、client が誤った method を送っても成功 response を返せた。
- **根本原因**: mock response の形だけを server contract に合わせ、request method を end-to-end assertion に含めていなかった。API unit test が正しくても browser client の wiring drift は検出できなかった。
- **対策**: shared identity mock は全 request が `POST`、mutation mock は全 request が `PUT` であることを route handler 冒頭で fail-closed に検証する。
- **教訓**: browser E2E の API mock は URL、method、request envelope、response envelopeを実 handler と同じ contract で固定する。client-only mock の成功を end-to-end wiring の証拠にしない。

### LL-253: recovery message は曖昧な状態名ではなく利用者が取れる行動を明示する
- **事象**: いいね更新失敗時の live region が「通信を確認」とだけ案内し、商用品質の E2E が期待する「通信環境を確認して、もう一度試す」という具体的な回復手順と一致しなかった。
- **根本原因**: エラー種別ごとの通知 surface は共有できていたが、generic network failure の copy 自体が利用者の次の行動を十分に表していなかった。
- **対策**: visual toast と常設 live region が共有する localized message を、通信環境の確認と再試行を明示する文言へ統一した。実ブラウザでは live region の完全一致で固定する。
- **教訓**: error message は失敗状態の説明だけで終えず、利用者が次に取れる回復行動を短く具体的に示す。visual と assistive surface は同じ message object を使い、copy drift を防ぐ。

### LL-254: Turnstile の challenge rejection と provider failure を同じ 403 にしない
- **事象**: Turnstile Siteverify の非 2xx response、malformed JSON、非 object payload、body read failure をすべて `success=false` と同じ challenge rejection にすると、利用者へ「認証をやり直す」案内を出しても再試行で回復しない provider 障害を誤分類していた。
- **根本原因**: provider response の transport / serialization contract と、正常に解釈できた `{ success: false }` business result を同じ boolean へ潰していた。
- **対策**: HTTP 非 2xx、JSON parse / read failure、非 object payload は `503 challenge_unavailable` とし、構造化された `{ success: false }` だけを通常の challenge rejection として扱う。API unit test で全 response class を固定する。
- **教訓**: third-party verification は「検証に失敗した」と「検証 service の結果を取得できなかった」を分離する。transport、body、schema を通過して初めて business result を読む。利用者が取る recovery action と observability severity を response class に一致させる。

### LL-255: 44px touch target は subpixel 丸めを含む実寸で保証する
- **事象**: reaction button に `min-height: 44px` を指定していても、`390x844` の Playwright 実測が `43.999969px` となり、初回だけ 44px 下限を下回って retry に依存した。後続の Home 回帰では、44px の CTA が親の reveal animation 中に `scale(0.996)` を継承し、`43.824px` まで縮小した。
- **根本原因**: CSS の宣言値と browser が返す device scale 後の `DOMRect` は常に完全一致するとは限らず、境界値ぴったりの実装には subpixel 丸めの安全余白が無かった。さらに interactive child を持つ祖先の transform は、子の指定寸法を満たしていても描画上の touch target 全体を縮小する。
- **対策**: reaction button の最小高を 45px にし、shared reveal は scale を使わず translate だけにする。E2E は実 `DOMRect` が 44px 以上であることを検証し、retry success を合格扱いしない。
- **教訓**: touch target や overflow のような物理寸法要件は CSS 宣言値ではなく browser 実寸で判定する。厳密な下限には 1px 程度の安全余白を持たせ、対象要素だけでなく祖先の transform も確認する。interactive control を含む reveal は target の描画寸法を縮めない。

### LL-256: async 再照合は成功応答後にも世代を検証し、全体 deadline を共有する
- **事象**: 匿名いいねの再照合は fetch 前と error 後に operation version / service generation を確認していたが、成功応答の直後には確認していなかった。古い GET が成功すると、後続のいいね成功や service-wide invalidation 後の state を上書きできた。また各 poll が 15 秒の通常 request timeout を持ち、4 回直列で失敗通知が約 76 秒遅れ得た。
- **根本原因**: stale guard を失敗経路にだけ置き、成功した await も別 operation が進む非同期境界であることを見落としていた。個別 request の timeout を polling state machine 全体の deadline と誤認し、retry ごとに同じ budget を再付与していた。
- **対策**: authoritative GET の成功直後と DOM 反映直前に operation version / service generation を再確認する。再照合全体は 5 秒の absolute deadline を共有し、各 read は残予算と 1.25 秒上限の小さい方だけを使う。実 browser test で stale な成功応答が新しい state を上書きしないことと、全 read が応答しなくても 6.5 秒以内に recovery を表示することを固定する。
- **教訓**: async state machine の stale guard は error path だけでなく、状態を利用するすべての await 成功後に置く。retry budget は request ごとにリセットせず operation 全体の absolute deadline として共有し、利用者への失敗通知時間を上限付きにする。

### LL-257: programmatic status は現在文だけでなく全言語 copy を保持する
- **事象**: いいね失敗後に JA / EN を切り替えると、visual toast と count は新しい言語へ同期したが、button の `aria-describedby` が参照する `data-reaction-status` は通知時の日本語のまま残った。
- **根本原因**: status node へ active language の文字列だけを書き、言語切替時に再生成できる bilingual source を保持していなかった。visual copy と accessible description が別の state ownership を持っていた。
- **対策**: control ごとに localized message object を保持し、`html[data-lang]` の変更時に count、toast、control status を同じ言語へ同期する。announcement clear と service unavailable では保持 message も破棄する。E2E で失敗後の EN 切替時に status と toast が同じ English copy になることを固定する。
- **教訓**: runtime language toggle を持つ非同期 UI は、表示時の単一文字列ではなく全言語の semantic message を state として保持する。visible notification、accessible description、live region のどれも言語切替後に古い copy を残さない。

### LL-258: optional overlay を隠すときは予約領域も解放し、主 link の focus を明示する
- **事象**: Knowledge card の匿名いいねを unavailable として非表示にしても、source と title は overlay 用の右 padding 70px を保持し、768px では本文幅の約 28% を使えなかった。同じ card link は `outline:0` で既定 focus ring も消していた。
- **根本原因**: optional control の visual state と sibling content の layout state を別々に実装し、非表示を `opacity` / `visibility` だけで完了とみなした。card 全体の border 変化を link 自身の明瞭な focus indicator の代替にもしていた。
- **対策**: default は予約領域なしとし、card が unavailable 以外の reaction control を持つ場合だけ scoped `:has()` で右 padding を付ける。非対応 browser は重なり回避を優先して従来 padding を fallback として保持する。card link は高コントラストの `:focus-visible` outline を持たせ、ready / unavailable の padding と focus の実 computed style を E2E で固定する。
- **教訓**: progressive enhancement の optional overlay は使える時だけ主 content の領域を借り、使えない時は pointer path だけでなく layout space も完全に返す。親や兄弟の hover 表現で link 自身の keyboard focus を代用せず、focusable element に明示的な indicator を置く。

### LL-259: hydration 前の hidden control も SSR から inert にする
- **事象**: 匿名いいねは client 初期化後に loading / unavailable control を `aria-hidden` と `inert` の両方で操作経路から外していたが、server-rendered HTML は `aria-hidden="true"` と disabled button だけで、`inert` が hydration 後にしか付かなかった。
- **根本原因**: 初期 HTML と client state transition のアクセシビリティ契約を別々に実装し、短い pre-hydration 状態を検証対象から外していた。
- **対策**: `ArticleLike` の loading wrapper に SSR 時点から `inert` を付け、client が ready / busy へ遷移した時だけ解除する。component source test で loading、`aria-hidden`、`inert` の組み合わせを固定する。
- **教訓**: progressive enhancement の optional control は hydration 後だけ安全にするのではなく、初期 HTML から同じ focus / accessibility contract を満たす。client initializer は SSR の安全状態を解除する役割に限定する。

### LL-260: broad feed の品質 gate は生成要約を source filter の入力にしない
- **事象**: scheduled Publisher が `Faithful by Design: Evaluating and Improving LLM-Generated Clinical Trial Summaries for Multi-Stakeholder Audiences` を収集した際、Research 品質テストが AI 生成要約内の `medical` を独自正規表現で検出し、registry filter を通過した LLM 評価論文を off-topic として拒否した。同じ snapshot で 2 回連続 Publisher が停止した。
- **根本原因**: source filter の単一情報源は registry と raw source fields なのに、data schema test が別の noise 語彙を持ち、収集後に生成された要約まで再判定していた。生成要約はモデルの言い換えで語彙が変わるため、source の採否契約として安定しない。
- **対策**: Research 固有 gate は live count cap だけを担当し、記事ごとの採否は直後の shared registry evaluator gate へ一本化した。実際に失敗した LLM 評価論文を keep fixture、明示的な medical title を drop fixture として source-filter test に固定した。
- **教訓**: broad feed の検出と予防は registry、shared filter、raw title/snippet/url の同じ契約を使う。AI 生成要約の語彙を独立した source noise 判定へ流用せず、件数 cap と記事採否を別の gate に分ける。

### LL-261: decision density は下段panelだけでなく上段の可変metadataをstress testする
- **事象**: Publisher生成後の`768x900` E2EでTop-3下端が固定footerの安全領域を約25px越えた。現行dataでは余白が約17.5pxしかなく、Featuredのsource名を長い実在相当ラベルへ置換するとmetadataが2行から4行へ増え、Top-3下端が`894.63px`まで押し下がることを再現した。Featuredを固定後もEN表示ではTop-3 geometryがJAと同一なのに、footerが`32.05px`から`49.09px`へ2行化し、安全距離が`18.52px`から`1.47px`へ減った。
- **根本原因**: Top-3自身のcard高さだけを主に検証し、同じdecision pathの上段Featuredと下段footerがdata内容やlocaleで伸びる経路を固定していなかった。Featured metadataは`flex-wrap`へ任せ、source labelに`min-width:0`、nowrap、ellipsisが無かったため、長いsource名がsource内とrow間の両方で折り返した。最初に`721-900px`だけを対象にしたが、実測すると左Sidebarや右railが再表示される`901px`以上でもmain幅が狭まり、同じwrapが再発した。footerはgeneric monospace fallbackの実メトリクスが`html[lang]`で変わり、同じASCII copyでもEN時だけ複数itemが折り返した。
- **対策**: mobile固有layoutを維持する`720px`以下を除き、Featured metadataを固定2行gridにした。authority、importance、source、timeを1行目、freshnessを2行目へ明示配置し、sourceだけを`min-width:0`とellipsisで縮める。ellipsisを使うFeatured/Top-3のsource labelはnative disclosureにし、keyboardとtouchのどちらでもfull labelを確認できるようにした。`721-900px`のfooterは各itemをnowrapにし、補助的なbuild stackだけを隠して1行へ保つ。E2Eは長いsource名を注入し、`721-1181px`を含む境界行列でmetadata高さとellipsisを、`768x900`のJA/EN双方でfooter高さ、Top-3との8px安全距離、full-label recovery、横overflowを検証する。
- **教訓**: first-viewの末端座標が変わる回帰は、失敗した下段componentだけを疑わない。上流にある可変title、metadata、badge、source labelと下流の固定UIをstress入力と全localeで測り、各panelの開始位置と高さを分離する。generic font familyは同じASCII文字列でもdocument languageにより実幅が変わり得るため、fixed footerの安全域は各localeのDOM寸法で固定する。ellipsis導入時は見た目の密度だけでなく、sighted userがfull labelを確認できる回復手段を同時に設計する。

### LL-262: fixed UIとの安全距離はviewport幅だけでなく高さとcontaining blockも検証する
- **事象**: `768x900`ではTop-3が固定footerの上に収まっても、同じtablet幅の`900x844`ではTop-3下端がfooterの安全境界を約55.5px越えた。tablet修正後の全E2Eでは、`1440x900`でもTop-3下端が安全境界を約9.4px越え、低高さの問題がtabletだけに限定されないことが分かった。またsource全文panelを`position:fixed`で追加した際、Top-3 cardのhover transformがfixed要素のcontaining blockになり、panelをviewport基準で配置できない経路があった。
- **根本原因**: responsive acceptanceを幅のbreakpointだけで定義し、固定header/footerが利用可能高さを減らす低いviewportを検証していなかった。低高さ用のpriority header余白もtabletだけを意識した値で、right rail付きdesktopの狭いmain columnではFeaturedとTop-3の合計高に対する余裕が不足した。加えてfixed overlayの祖先にtransformを残すと、見た目のhover効果がoverlayの座標系まで変更するCSS仕様を考慮していなかった。
- **対策**: `721-900px`かつ高さ`900px`以下ではbanner actionsとquick linksを同一行へまとめ、tickerのpaddingを縮めた。priority headerの上余白は高さ`900px`以下の全非mobile幅で縮め、desktopのdecision pathも固定footerから8px以上離した。Top-3 cardのtransformを撤去し、source disclosure panelをviewport基準のfixed UIとして保った。E2Eは`721/760/761/768/900px`を高さ`844px`で、`768x900`をJA/ENで測る境界行列に加え、全smokeの`1440x900`でもTop-3とfooterの安全距離を固定した。
- **教訓**: fixed UIを含むfirst-viewはwidthだけでなく実際に狭いheightもacceptance matrixへ入れ、tablet向けcompact ruleでも同じ高さのdesktopを再検証する。`position:fixed`のoverlayをcard内に置く場合は祖先の`transform`、`filter`、`perspective`を検索し、viewport基準の配置を壊さないことを実ブラウザで確認する。省略labelの回復手段はmouse hover用の`title`だけにせず、keyboardとtouchで操作できる明示controlにする。

### LL-263: 閉じたdisclosureの検証値を`innerText`で先取りしない
- **事象**: Top-3 source disclosureの回帰テストが、閉じた`<details>`内のfull-labelを`innerText()`で先に取得して空文字になり、開いた後の実全文との比較に失敗した。
- **根本原因**: `innerText()`は描画状態に依存し、閉じたdisclosureの非表示contentからrendered textを返さない。DOMに文字列が存在することと、現在renderされている文字列を同じAPIで検証していた。
- **対策**: disclosureを開く前の期待値は常時DOMにある省略labelの`textContent()`から取得し、open後はpanelの可視性とfull-labelの`toHaveText()`を別々に検証する。
- **教訓**: hidden、closed、inactiveなUI stateの内容を期待値として読む場合はDOM contentとrendered textを区別する。非表示状態の値は`textContent()`、表示後の利用者向け検証は`toBeVisible()`と`innerText`/`toHaveText()`を使い分ける。

### LL-264: 3列cardの1件だけが折り返すとGridの行高が全cardへ増幅する
- **事象**: 最新Publisher dataへ更新すると、`1440x900`のTop-3下端が固定footerへ約13px入り込んだ。3件のcardは同じ`141.48px`高だったが、1件目の`AWS Machine Learning Blog`だけmetadataが`45.40px`へ2行化し、残る2件は`24px`だった。
- **根本原因**: 3列Gridの各cardは同じrow内でstretchされるため、1件の長いsource名によるmetadata折り返しがrow高を決め、残るcardの可変rowまで引き伸ばした。source disclosureは`min-width:0`を持っていても、metadata flex内で縮む比率とtime/freshnessの固定幅を明示しておらず、source、time、freshnessの合計幅がcard本文幅を超えていた。
- **対策**: 3列Top-3ではmetadataをnowrapの1行へ固定し、source disclosureだけを`flex:1 1 0`で縮め、timeとfreshnessは`flex:0 0 auto`で保持した。省略されたsource全文は既存のkeyboard/touch対応disclosureで回復する。E2Eは長いsourceをFeaturedとTop-3の双方へ注入し、metadata高、ellipsis、固定footerとの8px安全距離を境界幅行列と`1440x900`で検証する。
- **教訓**: 同じGrid rowのcardが揃って高くなった場合、全card共通のpaddingだけでなく、最大contentを持つ1件の内部rowを測る。optional labelを省略できる設計では、recoverable labelだけへ縮小余地を与え、時刻や状態badgeのようなatomic metadataは固定幅にする。Gridのuniform heightは最長contentの折り返しを全cardへ増幅するため、実dataに加えて長いstress labelで検証する。

### LL-265: 親flex itemの配分幅より子の最小幅が大きいと内部重なりをpage overflowが検出しない
- **事象**: `761px`でTop-3のsource flex itemは`13.4px`まで縮んだが、子のdisclosure triggerは`44px`を維持し、時刻と`20.6px`重なった。右railが再表示される`981px`でも同じ衝突を確認した。一方、page横overflow、metadata高さ、ellipsisの既存E2Eはすべて合格していた。
- **根本原因**: `flex:1 1 0`は親itemを残余幅まで縮めるが、その子の`min-width:44px`までは配分計算へ反映しない。子は親のcontent boxからはみ出してもdocument全体の`scrollWidth`を増やさないため、page-level overflowだけでは兄弟要素との重なりを検出できなかった。viewport幅が1px変わる箇所でもSidebarやright railの表示切替によりcomponent幅が不連続に狭まっていた。
- **対策**: 3列Top-3で実際に狭くなる`761-836px`と`981-1028px`では、理由行にも含まれる重複時刻をmetadata rowから省き、sourceへ`44px`以上の操作幅を保証して鮮度badgeとのgapを縮めた。Source disclosureはviewport固定panelを子に持つため、祖先へ`container-type`を追加せず、既存layoutのbreakpoint境界をviewport media queryで明示した。E2Eは`761px`と`981px`を含む境界行列でsource trigger、時刻、鮮度badgeの実`DOMRect`を取得し、可視要素間の非交差とsource triggerの操作寸法を直接検証する。
- **教訓**: responsive cardの安全性は親の幅、高さ、page overflowだけで判定しない。interactive childに最小targetがあるflex rowでは、親への配分幅と子の実幅を別々に測り、兄弟の矩形交差を検査する。component queryが自然に見えても、子にviewport固定UIがある場合はcontainment contractと両立するかを先に確認し、両立しないときは実layoutの不連続点をviewport境界として固定する。

### LL-266: 記事詳細の操作は主目的ごとに1つへ集約する
- **事象**: 記事詳細に`Copy link`と`Copy title + URL`、複数の元記事link、収集鮮度badgeが並び、ユーザーからbuttonとtagが邪魔で、mobileの`元記事を読む`も判別しにくいと指摘された。
- **根本原因**: share、source health、本文遷移を追加するたびに既存controlとの目的重複を見直さず、運用情報まで読者の主要action列へ積み上げていた。mobileでは短いCTAだけが残り、遷移先hostを操作前に判断できなかった。
- **対策**: 外部遷移はhost名付きの`元記事を読む`1件、copyはtitleとURLをまとめる1件へ統合した。記事詳細からcollection freshnessと重複外部linkを除き、source healthはStatusなど本来の運用面に残した。pill型tag群は補助的な`関連トピック`link列へ弱め、mobile CTAは本文幅の44px以上の操作面として検証する。
- **教訓**: 記事詳細のaction stripは機能数でなく読者の目的で整理する。同じURLを扱うcontrolを複数置かず、読む、共有する、反応するを各1つの明確なgroupへ分ける。tagは主要actionと同じ視覚強度にせず、運用telemetryは読者の判断に直接必要な場合だけ表示する。mobile CTAは動詞だけでなく遷移先を操作前に示す。

### LL-267: generated corpus依存のUI状態は存在を前提にしない
- **事象**: E2Eがpending summary、日本語title fallback、Top Nカテゴリ内の`Research + arXiv`を現在の生成dataに必ず含むと仮定した。Publisherが全件を正常補完した場合やカテゴリ分布が変わった場合、正当な対象0件で失敗した。
- **根本原因**: deterministicな表示contractと、時刻ごとに変わるgenerated corpusの状態分布・ranking sliceを同じbrowser testで必須化していた。品質改善や新着分布によってoptional stateが消える正常系を考慮していなかった。
- **対策**: browser testは対象状態を持つcardやranking rowをselectorで選び、0件ならfully enriched corpusまたはTop N圏外をvalidとするcount guardを置く。存在する場合だけhrefやcopyを検証し、fallback/ranking helper自体の挙動は生成dataに依存しないfixture/unit testで固定する。
- **教訓**: data-driven UIのoptional stateは「存在する場合の表示」と「存在しない正常状態」を分けて検証する。実corpusに特定fallbackや特定カテゴリがTop Nにあることを回帰条件にせず、deterministic logicはfixture/unit、現在のstate distributionはschema/quality telemetryで検証する。

### LL-268: viewport固定panelの祖先にtransformやcontainmentを置かない
- **事象**: Source disclosure panelを`position:fixed`で画面中央と下端54pxへ配置したが、Top-3 cardのhover transformとcontainer query用containmentの内側ではviewportではなく祖先を基準に移動した。
- **根本原因**: card単体のmotionとresponsive制御だけを見て、子孫のfixed UIが祖先のcontaining block規則に依存することを設計条件へ含めていなかった。
- **対策**: disclosureを含むFeaturedとTop-3からtransformとcontainer containmentを外し、responsive切替はviewport media queryへ戻した。E2Eでdesktop/tabletのpanel水平中央とviewport下端offsetを実座標で検証する。
- **教訓**: `position:fixed`の子を持つcomponentでは、祖先の`transform`、`filter`、`perspective`、`contain`、`container-type`を変更前に検索する。hover motionやcontainer queryを導入する場合も、fixed descendantの座標系を変えないことを実ブラウザで確認する。

### LL-269: DOMRectの検証用projectionはassertする全fieldを保持する
- **事象**: Top-3 disclosureの実targetは`44px`だったが、E2Eの`visibleRect()`が`DOMRect.height`を返却objectへ含めず、`sourceHeight`を常に`0`として失敗した。
- **根本原因**: visibility判定ではheightを読んでいたため測定済みだと誤認し、返却projectionからheightだけが欠落していることを見落とした。
- **対策**: geometry projectionへwidthとheightの両方を保持し、同じobjectから操作target寸法と兄弟要素の交差を検証する。
- **教訓**: browser測定helperで`DOMRect`をplain objectへ変換するときは、後段assertが参照するfieldを明示的に列挙する。`undefined ?? 0`は測定漏れを実寸0と偽装するため、必要fieldのprojectionと型を同じ変更で確認する。

### LL-270: responsive境界行列は標準desktopのfirst-view安全域を代替しない
- **事象**: Top-3のresponsive境界行列は再試行なしで通過したが、全smokeの`1440x900`だけが固定footerとの8px安全距離を約2.5px下回った。
- **根本原因**: 境界行列はsource metadataの折り返しと要素交差を中心に検証し、標準desktopのfirst-view末端を同じtestへ含めていなかった。focused testの成功を全体の垂直密度が安全である証拠として扱っていた。
- **対策**: Top-3のbase上paddingを3px縮め、`1440x900`の一般home smokeとresponsive境界行列を同じproduction buildで逐次実行した。全72件のE2Eが再試行なしで通ることを完了条件にした。
- **教訓**: component固有のresponsive testと標準viewportのpage-level density testは役割が異なる。breakpoint修正後はfocused行列だけで完了せず、固定header/footerを含む代表desktopのpanel bottomと全smokeを必ず再確認する。

### LL-271: publishabilityは表示用summary品質contractと同じ判定を使う
- **事象**: raw summaryが非空でpending markerを含まないentryをpublishableと判定しても、表示helperはtitle echo、汚染文、version名だけの文字列をnoiseとして除外するため、publishableなのに表示可能な要約が無いentryが生まれた。
- **根本原因**: `hasGeneratedSummary()`と`isSummaryNoise()`が別々の完成条件を持ち、生成完了の判定と読者へ表示できる品質条件が非対称だった。
- **対策**: publishabilityのsummary判定を`isSummaryNoise()`へ統一し、両言語とも表示不能なentryはlistableなpendingとして扱う。正常な説明文がversion番号で終わる場合を誤除外しないfixtureも追加した。
- **教訓**: 非同期生成contentの完成条件は「非空」ではなく、実際の表示helperが利用可能と判断する品質contractへ揃える。生成、publish、ranking、表示の各層で完成条件を分岐させない。

### LL-272: reader-facing category表示はslugを直接描画しない
- **事象**: Ticker、Daily Summary、compact rowが`local-llm`、`agent-fw`、`tech-news`などの内部slugをそのまま表示し、同じカテゴリでも他の画面の表示名と一致しなかった。
- **根本原因**: category metadataは存在していたが、各componentが`entry.category`を直接描画し、表示名解決を単一helperへ集約していなかった。
- **対策**: `categoryLabel()`を追加してshort/full labelをmetadataから解決し、該当するrender spotとaccessible nameを同じhelperへ統一した。未知slugだけは読みやすいtitle caseへfallbackする。
- **教訓**: taxonomy slugはURLと内部key専用にし、読者向け表示とaccessible nameはmetadata由来の共通helperを通す。source labelと同様、横断的な表示変換をcomponentごとに実装しない。

### LL-273: operational labelは同じ意味のmetricを表示する
- **事象**: footerの`summary queue`表示が実queue backlogではなくdeterministic fallback件数を使い、Statusのqueue backlogと異なる数値を同じ意味のように表示していた。後にbody QueueのETAは`bodyEnqueueCap`で計算しているのに、説明文が`bodyEnqueueCandidates`を計算根拠として表示した。
- **根本原因**: fallback coverageとqueue backlog、candidate数とenqueue上限を近似値として扱い、labelと実計算fieldの意味を一対一に固定していなかった。
- **対策**: footerのrun判定と表示を`summaryQueueBacklog`へ統一する。body Queue ETAはmetricsへ`bodyEnqueueCap`を配線し、visible copyとmachine-readable属性も同じcapを根拠として表示する。E2Eで各値の一致を検証する。
- **教訓**: operational metricは似た相関指標で代用しない。表示label、計算input、`data-*`属性、Statusのsource of truthを同じfieldへ揃え、候補件数、上限、実送信数、実反映数を別の意味単位として扱う。

### LL-274: mobile actionのbreakpointはprimary navigation contractへ揃える
- **事象**: 記事詳細CTAは`620px`以下だけ縦積みだったため、primary navigationがmobile扱いになる`621-720px`で操作が横並びのままになり、狭い本文幅でCTAとcopyが圧縮された。
- **根本原因**: component固有の旧breakpointを残し、R-015のmobile navigation境界`720px`と同じviewport contractへ更新していなかった。
- **対策**: 記事詳細action stripを`720px`以下で1列化し、外部CTAを全幅52px、copyを内側余白付き48pxにした。`390px`だけでなく`621px`と`720px`でも寸法とoverflowを検証する。
- **教訓**: 同じviewportでmobile navigationが有効になるなら、主要actionのlayoutも原則として同じbreakpointへ揃える。代表mobile幅だけでなく旧境界の直後と新境界そのものを回帰行列へ含める。

### LL-275: 片言語の要約完成を表示待ちにせず、検索も同じ品質契約を使う
- **事象**: 日本語または英語の一方に読める要約が完成していても、もう一方が pending または汚染判定だと entry 全体が publishable から外れ、Home の優先枠や検索で利用できなかった。Pagefind も raw excerpt と内部 source/category slug、route path を表示し得たため、完成済み要約がある記事でも読者が検索結果から内容を判断しにくかった。
- **根本原因**: Web の publishability が bilingual all-or-nothing で、既存の truthful cross-language fallback と非対称だった。検索 index と結果描画も通常カードの summary quality / label helper を再利用せず、Pagefind の raw excerpt と filter key を読者向け情報として扱っていた。
- **対策**: JA/EN のどちらか一方が `isSummaryNoise()` を通れば publishable とし、他言語では既存の `summaryForLangWithFallback()` と原文言語 badge を使う。Featured / Top-3 は同じ publishable pool から選ぶ。記事詳細は検証済み JA/EN summary を別々の Pagefind metadata に出し、検索結果は active language の検証済み summary、`sourceLabel()`、category metadata、semantic page label を表示する。raw excerpt、内部 slug、route path は reader-facing metadata に使わず、言語切替時は開いている検索結果を再描画する。
- **教訓**: 非同期の多言語 enrichment は「全言語完成まで非表示」にすると、完成済み内容まで backlog に巻き込んで読者の待ち時間を増やす。公開可否、カード表示、ranking、検索 index、検索結果は同じ usable-summary contract を共有し、不足言語だけを provenance 付き cross-language fallback で補う。検索 engine の raw field と内部 taxonomy key をそのまま UI に出さず、通常画面と同じ reader-facing helper を通す。

### LL-276: decision surface は正常な運用情報、途中値の比較、重複 overview を置かない
- **事象**: Home の優先記事に正常時の収集鮮度 badge が常時並び、Daily Summary は集計途中の当日値を前日と percentage 比較し、arXiv は左 rail と main overview で同じ source 情報を重複表示していた。
- **根本原因**: 運用状態、集計の完全性、ページ内 navigation の情報所有者を区別せず、truthful な情報なら decision surface に追加してよいと扱っていた。正常 badge は異常の識別力を下げ、途中値の percentage は比較母集団が非対称で、重複 overview は論文一覧までの距離を延ばした。
- **対策**: Home の collection freshness は delayed/error の warning 時だけ表示する。当日は `本日ここまで` / `Today so far` と明示し、前日比 percentage を出さない。arXiv は source identity と補助説明を左 rail の単一所有にし、main は filter と論文一覧から開始する。E2E は正常 badge と重複 overview の不在、warning 時だけの意味と寸法、当日の partial label と percentage 不在を固定する。
- **教訓**: decision surface では「正しい情報」だけでなく「今ここで判断に必要か」を問う。正常運用 telemetry は異常時だけ前面化し、未完の時間窓を完了済み期間と比較せず、同じ情報の page-level owner を1つにする。削除後は主要 content への距離と残る warning/partial state を実ブラウザで検証する。

### LL-277: Playwright の text assertion は locator 件数と表示単位を実 DOM contract に合わせる
- **事象**: Home の freshness 回帰が `article.featured, .top-rank` の2要素へ単一要素用 `toContainText()` を使って strict mode で失敗した。検索回帰は、実装が `.search-hit-excerpt` を描画しているのに未実装の `.search-hit-summary` を探し、外側要素へ切り替えると非表示の JA/EN badge text まで `textContent` に混ざった。
- **根本原因**: collection locator と単一 element assertion の契約を区別せず、実 DOM の class と text node 境界を確認しないままテスト専用 selector を仮定していた。visual snapshot では要約が正しく表示されていても、outer container の `textContent` は hidden language variant を含む。
- **対策**: Featured と Top-3 を別 locator で検証し、検索要約本文の span に安定した `.search-hit-summary` class を付けて fallback badge と本文を分離した。E2E はその本文 span を直接検証し、raw excerpt の不在と言語切替後の内容を固定する。PageHero、Status、検索 title のように同じ container 内へ本文、補助 label、fallback badge がある場合は、`.page-count > .i18n-en` や `.search-hit-title > span[lang="en"]` のように意味単位の direct child を選ぶ。
- **教訓**: Playwright の locator は「何件に一致するか」と「どの text node を意味単位として読むか」を先に決める。複数 surface の同じ不在条件は個別 assertion または件数対応 API を使い、i18n badge を含む container 全体ではなく安定した semantic child を対象にする。bilingual DOM の descendant selector は非表示の別言語、legend、badge まで拾うため、意味単位を所有する親から direct child で限定する。失敗時は screenshot だけでなく accessibility snapshot と実 DOM class を確認し、製品回帰と test selector drift を分ける。

### LL-278: mixed-script の言語判定は製品名と本文を同じ文字数で比較しない
- **事象**: 日本語の説明文に英語の製品名や API 名が複数含まれると、Latin 文字数が CJK 文字数を上回り、日本語要約を英語として扱っていた。first-clause 抽出も日本語文末の直後に ASCII punctuation が続く場合を不完全な文として落としていた。
- **根本原因**: language classifier が script の生文字数だけを比較し、短い日本語文が長い英語製品名を含む実用文を考慮していなかった。field 名も実言語の保証ではなく、実データには `summaryJa` / `summaryEn` の内容が入れ替わるケースと Hangul contamination があった。
- **対策**: `cjk * 3 >= latin`、または kana を含み `cjk >= latinWords * 2` の場合を日本語優勢と判定する。JA/EN の candidate は field 名で固定せず、両 field を requested language として品質検査し、Hangul を含む summary は利用不能にする。日本語本文に複数の英語製品名を含むケース、英語本文に短い日本語語句を含むケース、field 入れ替わり、Hangul contamination を unit test で固定した。
- **教訓**: mixed-script text の言語判定は単純な code point 数や field 名では決めない。本文の情報密度と製品名の長さが非対称であるため、script 文字数、Latin word run、kana の有無を組み合わせ、実際の内容で言語を確定する。判定変更は publishability、fallback、検索 index、feed の全 consumer で同じ helper を使って検証する。

### LL-279: 検索の内部 key 非表示と source/category intent を同時に維持する
- **事象**: Pagefind の article exact match から raw source/category filter を除外すると内部 slug の誤表示は防げたが、検索 help が案内する source/category 名での記事検索まで成立しなくなった。
- **根本原因**: reader-facing metadata への変換と検索対象からの除外を同じ処理として扱い、認識済み内部 key を安全な表示 label へ変換して exact-match corpus に残す経路がなかった。
- **対策**: article の exact-match text には、metadata map で認識できた source/category の表示 label だけを追加する。未知の raw key は空へ落として検索結果にも表示せず、表示 source 名から該当記事へ到達できる E2E を追加する。
- **教訓**: 内部 taxonomy key を UI から隠すとき、検索 intent まで削除しない。raw key は直接使わず、単一 metadata で解決できた reader-facing label だけを検索、表示、accessible metadata の共通 contract にする。

### LL-280: multi-file patch は各 file 境界を明示して直後に配置を検索する
- **事象**: client script と E2E test を同じ patch で更新した際、2 file 目の `Update File` marker が抜け、test block が文法的に受理できる位置の Astro client script 内へ挿入された。
- **根本原因**: patch の context 行だけで対象 file が切り替わると誤認し、適用結果を file ごとの固有 symbol で直後に確認していなかった。
- **対策**: multi-file patch は各変更の前に file marker を必ず置き、適用直後に新規 symbol が期待 file に1件、他 fileに0件であることを検索する。今回の test block は client script から除去し、E2E fileへ移した。
- **教訓**: patch tool は意図した責務境界を推測しない。複数 file の類似 context を扱うときは patch構造と post-apply symbol search の両方で配置を検証する。

### LL-281: module 評価時に作る collection は依存 helper の初期化順まで固定する
- **事象**: `PUBLISHABLE_ENTRIES = RAW_ENTRIES.filter(isPublishableEntry)` は module import 時に即時評価されるが、`isPublishableEntry()` から辿る言語判定 helper が後方定義の `const` 正規表現を参照していた。function declaration 自体は hoist されても、正規表現は temporal dead zone にあり runtime import が失敗し得た。
- **根本原因**: function declaration の hoist と、その function が参照する lexical binding の初期化を同一視した。typecheck だけでは module 評価順の runtime failure を検出できない。
- **対策**: summary quality の正規表現と依存 helper を `RAW_ENTRIES`、`PUBLISHABLE_ENTRIES`、`ALL_ENTRIES` の eager collection 定義より前へ移し、実際に module を import して collection を評価する unit test と production build を通す。
- **教訓**: module top-level で `filter()` / `map()` して export collection を作る場合、callback の直接定義だけでなく依存する `const`、正規表現、lookup table の初期化順まで確認する。typecheck の成功を runtime module evaluation の証拠にせず、import 実行と build で検証する。

### LL-282: Intl の表示区切りを固定文字列としてテストしない
- **事象**: `Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric" })` の表示が `7/15` だった一方、E2E は `7月15日` だけを許可して失敗した。`datetime` と日付 scope は正しく、製品回帰ではなかった。
- **根本原因**: locale と runtime が決める表示区切りを意味契約と同一視し、同じ月日を表す正当な locale 出力を test fixture で過剰に固定した。
- **対策**: E2E は machine-readable な `datetime` の ISO 形式と `data-date-scope` を厳密に検証し、表示 text は月日と locale が許す区切り (`月...日` または `/`) を確認する。
- **教訓**: `Intl` で生成する表示は punctuation や区切りを固定しない。時刻・日付の意味は `datetime` と scope で固定し、visible copy は必要な数値と順序を検証する。

### LL-283: first-view の座標基準は安定状態と単一閾値で検証する
- **事象**: mobile first-view の full E2E は 79 件中 1 件だけ失敗し、Featured の先頭座標が `348px` で上限 `340px` を 8px 超えた。同じ画面を扱う別 E2E は `360px` を上限にしており、密度契約も分裂していた。
- **根本原因**: モバイルの主 section 見出しに `4px` の上 margin と `6px` の下 margin が残り、header、banner、ticker、layout の累積高さへ不要な外側余白を加えていた。さらに一方の test は reveal の安定状態を待たずに座標を読み、別々の数値を直接記述していた。
- **対策**: Home の主 section 見出しは内部 padding、accent border、見出し本文を維持したままモバイルの外側 margin だけを除去した。E2E は `340px` の単一定数と共有 helper を使い、`.is-visible` と座標の安定を待ってから同じ契約を検証する。
- **教訓**: first-view の密度回帰は閾値を緩める前に header から最初の判断要素までの各 bounding box と gap を分解して測る。複数 test は同じ閾値と安定した animation state を共有し、touch target や重要内容を削って座標を合わせない。

### LL-284: decision surface は要約待ちを並べ替えるだけでなく候補から除外する
- **事象**: Daily Summary の主要記事は要約済みを先頭へ並べるだけで、候補が少ない日は要約待ち記事まで判断枠へ入った。右 rail の7日件数は表示中一覧基準だが母集団が見えず、Spotlightと通常cardはimportance badgeと理由文で同じ重要度を重複表示していた。記事詳細では別言語titleへのfallbackを属性だけで持ち、読者には見えなかった。
- **根本原因**: enrichment状態をranking順だけで扱い、decision slotのeligibility、集計scope、表示済みsignalの重複、言語provenanceを別々のUI contractとして定義していなかった。
- **対策**: Dailyの主要記事は`isPublishableEntry()`を通るentryだけに限定し、対象日に記事があっても要約済み候補が0件なら専用状態を表示する。右 railは表示中一覧と先頭200件という集計scopeを明記する。badgeで示すimportanceは理由文から除き、記事詳細のtitle fallbackは可視badge、AI説明は言語別の独立生成を明示する。
- **教訓**: 読む判断に使う枠ではpendingを後方へ送るだけでなく候補から除外する。数値は母集団、ranking理由は未表示のsignal、言語fallbackはprovenanceを読者へ明示し、同じ情報をbadgeと文章で二重表示しない。

### LL-285: 日次 metric の表示 timezone と当日 bucket は同じ境界にする
- **事象**: Home は日付を JST で表示していたが、当日の件数は publisher が確定した archive-backed stats を優先し、JST の当日記事が増えても小さい過去値を表示し得た。
- **根本原因**: 表示 label の timezone と集計 bucket の source of truth を別々に選び、進行中の日と確定済みの日を同じ stats 優先規則で処理していた。
- **対策**: 進行中の JST 当日だけは listed live entries の JST bucket を使い、完了済みの日は archive-backed `stats.byDay` を維持する。純粋 helper と E2E で当日値、過去日、stats 不在を分けて固定した。
- **教訓**: 日次 metric は label、bucket boundary、partial/completed state を同じ contract にする。進行中の日を確定済み統計で上書きせず、過去日の保持統計との切替点を明示して検証する。

### LL-286: cross-language fallback の label は操作でなく現在の生成状態を示す
- **事象**: 片言語だけ要約済みの記事で TL;DR 見出しが単に `English summary` / `Japanese-language summary` と表示され、どちらが準備中で、表示中の要約が翻訳か原文かを判断できなかった。
- **根本原因**: fallback の provenance は `lang` と data attribute にだけ保持し、読者向け label と AI 生成説明を bilingual 前提の定型文にしていた。
- **対策**: `bilingual` / `ja-only` / `en-only` を明示し、fallback 見出しと disclaimer を現在の生成状態へ同期した。別言語の AI 要約は翻訳せず表示していることを可視文言で示した。
- **教訓**: fallback label は「何を押すか」ではなく「今何が利用でき、何が未生成か」を説明する。provenance、生成状態、翻訳有無を同じ state contract から導出する。

### LL-287: media regression は natural size でなく描画後の親子 geometry を測る
- **事象**: mobile 記事詳細の hero は画像の読み込み有無で高さが変わり、画像失敗時の fallback が本文を押し上げる可能性があった。
- **根本原因**: asset の存在や `naturalWidth` だけを検証し、responsive CSS 適用後の container、image、fallback の実寸を状態遷移の前後で測っていなかった。
- **対策**: hero に desktop/mobile の予約高さを持たせ、mock image の load 後と synthetic error 後に container、image、fallback の `DOMRect` を測る E2E を追加した。
- **教訓**: responsive media の安定性は source image の寸法ではなく rendered parent/image/fallback geometry で判断する。loaded、failed、mobile breakpoint の各状態で幅、高さ、overflow を実測する。

### LL-288: title の言語 provenance は script 比率より収集時の `lang` を優先する
- **事象**: `Claude Code 2.1.209で...` のように英数字の製品名を含む日本語 title を文字種比率だけで判定すると、EN slot に日本語 title が無印表示された。さらに `titleEn` が raw title または `titleJa` のコピーでも、target-language field が非空という理由で genuine English title として採用されていた。
- **根本原因**: 短い title に summary 用の mixed-script classifier を流用し、収集時に確定した一次言語 `entry.lang` と field provenance を title 選択へ使っていなかった。unit fixture の `lang` も実 data 契約と一致していないと、誤った期待値を正当化できた。
- **対策**: raw title は `entry.lang` と要求言語が一致するときだけ直接採用する。source language が EN でない場合、`titleEn` が raw title または `titleJa` の NFKC 正規化コピーなら拒否し、反対言語 title と可視 `JA` / `EN` badge へ fallback する。fixture も title の一次言語を明示し、全 corpus と DOM の `lang` / badge 整合を検証する。
- **教訓**: title の provenance は文字数推定だけで再構成しない。収集時の言語、target field の由来、正規化コピー判定を組み合わせ、UI では実際に表示する言語を `lang` と可視 badge の両方で示す。test data も production の provenance contract を満たす必要がある。

### LL-289: 重要度 signal を hero 内で重複表示しない
- **事象**: 記事詳細 hero が importance metadata と専用の `HOT` pill を同時に表示し、同じ重要度を隣接する badge で二重に伝えていた。Home の Spotlight でも role copy を `最新の高重要度記事` としたことで、隣接する importance badge と同じ signal を重複表示した。
- **根本原因**: 一覧用の attention signal を詳細 hero にも追加し、既存 metadata strip が同じ情報を所有していることを確認しなかった。decision slot の役割説明にも、すでに badge と選定根拠が示す score signal を埋め込んでいた。
- **対策**: 記事詳細の専用 `HOT` pill と dead CSS を削除し、importance は metadata の単一表示へ戻した。Spotlight の role copy は `最新の優先記事 / latest priority update` とし、具体的な選定 signal は既存 badge と rationale だけに残した。E2E で importance / freshness signal が role copy、badge、理由文へ重複しないことを固定する。
- **教訓**: decision signal は surface ごとに所有者を1つにする。目立たせる目的でも、同じ意味の badge、metadata、role copy、理由文を隣接して重ねず、既存の表示契約を先に検索する。slot の役割説明は「どの種類の判断枠か」を示し、score の内訳は別の単一 surface に任せる。

### LL-290: language toggle は主要見出しだけでなく補助説明と side panel まで同じ契約にする
- **事象**: EN 表示へ切り替えても menu の補助説明、検索説明、category の Research callout、sort、empty state、side panel に加え、About上段のPurpose/Freshness/Historyと4段階Pipeline説明が日本語のまま残った。
- **根本原因**: language toggle の横展開を heading と本文中心に確認し、navigation detail、empty state、rail / side panel、trust policy、process説明など補助 surface を i18n inventory に含めていなかった。
- **対策**: menu data に `detailEn` を持たせ、category hero、Research callout、sort、empty state、side panel、About trust panelとPipelineの説明をJA/EN containerに分けた。E2EはEN modeで英語表示とJA variantの非表示を直接検証する。2回目の再発としてR-030へ昇格した。
- **教訓**: i18n toggle の対象はページ本文だけではない。navigation detail、検索 help、status、empty state、aside、tooltip、About、Pipelineを含むvisible copyを全量検索し、代表ページのbrowser testでactive language、非表示variant、accessible nameを固定する。

### LL-291: taxonomy の navigation label と page context label を同一視しない
- **事象**: Research category の navigation label を `Papers / Benchmarks` にした結果、page hero まで同じ名前になり、研究記事全体を扱うページの目的が論文と benchmark だけに見えた。
- **根本原因**: navigation で短く識別する表示名と、ページの意味を示す context label を同じ `category.name` から生成していた。説明文だけを `Research` へ直しても、最初に読む hero title が狭いままなら文脈は回復しない。
- **対策**: Research slug の page hero title と説明文は semantic label `Research` を使い、通常ページと pagination の両方で同じ helper 値を参照する。`Papers / Benchmarks` は category navigation や compact directory の識別用途に限定する。
- **教訓**: taxonomy metadata の短い navigation label を page title や文章へ機械的に埋め込まない。navigation label、page context、検索 alias は用途を分け、主要カテゴリの hero title と説明文を JA/EN の browser test で固定する。

### LL-292: URL slug の数字列を版番号と断定しない
- **事象**: URL の `gemma-4-12b` と title の `Gemma 4 12B` を照合した punctuation 復元が、モデルサイズを `Gemma 4.12B` へ誤変換した。
- **根本原因**: URL の digit-hyphen sequence を一律に版番号とみなし、title 側も非数字境界だけを確認していたため、単位 suffix の `B` を許容していた。
- **対策**: URL 側で数字列の直後が英字なら復元対象から除外し、title 側も英数字を含まない token 境界へ狭めた。`v4 7` の版番号復元と `Gemma 4 12B` の保持を同じ unit test で固定した。
- **教訓**: URL slug の punctuation 欠落を補う処理は、数字列の存在だけで version と断定しない。単位、モデルサイズ、容量 suffix を除外し、復元する token と保持する token の両側を実例で検証する。

### LL-293: lane-aware detail は primary navigation の context まで伝播する
- **事象**: arXiv 記事詳細の breadcrumb、category link、関連記事は `/arxiv/` を指していたが、Portal には `pageKey="timeline"` を渡していたため mobile Home が active のままだった。
- **根本原因**: content 内の lane routing と app shell の navigation context を別々に実装し、detail page の lane 判定を Portal まで伝播していなかった。
- **対策**: arXiv detail は Portal へ `pageKey="arxiv"`、通常記事は `timeline` を渡す。desktop shortcut と mobile tabbar は arXiv だけを visual active にし、detail URL と一致しない親 linkへ `aria-current` を付けないことを E2E で固定した。
- **教訓**: lane-aware route は breadcrumb や戻り先だけで完了しない。primary navigation の visual context まで同じ lane 判定を共有し、ancestor highlight と exact `aria-current` を分離して検証する。

### LL-294: fallback E2E は production helper と canonical label を使う
- **事象**: summary fallback の E2E が raw field の非空判定を独自実装したため、production helper が認識する片言語 fallback を選べず早期終了した。badge も旧 `ORIGINAL` label を期待し、現行 component と不一致だった。
- **根本原因**: fixture 選択の品質判定と表示 label を test 側へ複製し、`summaryForLangWithFallback()` と `LanguageFallbackBadge` の契約変更へ追従していなかった。
- **対策**: E2E の対象 entry は production の `summaryForLangWithFallback()` で選び、summary badge は component の `AI 要約 EN` / `Japanese AI summary`、title badge は `原題 EN` / `Japanese title` 契約へ同期した。fallback がない fully bilingual corpus は引き続き valid state とする。
- **教訓**: data-driven fallback test は raw field の近似判定を作らない。fixture selection、visible provenance、component label を production helper と同じ contract から検証し、実 corpus に対象があるのに test が skip する状態を防ぐ。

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

### LL-297: standing label は実際の ranking 母集団の lane 名を表示する
- **事象**: arXiv detail の importance standing は arXiv entry だけで順位を計算していたが、表示 label は Research category の `Papers / Benchmarks` を使っていた。
- **根本原因**: ranking helper は lane-aware だった一方、説明文だけ category metadata から生成し、計算母集団と表示母集団が分岐していた。
- **対策**: standing label を breadcrumb や関連記事と同じ `laneName` から生成し、arXiv detail の JA/EN 表示が arXiv 母集団を示すことを E2E に固定した。
- **教訓**: ranking や比較の説明文は、計算に使った母集団と同じ helper から導出する。category と lane が異なる route では、数値だけ正しくても label が別集合を示せば誤解を生む。

### LL-298: version qualifier の復元は token 全体の一致を要求する
- **事象**: URL の `1.2-rc1` を根拠に qualifier を復元する処理が、title の長い版番号 `1.2.3` の prefix `1.2` に一致し、`1.2-rc1.3` へ破損させ得た。
- **根本原因**: base version の末尾を `\b` だけで判定し、数字と dot の境界も一致として許可していた。
- **対策**: base version の前後を英数字と dot を除く token 境界へ限定し、短い URL version が長い title version を書き換えない回帰テストを追加した。
- **教訓**: URL 由来の version 補完は substring や単語境界でなく version token 全体を照合する。復元対象と、それより長い prefix-mismatch の両方を fixture にする。

### LL-299: lane-aware detail は全ての補助導線を同じ destination へ揃える
- **事象**: arXiv detail の breadcrumb、hero、関連記事は `/arxiv/` を指していたが、右 rail の Category link だけ `/c/research` を指し、現在の論文を含まない一覧へ遷移していた。
- **根本原因**: 主要導線だけを `laneHref` / `laneName` へ移行し、同じ template 下部の補助 link を category metadata のまま残していた。
- **対策**: 右 rail も `laneHref`、`laneName`、`laneEmoji` を使い、arXiv detail の全補助導線から Research category link が消えることを E2E に固定した。
- **教訓**: route context を category から lane へ切り替えるときは breadcrumb、primary nav、hero、関連記事、rail、footer action を全量検索し、単一 destination helper へ揃える。

### LL-300: trend の出典表示は実際の集計 branch と一致させる
- **事象**: Research trend は現在の curated listing を live 集計していたが、legend は全 category 共通で `data/stats.json (archive + live)` 由来と表示していた。
- **根本原因**: 集計 helper に Research 固有 branch を追加した際、同じ chart の provenance copy を条件分岐させなかった。
- **対策**: Research は arXiv 専用レーンを除く現在一覧、その他は archive-backed stats と明示する JA/EN legend へ分け、Research で誤った stats 表示が無いことを E2E に固定した。
- **教訓**: chart の数値だけでなく期間、母集団、出典も同じ branch から導出する。特殊集計を追加したら legend、tooltip、accessible label を横展開確認する。

### LL-301: lane 分離の集計テストは実 corpus の当日分布に依存させない
- **事象**: Home KPI と `/metrics.json` の一致 E2E は、当日の arXiv 件数が 0 だと all-lane 集計を Timeline-only に退行させても通過できた。
- **根本原因**: 2 surface の結果一致だけを検証し、異なる lane を同じ日に持つ deterministic fixture で母集団そのものを固定していなかった。
- **対策**: 同日に Timeline と arXiv、前日に Timeline を持つ fixture を追加し、活動件数は全レーン 2 件、decision board は Timeline 1 件になることを純粋 helper で検証した。
- **教訓**: 複数 consumer の一致は同じ誤実装でも成立する。母集団の分離を守るテストは、各集合の件数が必ず異なる fixture を用いて期待値を独立に固定する。

### LL-302: 日次表示と stats bucket は同じ timezone contract を共有する
- **事象**: Web は JST の日付 key で Daily Summary と category trend を表示していたが、`data/stats.json` の生成器は UTC の `YYYY-MM-DD` / `YYYY-MM` を保存していた。実 artifact の直近日次件数は、JST 再集計と最大 27 件ずれていた。
- **根本原因**: 表示側と生成側が独立した日付 helper を持ち、stats artifact に bucket timezone の provenance が無かった。生成器だけを JST 化して旧 UTC baseline を増分更新すると、同じ artifact に UTC/JST bucket が混在する経路もあった。
- **対策**: stats core に `Asia/Tokyo` の日次・月次 key helperと `bucketTimeZone` marker を追加し、完全再構築と増分更新の両方で共有した。増分更新は marker 不一致を fail-closed で拒否し、90日 cutoff も同じ JST key を使う。既存 stats は live index と全 archive から完全再構築し、data schema で再集計結果との一致を固定した。archive 月別 file は保存構造として UTC 月を維持し、表示用 stats bucket と分離した。
- **教訓**: 日付 label、集計 bucket、cutoff、増分 baseline は同じ timezone contract を使う。timezone を変える場合は producer の変更だけで終えず、artifact marker、旧 baseline の拒否、完全 migration、境界時刻 test を同じ変更に含める。

### LL-303: Node の診断 script は CommonJS と top-level await を混在させない
- **事象**: stats の UTC/JST 差分を調べる一時診断で `require()` と top-level `await` を同じ `node -e` に含め、Node 22 が `ERR_AMBIGUOUS_MODULE_SYNTAX` で停止した。
- **根本原因**: 実行文字列が CommonJS と ES module の両方の構文を含み、Node が module format を一意に決められなかった。
- **対策**: `node --input-type=module` と `import` に統一して再実行し、同じ診断を完了した。
- **教訓**: top-level await を使う Node one-liner は ES module として明示し、`require()` を混在させない。診断コマンドの失敗を製品コードの問題と混同せず、launcher の module contract を先に揃える。

### LL-304: 日単位 retention の境界を timestamp 差で切らない
- **事象**: 完全 stats 再構築は `generatedAt - 90日` の正確な時刻で `byDay` を絞る一方、増分 stats は JST の日付 key で同じ期間を絞っていた。cutoff 日の午前に公開された entry が完全再構築だけから落ち、同じ入力でも結果が一致しなかった。
- **根本原因**: `byDay` は日単位 artifact なのに、一方の producer だけ timestamp 精度の retention を使っていた。timezone を JST へ統一しても、cutoff の粒度が producer 間で非対称なままだった。
- **対策**: `statsDayCutoffKey()` を stats core の共有 helper にし、完全再構築と増分 prune の両方を同じ JST 日付 key へ接続した。cutoff 日の午前と午後を保持し、前日だけを除外する回帰テストと、clock 進行後の完全・増分一致テストを追加した。
- **教訓**: 日単位 bucket の retention は日付 key で切り、時刻精度の差分を持ち込まない。timezone、bucket、cutoff、producer 間 parity を同じ helper と境界 fixture で固定する。

### LL-305: 複数状態の E2E は二値の else へ潰さない
- **事象**: AI 要約の生成状態は `bilingual`、`ja-only`、`en-only` の3値を持つのに、記事詳細 E2E は `bilingual` 以外をすべて `ja-only` の文言で検証していた。正当な `en-only` entry では英語要約が利用可能なのに「英語要約は準備中」を期待していた。
- **根本原因**: UI が3状態へ拡張された後も test の条件分岐を二値のまま残し、enum の全値を明示的に扱わなかった。
- **対策**: E2E を3分岐にし、JA/EN の両表示で各 generation scope の固有文言を検証した。片言語 fallback 専用 test も production helper を使う既存契約として維持した。
- **教訓**: state attribute が enum を持つ UI では、正規表現で全値を許可するだけでなく、その後の assertion も全値を明示分岐する。新しい state を追加したら表示 copy、fallback、E2E の exhaustive handling を同時に更新する。

### LL-306: 補正した title 言語は表示と metadata で同じ helper を使う
- **事象**: title 表示は明白な文字種証拠で誤った feed の `entry.lang` を補正していたが、記事詳細の JSON-LD `inLanguage`、可視 Lang metadata、右 rail は元の `entry.lang` を直接表示していた。同じ記事で title は日本語、metadata は EN という矛盾が発生した。
- **根本原因**: title 選択内に言語補正を局所実装し、補正済み provenance を metadata consumer へ共有していなかった。
- **対策**: JSON 非依存の `effectiveTitleLanguage()` を `summary-display.ts` に追加し、title 選択、JSON-LD、可視 metadata、right rail を同じ結果へ統一した。誤った feed metadata を持つ実 corpus entry で DOM と構造化データを検証する E2E を追加した。
- **教訓**: source metadata を表示時に補正する場合、補正は局所的な copy 変換ではなく provenance contract である。reader-facing title、`lang`、JSON-LD、検索 metadata、補助 panel を単一 helperへ接続し、同一記事内の矛盾を防ぐ。

### LL-307: 状態ラベルは観測している scope を超えて健全性を示唆しない
- **事象**: footer の `run ERR` は共有 run-health helper 由来だったが、隣の説明は常に直近 batch と queue 件数だけを表示し、失敗理由を示さなかった。Ticker も JST 当日の記事集合を表すだけなのに `LIVE` と表示し、pipeline が stale な状態でも稼働中に見えた。
- **根本原因**: run health、batch telemetry、日付 bucket を別々に計算しながら、隣接する label と説明を同じ状態契約へ接続していなかった。
- **対策**: footer は共有 helper の run detail を先に表示し、batch と queue を補助情報として続ける。Ticker は運用状態を示す語を使わず、日付 bucket の `TODAY` / `LATEST` だけを表示する。E2E は run detail と queue 値、ticker の day scope と label を別々に固定する。
- **教訓**: operational UI の label は何を測っているかを一意にする。日付 bucket を service liveness と呼ばず、status と detail は同じ derived state から生成し、別 scope の telemetry は明示的な補助情報として分離する。

### LL-308: 構造化データの headline、description、inLanguage は同じ言語に揃える
- **事象**: 記事詳細の JSON-LD は JA 表示用 title を `headline` に使いながら、`inLanguage` は元記事 title の補正済み言語を使っていた。英語記事では日本語 headline と `inLanguage: en` が同じ `NewsArticle` 内に混在した。
- **根本原因**: visible page title と元記事 provenance の用途を分離せず、JSON-LD の各 field を異なる表示契約から組み立てていた。
- **対策**: JSON-LD は補正済み元記事言語を基準に、その言語の title と usable summary を headline / description に使う。該当言語の summary がなければ同言語 headline へ fallback し、visible JA/EN UI と social metadata は従来の表示契約を維持する。
- **教訓**: bilingual page の構造化データでは page default language、表示中の language、元記事 language を混同しない。1つの entity 内の自然言語 field は同じ provenance を共有し、headline text と `inLanguage` の組み合わせを実 DOM で検証する。

### LL-309: broad feed は relevance hit があっても記事の主題が対象外なら除外する
- **事象**: `Hackers` を含む Neo Geo の Doom 移植記事、`AI` を含むdating service、Geminiの副業案内、AI写真講評、indie game developerへの投資記事がTech Newsに残った。一方、mobile network vulnerability、Anthropic の広告反応、Google Image Search の AI 更新も同じ監査候補に挙がった。
- **根本原因**: security、AI、Geminiなどのrelevance keywordがtitleにあれば、記事の主題がretro gaming、consumer dating、個人向け活用、ゲーム産業でも通過した。監査候補を一括でnoiseと扱うと、現行契約が明示的に保持するsecurityとAI industry / product updateまで除外する危険があった。
- **対策**: registry の title-scope exclude に `neo geo`、`dating service`、`dating app`、`side hustle`、`critique your photos`、`indie game developer`を追加し、実際に混入したタイトルをdrop corpusへ固定する。mobile network vulnerability、AI company coverage、AI search product updateは既存のsecurity / AI契約に一致するため保持する。
- **教訓**: broad feed の品質監査では relevance 語の存在と記事の主題を分けて確認する。明確な consumer domain は registry の具体的な title-scope exclude で防ぎ、securityや公式AI更新を外見上の話題だけでまとめて除外しない。

### LL-310: archive migration は内容不変の月の generatedAt を更新しない
- **事象**: Tech News noise cleanup の migration が全 archive 月を `index.generatedAt` で再構築し、記事、tag、件数が変わらない過去16か月にも timestamp-only diff を作った。
- **根本原因**: migration が月次 payload の実内容差を確認せず、全月へ同じ reference clock を設定していた。月次 archive の timestamp-only churn を避ける publish contract が migration path に反映されていなかった。
- **対策**: `generatedAt` を除いた既存 payload と再構築 payload を deep comparisonし、内容不変なら既存 clock、entry、count、month、追加 field のいずれかが変わる場合だけ reference clock を採用する。内容不変と内容変更の両方を unit test に固定し、不要な16か月の時計を元の値へ戻した。
- **教訓**: data migration の reference clock は全出力へ一律適用しない。artifact roleごとの timestamp contractを共有し、実変更と timestamp-only churn を分けてから write対象を決める。

### LL-311: 多言語で複製した navigation は全 instance と accessible name を同じ状態へ同期する
- **事象**: 記事詳細の TOC は JA / EN の2リストを持つのに、scroll observer が `querySelector()` で最初の一致 link だけを active にしていた。前後記事 nav と back-to-top button の `aria-label` も日本語固定で、EN 表示へ切り替えても accessible name が変わらなかった。
- **根本原因**: CSS で表示言語を切り替える複製 DOM を単一 instance とみなし、state 更新と accessible name を最初の要素または初期言語だけへ固定していた。
- **対策**: TOC の active target は全言語リストを `querySelectorAll()` で同期する。accessible name は固定 `aria-label` ではなく、JA / EN の `.i18n-*` spanを含む visually-hidden labelを `aria-labelledby` で参照し、表示言語の切替契約へ接続する。
- **教訓**: 同じ navigation や control を言語別 DOM として複製する場合、active、selected、expanded、accessible name の全状態を全 instance へ反映する。見た目の言語切替だけで合格にせず、active link と computed accessible name を両言語で実ブラウザ検証する。

### LL-312: remote ref の更新と参照を並列実行しない
- **事象**: 最終 data 鮮度確認で `git fetch origin main` と `git show origin/main:data/index.json` を並列実行したところ、`git show` は fetch 前の11:20 UTC snapshotを読み、fetch完了後の ref は13:09 UTCを指していた。
- **根本原因**: refを更新する操作と、そのrefを読む操作を独立した確認として並列化した。`origin/main`の値はfetch完了に依存するため、参照側が先に実行されると古いsnapshotを正常な結果として返す。
- **対策**: `git fetch`を単独で完了させ、その後に取得したexact SHAと`origin/main`のartifactを確認する。release準備では最新mainのdata artifactへ現行migrationを再適用し、quality auditとschema gateを再実行する。
- **教訓**: remote ref mutationとref readは並列化しない。fetch、exact SHA確定、artifact参照を直列化し、長時間branchの生成dataをreleaseする前は最新mainへdeterministic migrationを再適用して巻き戻しを防ぐ。

### LL-313: 狭い rail の状態内訳は `nowrap` の横並びへ固定しない
- **事象**: Status のカテゴリ別内訳は1280px以上とmobileでは収まる一方、right railが約220pxになる1024px / 1100pxで`body.scrollWidth`がviewportを13px超えた。
- **根本原因**: カテゴリ名と4種類の状態内訳を横並びflexにし、内訳へ`white-space: nowrap`を指定していた。共有viewport breakpointだけでは、side cardの実際のinline-sizeに応じた縮退ができなかった。
- **対策**: insight cardをinline-size containerとし、狭いcontainerではカテゴリ名と内訳を縦積み・折り返し、十分な幅だけ横並びへ戻す。981pxから1280pxの境界行列でpage overflowと内訳のcard内収まりをDOM寸法で検証する。
- **教訓**: side railの可読性はviewport幅だけでなくcomponentの利用可能幅で決まる。長い状態列を常時`nowrap`にせず、container queryとintrinsic sizingで狭幅時の積み方を変え、page overflowだけでなく子要素が親矩形内に収まることを測る。

### LL-314: 要約待ちの正直な状態はsocial metadataと構造化データにも伝播する
- **事象**: 記事本文は「AI 要約 準備待ち」と明示していたが、要約が無い記事のmeta description、OG、Twitter、JSON-LD descriptionはheadlineをそのまま複製していた。
- **根本原因**: visible pending stateとmetadata fallbackを別々に組み立て、descriptionの非空化をtitle echoで済ませていた。共有時やcrawlerからは要約待ちが分からず、headlineとdescriptionの意味も重複した。
- **対策**: JA / ENのpending descriptionを単一の状態copyとして定義し、本文、social metadata、JSON-LDへ共有する。JSON-LDは補正済み元記事言語を維持し、その言語のpending descriptionを使う。
- **教訓**: enrichment待ちを正直に表示する契約は画面本文だけで完了しない。meta description、OG、Twitter、structured dataも同じ生成状態へ接続し、headline echoで完成済みのように見せない。

### LL-315: migrationの中間同期件数と永続成果物の差分を同一視しない
- **事象**: `noise:clean --dry-run`が削除・再分類0件でも`Archive tags synchronized: 1`を表示したため、未反映のdata変更が残っているように見えた。
- **根本原因**: archive migrationの`applyTags()`が一時的に`release` tagを追加し、後段のlive同期がそのtagを除去していた。同期counterは中間状態からの変更を数えるため非0になるが、最終payloadは保存済みJSONと完全一致していた。
- **対策**: apply要否は中間counterだけで判断せず、migrationと同期後に構築したindex、全月archive、statsの最終payloadを保存済みJSONと比較する。今回の最終payload差分は0件だったため、不要なapplyを行わなかった。
- **教訓**: 複数段のmigration reportは処理量と永続差分を区別する。中間同期件数が非0でも、最終serialized payloadが同一ならartifactはidempotentであり、書き込み要否は最終payload比較で決める。

### LL-316: 重複するmedia queryは宣言順だけでなくselector詳細度と有効範囲を揃える
- **事象**: `390x844`のFeatured cardにはmobile用の`96px`列が宣言されていたが、computed gridは`152px 156px`となり、実画像`96px`の右に`56px`の未使用領域が残って本文が過剰に折り返していた。
- **根本原因**: `max-width:900px`の`article.featured`が、後段の`max-width:720px`にある`.featured`よりselector詳細度が高かった。両media queryがmobileで同時に有効なため、後から書かれたmobile ruleでもtablet ruleを上書きできなかった。
- **対策**: tablet固有のFeatured ruleを`min-width:721px and max-width:900px`へ限定し、mobileで必要なrationale非表示はmobile blockが所有するようにした。E2Eはpage overflowやthumbnail幅だけでなく、thumbnailと本文の実gap、本文が残余幅を使うことを`DOMRect`で検証する。
- **教訓**: responsive CSSは「目的のruleがsourceに存在する」だけで合格にしない。重複するbreakpointの有効範囲とselector詳細度を確認し、computed styleと親子の実寸で未使用trackを検出する。tablet固有ruleはmobileまで流さず、境界を対称に分離する。

### LL-317: 横overflowが0でもmobileの有効幅と縦密度は悪化し得る
- **事象**: `390x844`でpage全体の横overflowは0だったが、22pxの本文gutter、固定正方形のFeatured thumbnail、line-clampで途中切れするhero copy、Top-3の重複相対時刻が重なり、headerと記事panelが詰まり、画像下に不要な余白があるように見えた。
- **根本原因**: responsive検証を`scrollWidth <= innerWidth`と個別componentの最大幅へ寄せ、実際の本文幅、mediaとcardの下端、copyのclipping、同じmetadataの重複、44px操作面を保った状態でのfirst-view密度を同じ画面契約として測っていなかった。
- **対策**: mobile Homeのgutterを16pxへ統一し、headerを1行固定、hero copyを短い完全文へ変更した。Featuredは画像とfallbackをcard高へstretchするmedia railにし、tickerは44px操作面を維持したまま余白を圧縮、Top-3は相対時刻をmetadataだけの所有にした。E2Eは320/375/390/621/720/768pxでoverflow、本文幅、header整列、media/card高、copy clipping、操作寸法、metadata重複を実寸検証する。
- **教訓**: mobile品質は横overflowの有無だけで判断しない。viewportに収まっていてもgutter、固定media枠、clamp、重複metadataの累積で判断密度は落ちる。page-levelの有効幅、親子の下端、visible copyの完全性、情報所有者、touch targetを同じviewport行列で測る。

### LL-318: mixed-content labelへ一括uppercaseを適用しない
- **事象**: Spotlightの選定根拠labelへ`text-transform: uppercase`を一括適用した結果、視覚labelだけでなく相対時刻の`23h ago`まで`23H AGO`へ変形していた。
- **根本原因**: 装飾用のuppercase領域と、表記を保持すべき動的metadataを同じtext nodeへ連結し、子要素単位のtransform契約を持たせていなかった。
- **対策**: 相対時刻を専用の`.featured-rationale-time`へ分離し、`text-transform:none`と通常のletter spacingを明示した。E2Eは可視JA側のcomputed styleと大文字`AGO`不在を検証する。
- **教訓**: uppercaseやletter spacingはcomponent全体へ無差別に適用せず、装飾labelだけを所有範囲にする。時刻、製品名、version、固有名詞など表記を保持すべき動的値は専用要素へ分離し、computed styleで検証する。

### LL-319: decision cardは同じ判断signalをmetadataと理由文へ重複表示しない
- **事象**: mobile HomeのTop-3 cardで、出典名と時刻のmetadataに加えて`公式・リリース/変更履歴・カテゴリ`の汎用理由行を全件表示し、同じ出典情報が二重に見えて縦幅とスクロール量を増やしていた。
- **根本原因**: rankingの説明可能性をcardごとの定型文で補おうとし、すでに順位、タイトル、出典、Top-3という配置文脈が所有している判断signalとの重複を整理していなかった。理由行を支える専用grid rowと固定min-heightも残り、copyだけを短くしても密度を下げにくい構造だった。
- **対策**: Top-3から汎用理由行と専用grid row、固定min-heightを削除し、順位、タイトル、出典disclosure、相対時刻、異常時だけの鮮度警告へ限定した。`390x844`でpanel高は約351pxから303pxへ縮まり、page横overflow 0、source trigger高45pxを維持した。E2Eは理由行0件、panel/card/metadataの高さ上限、source操作面、兄弟要素の非交差を検証する。
- **教訓**: decision surfaceでは1つのsignalに1つの表示所有者を決める。説明可能性は情報の反復ではなく、読者の判断を変える固有情報だけで補う。行を削除したらDOMだけでなくgrid track、min-height、gapも同時に除去し、情報量と実geometryの両方で削減効果を確認する。

### LL-320: page overflowがなくてもflex item内部のlabelはclipし得る
- **事象**: `1000px`のHeaderはpage全体の横overflowが0でも、言語切替がflex圧縮されて`EN`の末尾が見切れていた。
- **根本原因**: `.lang-toggle`が`overflow:hidden`を持ちながら既定の`flex-shrink:1`のままで、検索、shortcut、Menuと幅を競合した。pageの`scrollWidth`は増えないため、横overflow検査だけでは内部clipを検出できなかった。
- **対策**: 言語切替を`flex:0 0 auto`として操作面を保持し、shortcut labelは`721-980px`だけicon-onlyにした。`981-1100px`では検索幅とshortcut paddingを縮めてlabelを復元する。E2EはHeader全体の非overflowに加え、各言語buttonの実幅、labelの`scrollWidth <= clientWidth`、兄弟controlとの非交差を境界幅行列で検証する。
- **教訓**: flex Headerのresponsive品質はpage overflowだけで判定しない。言語切替、Menu、primary actionのようなatomic controlは縮ませず、省略可能なlabel側を先に縮退させる。一方、幅が回復した後もicon-onlyを引き延ばさず、識別に必要な文字labelを段階的に戻す。内部clipと認識性はcontrolと子labelの実寸、可視状態を別々に測る。

### LL-321: compact HeaderとTickerのsqueeze zoneは同じ境界まで検証する
- **事象**: Headerを`1100px`までcompact化しても、Tickerの2行表示は`960px`以下に限定されていたため、`1000px`ではcategory/tagと記事titleが横一列へ戻り、見出しが早く省略された。
- **根本原因**: 同じ中間幅で競合するHeaderとTickerが別のbreakpoint契約を持ち、`961-1100px`の実表示を回帰行列に含めていなかった。mobile用の外枠stackと、見出し内部のtag/title分離も1つのmedia queryへ結合していた。
- **対策**: tag/titleの2行stageをcompact Headerと同じ`1100px`まで適用し、外枠をlabel/controlsの下へstackする処理は`960px`以下だけに分離した。E2Eは`961/981/1000/1100px`でtag行がtitle行より上にあり、titleがstage全幅を使い、page overflowが無いことをDOM寸法で固定する。
- **教訓**: 同じsqueeze zoneにある隣接componentはresponsive境界を揃え、内部再配置と外枠再配置を別のcontractとして段階適用する。代表mobile幅だけでなく、旧breakpoint直後から新境界までを実ブラウザで検証する。

### LL-322: decision slotは同じ候補poolから選ぶだけでなく相互に重複排除する
- **事象**: HomeのSpotlightとTickerが同じ最新記事を同時に表示し、first-viewの2つの判断面が同じ情報を反復していた。
- **根本原因**: Top-3はSpotlightのentry IDとsourceを除外していたが、Tickerは同じ`primaryEntries`から独立選定し、Spotlightの選定結果を受け取っていなかった。
- **対策**: `TickerBar`へ除外entry IDを渡し、除外後に候補が残る最新のJST掲載日を基準日にする。E2EはSpotlight linkのhrefが全Ticker slideのhrefに含まれず、低活動時もTickerが最新掲載日へ戻ることを固定する。
- **教訓**: decision-criticalな複数slotが同じ候補poolを使う場合、各componentの内部rankingだけで多様性を期待しない。先に確定したslotのidentityを後続slotへ明示的に伝播し、除外によって当日が空になる場合も残る候補から基準日を再決定する。

### LL-323: Heroの密度はmobileの余白とdesktopの最大contentを別々に測る
- **事象**: mobile Heroは上下paddingが合計11pxしかなく詰まって見える一方、desktop Heroは本文より高い右側facts/orbitに合わせて約294pxまで伸び、過剰な余白に見えた。
- **根本原因**: Hero全体の高さだけを見てresponsive値を共有し、mobileでは2行説明と極小paddingの関係、desktopでは右側panelのmin-height、card padding、line-heightが全体高を支配する関係を分けて測っていなかった。さらに右railを最大620pxで固定したため、1280px前後では装飾とfacts側が主メッセージより広くなった。
- **対策**: mobileは短い1行説明へ切り替えて上下paddingを増やし、狭幅だけtitleを再拡大するoverrideを除去した。desktopは情報を削らず右panel幅、column比率、card padding、gap、line-height、orbit高を調整し、右railをgap込みでcopy以下の幅へ制約した。狭いdesktopではfactsを全幅で維持し、幅を消費する装飾orbitだけを非表示にした。E2Eは320/375/390pxで余白、説明行数、最初の記事位置を、1101/1239/1240/1280/1440pxでHero高、左右比率、装飾切替、column非重複、横overflowを実寸検証する。
- **教訓**: 同じHeroでもmobileの成功条件は操作面を保ったbreathing roomとfirst-decision位置、desktopの成功条件は主メッセージを圧迫しない情報railの密度である。viewportごとに高さと幅を支配する子要素を特定し、単一のpaddingやmax-heightで一括調整しない。判断情報と装飾を分離し、幅が不足する区間では判断情報を残して装飾だけを段階的に外す。

### LL-324: 高cardinalityの静的route削減はclean buildと決定論的な回収導線をセットにする
- **事象**: 3,099種類のtagを1件利用でも静的page化した結果、tag関連routeが約3,419件、`web/dist/t`が約236MBまで増えた。生成対象を減らした通常build後も、削除済みrouteのHTMLが既存`dist`へ残り、削減効果を正しく測れなかった。低頻度tagを一般検索へ送るだけでは、Pagefindの候補上限により対象記事を確実に回収できなかった。
- **根本原因**: 高cardinalityのfacet値と専用静的routeを1対1で対応させ、専用pageを持たない値の決定論的な検索契約を用意していなかった。Astro buildが旧出力を自動削除すると仮定し、stale artifactを含む件数と容量を計測していた。一般検索の近似順位と候補上限もexact tag intentの代替にしていた。
- **対策**: 2件以上の記事で使われる1,027 tagだけを静的page化し、低頻度tagは`q`と`tag`を持つ検索URLへ送る。記事detailへ反復可能なPagefind tag filter metadataを出し、明示tag intentではfilter-only検索を一般検索より優先してURL重複を除く。手入力開始時はtag intentを解除する。Web buildは最初に`dist`を削除し、clean buildで`web/dist/t`約115MB、全体約371MB、6,609 fileまで減ったことを確認した。
- **教訓**: tagやfacetの種類数が記事数に近づく場合、全値を静的route化しない。専用pageの閾値と、専用pageを持たない値から対象contentへ必ず戻れるexact retrievalを同じ情報設計として用意する。静的route削減の計測は生成先をcleanにしてから行い、一般検索の上位候補だけを決定論的な回収導線にしない。

### LL-325: exact facet検索はindex値とURL intentを同じkeyへ正規化する
- **事象**: 低頻度tagの共有URLで`q=Video&tag=Video`のように大文字小文字が変わると、Pagefindのtag filterが小文字のindex値に一致せず、一般検索へ静かにfallbackして対象記事を回収できなかった。
- **根本原因**: app内で生成するtag URLが小文字であることに依存し、Pagefind filter metadata、静的route key、URLの`tag` intentを共通のcanonical keyへ正規化していなかった。exact filterは文字列完全一致なので、一般検索のcase-insensitive挙動では代替できない。
- **対策**: `normalizeTagKey()`を追加し、tag count・静的route・link・Pagefind filter metadata・client-side intent比較の全境界で同じNFKC相当の検索正規化と小文字化を適用した。大文字へ変更した共有URLでもsingleton記事が先頭に戻り、手入力でintentが解除されるE2Eを追加した。
- **教訓**: facetのexact検索はin-app linkの表記だけを正規形と仮定しない。indexへ書く値、route key、共有URL、client filter値を同じhelperでcanonicalizeし、手編集・copy・Unicode表記差でも決定論的な回収契約を維持する。

### LL-326: compactなGrid panelは兄弟要素のstretchと状態selectorの詳細度まで測る
- **事象**: Daily Summaryの棒グラフを小型化しても、同じGrid rowにあるcategory panelが高いとchart panelまで約188pxへstretchした。reduced-motion指定も通常のchart state selectorより詳細度が低く、animationとtransformが残った。
- **根本原因**: chart内部のbar高さだけを制限し、Grid rowの高さを決める兄弟panelと既定stretchを寸法契約に含めていなかった。motionの通常状態と抑制状態も異なるselector詳細度で定義し、後勝ちだけで上書きできると仮定していた。
- **対策**: bar領域を64pxへ固定し、category概要を2列化してtrend barをrow高へ影響しないabsolute配置にした。reduced-motionは通常状態と同じ`data-chart-state`を含むselectorでanimation、opacity、transformを解除した。E2Eは1440x900、768x900、390x844で両panelの高さ、bar領域、列数、横overflowを測り、通常motionとreduced-motionのcomputed styleを別々に検証する。
- **教訓**: Grid内のpanelを小型化するときは対象panelだけでなく同じrowの全兄弟要素とstretch後の実寸を測る。状態属性を使うanimationでは通常、idle、reduced-motionのselector詳細度を揃え、reduced-motionを見た目ではなくcomputed `animation-name`、`transform`、`opacity`で固定する。

### LL-327: 非同期enrichmentの共有枠は実enqueue件数で再配分し、次回lookup対象を引き継ぐ
- **事象**: 要約Queueのbacklogがほぼ空でも本文Queueは10件/runへ固定され、保持対象の本文なし記事が約435件残っていた。さらにrun Nで生成した本文をrun N+1の通常選択窓が直ちに読まないため、生成済み本文がKVにあっても`data/bodies.json`への反映が遅れた。pending lookupと通常candidateへ同じ35件capを個別適用すると、1 runで最大70件のKV GETも発生し得た。
- **根本原因**: summaryとbodyが同じKV write予算を消費するのに固定capを別々に持ち、summaryの未使用枠をbodyへ渡していなかった。生成対象と反映対象もrunを跨ぐidentityを共有せず、round-robinの次の窓へ進んでいた。さらにpendingと通常candidateを別budgetとして扱い、結合後のlookup総数を制限していなかった。
- **対策**: 合計35件/runの共有enqueue上限を設け、実際にenqueueできたsummary件数を差し引いた残りだけをbodyへ割り当てる。body enqueue成功IDをhealthへ保存し、次回runでは通常candidateより先に一度lookupする。lookupはpendingを先に総上限へ充当し、残枠だけを通常candidateへ渡す。missは継続保持せず通常候補へ戻し、成功分だけを次回pendingとして記録する。
- **教訓**: 同じ外部quotaを使う複数enrichmentは固定capの合計でなく、優先pipelineの実消費量から残枠を動的に配分する。非同期生成と次回反映は同じidentityで接続し、成功、部分成功、missの各状態が枠を永久占有しない引き継ぎ契約を持たせる。優先集合と通常集合を結合するI/Oは各集合でなく結合後の総数を単一capで制限する。
- **追補 (2026-12-25, LL-506)**: 共有枠は件数ではなく費用で数える。要約1件を1、本文1件を6と数える (`bodyEnqueueAllowance`)。本文はClaudeを3回呼び、費用は要約1件の約5.3倍と見積もったためである。本文は1 runで最大5件になる。対話の修復に使えるのは、本文の枠の半分 (端数切り捨て) か、新しい本文を入れて余る枠の、多い方までとする。前回の修復でも対話が出来なかった記事は後に回す。修復の枠は2件まで減ることがあり、失敗し続ける2件が枠を占めると、ほかの修復が止まるためである。

### LL-328: enrichment telemetryはproducerからUIまで同じoptional contractで配線する
- **事象**: AI解説本文の生成枠を改善しても、旧heartbeatには本文Queueや共有枠のfieldが無く、Statusとfooterで0件と表示すると「backlogなし」と誤読される状態だった。producerは`bodyDrainEstimateHours`、Webは`bodyQueueDrainEstimateHours`を期待するfield driftもあり、Queueが`disabled`、`missing-binding`、`error`でもbacklog 0から処理待ちなしと表示できた。run停止中も保存済みETAを確定的に表示し、EntryCardだけが共通Queue helperを迂回して停止中にも解消目安を出していた。StatusのAI利用可否も最後にpublishされた観測値を現在状態のように表示していた。記事詳細もsidecar本文の有無だけでは、要約待ちとQueue投入済み本文を区別できなかった。
- **根本原因**: producer、heartbeat、Web型、metrics、Status、footer、EntryCard、記事詳細を別々に追加し、古いsnapshotとの互換性、Queue mode、run状態、観測時刻と状態provenanceをend-to-endの単一契約として定義していなかった。Node Publisher移行後もWeb telemetryの正本が`data/index.json.health`であることと、Free bridgeのKV writeが`og.v1`だけである責務境界が明文化されていなかった。
- **対策**: summary/bodyの実enqueue数、body backlog、merge数、pending ID、共有上限と残枠をartifact healthへ保存し、canonical fieldを`bodyQueueDrainEstimateHours`へ統一する。Webは旧`bodyDrainEstimateHours`を移行期間だけfallback読込する。Queue表示は全surfaceで共通helperを使い、modeをbacklogより優先し、`enabled`かつbacklog 0だけをclear、run `err`時のETAを収集再開待ちにする。StatusのAI可用性は`published-snapshot`と観測時刻を明示する。記事詳細は本文の`ready`/`queued`/`summary-only`と要約の`ready`/`pending`を別属性で示す。Node Publisherは`heartbeat.v1`をdeferred KV effectsから除外し、Free bridgeのwrite allowlistを広げない。
- **教訓**: 非同期処理の運用改善は生成器だけで完了しない。producer、永続telemetry、型、API、全表示surface、読者向け状態、テストを同じfield名とoptional semanticsで配線し、未観測を0、待機中を完了、停止中のsnapshotを将来時刻の約束や現在状態として表示しない。telemetryの正本、観測時刻、transport allowlistも同じcontractに含める。

### LL-329: fixed footerのcompact境界は実contentの収まりで決める
- **事象**: `900px`ではFooterが1行に収まる一方、`901px`だけcompact ruleから外れて約49pxへ2行化し、Top 3と固定Footerの8px安全距離が3-6px不足した。後にLinux CIではright railが戻る`1181px`でも同じ2行化が再発し、`1240px`では1行に収まった。記事詳細ではsummary-only noteがviewport下端へ来た時、desktopの固定Footerがnoteの大部分を覆った。
- **根本原因**: Footerのcompact境界を本文railの表示切替へ機械的に揃え、run detail、時刻、body Queue、build stackが実font metricsで1行へ収まる幅を独立に測っていなかった。またbodyのbottom paddingは文書末尾だけを守り、長文途中の要素がviewport下端を通過する際の固定Footerとの重なりを防げなかった。
- **対策**: Footerのcompact ruleを`721-1239px`へ広げ、run状態と時刻を1行で維持しつつ、詳細なbody Queueとbuild stackはStatus画面へ委ねる。`1240px`以上だけfull表示を戻す。desktopの記事詳細はFooterを通常flowへ戻し、mobileはFooter非表示と固定tabbarを維持する。境界行列の`900/901/980/981/1180/1181/1239/1240px`でFooter高、Top 3下端、安全距離、補助情報の表示、横overflowを実寸検証する。
- **教訓**: fixed header/footerが本文の利用可能領域を決める場合、compact境界は近接するlayout breakpointではなく、最も長い実contentがcross-platformで1行へ収まる最初の幅から決める。境界直後だけのsqueeze zoneはpage overflowが無くても縦方向の安全域を壊すため、前後幅で固定UI高と主要panel下端を同時に測る。長文detailでは末尾paddingだけで固定Footerとの非交差を保証せず、route単位で通常flowへ戻す選択肢を持つ。

### LL-330: Astro frontmatterの未宣言propertyはbuild成功だけでは検出できない
- **事象**: `EntryCard.astro`が`QueueDisplay`に存在しない`showEstimate`と`estimateHours`を参照し、active QueueでもETA分岐が常にfalseになる状態だった。root typecheck、Astro build、現在snapshotを使うE2Eは成功していた。
- **根本原因**: rootの`tsc --noEmit`はAstro frontmatterを型検査せず、`astro build`もこのproperty不一致を停止条件にしなかった。E2Eの実snapshotは`waiting-for-run`状態で、active分岐へ到達しなかった。共通helperが完成済みの`labelJa`/`labelEn`を返すのに、component側で別のETA契約を再実装していた。
- **対策**: EntryCardのactive表示を`QueueDisplay.labelJa`/`labelEn`へ直接接続し、未宣言property参照を削除した。source contract testでEntryCardが宣言済みlabelだけを使うことを固定し、active QueueのETA整形は`deriveQueueDisplay()`のunit testで実snapshotと独立して検証する。
- **教訓**: Astro componentがtyped view modelを消費する場合、build成功をproperty契約の証拠にしない。表示済み文字列を返す共通helperを単一情報源にし、実dataで現れないstateはunit fixtureとsource contractで固定する。独立reviewで見つかった未宣言fieldは、そのfieldを追加して局所実装を延命するより既存contractへconsumerを戻す。

### LL-331: cross-platformのfont metrics差には寸法閾値でなくlayoutの安全余白を持たせる
- **事象**: macOSでは全95件のE2Eが成功した一方、同じcommitとdataを使うLinux CIで`1240x900`のHeroが`265.48px`となり上限`260px`を超え、`1101x844`のFooterも`49.09px`へ2行化して上限`36px`を超えた。後続releaseでもmacOSの97件は成功したが、Linux CIだけ`1181x844`のFooterが再び`49.09px`となりretryでも失敗した。
- **根本原因**: Heroは3枚のfact cardを縦に積み、Footerは複数の可変長telemetryをflexで横並びにしていたため、OSと利用fontの文字メトリクス差が各行の高さと必要幅へ累積した。macOSの実寸が閾値に近いまま安全余白がなく、Footerのfull表示をright rail境界の`1181px`へ戻したことで、Linuxでは補助telemetryが再び折り返した。
- **対策**: E2Eの`260px`/`36px`閾値は緩めず、orbitが戻る`1240px`以上でfact cardのblock paddingを縮めた。Footerは補助的なbuild stackとbody Queue詳細を隠すcompact範囲を`1239px`まで延長し、Linuxで1行表示を確認済みの`1240px`からfull表示へ戻す。`1101/1180/1181/1239/1240px`を含む境界行列でHero高、Footer高、補助情報の表示、Top 3との安全距離を検証する。
- **教訓**: text-drivenなpanelの寸法は開発OSで閾値内に入るだけでは不十分である。縦stackと横flexには別OSのfont metrics差を吸収する余白を設け、CI差を理由に受け入れ閾値を緩めない。compact切替はviewportの名前ではなく、実コンテンツが単一行へ収まる境界の直前と直後を測って決める。

### LL-332: 静的siteの未知routeは404 fileとHTTP statusをbuilt previewで検証する
- **事象**: 未生成のarticle、category、tag URLが本番でHTTP 200のHome HTMLを返し、共有linkの誤りや保持対象外の記事を利用者が判別できないsoft-404になっていた。
- **根本原因**: 動的pageは`getStaticPaths()`の既知routeだけを生成していたが、Web buildには`404.html`が無かった。実際のCloudflare Pagesは未知routeにroot pageを返し、Homeの見た目と200 statusがroute不在を隠していた。
- **対策**: Astroの`404.astro`からnoindexの静的404 pageを生成し、JA/ENの説明とSearch、Archive、Homeの回復導線を設けた。article、category、tagの未知routeについて、built previewのresponse statusが404、Home hero不在、404 headingと回復link表示、mobile target寸法とoverflowをE2Eで固定した。
- **教訓**: 静的生成routeの一覧が正しくても、未生成routeを配信層がどう扱うかは別contractである。custom 404の存在だけで合格にせず、productionと同じbuilt artifactへのunknown URLでHTTP statusとresponse contentを同時に検証し、Homeへ成功形でfallbackさせない。

### LL-333: Pages buildがclone後に無出力で停止してもbuild cacheを単独原因と断定しない
- **事象**: soft-404のpreviewとproduction deploymentが、repository clone成功後にcache復元、Node install、build commandのログを一切出さず、約35分で`build exceeded the time limit and was terminated`になった。cache purge後のproduction retryは約6分で成功したが、次のpreviewと`build_caching=false`での同一commit retryもclone直後から停止した。同じcommitのGitHub Actions Web buildとE2Eは成功していた。
- **根本原因**: Pages APIのstageと`/deployments/{id}/history/logs`から、停止位置はclone完了後から最初のbuild container logまでと確認できた。cache無効化でも再現したためcache単独原因ではない。Cloudflare内部の停止理由はAPI logに明記されず、追加確認が必要である。先行production retryの成功はcache purgeとの相関であり、因果の証拠ではなかった。
- **対策**: deployment stageとbuild logを確認し、clone、cache、tool検出、install、build、deployのどこまで進んだかを比較する。code gateが成功しbuild command前の停止が複数deploymentで再現する場合、cache purgeと同一commit retryは切り分けに使えるが、cache無効化でも再現するかを確認してから原因を記録する。token値は表示せず、commit SHA、build config snapshot、全stage、公開URLを確認し、検証用に変えたproject設定は効果が無ければ元へ戻す。
- **教訓**: 1回の復旧操作と成功だけで根本原因を断定しない。Pages timeoutは製品codeとprovider build stageを分け、同一commit、異なるcache設定、GitHub CI、API logの反証を揃える。内部原因を観測できない場合は未確認と明記し、成功済みproductionをrollbackやDirect Uploadで上書きしない。

### LL-334: DOMRect同士の相対寸法は微小なsubpixel誤差を許容する
- **事象**: mobile Featuredのmedia railがcard高との差2px以内であることを検証するE2Eが、`card=180.2031555px`、`rail=178.203125px`となり、差が`2.0000305px`だったため初回とretryなし再実行で失敗した。画面上の差は設計許容値と同じ2pxで、横overflowや本文幅の回帰は無かった。
- **根本原因**: browserの`DOMRect`はlayout unitから浮動小数点へ変換され、親子要素でも末尾の丸めが一致しない。raw値を`rail >= card - 2`で比較すると、物理的には2px差でも数万分の1pxだけ境界を超えてfalse negativeになる。
- **対策**: 親子の高さ差を直接計算し、設計許容値2pxに`0.01px`のsubpixel epsilonだけを加えて検証する。touch targetなど物理的な下限はLL-255の安全余白を維持し、製品寸法の閾値自体は緩めない。
- **教訓**: 関連要素の相対geometryはraw `DOMRect`の完全な境界一致を要求せず、描画丸めより十分小さい明示epsilonを使う。一方、操作寸法やoverflowの実要件はepsilonで救済せず、CSS側に安全余白を持たせる。

### LL-335: abbreviated commit SHAを復元ポイントへ手動展開しない
- **事象**: `git commit`の成功出力に表示された8文字のSHAからfull SHAを推測して復元ポイントへ記録したところ、直後の`git rev-parse HEAD`で実際のfull SHAと不一致が判明した。
- **根本原因**: abbreviated SHAは先頭文字だけを保証し、残りのhash値は出力から復元できない。commit成功後の実refを取得せず、未観測のfull SHAを記録した。
- **対策**: commit直後に`git rev-parse HEAD`を実行し、その出力だけをplan、handoff、checkpoint、PR説明へ記録する。不一致を検出した場合はGit refを変更せず、session artifact側を実測値へ修正する。
- **教訓**: 復元ポイントのcommit identityは短縮表示や推測から作らない。Gitが保持するexact SHAを取得してから永続記録へ反映する。

### LL-336: GitHub-hosted runnerのshutdown signalをE2E assertion失敗と同一視しない
- **事象**: PR CIのE2E jobがPlaywrightのtest名やassertion failureを1件も出さず、開始約3分24秒後にexit code 143で終了した。job終端には`The runner has received a shutdown signal`が記録され、同じcommitのlocal pre-pushでは96件すべてがretryなしで成功していた。
- **根本原因**: GitHub-hosted runner serviceがshutdown signalを受け、Playwrightのstatic build中にprocessをSIGTERMで停止した。check summaryの`E2E tests failure`とexit codeだけでは、製品testの失敗とrunner infrastructureの終了を区別できなかった。
- **対策**: `gh run view <run> --job <job> --log-failed`だけで原因が不足する場合は、Actions logs archiveの該当job終端を確認し、assertion、webServer timeout、job timeout、runner shutdownを分ける。runner shutdownが明記され、同一SHAの製品gateが成功している場合だけfailed jobを再実行し、test assertion failureでは先に実装修正を行う。
- **教訓**: CIの赤状態を製品回帰と推測しない。process exit code、test runner出力、job終端messageを合わせて発生layerを確定し、原因を特定した再実行と根拠のないblind retryを区別する。

### LL-337: baseline JSONの存在確認とpayload検証をtruthinessで兼用しない
- **事象**: archive index baselineを`unknown`としてparseした後、truthyな場合だけassertionを通す実装がWorker typecheckで`unknown`を残した。加えて、fileが存在してもpayloadが`null`、`false`、`0`ならvalidationを通らず欠落扱いになるruntime経路があった。
- **根本原因**: fileの不在とJSON payloadのtruthinessを同じ`if (value)`で判定した。conditional block内のassertionは外側の変数を安全な型へ確定せず、falsyな不正JSONもfail-closedにならなかった。
- **対策**: file不在だけを先に判定し、fileが存在する場合はparse結果がfalsyでも必ず`assertArchiveIndexBaseline()`へ渡してからtyped valueを返す専用helperへ集約した。`null`、`false`、`0`を拒否する回帰testを追加した。
- **教訓**: repository baselineのvalidatorは「fileが無い」と「file内の値がfalsy」を分離する。存在するartifactは値のtruthinessに関係なくschema検証し、validationと型確定を同じhelperのreturn境界へ集約する。

### LL-338: operational stateの名称とseverityを別の軸として扱う
- **事象**: run状態を`late`と`failed`へ分けた際、`late`をWarningへ下げたため、6時間超のaggregate run停止をCriticalとするquality-audit契約が失敗した。
- **根本原因**: 状態を「明示的なsource failureではない」と分類することと、利用者・運用上のseverityを下げることを同一視した。shared run-health helperを使うStatusとauditのseverityが同時に変わった。
- **対策**: stateは`late`のまま保持し、toneは`err`へ戻した。これにより明示的な全source failureの`failed`とは区別しつつ、6時間超のrun停止はStatusとquality auditの双方でERR/Criticalを維持する。
- **教訓**: operational stateは原因・状態の分類、toneは対応優先度であり別の軸である。状態名を細分化してもseverity policyを暗黙に変更せず、共有helperを利用するUIと監査testを同時に確認する。

### LL-339: 親run依存の待機をQueue自身の障害として着色しない
- **事象**: Statusでpipeline runが停止すると、要約Queueと本文Queueも`waiting-for-run`へ変わり、runのERR表示に加えてQueue cardまでwarning色になった。共有生成枠の未観測値は`n/a`だけ、掲載アクティビティは評価可能sourceだけを分母にしていたため、同じ画面で警告の原因と数値の母集団を判別しにくかった。
- **根本原因**: Queue自身のmode/errorと、親runが再開するまで処理できない依存待機を同じtoneで表現した。未観測telemetryと0件、登録sourceと評価可能sourceも表示文言上で区別していなかった。
- **対策**: `waiting-for-run`は文言とmachine-readable stateを維持したままneutral toneへ分離し、runのseverityはrun cardだけが所有するようにした。未観測budgetは`記録なし`と公開snapshot由来の理由を表示し、掲載アクティビティは登録、評価可能、未収録の件数を同時に明示した。
- **教訓**: 運用画面では原因を所有するsurfaceだけを警告色にする。依存待機は障害と同じ状態名や色へ潰さず、未観測を0件として見せない。割合を表示する場合は登録全体、評価可能集合、除外集合を可視文言とdata属性の両方で同じcontractへ揃える。

### LL-340: fixedなdisclosure contentはclosed状態をauthor CSSで明示する
- **事象**: Source disclosureのpanelは`<details>`を閉じても、fixed配置とauthorのdisplay指定により画面上へ残る経路があった。
- **根本原因**: native disclosureの閉状態だけへ非表示を委ね、子panelのauthor CSSがbrowser既定の非表示contractを上書きし得ることを検証していなかった。
- **対策**: `.source-disclosure:not([open]) > .source-disclosure-panel`を明示的に`display:none`へし、closed、open、close、reopen、Enter、Space、click、mobileの全状態を実ブラウザで検証した。
- **教訓**: native disclosureやpopoverの子をfixed配置する場合、APIや属性の状態だけでなく実描画を確認する。author displayを持つcontentは閉状態の非表示規則も同じcomponentで所有する。

### LL-341: async検索のcontainer表示を結果準備完了とみなさない
- **事象**: `/search?q=Copilot`のE2Eで結果containerがvisibleになった直後にhitを取得すると、内部は`Searching for Copilot...`のままで0件となり、slash有無の結果比較が失敗した。
- **根本原因**: overlayと結果containerの表示をPagefindの非同期検索完了と同一視し、結果itemの出現を待っていなかった。
- **対策**: query復元、guide非表示、container表示を確認した後、`.search-hit`が1件以上になるまで待ってから両routeのhrefを比較するようにした。
- **教訓**: async UIのE2Eは外枠の可視性ではなく、利用者が判断するready stateを待つ。loading copy、result item、empty stateのいずれで完了を表すかをcomponent contractに合わせる。

### LL-342: shared Sidebarの幅変更はright rail有無の両variantへ対称適用する
- **事象**: 901〜1100pxで通常layoutとright rail付きlayoutが別々のSidebar幅を持ち、同じカテゴリ名でもpageによって詰まり方が変わり得た。
- **根本原因**: responsive gridのmedia queryがlayout variantごとに分かれているのに、一方の列幅だけを調整すればshared Sidebar全体へ効くとみなしていた。
- **対策**: 両variantを`clamp(228px, 24vw, 236px)`へ統一し、`/categories/`と`/c/copilot/`を1000px、981pxで測定した。全カテゴリ名の非clip、main幅、横overflowを同時に固定した。
- **教訓**: shared componentのgeometryを直すときはcomponent sourceだけでなく、全layout ownerとmedia queryを検索する。right rail有無など同じcomponentを載せるvariantを境界幅で対称検証する。

### LL-343: current-day UIは低活動時の最新候補fallbackを持つ
- **事象**: local dataのJST当日と前日にTimeline候補が0件だったため、より古い記事が存在してもTicker全体が描画されず、Tickerの操作・寸法を検証する5件のE2Eが連鎖して失敗した。Ticker復帰後も、別の母集団を持つDaily Summaryと同じday scopeを要求するE2Eが失敗した。
- **根本原因**: Tickerの基準日を当日、なければ前日の2日間だけに固定し、Featured除外後に候補が残るかや、低活動・古いsnapshotでの最新掲載日を考慮していなかった。テストも現在corpusにTicker候補があることへ依存し、Daily Summaryのdecision boardとTickerの基準日を同一視していた。
- **対策**: 除外後の候補をJST日付でまとめ、未来日を除く最新掲載日を選ぶ`selectTickerDayEntries()`へ日付契約を集約した。当日、当日がFeaturedだけ、当日・前日なし、完全空のfixtureをunit testで固定した。E2EはDaily SummaryとTickerそれぞれのday scopeとlabelの整合を独立に検証する。
- **教訓**: current-dayを優先するUIでも、低活動時にsurface全体を消すか最新候補へ戻るかを明示する。実corpusの時刻分布に依存するE2Eだけで選定契約を守らず、純粋helperとdeterministic fixtureで日付fallbackと除外順序を検証する。隣接surfaceでも候補母集団や除外条件が異なる場合はscopeを無理に一致させず、各surface内の状態と表示labelを同じcontractから検証する。

### LL-344: 全体Queueの稼働を個別記事の投入済み状態として表示しない
- **事象**: 要約Queue全体のbacklogが1件以上あると、実際にそのrunでenqueueされたかに関係なく、全ての要約待ちカードが`AI summary queued`と表示されていた。
- **根本原因**: artifactが持つaggregateなQueue mode、backlog、ETAを個別記事の状態へ流用した。実enqueueはrunごとの上限とcooldownを持つが、Web artifactには個別entryのenqueue IDが無いため、特定記事の投入済み状態を証明できなかった。
- **対策**: 個別カードは`AI要約 準備待ち`とし、補助文は`全体の要約処理は稼働中`へ分離した。個別ETAと投入済みの断定を除き、全体の進行状況はStatusへのlinkで確認する契約をsource testとE2Eへ固定した。
- **教訓**: aggregate telemetryは個別resourceの状態を証明しない。個別に`queued`や完了時刻を表示するにはentry IDを持つprovenanceが必要であり、無い場合は個別のpending状態と全体pipeline状態を別の文言とsurfaceで示す。

### LL-345: telemetry未記録をエラー0件として正常化しない
- **事象**: `data/index.json`にWorker healthが無い場合、Statusの直近batch収集エラーが0件となり、確認対象の全sourceが成功したと表示されていた。
- **根本原因**: nullableな`WORKER_HEALTH`から`wh?.sourcesFailed.length ?? 0`で件数を導出し、観測不能と観測済み0件を同じ値へ潰した。ページ内のrun状態は未記録を識別していたが、収集エラーcardだけが別契約だった。
- **対策**: 収集エラー件数を`number | null`で保持し、未記録では`n/a`、`記録なし`、`data-collection-telemetry-state="unavailable"`を表示する。観測済み0件だけを成功として扱い、source contractとE2Eで両状態を分けた。
- **教訓**: operational telemetryでは未観測、0件、1件以上を別状態として扱う。nullish defaultで未観測を0へ変換せず、同じページのrun、Queue、個別metricが同じavailability contractを共有する。

### LL-346: lane分離の件数は移動結果でなく到達先を示す
- **事象**: Timeline見出しの`80 arXiv moved`は、arXivが別レーンへ分離されていることを意図していたが、移動先へのlinkがなく、削除や掲載解除の件数にも読めた。
- **根本原因**: 内部のデータ分離操作を`moved`という処理語で表し、読者が次に進める専用ページの名称とURLを同じ表示単位へ接続していなかった。
- **対策**: Homeとページ送り画面の表記を、arXiv専用ページで読めることを示すlinkへ置き換えた。JA/ENの説明、リンク先、旧表記の不在をE2Eで固定した。
- **教訓**: laneやカテゴリの分離を示す件数は、内部処理の動詞でなく読者向けの到達先を表示する。別ページがsource of truthなら、件数、説明、navigationを同じ意味単位へまとめる。

### LL-347: SSRのfilter初期件数は実際のdefault branchから導出する
- **事象**: Statusの掲載activity filterは、掲載少なめsourceが1件以上なら`limited`、0件なら`all`を初期選択するが、表示件数だけを常にlimited件数から描画していた。全sourceが最近掲載済みの正常状態では、全行が見える一方で`0 / N ソースを表示`と表示し得た。
- **根本原因**: rowの`hidden`、filterの`aria-pressed`、表示件数が同じ`defaultSourceFilter`から導出されず、client側の`apply()`も初回描画では実行されなかった。現行dataはlimited sourceを含むためE2Eで分岐が覆われていた。
- **対策**: `initialVisibleSourceCount`をdefault filterと同じ分岐から算出し、JA/ENのSSR表示へ共有した。実corpusに依存しないsource contract testで、all branchと2つの表示箇所が同じ値を使うことを固定した。
- **教訓**: SSRとclient filterが共存する一覧では、初期選択、row visibility、件数、ARIAを同じdefault stateから導出する。現在corpusが片方の分岐しか持たない場合は、source contractまたはpure fixtureで未出現分岐を別途固定する。

### LL-348: 高cardinalityなAstro buildではroute単位logをCIへ流し続けない
- **事象**: 6,609 fileを生成するmain CIのWeb buildが、Astroの静的route logを約245KB出力した途中で停止した。再実行ではActionsの受信時刻が`22:26`なのにAstro内部時刻が`22:12`のroute行が現れ、14分以上log transportが進まないままstepがcancelされた。route logを完全silent化した次のrunも、今度はbuild開始から約10分間出力がなくcancelされた。typecheck、unit、同commitのlocal buildは成功していた。
- **根本原因**: build成果物の検証に不要なroute単位の詳細logを数千行流す経路と、長時間buildで全く出力しない経路の両極端を作っていた。前者はlog I/O、後者はrunner/providerの無出力監視に弱い。GitHub側の最終cancel理由は明記されていないため、provider停止との比率は断定しない。
- **対策**: Astro本体は`--silent`でroute logを抑制し、Node wrapperが30秒ごとに1行だけASCII heartbeatを出す。終了code/signalをfail-closedで伝播し、Pagefindは従来どおりindex結果を出力する。production build、CI、pre-push、Playwright webServerは同じwrapperを共有し、config testでsilent spawn、heartbeat、timer cleanup、Pagefind継続を固定する。
- **教訓**: 高cardinalityな静的siteではbuildの成功判定に必要なsummaryと低頻度heartbeatだけをCIへ出し、routeごとの生成logも完全な無出力も避ける。timeoutを延長する前に、CPU、file数、log量、最終出力時刻を分けて測り、生成物と検索indexのcontractを維持したままI/Oをboundedにする。

### LL-349: E2Eの数値contractはtemplate由来の前後空白を意味差として扱わない
- **事象**: Publisherが新しい共有生成枠telemetryを記録したsnapshotで、Statusの値は`35/35`と正しく表示されたが、E2Eは`strong`のtextを前後空白なしの`^\d+/\d+$`へ固定していたため`" 35/35 "`を拒否した。通常のlocal snapshotはtelemetry未記録branchだったため、この分岐を通らなかった。
- **根本原因**: HTML templateの改行・indent由来空白と、利用者が読む数値ratioの意味を同一視した。生成dataにより初めて現れるoptional branchをcurrent corpusだけのlocal E2Eで完全に覆えると仮定していた。
- **対策**: ratioの形式と全体一致は維持しつつ、前後のHTML空白だけを`\s*`で許容する。Publisher生成snapshotのrecorded branchで同じE2Eを通し、未記録branchの`Not recorded`契約も維持する。
- **教訓**: E2Eでtextの意味を検証するときは、内部空白や数値形式は厳密に守り、template formattingだけが作る前後空白を製品回帰にしない。optional telemetryは未記録と記録済みの両状態を別contractとして扱い、Publisher生成後の実snapshotでも検証する。

### LL-350: vendored skillはcanonical parityとrepository外参照を分けて検証する
- **事象**: Hallmarkのcanonical skill 106 filesをproject-scoped skillへvendoringすると、Markdown local links 274件のうち261件はcanonical folder内で解決したが、13件はupstream repositoryの`site/`または`docs/`を参照していた。demo siteを追加すると依頼scopeを超え、linkを書き換えるとcanonical parityを失う状態だった。さらにupstreamの`component-cookbook.md`は末尾空行を持ち、新規追加時の`git diff --check`が1件を警告した。
- **根本原因**: upstream skillはmonorepo内で利用される前提の例示linkを含み、配布対象のcanonical folderとupstream repository全体のreference scopeが一致していなかった。
- **対策**: `SKILL.md`と`references/**`はSHA-256でbyte parityを検証し、folder内参照の欠落だけをfail-closedにした。repository外の例示linkと既存末尾空行はcanonical textのまま保持し、件数、非vendoring方針、diff-check除外範囲を`UPSTREAM.md`へ記録した。licenseと更新手順もcanonical filesから分離した。
- **教訓**: 外部skillのvendoringでは「配布対象の完全性」と「upstream monorepo全体のlink解決」を同一視しない。canonical filesは改変せずhash parityを守り、内部参照欠落は失敗、意図的なrepository外参照はprovenance文書で可視化する。demoや依存をlink解決だけのために追加しない。

### LL-351: 後段rankingは必要な候補母集団を確保してから早期終了する
- **事象**: HomeのTickerには当日公開のCopilot記事が4件あったが、`Copilot`検索の上位は3日以上前の記事だった。Pagefindのraw候補を実測すると当日記事はindex 56-59に存在したが、検索clientは先頭batchでexact articleが12件集まると候補hydrationを終了していた。
- **根本原因**: authority、importance、鮮度の後段sortはhydration済み候補にしか適用できないのに、終了条件をexact件数だけで決めてPagefindの近似順位を候補母集団として固定していた。後段rankingが正しくても、新しいexact hitを読む前に終了すると鮮度signalを比較できない。さらに各候補の1.2秒timeoutが高負荷時に異なるcandidateを落とし、`/search?q=`と`/search/?q=`で上位10件が揺れた。
- **対策**: 30件batchと90候補のminimum windowを維持し、一般検索の全体deadlineを9秒、候補hydrationの個別上限を2.5秒へ広げた。E2Eは先頭12件の古いexact hit、途中77件の近似候補、index 89の新しいexact hit、window外2件を用意し、新しい候補が後段sortで先頭になりwindow外をhydrateしないことと、slash有無で結果集合が一致することを固定した。
- **教訓**: approximate search engineの結果へ独自rankingを重ねる場合、表示件数と候補走査件数を分離する。早期終了は「十分な表示件数」だけでなく、ranking signalを比較できる最小候補windowと、通常負荷差で同じ候補をhydrateできる個別deadlineを満たしてから行う。実corpusのraw候補位置、deterministic fixture、同queryのroute表記差で結果集合を検証する。

### LL-352: 手動enrichment修復はPublisher最終化へ共有しないと再び蓄積する
- **事象**: 日次監査で`titleEn`欠落が180/1,772件を超え、最新snapshotでは184件中180件を既存`titleen:fill`で安全に補完できた。CLIは以前から存在したが、毎回のNode Publisherは同じ補完を実行していなかった。
- **根本原因**: `summaryEn`生成後の手動migrationと、継続してartifactを作るPublisherの最終化契約が分離していた。手動apply後も新しい日本語community entryが増えるたびに`titleEn`欠落が再蓄積した。
- **対策**: `harness/pipeline/title-en.ts`へsentence-awareな導出とlegacy補正を集約し、手動CLIとPublisherが同じhelperを使うようにした。pending、contaminated、source title echo、導出後にsummaryをbare title echo化する1文要約は補完対象から除外する。
- **教訓**: 繰り返し生成されるartifactの品質修復を手動CLIだけへ置かない。安全なpure変換は生成器の最終artifact境界へ組み込み、CLI、Publisher、品質判定、回帰testを同じcontractへ揃える。

### LL-353: Publisher E2Eは直前の検証済みstatic buildを再利用する
- **事象**: scheduled Publisher は`npm run build:web`を完了した後、`npm run test:e2e`のPlaywright webServerでも同じbuildを再実行していた。生成snapshotでは2回目のbuildが300秒を超えてtest開始前にtimeoutし、別runではrunner shutdownを受け、PublisherとWorker Healthが連続failureになった。
- **根本原因**: 通常E2Eの自己完結用`build && preview`契約を、すでに同じworkspaceでproduction buildを検証済みのPublisherにも一律適用した。Publisherはstatic generationとPagefindを2回支払い、job時間とrunner中断リスクを増幅していた。
- **対策**: Playwright webServer commandをpure helperへ分け、通常は従来どおりbuild後にpreviewする。PublisherのVerify stepだけ`PLAYWRIGHT_REUSE_BUILD=1`を設定し、直前の`npm run build:web`が生成した`web/dist`をpreviewしてE2Eを実行する。unit testでdefault/reuse両経路とworkflow配線を固定する。
- **教訓**: 同じjobでproduction artifactを明示的にbuild済みなら、そのartifactを検証するE2Eで再buildしない。通常の自己完結testとartifact検証testを環境契約で分離し、再利用する場合はbuildとpreviewが同一workspace・同一snapshotであることを保証する。

### LL-354: 分離CI job間は検証済みWeb build artifactを明示的に引き渡す
- **事象**: Publisherの二重buildを解消した後も、PR CIのunit jobがWeb buildを成功させた直後、別E2E jobのPlaywright webServerが同じstatic buildを再実行し、300秒timeoutでtest開始前に失敗した。
- **根本原因**: `needs: unit`はjob順序だけを保証し、filesystem artifactは共有しない。unit jobの`web/dist`を引き渡さないまま、E2E jobを自己完結させるため同じbuildを再実行していた。
- **対策**: unit jobで検証済み`web/dist`をrun ID固有名のartifactとして7日間保存し、E2E jobで同じpathへ復元して`PLAYWRIGHT_REUSE_BUILD=1`でpreviewする。full rerunでは`overwrite: true`で更新し、failed E2E jobだけのrerunでは前attemptのartifactを再利用する。通常のローカルE2Eは従来どおり自己buildする。
- **教訓**: CI jobを分けたまま同じ生成物を検証する場合、依存関係だけでなくartifact transferを明示する。failed jobだけのrerunでは`run_attempt`が増えても成功済みproducer jobは再実行されないため、artifact名をattempt単位にしない。run IDで安定させ、full rerunのimmutable artifact衝突は明示overwriteで処理する。

### LL-355: highlight surface は item ranking だけでなく source と platform の集中上限を持つ
- **事象**: 4 persona監査でDev LeadとTech PMがTickerの同一stream集中を独立に報告した。最新dataを実測すると旧選定20件中、Qiitaが10件、GitHub上のCline releaseが7件を占め、同じ配信platformの連続表示で公式・報道・別community sourceの比較が難しかった。
- **根本原因**: Tickerは要約状態、重要度、配信形式、公開時刻で全候補をsortして先頭を切り出すだけで、同一sourceや同一hostnameの占有上限を持っていなかった。高頻度feedは正しいscoreでもhighlight枠を量で独占できた。
- **対策**: `selectTickerItems()`へ要約済み、重要度、source authority、配信形式、公開時刻のrankと、source・hostnameごとの最大2件を集約した。完全一覧はTimelineに維持し、Tickerだけを比較用highlightに限定する。実dataで旧20件から7件へ整理し、各platform最大2件であることをunit testとE2EのDOM属性で固定した。
- **教訓**: Featured、Ticker、Top listのようなdecision surfaceは、個別itemのscoreが正しくても高頻度streamに独占される。rankとdiversity quotaを別の契約として持ち、source IDだけでなく配信platformも実分布で測る。全件一覧とhighlight枠の責務を分け、枠を埋めるために低品質な重複候補を戻さない。

### LL-356: 複数processや全artifact走査を行うtestはfull suite基準の個別timeoutを持つ
- **事象**: `fill-title-en`のCLI安全testは単独実行では2.85秒で成功したが、全622件のVitest suiteでは5.39秒と6.14秒になり、既定5秒timeoutで2回連続失敗した。後の668件suiteでは15.67秒まで伸び、registry filterをlive/archive全件へ再適用するdata schema testも5.27秒で既定5秒を僅かに超えた。製品処理やassertionの失敗はなかった。最初のtimeout修正ではcontextの弱いpatchにより、定数が`spawnSync`の無効な第4引数、`Array.map`の`thisArg`、fixture helperの余分な引数へ入り、test自体はextra argumentを無視して成功した。
- **根本原因**: child processを複数起動するtestや全artifactを走査するintegration寄りtestへ通常のpure unit testと同じ予算を適用し、full suiteの並列transform/import負荷を考慮していなかった。単独実行の成功だけでは全suite時のprocess起動・全量走査の遅延を再現できなかった。
- **対策**: global test timeoutは変更せず、5 processの終了とdata hash不変を検証するCLI安全testだけ30秒、live/archive全件のfilter/category parity testだけ15秒へ広げた。CLI testはVitestの`it(..., timeout)`と`spawnSync` options内の`timeout`を両方設定し、fail-closedのexit code、mutation不在、全entry検査のassertionを維持する。timeout定数の全参照を検索し、test callbackとspawn options以外へ渡っていないことを確認する。
- **教訓**: subprocessや全artifact走査を行うintegration寄りtestは、単独時間でなくfull suite中の実測時間に余裕を持つ個別budgetを設定する。global timeoutを緩めてpure unitのhang検知を弱めず、再現したtestだけを明示的に調整する。JavaScriptが余分な引数を黙って無視するAPIではtest PASSだけで配線を証明できないため、定数のcallsiteを全量検索して実APIのparameter位置を確認する。

### LL-357: 静的pageのviewport行列は幅ごとに再navigationしない
- **事象**: 全100件E2EでTop 3の29幅行列とlane pageの2 route×9幅行列が、assertionへ到達する前に30秒timeoutした。どちらも幅ごとに同じ静的URLへ`page.goto()`し直し、retryでも同じ箇所で停止した。後の110件E2Eでは、8 routeのPageHeroをdesktop/mobileごとに再navigationする1 testも30秒へ達した。
- **根本原因**: CSS responsive geometryの検証にdocument再取得は不要なのに、各viewportでHTML、script、画像を再loadしていた。単独実行では収まっても、全suite後半のbrowser負荷でnavigation累積時間がtest budgetを消費した。複数routeを1 testへ詰めると、routeごとに必要なnavigationも同じ30秒budgetへ累積した。
- **対策**: routeごとに1回だけpageを開き、境界行列は`setViewportSize()`と2 frameのreflow待機で測るようにした。Top 3はdesktop stress textを幅ごとに設定・復元し、mobileへ入る時だけdocumentを再取得して従来の非stress状態を維持する。PageHeroはtop-levelとdeep routeを別testへ分け、各routeのmobile確認は同一documentのreflowで行う。timeoutやretry回数は増やさない。
- **教訓**: 静的SSR/SSG pageのresponsive E2Eは、DOMやserver outputがviewportで変わらない限り、1 navigationと複数reflowで検証する。状態を初期化する必要がある境界だけ再loadし、page fetch回数をviewport数へ比例させない。複数routeの検証は意味のあるpage family単位へ分け、1 testのnavigation数もboundedにする。full suiteのtimeoutを受入値の緩和で隠さず、検証対象とbrowser I/Oを分離する。

### LL-358: E2Eの状態contractは関連styleとdeadline開始点を製品処理へ限定する
- **事象**: full E2Eでreduced-motionの3つのCSS assertionが個別waitを重ね、最後の`transform`取得がtest timeoutへ達した。別のreaction deadline testは、ready済みbuttonのPlaywright actionability待ちをserver reconciliation時間へ含め、toast待機前にtest budgetを消費した。両testは単独では10.1秒で成功した。
- **根本原因**: 同一frameで決まるcomputed styleを複数のlocator waitとして読み、操作前のbrowser automation待機と操作後の製品deadlineを同じ時計で測っていた。full suite負荷ではtest harnessの待機が製品状態の失敗に見えた。
- **対策**: reduced-motionはanimation、transform、opacityを1回の`getComputedStyle()` snapshotでpollする。reaction deadlineはcontrol readyと実際のPlaywright clickを先に完了し、event dispatch後からtoastと5秒reconciliation contractだけを測る。programmatic `.click()`はinertやtrusted interactionを迂回し得るため代替にしない。
- **教訓**: 1つのstate transitionから決まる複数styleは別々のlocator waitへ分解せず、同一DOM snapshotで検証する。async operationのdeadlineはuser event dispatch後を起点とし、Playwright自身のactionability待ちを製品処理時間へ混ぜない。interaction可否とstate-machine期限は責務の異なるtestへ分ける。

### LL-359: 無関係なE2E timeoutが移動するときはhost負荷と対象testを分離する
- **事象**: local全100件E2Eで、1回目はviewport行列2件、次はDaily Summaryとreaction deadline、再実行ではSidebar、Spotlight、Archive、reaction hydrationという無関係なtestが30秒timeoutした。最後のrunは96件PASSで17.1分かかった一方、失敗した4件だけの再実行は7秒で全PASSした。発生時のmacOSはload average 28.74で、Storage Management、Microsoft Defender scan、ゲームprocessがCPUを継続使用していた。
- **根本原因**: 製品assertionの共通失敗ではなく、外部processによるhost resource saturationでpage load、locator read、browser script hydrationがランダムにtest timeoutへ達していた。失敗箇所がrunごとに移動し、同じartifactの対象testが即時成功することが反証になった。
- **対策**: 固有の累積I/Oを持つtestはLL-357/358で最適化したが、無関係なtestのdefault timeoutや受入閾値は緩めない。失敗対象をretryなしで単独実行し、host loadと高CPU processを実測して製品回帰と分離する。最終release判定は同一SHAのclean GitHub runnerでdefault timeoutの全suiteを通す。
- **教訓**: browser suiteのtimeoutを見たら、test名が同じか、assertionまで到達したか、失敗箇所が移動するか、対象testが単独再現するか、host負荷が高いかを順に確認する。外部負荷を理由にproduct testの閾値を広げず、局所test成功とclean CIの両方で完了を判定する。

### LL-360: pre-pushも直前の検証済みWeb buildをE2Eへ再利用する
- **事象**: PublisherとPR CIの二重buildを解消した後も、pre-push hookは`npm run build:web`を成功させた直後に通常の`npm run test:e2e`を実行し、Playwright webServerが同じstatic siteを再buildしていた。
- **根本原因**: LL-353/354のartifact再利用をcloud workflowだけへ適用し、同じprocess filesystemを共有するlocal hookへ横展開していなかった。高cardinality buildをpushごとに2回行い、時間とhost負荷を増幅していた。
- **対策**: pre-pushでWeb buildが実行・成功した場合だけ`PLAYWRIGHT_REUSE_BUILD=1`をE2Eへ渡す。`SKIP_WEB_BUILD=1`の場合は既存distを信頼せず、従来どおりPlaywrightが自己buildする。source contract testで両分岐を固定する。
- **教訓**: 同じcheckoutでproduction buildとE2Eを逐次実行する全経路を検索し、Publisher、CI、local hookのartifact ownershipを対称にする。build skipとbuild successを同じreuse branchへ入れず、検証済みartifactが存在する場合だけ再利用する。

### LL-361: optional rail の有無で同じpage familyの主カラム幅を変えない
- **事象**: `1280x900`でCategoriesのmainは724px、カテゴリ詳細・About・Archiveは996pxだった。Categoriesはright railを持たずbaseの3列gridに空trackを残し、カテゴリ詳細はright railがDOMにあるため中間幅ruleが2列化していた。左railもCategoriesだけx=24、他ページはx=16へずれた。
- **根本原因**: responsive layoutをpage familyではなく`:has(aside.right)`のDOM構造だけで分岐し、right rail不在とright rail非表示が別のgrid/padding契約になっていた。Header、breadcrumb、Hero、Ticker、layout、Footerも24px/28px/1280px/1680pxの個別上限を持っていた。
- **対策**: `--page-gutter`を共有し、Header、breadcrumb、banner、PageHero、Ticker、stats、layout、Footerを同じcanvasへ接続した。Categoriesは901-1359pxでカテゴリ詳細と同じ2列exploration familyへ固定し、390/768/1180/1181/1280/1440のmain/rail/content座標をE2Eで比較する。
- **教訓**: 同一製品のpage幅は「railがDOMにあるか」ではなく、timeline/operational、exploration/content、laneなど明示的なpage familyで決める。optional railが消えるbreakpointでは、兄弟ページのmain幅とgutterをDOMRectで比較し、空grid trackや8pxの横ずれをpage overflowだけで見逃さない。

### LL-362: dashboard metric は値と同時に母集団・期間・分母を表示する
- **事象**: 4 persona監査で、`Active cats 13`、`Avg/day 5.7`、`収集エラー 0`、`共有生成枠 22/35`、Archiveの`peak 6%`などが、何の集合・期間・分母を示すか分からないと重複報告された。Archive/Aboutでは同じ値を`Archived`/`All time`や`All time`/`Archive`として隣接表示していた。
- **根本原因**: compactなKPI cardへ短いlabelと値だけを置き、計算helperが知るscopeをUI contractへ伝播していなかった。右railのTop source/tagも先頭160/200件のsample rankingであることをcomponentごとに表示していなかった。
- **対策**: `PageHeroMetric`へ`scope`とJA/EN detailを追加し、全metric consumerで可視説明とmachine-readable scopeを共有する。重複KPIはlive index、archive months、top category/sourceなど別指標へ置換し、Archiveの比率を`% of peak`、補助rankingを`entries in this month/first N entries`と明示する。Archive tierはretention contractに合わせ、warmを個別記事URL保持、coldを月次Archive内のみと説明する。
- **教訓**: dashboardの数値は非空・正しいだけでは不十分である。label、value、population、time window、denominator、snapshot provenanceを1つの意味単位として設計し、同じ値を別名で複数surfaceへ出さない。compactさを守る場合も短いdetailと`data-metric-scope`を共通componentで提供する。

### LL-363: PlaywrightのboundingBoxはDOMRectと同じpropertyを持たない
- **事象**: tablet Search overlayのE2Eで`locator.boundingBox()`の返値へ`left` / `right`を参照し、実UIは表示・focus済みなのに`undefined`を数値比較してtestが停止した。
- **根本原因**: browser内の`getBoundingClientRect()`が返す`left` / `right`と、Playwrightの`boundingBox()`が返す`x` / `y` / `width` / `height`を同じshapeとして扱った。
- **対策**: 左端は`box.x`、右端は`box.x + box.width`で検証し、tablet Search overlayのviewport内配置、inputとclose buttonの44px操作寸法を同じE2Eへ固定した。
- **教訓**: browser evaluation内のDOMRectとPlaywright APIのBoundingBoxを混同しない。geometry helperは返却shapeを明示し、存在しないpropertyをoptional defaultや型assertionで0へ偽装せず、x/y/width/heightから必要な端点を導出する。

### LL-364: visualization用の最小値を事実値のlabelへ流用しない
- **事象**: Archive月カードの棒を見える幅に保つ`barWidth >= 6`を、そのまま`6% of peak`という事実値として表示し、実際はpeakの1%未満の月を6%と誤表示していた。
- **根本原因**: 視認性を守る描画値と、利用者が比較・共有する集計値を同じpropertyで表現していた。
- **対策**: 正確な`peakPercent`と`peakShareLabel`を描画用`barWidth`から分離し、1%未満は`<1% of peak`、棒だけは6%の最小幅を維持する。E2Eは`data-peak-percent`と`data-visual-bar-width`を別々に検証する。
- **教訓**: chartのmin-width、clamp、対数scale、視認性floorはpresentation contractでありdata contractではない。表示label、tooltip、accessible nameは元の集計値から導出し、描画補正値を事実として出さない。

### LL-365: localized表示文字列をE2Eの数値source of truthにしない
- **事象**: Statusの掲載数を`掲載 6件 / 6 live entries`へ明確化した後、E2Eが`innerText`を`Number()`へ渡して`NaN`になった。後段の`count > 0`が常にfalseとなり、長期非掲載rowの意味検証が実質的に無効化された。時刻selectorも最初の入れ子spanを拾っていた。
- **根本原因**: 読者向けの多言語copyと、テストが必要とする数値・状態を同じDOM textから復元しようとした。
- **対策**: rowへ`data-live-entry-count`、時刻へ`.source-latest-age`を付け、E2Eはmachine-readable値と専用semantic nodeを参照する。
- **教訓**: localization、単位、badgeを含む表示文字列は機械判定の入力にしない。数値、enum、timestampは`data-*`、`datetime`、専用classなど安定したcontractで公開し、E2Eのfilter条件が`NaN`や空文字で静かに無効化されないことを確認する。

### LL-366: shared componentの品質fieldをoptionalにすると未適用routeが残る
- **事象**: Categories、Status、Archive、KnowledgeのPageHero指標へ母集団・期間を追加しても、arXiv、Glossary、Timeline・カテゴリ・タグのページ送りでは`detail` / `scope`が空のまま残った。arXivの`Showing`は初期値がtotalと重複し、filter後もSSR値80のまま変わらなかった。
- **根本原因**: `PageHeroMetric`の品質fieldをoptionalにしたため、更新したpageだけが新contractを採用し、同じcomponentの全consumerへ型エラーを出せなかった。
- **対策**: `detail`、`detailEn`、`scope`をrequiredにし、全metric-bearing routeをinventoryして更新した。E2Eは代表13 routeで全metricの`data-metric-scope`、`aria-describedby`、detail nodeを検証する。arXivの動的filterと同期しない`Showing`は削除し、Last 30dはsource別archive-backed統計へ置換した。mobileは最初の4 metricに週次比較やsnapshotなど固有情報を残し、H1と重複するPage位置を5番目へ送る。
- **教訓**: 全consumerで必須の品質contractはoptional propにしない。shared componentの新しい意味契約を導入したら、型、全callsite検索、代表route行列の3層で未適用箇所をfail-closedにする。動的filter値をHeroへ出す場合は同じstateへ接続できない限り表示しない。retention capのあるlive集合を期間統計に流用せず、mobileで表示数を減らす場合は重複値より固有の判断signalを優先する。

### LL-367: collection recencyをpublication recencyの言葉で表示しない
- **事象**: EntryCardとCompactRowの`NEW` badgeは`collectedAt < 6h`で判定していたため、過去公開の記事を新しく収集した場合も公開直後の記事に見えた。隣接時刻は`publishedAt`を表示しており、同じcard内で時間scopeが混在した。
- **根本原因**: 「Dashboardへ入った時刻」と「元記事が公開された時刻」をどちらもnew/freshとして扱い、visible copyとmachine-readable scopeを分けていなかった。
- **対策**: helperを`isRecentlyCollected`へ改名し、共有copyを`新規収集 / INDEXED`、属性を`data-recency-scope="collection"`と6時間windowへ統一した。
- **教訓**: recency labelはpublished、collected、updated、generatedのどのclockを見ているかを明示する。異なるclockを同じ`NEW`や`Updated`で表示せず、copy、helper名、`data-*`、テストfixtureを同じscopeへ揃える。

### LL-368: 静的buildの相対時刻は閲覧時に再計算する
- **事象**: Status、Home、記事card、footerの`1h ago`などがstatic build時点で固定され、`datetime`は約6時間前を示しているのに表示だけが1時間前のままだった。公開ページは「収集や生成の遅れを隠さない」と説明しており、古い相対時刻が運用判断を誤らせた。
- **根本原因**: server/build側の`relativeTime()`だけで文字列を生成し、`data-featured-recency`を含む表示要素へclient hydratorを配線していなかった。machine-readable timestampは正しくても、SSGされたhuman-readable labelは時間経過で必ず古くなる。
- **対策**: JSON非依存の共通`relative-time.ts`へ計算を分離し、`data-relative-time`と`datetime`または`data-datetime`を持つ要素をpage load、1分周期、visibility復帰時に再計算する。頻繁な読み上げを避けるためlive regionにはせず、prefix/suffixが必要な文だけ同じ要素のdata属性へ保持する。PageHero metricも任意の`datetime`を受け取れるようにした。
- **教訓**: SSGで相対時刻を表示する場合、build時文字列は初期fallbackに過ぎない。表示、`datetime`、更新処理を同じtimestamp contractへ接続し、テストでは任意の過去時刻へ差し替えてview-time再計算を実証する。machine-readable値が正しいだけでhuman-visibleな鮮度表示を合格にしない。

### LL-369: 判断用Tickerは要約待ちを並べ替えるだけでなく候補から除外する
- **事象**: Home Tickerが要約済み記事を先に並べても、枠に余裕があると`要約待ち / PENDING`の記事を後段へ入れ、最も目立つquick-scan面へ未完成状態を露出していた。
- **根本原因**: `selectTickerItems()`がpublishableをsort優先度として扱い、eligibility条件にしていなかった。順序を下げることと判断枠から除外することを同一視していた。
- **対策**: day選択前とTicker rankingの両方で`isPublishableEntry()`を必須条件にし、要約待ちはTimelineだけへ残した。カテゴリとrelease/importance badgeの境界には可視separatorを置き、compact metadataを連結語に見せない。
- **教訓**: Spotlight、Ticker、Daily boardなどのdecision surfaceでは、未完成contentを下位へ送るだけでは不十分である。eligibilityを明示して候補母集団から除外し、低活動時は未完成項目で枠を埋めず、要約済み候補がある最新日へ戻る。

### LL-370: view-timeの時刻更新は依存するrun/Queue状態まで同じtickで再評価する
- **事象**: 相対時刻を閲覧時に更新した最初の実装では、footerの`run 11h ago`だけが新しくなる一方、Homeのcadence、Aboutのrun、要約待ちcard、StatusのQueueがbuild時の`healthy / active`を保持し、同じ画面内で時間と状態が矛盾した。さらにAboutだけが`metrics.json`を独立pollingすると、Worker時刻は新しいのにrun stateは古いsnapshotのままになった。
- **根本原因**: 表示文字列のhydrationを独立したformatting処理とみなし、そのtimestampを入力にする`deriveWorkerRunStatus()`と`deriveQueueDisplay()`の再計算をconsumer全体へ伝播していなかった。run stateはfooter、Status、Home、About、EntryCardに分散し、Aboutのpollingも同じhealth入力を原子的に更新していなかった。
- **対策**: 共通clock tickでrun状態とsummary/body Queueを再導出し、footer、Status hero/PageHero、Home cadence/warning、About、全pending cardへ同じ結果を配信する。正常時に隠すHome warningはDOMを保持して状態変化時に表示し、authorの`display`が`hidden`を打ち消さない明示CSSも追加した。Aboutの独立pollingを外して同一snapshotへ統一し、source掲載状態のように全派生値をlive再計算しない面は相対時刻を使わず、絶対日時と`published-snapshot` provenanceを表示する。
- **教訓**: derived stateを持つUIで基準時刻だけを更新しない。timestamp、severity、copy、tone、Queue mode、accessible nameを1つのstate transitionとして扱い、threshold crossingをE2Eで再現する。全入力を原子的に更新できない場合は一部だけpollingせず、snapshotとして固定して絶対時刻とprovenanceを示す。optional warningを後から表示する場合は、SSR時にDOMが無い構造ではなく安全なhidden初期状態とclient更新契約を用意する。

### LL-371: 専門feedでも周辺productの一般機能をカテゴリ適合とみなさない
- **事象**: AWS Machine Learning Blogの一般QuickSight機能、BI asset backup、DeepRacer端末のOS告知が、source既定の`agent-fw`と一律`bedrock` tagによりAgent Frameworksへ入った。Ars Technicaの`The Pentagon's Space Development Agency...`も、既存の`satellite` excludeにはtitleが一致せずTech Newsへ残った。
- **根本原因**: AWS ML feedを「AI/ML専門なのでfilter不要」とみなし、同じfeedに含まれる一般BI product機能、運用記事、隣接device告知を考慮していなかった。個別excludeだけでは新しい周辺product語彙を都度追加する状態になる。Tech News側はURL/summaryではなくtitle scopeを正しく使っていたが、実titleのagency固有語彙がregistry excludeに無かった。
- **対策**: AWS ML sourceへAI/ML、agent、model、Bedrock、SageMakerなどの肯定語をtitle scopeで要求し、一般QuickSight操作とDeepRacer OS告知を除外する。正当なQuick agentic workflow、AgentCore、Claude記事はkeep corpusで固定する。Tech News共通excludeへ`space development agency`を追加し、`noise:clean -- --apply`でlive/archive/bodies/statsを同一transactionで修復した。
- **教訓**: source名やfeed分類を記事単位の適合証拠にしない。専門feedでも周辺product記事を実corpusで監査し、肯定語と明示exclude、dropとkeepの両fixtureをregistry実定義へ固定する。title-only filterではsummary/tagに対象語があっても採否に使わない。

### LL-372: artifact migrationは最終sidecarから派生health telemetryも再計算する
- **事象**: taxonomy migrationでlive entryと本文sidecarを安全に削除した後、`health.bodyRetentionEligible`は1479のまま、最終indexからの再計算は1475だった。初期修正で保持対象数からbodies件数を引いてbacklogを219としたが、Queue契約の`needsBody()`で再計算すると保存値208が正しかった。
- **根本原因**: `clean-source-noise`は`data/bodies.json`をfinal live IDへreconcileし、`bodiesTotal`だけをhealthへ同期していた。さらにbody retention対象とbody Queue対象を同一視したが、要約fallback中のentryは保持対象でも本文生成には未適格である。
- **対策**: final indexから`bodyRetentionEligible`を再計算し、backlogとETAはPublisherと同じ`needsBody()`とreconcile済みbody ID集合から導出する。data schema gateも同じQueue contractで保存telemetryとの一致を検証する。
- **教訓**: multi-artifact migrationは主artifactとsidecarだけを整合させて完了にしない。派生telemetryもfinal集合から再計算する一方、coverage集合とQueue eligibility集合を単純な差分で同一視せず、生成器の実選択helperを再利用する。

### LL-373: 生成titleは原題の製品名を別製品へ置き換えない
- **事象**: AWS公式原題が`Amazon Quick`を示す2記事で、生成された日本語titleとJA/EN summaryが`Amazon QuickSight`へ置き換わり、同一card内の言語間で製品名が食い違った。公式記事はAmazon Quickをagentic AI workspace、Amazon Quick SightをそのBI dashboard機能として区別していた。
- **根本原因**: promptは製品名保持を要求していたが、生成結果のtitleとsummaryを原題の固有名詞へ照合するdeterministic guardがなかった。非空・要約品質gateは別製品名への置換を検出しない。初回helperはfull live entryを前提にし、summaryを省略するcompact hot archiveで`replace`を呼んでmigrationを停止した。さらに既存bodyだけをmerge前に除去しても、同じrunのKV cacheやlegacy transferから矛盾本文を再投入できた。前回送信済みpending jobの不適合cacheは通常candidate集合に入らず、拒否後に再enqueueされない経路も残った。
- **対策**: AWS MLの原題がAmazon Quickを指しQuick Sightを指さない場合、存在する生成titleとsummary内の`Amazon QuickSight` / `Amazon Quick Sight`だけを原題どおり`Amazon Quick`へ正規化する共通helperをPublisher最終化とmigrationで共有する。本文の先頭段落がAmazon QuickをQuickSightとして導入する場合、既存sidecar、KV cache hit、legacy transferの全入力で拒否し、merge後payloadも再検証する。拒否cacheはmissとしてbody Queueの再生成対象へ戻し、pending lookupで実体のある不適合cacheを確認した場合も即時再enqueueする。単純なpending missは従来どおり通常round-robinへ戻す。full live、compact archive、既存body、incoming body、pending cacheのfixtureと実data gateで再発を止める。
- **教訓**: LLMへ固有名詞保持を指示するだけでは製品名provenanceを保証できない。原題が明示するknown product familyは生成後にdeterministicに照合し、似た旧製品名や関連機能名への置換をpublish前に修復する。title/summaryだけを直して既存bodyを完成扱いに残さず、既存値、cache、migration transfer、最終payloadの全read/write境界へ同じvalidationを対称適用する。priority lookupと通常candidateが別集合の場合、拒否結果がどちらの再enqueue経路へ入るかも明示する。artifact横断helperは型上のfull recordだけを信じず、保存tierが省略できるfieldを実行時に確認してから変換する。

### LL-374: 緊急Direct Uploadはbuild前後のorigin/main CASを必須にする
- **事象**: Pages Git Integrationがclone後にbuild log 0件のまま35分timeoutを繰り返したため、最新mainと思っていた`d02d72fb`を緊急Direct Uploadした。しかし待機中にPublisherが`0a1ca655`を生成し、Git Integration productionも成功していたため、手動uploadが新しいdata snapshotを約50分分巻き戻した。
- **根本原因**: 旧`deploy:legacy`は`npm run build`と`wrangler pages deploy`を直列実行するだけで、local branch、worktree、`origin/main`との一致を確認しなかった。build/upload中にautomated Publisherがmainを進めても、古いartifactをproductionへ置けた。
- **対策**: `deploy-pages-legacy.mjs`でcleanな`main`と`HEAD === origin/main`をbuild前、build後、upload後に確認する。build後にmainが進んだ場合はupload前に停止し、Wranglerへ検証済みcommit hashと`commit-dirty=false`を明示する。Unix系ではcommit messageもargvで渡す。WindowsはNode 22で`.cmd`の直接spawnが失敗するため、固定・検証済みtokenだけを`cmd.exe`へ渡し、自由文messageはshell境界へ渡さない。upload中のdriftも成功扱いせず即時に可視化する。
- **教訓**: emergency deployもrepository snapshotのCAS外に置かない。自動Publisherが動くrepositoryでは「数分前に最新だったlocal main」をdeploy根拠にせず、build直前とupload直前にremote refを再取得する。upload API自体にCASが無い場合はupload後もrefを確認し、driftを成功として報告しない。

### LL-375: data-only Publisher と code CI の E2E 責務を分ける
- **事象**: 直近30件のActions監査で8件が失敗し、うち5件はrunner終了、3件はPublisher停止に連鎖したHealth失敗だった。毎時Publisherはdata-only生成後にPR CIと同じ全Playwright suiteを実行し、`Verify generated data`中の`exit code 143`が繰り返された。失敗jobの再実行では同一snapshotが全工程成功した。
- **根本原因**: data artifactの公開可否に必要なbrowser gateと、code変更を検証する全UI・interaction回帰を同じ毎時jobへ載せていた。runner終了自体はrepository codeで防げないが、毎時の長い検証時間が中断の影響範囲を広げた。HealthもPublisher成功後の即時確認がなく、scheduled runを待つ間は古い赤状態が残った。
- **対策**: Publisherはsecret scan、両typecheck、全unit、Pages parity buildを維持し、E2Eだけを生成Home、記事detail、metrics、archive、404の専用suiteへ限定する。PR CIは従来どおり全Playwright suiteを実行する。Worker Healthは毎時scheduleに加えて成功したPublisher完了後にも実行し、Publisher失敗時の重複したHealth failureは作らない。アプリ側Automationはread-only監視に限定する。
- **教訓**: 自動生成dataの品質gateとcode変更の全面回帰は別の責務である。data-only publisherでは生成artifactが壊し得るsurfaceをbrowserで必ず確認しつつ、無関係なUI interaction全件を毎時重複実行しない。provider側のrunner終了は再実行で切り分け、成功後のHealth確認をworkflow lifecycleへ接続して回復状態を手動確認に依存させない。

### LL-376: runner中断の再開単位はActions job境界で決まる
- **事象**: Publisher軽量化PRのCIでtypecheckと652件のunit testは成功したが、同じjob内のWeb buildが約2分25秒後に`The operation was canceled`で停止し、E2Eがskipされた。ローカルでは同じbuildが48秒、全108 E2Eが2.9分で成功していた。
- **根本原因**: unit、typecheck、Web buildを1つのActions jobにまとめていたため、build runnerの中断時に`rerun failed jobs`を使っても成功済みunitまで同じjob単位で再実行する構造だった。Actionsの再開pointはstepではなくjobである。
- **対策**: PR CIを`unit`と`web-build`の独立jobへ分け、両方の成功後にE2Eを実行する。Web build artifactは従来どおりrun ID固定名でE2Eへ渡し、failed jobだけのrerunでも再利用する。full suiteと受入閾値は変更しない。
- **教訓**: provider側のrunner終了はrepository codeで防げないため、長いgateは責務ごとのjob checkpointへ分けて再開costを下げる。timeoutやretry回数を広げる前に、成功済み処理を再実行させているjob境界を確認する。

### LL-377: Archiveのraw保存行と閲覧可能記事を同じ件数labelで表さない
- **事象**: `data/archive/_index.json`は6,777行を保持していたが、Web Archiveは`isPublishableEntry`を通る2,277件だけを表示し、Heroと月カードを単に`entries`と表記していた。差分4,500件はlive収録時点を残すsummary-free hot行で、監査時点では996件だけがlive indexにも残っていた。
- **根本原因**: archive artifactの保持・統計母集団と、読者が月別ページで閲覧できるsummary-ready warm/cold母集団を同じ`ARCHIVE_TOTAL_ENTRIES`へ潰していた。数値自体は各用途で正しくても、labelとmetrics APIが母集団を示さないため履歴欠落に見えた。
- **対策**: `ARCHIVE_STORED_ENTRIES`と`ARCHIVE_BROWSABLE_ENTRIES`を分離し、Archive Hero、月カード、月詳細、All-time、metrics APIへ同じ意味を伝播する。hotは現在もliveにあるとは断定せず、live収録時点の統計用snapshotで月別記事一覧には出ないことをJA/ENで明示する。カテゴリ/source rankingもbrowsable母集団と明記する。
- **教訓**: retention artifactでは「保存されている行」「現在の画面で閲覧できる記事」「現在もliveにある記事」を同一視しない。dashboard metricは値だけでなく母集団、保持時点、addressability、表示場所を同じhelperから導出し、raw/stored/browsableを別のmachine-readable scopeで検証する。

### LL-378: mobile fixed controlはtabbarとの実hit-testingで検証する
- **事象**: `390x844`の記事詳細で`#ed-fab`は44x44pxを満たしていたが、下端がmobile tabbar開始位置と約1px重なり、中心点のhit targetがMenu tabになっていた。
- **根本原因**: touch targetの自身寸法だけを検証し、同じviewportにある高z-index fixed navigationとの矩形交差と`elementFromPoint()`を acceptance criteriaへ含めていなかった。
- **対策**: FABを既存mobile menu sheetと同じsafe-area対応offsetでtabbar上へ移し、z-indexを上げずnavigationを優先する。E2EでFAB寸法、tabbarとの8px以上の距離、中心点のhit targetを直接検証する。
- **教訓**: fixed controlは44px寸法とpage overflowだけでは操作可能性を証明できない。fixed header/footer/tabbarが同居する場合は、各矩形の非交差と実hit-testingを同じviewportで確認し、navigationより上へ重ねるのではなく安全距離を確保する。

### LL-379: feed provenanceとcanonical publisherを同じsource labelへ潰さない
- **事象**: Google DeepMind RSSから収集したGenesis Mission記事は、元URLがGoogle Cloud Blogへ302移転し、canonical、`og:site_name`、titleもGoogle Cloud Blogを示していたが、全UIは収集feed由来のGoogle DeepMind Blogをpublisherとして表示していた。
- **根本原因**: `entry.source`をcollector provenanceとpublisher identityの両方へ流用し、redirect後のcanonical publicationをreader-facing source、CTA、検索metadata、JSON-LDへ反映する契約がなかった。
- **対策**: 検証済みのknown redirectを`source-meta.ts`の単一presentation helperへ集約し、カード、Ticker、Digest、Spotlight、詳細、Pagefind、JSON-LD、favicon、元記事CTAをcanonical publisherへ揃える。収集feedは記事詳細の`Collected via`として別表示し、同source railはfeed単位のまま維持する。
- **教訓**: feed sourceは「どこから収集したか」、canonical publisherは「誰が現在公開しているか」である。redirectを確認した記事では両者を分離し、reader-facing trust surfaceとmachine-readable metadataはcanonical側へ、collector healthと同feed関連記事はprovenance側へ接続する。

### LL-380: 同一detail内のnavigation集合は相互に重複排除する
- **事象**: 記事詳細の前後記事navigationに出た2件が、直下の同カテゴリ関連記事gridでも先頭に再表示されていた。
- **根本原因**: `adjacentInCategory()`と`relatedEntries()`が同じカテゴリ母集団から独立選定され、先に確定したnavigation IDを後続集合へ伝播していなかった。
- **対策**: 前後記事IDを関連記事候補から除外してから表示上限を適用し、E2Eで`.ed-pn-card`と`.ed-rel-card`のhref集合が交差しないことを固定する。
- **教訓**: 同一画面で同じ候補poolを使うnavigation、recommendation、rankingは各component内のself-exclusionだけで多様性を期待しない。先に確定したidentityを後続surfaceへ渡し、上限sliceより前に集合間の重複を除く。

### LL-381: Archiveのbrowsable判定は遷移先のaddressabilityまで保証する
- **事象**: Archiveはsummary-readyなwarm/cold 2,277件をbrowsableと表示したが、detail routeはlive indexだけから生成していた。1,421件はlive外で、warm 518件とcold 903件のカードが存在しない`/e/{id}/`へ遷移した。
- **根本原因**: 表示可能なsummaryを持つことと、個別detail routeを持つことを同一視した。R-022のwarm addressabilityと、coldは月次Archive内のみという保持契約がroute生成とEntryCard linkへ配線されていなかった。
- **対策**: live entryに加えてarchive warm entryもdetail static pathへ含める。cold cardはcanonical元記事URLへ直接遷移し、`元記事 / Original article`とexternal属性を表示する。E2Eはlive外warm routeのHTTP成功とcold cardのsource destinationを実artifactから選んで検証する。
- **教訓**: 「閲覧可能」はDOMにcardを描画できることではなく、操作後の遷移先まで到達できることを意味する。retention tierごとのaddressabilityをroute生成、link label、target/rel、404回帰へ一貫して反映する。

### LL-382: Archive dedupeは月内だけでなく全月をflattenしてから再bucketする
- **事象**: 6,777 archive行に6,742 unique IDしかなく、同一canonical記事がpublishedAt補正前後の2〜3月へ残っていた。月別mergeは各file内でしか重複排除せず、旧月copyを削除できなかった。
- **根本原因**: archive writerがincoming entryの最終月だけを更新し、同じcanonical URLが以前属していた月をglobalにreconcileしていなかった。月ごとのdedupe gateは全て通るため、All-time・月別・statsが37行分重複加算された。
- **対策**: shared archive coreで全月entryをflattenし、canonical winnerを1件選び、その最終publishedAt月へ再bucketする。winner選定では明示された公開日を`publishedAt === collectedAt`のcollection fallbackより優先する。Node Publisher、hotを含むlocal builder、transaction migrationが同じhelperを使い、global merge後にlive tagsを再同期する。data schemaはcross-month canonical uniquenessをfail-closedに検証し、既存artifactを6,740 unique行へ修復する。
- **教訓**: bucket keyが後から補正され得るartifactでは、bucket内mergeだけではstale copyを除去できない。全bucketを同じimmutable snapshotから読み、timestampのprovenanceを比較してglobal winnerを決めてからbucketを再構築し、tag同期・index・statsもその最終集合から生成する。

### LL-383: downstream bridgeのfingerprintはdata commit前にpreflightする
- **事象**: PublisherはQueue jobとKV effectsへfingerprintを付けていたが、Free bridgeとのfingerprint一致を確認するのはdata commit後のeffects flush時だけだった。新fingerprintのPublisherがdataをmainへpushした後に旧bridgeからQueueを拒否され、永続dataと非同期enrichmentを分離できる経路があった。
- **根本原因**: publisher contractをjob/cache payloadのvalidationとして扱い、Publisherが依存するdeployed bridge自体のversionをprepareとcommitの事前条件に含めていなかった。bridge healthにもdeployed fingerprintがなく、公開状態をsecretなしで比較できなかった。
- **対策**: Free bridge healthへdeployed publisher fingerprintを公開し、Publisherはharness開始前、staging後のdata commit直前、effects flush直前にchecked-in fingerprintとの一致を検証する。未公開、不一致、unhealthyではfail-closedにし、flush前の拒否ではeffects fileを保持する。production healthも同じ一致を検証する。
- **教訓**: 非同期consumerのpayload validationだけではproducerとtransportのrollout互換性を保証できない。永続dataと遅延副作用を同じrelease contractで扱う場合、downstream transportのversionを公開healthで観測し、生成前、commit前、flush前の全不可逆境界でpreflightする。

### LL-384: 高負荷static buildは同じrunnerへのblind retryで解消しない
- **事象**: PR CIのWeb buildがAstro static generation中に126秒、212秒、346秒で3回連続`The operation was canceled`となった。いずれも30秒heartbeatは継続し、assertion、Astro error、job timeoutは無かった。同じhead commitのCloudflare previewはActive、local buildと109件E2Eは成功した。
- **根本原因**: GitHubの終了logにはcancelの内部理由が明記されず、GitHub StatusもActionsをoperationalとしていたため、provider側の正確な原因は未確認である。一方、local Astro buildは最大RSS約6.69GBを使用し、数千routeのstatic generationが高負荷であることは実測できた。同じx64 runner poolへの追加retryでは再現だけが続いた。
- **対策**: retryを2回で停止し、公開repositoryで公式に提供される4 vCPU・16GBの`ubuntu-24.04-arm`へWeb build、Playwright、Publisherを移した。Web build artifactはarchitecture非依存のままjob間で引き渡し、CIでARM上のPlaywright browser installと全E2Eを実行して互換性を検証する。
- **教訓**: heartbeat中の外部cancelを製品failureや単純timeoutとして扱わない。終了log、公式status、同一artifactのlocal/preview結果、資源量を分けて確認し、bounded retryが同じ層で再発したら別の公式runner poolへ移して実行基盤を変更する。未観測のOOMやprovider障害を根本原因として断定しない。

### LL-385: 数千routeのAstro buildはserial prerenderと重複HTMLを実測してから並列度を上げる
- **事象**: 最新mainのproduction buildをAstroとPagefindへ分離して計測すると、Astroは3,734 HTML、416MBをserial生成して738.9秒、最大RSS 3.17GBを使用し、Pagefindは137.4秒、最大RSS 1.59GBだった。記事detailは2,361 route・244.2MB、tagは1,212 route・123.7MBで、両者がHTMLの大半を占めた。Cloudflare Pagesのclone後build log 0件timeoutはbuild command開始前のprovider stageであり、このlocal計測だけで同じ根本原因とは断定できない。
- **根本原因**: Astroの`build.concurrency`既定値1で数千の独立pageを直列render/writeし、低頻度tag pageと全pageへ繰り返す検索metadataが生成量を増やしていた。記事detail helperもrouteごとにlive entriesを繰り返しscanしていた。route削減だけの比較ではAstro wall timeが横ばいだったため、I/O待ちを含むserial prerenderが主なlocal bottleneckと確認できた。
- **対策**: tag full pageの閾値を2件から10件へ上げ、低頻度tagは既存のPagefind exact filterへ送る。従来公開済みの2-9件tag URLはAstro renderへ戻さず、build後に生成する小さなnoindex recovery HTMLで200と検索導線を維持する。検索metadataを共通client bundleへ移し、記事向けcategory/source/tag indexをmodule-level Mapへ集約した。Astroは公式の`build.concurrency: 2`でrender/writeを2並列化し、3回の比較buildでAstro生成を237秒、535秒、267秒で完了した。full HTMLは2,869件、324.6MBへ減り、Pagefindは94-150秒で完了した。build wrapperは30秒heartbeat、phase別process-tree CPU/RSS、route family、file数、出力容量を記録する。当時の3,200 HTML proxyは後にLL-455でprovider-aligned file/time budgetへ置換した。16GB GitHub runnerはLL-389の実測に基づきconcurrency 1へ制限する。
- **教訓**: static buildの停止をtimeout延長やrunner retryで隠さず、Astroと検索indexを分け、route family、HTML総量、wall、CPU、RSSを測る。`build.concurrency`はroute削減、共有index、serialization削減を先に行った後、single-thread CPUではなく独立pageのI/O待ちが大きい場合に小さい値から採用する。並列度を上げるとRSSも増えるためwall timeとpeak RSSを実行基盤ごとに複数回確認し、route budgetを生成器側でfail-closedにする。build wrapperを変更したら長時間buildの前に`node --check`を実行し、構文失敗を即時に検出する。

### LL-386: 新規remote branchのsecret scanへ単一commitを渡すと全到達履歴を再走査する
- **事象**: 初回branch pushのpre-push hookが`scan-secrets.mjs --range <local_sha>`を実行し、30分近く経過してもsecret scanを継続した。processは停止しておらず、`git rev-list --objects <local_sha>`がcommitだけでなくそのcommitから到達可能な全履歴objectを列挙していた。
- **根本原因**: remote branch未作成時の`remote_sha`はzero SHAで、hookがrangeを`local_sha`単体にしていた。既存remote branchの`remote_sha..local_sha`とは異なり、単一revisionは新規branch差分ではなくrepository全履歴を意味する。
- **対策**: remote branch未作成時は`refs/remotes/<remote>/main..local_sha`をscanし、mainに含まれないbranch固有commitだけを検査する。main refが存在しない特殊環境だけ従来の全到達履歴scanへfail-closedで戻す。Web build summaryも新しい`BUILD:` / `ASTRO:` telemetryを表示するようhookを同期した。
- **教訓**: Git revisionの単一SHAとrangeは意味が異なる。新規branchのpush gateはremote default branchとの差分を明示し、既にremoteへ存在するancestorを毎回再検査しない。安全gateを高速化するときはscan自体をskipせず、pushで新たに到達可能になるcommit集合だけへ入力を狭める。

### LL-387: 同一previewへ複数Playwright workerを当てると高負荷環境で無関係testが同時timeoutする
- **事象**: full Playwrightを2 workerで実行すると、Publisher E2Eと全UI smokeが同じpreviewへ並行アクセスし、Home、Status、検索、responsive geometryなど無関係なtestがrunごとに異なる位置でtimeoutした。対象testは1 workerのretryなし実行で成功し、製品assertionの共通failureは確認されなかった。
- **根本原因**: `fullyParallel: false`でもspec fileはworker間で並列実行され、静的HTMLが大きいHomeやArchiveのload、Pagefind hydration、複数viewport計測が同一previewとhost resourceを同時に消費していた。host loadが高い環境では、test間の競合が製品状態の失敗に見えた。
- **対策**: full Playwrightを`workers: 1`、Vitestを`maxWorkers: 1`へ固定し、browser suiteとsubprocess系unit testのpeak負荷を抑える。timeout、retry、geometry閾値は緩めず、responsive matrixは1 navigation後のviewport変更、複数routeの静的contractはbrowser内fetchへ集約してI/O自体も削減する。pre-pushは生成Home・記事詳細・metrics・Archive・404のPublisher E2Eを実行し、warm/cold・exact tag・navを含む全PlaywrightはPR CIのclean runnerで必須とする。
- **教訓**: 1つのpreviewを共有するbrowser suiteでは、spec file並列が常に高速化になるとは限らない。大きな静的page、検索index、viewport行列を含む場合はpeak resourceと失敗位置を実測し、無関係testのtimeoutが移動するならworker数を下げて実行を決定論的にする。受入閾値やtimeoutを緩める前に、同一artifactへの同時負荷を除く。local pre-pushとPR CIの責務を分ける場合もE2E自体をskipせず、変更で壊し得るcritical surfaceをlocal gateへ残す。

### LL-388: pre-pushの変更検出を`@{u}`へ依存すると初回`-u` pushで差分を失う
- **事象**: 新規branchを`git push -u`したpre-pushでWeb buildは実行されたが、E2E判定は`web/への影響なし`としてfocused browser gateをskipした。同じpushはWeb、E2E、Playwright configを含んでいた。
- **根本原因**: hookが`git diff HEAD @{u}`を優先し、push開始時に設定されたupstreamがHEADと同じ状態として解決されると空差分を正常結果として採用した。fallbackの`origin/main`比較へ進まないため、実際のpush対象と変更判定が分離した。
- **対策**: pre-push標準入力のlocal SHAとremote SHAからsecret scanと同じpush rangeを作り、そのrangeのchanged filesをE2E影響判定へ共有する。新規branchは`origin/main..local_sha`、既存branchは`remote_sha..local_sha`を使い、upstream設定状態に依存しない。remote main自体が無いfail-closed fallbackではtip commitだけでなく`git log --name-only local_sha`の全到達履歴を変更分類へ使う。
- **教訓**: pre-push hookが検査すべき集合はworking treeやupstreamとの差分ではなく、標準入力が示すremoteへ送信されるcommit集合である。secret scan、変更分類、E2E選択は同じpush rangeを共有し、`git push -u`やremote tracking refの有無でgateを変えない。

### LL-389: Astro concurrency 2は16GB ARM runnerでRSS 15GBへ達する
- **事象**: PR CIのUbuntu 24.04 ARM Web buildは、Astro開始30秒でprocess-tree RSS 8.7GB、60秒で14.9GBへ増え、91秒で`astro terminated by SIGKILL`となった。同じcommitのCloudflare previewはActive、macOS localはconcurrency 2でpeak RSS 2.0-2.7GBだった。
- **根本原因**: 数千の大きなHTML pageを2並列renderするV8 memory特性が実行基盤で大きく異なり、16GB ARM runnerではmemory上限へ到達した。従来のheartbeatだけでは外部cancelに見えたが、process-tree RSSとsignalを出したことでOOM境界を実測できた。
- **対策**: `GITHUB_ACTIONS=true`ではAstro concurrencyを1、Cloudflare Pagesとlocalでは2にする。生成HTMLとroute契約は同一のまま、GitHub runnerだけpeak memoryを優先する。serial ARMでもRSSが15.3GBへ達したため、当初はV8 old-spaceを4GBへ制限した。ただしmain CIで14.9GB OOMが再発し、この上限はLL-390の512MiBとprocess RSS budgetへ置き換えた。
- **教訓**: concurrencyの安全値を開発端末のRSSだけで決めない。同じarchitecture名でもOS、V8 allocator、memory limitでpeak RSSは変わる。CIはprocess-tree RSSとtermination signalを確認し、OOMが実測できたplatformは並列度とV8 heap ceilingの両方を調整する。old-spaceをrunner上限へ近づける対策はRSSを保証しないため、LL-390のとおりheap内訳とGC前後を計測する。timeout延長やrunner retryではmemory exhaustionを直せない。

### LL-390: V8 old-spaceの大きい上限はstatic generationのRSS上限にならない
- **事象**: PR #162でdetail routeを含むAstro full routeを3,734件から2,876件へ減らし、GitHub ARM buildを1並列、V8 old-spaceを4,096MiBにして一度は完走したが、merge後main CIはprocess-tree RSS 14,915MiBで`astro terminated by SIGKILL`となった。macOS baselineでもdetail route生成中のheapUsedが約0.4GiBから1.58GiBへ線形増加し、full GC付近でprocess-tree RSSが最大5.2GiBへ急増した。
- **根本原因**: old-space 4,096MiBはprocess RSSの上限ではなく、V8がmajor GCを遅らせる余地になっていた。2,368件のdetail HTMLを直列renderする一時objectがGCまで蓄積し、heap回収時のnative allocatorとV8内部領域を含むRSS peakを増幅した。計測時のexternalは約50MiB、arrayBuffersは約3MiB、full static path propsのserialized sizeは約3.93MiB、indexとbody sidecarは合計約12.7MiBで、JSON import、props、画像変換は最大保持要因ではなかった。
- **対策**: Astro childのold-space既定値を512MiBへ下げ、detail生成中のheapUsedを約0.42GiBで継続回収する。preload probeでheapUsed、heapTotal、external、arrayBuffers、old space、large object space、native malloc、近似non-heap RSS、route family進捗を15秒おきに記録し、親processは2秒おきにprocess tree RSSを測る。GitHub Actionsでは12,000MiBをRSS budgetにし、超過または30秒以上telemetry不能ならbuildを停止する。
- **教訓**: `--max-old-space-size`をrunner memoryへ近づけることは安全余白ではない。高cardinalityなSSGではroute進捗とV8 heap、external、arrayBuffers、process tree RSSを同時に測り、major GC前後のpeakを確認する。route削減や並列度低下だけで完了とせず、GC trigger自体を実行基盤のRSS予算に合わせ、buildをprocess RSSでfail-closedにする。

### LL-391: 複数worktreeのPlaywright previewは固定portを共有しない
- **事象**: Publisher E2Eとcommit後のpre-push E2Eが300秒のwebServer timeoutで停止した。`4322`は別worktreeのAstro previewが約3時間保持し、HTTP 404を返していた。今回のPlaywrightが起動したpreviewは空いている`4323`へ自動退避したため、Playwrightは設定済み`4322`のready stateを待ち続けた。
- **根本原因**: `reuseExistingServer: true`と固定portを複数worktreeで共有し、portを保持するprocessのrepository identityを確認せず別artifactを信頼していた。明示port overrideは手動実行には使えても、portを指定しないpre-pushでは固定`4322`へ戻るため恒久対策にならなかった。さらにstatic Homeのviewport行列が幅ごとに`page.goto()`を繰り返し、server負荷時にtest budgetを消費していた。
- **対策**: absolute worktree pathのSHA-256から12000-31999のpreview portを決定し、`PLAYWRIGHT_PORT`の明示overrideもfail-closedで検証する。Playwrightは`reuseExistingServer: false`として自分が起動したserverだけを使い、server command、baseURL、readiness URLを同じportへ接続する。別worktreeのprocessは停止しない。同一static routeのresponsive matrixは1回のnavigation後にviewport変更と2 frameのreflow待機で測る。
- **教訓**: 複数worktreeでbrowser testを並行するrepositoryでは、固定portとexisting-server再利用をartifact ownershipの証拠にしない。手動overrideだけでなく通常E2Eとpre-pushの既定経路もworktree固有にし、port、server process、workspace、dist snapshotを同じtest contractへ接続する。static responsive testはroute変更がない限り再navigationせず、focused retryなし実行でserver層とassertion層を分離する。

### LL-392: Queueのcandidate、実enqueue、merge、未観測を同じ数値へ潰さない
- **事象**: body Queueは`bodyEnqueueCandidates`とshared enqueue合計を記録していたが、artifact healthに個別の`bodyEnqueued`が無く、Web metricsでは実enqueueが`null`になった。quality-auditも旧deterministic fallback markerだけを独自判定し、Queue fieldとKnowledgeの収集・要約非対称を表示していなかった。
- **根本原因**: producer内部ではcandidate、実送信、lookup、mergeを別々に計測していたが、永続telemetryと監査consumerへ同じfieldをend-to-endで配線していなかった。field欠落を0件として補うと、未観測と観測済み0件も区別できない。
- **対策**: body pipeline healthへ実送信件数`bodyEnqueued`を追加し、candidate、cap、lookup、pending lookup、merge、backlog、ETAと分離した。既存artifactは同一runの`enrichmentEnqueued - summaryQueueEnqueued`が非負で両fieldとも観測済みの場合だけ`bodyEnqueued`をmigrationで補完する。quality-auditはshared summary quality contractを再利用し、summary/body/shared Queue snapshotとKnowledge source別coverageを表示する。data schemaは候補、実送信、反映、共有budgetの不変条件を検証する。
- **教訓**: 非同期enrichmentのtelemetryはeligible、backlog、candidate、cap、実enqueue、lookup、merge、ETAを別の意味単位として永続化する。consumerはfield欠落を0へnormalizationせず未観測として扱い、生成器、artifact、監査、Web metricsを同じfield名と不変条件へ揃える。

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

### LL-395: Pagefindのfacet件数はlive indexだけでなくindexed detail corpus全体で数える
- **事象**: singleton tag recovery E2Eがlive indexでは1件の`acquisition`を選んだが、Pagefindはwarm archive detailもindexするため、case variantのexact tag検索では複数の過去記事が返り別記事が先頭になった。
- **根本原因**: testのsingleton母集団を`data/index.json`だけから作り、実検索indexの母集団であるlistable live entryとwarm archive detail routeを一致させていなかった。検索filter自体は正しくcase-normalizeされていた。
- **対策**: E2Eのtag countをlive indexと全月warm archiveのID dedupe集合から算出し、実際にPagefind上でsingletonなtagだけをcase-variant回帰へ使う。
- **教訓**: 検索やfacetのE2E fixtureは表示中のlive集合ではなく、検索engineが実際にindexするroute corpusから選ぶ。static route、archive retention、検索metadataの母集団が異なる場合は同じ正規化とdedupeをtest側にも共有する。

### LL-396: 要約待ちはQueue状態だけでなく判断可能なsource contextを持たせる
- **事象**: Homeの最新TimelineにAI要約待ちの記事が連続し、カードと詳細は「準備待ち」と元記事linkを正直に表示していたが、元記事を開くまで内容を判断できなかった。4 persona監査のDev LeadとAI Researcherが同じ根本原因を報告し、片手操作ではStatusへの回復linkも44x14pxだった。
- **根本原因**: 非同期enrichmentのtruthful stateを表示することと、読者が今読むかを判断できることを同一視していた。`contentSnippet`はAI入力用としてartifactに保持されていたがreader-facing UIへ出さず、aggregate Queueの稼働説明だけを個別cardへ表示していた。
- **対策**: markup除去、HTML entity decode、title echo拒否、長さ制限を行う共通helperでsource excerptを作り、pending card/detailへ「収集元の抜粋・AI要約ではない」とscope/lang属性付きで表示した。個別pendingと全体pipelineを文言で分離し、Status linkを44px以上へ拡張した。
- **教訓**: pending stateは「未完成と明示する」だけでなく、利用可能な一次contextから判断を続けられる必要がある。source excerptはAI summaryへ見せずprovenanceを明示し、title echoやfeed suffixを除去する。aggregate Queue telemetryを個別記事のqueued証拠へ流用せず、個別状態、全体処理、回復導線を別の意味単位にする。

### LL-397: 検索順位は結果だけでなくmatch provenanceと比較順を表示する
- **事象**: `Copilot`検索で1か月前の公式記事が2日前の記事より上に3件連続し、`benchmark`ではカテゴリ入口の次にNews/Policy記事が出た。検索結果にはexact/approximate、title/tag/source/summaryのどこで一致したか、authority・importance・recencyのどの順で比較したかが表示されなかった。
- **根本原因**: exact候補を後段sortしていても、authorityをrecencyより先に比較し、利用者へranking contractを説明していなかった。Pagefindの近似候補取得、category intent pin、reader-facing result metadataは整備済みだったが、match理由と時間tierが欠けていた。
- **対策**: category/tag intentを先頭へ固定し、articleは7日以内、30日以内、それ以前のrecency tierを先に比較してからauthority、importance、公開日を適用した。各resultへcategory/tag/title/source/summaryのmatch scopeを表示し、JA/ENのranking noteとzero/recovery copyを同じsearch stateへ接続した。source一致はmatch provenanceとして表示するが、専用intentとして先頭固定するとは説明しない。
- **教訓**: searchのtrustは正しいsortだけでは成立しない。候補取得、intent pin、match field、ranking signalの順序を可視化し、古い高authority記事がrecent resultを無条件に押し下げない時間tierを持たせる。内部slugやraw excerptではなくreader-facing metadataでprovenanceを説明する。

### LL-398: 複合linkのaccessible nameを一部の子要素だけへ固定しない
- **事象**: LighthouseでTop 3のlinkとright railのranking linkが`label-content-name-mismatch`になった。Top 3はtitleだけを`aria-labelledby`へ指定し、同じlink内の可視summaryをaccessible nameから除外していた。right railは可視`#tag`やcategoryを含むrowへ別の`aria-label`を上書きしていた。
- **根本原因**: linkの名前を短く整えるため、可視contentの一部だけをaccessible nameとして指定した。視覚上は正しくても、visible labelがaccessible nameへ含まれず音声利用者の認識と一致しなかった。
- **対策**: 複合linkは`aria-labelledby`/`aria-label`を外し、可視title、summary、source、category、countから自然なaccessible nameを生成するようにした。単位だけをvisually-hidden textで補足し、Lighthouseの該当nodeを再監査する。
- **教訓**: cardやranking row全体が1つのlinkである場合、accessible nameを一部の見出しだけへ固定しない。可視contentを自然な名前へ含め、補足単位だけをhidden textで加える。label-in-nameはスクリーンショットや通常のrole確認では見逃すため、Lighthouse/axeのnode単位結果を完了gateに含める。

### LL-399: exact facet検索を一般検索と同じPromiseの成否へ依存させない
- **事象**: 低頻度tagから開く`q`+`tag`検索で、Pagefindのtag filterは対象記事を返せる一方、同時に実行した一般検索が3.5秒を超えると`Promise.all`全体がrejectし、完全一致記事を捨てて検索failureを表示した。実ブラウザでは`classifier`のsingleton tagから対象detailへ戻れなかった。
- **根本原因**: exact facet retrievalと一般検索を1つのaggregate deadlineへまとめ、片方の遅延を両方の失敗として扱った。facet検索は決定論的な回収導線、一般検索は補助候補という優先度の違いを非同期contractへ反映していなかった。
- **対策**: 明示tag intentがある共有URLでは一般検索を実行せず、canonical tag filterだけを8秒の専用deadlineで取得する。`tagHref()`は記事cardから低頻度tagの16進entry IDを付与し、liveとwarm archiveを合わせたindexed detail corpusでsingletonとなるtagだけを、現行snapshotのgeneratedAtをquery versionに持つ`tag-recovery.json`の正本と照合してPagefind読込前にexact resultへ合成する。browser fetchとCloudflare Pagesの`_headers`は`no-store`を指定する。URL改変、stale ID、mapping取得失敗ではdirect resultを出さず通常tag filterへ戻す。
- **教訓**: exact category/source/tag retrievalをapproximate/full-text検索の可用性へ従属させない。一方、URLのresource IDは形式検証だけで信頼せず、実際に検索indexへ入るfacet→resource mappingへ照合してからdirect resultに使う。通常検索とfacet検索のmode、deadline、direct identity、mapping validation、intent解除を別のstate contractとして検証する。

### LL-400: 別worktreeの検証は全commandでtarget pathを明示する
- **事象**: Decision UX worktreeのsemantic mergeを検証する際、最初の`git diff`と`git rev-parse MERGE_HEAD`に`-C <child-worktree>`を付け忘れ、続くunit testとtypecheckでもchild pathへ移動しなかった。commandは親main checkoutで正常実行され、Decision差分なし、MERGE_HEAD欠落、対象test 5 files中3 filesだけPASSという誤った結果を返した。
- **根本原因**: shell processのcwdは親checkoutのままなのに、直前の説明と一部commandだけでchild worktreeへ対象が切り替わったとみなした。exact SHAやtest pathを指定しても、対象repository pathを誤れば比較・検証結果は意味を持たない。
- **対策**: child worktreeを扱う複合commandではpathを固定し、Gitは各呼び出しへ`git -C "$wt"`を付け、test/build/typecheckはcommand先頭で`cd "$wt" &&`を実行する。比較・検証前にbranch、top-level path、MERGE_HEAD、test runnerのrootを証拠へ含める。
- **教訓**: worktree間のGit stateはrefを共有してもindex、worktree、MERGE_HEAD、生成物を共有しない。別worktreeの検証は自然言語の文脈や直前commandへ依存せず、全commandで対象pathを明示してから結果を解釈する。

### LL-401: semantic conflict解決後はhelper定義と全consumerのscopeを実行時に検証する
- **事象**: PageHero E2Eの競合解決で`settleLayout` helperの定義が前のtest内に残り、次のresponsive testだけが同名helperを呼んだ。TypeScript変換、unit、production buildは通ったが、full Playwrightで`ReferenceError: settleLayout is not defined`になった。
- **根本原因**: 競合した2実装からhelper本体とconsumerをそれぞれ採用した際、構文上は有効でもtest callbackのlexical scopeが分離していることを確認しなかった。source内に同名定義が存在する検索結果を、対象consumerから到達可能である証拠として扱った。
- **対策**: helperを実際に利用するresponsive testのscopeへ移し、失敗testを同じproduction artifactでretryなし再実行した。semantic conflict後は新旧両側のhelper名を検索し、定義、consumer、callback境界を確認してから関連runtime testを実行する。
- **教訓**: conflict markerが0件でbuildが通っても、lexical scopeとruntime bindingの統合は保証されない。helperを含む競合では定義の存在だけでなく各consumerからの到達性を確認し、対象testを実行して初めて解決完了とする。

### LL-402: rankingに使うtrust signalは検索結果にも可視化する
- **事象**: Pagefind検索は記事を鮮度tier、source authority、重要度で比較していたが、結果行はsource、カテゴリ、重要度、日付だけを表示し、公式、論文、コミュニティ、報道のauthorityを省いていた。Homeと記事詳細には同じauthority badgeがあり、検索中だけtrust判断が1 click遅れた。
- **根本原因**: ranking noteへ比較順を追加した際、ranking inputを各resultのreader-facing metadataへ対称適用しなかった。Pagefind filterにはauthorityが存在していたが、sort専用の内部値として扱っていた。
- **対策**: 許可済みauthority kindを固定JA/EN labelへ解決し、記事resultのtoplineへ既存badge tokenで表示する。未知値は描画せず、language toggle、machine-readable authority、mobile幅をE2Eで検証する。
- **教訓**: 検索やTop listで順位を説明する場合、比較に使うtrust signalを説明文だけへ置かず各候補で確認できるようにする。内部filter値を直接表示せず、通常cardと同じreader-facing vocabularyへ変換する。

### LL-403: `pipefail`下で大きなfile listを`grep -q`へpipeしない
- **事象**: 62 filesを含むmerge commitのpushで、pre-push hookは`git diff --name-only`から17件のWeb影響fileを得られる状態なのに`web/への影響なし`としてPublisher E2Eをskipした。同じSHA rangeをpush後に直接検査すると17件が一致した。後日の別レビューで、同じhook内の`worker/`差分判定 (`git diff --name-only "$range" -- worker/ | grep -q .`) と、`pre-commit`のstaged TypeScript file判定 (`git diff --cached --name-only | grep -qE '\.(ts|tsx)$'`) にも同型のpipeが残っていることが見つかった。さらに別レビューで、`git diff --quiet`への置き換え後も`if git diff --quiet ...; then (差分無し) fi`という2分岐 (exit 0 vs それ以外) のままだったため、`$range`が不正 (存在しないref等) でexit 128になるエラーも「差分あり」として`RUN_WORKER_DEPLOY=1`下で誤ってdeployへ進み得ることが見つかった。
- **根本原因**: `set -o pipefail`下で`echo "$CHANGED" | grep -qE ...`を使っていた。`grep -q`が先頭matchで終了した後、大きな`echo`がSIGPIPEになるとpipeline全体がnonzeroになり、先頭の`!`が「matchなし」へ反転した。短いfile listではproducerが先に完了して再現しない。同じpipe shape (`git diff ... | grep -q...`) は、fileの種類・判定方法が違うだけで同じhookファイル内、さらに別のhookファイルにも独立に存在し得る。加えて`git diff --quiet`はexit 0 (差分無し)・1 (差分有り)・それ以外 (128等、range不正やobject読み取り失敗などのerror) の3値を返すが、「0か否か」の2分岐判定は「差分有り」と「判定自体のerror」を区別できず、error時にdeployへ進む fail-open になっていた。
- **対策**: producer pipeを廃止し、`grep -qE ... <<<"$CHANGED"`で同一process inputを渡す。`worker/`差分判定はfile一覧が不要なため、pipeを完全に避けられる`git diff --quiet "$range" -- worker/`に置き換えた。`pre-commit`のTS file判定は`staged_files=$(git diff --cached --name-only)`でcaptureしてから`grep -qE '\.(ts|tsx)$' <<<"$staged_files"`へ渡す、同じcapture-then-here-stringパターンにした。`worker/`差分判定はさらに`worker_diff_status=0; git diff --quiet "$range" -- worker/ || worker_diff_status=$?`でexit codeを明示captureし、`-eq 0`ならskip、`-ne 1`(0でも1でもない)ならERRを出してpush/deployをfail-closedで中断、それ以外 (=1) だけがdeployへ進む3分岐にした。stderrは`2>/dev/null`で握りつぶさず、git自体のfatalな診断 (`bad revision`等) がそのまま見えるようにした。source contract testでhere-string使用/`git diff --quiet`使用・3分岐の存在・旧`echo | grep -q`・旧pipe・旧2分岐の不在を固定し、実temp git repoでexit 0/1/128相当の3状態を再現するintegration testも追加して、次のWeb影響pushでPublisher E2Eが実行されることをhook出力で確認する。
- **教訓**: `pipefail`と早期終了するconsumerを組み合わせると、match成功でもproducerのSIGPIPEがpipeline失敗へ見える。判定用の小さな文字列はpipeせずhere-stringまたはfile inputを使い、短いfixtureだけでなく多数fileのmerge rangeでも実行経路を検証する。**1箇所でこのpipe shapeを見つけたら、同じhookファイル内と兄弟hookファイルの両方を`grep`で横断検索し、同型の`git diff ... | grep -q`が他に残っていないか確認する** (whack-a-moleにしない)。単純な「diffが存在するか」の判定には、file一覧を経由せず`git diff --quiet`のようなpipe不要のsubcommandを優先する。**ただし`git diff --quiet`のような「0/1/それ以外」の3値exit codeを持つcommandを`if cmd; then ... fi`の2分岐だけで判定すると、「否定条件が成立」と「判定自体が失敗した」を区別できず、error時に安全側 (fail-closed) ではなく危険側 (fail-open) へ倒れ得る**。判定対象commandが2値以上のexit codeを返し得る場合は、exit codeを変数へ明示captureし、想定外の値をdeploy等の破壊的操作へは進めずfail-closedで扱う分岐を必ず用意する。

### LL-404: 表示言語のURL共有はlocalStorage優先度・truthfulな同期・既存query保持を1つのcontractにする
- **事象**: 言語切替 (`.lang-btn`) は`html[data-lang]`とlocalStorage (`td:lang`) だけを更新し、URLに一切反映していなかった。EN表示で記事詳細の「タイトルと URL をコピー」を押しても、共有されたURLには言語情報が無く、localStorageが空の別ブラウザ・別読者が開くと常にJAへ戻った。
- **対策**: `web/src/lib/lang-url.ts`にpure helper (`resolveLangFromUrl`, `hrefWithLang`, `shareUrlWithLang`) を追加し、優先順位を「明示的な`?lang=`query > 保存済みlocalStorage > JA既定」に統一した。Portal.astroのpre-paint inline scriptは`?lang=`を最優先で読み、既定のJAはURLにparamを付けない (truthfulだが既存URLを汚さない)。言語toggleのapply()は`history.replaceState`でaddress barを毎回同期し (pushStateではないためback/forwardの履歴を消費しない)、他の既存query (`q`, `tag`など) は`URLSearchParams.set/delete`で個別operationのみ行い保持する。記事詳細の共有button (is:inline script、importできない) は同じ`shareUrlWithLang`相当のロジックを手動で複製した。
- **検証**: 新しいbrowser contextで`?lang=en`直接アクセス→即EN表示、`localStorage`未設定でのJA既定、`?q=`保持、`replaceState`によるback-navigation非消費、focus維持をE2Eで固定。既存の`about#reactions-privacy`や`detail copy action`のような、EN状態で別ページへ遷移するテストは、遷移後のURLに`?lang=en`が自動付与される前提へ更新した。
- **教訓**: 表示言語のような「共有可能であるべきUI状態」は、truthfulなURL contractを持たせる際、(1)優先順位 (URL > storage > default)、(2)同期方向 (URLを読むだけでなく書く)、(3)既存query保持、(4)履歴を汚さない同期方法 (replaceState)、を1つのcontractとして設計する。EN/JAの既定言語はURLをクリーンに保ち (paramを省略)、非既定言語だけを明示する設計にすると、既存のcanonical/SEO契約 (query無しのcanonical URL) を壊さない。

### LL-405: 過去に2回rejectされたUI要素の再導入は、視認性だけでなく可視breakpointの一致で判定する
- **事象**: Home Top-3の`.top-rank-sub`へ比較順rationale (「重要度→出典→経過時間の順で比較」) を追加する候補を検証した。1440px・1024px・901pxでは1行に収まり視覚的な破綻は無かったが、既存CSSに`@media (max-width:900px) { .top-rank-sub { display:none; } }`があり、900px以下 (ほぼ全モバイル・小型tablet) では既存の適格性説明文ごと非表示になることが判明した。
- **判断**: 同じ箇所へのrationale追加はLL-289 (Spotlight role copyの重複signal) とLL-319 (Top-3 reason rowのクラッター) で過去2回rejectされている。今回追加しても価値を得られるのはdesktopユーザーのみで、mobile-first persona (最重要ターゲットの1つ) には一切届かない非対称なtrust signalになる。追加による副作用 (誤ったdevice間の情報格差) がメリット (desktopでの理解向上) を上回ると判断し、実装をrevertして「document and reject」した。
- **教訓**: 過去に2回rejectされたUI要素 (2-strike) を再検討する際は、単に現在のviewportで見た目が壊れないかだけでなく、その要素が実際にどのbreakpointで表示されるか (`display:none`の既存rule) を必ず確認する。追加した情報がdesktop限定で表示され、それがtrust/理解に関わる内容である場合、mobile-first persona向けの等価な代替が無い限り、非対称な情報格差を生むため追加を見送る根拠になる。

### LL-406: 全feed一括分類のsourceはtitle+contentSnippetのINCLUDE/EXCLUDEルールで分割し、live+archive全corpusで検証する
- **事象**: `github-changelog` (category固定 `copilot`) と `google-developers` (category固定 `gemini`) がfeed全体を単一categoryへ一括分類していたため、Xcode runner、SSO/Settings、secret scanning、Dependabot、Visual Studio Subscription、GitHub Code Quality、GHES、npmのような無関係なGitHubプラットフォーム記事や、Google Pay決済・Sign in with GoogleセッションのようなGoogleの非AI記事が、それぞれCopilot/Geminiとして表示されていた。
- **根本原因**: `SourceDefinition.category`はsource単位の固定値で、`resolveCategory()`は`huggingface-blog`/`qiita-vscode`にだけper-entry override分岐を持っていたが、`github-changelog`/`google-developers`には無かった。両sourceとも実体は「複数トピックを扱うfeed」で、feed自体に`<category>`タグも無いため、title+contentSnippetのkeyword判定で分割する以外に手段が無かった。
- **対策**: `resolveCategory()`へ2branchを追加。`github-changelog`はcopilot/AI関連keyword (`copilot|gpt|gemini|gemma|claude|kimi|grok|openai|anthropic|mai-code|mcp|agents?|agentic|llm|opus|sonnet|haiku|ai credit|ai usage|ai adoption|model selection|models? in auto`) を要求するINCLUDE方式 (未match時はtech-news)、`google-developers`はGoogle Pay/Sign in with Google等の少数EXCLUDE方式 (未matchはgemini維持) にした。両方式ともlive+archive全192/58件のdeduped corpusで実titleを分類し、境界事例 (Claude Opus codename、AI credit、MCP entry内のGoogle Pay言及等) を手動検証してから確定した。既存artifactは`scripts/clean-source-noise.mjs --apply`で再分類し、canonical URL損失0・body損失0を確認した。`llm/llms`等7組のtag単数複数ゆれも`TAG_ALIASES`へ追加し、既存precedent (`agents->agent`, `benchmarks->benchmark`) と同様に多数派表記を正準形にした。
- **教訓**: feed全体を1つのcategoryへ固定すると、feedの話題が広いほど誤分類が蓄積する。`resolveCategory()`のper-source override分岐は既存のhuggingface-blog/qiita-vscode patternを踏襲し、新規sourceでも同じ場所に実装する。keyword判定はtitleのみ残る古いarchive entry (`contentSnippet`欠落) と、contentSnippetを持つ新しいlive entryの両方で機能する必要があるため、fixtureはlive50件だけでなくlive+archive全corpusをcanonical URLでdedupeしてから作る。tag alias同様、INCLUDE/EXCLUDEどちらの方式を選ぶかはfeedの話題分布 (大半が無関係 vs 大半が関連) で決め、既存artifactのmigrationとcanonical URL/body loss=0の検証を同じ変更に含める。

### LL-407: Worker deploy の edge propagation は immediate な /health 確認では判定できない
- **事象**: `tech-dashboard-harness` へ新 fingerprint (`sha256:32e93f...`) を deploy した直後、`wrangler deployments list` は当該 version を 100% と報告し、local dry-run bundle も新 fingerprint を含んでいたが、cache-busting query 付きの immediate `/health` 確認は依然として旧 fingerprint (`sha256:d5e68...`) を返し続けた。60 秒待って 5 回連続で確認したところ、すべて新 fingerprint に揃った。
- **根本原因**: Cloudflare の deployment API が 100% を報告した直後でも、release verifierからの`/health`は旧fingerprintを返し、60秒後には新fingerprintへ安定した。`/health`は`cache-control: no-store`を返し、unique queryでも再現したが、Cloudflare内部の正確な配信経路は観測できないため「全edge PoPの伝播状態」までは断定しない。このrepositoryにはrelease直後の観測差を扱う仕組みが無く、`scripts/check-production-health.mjs`の`validateBridge()` (毎時`worker-health.yml`が実行) と`scripts/run-publisher.ts`の`verifyBridgePublisherContract()` (毎時Publisher runのprecondition) はどちらもimmediateかつfail-closedな単発チェックのみだった。これは正しい設計 (R-027のrecurring checkはstale fingerprintを無期限に許容してはならない) だが、deploy直後に人間が同じsingle-shot確認を手動で行うと、短い観測差を「bundleが壊れている」と誤解しかねない。
- **対策**: `scripts/verify-worker-deploy.mjs` を新設し、`pollForFingerprint()` (fetch/sleep/clock を injectable にした pure helper) で bounded polling を実装した。既定は timeout 120s、interval 5s、requiredConsecutive 3 で、1 回の一致だけでは成功と判定しない (flapping 対策)。timeout 経過後も一致しなければ fail-closed で exit 1 にする (R-027 の意味論は維持)。各 attempt (fetch + body 読み取り) は `AbortController` と、残り予算だけを使う `setTimeoutImpl` (既定 `setTimeout`、test では injectable) への race で個別に bound し、attempt 開始前にも deadline を確認して残り予算を超えて sleep しないようにした (独立 review が「`timeoutMs` は attempt 完了後にしか確認されず、fetch/body 読み取りが hang すると無期限に block し得る」という gap を merge 前に検出し、修正した)。root `package.json` は critical path のため npm script alias は追加せず (追加すると fingerprint が drift する)、`node scripts/verify-worker-deploy.mjs` として直接起動する既存 script 群と同じ運用にした。`scripts/git-hooks/pre-push` の `RUN_WORKER_DEPLOY=1` 経路で `wrangler deploy` 成功後に非 blocking で実行するようにした (deploy 自体は既に成功しているため、propagation 待ちで無関係な push をブロックしない。`SKIP_WORKER_DEPLOY_VERIFY=1` で個別に skip 可能)。`check-production-health.mjs` と `verifyBridgePublisherContract()` は一切変更せず、両方とも immediate/fail-closed のまま維持することをコメントで明記した。
- **教訓**: 「deploy API が100%と報告した」と「release verifierの観測経路が新bundleへ安定収束した」は別の事実であり、後者はbounded pollingと連続成功条件を持つ専用ツールで確認する。ただし単一観測点の連続成功は全edge PoPの収束証明ではない。一方、無関係な原因 (自動化のscheduled precondition) を「propagation待ちだから」と安易にretry対象へ広げるとR-027のfail-closed契約が弱まるため、release時専用の確認とrecurringな自動チェックは明確に別のツール・別のsemanticsとして分離する。**「bounded polling」を名乗るhelperは、attempt間の経過時間だけでなく、各attemptが呼ぶI/O自体 (fetch、body読み取り) も明示的にboundしなければ、実際にはunboundedになり得る**。`await fetchImpl(...)`にtimeoutや`AbortSignal`を渡さないまま「timeoutMsでboundしている」と主張するコメントは、hangする実装やtest doubleに対して簡単に嘘になる。この種のgapはdeterministicな「fetchがresolveもrejectもしない」regression test (injectable timer/clockでreal waitなし) がないと検出しにくいため、bounded-retry helperには必ずそのようなテストを対にする。

### LL-408: 一時git repoへspawnするtestは親processのGIT_DIR等を明示的にcleanしないと、git hook内実行時にだけ落ちる
- **事象**: `worker/`差分判定のfail-closed修正を検証するintegration testが、`npx vitest run`単体実行や繰り返し再実行 (8回超) では毎回PASSしたが、実際の`git push`実行 (pre-pushフックが`npm test`を呼ぶ経路) の中でだけ1回failした。失敗内容は「genuineなworker/差分があるrangeなのに『差分なし』と判定された」という、テストの主張と正反対の結果だった。
- **根本原因**: git hook (pre-push/pre-commit等) はその子processへ`GIT_DIR`等のgit-repository-pinning環境変数を設定する場合があり、test内で`spawnSync("git", ...)`する際に`env`を明示cleanせず`process.env`をそのまま継承すると、その`GIT_DIR`が意図した一時repoではなく**外側の実repoの`.git`**を指してしまう。結果、一時repo用に作ったcommit・rangeが実repoの`.git`へ誤って解決され、`git diff --quiet`が想定と異なる結果を返す。通常のterminalから`npx vitest run`する分には`GIT_DIR`は未設定なので再現せず、`git push`のpre-pushフック経由で`npm test`を実行したときにだけ発現する、環境依存の低頻度flakeに見えた。`GIT_DIR="$(pwd)/.git" npx vitest run ...`で環境変数を強制注入すると、同じ失敗が確実に再現した。
- **対策**: `spawnSync`で一時repoへgitコマンドを実行する全箇所 (repo初期化・commit・rev-parseのrun helper、bash snippetを実行するrunner) を、`GIT_`prefixの環境変数を全て削除した`env`で起動するよう統一した (`tests/protected-branch-guard.test.ts`が既に持っていた`cleanEnv()`と同じ考えを、prefix一致で汎用化した`cleanGitEnv()`として実装)。`GIT_DIR`/`GIT_WORK_TREE`/`GIT_INDEX_FILE`を明示的に注入して再現し、修正後は再現しないことを確認した。
- **教訓**: 一時git repoへ`spawnSync`でgitコマンドを実行するtestは、親processの環境をそのまま継承しない。特にgit hook自身やCIのgit操作から呼ばれるtest runでは`GIT_DIR`/`GIT_WORK_TREE`/`GIT_INDEX_FILE`等が設定され得るため、一時repoを対象にする全てのgit subprocess呼び出しでこれらを明示的に取り除く。通常のterminal実行だけでPASSを確認しても、hookから呼ばれる経路での再現性は別途確認しないと見逃す。同種のtest helperをrepository内に複数作る場合は既存の`cleanEnv()`を横展開し、独自に環境継承する新しいhelperを増やさない。

### LL-409: child sessionからGit作業を引き取る前にprocess停止を実測する
- **事象**: child sessionへ停止指示を送り親がintegrationを引き取った後も、childのCopilot processが処理を継続していた。親がfollow-up commitを作成・pushした約1分後、childがbranchを以前のcommitへresetし、remote refとlocal branchを巻き戻して親のcommitをPR headから外した。
- **根本原因**: cross-sessionの停止messageは非同期であり、送信成功やsessionのidle表示をfilesystem/Git mutation停止の証拠として扱った。child worktreeのprocessとGit reflogを確認せず、同じbranchへ親とchildが時間差でmutationした。
- **対策**: childからGit作業を引き取る場合、停止指示後に対象session processが終了したこと、worktree statusとHEADが一定時間安定していることを実測してから親がmutationする。未commit成果を保持する必要がありarchiveできない場合は、対象child processのPIDを確認して停止し、worktreeを残す。親のcommit/push後もremote refとreflogを再確認する。
- **教訓**: sessionが別worktreeでもbranch/indexの所有権はmessageだけでは移らない。handoffは「指示した」ではなく「旧owner processが停止し、Git stateが安定した」時点で成立する。parent takeover、child resume、automationを同じbranch上で重ねず、ownerを1つに固定する。

### LL-410: 静的buildが知り得ないruntime bindingは同一origin read-onlyのbooleanだけendpointで確認する (LL-100再発込み)
- **事象**: 匿名いいねが`PUBLIC_TURNSTILE_SITE_KEY`未設定で完全に隠れて見えるproduction監査に対し、D1 binding・HMAC secret・Turnstile secretの各readinessを値を一切出さずtruthfulに確認する手段がなかった。実装中、新設した`.reaction-config-flag-list`にも`display:flex`を付けたため、LL-100と全く同型の「authorのclass display指定がUAの`[hidden]{display:none}`を打ち消し、`hidden`属性のtoggleが効かない」バグを自分で再発させ、Playwright E2Eで検出した。
- **根本原因**: Astro `output:"static"`はbuild時にCloudflare Pages Functionのruntime binding (D1・secret) へ一切アクセスできず、`data/index.json`由来の`/metrics.json`もharness/worker生成物なのでPages Functionのbindingを知り得ない。この2つのartifactのどちらにも「configured」を書けないため、read-onlyかつboolean-onlyの新しいsame-origin runtime endpoint (`GET /api/reactions/config`) を追加する必要があった。加えて、`hidden`属性でtoggleするlistへ新規にauthor CSSで`display`を指定する際、LL-100を読んでいたのに同じ罠を踏んだ。
- **対策**: `web/functions/_shared/reactions.ts`に`evaluateReactionConfig(env)`(D1 binding・HMAC secret 32文字閾値・Turnstile secret・public site keyのboolean 4つ + aggregate `configured`のみを返し、値は絶対に返さない)と`handleGetReactionConfig`を追加し、静的route `web/functions/api/reactions/config.ts`をmount。HMAC 32文字閾値は`requireSecret`と共有の`hasMinLength()`へ集約し、fail-closed gateとconfig health checkの判定基準を単一化した。Status側は`web/src/lib/reaction-config-health.ts`(pure derivation、tone は`ok`/`neutral`のみでERR/WARNは絶対に使わない — 安全にdegradeする任意機能だから)と`web/src/lib/reaction-config-client.ts`(6秒timeout・malformed payload guard・例外を投げないbounded fetch)を新設し、SSRは neutral な「確認中」を出し、progressive enhancementで「設定済み(ok)」「未設定(neutral、欠落項目をJA/ENで列挙)」「確認できません(neutral、未設定とは別文言)」の3状態へ解決する。`.reaction-config-flag-list[hidden]{display:none}`を明示追加してLL-100の再発を修正した。
- **教訓**: 静的siteのbuild-time artifactが原理的に知り得ないruntime-onlyな設定状態 (D1/secret bindingなど) は、値を返さないboolean-onlyのread-only same-origin endpointをprogressive enhancementで読む以外に真実を得る方法がない。表示は「未設定」と「確認不能 (endpoint未到達)」を必ず区別し、安全にdegradeする任意機能はabsence/未到達をERR/WARNにしない。`hidden`属性でtoggleする要素へ新しくauthor CSSの`display`ルールを書くときは、既存LLを読んでいても機械的にLL-100の罠を踏み得るため、`[hidden]{display:none}`の明示ペアを追加した直後に実ブラウザ (Playwrightの`toBeHidden()`) で検証する。fail-closedな閾値判定 (HMAC 32文字など) はgateとhealth checkの両方で同じhelperを共有し、判定基準がdriftしないようにする。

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

### LL-413: modal dialog の外に見せた操作面は backdrop 越しに再操作できない
- **事象**: 390x844 の mobile viewport で `#site-menu` を `showModal()` すると、下部 tabbar に見えている唯一の Menu button を再度押して閉じられなかった。dialog sheet 自体は tabbar の上で止まっていたが、button の中心を `document.elementFromPoint()` で調べると dialog/backdrop が返った。
- **根本原因**: modal `dialog` は top layer と viewport 全体の backdrop を生成し、dialog 外の tabbar を inert にする。通常の document stacking context にある button を z-index だけで上げても top layer/backdrop より前面には出せないため、見た目だけでは操作契約を回復できない。
- **対策**: mobile Menu の実 button を開いている dialog の child へ一時的に移し、元の grid cell は placeholder で保持する。placeholder の実測 rect を dialog 内の button に適用するため、元の 5 action tabbar geometry を保ったまま、top layer 内で同じ button を pointer/touch toggle として使える。close 時は DOM を復元し、Escape/backdrop の native close では opener へ focus を戻す。`matchMedia("(max-width: 720px)")` の change では responsive layout を待って dialog を閉じ、変更後に visible な trigger を選んで focus を戻す。E2E は center hit test、同一 button の toggle close、sheet/tabbar の境界、focus containment、Escape/backdrop と breakpoint transition の focus restoration、横 overflow を同時に確認する。
- **教訓**: native modal overlay と固定 navigation を共存させるとき、modal 外の visible control を「重なって見えるから操作できる」と見なさない。interactive control を top layer の owned subtree へ移すか、非 modal primitive の keyboard/inert contract を明示的に実装する。portal した control は responsive breakpoint をまたいで残さず、`elementFromPoint()` と実際の pointer click、viewport 変更後の focus を regression test に入れ、z-index の見た目だけで合格にしない。

### LL-414: crawl discovery は仕様書や配信側の robots 補完ではなく build artifact と route parity で保証する
- **事象**: 本番は Cloudflare managed content signal 付きの `/robots.txt` を 200 で返していたが Sitemap directive が無く、`/sitemap.xml` と `/sitemap-index.xml` は branded 404 を返していた。一方、計画仕様には `@astrojs/sitemap` で自動生成すると記載されていたが、実 dependency、Astro integration、endpoint、build test は存在しなかった。
- **根本原因**: robots.txt が配信されていることと、検索 crawler が canonical route を発見できることを同じ完成条件として扱い、計画文書を build artifact の証拠にしていた。また live、warm、cold、低頻度tag、各paginationの生成条件が複数の `getStaticPaths()` に分散しているのに、crawl対象との parity を検証するcontractが無かった。
- **対策**: web自己完結の `lib/sitemap.ts` が実際の `data.ts` / `archive.ts` の route helperと定数を再利用し、live+warm detail、生成対象tag、カテゴリ・Timeline pagination、Archive月を列挙する。serializerはcanonical origin、query/hash/external排除、XML escape、unique化、50,000 URL / uncompressed 50 MBをbuild import時にfail-closedで検証し、truthfulな更新時刻を証明できないため`lastmod`は省略する。`robots.txt.ts`も`SITE_URL`を参照してSitemap directiveを出し、Cloudflare managed content signal自体はsourceから推測して複製・削除しない。unitで全route family parityとlimitを、built previewのPublisher E2Eで200/content-type/既存404を固定する。
- **教訓**: sitemap/robots/feedのようなcrawler向け公開面は「設定予定」やedgeの自動応答を実装証拠にせず、production build成果物のstatus・content-type・本文と未知routeの404を同時に検証する。高cardinality SSGでは別の巨大route registryを作らず、実 `getStaticPaths()` と同じ集合・閾値helperを共有し、addressability tierや生成閾値が変わったときの差分をroute parity testでfail-closedにする。
- **follow-up (独立レビューで発覚した cold detail 混入)**: 初版は sitemap と記事 `getStaticPaths()` の双方が `ALL_ENTRIES` を無条件に addressable とみなし、live index に残る `archiveTier:"cold"` 132件へ個別 detail route と sitemap URL を生成していた。さらに parity test も同じ無条件の `ALL_ENTRIES` から期待値を作ったため、実装と期待値が同じ誤りを共有してPASSした。JSONをimportしない `detail-addressability.ts` に untiered live / hot / warm を許可し cold / dropped を拒否するpredicateとdedupe collectorを抽出し、記事route、sitemap、indexed detail tag recoveryが同じhelperを同じ入力集合へ適用するよう統一した。testはpure synthetic tier表に加え、実artifactのcold全IDがsitemapに無いこと、代表hotとarchive-only warmがあること、built previewでhot/warm=200・cold=404を独立に確認する。
- **教訓 (follow-up)**: route parity testの期待集合をproduction codeと同じ未検証collectionから作ると、collection自体の過包含を検出できない。tier/visibility contractは、(1) JSON-free pure policyのsynthetic境界test、(2) 実artifactで禁止tierを全件negative assertion、(3) 代表許可tierのpositive assertion、(4) built HTTP status、の独立した4層で固定する。`ALL_ENTRIES`のような名前を「全件addressable」と読み替えず、route生成前に明示policyを通す。
- **follow-up (detail 404 を消しても inbound link が残った)**: cold detail route を削除した後も、一覧 component と記事内の関連・前後 link が `entryHref()` や `/e/${id}/` を無条件に描画し、生成済み `/page/53/` から cold ID `11f7a942f92bd4c4` の 404 へ到達できた。また unit の sitemap 期待値は各 `getStaticPaths()` の pagination 式を複製しており、同じ式の drift を実 build に対して検出していなかった。
- **対策 / 教訓 (follow-up 2)**: JSON-free `entry-destination.ts` が addressability policy を再利用し、untiered / hot / warm を内部 detail、cold / dropped を canonical source として全 reader-facing entry link に適用する。pagination と canonical path は `route-inventory.ts` を sitemap と Astro route で共有する。さらに production build 後に sitemap path と実 `dist/**/index.html` の canonical non-redirect inventory を双方向比較し、redirect-only sitemap 混入と全生成 HTML の内部 detail link が実在する route を指すことを固定する。shared helper の unit parity だけを実 artifact parity の代用にせず、browser で cold listing card の source destination と代表 hot / warm の内部 destination も確認する。
- **follow-up (archive-only ID と new-tab intent の見落とし)**: 初版の build validator は禁止IDを live `data/index.json` の cold / dropped だけから作ったため、月別 Archive にしかない cold ID を検査できなかった。また cold link を source URL へ切り替えて `target="_blank"` にしたが、リンク先が新規tabで開くことを icon と accessible name のどちらにも一貫して示していなかった。
- **対策 / 教訓 (follow-up 3)**: validator は tier collection を再構築せず、canonical HTML 内の同一origin `/e/{id}/` hrefを正規化し、生成済み canonical detail route 集合に存在することを一般不変条件として検証する。fixtureはarchive-onlyの存在しないIDを必ず失敗させ、hot/warm実在routeを許可する。新規tabのentry destinationは共通 `ExternalLinkHint` を使い、visibleな装飾icon `↗` (`aria-hidden`) と、現在のJA/EN表示に対応するvisually-hidden補足をリンクのaccessible nameへ含める。internal linkにはhintを出さず、desktop/mobileと両言語をbrowserのaccessibility treeで検証する。
- **follow-up (相対 href の base と external rel の drift)**: validator が全 href を origin root (`/`) 基準で解決していたため、nested canonical HTML の `../` / `./` link は browser と異なる path として評価された。また共通 destination と EntryCard が `rel` literal を別々に持ち、既存の `noreferrer` を落とした。
- **対策 / 教訓 (follow-up 4)**: build validator は各 `dist/**/index.html` に対応する trailing-slash canonical route を document base URL として `new URL(href, documentUrl)` で解決し、nested parent/dot relative、root-relative、absolute same-origin、query/hash-only、HTML entity を独立fixtureで固定する。external entry の rel は `EXTERNAL_ENTRY_REL = "noopener noreferrer nofollow"` を唯一の値とし、EntryCard override もそれを消費する。internal hot/warm は target/rel属性を持たないことをunit/browser双方で確認し、URL resolverやsecurity属性の literal をcallsiteへ複製しない。
- **follow-up (regex は HTML parser ではない)**: quote 前提の href regex は unquoted 属性と decimal/hex numeric entity を見落とし、script/style/comment 内の `href=...` 文字列を実 link と誤認した。URL の base だけ browser と揃えても、attribute tokenization と character-reference decoding が browser と異なれば build invariant は false negative / false positive の両方を持つ。
- **対策 / 教訓 (follow-up 5)**: web lock に既存の `parse5@7.3.0` を明示 devDependency として宣言し、validator は各 HTML を標準 parser で document tree にして、実 element の decoded `href` 属性だけを巡回する。HTML/SVG 等の foreign node でも `attrs` / `childNodes` の存在を型形状で確認し、script/style/comment text は自然に除外する。quoted/unquoted、named/decimal/hex entity、malformed recovery、relative/absolute/protocol-relative/external、fake textを独立fixtureで固定し、HTML構文をregexで再実装しない。
- **follow-up (共通 affordance の適用漏れ)**: cold/dropped card の source destination には `ExternalLinkHint` を適用したが、既存の detail source CTA と `SourceDisclosure` は hand-written `aria-hidden` arrow のまま残り、visible icon はあるのに accessible name へ新規tab intentが入らなかった。docs の「source link」contractを新規変更callsiteだけの検査で保証したため、同じ target/rel policy を持つ既存callsiteを見落とした。
- **対策 / 教訓 (follow-up 6)**: `target="_blank"` と `EXTERNAL_ENTRY_REL` を持つ全 source CTA は visible/SR affordance も同じ `ExternalLinkHint` に統一し、callsite固有の arrow は削除する。E2E は detail CTA と disclosure link の JA/EN accessible name、active hintが1個だけvisible、rel、さらに disclosure trigger・copy action・internal entry linkがnew-tab警告を持たないことを個別に確認する。共通policyを導入するときは新規callsiteだけでなく属性検索で既存consumerを全件棚卸しする。

### LL-415: text LCP最適化はspeedだけでなくAX treeを比較し、安全なresource削減を選ぶ
- **事象**: 390x844、Fast 3G、4x CPUのproduction traceでHomeのLCPはTickerのtext `span.tb-title.i18n-ja`となり、1,532-2,395msのうち96.5%以上がelement render delayだった。AdSense遮断では改善せず、fold外cardへ`content-visibility:auto`を適用した比較は一部runでLCPを短縮したが、Chromium accessibility treeのheadingが35件から8件へ減り、後続記事のtitleとtrust情報がscroll前に見えなくなった。
- **根本原因**: performance比較をDOM、keyboard、find-in-page、CLSだけで評価し、assistive technologyが参照する初期AX treeを同じacceptance criteriaへ含めていなかった。一方、Google Fontsのrender-blocking stylesheetはInter 5 weightとNoto Sans JP 4 weightを要求し、network dependency treeで多数の日本語subset requestを作っていた。
- **対策**: semantic articleへの`content-visibility:auto`案を撤回した。AdSenseを同条件で遮断した上でGoogle Fontsだけを遮断する3run比較では、LCP中央値が1,584msから880msへ44%短縮し、AX heading数は35件のまま維持された。PortalからGoogle Fonts stylesheet/preconnectを除去し、bodyとSVG thumbnailをsystem font stackへ統一する。E2Eは外部font link/request不在、system fallback、390/768/1280pxのoverflowを固定する。
- **教訓**: text LCPでTTFBが低い場合、画像preloadやDOM非表示を推測で追加せず、同条件のA/BとAX treeを同時に測る。`content-visibility:auto`はDOM textやTab移動を保っても初期AX treeからsemantic contentを外す場合があるため、reader-facing feedへ適用しない。外部fontのようにaccessibility semanticsを変えずcritical requestを削減できる案を優先し、LCP中央値、network、AX件数を同じrelease gateにする。
- **follow-up**: macOSで`system-ui`を先頭にしたstackは全122件E2Eを通ったが、Linux CIでは721pxのHeader/Top-3 overflow、390pxの`Agent Frameworks` clip、Featuredのfirst-view 8px超過、320pxのcompact tagline 2行化が再現した。OS既定fontのmetricsを同一と仮定したことが原因だった。LatinはArial/Liberation互換を先頭に固定し、日本語はHiragino/Yu Gothic/Meiryo/system fallbackへ流すstackへ変更した。Linuxで残ったfirst-view差はtouch targetや本文を削らず、mobile Hero paddingの既存下限を維持しながらpriority見出しの非操作paddingを合計8px圧縮し、compact taglineは意味を保った短文へ変更してnowrapで隠さず1行へ収めた。外部font削減はnetwork gateだけで完了にせず、Linux CIの境界幅・first-view・label clipを必須とする。

### LL-416: privacy controlは目的別dependencyと実際のtransport・retentionを分離する
- **事象**: current-browser匿名いいね削除が、D1とHMACだけで実行できる処理なのにTurnstile secretまで要求し、mutation検証が未設定だと利用者自身の削除controlも停止していた。privacy copyも表示言語と検索がshareable URLへ入ること、D1のactive identity・票・rate-limit行に自動削除期限がないことを明記せず、localStorageとbrowser内検索だけを説明していた。
- **根本原因**: 匿名いいねserviceの「mutationに必要な全dependency」をidentity cleanupにも一括適用し、機能別のpurpose limitationをserver gateへ反映していなかった。client側ではbrowser storage、URL query、delivery request、第三者request、server-side retentionを別のdata flowとして棚卸しせず、局所的な実装説明をprivacy disclosureへ流用していた。
- **対策**: reaction serviceをD1+HMACのidentity storeと、そこへTurnstileを加えるmutation serviceへ分離し、same-origin DELETEはcookie不在ならbinding不要で冪等、cookieありならD1+HMACだけでactive identity・票・rate-limit行を削除するようにした。privacy pageはversioned explicit opt-in、production custom-domain gate、`?lang`/`?q`/`?tag`/`?entry`/`?category`/`?ids`のdelivery visibility、外部media、localStorage、Cookie、D1の自動期限なし、第三者policyをJA/ENで明示し、保存不能・削除失敗・44px/focus/active-languageを実ブラウザで検証する。
- **教訓**: privacy controlは「同じfeatureに属する」だけでdependencyを共有させず、collect、verify、store、deleteの各目的に必要な最小dependencyへ分解する。privacy disclosureは「localに保存した値」だけでなく、URLへ反映されるstate、通常の配信request、外部resource request、自動削除の有無をdata flowごとに確認し、未観測や未実装の保持期限を推測で約束しない。削除controlはoptionalなmutation verificationが停止していても、削除に必要なstorageとidentity keyが利用可能なら実行できるようにする。

### LL-417: identity削除と並行POST/PUTはactive identityへfail-closedに接続する
- **事象**: 匿名いいねDELETEが既存の票とrate-limit行を削除しても、Turnstile検証済みの並行PUTがDELETE後に`setLiked()`へ到達すると、失効済みCookieのhashで票とrate-limit行を再生成できた。初期修正後も、同時進行のidentity POSTがDELETE後にactive row不在を検出すると、同じrequest内で別UUIDとidentityを即時再生成できた。`article_likes`のprimary keyは`(article_id, voter_hash)`順で、current-browser削除の`WHERE voter_hash = ?`もfull-table scanだった。
- **根本原因**: browser cookieのhashが現在もactiveかをserver-side storageで表現せず、rate-limit更新、票変更、identity作成、identity削除を別々のD1 transactionとsuccess-shaped fallbackへ分けていた。削除APIの成功と、進行中POST/PUTのcommit可否を同じidentity stateへfail-closedに接続していなかった。
- **対策**: `reaction_voters` active identity tableと`article_likes(voter_hash)` indexをmigrationで追加し、既存票/rate-limit hashをbackfillする。identity bootstrapはcookieなしのrequestだけが新しいidentityを作成する。active rowが無い既存Cookieを受けたPOSTは`409 identity_required`とcookie失効を返し、同じrequestでは再生成しない。PUTはactive identity確認、rate-limit更新、票変更、count読込を1つのD1 batch transactionへまとめ、DELETEはactive identity、全票、rate-limit行を別の1 transactionで削除する。DELETEが先行した並行POST/PUTはともに`409 identity_required`となり、dataを再生成しないrace testと実SQLite query planで固定する。
- **教訓**: user-triggered deletionは「現在あるrowを消した」で完了にせず、in-flight writeが削除後に再生成できないcommit gateを持たせる。匿名cookieのようにclient側だけでidentityを表す設計では、server側に最小のactive identity stateを置き、mutationとdeleteをそのstateへ条件付ける。削除queryは実行計画まで確認し、privacy control自体がunbounded scanやabuse surfaceにならないreverse indexを用意する。

### LL-418: consent撤回は全tabの実行済みscriptと永続的なreturn pathまで閉じる
- **事象**: AdSenseを許可後に別tabで広告を拒否しても、storage listenerはstate表示だけを更新し、既に実行済みのAdSenseを止めなかった。同一tabのreloadはfocusを`body`へ落とした。さらにmobileではpromptとfooterが非表示になった後、MenuにPrivacyが無く、広告選択や削除controlへ戻れなかった。短いviewportのfixed promptと展開した削除confirmationも主contentやtabbarへ重なった。
- **根本原因**: consent stateをlocalStorage recordとDOM表示だけの問題として扱い、実行済み第三者scriptのunload、cross-tab propagation、reload後focus、決定後の再到達性、fixed UIとのgeometryを同じstate transitionへ含めていなかった。
- **対策**: storage eventでstateがallowed以外へ変わりAdSense loaderが存在するtabはreloadし、操作tabはone-use session markerでsettings buttonへfocusを戻す。Privacyをmenu-owned secondary destinationへ追加し、mobile promptはfixed overlayではなくcontent前のinline surfaceにする。削除confirmationとerror statusはreduced-motion対応のsafe scrollでtabbar上へ収める。production-hostの2tab撤回、focus、375px geometry、Menu再到達をE2Eで固定する。
- **教訓**: optional third-party consentの撤回は将来のloadを止めるだけでなく、現在のdocumentで既に起動したscriptをどう停止するかを定義する。choice surfaceを閉じた後も同じcontrolへ戻れる永続navigationを残し、reload、cross-tab、focus、mobile safe areaを1つのconsent lifecycleとして検証する。

### LL-419: package feed proxy 由来のlockfileはresolved hostとintegrity algorithmをpublish前に正規化する
- **事象**: Astroのsecurity upgradeを通常の`npm install`で適用したところ、環境のnpm registryが`packagefeedproxy.microsoft.io`を指していたため、新規lock entryの`resolved`が`ms-feed-*.pkgs.visualstudio.com`、`integrity`がSHA-1になった。直接`registry.npmjs.org`を指定した再生成はnetworkで`ENOTCONN`となり、repositoryのHTTPS npmjs + SHA-512 provenance contractをそのまま満たせなかった。
- **根本原因**: npm proxyはupstream packageを取得できる一方、lockfileへproxy固有URLとSHA-1 metadataを書き込む。`--registry`を指定しても、直接registryへのnetwork pathが利用できない環境ではlockfile生成自体が停止する。
- **対策**: manifest resolutionとtarball取得は設定済みproxyを利用し、各tarballの実bytesからSHA-512を再計算して、同じpackage pathのcanonical `https://registry.npmjs.org/...` URLへlockfileを正規化した。全lock entryについてHTTPS、host、SHA-512を検証し、`npm ci`でbytesとintegrityが一致することを確認する。
- **教訓**: dependency updateではaudit 0件だけでなくlockfile provenanceを別gateとして扱う。企業proxyを無理に迂回せず、upstreamと同一のtarball bytesを取得できる場合はcontent hashを自ら検証してcanonical metadataへ正規化し、最終的に`npm ci`で再現性を証明する。proxy URLやSHA-1をそのままcommitせず、直接registryへ到達できないnetwork failureをsecurity contractの緩和理由にしない。

### LL-420: Astro client scriptのgeneric arrowはstrict compilerでTSX tagと解釈され得る
- **事象**: Astro 6から7へのsecurity upgrade後、`Portal.astro`のclient scriptにあった`const withDeadline = <T>(...) =>`がRust compilerでHTML tag開始として解釈され、`Unexpected token`でproduction buildが停止した。root typecheckとunit testはこのtemplate compile errorを検出しなかった。
- **根本原因**: `.astro`内のclient scriptはTypeScriptを含められるが、単一generic parameterのarrow syntaxはJSX/HTMLと曖昧である。旧compilerが受理していた曖昧構文をAstro 7のstrict parserが拒否した。
- **対策**: TSXのdisambiguation syntaxである`<T,>`へ変更し、Web treeの`.astro`にあるgeneric arrowを全量検索した。production Astro buildとfull Playwrightを実行してruntime互換性まで確認した。
- **教訓**: Astro major upgradeではtypecheckだけで互換性を判断せずproduction buildを必須にする。`.astro`内のgeneric arrowは`<T,>`またはfunction declarationを使い、`<T>(...) =>`の曖昧構文を残さない。

### LL-421: document-startのCLS probeはDocumentを監視し、geometryを最初のanimation frameで採取する
- **事象**: 広告同意promptのpre-paint回帰testで、`addInitScript()`直後に`document.documentElement`へMutationObserverを付けるとobserverが動かず、DOM挿入直後の`getBoundingClientRect()`はpromptが初回layoutへ参加していても高さ0を返した。
- **根本原因**: document-startでは`documentElement`が未確立の場合があり、DOM nodeの挿入通知時点はstyle/layoutが確定した最初のpaint機会より早い。DOMへ存在することと初回layout geometryが確定したことを同じ時点として扱っていた。
- **対策**: observerは常に存在する`Document`を監視し、対象nodeと操作要素が揃った後の最初の`requestAnimationFrame()`でcomputed displayとgeometryを採取する。CLSはdocument-startでPerformanceObserverを開始し、layoutが複数frame安定した後に`takeRecords()`を含めて評価する。
- **教訓**: first-paint UIの回帰testはDOM挿入、style/layout確定、paint後のshiftを別の観測点として扱う。document-startで未確立nodeへobserverを付けず、初回geometryはanimation frame、CLSはbuffered PerformanceObserverと安定frameで検証する。

### LL-422: `hidden`をCSSだけで上書きするとclient failure時にvisible+inertのdead UIを作る
- **事象**: 同意promptの初回layoutを予約するため、root data属性がvisibleなら`[hidden]`要素へ`display:grid`を適用した。deferred client bundleが失敗するとpromptは画面に見える一方、DOM上は`hidden inert`のままでbuttonを操作できない状態になった。
- **根本原因**: 見た目のdisplayとHTMLのhidden/inert semanticsを別々の実行経路へ分け、CSS stateだけを初回paintへ先行させた。client JavaScriptが必ず実行されることを操作可能性の前提にしていた。
- **対策**: prompt markup直後のparser-blocking inline scriptが実際のhidden/inertを初回paint前に設定し、deferred client未実行時にも選択を保存できる最小fallbackを所有する。fallbackは広告scriptを読み込まず、clientがreadyなら既存delegated handlerへ処理を譲る。inline parserはshared `parsePrivacyConsent()`と全record境界を実browserで照合する。
- **教訓**: 初回paintの状態をCSSで先行させる場合でも、visible、focusable、operableの3契約を同時に満たす必要がある。`hidden`/`inert`をauthor displayで打ち消して見た目だけを変えず、client bundle failureを実際に遮断してdead controlとpremature trackingが無いことを検証する。

### LL-423: static HTMLのquery状態はclient更新だけではsocial crawlerへ届かない
- **事象**: `?lang=en`でUIと`meta[name=description]`はclient-sideに英語へ切り替わったが、Homeと記事のOpen Graph・Twitter metadataは生成HTMLに無いか日本語固定で、JavaScriptを実行しないsocial crawlerは英語previewを取得できなかった。
- **根本原因**: static hostingではquery違いが同じHTML fileへ解決され、`history.replaceState`やclient DOM mutationはcrawlerが最初に受け取るresponse bodyを変更しない。既存の共有URL言語contractをcrawler-visible metadata contractと同一視していた。
- **対策**: canonical static pageへJA/EN値を持つlocalization markerを1組だけ生成し、Home・記事詳細の`?lang=en` requestだけをPages Functionでhead限定変換する。canonical linkと本文は変更せず、default requestはstatic responseをそのまま返し、required metadata欠落時はfail-closedにする。
- **教訓**: queryで表すshareable UI stateをsocial previewへ反映する場合、client scriptの表示結果をcrawler responseの証拠にしない。別static routeまたはboundedなserver-side response変換が必要であり、generated HTML、edge transform、canonical、重複tag、non-JavaScript responseを別々に検証する。

### LL-424: HTML opening tagを`[^>]*`で抽出するとquoted属性内の`>`で壊れる
- **事象**: 英語descriptionに`langgraph>=1.2.2`を含む実記事で、Pages Functionのhead局所化がmeta tagを途中までしか抽出できずHTTP 500になった。
- **根本原因**: opening tagを`<meta\b[^>]*>`で抽出し、quoted属性値に含まれる`>`をtag終端として扱っていた。synthetic fixtureと代表記事だけではこの実corpus境界を検出できなかった。
- **対策**: quote stateを追ってopening tag終端を探すbounded scannerへ置き換え、`>`を含むfixtureと生成済み全記事HTMLをactual route handlerへ通す回帰testを追加した。
- **教訓**: HTML属性を含むtag全体を`[^>]*`の正規表現でparseしない。生成HTMLの限定変換でもquote-aware parser/scannerを使い、代表例だけでなく全生成corpusを通してfail-closed変換の到達性を確認する。

### LL-425: bounded social descriptionは文字数sliceより完全文を優先する
- **事象**: productionの英語social descriptionが160文字目で`This `まで露出し、直前に収まっていた完全文より読みにくい共有previewになった。
- **根本原因**: metadata helperがUTF-16の`slice(0, 160)`を使い、文・単語・grapheme・HTML entityの境界を検証していなかった。
- **対策**: Unicode code pointで160文字を測り、収まる最長の完全文を優先し、完全文が無い場合だけword/grapheme境界で省略記号を付ける共通helperと実production fixtureの回帰testを追加した。
- **教訓**: bounded reader-facing copyは非空・最大長だけで合格にせず、sentence completenessとUnicode/serialization境界を実corpusで検証する。
- **follow-up**: `Intl.Segmenter`も`.NET`の先頭period、`U.S.`のdotted initialism、`Dr.`の略語後を文境界として返すため、segment候補をそのまま完全文とみなさず前後tokenで再検証する。decimalと通常の文末を同時にfixture化し、false boundaryの拒否が正しい文境界を消さないことも固定する。
- **follow-up 2**: `U.S.`直前の`the/a/an`や直後のall-capsを一般化した継続判定は、`The company operates in the U.S. Microsoft announced ...`のような正しい文末まで消す。曖昧な固有名詞を構文推測で結合せず、実corpusで確認した`SEC`と`Department`などの高信頼継続語だけを明示し、任意のproper nounが始まる次文をnegative fixtureで保持する。

### LL-426: 見た目で覆われたcontrolはTab・pointer・AXから自動的には消えない
- **事象**: 390x844と375x667で固定Searchの閉じるボタンがJA/EN言語切替と1,848平方CSS px重なり、言語ボタンの中心hit targetは閉じるボタンになった。一方、背面のJA/ENはvisible判定、Tab順、accessibility treeに残っていた。
- **根本原因**: 固定overlayをviewport端へ配置しながら、同じHeader内の既存controlとの矩形交差とhit-testingを検証していなかった。z-indexで見えなくなっても、背面controlのfocusabilityとaccessibility semanticsは変わらない。
- **対策**: 980px以下のSearchは実測したvisible Header下端から8px下へ配置し、375/390/720/721pxでSearch、閉じる、言語切替、全Header controlのDOMRect非交差、中心hit target、44px操作面、Tab/Shift+Tab、AX snapshot、言語切替、focus復帰、overflowをE2Eへ固定した。
- **教訓**: overlayの回帰検証はz-indexとスクリーンショットだけで終えない。covered controlが無いことをDOMRectと`elementFromPoint()`で確認し、覆う設計を採る場合はfocusable要素へ`aria-hidden`だけを付けず、`hidden`または`inert`を実際の操作状態と同期する。両controlを残す場合は双方が可視・操作可能であることをTab順とAX treeまで実測する。

### LL-427: fixed overlayを移動したら子panelのviewport予算も再計算する
- **事象**: SearchをHeader下へ移動してcontrol重なりを解消した後も、tabletの検索結果panelは旧`max-height:520px`を維持した。721x600 Homeではpanelがy=144..664、721x667 breadcrumb pageではy=180..700となり、内部scrollを末尾まで進めても最後のresultがviewport外へ残った。
- **根本原因**: fixed overlay本体のtopだけを変更し、absolute child panelの最大高を新しいtopとviewport残余高へ接続していなかった。既存E2Eも721x844だけで、短いtablet heightを検証していなかった。
- **対策**: tablet result panelを`100dvh - --search-overlay-top - Search control高 - panel gap - viewport clearance`へclampし、721x600 Homeと721x667 breadcrumb routeで末尾まで内部scrollした後のpanel/last result座標、focus、44px操作面、overflowを固定した。
- **教訓**: fixed/sticky overlayの位置を変えた場合、親の非交差だけで完了にしない。子のdropdown/listbox/dialog本文が使える残りviewport高も同じ位置変数から導出し、幅breakpointに加えて実際に短いheight、深いrouteの追加Header行、内部scroll末尾をDOMRectで検証する。

### LL-428: Playwright testからJSON-backedなWeb data moduleを直接importしない
- **事象**: CategoriesのE2Eでcanonical `ARXIV_ENTRIES` / `RESEARCH_ENTRIES`を直接参照するため`web/src/lib/data.ts`をimportしたところ、Playwright runnerのNode ESM評価が`data/index.json needs an import attribute of type: json`でtest収集前に停止した。
- **根本原因**: VitestとAstro buildはJSON importを処理できる一方、Playwright設定下のNode ESM loaderはJSON-backed moduleを同じ変換経路で評価しない。production collectionの再利用をtest runnerのmodule互換性と同一視していた。
- **対策**: canonical collection利用はsource contractで固定し、browser E2EはSSRが出力した動的`data-entry-count`とreader-facing text、href、geometryを検証する。lane分離の集合契約はJSON非依存fixtureでproduction helperをunit testする。
- **教訓**: browser E2Eからbuild-time JSONをimportするmoduleを直接読み込まず、純粋なJSON非依存helper、source contract、生成DOMのmachine-readable属性へ責務を分ける。test収集時のloader failureと製品runtime failureを混同しない。

### LL-429: decision slot は source だけでなく同一発表の話題重複を除外する
- **事象**: production相当dataのHomeで、SpotlightとTop 3の4枠中3枠が、AWS、Anthropic、The Vergeという異なるsourceからのClaude Opus 5発表記事だった。Dev LeadとAI Researcherの独立persona監査が同じ根本原因をHighとして報告した。
- **根本原因**: priority選定はentry ID、source、categoryの占有上限だけを持ち、異なるsourceが同じモデル発表を扱う場合のevent identityを比較していなかった。source diversityは満たしても、読者が比較できる話題の幅は増えていなかった。
- **対策**: explicit `clusterId`を優先し、fallbackでは収集元の原題で発表語とversion付きmodel identityが近接するheadlineだけを保守的に同一topicへ正規化する。生成titleの言い換えは採否へ使わず、原題に料金、移行、チュートリアル、分析などの実用・評価intentがある場合もclusterしない。version後のvariantはclosed allowlistへ限定せず、前置詞や発表語までの最大3 tokenをtopic identityへ含め、Pro/Flash Cyber、mini、Coder/VL、Deep Think、model sizeを別話題として保持する。model名が先に来る場合は発表語より後ろが空または一般提供を示す短い語だけの文末型に限定する。発表語が先でもmodel後にnative audio、computer use、coding agent、個別platformでのavailabilityなどが続く場合は機能・提供先の別話題として保持する。SpotlightのID/source/topicを除外してから候補上限を適用し、Top 3内もtopicを重複させず、source/category制約を緩和するfallbackでもtopic制約だけは維持する。実Opus 5の3表現、料金・分析記事、別variant、model機能発表の非cluster、現行dataの4枠topic uniquenessをunit/E2Eへ固定する。
- **教訓**: decision-criticalな複数枠の多様性は、entry、source、categoryだけでは保証できない。同じeventを複数mediaが報じるdashboardでは、high-confidenceなevent identityを独立したselection contractにし、fallbackで再導入しない。汎用token類似だけで過剰clusterせず、明示clusterまたはversion付き発表のように根拠が十分な場合だけ適用する。

### LL-430: SSG endpointのresponse headerは静的artifactへ保持されない
- **事象**: Astroの`ads.txt.ts` routeはunit実行時に`text/plain; charset=utf-8`を返したが、production build後のpreviewは生成済み`ads.txt`を配信serverが判定し、`Content-Type: text/plain`を返した。
- **根本原因**: static outputではroute handlerのResponse header自体はartifactへ保存されず、配信時のMIMEは生成fileの拡張子とserver設定から決まる。handler直接testとbuilt previewを同じheader文字列で検証していた。
- **対策**: unit testはhandlerのcharset指定を固定し、built previewはmedia typeを`text/plain`として検証する。本文、終端改行、HTTP 200は両層で厳密に確認する。
- **教訓**: SSG endpointの公開contractはhandler直接実行だけで完了にせず、生成fileとproduction相当previewのstatus、media type、本文を別々に検証する。charset parameterの有無を配信server間で同一と仮定しない。
- **追補**: JSON Feed routeはsource上で`application/feed+json`を返していても、生成済み`feed.json`を配信するCloudflare Pagesは`web/public/_headers`に個別ruleが無ければ`application/json`を返した。`/feed.json`のexact header rule、build artifact内のrule、production health checkの実response headerを別々に検証する。Astro previewはPagesの`_headers`を適用しないため、previewの拡張子由来MIMEをproduction期待値へ弱める根拠にしない。

### LL-431: prerender済みendpointのqueryは別contentを生成しない
- **事象**: カテゴリ画面が`/rss.xml?category=<slug>`へlinkしていたが、静的`rss.xml.ts`はbuild時に一度だけ全体feedを生成し、request queryを読まないため、全カテゴリで同じRSSを返していた。
- **根本原因**: runtimeのquery filterをprerender済みstatic endpointでも利用できるとみなし、link先のURLと生成artifactの対応をbuilt previewで検証していなかった。
- **対策**: valid categoryを`getStaticPaths()`で列挙する`/rss/[category].xml.ts`を追加し、全体feedとカテゴリfeedを同じtyped serializerへ接続した。カテゴリactionとhead autodiscoveryは共通URL helperを使い、built previewでcategory限定content、全体feed継続、未知routeの404を固定する。
- **教訓**: static endpointでrequestごとに異なるcontentが必要な場合、query parameterへ依存せず、build時に列挙できる有限集合はdynamic static pathとして生成する。URLだけでfilterを表現したつもりにせず、生成file、Content-Type、内容、invalid routeのstatusをproduction相当previewで検証する。

### LL-432: mobile密度調整は継続利用の主要actionを一律に隠さない
- **事象**: desktopのAboutとカテゴリ画面ではRSS/JSON Feed actionが見えていたが、`max-width:720px`の共通CSSが全PageHero actionを非表示にし、mobileではhead autodiscovery以外に購読先を見つけられなかった。
- **根本原因**: first-viewをcompactにするための表示規則が、補助shortcutと継続購読に必要な主要actionを区別していなかった。
- **対策**: PageHero actionへ明示的な`mobilePriority`契約を追加し、購読actionだけを44px以上でmobileに残した。購読actionを持つheroはmobileで説明文を畳み、既存metricを削らずcompactな高さを維持した。AboutのMenu説明とlink textも購読先が分かるJA/EN表記へ揃えた。
- **教訓**: responsive密度を下げる際はaction群を一括で隠さず、主要task、回復、継続利用に必要なactionだけを明示的にopt-inして残す。head metadataの存在を人間向けの発見可能性の代用にせず、desktop/mobile両方でlink目的と操作寸法を検証する。

### LL-433: mobile密度のための`display:none`はページ目的をaccessibility treeからも消す
- **事象**: 購読actionをmobileへ残すPageHeroで説明文を`display:none`にしたため、視覚Heroはcompactになった一方、screen reader利用者は同じページ目的を取得できなかった。actionへ付けた`data-mobile-priority`もCSS、script、testのconsumerがなくdead attributeだった。
- **根本原因**: 視覚密度の調整と支援技術向けの情報可用性を同じdisplay propertyへ委ね、Hero regionのaccessible descriptionを明示していなかった。実装用classで既にmobile優先actionを識別できるのに、同じ状態を未使用のdata属性へ重複していた。
- **対策**: PageHero descriptionを1要素のままHeroの`aria-describedby`へ関連付け、mobile優先Heroではvisually-hidden patternでlayoutから外しつつaccessibility treeへ残した。JA/ENのactive description、320/375/390/414pxとdesktopのHero高、44px action、横overflowをbrowser testで固定し、dead data属性を削除した。
- **教訓**: responsive密度のために意味のある本文を隠す場合、`display:none`を使う前に視覚だけを隠すべき情報かを判定する。landmarkの目的説明はDOMを複製せず単一要素をprogrammatic descriptionへ接続し、active language、visual geometry、accessibility treeを同じviewport contractで検証する。状態classが契約の単一情報源ならconsumerのないdata属性を残さない。

### LL-434: XML entity escapeの前にXML 1.0の文字集合をcode point単位で検証する
- **事象**: 全体RSSとカテゴリRSSを共有serializerへ集約しても、文字列の`& < > " '`だけをescapeしていたため、feed dataにNUL、禁止C0制御文字、孤立surrogate、U+FFFE/U+FFFFが混ざるとXML consumerがfeed全体を拒否できる状態だった。
- **根本原因**: markup delimiterのescapeとXML documentへ出力可能な文字集合のvalidationを同じ完成条件として扱い、UTF-16 code unitでなくUnicode code pointを確認する前処理が無かった。
- **対策**: shared RSS helperは`for...of`でcode pointを走査し、XML 1.0の`#x9/#xA/#xD/#x20-#xD7FF/#xE000-#xFFFD/#x10000-#x10FFFF`だけを保持してからentity escapeする。pure helperと全体・カテゴリroute fixtureで禁止文字除去、TAB/LF/CR、日本語、astral Unicode、well-formed XMLを固定する。
- **教訓**: XML serializerはentity escapeだけで安全化を完了しない。文字集合validationを先に行い、isolated surrogateを除去しつつvalid surrogate pairをastral code pointとして保持する。共有serializerを使う全routeとactual data fixtureの両方でdocument全体のwell-formednessを検証する。

### LL-435: 生成要約の一般語をsource filterの採否根拠にしない
- **事象**: scheduled PublisherがSimon Willisonの正当なKimi K3 model/repository記事へAI要約を付けた後、data schemaのLocal LLM専用正規表現が要約内の`workflow`や`startup`等の一般語を検出し、shared registry filterを通過した記事を拒否した。
- **根本原因**: collector、Worker merge、migrationはraw title、raw contentSnippet、URLだけをshared registry filterへ渡していたが、追加のschema gateだけが生成後の`summaryJa`/`summaryEn`を独自語彙で再分類していた。生成要約はモデルの言い換えで語彙が変わるためsource採否の安定した証拠ではない。
- **対策**: 重複する生成要約ベースのgateを削除し、artifact全体は既存のshared registry evaluatorで検査する。実Kimi K3のraw itemをkeepし、raw title/snippetにbusiness、workflow、agent noiseがある場合はdropするactual registry fixtureを追加した。
- **教訓**: source品質gateはregistryとraw source fieldsの単一契約へ揃える。AI生成title/summaryを採否へ使わず、正当記事のkeepと真正noiseのdropを同じactual source定義で固定し、別の正規表現をdata schemaへ重ねない。

### LL-436: category RSSはHTML laneと同じmembership predicateを共有する
- **事象**: HTMLのResearch一覧は専用arXivレーンを除外して15件を表示していた一方、`/rss/research.xml`はcategoryだけで選択し、同じ`research` categoryを持つarXiv 80件を含む95件を配信していた。
- **根本原因**: HTML collectionは`isResearchListingEntry()`を使っていたが、category RSS routeは`entry.category === category.slug`を独自実装し、reader-facing lane membershipを共有していなかった。
- **対策**: arXiv判定、Research membership、一般category selectionをJSON非依存の共通helperへ集約し、HTML collectionとcategory RSSの両方から利用する。ResearchとarXivが同じcategoryを持つfixture、全体feed維持、未知arXiv feed 404、built HTMLとのURL parityを回帰testへ追加した。
- **教訓**: category、lane、feedが同じslugを共有しても表示母集団が同一とは限らない。購読feedはcategory文字列を再判定せず、HTML listingのmembership predicateを共有し、専用laneとの境界をdeterministic fixtureとbuilt artifactで検証する。

### LL-437: primary laneの購読feedはcategory列挙へ暗黙依存させない
- **事象**: arXivはdesktop/mobileのprimary laneとして`/arxiv/`を持つ一方、category RSSの静的pathは`CATEGORY_META`だけを列挙するため`/rss/arxiv.xml`が404となり、Research RSSからarXivを正しく除外した後に専用の継続購読先が無かった。
- **根本原因**: reader-facing laneとtaxonomy categoryのroute identityが異なるのに、購読endpointの生成をcategory slugへ暗黙依存させていた。HTMLはlistable entryを含み、RSSは少なくとも片言語に利用可能な要約を持つpublishable entryだけを配信する別の品質境界もあった。
- **対策**: JSON非依存のpublishability helperとarXiv membership helperを共有し、publishable arXiv collectionから有限の静的`/rss/arxiv.xml`を生成する。`/arxiv/`のautodiscoveryとJA/ENのmobile-priority購読actionを同じURLへ接続し、Research RSSのarXiv除外、片言語要約、pending要約、feed cap/order、未知routeの404をunitとbuilt-preview E2Eで固定する。複数personaがfeed reader上の識別不能を報告したため、RSS autodiscoveryの`title`も各feed固有にし、同じheadに残すglobal JSON Feedは`site-wide`と明記する。
- **教訓**: primary laneがcategoryではない場合、購読feedをcategory routeへ押し込まずlane固有のstatic endpointを明示する。HTMLのmembershipとRSSのpublishabilityを別々に再実装せず、同じpure helperを使ってlistable集合からfeed対象を導出し、ページ固有autodiscovery、人間向けaction、built artifactのHTTP contractを同じ変更で揃える。autodiscoveryは`href`だけでなくreaderが表示する`title`もdestination固有にし、同時にadvertiseするsite-wide feedをlane feedのように見せない。

### LL-438: first-use同意面は全viewportで通常flowに置き、判断面との非交差を直接測る
- **事象**: productionの広告同意promptはdesktopで`540x143px`の`position:fixed`、`z-index:65`となり、1440x900では3件目のTop 3 linkと右railのfocus可能なlinkを覆った。mobileは通常flowへ戻していたが`358x195px`となり、390x844のFeaturedを`y=529`まで押し下げた。複数personaが同じfirst-use obstructionを報告した。
- **根本原因**: LL-418でmobileだけをinline化し、desktopのfixed overlayを残した。promptも説明、44pxのPrivacy link、縦積みの許可・拒否buttonをcard化しており、非遮蔽と初回判断密度を同じresponsive contractで検証していなかった。
- **対策**: consent state、localStorage schema、cross-tab撤回、初回paint bootstrap、client failure fallbackを変更せず、全viewportでcontent canvas内のcompact stripへ統一した。Google AdSenseが任意であること、拒否しても全機能を使えること、source mediaは別読込の場合があることを短く可視化し、Privacy、拒否、許可を45px以上の操作面へ並べた。SearchはHeaderだけでなく現在表示中の同意strip下端もposition基準にし、cross-tabでstripがhiddenからvisibleへ変わるconsent eventと言語切替で高さが変わるeventの両方で再配置する。同意未決定のdesktopではFooterを通常flowへ戻し、決定後だけ既存fixed Footerへ復帰させる。320/360/375/390/414/720/721/768/1280/1440pxと決定論的なpending/ready記事詳細、Search open中のcross-tab state変更と言語切替で、全priority surface・focusable・FooterとのDOMRect非交差、center hit target、tabbar geometry、JA/EN accessible name、keyboard focus、390/375pxのFeatured `y<=420`を固定した。
- **教訓**: privacy選択を明示する必要があっても、first-use consentをdecision surfaceへ重ねてよい理由にはならない。modalでない同意面はviewportごとの例外を作らず通常flowに置き、同意control自身の寸法だけでなく、主要判断card、記事本文、focusable、fixed navigationとの非交差とhit-testingを実ブラウザで検証する。truthful copy、同等の許可・拒否、Privacyへのreturn path、fail-closedな第三者script gateはcompact化と同時に維持する。

### LL-440: 表示modeの操作面は切替buttonだけでなく各panel内の導線まで検証する
- **事象**: arXivのCards/Compact切替buttonをmobileで45pxへ広げ、Cards panelの記事title linkも45pxへ揃えたが、Compact panelの`CompactRow` anchorは34pxのまま残った。E2EはCompactへ切り替えてpanel表示だけを確認したため、全Compact記事linkが44px未満でも通過した。
- **根本原因**: view switch controlとactive panel内のreader-facing navigationを別々の操作契約として棚卸しせず、既定Cards modeのtarget寸法をalternate Compact modeへ横展開していなかった。
- **対策**: `CompactRow`はmobile breakpointで45px以上のblock sizeを持たせる。E2Eは375px/390pxでCompactへ切り替え、filter後の全visible anchorについてDOMRect、非交差、横overflow、center hit ownershipを測り、実際に記事detailへ遷移して戻った後もCompact stateを保持し、Cardsへ再切替できることを固定する。
- **教訓**: tabs、segmented controls、Cards/List切替のtouch-target監査は切替buttonやdefault panelだけで完了にしない。全modeを実際にactivateし、各panel内の主要link/buttonの寸法、hit-testing、navigation、state復帰を同じviewportで検証する。

### LL-441: 完全文優先のdescription短縮では先頭の状態文だけを独立させない
- **事象**: 要約待ち記事のsocial descriptionを`AI summary pending.`から始まる複数文として組み立ててから160文字へ短縮した結果、英語titleが84文字以上になると完全文優先helperが先頭の状態文だけを返し、title、source、categoryをすべて落とした。現行corpusは要約待ち0件だったためbrowser testがearly returnし、corpus invariant testもready用title helperだけを呼んでproductionのpending分岐を検証していなかった。
- **根本原因**: 可変長fieldを含む完成文全体へsentence-aware truncationを適用し、短縮後も残すべき情報の優先順位を定義していなかった。生成dataで現在存在しないstateをbrowser corpusだけへ依存し、production branchとtest branchも非対称だった。
- **対策**: sourceとcategoryを先に安全な上限へ収め、固定部分から残り文字予算を計算してtitleだけをellipsis付きで短縮してから、必ず160文字以内になるdescriptionを構築する。英語は不定冠詞に依存しない語順へ変更する。unit testは長いtitleでもpending、title prefix、source、categoryが全て残ることを固定し、corpus testはproductionと同じsummary有無判定でready/pending title helperを切り替える。E2Eは文字数上限のためfull title一致を要求せず、安定したtitle prefixとsource/category provenanceを検証する。
- **教訓**: 完全文を優先する短縮helperへ先頭だけで完結する状態文を渡すと、後続の判断情報がまとめて消える。variable fieldを組み立て前にboundし、最終文の必須fieldが残ることをdeterministicな長文fixtureで検証する。generated corpusにoptional stateが無い場合はearly returnだけでcoverageを主張せず、pure fixtureとproduction分岐を共有したinvariant testで補う。

### LL-442: keyword filterのレビューはfallback行でなく実際のcompile経路を実行する
- **事象**: `g cloud` exclusionが`Scaling cloud`や`Rethinking cloud`へ部分一致するという独立レビュー指摘を受けたが、shared helperをexact headで実行すると両者は非一致で、`G Cloud 2`だけが一致した。
- **根本原因**: `keywordMatchesHaystack()`の最後にあるplain `includes()` fallbackだけを根拠にし、その前段でASCII keywordが英数字境界付きの正規表現へcompileされる実行経路を確認していなかった。既存keep fixtureもこの誤読を直接反証する`-ing cloud` titleを含んでいなかった。
- **対策**: exclusion自体を製品版名`g cloud 2`へさらに狭め、実corpusの`Rethinking cloud operations with agentic observability`と`Scaling cloud infrastructure for AI workloads`をkeep fixtureへ追加した。review時は`keywordMatchesHaystack()`をactual titleで直接実行し、どのbranchが使われたかを確認する。
- **教訓**: shared matcherの1行だけを読んで採否を断定しない。compile、boundary、fallbackを含む実行経路をactual corpusで再現し、drop fixtureと誤爆し得る境界keep fixtureを同時に固定する。

### LL-443: promptにsource contextの受け口があってもQueue schemaとcache gateが運ばなければgroundingは成立しない
- **事象**: 公式Cursor changelogのtitle/snippetはインド向け月額₹649のCursor Start planを示していたが、公開summary/bodyはproject initialization機能として生成された。Perplexity Personal ComputerもMac版からWindowsへの展開であるsource contextに対し、新規製品発表としてsummary/bodyが公開された。
- **根本原因**: prompt builderは`contentSnippet`を受け取れる実装だったが、summary/body Queue job schemaがsnippetをpayloadへ含めずconsumerは実質title-onlyで生成していた。completion gateも非空、pending marker、title echo、既知contaminationだけを検査し、公式title/snippetとのmaterial contradictionをcache read/write、Publisher最終化、bodies sidecar mergeで検査していなかった。誤ったsummaryを本文promptのcontextに使ったため、同じ矛盾が長文へ増幅された。
- **対策**: Queue jobへ`contentSnippet`をend-to-endで伝播し、source context不足時は新規生成を行わない。料金plan・対象地域・価格/決済と、既存platformから別platformへの展開という高信頼factだけを対象に、LLM非依存のbounded grounding contractを追加した。consumer書込み、local/remote cache採用、Publisher fallback、body job選定、body cache、sidecar merge、transaction migrationを同じcontractへ接続し、Cursor StartとWindows展開fixtureをpending/source excerptへ戻した。変更前live 1,825件の全量測定ではmaterial conflictはissueの2件だけで、8件のbounded official-source keep sampleはfalse positive 0件だった。
- **教訓**: 「promptへsource欄がある」ことはgroundingの証拠ではない。source evidenceがjob schema、consumer validation、cache provenance、最終artifactまで実際に到達し、生成前と採用時の両方で同じcontractを通る必要がある。一般的な意味矛盾を正規表現で推測せず、公式evidenceから決定論的に取り出せるmaterial factへ範囲を限定し、既存有効summaryを広くpendingへ戻さないfalse-positive corpusを同時に固定する。

### LL-444: remote enrichment後のidentityとtelemetryは同じfinal snapshotから導出する
- **事象**: Publisher run `30459203097`ではremote summary cache反映後に、異なるsource URLを持つ2記事が同じ英語metadata titleへ収束した。同じrunで要約Queueはpre-publish集合から7件送信した一方、persisted healthはfinal集合の候補6件を保存し、`summaryQueueEnqueued=7`が`enqueueCandidates=6`を超えた。scheduled run `30473429412`でも同じmetadata重複が再現した。失敗runはdata commitとeffects flushを行わなかった。
- **根本原因**: metadata identityが生成title、reader-facing source表示名、公開時刻だけで構成され、cache反映でpending title branchからready title branchへ変わると、異なるURL pathのidentity差が失われた。Queue側は送信前の`afterCache`からjobを選び、fallback適用、retention、index cap、title補完後の`finalEntries`からcandidate/backlogを再計算していたため、実送信とhealthが別の母集団を表していた。
- **対策**: 全addressable detailのJA/EN title pairを先に生成し、実際に衝突するentryだけへcanonical source URLの最終path segmentを事実ベースのdiscriminatorとして付与する。pathでも衝突する場合だけ既存entry IDを最終fallbackにし、canonical URLとsource provenanceは変更しない。Queueは`finalEntries`からbatchを1回だけ選び、そのbatchを送信して`summaryQueueSnapshotStage=final-entries`、candidate、backlog、実送信、ETAへ共有する。実送信が同じbatchのcandidate/backlogを超える場合はclampせずfail-closedにする。
- **教訓**: remote cache mergeのようにentryの公開可否や表示branchを変える処理がある場合、reader-facing identityと運用telemetryをmerge前後で別々に導出しない。不可逆な送信とpersisted healthは同じfinal snapshotを共有し、別stageを残す必要がある場合はfield名とsnapshot stageを明示する。実送信数を後段candidateへ丸めて整合したように見せず、母集団の不一致をtestで失敗させる。

### LL-445: 検索結果の種類をdestination URLだけから推定しない
- **事象**: cold Archive記事を`/archive/{month}/#...`へ接続すると、既存検索はURL prefixだけで通常のArchive pageと分類し、記事用のsource authority、重要度、公開時期rankingを適用できなかった。さらにactual cold結果を既存Pagefind結果と同列にsortすると、common queryで古いcold記事が上位10件を占め、現行記事やnavigation resultを押し出した。
- **根本原因**: content identityとnavigation destinationを同一視し、result kindをURL構造から逆算していた。補助indexを追加的な回収経路として扱わず、既存検索と同じ候補母集団へ無条件に混ぜていた。
- **対策**: cold recordへ明示的な`resultKind`を持たせ、destinationはArchive anchorのまま記事用metadataとranking contractを適用する。明示category/tag intentとPagefind exact結果を先に保ち、cold候補は残り枠を補完する。singleton tag fast-pathはcold indexを確認でき、同tagのcold候補が0件の場合だけ「唯一」と表示する。
- **教訓**: 検索resultの意味は遷移先URLと別の契約である。Archive anchor、外部source、canonical landing pageへ遷移する記事でも、authorityや一致理由を失わない明示kindを持たせる。補助indexは既存結果を置換・抑制せずfail-openで合成し、common queryとexact recoveryの両方を実corpusで検証する。

### LL-446: flex pill内の固定iconは外枠とtextの両方に縮小境界を持たせる
- **事象**: 390x844のEN Archive cardで、外部link hintの`↗`がcard footer pillの右端から3pxはみ出し、page全体の`scrollWidth`が393pxになった。pill外枠へ`max-width:100%`と`overflow:hidden`を付けても、anonymous textと固定iconを含む言語spanの内部overflowは残った。
- **根本原因**: `a.url`はflex itemとして縮められても、子の言語spanはanonymous text、`white-space:nowrap`のlabel、`flex:none`のiconを持ち、自身に`min-width:0`とoverflow境界がなかった。page-level overflowだけでは、どの入れ子が境界を越えたか分からなかった。
- **対策**: visible labelを`.url-label`へ分離し、外枠pillとJA/EN言語spanの両方を`min-width:0`、`max-width:100%`、overflow制約へ接続する。labelだけをellipsis対象にし、iconは固定のまま保持する。EN Archive到達後に全DOMRectのoffenderを列挙し、page overflow 0をE2Eへ固定した。
- **教訓**: flex controlの横overflowは外枠だけをclipして完了にしない。固定iconと可変labelを持つ入れ子ごとに縮む所有者を明示し、表示言語が長い状態で親子の実寸を測る。anonymous textは縮小契約を付けにくいためsemantic spanへ分離する。

### LL-447: 補助検索indexはprimary検索と並行取得するだけでなく先行結果を即描画する
- **事象**: cold Archive indexとPagefindを同時にfetchしても、両方をawaitしてから最終結果を描画していたため、primary Pagefindが即時完了しても補助indexの2.5秒timeoutまで利用者へ結果を出せなかった。cold exact件数をPagefind候補走査の早期終了へ含めると、primary exact記事のhydrateも途中で止められた。
- **根本原因**: I/Oの並行開始をUIの非blocking contractと同一視し、結果描画と候補countのownershipを分離していなかった。
- **対策**: Pagefindの検索・hydrateをeager promiseへ集約し、結果が得られた時点でgeneration guard付きの共通rendererへ先行描画する。cold index到着後は同じrendererで追加更新し、早期終了countはPagefind由来候補だけを数える。singleton tagの安全確認中もPagefind結果を先に表示し、fast-path確定後だけ置換する。
- **教訓**: 補助indexのfail-openは「失敗してもprimaryを残す」だけでなく「遅くてもprimaryを待たせない」ことを含む。fetch開始、hydrate、描画、最終mergeを別の状態として扱い、先行結果の表示時刻を遅延fixtureで直接検証する。

### LL-448: actual corpus parityは未出現のcanonical branchを保護しない
- **事象**: cold Archive全entryについてWeb helperとPublisher helperのcanonical key一致を検証していたが、現行cold corpusには`m.youtube.com`と`medium.com/netflix-techblog`が無く、両alias branchを削除してもtestが通る状態だった。
- **根本原因**: 実artifact全量検査を分岐coverageの証拠とみなし、canonicalizerが持つprovider alias、tracking除去、custom domainの固定境界fixtureを別に置いていなかった。
- **対策**: mobile YouTube、Medium Netflix publication、Netflix custom domain、tracking queryのliteral期待値とalias間anchor同一性を固定fixtureにした。`m.youtube.com`正規化とMedium aliasを1つずつ一時除去し、それぞれfixtureとanchor assertionがREDになるmutation確認後にproduction codeを復元した。
- **教訓**: actual corpus testは現在存在するdataのdriftを検出するが、未出現の条件分岐を守らない。canonical URL、taxonomy alias、provider mappingのような有限policyは、actual corpus全量検査に加えて代表branchのliteral fixtureとmutation REDを持たせる。

### LL-449: compactnessを絶対panel高だけで検証しない
- **事象**: mobile Top 3のcompactnessをpanel `<=380px`、card `<=118px`で固定したtestが、同一Web実装でもLinux runnerで`381.421875px`となりretryを含めて失敗した。panel gapを2px縮めて閾値へ合わせる変更は、表示意図ではなくtest値を満たすだけだった。
- **根本原因**: compactnessの利用者向け意図をfont metricsとsubpixel roundingへ依存する絶対高さへ潰し、表示件数、summary clamp、content overflow、card間非交差、tabbar安全距離を直接検証していなかった。
- **対策**: gap workaroundを撤回し、390x844と375x667でexact 3 cards、重複reason 0、summaryのnowrap/hidden/ellipsisと縦overflow不在、card contentの境界内収容、card同士の非交差、44px article target、tabbarとの8px安全距離、footer非表示、page overflow 0を測るtestへ置き換えた。first-viewとFeatured/ticker境界の既存assertionは維持した。
- **教訓**: visual compactnessは単一の絶対高さではなく、情報量、行数、overflow、隣接surface、操作寸法の組み合わせで検証する。OS差で閾値を僅かに超えた場合、製品CSSを縮めたり上限を緩めたりせず、利用者が困る状態を直接表す相対geometryへ分解する。

### LL-450: mobileの可変個数actionはintrinsic幅のflex wrapへ任せない
- **事象**: Aboutのmobile PageHeroへ3件目の購読actionを追加すると、320pxの英語表示でactionが3段へ折り返し、Hero高が354pxとなって既存のcompact budget 310pxを超えた。各actionは44px以上で横overflowも無かったが、first-viewの縦密度だけが悪化した。
- **根本原因**: `display:flex; flex-wrap:wrap`が各labelのintrinsic幅で改行位置を決めていたため、action数と利用可能幅から均等列を作らず、長い英語labelが別行を占有した。
- **対策**: mobile-priority action群を`grid-auto-flow:column`と`grid-auto-columns:minmax(0,1fr)`へ変更し、DOM上の可視action数へ自動追従させた。各linkは中央揃え、`min-width:0`、label内だけ折り返し可能とし、320/375/390/414pxでHero高、44px操作面、viewport内配置、横overflowを実ブラウザ検証した。
- **教訓**: mobileの主要actionを増減できるcomponentは、各labelのintrinsic幅へ列数を委ねない。DOM item数へ追従する均等gridと、各item内部の折り返しを分離し、横overflowだけでなくHero全体の縦密度も境界幅で測る。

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

### LL-454: ローカル合成ジャーニーの経過時間をCI合否へ使わない
- **事象**: 5分判断ジャーニーの初版はdesktop/mobileの到達結果に加え、合計`elapsedMs <= 300000`を完了条件にしていた。独立運用レビューで、同じ製品状態でもCI runnerやhost負荷により壁時計時間が変わるため、回帰ではない速度差でgateが失敗すると指摘された。
- **根本原因**: 利用者の「5分以内に判断できる」という製品目標と、ローカルPlaywright runのwall-clockを同一の測定値として扱った。合成browserの経過時間は比較用の参考値にはなるが、実利用者のfield dataでも決定論的な複雑度でもない。
- **対策**: 経過msは`timingAssessment:"informational-only"`として現行runのmachine-readable outputへ残し、合否判定から完全に除外した。履歴baseline、過去run比較、delta警告・失敗は実装しない。各stepは必要状態への到達、viewport別のclick/fill上限、期待document navigation列との完全一致、unexpected runtime error不在、completion時のviewport/scroll、正確な404・検索回復経路だけでfail-closedに判定する。operation timeoutは性能基準ではなく、hangをboundedに停止してbrowser contextをcleanupする安全機構として別testで固定する。
- **教訓**: synthetic journeyの速度値をfield performanceやUX成功率として扱わない。CIの合否はrunner速度に左右されない到達性、操作数、navigation identity、状態遷移、回復経路へ分解し、wall-clockは現行runの一時的な診断情報に限定する。履歴へ保存してbaseline化、過去値と比較、deltaを警告・失敗へ変換しない。hang防止deadlineとperformance thresholdも同じ数値契約へ混ぜない。

### LL-455: providerの実上限と無関係な総HTML proxyを毎時buildの合否にしない
- **事象**: Publisherが17回以上連続失敗し、最新runではAstro自体は約109秒・約2.25GiB RSSで完了した後、project固有の`3207 > 3200` HTML route guardだけで停止した。直近成功artifactは約7,682 filesでCloudflare Freeの20,000 files上限には十分収まっており、6件前後のevergreen/warm detail増加がstale guardを越えただけだった。毎時PublisherとPages Git Integrationは同じstatic siteを2回buildしていた。
- **根本原因**: 過去のroute削減時に置いた3,200件proxyをprovider resource limitのように維持し、evergreenのaddressabilityと経時成長を反映していなかった。hourly data processing、全static reconciliation、production deployの責務も同じrunへ重ねていた。
- **対策**: 毎時runはimmutable data snapshotと変更entry/body/archiveを比較するimpact manifest、data schema、secret、CASだけを検証する。manifestは変更detail IDだけを列挙しつつ、index変更がpagination/category/tag/feed/sitemap/search/global shellへ波及することを明示する。全Astro/Pagefind/E2E reconciliationは毎日02:17 UTC・manual・code-change PRへ分離した。3,200 HTML上限を撤去し、18,000 static files、18分build、12GiB GitHub RSS、route-family growth、crawl/detail parityを独立gateにした。productionはこのsliceではPages Git Integrationを維持し、成功Publisher後のhealthはpublic `metrics.json.indexGeneratedAt`がcommitted indexへ追いつくまでbounded waitする。scheduled healthは6時間周期へ下げ、Publisher失敗の二重failureを毎時作らない。
- **教訓**: regression proxyはprovider quotaや利用者向け不変条件の代わりにならない。incremental publishを設計するときはnew detailだけでなくaggregate、feed、sitemap、search、global shellのinvalidationをmachine-readableに宣言し、全reconciliationを低頻度に分離する。external deploy切替はcurrent productionを残したままpreview/rollbackを証明できる別sliceにし、未検証のcredentialやdeploy pathを復旧作業へ混ぜない。

### LL-456: protected developという一般規則だけではfeature→develop→mainを実装できない
- **事象**: PR #265を通常どおりmain向けに作成した後、ユーザーからdevelopを介するrelease flowが期待されていると指摘された。実測するとremote develop branch、develop向けPR履歴、CI branch filterはいずれも存在せず、import済みagentic-rulesと上流v0.6.1はmain/master/develop上で直接作業しないことだけを定め、PRのbase順序は定めていなかった。
- **根本原因**: protected branchの集合とintegration/releaseの方向を同一視し、project固有のbranch topologyをactive rule、remote ref、CI gateへ配線していなかった。scheduled Publisherがdefault branchでのみ動くため、default branchをdevelopへ変える単純対応もmain publisherを停止させる。
- **対策**: tech-dashboard固有のR-001cを追加し、feature→develop、develop→main release、main→develop backsyncをfail-closedなscriptとCIで検証する。default branchとPublisher/Pages production branchはmainのまま維持し、PR作成時だけbase developを明示する。release mergeはmerge commitでancestryを保ち、fingerprint rolloutはdevelop integration時でなくdevelop→mainのexact release headに対して行う。
- **教訓**: 「developも保護する」は「developをintegration branchとして使う」と同義ではない。branch flowはremote branchの存在、PR base/head matrix、CI trigger、merge strategy、scheduled workflowのdefault-branch制約、production rollout時点をproject-localな実行contractとして揃える。

### LL-457: body consumerにもentry/runtime issue scopeを横展開する
- **事象**: release後のbody Queueは18件から0件まで正常にdrainしたが、1件のArs Technica記事が空本文を3回返しただけでbody `/health`がHTTP 503になった。site/Publisher/bridgeは正常で、service全体の停止ではなかった。
- **根本原因**: summarizerではLL-181によりentry-specific failureとruntime failureを分離済みだったが、body consumerは`repeatCount >= 3`だけでglobal errorにしていた。同じ非同期consumer familyへの横展開が漏れていた。cache binding欠落時もhealth判定前に`.get()`して構造化503へ到達できなかった。
- **対策**: body issue recordへ`entry|runtime` scopeを保存し、旧recordもerror textから復元する。empty/short body、incomplete/ungrounded body、insufficient source groundingはentry warning/HTTP 200、認証・timeout等のruntime repeatだけHTTP 503とする。binding存在確認後だけissueを読み、missing bindingはJSON 503を返す。legacy marker、runtime repeat、missing bindingをunit testへ固定する。
- **教訓**: 同型consumerを分離してもhealth semanticsは自動共有されない。あるconsumerでservice availabilityとpathological itemを分けたら、兄弟consumerのissue write/read、legacy marker、binding failureを全て横断監査し、単一itemでglobal healthを落とさない。

### LL-458: upload差分とsource-level増分生成を同一視しない
- **事象**: 第1段階で毎時GitHub Actions側のfull Astro/Pagefindを除去しても、Pages Git Integrationはdata commitごとに全siteをbuildし続けた。Workers Static Assetsは未変更fileのuploadを省略できるが、localの全出力tree生成とmanifest scanは残る。
- **根本原因**: transfer量の削減と、変更routeだけを生成するincremental renderingを同じ「増分配信」として扱いかけた。またdetailはbodyだけでなくglobal health、関連entry、metadata title衝突、trending tagを埋め込むため、index変更時のchanged IDだけでは完全なinvalidationにならない。
- **対策**: feature-gatedな第2段階は既存Astro detail pageをNode側でroute objectへpre-renderし、full snapshot 2,694件のJA/EN semantic parityを検証した。現sliceはbody-only changeだけをexact detail + search deltaとしてshadow-safeにし、index/archive/stats changeはglobal blockerとしてcutoverを拒否する。production Pages buildは維持する。
- **教訓**: true incremental generationは、変更inputから再生成route集合を決定し、その集合外をrenderしないことで証明する。upload hashの再利用だけを根拠にせず、route dependency、tombstone、aggregate、feed、sitemap、searchを同じgenerationへ含めるまで全体cutoverしない。

### LL-459: generation identity、renderer shell、route objectを別のcontent identityにする
- **事象**: 初期shadow contractはgeneration revisionをrenderer shell digestと同一にした。shellはcode release間で不変なため、複数data commitが同じrevisionになりactivationできなかった。uploadも5MiB route objectをWorker内でbuffer/hashする実装になり、Freeの10ms CPU制約と矛盾した。
- **根本原因**: code asset identity、data generation identity、route content identityを1つのhashへ潰し、R2がstream upload時にSHA-256 checksumを検証できる契約を利用していなかった。
- **対策**: generationはexact source commitから独立に導出し、shellと各JA/EN routeは別content-addressed keyにした。route shardはvariant byte数を保持し、serve時のR2 object sizeを照合する。authenticated uploadは`Content-Length`を先にboundし、検証streamを同じbyte数のCloudflare `FixedLengthStream`へpipeしてからR2へ渡し、R2 SHA-256 checksumとread-back metadataで検証する。専用D1はexact source commit、coverage route family、budget、active/previous revisionを保存する。
- **教訓**: immutable deliveryではcode shell、data snapshot、object bytesのidentityを分離し、pointerだけをatomicに切り替える。Free Workerをbridgeに使う場合、大きなpayloadをJS memoryでhashせずstorage側のchecksum検証とstreamingを使い、quota計算に必要なbyte数はmanifestへ明示する。

### LL-460: 固定行数clampは将来のfeedタイトル全文表示を保証しない
- **事象**: mobile Timeline cardを4行まで許容する修正後、`Claude Codeのステータスラインを設定し...`で始まる新しい日本語titleが5行相当となり、390pxで`scrollHeight=101px`、`clientHeight=81px`の途中切れが再発した。
- **根本原因**: 4行なら当時のcorpus全件が収まるという観測値を、今後もtitle全文を表示できる不変条件として扱った。feed titleの長さは変化するため、固定最大行数を増やしても別の長いtitleで再びclippingする。
- **対策**: 下方向へ伸びられるmobile Timeline cardだけはfixed clampとhidden overflowを解除し、標準の自然な折り返しへ戻す。SpotlightとTop 3のfirst-view向けclampは維持する。E2Eは現在dataに依存せず、長い日本語stress titleをvisible Timeline cardへ注入して390/375/360pxの`scrollHeight <= clientHeight`、44px操作面、横overflow不在を検証する。
- **教訓**: 可変な外部contentの全文表示contractを「現在の最大行数」で表現しない。縦に成長できるcomponentは自然なwrapとcontent-driven sizingを使い、行数clampはfirst-view密度など明示的に省略を許すsurfaceへ限定する。回帰testは現行corpusだけでなく、契約境界を超えるdeterministic stress inputを含める。

### LL-461: R2へ渡す変換streamはContent-Length headerだけでは既知長にならない
- **事象**: 初回incremental shadow bootstrapは2,731 detail routeのJA/EN parity、data commit、36件のdeferred effects flushまで成功したが、最初のR2 shell uploadがHTTP 502となった。remote R2は0 object、D1 generationは0件・active/previousはnullのまま保たれた。
- **根本原因**: upload request自体は正しい`Content-Length`を持っていたが、`boundedPassthroughStream()`が返すgeneric `ReadableStream`を`R2Bucket.put()`へ渡した時点で既知長のruntime metadataが失われた。unit testのMemoryR2は任意streamをbufferして受理したため、Cloudflare production runtimeのknown-length制約を再現していなかった。
- **対策**: declared lengthとmax sizeを検証する既存streamを、同じ長さで構築したCloudflare `FixedLengthStream`へpipeし、R2にはそのreadable側を渡す。R2 checksum、content-addressed key、metadata read-back、5MiB上限は維持する。testは注入したfixed-length factoryのreadableがR2 fakeへ渡り、declared byte数と一致することを検証する。client errorもboundedなstructured response detailを保持する。
- **教訓**: HTTP requestに`Content-Length`があっても、そのbodyをgeneric transformへ通した後のstreamがstorage APIにとって既知長とは限らない。streaming uploadのproduction parityは「ReadableStreamを渡した」だけで証明せず、platform固有のlength metadataと実remote object creationを確認する。bootstrap失敗時はR2/D1の不変状態をread-backし、partial activationがないことを先に証明してから修正する。

### LL-462: session固有の必須PR clearanceは品質gateを補強せず運用停止を増やす
- **事象**: repository ownerが、外部sessionの承認コメント、identity variable、専用CI job、merge直前CLIから成る必須clearanceを、時間・token消費が過大なblocking dependencyとして全面廃止するよう指示した。
- **根本原因**: branch-flow、unit/typecheck、Web build、E2E、secret/security checks、Publisher CAS、明示承認境界という客観的gateとは別に、sessionの生存・コメント投稿・CI再実行へ依存する合成手続きをmerge条件へ追加していた。
- **対策**: CI job、CLI、dedicated tests、instructions、README、agentic rules、Actions variablesを同じreleaseで除去し、通常の品質jobとbranch-flowが残ること、削除済みtoken・pathが運用面へ戻らないことを回帰testで固定する。通常のGitHub reviewと任意のcode/security reviewは利用可能なまま維持する。
- **教訓**: merge policyはrepository内で観測できる客観的品質・安全gateと明示承認境界を中心にし、session固有identityやコメント形式を必須clearanceへ使わない。廃止時はcode、docs、tests、settingsをatomicに棚卸しし、手続きだけが残って再起動しないようにする。

### LL-463: R2 uploadのread-backはedge response headerではなく実bytesで検証する
- **事象**: FixedLengthStream修正後のincremental shadow bootstrapはshell objectのPUTとmetadata応答まで成功したが、直後のHEAD検証で`failed read-back verification`となった。remote R2から同objectを取得すると4,283 bytes、SHA-256はcontent-addressed keyと完全一致し、D1のactive/previous pointerはnullのまま保たれていた。
- **根本原因**: Publisher clientがread-back成功条件をHEAD responseの`etag`と`content-length`の完全一致へ固定していた。失敗logは各header値を記録していないためremoteでどちらが変化したかは断定できないが、実bytesが正しいにもかかわらずheader比較だけで拒否したfailure pathは特定できた。R2のdurable integrity proofとedge HTTP response headerを同一視していた。
- **対策**: PUT時のFixedLengthStream、R2 SHA-256 checksum、custom metadata、bounded size検証を維持し、read-backは同じ認証endpointからGETした実bytesの長さとSHA-256をclient側で再計算する。成功応答に`etag`/`content-length`が無くても通り、同長digest mismatchとlength mismatchはfail-closedになるdeterministic testを追加する。
- **教訓**: content-addressed storageのread-back検証をedgeが合成・正規化し得るHTTP headerだけへ依存させない。保存済みobjectの実bytesをboundedに読み戻してcontent identityを再計算し、headerは補助telemetryとして扱う。generic errorを追加する場合もstatus、期待/実byte数、期待/実digestを秘密値なしで出し、次のremote failureを同じ一文へ潰さない。

### LL-464: browser journeyの検索queryへ可視provenance badgeを混ぜない
- **事象**: current dataの先頭Timeline記事が別言語title fallbackかつpackage versionだけの原題だったため、decision journeyがlink全体の`innerText()`から`原題 EN langchain-openai==1.5.0`をqueryにした。badge除去後の`langchain-openai==1.5.0`もPagefindのexact候補にならず、desktop/mobileの後続3stepを実行できなかった。通常の検索・RSS・UI E2E 167件は成功していた。
- **根本原因**: 複合linkの可視textを記事titleそのものと同一視し、`LanguageFallbackBadge`とexternal-link hintをtest queryへ含めていた。さらに最初のcardを無条件に選び、package/version identifierのような全文検索に向かないtitleを候補から除外していなかった。accessible/readableなprovenance copyはUIとして正しいが、検索対象のresource titleとexact search fixtureは別の意味単位である。
- **対策**: journeyはactive languageのtitle spanをcloneし、既知のprovenance badgeとexternal-link hintだけを除去する。そのうえで先頭12件をboundedに走査し、十分な日本語本文または複数wordを持ち、`=`等のidentifier構文を含まないreader-facing titleだけをexact queryへ使う。候補が無いcorpusは既存のtruthful zero-result回復を検証する。coldなPagefind hydrateもstep全体の20秒deadline内で完了できるよう、exact result待機を8秒にboundした。実current dataでdesktop/mobile全5stepをretryなしで完了させる。
- **教訓**: 複合linkの`innerText()`やDOM先頭をそのままsearch query/identityへ使わない。badge、状態、new-tab hintを含むvisible labelと検索対象titleを分け、候補集合から検索fixtureとして安定したresourceを明示的に選ぶ。条件付きcorpusではbounded scanとzero-result fallbackの両方をcontractにする。

### LL-465: full bootstrapのjob wall-clockと内部resource guardを同一のtimeoutにしない
- **事象**: incremental-shadowの初回full bootstrapは、full reconcile、snapshot生成、data push、deferred effects flushまで成功し、約606MB・5,405 filesのverified publish中にもR2/upload errorを出さなかったが、Publisher job全体の固定30分timeoutだけでcancelされた。
- **根本原因**: Astro buildには18分、static file数、RSSのfail-closed guardがある一方、GitHub Actionsのjob timeoutは収集・検証・commit・effects・初回全object uploadを含む外側のwall-clockだった。内部resource guardとorchestration全体の時間余裕を同じ30分へ潰していた。
- **対策**: GitHub Actionsのjob timeoutはinput expressionを使えないためliteral 60分へ拡張し、18分build・18,000 files・12GiB RSS・network timeout・CAS・deferred effectsの各内部guardは変更しない。uploadは開始、1件目、100件ごと、完了だけをread-back検証済みbyte数とともに記録する。
- **教訓**: 明示的なfull bootstrapの外側wall-clockを広げるとき、内部のCPU/RSS/file/network budgetまで緩めない。job timeoutは全工程のorchestration上限、各resource guardは個別の安全上限として別々に固定し、長時間I/Oはbounded progressで「進行中」と「停止」を区別できるようにする。

### LL-466: 数千objectのcontent-addressed uploadは一過性1件をbounded retryで吸収する
- **事象**: 60分wall-clockへ拡張したfull bootstrapは5,495件を検証し、5,400件のbounded progressまで到達したが、途中1件のR2 PUTだけがHTTP 502 `content_write_failed`を返し、45分後にactivationを行わずrun全体がfailureになった。D1 pointerは未変更で、成功済みobjectはimmutable R2へ残った。
- **根本原因**: content-addressed PUT/GETは冪等なのにclientは一過性の408/429/5xx、network error、read-back body errorを1回で永久失敗としていた。数千回の外部requestでは単発transientの累積確率を無視できず、1件のfailureが全objectの検証完了までrunを消費した後でactivationを止めた。
- **対策**: 各objectは60秒request timeoutを維持したまま、transient errorだけを最大3回、1秒/2秒backoffで再試行する。retry回数と対象keyをbounded logへ出し、4xx contract rejection、metadata不一致、digest/byte mismatchは再試行せずfail-closedにする。
- **教訓**: immutable/content-addressed writeの大規模fan-outでは、永続的なcontract failureと一過性transport/storage failureを分離する。冪等性が証明できる単位だけを小さい固定回数で再試行し、全job retryや無制限backoffへ広げない。成功済みobjectとactivation pointerを分離しておけば、失敗時もpartial cutoverせず安全に再実行できる。

1. 作業中の「想定外の挙動」「ユーザーからの行動修正フィードバック」「ツール失敗の根本原因」を都度メモする。
2. タスク完了の **前** に、本ファイルの `📚 Lessons Learned` へ LL-XXX として追記する。恒久ルール化すべきものは `🚨 絶対ルール` に R-XXX として昇格する。
3. 古くなった LL/R は更新または削除する（誤情報を残さない）。
4. 追記・更新は **コード修正と同一 commit** に含める（persona §8.1 の 3 点セットと同じ）。

### LL-467: GitHub schedule の欠落は起動時刻の分布で原因を判定してから直す

- **事象**: Publisher の `0 * * * *` が 1 日 24 回中 5〜9 回しか起動せず、Worker Health が `publisher run is stale` で失敗し続けた。「毎時 0 分が混雑している」と判断して `13,43 * * * *` に変更し 1 回あたりの上限を半減したが、変更後 9 時間で定期実行は 1 回だけで、処理量だけが落ちたため取り消した。
- **根本原因**: 変更前 2 週間の起動時刻は 0〜59 分に均等に分散しており、特定の枠の混雑ではなく GitHub の予約実行そのものが遅延・欠落していた。6 時間ごとの別ワークフローも同日に 41 分〜約 5 時間遅れていた。判断の前にこの分布を見ていなかった。
- **対策**: 起動を Cloudflare Cron Trigger から `workflow_dispatch` する方式に移した(`worker/src/publisher-dispatch.ts`)。直近の run が 50 分以内なら dispatch しないため、GitHub 側の遅れた run と重複しない。
- **教訓**: 定期実行の欠落を直す前に、実際の開始時刻の分布と他ワークフローの遅延を確認する。起動方式に依存する設定(上限値など)は、起動回数の改善を実測で確認してから変える。監視の失敗原因は 1 件の標本で決めず、期間内の全件を分類する。

### LL-468: 要約済みと公開許可を同じ配信gateへ潰さない
- **事象**: 初期の主要更新RSSでは`PUBLISHABLE_ENTRIES`に加えて`publicationHold === false`を条件にした。しかし最新checkoutでは承認manifestのbaseline以降に404件の新着があり、そのうちHigh 27件は全件`publicationHold=true`だった。一覧では記事を閲覧できても、主要更新追跡は新着を1件も出せない構成だった。
- **根本原因**: `publicationHold`は検索index/sitemapを段階公開するSEO上のgateで、記事カードと詳細の閲覧禁止ではない。検索エンジンへのindex許可と読者へ公開済みの情報発信を同じbooleanで制御した。
- **対策**: ユーザー判断により、`selectMajorUpdates()`は要約品質、実効High、詳細route、hot/warm、時刻、topic/source重複を維持し、SEO専用holdで除外しない。イベントには発見時のholdをsnapshotとして記録しても、投稿の可否には流用しない。
- **教訓**: `noindex`とprivate/未公開は別契約である。読者に一覧・詳細が公開されているなら、検索向け段階indexの未承認を新着配信の禁止条件にしない。異なる公開境界を再利用すると新着が永続的に0件になるため、母集団とholdの意味を実データで確かめる。

### LL-469: 高密度の判断枠へ共有buttonを足すとmetadataと要約幅が失われる
- **事象**: Home Top 3の各cardへ45pxの共有buttonを追加すると、1440pxのmetadata行が28px以内から45pxへ拡大した。別配置で左grid列を広げると、1280pxの要約幅が180pxの最低基準に対して167pxまで縮んだ。
- **根本原因**: 3列gridの小さなdecision cardに別の操作面を常時追加し、first-viewの比較密度、source disclosure、時刻、要約の利用可能幅を同時に維持できるか先に測っていなかった。
- **対策**: Top 3のbuttonとgrid変更を取り消し、Spotlight、通常記事カード、Knowledgeカード、記事詳細だけに直接共有操作を置いた。Top 3/Ticker/compact rowは内部detail linkを保ち、記事を開いてから共有する。既存のTop 3境界幅とmobile card検証を再実行した。
- **教訓**: 「各記事の共有可能性」と「全てのコンパクト面へ共有buttonを並べること」は別である。操作を加える前に同一行のmetadata高、要約幅、44px target、first-view下端を実ブラウザで測り、内容を削ってまでactionを常設しない。

### LL-470: Astro componentのclient script追加はincremental detailのasset shell契約も変える
- **事象**: 共有componentへclient scriptを追加すると通常のWeb buildは成功したが、`tests/incremental-renderer.test.ts`の実detail renderはscript moduleを4件、synthetic production shellは3件と数え、body-only incremental shadowをfail-closedで拒否した。
- **根本原因**: detail HTMLに出るAstro module script数がcomponent importで変わるのに、asset shell fixtureは旧script構成を固定していた。UI変更と増分rendererのproduction shellを別の変更面として扱っていた。
- **対策**: synthetic fixtureへinline bootstrapと共有component moduleを含む4 module構成を反映し、shadow rendererの対象testを再実行した。production artifactのshell captureと実detail render parityも確認対象とする。
- **教訓**: UIへclient scriptを増減したら、通常のAstro buildだけでなく、built detailのmodule script inventory、incremental asset shellのfixture、実renderのmodule parityを同じ変更で確認する。件数不一致を静かに無視してshellを継ぎ足さない。

### LL-471: visually-hiddenな共有buttonの言語spanも表示言語と同じ階層で隠す
- **事象**: full E2Eのcold Archive mobileでdocument自体の横scrollは0でも、記事ごとの共有button内で隠したENタイトルの`span`が最大700px以上まで張り出し、全DOMRectの非交差検証に失敗した。さらにその修正後も、body直下の共有結果live regionが幅1px・左端-1pxとなった。
- **根本原因**: JA/ENを包含する親`span.visually-hidden`の子を言語別表示にしたが、親だけのclipは子自身の矩形を縮めない。また`visually-hidden` utilityの`margin:-1px`をbody直下で使うと、左端0の要素が-1pxに配置される。
- **対策**: JA/ENの各spanへ`visually-hidden`を付けて実矩形を拘束し、body直下の常設live regionは`left:1px`を明示して負のmarginを相殺する。`left:0`では位置に負marginが加わり-1pxのままなので補正にならない。Archiveの実cold targetでmobile非交差を再検証する。
- **教訓**: 多言語のvisually-hiddenはclipする親だけでなく各言語variant自身の矩形を測る。body直下へ置くaccessible-only nodeはutilityの負marginで境界外へ出ない位置に固定する。page-level`scrollWidth=innerWidth`だけでは子要素のclient rectがviewport内とは限らない。

### LL-472: 古いsnapshotの7日chartが全0件でも、表示とstatsの一致が正しければ成功である
- **事象**: 現行checkoutの`data/index.json`が約8日前のgeneratedAtで、新たな収集が無いまま時刻が進んだためHomeの7日chartが全0件となり、full browser testの固定`sum>0`が失敗した。`data-schema.test.ts`の36時間鮮度gateも同じ理由で失敗した。
- **根本原因**: chartの目的は実際の`stats.byDay`をその日付で表示することなのに、E2Eが「直近7日の収集は常に1件以上」を必須化していた。固定のローカル生成snapshotは時間経過で正当に当日窓から外れる。
- **対策**: E2Eは全barの表示値と`stats.byDay`の同一日付を厳密比較したまま、記録側の窓に非0がある場合だけ「画面にも非0がある」を検証する。最新dataを仮装せず、ローカルの一時的な鮮度gateに限り`ALLOW_STALE_DATA=1`で全unitを検証し、本番へはそのままcommitしない。
- **教訓**: generated artifactを使用するUIのE2Eは時間が過ぎるだけで壊れる活動量下限を固定しない。表示値と保存された同日bucketの一致を主契約とし、productionの鮮度監視とローカルsnapshotの時間経過を別のgateにする。

### LL-473: incremental shadowのsemantic hashへAstro dev属性とasset間改行を含めない
- **事象**: 現行Web buildからasset shellを取得し、同じindexのdetailを増分rendererで再生成すると、リンク・metadata・script moduleは一致しているのに`incremental detail HTML does not match the static semantic snapshot`でparityが失敗した。
- **根本原因**: `AstroContainer`のserver renderは全DOM elementへ`data-astro-source-file`/`data-astro-source-loc`を付けるが、static production buildには無い。さらにstatic writerがheadのasset間へ追加する改行を、semantic snapshotがparse後のdocument SHAへそのまま含めていた。reader-facing contentとは無関係な開発用属性と書式差が一致条件を厳しくしていた。
- **対策**: document digestに限りdev-only source属性を除去し、head/bodyの直接の空白専用text nodeだけを正規化する。metadata、本文、script/styleの内容は引き続きparity検証し、実Web buildのcapture→render→verify-parityと改変metadata拒否testを通す。
- **教訓**: semantic parityで無視する差分は何でもではなく、toolchainが挿入する非意味的な属性とcontainer直下のformatting whitespaceへ厳密に限定する。synthetic fixtureだけで合格とせず、実production buildと実rendererを同じsnapshotで比較する。

### LL-474: clipboard失敗時のnative promptは視覚的な回復導線の代わりにならない
- **事象**: desktopとmobileのpersona監査で共有buttonを押すと、クリップボードの`NotAllowedError`を検出していても、案内は`1x1px`の視覚非表示live regionにしか現れなかった。browser promptに手動コピー文を渡したが、ブラウザ/自動化環境ではprompt自体が表示されず、利用者は何をコピーすべきか分からなかった。
- **根本原因**: 非同期の失敗通知を読み上げsurfaceへ置き、browser promptが必ず可視になると仮定した。正常時の共有シートとクリップボード成功しかE2Eで可視性を検証していなかった。共有componentのscoped CSSは数千の記事HTMLへ反復inliningされ、コストも増えていた。
- **対策**: clipboard失敗は`showModal()`でタイトルとURLを読み取り専用textareaへ表示し、textを選択済みにしてkeyboard/mobileで手動コピー可能にした。Chromiumの初回実測ではdialog末尾の閉じるbuttonからTabを押すと`<body>`へfocusが落ちたため、textareaと閉じるbutton間をTab/Shift+Tabで明示wrapする。閉じる/Escapeは元のbuttonへfocusを戻し、JA/ENのname/description、viewport安全域、スクリーンリーダーと可視contentをE2Eで検証する。共有controlとdialogのCSSは共通`portal.css`へ移し、数千ページへstyleを複製しない。
- **教訓**: ネイティブ共有、clipboard、手動コピーの3段階は実browserで**視覚面とaccessible面の両方**を検証する。`role=status`が存在しても視覚利用者へ回復方法が伝わるとは限らず、native modalでもブラウザ実装によって末尾Tabでfocusがbodyに落ちることがある。大量SSGで共通componentのstyleを増やすとroute数分複製されるため、全ページ共通の操作styleはbundle共通CSSへ置く。

### LL-475: 最新N件のRSSと再収集時刻は取りこぼしのない新着履歴ではない
- **事象**: 主要更新RSSは`publishedAt`順の現在のHigh記事を最大100件表示していた。外部利用者が長期間取得しないと101件目以降を再生できず、既存記事が後から要約完了した場合も元記事の古い公開日だけでは「サイトで新たに読めるようになった時刻」を示せなかった。
- **根本原因**: `normalize()`は収集runごとに`collectedAt`を更新し、`publishedAt`は元記事の公開日、`generatedAt`はsnapshotの生成時刻である。いずれも「初めてHigh・要約済み・reader-facingに到達した」というimmutableなevent時刻ではなく、最新100件RSSはそもそも履歴の保持機構ではなかった。
- **対策**: Node Publisherがcaptured main SHAの直前indexを基準点にして、final snapshotで初めて適格となった記事を月別`data/updates`へ同一data-only commitでappendする。再収集・タイトル修正はcanonical source/topicで重複排除し、単調増加cursor、`observedAt`、元記事`sourcePublishedAt`を分離する。RSSは履歴の最新100件投影、無期限再生の正本は月別JSONとmanifestにする。
- **教訓**: 汎用新着追跡は外部サービスの投稿先でなく、イベント同一性、初出時刻、初回基準点、無期限の順序再生を先に定義する。静的siteではquery付きRSS/JSON URLだけで動的なsinceフィルタを実現できないため、月別range indexと保存済みcursorを公開契約にする。

### LL-476: Webの型だけを共有するときもdata loaderへのimportはWorker型チェックを巻き込む
- **事象**: Node Publisherから主要更新台帳をimportすると、Workerの`tsc --noEmit`が`relative-time.ts`の`HTMLElement`などDOM型を解決できず停止した。rootとWebの型チェックは成功していた。
- **根本原因**: 台帳とrankingが`data.ts`から`NormalizedEntry`をtype-only importしても、TypeScriptは参照先のWeb data loaderとその再exportであるbrowser専用moduleもprogramへ含めた。Workerの`lib`は意図どおり`ES2022`だけなのでDOMは存在しない。
- **対策**: `NormalizedEntry`と`RawIndexEntry`をJSON/DOM非依存の`entry-types.ts`へ分離し、Web loaderは既存の型名を再exportする。台帳、選定、rankingはpure type moduleだけを参照し、WorkerのDOM設定を拡張しない。
- **教訓**: Node/WorkerとWebが型を共有する場合、`import type`でも参照先moduleの依存を型チェックに取り込む。runtime data loaderで型を定義せず、Web内のpure moduleに置いて同じ型を全consumerへ提供する。

### LL-477: developの古い生成dataは鮮度例外で隠さずmainの単一snapshotを検証する
- **事象**: High記事トラッカーのfeature→develop PRを準備した時、developの`data/index.json`は約204時間前、remote mainは約1時間前のsnapshotだった。36時間gateを維持した`data-schema.test.ts`は鮮度だけで失敗した。
- **根本原因**: Publisherはdata-only commitをmainへ直接追加し、developへ毎時複製しない。従来CIは各jobでPR checkoutの古いdataをそのまま読み、unit、Web build、E2Eの検証母集団をproductionの最新dataへ揃える手段が無かった。
- **対策**: `scripts/ci-current-data.mjs`がPR/pushで変更された生成dataを先に拒否し、remote mainのexact SHAからindex、bodies、全archive、stats、承認manifestを一度だけ取得してhash付きartifactにする。unit、Web build、E2Eは同じSHAとheadを照合して適用し、trackerの新規update seedは触らない。main自体が36時間超のときはfail-closedとし、main pushのCIはそのcommit自身のdataを使う。
- **教訓**: integration branchへ定期生成dataを複製しない構成で鮮度を検証するなら、例外フラグではなくimmutableなproduction snapshotを全jobで共有する。生成dataを変更するPRをsilent overwriteせず停止し、品質gate、対象commit、ブラウザ成果物の母集団を同じ単位に固定する。

### LL-478: Timelineのfilter済みcardはDOMに残るため共有E2Eで先頭nodeを操作しない
- **事象**: mainの最新生成dataで`main article.card`の最初の1件がカテゴリfilterにより`display:none`となり、共有button自体はhydration済みでも7件の共有E2Eの複数操作がhidden要素を選んで失敗した。直後の可視cardでは同じbuttonが45pxで操作可能だった。
- **根本原因**: category filterはcardをDOMから削除しない。`locator("main article.card").first()`を「最初に見えている記事」と誤認し、buttonの実表示や状態を区別せずclick対象にした。
- **対策**: markupの配線件数は全cardで検証したまま、操作・寸法・詳細遷移の対象は`article.card:visible`へ限定した。実main snapshotで7件の共有E2Eをretryなしで再実行した。
- **教訓**: filterやtabで非表示のfeed itemはDOMに残る。data駆動E2Eの操作対象はDOM先頭でなく利用者から到達可能な可視itemを選び、SSR配線の件数検査とは別に保持する。

### LL-479: 新規cursor APIは初期値を含むJSON wire型まで明示する
- **事象**: previewの`/updates/index.json`は初期cursorを`"0"`として返したが、利用者側が数値`0`を期待する余地があった。APIは発番後もcursorを文字列にしており、要件の「単調増加」だけではJSONの型が決まらない。
- **根本原因**: Publisherの内部sequenceはsafe integer、公開manifest・月別range・eventのcursorは`String(sequence)`なのに、READMEは保持・再生の順序だけを説明し、文字列型と辞書順比較の危険を明示していなかった。
- **対策**: READMEへ全cursor fieldの10進JSON文字列、初期値`"0"`、`count`だけ数値、文字列保存と`BigInt`等による数値順比較を記載した。空の初回状態、発番後のrangeとevent、built previewのwire型をunit/E2Eで固定する。
- **教訓**: cursor/IDのAPI契約は「単調」だけでなくwire型、初期値、比較方法まで公開し、`"10" < "2"`のような辞書順誤用を防ぐ。未初期化と発番後の両方のfixtureでJSONとしての型を検証する。

### LL-480: 共有E2Eは可視先頭カードでなく共有先の種類を指定する
- **事象**: developのCIで手動コピーのEN検証だけが失敗した。先頭の可視Timelineカードは元記事URLを共有する外部記事で、実際のコピー内容は正しく外部URLのままだったが、テストはサイト内部記事向けの`?lang=en`を期待していた。新しいmainデータでは先頭が内部記事に変わり、同じテストが偶然通った。
- **根本原因**: `article.card:visible`は表示状態だけを保証し、`data-share-target`の`detail`/`source`を保証しない。`buildArticleSharePayload()`は内部detailだけに言語queryを付け、外部sourceのURLは変更しない契約である。
- **対策**: 失敗したCIのimmutable main snapshotで旧テストを再現し、手動コピーのJA→ENテストは可視の`data-detail-destination="internal"`かつ`data-share-target="detail"`を選ぶ。共有URLがcanonical siteのdetail routeでquery/hashを持たないことを先に検証し、ENでは`?lang=en`が付くことを固定する。外部sourceを変更しない既存unit gateは維持する。
- **教訓**: データ駆動のE2Eで「先頭の可視記事」を内部routeや共有payloadの代用にしない。操作対象は表示状態とdestination kindの両方で選び、URLの言語付与は内部detailと外部sourceで異なる契約として検証する。

### LL-481: 保存済み対話の配役変更は新台本と旧台本のprovenanceを分ける
- **事象**: 記事末尾のソラ/博士の対話をポコとTECHガイドへ改める際、`data/bodies.json`には`a/b`の6発言だけを持つ旧配役の台本が1,030件あり、1件は英語で聞き手へ直接`Sora`と呼びかけていた。AI製品名のSoraに言及する別記事もあるため、名前の一括置換では記事の事実まで壊れる。
- **根本原因**: 保存schemaはspeaker keyだけで生成当時の配役versionを持たない。Webの名前・絵だけを置き換えても、旧台本の呼びかけや博士口調が残り、反対に「旧台本は文面を変えない」と表示しながらrender時に呼称を直すと説明と実装が矛盾する。
- **対策**: 保存JSONと記事本文は不変のまま、Web表示に限りspeaker keyと文頭/文末の明白な旧配役への呼びかけだけを整え、製品名Sora、引用、複合語は保持する。新規生成のWorker/Web personaはポコを疑問役、TECHガイドをサイト独自の回答役へ対称更新する。旧台本と試作イラストの状態は開発文書とdraft PRで管理し、読者向けにはAI対話の用途と根拠だけをJA/ENで簡潔に示す (LL-483)。小さなオリジナルSVG spriteをページ内で1回定義し、両話者で参照してmobileでも人物像を見せ、CSSは全detailで共有する。
- **教訓**: 生成済みcontentに配役versionが無いとき、絵とlabelの変更を「そのキャラクターが元から発言した」と扱わない。新台本のpromptと旧台本の表示provenanceを分け、台本・記事事実を上書きせず、旧名の修正は文脈が明白なvocativeだけに限定する。非公開画像を直接流用せず選ばれたデザインの特徴から独自に描き、試作状態は開発文書へ保持する。繰り返し表示する絵とCSSのstatic build負荷も計測する。

### LL-482: 選ばれた非公開デザイン参照と元画像の公開許可を分ける
- **事象**: 記事末尾のポコは、以前の変更が統合済みでも丸い金色の独自絵のままで、利用者が選んだ外見と一致しなかった。別リポジトリの正面・三面・表情の参照画像は`canonical`というファイル名を含む一方、manifestでは候補と明記されており、元PNGを公開リポジトリへ複製する許可も確認できていなかった。
- **根本原因**: main/developへの統合やファイル名を利用者による造形の採用・画像バイナリの再配布許可と同一視すると、視覚的に違う絵を完成扱いするか、確認前に非公開の画像を公開してしまう。文章設定だけの抽象的な描画は、具体的な顔・耳・体型・ポーチの比率を保証しない。
- **対策**: 非公開の参照は特定commitとSHA-256で読み取り、正面・三面・表情を局所比較する。Webには葉脈のある2枚の耳、横長クリーム色の顔、青緑のフェルト風体、斜めの肩紐とポーチを持つ独自のSVGだけを追加し、元PNGはリポジトリ、PR、Pagesへ移さない。試作状態は文書とdraft PRで保持し、読者向け画面には制作経緯を出さず、実際のPR Previewを参照画像と並べた利用者の明示的な視覚承認があるまでPRをdraftのままにする。
- **教訓**: キャラクターデザインの選択は元画像バイナリの公開許可でも、後で描く別のイラストの事前承認でもない。非公開素材はmainにあると推測せずimmutableな参照で個別に確認し、公開側はオリジナルの造形をviewportと小さなアバターで比較したうえで別途承認を待つ。
- **追補**: 初回SVGは右目のクリーム色の内縁だけを欠き、目のgroupが存在するという構造testだけでは検出できなかった。左右の実描画を拡大して比較し、内縁が2件あることをE2Eへ固定した。対称な造形要素は親groupの存在だけでなく、左右それぞれの構造と描画を検証する。

### LL-483: 対話を読む人へ制作過程や素材管理の内情を説明しない
- **事象**: 実PR Previewのポコ対話欄に「選ばれたデザインから描き起こした試作絵」「元画像は非掲載」「旧配役の台本」といった制作・保管の説明を表示し、利用者から「そんな説明はいらない。もっと適切な説明にして」と指摘された。
- **根本原因**: 非公開参照画像の公開権限と旧台本の保全を明記する開発・レビュー上の必要性を、記事の読みどころを知りたい読者への説明と混同した。AI対話の根拠を示す既存文の下へ制作経緯を重ねたため、情報が重複し読む目的から逸れた。
- **対策**: 制作・権利・旧台本の扱いはREADME、LL、draft PRへ保持し、読者向けにはポコと当サイトのTECHガイドが記事の要約と収集情報をもとに読みどころを語るAI生成の対話であることだけをJA/ENの一段で示す。不要になった段落とCSSを削除し、E2Eで両言語の説明と制作過程文言の不在を固定する。
- **教訓**: 透明性は内部の制作履歴を読者へ全部見せることではない。画面の説明は「これは何か、何を根拠に読めるか」へ絞り、素材の権利確認、試作状態、保存済み台本の移行契約は開発文書・PR reviewで管理する。

### LL-484: 対話の説明を画像横のGrid列に固定すると語中で折り返す
- **事象**: 実PR Previewの対話ヘッダーで、利用者が「文字の配置に問題」と指摘した。約948px幅の画像ではAI説明がキャラクター2人の右側だけに押し込まれ、日本語の「読みどころ」が「読みど / ころ」に分断され、AIバッジも本文へ窮屈に接していた。
- **根本原因**: `.ed-chat-duo`をGridの2行にまたがらせ、`.ed-chat-notes`を常に右列へ固定したため、説明文が長いほど画像幅を差し引いた細い列で折り返された。日本語はその列内で語中改行でき、段落内のinlineバッジも後続行の開始位置を揃えなかった。
- **対策**: 対話パネルをinline-size containerとして扱い、内容幅が930px以下では画像と見出しの次の行へ説明を2列分の全幅で置く。十分な幅のdesktopでは既存の右列配置を保つ。AIバッジと文を小さな2列Gridで揃える。なおmobileで「収集し / た情報」が残ったため、「記事の要約」「収集した情報」「読みどころを」「AI生成」だけをinlineの非分割spanにし、接続詞「をもとに」を「から」へ短縮して390pxでも2行に収めた。320pxで「読みどころ / を語る」と助詞だけが次行へ孤立する経路もあり、助詞を同じ短い単位に含めた。320〜1280pxのJA/ENで説明幅、バッジとの間隔、語句の行位置、横overflowをDOM寸法で検証する。
- **教訓**: 語中分断を`nowrap`で全段落へ強制したり短縮文だけで隠したりする前に、その文へ配分されたGrid trackの幅と隣接画像の占有を実測する。情報の階層は保ったまま、利用可能なコンポーネント幅に応じて説明の所有行を変え、バッジと本文は折返し後の開始位置まで揃える。広さの是正後も残る語中改行は、その意味単位だけを保護し、段落全体を切り詰めない。
- **追補（本文幅の対話）**: PR #386で利用者の選択により、上記の外側パネル、930pxのcontainer query、広い画面での右列配置を廃止した。現行の対話は本文と同じ幅（JA 40em / EN 68ch）と左右の余白（32px、820px以下は18px）に揃え、外側の塗りと枠を持たず、見出しの上に1pxの区切り線だけを置く。AI説明は全幅で画像と見出しの次の行に置き、AIバッジとの2列Gridと語句の非分割spanは維持する。吹き出しはポコが左、TECHガイドが右で、640px以下では全幅に揃える。塗りは話者ごとにポコ`#2c3a36`、TECHガイド`#25303f`で固定し、記事のカテゴリ色に連動させず、枠線は見せない。発言のアイコンは32px（ポコは顔の切り抜き）、文字は15pxとする。本文の幅や余白を変える時は`.ed-chat`の`--chat-measure`と`--chat-gutter`も合わせる。JA/ENでの本文との左右端の一致と、塗り・枠線・寸法がカテゴリ色で変わらないことをE2Eで確認する。

### LL-485: 記事の字間とメタデータはsource CSSでなく実表示・実母集団を測る
- **事象**: 日本語本文の字間が行ごとに伸び、記事末尾には英語slugのトピックと、平均・重要度・寿命・収集時刻が同じ重みで並んだ。Meta Oneの保存本文には不自然な空白が無い一方、実ブラウザの段落は320/390/948/1280pxで`text-align:justify`かつ`text-justify:inter-character`だった。
- **根本原因**: 両端揃えが日本語の文字間を引き伸ばした。さらに本文の`set:html`から生成された`a.kw`にはAstroのscoped属性が無く、source上の左右padding付き装飾はcomputed padding 0・下線なしで**実際には適用されていなかった**。出典の直近30件平均は比較対象0件でも閲覧記事自身の重要度を平均として返し、archive-onlyで事実と違う値を表示できた。保存済み重要度が旧データで過大なreleaseは表示側で補正されるが、カテゴリ内の同等以上件数は保存値のまま比較し、同じ行のラベルと分母が別の尺度になっていた。
- **対策**: 本文を言語別の読書幅、左揃え、自然な改行へ整え、見出しと段落の左端を揃えた。生成linkには親でscopeを保つ`:global(a.kw)`からpadding無しの下線を適用する。タグのraw key、href、検索/SEO metadataは維持して表示名だけを整え、5件を超える分はnative disclosureへ置く。出典・公開・重要度は上部に残し、収集・比較値は`dt/dd`で母集団とJSTを明記する開示面へ移した。source平均は`{average:number|null,listedCount:number}`とし、0件は「記録なし」、実件数は最大30件と区別する。カテゴリ内比較は対象記事と比較記事の双方に`effectiveImportance()`を使う。AI生成の説明は本文付近に常時表示する。
- **教訓**: Astroの生成HTMLではsource CSSにselectorが存在するだけで適用を断定しない。computed styleと実描画、保存された文章を別々に確認する。記事本文のjustify、語リンクの余白、初段落の字下げは混在言語で字間と視線の起点を乱しやすい。統計はfallbackで値を捏造せず、比較母集団0件と観測済み件数を型・表示・回帰テストで分離する。

### LL-486: 記事幅は実 CSS viewport と各レールの矩形から判断し、共通 header の子要素への誤適用を防ぐ
- **事象**: 記事詳細の2000px画像では左右と本文周辺の余白が大きく見えた。実PreviewのCSS viewportで900→901pxになると、単列の本文左右余白130/130pxから左レール228px＋右非表示による293/49pxへ急変し、1180pxでも396/144pxの非対称が残った。1280px時は左レール236px・主列996px・右レール非表示の一方で本文最大640px、対話994pxまで広がった。1360pxで右レールが突然復帰し、スクロール時には対話見出しと左右レールの先頭がサイトヘッダーへ重なった。
- **根本原因**: 共通layoutが901–1359pxで右レールを一律非表示にしつつ、901pxで左レールだけを復帰させ、記事に特有の読書幅と右側の目次・出典情報を考慮していなかった。`<header class="ed-chat-head">`は全`header`へ適用するsticky/暗色背景/blur/z-indexを継承し、aside/TOCのtop 72–80pxも実ヘッダー下端109–117pxより上だった。画像の物理ピクセル幅はbrowser zoomやDPRを含むため、CSS viewportと同一視できない。
- **対策**: 記事だけの`.layout.entry-layout`を設け、901–1180pxでは片側だけのTimelineカテゴリレールを隠し、主列を最大960pxで中央へ寄せた。Header Categoriesと記事Heroのカテゴリリンクは残す。1181–1359pxは左/本文/右の3列、広幅では右レールを最大360pxへ伸ばし、本文640px/68chと共通1680pxキャンバスは保つ。対話ヘッダーの誤継承をscopeして打ち消し、stickyレール・TOCとanchorの位置をヘッダー下へ移した。狭幅のbreadcrumb/topicと新たに表示するTOCの操作面も45pxへ広げた。固定ボタンの重なりに関する利用者判断はLL-491へ分離する。
- **教訓**: screenshotのラスタ幅からCSS viewportを推測せず、`innerWidth`、`documentElement.clientWidth`、`visualViewport.width/scale`、DPR、`outerWidth`を分けて測る。片側railだけを残すと、横overflowが0でも本文の左右余白が250px以上偏る。読書本文のmax-widthを外して無理に広げず、狭い画面は主列を中央に戻し、両railが入る幅では余剰幅を記事特有の補助レールへ配分する。globalなelement selectorはcomponent内の同じHTML tagにも作用するため、DOMRectに加えてcomputed position/background/layerを確認する。
- **追補**: Pokoの既存E2Eは「viewportが1280pxなら対話の説明は絵の右」という近似を固定していたが、右レールを表示した後の対話は758pxで、930px以下のcontainer queryにより説明が全幅の次行に置かれる正当な状態になった。テストはviewport幅ではなく対話のcontent-box幅を測り、948pxの境界fixtureは十分広い親を持つviewportで試す。component queryの検証にpage幅のproxyを使わない。このcontainer queryと948pxの境界fixtureは、対話を本文幅に揃えたPR #386で廃止した（現行仕様はLL-484の追補）。
- **追補（左レール維持）**: PR #386で記事詳細の左カテゴリレール（`Sidebar`）を一度外し、主列を最大960px、本文を44em/76chへ広げたが、利用者から「左側メニューがあったほうがよい。記事の幅が間延びして見える」と指摘があり、同じPRで戻した。上記の3列・本文640px/68chが現行仕様である。Heroも同PRで一度220pxへ縮めたが元に戻し、320px（820px以下は190px）を現行仕様とする。右レールは目次だけを固定せず、1181px以上では高さに関係なくレール全体を`sticky`にして内部スクロールさせる。下端はLL-491の固定「ページ上部へ」ボタンより12px上で止め、ボタンを動かしたり隠したりせずにレールの文字との重なりを防ぐ（高さ789/820/821/900pxと幅1180/1181pxをE2Eで確認する）。`.rail-metrics span`のような子孫の要素selectorは、ラベル内のi18n用`span`にも枠を付けるため、直下の要素かclassに限定する。

### LL-487: 固定の「ページ上部へ」は読書中の実文字に重なる場合がある
- **事象**: 記事の固定FABはmobile tabbarとの最終距離を8px以上にしても、スクロール時に実テキストのRangeへ重なった。元のPreviewと幅変更後の双方で390pxの本文が最大391 CSS px²、948pxの関連記事が最大454px²、1181/1280pxの右レールが最大1064px²、1440/1680pxの右レールが最大834px²遮蔽された。1784px以上の余白に出る幅だけは重なりが無かった。
- **根本原因**: `position:fixed`でviewport右端へ置いた44pxボタンの下を本文やstickyレールが流れるため、画面全体の横overflow0、ボタン自身の44px、tabbarとの安全距離、中心hit-testのいずれも文字の可視性を保証しなかった。mobileで入口の8px transformだけを止めても、本文との遮蔽は残った。1180px以下だけをin-flowへ移しても、1181–1680pxの右レールで同じ問題が続く。
- **対策**: 初版は文字・画像・操作面を実矩形で照合して交差中だけ隠したが、読書中にほぼ見えないことを利用者が拒否した。最終判断はLL-491の常時表示を優先し、↑の丸い52pxボタンを画面右下の一定座標に固定する。本文やレールとの重なりは了承済みとし、mobile tabbarとfooterには固定の間隔を取り、メニュー等のモーダル中だけ操作を外す。JavaScriptが無い時は同じanchorが記事末尾に残り、2個目のボタンは出さない。
- **教訓**: fixedな補助操作はスクロール中に文字へ重なり得る。非交差を絶対条件にすると狭い画面やsticky railのある画面では操作自体が消えるため、利用者が重なりを許容して常時表示を優先した場合は、実際の操作可用性、tabbar/footerとの間隔、focusとpointerを受入条件へ切り替える。

### LL-488: 「トップに戻る」はトップページへの遷移に見える
- **事象**: 記事内の戻るlinkに「トップに戻る」と表示したところ、読者は現在の記事の先頭でなくサイトのトップページへ遷移すると解釈した。
- **根本原因**: 「トップ」がページ内の上端とサイトのHomeの両方を指し得るのに、操作label・tooltip・accessible nameで到達先を区別しなかった。
- **対策**: 記事だけの↑操作をJA「ページ上部へ」、EN「Scroll to top」に統一し、focus/hoverで見えるtooltipとaccessible nameに同じ文を使う。URLは記事のまま上へ移動し、Homeへ遷移しないことをkeyboard/クリックの回帰で確認する。
- **教訓**: ページ内scrollとサイト内navigationを同じ「トップ」という語にしない。iconだけで意味を補わせず、可視の補足と操作名が効果を正確に表すようにする。

### LL-489: FABのhover tooltipはボタンと別の表示矩形を持つ
- **事象**: ↑ボタン自体は実文字と非交差なのに、当初左へ固定表示したhover labelは948/1181/1280/1440pxの読書中に本文文字へ重なった。
- **根本原因**: ボタンの52px円だけを安全判定に使い、focus/hover時に別の幅で広がるlabelを同じ遮蔽判定に含めていなかった。
- **対策**: 初版はtooltipまで本文と非交差になる場合だけボタンを表示したが、常時表示が優先になったため、説明は上方の一定位置でJA/ENを表示し、viewport内とtabbar/footerとの間隔を確保する。tooltipは`pointer-events:none`で円の外側のclickを奪わず、hover/focusで文が読めることを検証する。本文・レール文字との交差は利用者が明示許容した。
- **教訓**: fixed controlの可視状態には本体と追加説明の別々の矩形がある。本文との非交差を満たすために操作を消すかどうかは利用者の優先順位で決め、常時表示の場合もtooltipの言語、可視性、viewport内配置、pointer非干渉を別々に検証する。

### LL-490: 固定FABの座標と可視性は別の受入条件である
- **事象**: 記事の↑ボタンは内容との交差を避ける候補探索で、390pxでは下端offsetが69/133/261px、1280pxでは記事側余白と画面端をスクロール位置ごとに行き来した。利用者には読書中にボタンが飛び回って見えた。
- **根本原因**: ボタンとtooltipの非交差だけを成功条件とし、同一viewportでの固定座標という操作の予測可能性を検証していなかった。1181–1440pxの右レールでは画面右下が9/9標本で塞がるため、到達性を求めて移動するほど位置の揺れが増えた。
- **対策**: 画面右下に1つのanchorを定め、モバイルtabbarの高さとsafe area、desktop footerの高さを使いscrollと無関係なoffsetにする。衝突時に隠す案は最終的に利用者から「最下部に行かないと表示されない」と再指摘されたため撤回した（LL-491）。位置の固定と本文上でも操作できることを両方E2Eで守る。
- **教訓**: 可用性を最大化する位置探索は空間的な一貫性と対立し、同座標のまま隠す方法も操作の可用性と対立する。固定座標と常時可視は別々に合否判定し、どちらか片方が正しいだけで完成とみなさない。

### LL-491: 読書中の固定操作は本人が重なりを許容したら「常時可視」を優先する
- **事象**: 画面右下に固定した↑を、本文や右railの実文字とtooltipが交差する間だけ隠すPreviewでは、390pxは最下部付近、1181–1440pxはsticky railのためほぼ全scroll位置で見えなかった。利用者は「最下部に行かないと表示されないので、オーバーレイされてもいいので常時表示して欲しいです」と優先順位を変更した。
- **根本原因**: 見た目の非交差を補助操作の利用可能性より優先し、「右下の座標を固定」「読書中いつでも押せる」を独立の受入条件にしていなかった。安全な位置が無い中間幅では衝突検知が機能するほどFABの意味を失った。
- **対策**: 本文・対話・rail・画像を読書中に走査して隠す処理を撤去し、52pxの丸いlinkを全scroll位置で同じ画面右下へ表示する。位置はmobile tabbarの実高とdesktop footerの実高に固定の余白を足して決め、重なりを許容した本文文字のために読書幅は削らない。modal中のkeyboard/inertだけは保ち、hover/focusのJA/EN tooltipは円外のpointerを取らない。全幅・top/mid/endで座標、可視性、hit、focus、tabbar/footer間隔、同記事上部への遷移、no-JSをE2Eと実ブラウザで固定する。
- **残余トレードオフ**: local built previewの1280x900では、実right-rail記事linkの矩形`x=1055..1253`とFAB`x=1204..1256`が右端49pxで重なる。この49px内のhitはFABだが、残り149pxはJA/ENとも可視・クリック可能で、FABのhover/focus tooltipを表示しても操作できた。同じ実linkへTabで到達しEnterでHTTP 200の記事へ遷移することも確認した。これは「円内だけpointerを取る」優先の下で残る限定的な遮りであり、rail link全面をクリック可能と誤って報告しない。検証用fixtureはこの198px link/49px重なり/149px残余を再現し、44px以上の操作帯とtooltip表示中のpointer・Tab/Enterを守る。
- **教訓**: collision-freeとalways-availableは狭いviewportでは両立しないことがある。本人が実際の遮蔽を知った上で可用性を選んだ場合、旧い非交差assertionを残して機能を隠さず、意図したオーバーレイと他の主要操作面の安全を分けて測る。

### LL-492: job fingerprint のechoは会話を生成したconsumer codeの証明ではない
- **事象**: 旧 `worker-body` は新版jobのpublisher fingerprintをそのまま `b:` cacheへ転記して旧ソラ/博士の6発言を生成できた。新版Publisherは同じfingerprintのcacheを通常本文mergeで採用し、既存本文向けのchat-only lookupはfingerprint自体を検査せず会話を追加できた。
- **根本原因**: job由来の互換性markerと、実際に生成したconsumerのprompt/persona revisionを同一視した。chat-only laneはKVを読むだけで不適合cacheの再生成経路も持たなかった。
- **対策**: 新版consumerはコンパイル済みの会話revisionをcurrent jobで生成した6発言にのみ付け、旧/無印jobでは本文だけを生成する。Publisherはjob/cache fingerprintとcompiled revisionの双方を通常・chat-only・最終mergeで確認し、本文と既存sidecarのrevisionなし対話は保持する。不適合または未生成の会話は共有Queue枠から最大5件/runで再送し、修復不能はtelemetryへ明示する。直接KVへ書く旧backfillは停止する。旧consumerの新版fingerprint echoを2経路で失敗させるRED commitから実装し、consumer sourceをfingerprint対象へ加えた。
- **教訓**: producerが送ったversionをconsumerがechoしてもconsumerのコード出自は証明されない。生成者由来のmarkerを別に記録・検証し、read pathだけでなく最終merge境界を守る。cacheを拒否するだけではlivenessを保証できないので、boundedな再送と修復不能のrelease STOPをセットにし、受入済みの旧sidecarを一括失効させない。

### LL-493: bridge-last rolloutの事前gateへ新版Publisherの実処理結果を要求しない
- **事象**: 旧consumer drainの代替安全条件へ、新版cacheから本番sidecarへ6発言がgraftされたread-backをmain merge前の必須条件として置きかけた。
- **根本原因**: R-027のbridge-last順序では、旧bridgeが新版Publisherのfingerprintを拒否する。main mergeと別承認のbridge置換が終わる前は新版jobを処理できず、post-releaseの実結果をpre-mergeに要求すると達成不能な循環gateになる。1 runのbounded repair telemetryも全件進捗の証拠ではない。
- **対策**: PRE-MERGEはimmutable diff、旧binaryの新job echoを含むRED→GREEN、全chat ingressのコード上の拒否、既存sidecar6発言の保持、別途承認されたconsumerのpublic revision read-backに限定する。POST-MERGE/bridge置換後は実cacheと同じIDのsidecar反映・修復進捗・既存本文の不変を確認し、不能ならproduction完了宣言と追加反映を停止して承認済みrollbackを検討する。provider read-backが無ければ前段で旧drain代替を承認しない。
- **教訓**: staged rolloutのgateは各段階で実際に観測可能な事実だけを前提にする。code-safetyとproduction livenessを分け、後段でしか起きない副作用を前段の通過条件へ持ち込まない。bounded telemetryを全件の実証に読み替えない。

### LL-494: 保存予算で除外中の本文 Queue に全件の有限 ETA を示さない
- **事象**: `data/bodies.json` が9MBの保存上限にほぼ達した本番snapshotで、持ち越された`bodyBudgetEvictedIds`に322件あり本文Queueの候補から除外されていた。それでも`bodyBacklog=588`と1 runの上限30件から`bodyQueueDrainEstimateHours=20`が保存され、公開Statusは全件が20時間ほどで処理されるように見えた。直近の実送信は6件だった。
- **根本原因**: 生成器のcapによる割算は、容量制限による永続的な候補除外も実送信数の変動も考慮しない。保存済みの数値をそのまま公開ETAにすると、Queueが動いていても処理対象外の本文に完了時刻を約束する。
- **対策**: Webは今回のprune数ではなく持ち越し済みの除外ID集合を検証・重複排除して数える。除外がある間は本文待ちと除外件数を別々に示し、Statusとmetricsの有限ETAを抑止する。未記録と空集合を区別し、Queueの停止・障害・収集再開待ちは従来の状態を保つ。生成器・Queue設定・保存済みartifactは変更しない。
- **教訓**: throughputからの見込みは、対象の全件が実際に処理可能な場合だけreader-facingに出す。eligibilityと保存budgetはcapとは別のgateであり、持ち越し除外が1件でもあれば全件ETAを隠す。未記録を0件へ補完せず、見込みの有無、待機件数、除外件数、ARIA/機械可読値を同じsnapshotで揃える。

### LL-495: developの古い生成dataは文書だけのpre-pushを止めず、変更範囲で鮮度を判定する
- **事象**: Publisherのdata-only commitをdevelopへ複製しない方針の下、developのindexは約334時間前で、文書・規則だけのPRでもローカルpre-pushの全unit中の36時間鮮度検査が失敗した。他のdata-schema 56件は通過し、PR CIは既にimmutableな最新main dataを使っていた。
- **根本原因**: developへ同期しない生成dataと、ローカルhookが無条件にcheckoutのindex時刻を検査する条件が矛盾した。一方、secret scan用の`origin/main..HEAD`は新規branchで過去のdevelop Web変更も含むため、そのpush rangeを文書だけのPR適格判定へ流用すると誤分類する。
- **対策**: hookとdata-schema testは単一の共有helperで、remote `origin/develop`の実SHA、追跡ref、HEAD/remote push、祖先関係、クリーンなtracked tree、developからの累積diffとfile modeを確認する。文書・規則Markdownとpolicy自身の4ファイルだけが古いindexの**時刻検査のみ**WARNになる。未知path・data・アプリ/生成コード・main/release・ambiguous ref・Git errorはstrictに戻し、secret scanのpush range、全unitの他の検査、Web build、E2E、CI側の36時間gateは変えない。
- **教訓**: feature→developとmainの生成data更新を分離したbranch topologyでは、ローカル鮮度検査の適用範囲もPRの実差分で限定する。例外を設ける場合はpushで増えたcommitだけでもmainとの差分でもなく、検証済みdevelop baseからの**全PR差分**を見る。baseが動いた時や判定不能時は例外を取り消し、少なくとも一つの受入条件を黙って省いた成功形にしない。
- **追補**: 共有worktreeで`GIT_`prefixの環境変数を全削除したremote照合は、実環境がremote通信へ使う`GIT_CONFIG_*`や`GIT_ASKPASS`まで消して`ls-remote`を失敗させた。一時repoのtestではこれらを消す必要があっても、本番hookの子processは`GIT_DIR`・`GIT_WORK_TREE`・`GIT_INDEX_FILE`などrepository-pinning変数だけを除き、通信設定を維持する。推測で認証値を表示せず、sanitized subprocessのexit codeで切り分ける。

### LL-496: shard 全欠落と再シリアライズしたハッシュを移行済みsnapshotの証拠にしない
- **事象**: 4 shardの一部欠落は検出できたが、indexが移行済みを宣言した後に全4件が欠落すると、Web、Publisher、plain Node readerが凍結済み旧本文を正常な現行値として読み得た。WebはJSON importを再シリアライズしてSHA-256を照合したため、実ファイルbytesが変更されても同じJSON値ならindexのdigestと一致し得た。
- **根本原因**: ファイルの有無だけでlegacy/shard modeを決め、同じcommitのindex healthが宣言する保存modeを入力にしていなかった。また、JSONとして等価な内容とGitへcommitする正確なbyte列を同一視した。
- **対策**: 旧modeとshard modeをindex healthへ照合し、shard modeで全件欠落した場合もfail-closedにする。Webはraw importの実bytesをdigest検査し、Publisherとmigration、plain Node reader、CI snapshotも同じmode・全件inventory・digestを検証する。旧sourceは削除せず復旧に必要な明示手順だけで利用する。
- **教訓**: 非原子的な表示側fallbackで保存形式の移行を隠さない。旧fileが残っていても新modeが確定したら新集合の完全性が必須であり、indexが宣言したmode・個数・hashを実bytesで検証する。JSONの再シリアライズは元fileのintegrity proofにならない。

### LL-497: Web unitの旧file mockは実shard globと独立にしないとfull suiteだけ失敗する
- **事象**: legacy modeでは通るWebのunit testが、4 shardを一時配置して全unitを実行した時に5件失敗した。indexを旧fixtureだけでmockしたtestは実shardと保存modeが一致せず、旧`bodies.json`だけをmockしたtestは実shardが優先され、想定した5件でなく現行1,156件を読んだ。
- **根本原因**: JSON importのmockは`import.meta.glob`が見つける別の実ファイルを隔離しない。片方のstorage modeしか持たない開発データで成功したことを、移行前後の全unitで成功する証拠として扱った。
- **対策**: synthetic indexを使うcollection testは本文reader自体をmockし、本文の品質・出典判定はstorage入力を受けるpure helperへ独立fixtureを渡す。実readerのmode、index marker、raw shard digestは別のschema/Publisher/Web build testで検証する。legacyと4 shardの双方で同じfull suiteを実行する。
- **教訓**: 保存形式の移行でfixtureを旧fileだけへ差し込むと、globや自動発見した新fileがmockをすり抜ける。生成dataの任意modeに依存しないunit fixtureを作り、productionのfail-closed guardをtest環境だけで無効化しない。

### LL-498: 新しいworktreeではunitが通ってもhookのroot Playwright binaryが無い場合がある
- **事象**: 4 shardのWeb build、全unit、全Playwrightを個別に通した後、通常のpre-push hookはunitとbuildを通過したが`node_modules/.bin/playwright: No such file or directory`でPublisher E2E開始前にpushを中断した。rootの`node_modules`には`@playwright/test`がなく、`npm test`の`pretest`はWeb依存だけを復元していた。
- **根本原因**: 新設worktreeへrootの全devDependencyは自動復元されず、直接起動したhookはrootのbinary pathを要求する。別の実行経路でPlaywrightが見つかっても、そのpathの存在は保証されない。
- **対策**: 失敗したpushの前に保全したdataは承認どおり原bytesとSHA-256へ復元し、rootで`npm ci --no-audit --no-fund`を実行して`@playwright/test`と実行ファイルを確認する。検査skipは使わず、同じfresh-data手順と通常hookで再試行する。
- **教訓**: 新しいworktreeのpush前には`pretest`が復元する対象とhookが直接参照するbinaryを別々に確認する。unitのPASSや`npm run test:e2e`の成功をroot `node_modules/.bin`の存在証明と読み替えず、missing dependencyはmanifestを変えず`npm ci`で再現可能に復元する。

### LL-499: GitHub Actionsのbranch-filtered runs一覧をPublisher鮮度の正本にしない
- **事象**: Worker Healthが`publisher run is stale`で失敗した時、`publisher.yml/runs?branch=main&per_page=10`は9月のrunを先頭に返した。同時刻のunfiltered `?per_page=40`には10月5日のmainで成功した`Publisher / reconcile`が含まれ、同じvalidatorはunfiltered一覧でエラー0件、filtered一覧で約39,600分の誤った遅延を報告した。
- **根本原因**: GitHub APIのserver-side `branch=main`検索が観測時には新しいmain runを返さず、古い部分集合を鮮度判定へ入力した。API内部でなぜその差が生じたかは未確認である。`isPublishingRun()`は既に各runの`head_branch === "main"`を確認していたため、server-side filterへの依存は不要だった。
- **対策**: workflow-runs APIから上限40件のunfiltered一覧を取得し、mainのscheduled runまたは明示されたpublish/reconcile dispatchだけをローカルで選ぶ。developなど他branchとdiagnostic dry-runは除外し、mainのrunが無い、失敗した、または本当に古い場合のfail-closed判定と180分閾値は維持する。実APIのfiltered/unfiltered対照に加え、混在runとmain不在の回帰testで固定した。
- **教訓**: 監視APIのfilter付き結果が古いと疑う場合は、同時刻のboundedなunfiltered結果とrun単位のbranch/eventを比較してから原因を切り分ける。アラート閾値を緩めて隠すのではなく、取得量を制限した上でローカルの既存適格判定を適用し、別branchやdry-runの成功で本番失敗を覆わない。

### LL-500: 合成exact検索はsitemap掲載対象だけを選び、候補ありの失敗を隠さない
- **事象**: 5分判断ジャーニーがHomeの内部`/e/`リンクを検索候補にした結果、本文なしで`noindex`・sitemap非掲載の記事を選び、Pagefindの索引に無い記事のexact検索で失敗した（#357）。
- **根本原因**: 内部記事リンクと検索index収録を同一視した。LL-464の表示バッジ除去・識別子の除外では、候補記事が実際に索引可能かを保証できなかった。
- **対策**: built `/sitemap.xml`のcanonical記事pathを検証し、Home Timeline内でsitemap掲載済みかつ検索に適したタイトルの候補を選ぶ。該当候補なしの場合だけ一致しないqueryで真の0件と3回復リンクを確認し、候補ありなら選んだhrefの可視exact hitを必須とし、見つからなければstepを失敗させる。本文なし/noindex先頭と全候補非掲載をfixtureで固定した。
- **教訓**: synthetic検索の「候補なし」は正当な空状態だが「選定済み候補が検索で見つからない」は回帰である。両分岐を明確に分け、内部linkやtitle条件を検索索引の代理にしない。

### LL-501: quality-audit CLI の型は root typecheck の検査範囲外
- **事象**: `npm run typecheck` が成功しても、監査 CLI と回帰testを指定して直接TypeScript検査すると、Knowledge entry の `title` が optional である型と、カテゴリ件数の未定義可能な添字にエラーが出た。今回の stdout/no-write 追加でCLIを直接検査して初めて判明した。
- **根本原因**: root `tsconfig.json` の `include` は `harness/**/*.ts` のみで、`.claude/skills/quality-audit/run.ts` と `tests/quality-audit-cli.test.ts` は対象外だった。Vitestによる実行成功も型の整合性を証明しない。
- **対策**: 監査entryの必須titleを型に明示し、カテゴリ集計は既存値の未定義可能性を扱った。root typecheckに加えて、CLIとテストを明示指定した`tsc --noEmit`（rootのstrict/noUncheckedIndexedAccess等と同じ設定）を実行し、固定時計のfixtureで既定保存と読み取り専用の同一レポートを検証した。
- **教訓**: package/scriptの型検査範囲を先に確認し、root typecheckが含まないTypeScript CLIを編集したら、そのCLIと対応testを明示指定して検査する。runtime testのPASSやroot typecheckのPASSを、対象外ファイルの型安全性の証拠にしない。

### LL-502: canonical勝者IDの交代前に現行shardの本文・対話を引き継ぐ
- **事象**: `github-copilot`/`github-blog-ai`と`openai-blog`/`openai-news`が同じcanonical URLを交互に収集すると、本文のある旧IDが最終live集合から外れ、新IDは本文・対話なしで公開された。OpenAIの21:30 UTCの実runでも旧shardの4件に有効なJA/EN6発言があるのに新ID側は欠落し、凍結した旧単一sidecarには元IDが無かった。
- **根本原因**: 記事のmergeはcanonical URLを主キーとするが、本文の保持とpruneは記事IDだけで判断した。migrationは旧IDから新IDへ本文だけを`NewBody`として渡し、chatを落としていた。単に旧IDを残しても新IDで本文を読めず、別IDに異なる有効記録があると先着順に片方を捨てる危険がある。
- **対策**: 前回indexと今回のretention対象のcanonical URLからaliasを作り、Queue候補選択より前と最終shard反映時に共通helperで既存body/chat/model/generatedAtを検証して移す。両IDの有効な記録が異なれば例外でpublishを停止し、同内容で片方にだけchatがある場合は検証済みのchatだけを補う。migrationも同じhelperを使い、保持対象外・別URLは従来どおりpruneする。GitHub/OpenAIのfeed交代を2run・双方向で再現し、現行shardの会話を保持する。
- **教訓**: 収集側がURLで同一性を決め保存側がIDで保持するなら、勝者ID変更はstorage migrationを伴う。破壊的pruneより前にimmutableな前回→最終snapshotのaliasを作り、保存済みrecordのprovenanceと衝突を確認する。凍結した旧sourceへのfallbackや再生成を既存本文の引き継ぎとして扱わず、Queue停止・復旧対象外・複数feedの往復を回帰fixtureに含める。

### LL-503: 検証で必ず落ちる要約jobをQueue retryとDLQに回さず、落ちた理由を残す
- **事象**: summary DLQが296件で、24時間にDLQ送り72件・成功3件だった (2026-12-23、Diagnose Cloudflare)。`/health`は`incomplete summary for <URL>`だけを返し、どの検証で落ちたかは分からなかった。`data/index.json` (2,000件) を検証関数に通すと、要約待ちでgrounding済みの4記事すべてが`commercial-plan-conflict`に該当した。
- **根本原因**: `commercialPlanProfile`の地域判定が出典全文の`日本`・`米国`を拾い、「日本語」「日本円」「米国太平洋時間」「日本のCEO」をプランの対象地域として要約にも要求した。忠実な要約はその国名を書かないため毎回落ちた。地域を要求された6記事のうち、実際に対象地域を持つインド向け2記事だけが通っていた。consumerは同じプロンプトで2回試し、Queueが2回redeliverした後DLQへ送り、Publisherは毎時同じ記事を再enqueueした (cooldownはissue markerの1 URLだけ)。
- **対策**: 地域は言語・通貨・時間帯の複合語を除き、プラン・料金語の前後48文字にあるときだけ対象地域とする。consumerは落ちた検証のコードをerrorと作り直しのプロンプトに入れ、作り直しても検証で落ちる要約は保存せずackして`status: "rejected"`を記録する。Publisherのcooldownは`rejected`も対象にする。空・parse不能の出力とAPIエラーは従来どおりretryとDLQに残す。
- **教訓**: 決定的な検証で落ちるjobをredeliverしても結果は変わらず、consumerのいないDLQは誰も読まない。落ちた理由をコードで残し、再試行の経路を1つ (Publisherの再enqueue) に絞る。語の一致だけで事実profileを作る検証は、実データで「要求された件数」と「通った件数」を数えて誤検知を確かめる。

### LL-506: data commitを間引いたら、KVから要約を読み戻す上限も見直す
- **事象**: 2026-12-24 10:01 UTCからWorker Healthが毎回失敗した (要約待ち75〜110件)。エラー文は「the summarizer is not draining the Queue」でQueueの配信停止を疑わせたが、data commitのたびに新しい要約が反映されており、要約Workerは動いていた。mainの履歴からの再現計算では、17:30 UTCに待っていた109件のうち約45〜80件は要約がKVに出来上がっており、読まれていないだけだった。
- **根本原因**: Publisherは毎時35件まで要約を投入するが、KVから読み戻すのも1 runで35件までで、mainに残るのはdata commitをしたrunが読んだ分だけだった。R-026でcommitを2〜3時間に1回へ間引いた結果 (07:36 UTC)、作る量は3時間で最大105件、残せる量は35件になった。同じ日の03:30 UTCのrelease (#415) は、満杯の収集元にも新しい記事の枠を設けており、1日の新着は0〜27件 (前日までの6日間) から約270件に増えていた。10:01 UTCのcommitで新着が一度に69件入り (うち32件はopenai.comの過去記事)、滞留が失敗の基準を超えた。再現計算で各data commitが失敗になる割合は、実際の条件で97〜100%、間引きなしで0〜2%、その過去記事なしで0〜24%だった。確認しなかった記事は要約が無いものとして再投入するため、出来上がっている要約まで作り直していた (再現計算では07:00 UTC以降の350件のうち約120件が重複)。35件は1 invocationのsubrequest制限に合わせた値で (LL-152)、Node jobへ移った後も見直されていなかった。生成と反映の処理量が食い違う、LL-102とLL-116と同じ型の再発である。
- **対策**: `KV_LOOKUP_CAP`を300に上げ、待っている記事をすべて確認してから不足分だけを投入する (要約の確認は同時に35件まで)。空いた枠がすべて本文へ回ると生成費用が増えるため、共有枠は要約1件を1、本文1件を6と数える (公開済み本文458件の文字数からの試算で約5.3倍。思考トークンは含まない)。Worker Healthのエラー文は、確認が上限で止まっていればその上限を先に、そうでなければQueueの停止・大量の新着・releaseによる無効化を挙げる。見送りを挟んだ複数runの回帰テストと、上限がcommit間隔に対して足りることの検査を`tests/publisher-commit-throttle.test.ts`に置く。
- **教訓**: 書き込みを間引く変更では、1時間に作る量と、1時間あたりに残せる量を比べる。実行環境を移したら、古い制約に合わせた上限の理由を1つずつ確かめる。監視のエラー文には、同じ数値になる別の原因も書く。枠を空ける修正では、空いた枠を次に何が使い、費用がいくらになるかまで確かめる。fingerprintが変わるreleaseでは、mainに未反映の要約が作り直しになる (R-027)。release後の最初のdata commitから次のdata commitまでWorker Healthが失敗し続けても、修正の失敗と取り違えない。
