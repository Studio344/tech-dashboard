# 絶対ルールの詳細

> 要点は常時読み込む [.github/copilot-instructions.md](../../.github/copilot-instructions.md) にある。該当領域を変更する前に、その R 番号の全文をここで読む。
> R-001 / R-001b / R-001c / R-027 は全文を常時読み込み側に置き、ここには複製しない。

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
- Worker (consumer / bridge / incremental) の deploy は、経路を問わず毎回ユーザーの明示承認を得る。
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
- explore shortcut は **direct shortcut** であり、`#site-menu` (`navItems`) には **含めない** (LL-054: direct shortcut を menu に重複表示しない)。`navItems` に置く secondary destination は `Timeline` / `Digest` / `Glossary` / `Archive` / `Status` / `About` / `Editorial` / `Privacy` / `Contact` + `Search` action のみ。`Digest` (`/digest`, 朝ダイジェスト) は前日の主要更新をまとめる日次ページで、カテゴリやレーンを見て回る入口ではないので explore shortcut / mobile tabbar には出さず、menu-owned の secondary destination にする (Digest ページでは `Menu` trigger が active になる)。`Glossary` (`/glossary`, AI/LLM 用語集) は鮮度減衰しないキュレーション知見なので explore shortcut / mobile tabbar には出さず、menu-owned の secondary destination にする (Glossary ページでは `Menu` trigger が active になる)。`Privacy` は consent prompt を閉じた後もmobileから広告選択・current-browser data削除へ戻れる永続controlとしてmenu-ownedにする。
- 3 explore shortcut は per-destination のアクセント色で識別する: Categories=`--accent` (teal), arXiv=`--paper` (blue, `.paper`), Knowledge=`--know` (emerald `#34d399`, `.knowledge`)。idle 時も nav-icon に薄い destination 色を付け、一覧性を保つ。Knowledge ページの accent (`#34d399`) と nav ボタン色を一致させる。
- mobile bottom tabbar は `Home / Categories / arXiv / Knowledge / Menu` の 5 action とする。explore shortcut (Categories / arXiv / Knowledge) は desktop header と mobile tabbar の両方に出し、どちらの viewport でも到達できるようにする。Search / Archive / Status / About / Privacy は `#site-menu` に集約する。
- explore shortcut のページ (`/categories/`, `/arxiv/`, `/knowledge/`) では、その shortcut だけを active にし、`Menu` trigger を active にしない (`menuOwnsCurrentPage` は `navItems` 由来なので explore shortcut を含めない)。
- mobile (`max-width: 720px`) では header の `.header-switcher` を `display:none` にし、explore は bottom tabbar に集約する。header nav link row を page top に露出させない。
- `#site-menu` が開いている間に `matchMedia("(max-width: 720px)")` が変化したら、responsive layout が反映された次 frame で dialog を閉じ、変更後の viewport で visible な Menu trigger へ focus を戻す。mobile の portalled trigger を dialog 外へ残したままにせず、desktop→mobile と mobile→landscape の両方向を E2E で検証する。
- homepage banner の `.banner-quick-links` も Categories / arXiv / Knowledge の 3 link を同じアクセント色で並べる。
- nav 変更時は E2E で desktop 3 explore shortcut 表示、desktop hamburger 表示、menu 内 secondary links (Archive / Status / About / Privacy / Search)、menu 内 Categories / arXiv / Knowledge 非表示 (重複なし)、mobile tabbar 5 item と各 item 幅・横スクロールなし、Categories / Knowledge ページで該当 shortcut が active かつ Menu 非 active、menu open/close、Archive / About / Status / Privacy / Search の menu 動線を必ず検証する。

### R-016: トップレベルページに breadcrumb を出さない
> ⚠️ 現行の実装と E2E (`tests/e2e/smoke.spec.ts` の "every route except the home page carries a breadcrumb back to it") はこの規定と逆になっている。owner が改定を決めるまで、この規定を根拠に実装や E2E を変えない。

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
- 新しい再発パターンや根本原因を見つけた場合は、同一セッション内で [docs/lessons](../lessons/README.md) の該当 theme に追記する。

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
- Node publisher は、data commit で初めて一覧に載る記事の図柄の番号を `data/art-motifs.json` へ同じ commit で足す（`scripts/publisher-art-ledger.ts`）。既にある記事の番号は変えず、一覧から消えた記事の行も残す。このファイルは手で編集しない。main を develop へ戻す merge では main の内容を採り、空に戻さない（release PR では `scripts/check-art-ledger.mjs` が、main にある行の欠落と変更を拒否する）。
- Publisher の実行は毎時のまま維持し、main への data commit だけを間引く（Pages build 削減、site-owner 承認 2026-12-24）。直前の data commit（baseline `data/index.json` の `generatedAt`）から2時間未満の run は commit しない。2時間以上経過し、baseline に無い URL の entry が1件以上あれば commit する。新着が無い場合は3時間以上経過し、かつ差分がある時だけ commit する。commit を見送る run は「data 変更がない場合」と同じ経路（zero-file の final snapshot CAS、effects flush、checked heartbeat）を通し、見送った差分は次回 run が main baseline から再計算する。収集 batch は時刻巡回のため、見送り run が集めた batch の新着を失わないよう、各 run は直前の data commit 以降の全時間スロットの batch を再収集する（source batch 数と各 source の約6時間周期は変えない）。この間隔は `worker/src/index.ts` の定数を単一情報源とし、`workflow_dispatch` input や repository variable で上書きできるようにしない。
- 上記の commit 間隔は Worker Health の `data/index.json` 警告閾値（360分）より短く保つ。間隔を3時間より長くする、Publisher の実行間隔や source batch 数を変える、Pages 側の設定（preview deployment、build watch paths、production 自動 deploy）を変える場合は、それぞれ新しい明示承認を必要とする。
- commit を見送った run が KV から読み戻した要約と本文は main に残らない。`scripts/run-publisher.ts` の `KV_LOOKUP_CAP` は、commit 間隔の間に出来上がる要約の最大件数（3時間 × `ENQUEUE_MAX_NEW` 35 = 105）と Worker Health が失敗とする滞留（70）の合計、175 以上に保つ（現在 300。`tests/publisher-commit-throttle.test.ts` が検査する）。commit 間隔か `ENQUEUE_MAX_NEW` を変える時は必ず見直す (LL-508)。本文1件の数え方（`worker/src/body-queue.ts`）を軽くする時は、commit 間隔の間に出来上がる本文が `BODY_LOOKUP_CAP`（35）を超えないかも確かめる。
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
- JSON `/updates/index.json`はlatestCursorと月別sequence範囲を、`/updates/YYYY-MM.json`は全eventを配信する。利用者は保存したcursorより新しい月を取得してsequence順に処理でき、100件上限のRSSや静的endpointの`?since=`を漏れのない履歴APIとみなさない。`/rss/major.xml`は同じ履歴のうち掲載ゲート（要約と解説本文、`docs/09-editorial-quality-plan.md` 4.4）を通る記事の最新100eventのみの購読用投影で、GUIDはevent ID、pubDateは初めて候補になったPublisher snapshot時刻（元記事公開日と区別）とする。
- RSSを購読できることを外部サービスへの自動投稿完了と扱わない。将来の自動投稿は恒久リンク、送信先別の権限・明示承認、topic/channel単位の冪等キー、投稿結果read-back、失敗・rate limit時の停止を先に設計する。既存のPublisher/bridgeのPages deploy禁止とfingerprint/CASを緩和しない。
- 手動シェアは各記事詳細、Timeline/Knowledgeの主要カード、Spotlightで共有シートを優先し、非対応時のみタイトルとURLをコピーする。clipboard拒否時は読み上げだけに頼らず、選択できるタイトルとURLを可視ダイアログで提示し、閉じたら元の共有buttonへfocusを戻す。Top 3、Ticker、compact rowは高密度の判断面なので記事詳細から共有し、表示言語をサイトURLへ保持する。外部元記事URLへ`lang`を付けない。

---

## 🧪 完了ゲート

報告の前に実行する 6 項目は、常時読み込む [.github/copilot-instructions.md](../../.github/copilot-instructions.md) の「完了ゲート」にある。ここには複製しない。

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
