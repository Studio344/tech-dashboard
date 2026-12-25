# tech-dashboard — Copilot 運用ルール

このファイルは常時読み込む絶対ルールの要点だけを持つ。詳細は必要な作業の直前に読む。

| 読むもの | いつ |
|---|---|
| [docs/rules/README.md](../docs/rules/README.md) | 下の「詳細あり」の領域を変更する前に、該当 R 番号の全文を読む |
| [docs/lessons/README.md](../docs/lessons/README.md) | 触る領域の過去の障害 (LL-xxx) を調べる時、新しい教訓を書く時 |
| `.github/knowledge/agentic-rules/agentic-engineering-rules.md` | 探索・計画・検証・branch 運用・依存管理の共通ルールで迷った時 |
| `.github/knowledge/agentic-rules/agent-persona-rules.md` | 応答スタイル・自己改善・エンコーディングの共通ルールで迷った時 |

常時適用の安全契約は `.github/instructions/agentic-core.instructions.md`。共通ルールの導入元は himiyosh/agentic-rules `0.10.0` (`1650f399966b64bddf60890730392d950e2dc7be`)、platform `copilot` / profile `core`。矛盾する場合は安全な側 (確認必須・破壊回避) を採り、判断が割れる時はユーザーに確認する。

---

## 🚨 絶対ルール (ABSOLUTE)

### R-001: デプロイは Cloudflare 経路に限定し、GitHub Actions は data publisher にだけ使う
- 本番反映フロー: **`main` push → Cloudflare Pages Git Integration が build & deploy**。
- `.github/workflows/*.yml` に `wrangler pages deploy` 等の deploy job を **追加してはならない**。
- `.github/workflows/publisher.yml` は Node publisher の収集、検証、data-only commit、OIDC bridge 経由の Queue / KV 副作用に限定する。Pages / Worker の deploy を行わせない。
- ユーザーが明示的に依頼しない限り、`.github/workflows/` を新設しない。
- **例外 (site-owner 依頼 2026-11-26)**: Worker (`tech-dashboard-summarizer` / `tech-dashboard-body` / `tech-dashboard-harness`) の deploy と `ANTHROPIC_API_KEY` (consumers) / `GITHUB_DISPATCH_TOKEN` (bridge) の登録は `.github/workflows/deploy-workers.yml` だけが行ってよい。trigger は `workflow_dispatch` のみ (push / pull_request / pull_request_target / schedule を追加しない)、secret は environment `cloudflare-production` (deployment branch は main / develop のみ。required reviewer は site-owner 選択 2026-11-29 により置かない。人の確認は R-001b の main merge 前承認と R-027 の明示承認で行う) に置き、key は stdin で `wrangler secret put` に渡す。consumers は main か develop、bridge は main からだけ実行し、R-027 の consumer-first / bridge-last 順序を守る。Pages の deploy は引き続き Actions から行わない。回帰ガードは `tests/deploy-workers-workflow.test.ts`。
- **読み取り診断 (site-owner 依頼 2026-11-27)**: `.github/workflows/diagnose-cloudflare.yml` は `workflow_dispatch` のみで main / develop から実行し、environment `cloudflare-production` の token で `scripts/diagnose-cloudflare.mjs` が GET と読み取り専用 query だけを送る。要約生成のトークン使用量の集計 (`scripts/summary-usage.mjs`) も同じ診断の一部で、読んだ記録を足し上げるだけで何も送らない。deploy、`wrangler`、Queue の purge / retry、KV の書き込みを追加しない。回帰ガードは `tests/diagnose-cloudflare.test.ts` と `tests/summary-usage-report.test.ts`。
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

## 絶対ルールの要点 (詳細あり)

各行は守る内容の要点。該当領域を変更する時は、先に [docs/rules/README.md](../docs/rules/README.md) の同じ番号の全文を読む。

### Cloudflare・秘密情報・hook
- **R-002** Pages project は `tech-dashboard` (GitHub Studio344/tech-dashboard、production `main`、root `web`、`npm run build` → `dist`、Node 22、`techdb.studio344.net` / `tech-dashboard-6a7.pages.dev`)。固定値を変えない。
- **R-003** Cloudflare API は Wrangler の OAuth token を再利用し、新しい token を頼む前にそれで足りるか試す。token 値を画面・ファイル・commit へ出さない。
- **R-006** CI と pre-push は `npm run build:web` を必ず含む。`npm run test:all` は typecheck → unit → web build → e2e の一括 gate。
- **R-008** pre-push は unit / web build / e2e を必ず実行する。pre-push からの Worker deploy は、`RUN_WORKER_DEPLOY=1` を明示した `main` push で `worker/` に差分がある時だけ (Actions 経路は R-001)。通常 push で `wrangler deploy` しない。Worker (consumer / bridge / incremental) の deploy は経路を問わず毎回ユーザーの明示承認を得る。deploy 後は `scripts/verify-worker-deploy.mjs` で伝播を確認する。
- **R-009** 秘密は `.gitignore` と `scripts/scan-secrets.mjs` の両方で防ぐ。pre-commit (staged) と pre-push (range) の scan は省略不可で、`SKIP_TYPECHECK=1` でも外れない。手動監査は `npm run secrets:scan:worktree`。scanner は値を出力しない。

### data・要約・本文
- **R-011** fresh entry の merge で既存の `titleJa` / `summaryJa` / `summaryEn` を失わない。`summaries:apply-cache` は品質 gate を通った title / summary / importance / tags だけを index へ書き、本文を書き戻さない。
- **R-012** `data/index.json` の全 live entry は `summaryJa` / `summaryEn` を両方必ず持ち、本文を持たない (8MB 予算)。本文は ID hash の `data/bodies-0..3.json` に置く。欠落・hash 不一致・ID 交代時の競合は fail-closed とする。旧 `data/bodies.json` は復旧用に凍結し、削除も fallback 利用もしない。保持対象は evergreen、importance 2/3、直近 `BODY_RETENTION_DAYS` 日。byte 予算は合計 18MB (hard 20MB)・各 shard 9MB (hard 10MB)。data-only 生成物を develop PR へ入れない。filler body を作らない。
- **R-013** publish 前に決定論的 summary fallback を適用し、両言語の要約を必ず埋める。本文は fallback しない。出典の根拠が足りない entry を生成対象にせず、出典と矛盾する生成物は全境界で共通 contract により拒否する。`titleEn` は実 `summaryEn` からだけ補完する。publishable 判定は要約だけで行う。
- **R-007** 生成は Anthropic Claude API だけを使う (`worker/src/anthropic-client.ts`、`claude-` で始まる ID のみ)。Copilot 経路を復活させない。`ANTHROPIC_API_KEY` 未設定は明示エラー (ローカル `npm run collect` だけは警告して要約を省く)。`temperature` / `reasoning_effort` を送らない。本番 model の変更は小 batch の smoke test 後に行う。
- **R-017** broad feed と、対象外記事が混ざる専門 feed は `harness/registry.ts` に include / exclude / 件数上限を持つ。ノイズ語は registry の `*_EXCLUDE_KEYWORDS` だけに置き、テスト側に独自語を足さない。判定は title で行い URL を見ない。category 変更時は `source-meta.ts` と既存 data / archive / stats を同時に直す。Zed は `cursor` 系、実務・LLM essay は Research に入れない。
- **R-022** 鮮度で価値が落ちない知見 source は `evergreen: true` とし、hot 期間の経過後も `warm` に留めて archive / 削除しない。`/knowledge` への掲載は `web/src/lib/knowledge-eligibility.ts` の単一 helper が raw title / snippet / source だけで entry ごとに決め、生成文を使わない。source を変えたら同期・`migrate:evergreen`・gate・承認済み Worker deploy まで行う。
- **R-032** 主要更新の履歴は `data/updates/` を正本とし、`web/src/lib/major-updates.ts` の単一 selector で選ぶ。canonical URL / topic と単調増加 sequence で二重 event を防ぎ、月別履歴を期間で消さない。`publicationHold` は noindex であって配信禁止ではない。外部への自動投稿は別設計・別承認。

### Publisher・Worker
- **R-026** 収集・大きな JSON 処理・検証・data commit は `.github/workflows/publisher.yml` の Node job だけで行う。`tech-dashboard-harness` は OIDC 検証付き KV / Queue bridge と `/health` だけで、scheduled harness・`cpu_ms`・publish token を戻さない。
  - 開始時の main SHA に固定し、Queue / KV effects は、data 変更時は gate と push の成功後、commit を見送る run は zero-file の final snapshot CAS の成功後だけ flush する。失敗・drift 時は flush しない。
  - 毎時実行、data commit は原則 2 時間 (新着なしは 3 時間) 以上の間隔。自動の full reconcile は `02:17 UTC` 以降の 1 日 1 回だけ (明示の手動実行は可) で、dispatch は `dry_run` と `full_reconcile` を毎回明示する。
  - commit 間隔か `ENQUEUE_MAX_NEW` を変える時は、要約を読み戻す上限 `KV_LOOKUP_CAP` (175 以上に保つ) も見直す (LL-508)。
  - 実行・commit の間隔、batch 数、Pages 設定、R2 / D1 作成、Worker deploy、shadow 化、cutover はそれぞれ新しい明示承認が必要。incremental の `serve` は hard-disable のまま、本番 deploy は Pages Git Integration の単一経路を保つ。
  - Workers Free の request / CPU、Pages の file 数・build 時間の上限は余裕を残した target で fail-closed にする。entry 単位の生成失敗は 503 にしない。repository secret を増やさない。

### Web UI
- **R-004** サイト URL は `web/src/lib/site.ts` の `SITE_URL` だけを使い、ハードコードしない。
- **R-005** `web/src/**` は root の runtime code を import しない (`import type` は可)。必要な metadata は `web/src/lib/` に置く。
- **R-014** HTML / CSS / client JS を変える前に `.claude/skills/modern-web-guidance/SKILL.md` で検索し、該当 guide に従う。mobile・固定・overflow の崩れは `ui-display-guard` も使う。
- **R-015** primary navigation は explore shortcut 3 つ (Categories / arXiv / Knowledge) と Menu。mobile tabbar は Home / Categories / arXiv / Knowledge / Menu の 5 つ。shortcut を `#site-menu` に重複させず、二次導線 (Timeline / Digest / Glossary / Archive / Status / About / Editorial / Privacy / Contact / Search) は menu に置く。nav を変えたら詳細の E2E 項目を全て確認する。
- **R-016** ⚠️ 旧規定「トップレベルページに breadcrumb を出さない」は、現行実装と E2E (Home は 0 件、それ以外の主要 route は各 1 件を要求) と逆になっている。owner が改定を決めるまで、この規定を根拠に実装や E2E を変えない。
- **R-021** 見た目の確認は印象で終えず、DOM 寸法・console / network・画像の読込失敗・focus のいずれかを証拠にする。外部画像は失敗前提で fallback を持つ。
- **R-023** lane ページ (`/arxiv`, `/knowledge`) は Timeline の `Sidebar` を使わず、`.layout.lane-layout` と左の `aside.lane-rail` を使う。Knowledge 一覧は `KnowledgeCard.astro`。
- **R-030** 言語切替は見出しだけでなく、本文・説明・empty / error・tooltip・accessible name まで全 visible copy に適用し、E2E で固定する。

### 作業の進め方
- **R-010** AI Scrum は開発時の運用に限り、Runtime へ組み込まない。複数領域・仕様変更では `.claude/skills/ai-scrum/SKILL.md` を使う。最終判断・差分統合・DoD 判定は親 agent が行う。AI Scrum を使っても、main merge / push、Cloudflare / Worker deploy のユーザー事前承認は緩和しない。
- **R-018** 完了報告の前に `.claude/skills/self-critique/SKILL.md` の C-01〜C-08 を実行し、🔴 / 🟠 を直して再検査する。新しい根本原因は同じ session で教訓に書く。
- **R-019** UX・taxonomy・navigation・信頼性表示の変更は `.github/agents/TechDBAgent.agent.md` で persona 監査を行う。2 persona 以上が同じ原因を挙げたら severity を 1 段上げる。
- **R-020** GPT-5.5 系 model の応答だけは、短い回答を除き末尾に `## 📋 まとめ` の表 (✅ やったこと / ⚠️ 注意点 / 🔜 次のステップ) を付ける。
- **R-024** 役目を終えた branch / worktree は同じ session で片付ける。削除前に clean・反映済み・open PR なし・固有 commit / file なしを確認し、1 つでも欠ければ消さず理由を報告する。未 merge branch の `git branch -D` は、superseded と確認でき、当該 session で名指しの承認がある時だけ。
- **R-025** TechDBAgent の audit mode は read-only。delivery / release mode でも、secret 表示、main 直接 push、force / reset / rebase / amend、本番 data 変更、dirty・固有作業のある branch / worktree の削除は禁止。deploy と `wrangler secret put` は承認なしでは禁止。persona 子 agent は常に read-only。
- **R-028** 同じ checkout で Git を変更する作業と、session automation・別 turn を並行させない。変更の直前に現在 branch・status・push 先を取り直す。
- **R-029** 利用者向け挙動、schema・taxonomy、Publisher / Worker 契約を変えたら `CHANGELOG.md` の `Unreleased` を更新する。
- **R-031** merge 条件は branch-flow・unit / typecheck・Web build・E2E・secret / security・Publisher CAS・明示承認で構成し、session 固有の承認コメントや専用 job を足さない。

---

## 🧪 完了ゲート

完了と報告する前に必ず実行する。

1. 自己批判スキル C-01〜C-08 を通し、🔴 / 🟠 を解消する
2. `npm --prefix web run build` が PASS する
3. `node scripts/lesson-checks.mjs check` が PASS する
4. Pages の最新 production deployment が success で、`https://techdb.studio344.net/` と `https://tech-dashboard-6a7.pages.dev/` が 200
5. 変更に応じて README / docs / 教訓を同じ commit で更新する
6. 出典のない断定を出力に含めない

---

## 📚 Lessons Learned

過去の教訓は [docs/lessons/](../docs/lessons/README.md) に theme 別で置く。**ここへ本文を書き足さない。** 触る領域の file を読み、`LL-xxx` は索引で引く。新しい知見は、ユーザーに指摘される前に同じ session で、索引の「追記の手順」に従って記録する。source の文字列で検査できる教訓は `scripts/lesson-checks.rules.json` に規則と違反サンプルを足す。

機械検査できず、毎回自分で守るもの:

- **秘密と権限**: 秘密を読む作業と branch 操作を subagent へ渡さない (LL-011/018)。subagent の「read-only」指示は filesystem の境界ではないので、終了後に差分を確認する (LL-159)。
- **data 作業**: backfill は最新 `origin/main` を基準に単一 process で行い、大量実行の前に 1 件で試す (LL-009/010/012)。ローカル一括 drain で main の data を巻き戻さない (LL-087)。
- **Git**: 編集前と commit 前に HEAD との差分を見て、意図しない巻き戻しを防ぐ (LL-089)。remote ref の更新と参照、同じ checkout への操作を並列にしない (LL-223/312)。引き継ぐ前に相手 process の停止を実測する (LL-409)。別 worktree では毎回 path を明示する (LL-400)。短縮 SHA を手で補完しない (LL-335)。
- **検証の順序**: web build と Playwright、worktree scan と一時 file を作る test を同時に走らせない (LL-047/189/206)。semantic conflict の解決後は全 consumer を実行して確かめる (LL-401)。
- **E2E**: 先頭カードや当日の corpus を前提にせず、必要な状態を持つ対象を選ぶ (LL-125/221/267)。複数状態を二値の else に潰さない (LL-305)。変化する class や label でなく安定した identity で掴む (LL-227)。localized 文字列を数値の根拠にせず (LL-365)、Intl の区切りを期待値に固定しない (LL-282)。timeout は緩めず、runner 停止・host 負荷・test 自体の累積待ちを分けて調べる (LL-336/357/358/359)。
- **障害対応**: 原因を推測で断定しない。provider 障害、認証、build 停止を分けて確かめる (LL-220/333)。preview URL は推測せず取得する (LL-124)。push の通信失敗は remote ref を照合してから再試行する (LL-244)。
- **rollout**: 旧 writer が publish できないことを実測し、merge 前の証拠と merge 後の反映結果を混同しない (LL-222/493)。
- **製品判断**: 過去に却下された UI を戻す時は表示幅の条件まで確認する (LL-405)。非公開素材は公開許可を別に得る (LL-482)。競争力は persona の回遊で確かめる (LL-059)。
