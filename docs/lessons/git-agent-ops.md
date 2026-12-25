# Lessons: Git、hook、secret、agent の作業手順

> 索引と追記の手順は [README.md](README.md)。

### LL-009: 巨大 `data/index.json` の merge conflict は構造マージと単一 backfill で処理する
- **事象**: `main` 側の最新 worker run と本文 backfill branch の `data/index.json` が競合し、`git show :3:data/index.json` を Node の既定 buffer で読むと `ENOBUFS` になった。また、resummarize を重複起動すると同じ JSON への並行書き込みリスクが発生した。
- **根本原因**: `data/index.json` は巨大化しやすく、行ベースの conflict 解消や既定 buffer のままの一括読み込みに弱い。backfill script は完了時にまとめて JSON を書くため、並行実行に向かない。
- **対策**: `execFileSync` で stage blob を読む場合は `maxBuffer` を明示する。解決は URL/ID ベースの構造マージで行い、backfill は `pgrep -af 'resummarize|tsx'` で重複が無いことを確認してから小 batch で単一実行する。
- **教訓**: data merge 中は「最新 main の entries を保持し、本文・要約だけを構造的に移植する」。生成処理は複数本走らせない。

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

### LL-058: 修正の回帰は「完了前の自己批判」でしか防げない
- **事象**: 複数の変更サイクルを経るうち、一度修正した箇所 (Archive/About のナビ消失、Categories のハンバーガー混入、taxonomy のカテゴリ崩れ) が別の変更で元に戻る回帰が繰り返し発生した。
- **根本原因**: 「テストが通った = 完了」と判断していたが、テストはその時点で書かれた仕様しか守らない。変更の blast radius (他箇所への影響) をその都度全体スキャンしていなかった。
- **対策**: `.claude/skills/self-critique/SKILL.md` を作成し、完了ゲートの **最初のステップ** として C-01〜C-08 の全観点チェックを義務化。チェック項目はナビ・taxonomy・サイドバー・ビルド・data quality・絶対ルール遵守・空状態 UX・ペルソナ回遊を網羅する。
- **教訓**: 自己批判は「気が向いたら」ではなく「完了の前提条件」として手順に組み込む。スキル定義がその実行を強制する仕組みにする。

### LL-060: worktree secret scan は未追跡ディレクトリをファイルとして読まない
- **事象**: `.github/agents/` を新規作成した直後に `npm run secrets:scan:worktree` が `EISDIR: illegal operation on a directory, read` で失敗した。
- **根本原因**: `git ls-files --cached --others --exclude-standard` が未追跡ディレクトリを返す場合があり、scanner が `readFileSync(path)` 前に file / directory 判定をしていなかった。
- **対策**: worktree/current scan では `statSync(path).isFile()` を確認し、非 file は skipped として扱う。binary / size skip と同じく scan 自体は失敗させない。
- **教訓**: secret gate は「検出」だけでなく「新規ディレクトリ追加時にも落ちない」ことが重要。worktree scan は Git の返す path が常に regular file とは限らない前提で実装する。

### LL-087: 「記事が更新されない」の主因は表示バグで、要約バックログは Worker Queue に任せる (ローカル一括 drain は巻き戻し危険)
- **事象**: ユーザーから「新しい記事が追加されない」(トップ LAST 7 DAYS が `9,2,1,0,1,1,1` と激減) と報告。調査の結果、収集は正常 (origin/main 毎時更新、直近24hで393件収集) で、症状は (1) DailySummary への `stats` prop 渡し忘れによる表示バグ (LL-083) と、(2) 要約バックログ (deterministic fallback が約30%) の2点が原因だった。バグ (1) を修正・本番反映後 (#81 マージ済み、本番は `113,121,59,54,43,32,7` を表示)、残るバックログ解消を「ローカル一括 AI 要約生成 (Option B)」で進めようとしていた。
- **根本原因**: (a) バックログの正確な実数は web の `isPublishableEntry`/`isDeterministicFallbackEntry` (data.ts) を**唯一の権威定義**とする。素朴な heuristic (「このエントリは 」prefix + "AI summary not yet available" だけ) では 240件だが、権威定義は JA/EN の needle 変種 ("AI 要約未生成"/"要約が未生成"/"後続の Worker run"/"AI summary pending"/"summary is pending") と synthetic title も検出するため **456件 (30.6%)** で、これが `/metrics.json` の `fallbackPercent:31`・`summaryQueueBacklog:455` と一致する。heuristic で測ると過少報告になる。(b) バックログは**自然減しない**: 06-11 約349件(25%) → 06-15 456件(30.6%) と微増した。総数が intake で増え、さらに evergreen ソース追加 (#83/#84) が intake を押し上げる一方、drain は Worker Queue の `ENQUEUE_MAX_NEW≈30/h` (KV free-tier 1000 writes/day 制約由来, LL-043) が上限のため、intake ≳ drain で steady-state ~30% に張り付く。(c) ローカル一括 drain (Option B) は時間が経つと**致命的に危険**: data/index.json は automated Worker が毎時 main を更新するため、数日前のローカル checkout で生成した古い index.json を commit すると LL-072 (data 巻き戻し) を起こす。仮に最新 main に enrichment を構造マージしても、生成は opus-4.7 で 1-3分/件 × 456件 = 8-23時間かかり、COPILOT_PAT 交換トークンが約30分で失効するため単一セッションでの完遂は脆い。
- **対策**: (1) 表示バグは `stats={STATS}` を渡して修正済み・本番反映済み (LL-083, PR #81)。(2) バックログは production の **Worker Queue (worker-summarizer)** に drain を任せる方針を既定とする (これが fallback safety net の設計 = 想定動作)。ローカル一括 drain は automated publisher が main を継続更新する artifact に対しては原則採らない。(3) バックログ計測は data.ts の権威定義か `/metrics.json` の `summaryQueueBacklog`/`fallbackPercent` を使い、素朴 heuristic で報告しない。(4) drain を速めたい場合は `ENQUEUE_MAX_NEW` 等 Worker 設定変更 + 明示承認デプロイ (R-008/LL-073) が必要で、その際は KV daily write quota (LL-043) のヘッドルームを先に確認する。ソースを増やし続けると intake>drain でバックログ%が漸増し、収集済み記事が公開タイムラインから隠れ続ける点に注意。
- **教訓**: 「収集が止まった」ように見える症状は、まず**収集実態 (origin/main の毎時 commit, collectedAt 直近24h, stats.byDay) と表示ロジックを分けて切り分ける** — 多くは LL-083 型の表示バグ。バックログのような「automated publisher が継続更新する data artifact」の品質は、ローカルで一括生成して commit する誘惑に乗らず、production の drain 機構 (Queue) に任せる。ローカル一括 drain は (巻き戻し・上書き・トークン失効) の三重リスクで、main が数日進んだ時点で obsolete になる。品質指標は UI が実際に使う権威関数で測り、heuristic の過少値で「改善した」と誤認しない。

### LL-089: 編集前に対象ファイルが HEAD と一致するか確認する (stale working tree が LL を巻き戻す)
- **事象**: ナビ改良作業で `.github/copilot-instructions.md` の R-015 を書き換えた後、commit 直前に `git diff` を確認したところ、自分が触っていない `LL-087` / `LL-088` セクション (同一セッションで直前に追加・merge 済み) が **削除差分** として出ていた。作業ツリーは 705 行で、HEAD (8d01335) の 715 行より 10 行少なく、LL-087/088 を欠いていた。
- **根本原因**: 作業ツリーの `copilot-instructions.md` が、LL-087/088 を追加する前の stale な状態だった。`edit` ツールは disk 上の現ファイルに対して old_str→new_str を適用するため、stale なベースに編集を重ねると、そのまま commit した時に HEAD にあった新しい内容 (LL-087/088) を**消す巻き戻し差分**になる。`edit` の各操作自体は成功扱いになり、対象範囲 (R-015) だけ見ていると気づけない。LL-072 (data artifact の巻き戻し) と同型の、instructions ファイル版。
- **対策**: (1) commit 前に必ず `git diff --stat` と、重要ファイルは `git diff <file>` で**意図しない削除差分が無いか**を確認する。特に同一セッションで追記した LL/ルールが消えていないかを見る。(2) stale を検知したら `git checkout HEAD -- <file>` で HEAD 版に戻し、自分の編集 (R-015 / R-022 等) を**正しいベースに再適用**する。(3) 長いセッションで同じファイルを複数ブランチ・複数 PR にまたいで編集する場合、新しいブランチを切る前に対象ファイルが最新 origin/main と一致するか (`git show origin/main:<file> | diff - <file>`) を確認する。
- **教訓**: 「`edit` が成功した」=「正しいベースに適用された」ではない。編集対象が HEAD/origin と一致している前提を、commit 前の `git diff` レビューで必ず検証する。自分が触っていないセクションが diff に現れたら、それは stale working tree か巻き戻しのサイン。完了ゲート (agentic §4: 差分が要件に対応しているか) に「意図しない削除が無いこと」を含める。

### LL-108: 「s: キー 0 件」は wrangler の local vs remote の罠 (--remote 必須)。summarizer は最初から正常だった
- **事象**: 引き継ぎでは「summarizer が per-URL KV キー (s:) を 1 件も書けていない (0 件)」が最大ブロッカーとされ、LL-101〜106・トークン再設定まで投じられた。だが実際は remote KV に **2879 件の s: キー**が存在し、summarizer は正常に要約を書き続けていた (確認した AWS Bedrock エントリの cachedAt は調査中の /run 直後=12 分前)。
- **根本原因**: `wrangler kv key list/get/put` は **デフォルトで LOCAL (miniflare) の KV を見る**。`--remote` を付けないと、デプロイ済み Worker が書く本番 remote KV ではなく、空のローカル KV を読む。引き継ぎ・前セッションの `wrangler kv key list --namespace-id=... --prefix s: | grep -c name` は `--remote` 無しで実行され、ローカルの 0 件を「summarizer が書けていない」と誤認していた。`put` 時に wrangler が "Use --remote if you want to access the remote instance." と警告して発覚。
- **対策**: KV 診断は必ず `--remote` を付ける。`wrangler kv key list --remote --namespace-id=6d67debb... --prefix s: | grep -c name` で 2879 件を確認。issue marker も remote では 404 (失敗記録なし=正常)。これで「summarizer が壊れている」前提が崩れ、真の問題 (LL-107: 完了判定のミスマッチ) に到達した。
- **教訓**: (1) **wrangler の KV/D1/R2 コマンドは `--remote` 必須**。付けないと本番ではなくローカル emulation を見る。「0 件/空/存在しない」を本番の事実と扱う前に測定方法を疑う (Hook 5 不在断定ゲート: 「0 件」断定の前に検証手段の正しさを確認)。(2) 引き継ぎの前提 (「X が壊れている」) を鵜呑みにせず、まず実 remote 状態を再測定する。前提が測定アーティファクトのことがある。(3) 「失敗もしないが成功もしない」(outcome ok・logs 空・例外なし・KV 書き込みなし) の矛盾は、見ている KV が書き込み先と違う (local vs remote、別 namespace) を強く示唆する。

### LL-121: ローカル要約 backfill は device-flow で ghu_ を発行する (gho_ は交換不可)
- **事象**: 909 件の opus-4.8 要約 backfill にローカル Copilot 認証が必要だったが `gh auth token` の `gho_` は交換不可 (LL-109 の穴)。
- **対策**: `scripts/copilot-device-login.mjs` (npm run auth:device) で editor Copilot client_id `Iv1.b507a08c87ecfe98` (public) に device flow → `ghu_` を `.env.local` (mode 600・gitignore) に保存。token は非表示、`/copilot_internal/v2/token` で検証。backfill は `tsx --env-file-if-exists=.env.local` で読込。opus-4.8 は `/chat/completions` で実利用可・要約品質良好 (888+20 ok / 0 fail)。要約のみ短契約なので推論枯渇 (LL-106) なし。
- **2026-11-26 追記**: Copilot 経路の廃止 (R-007) に伴い `copilot-device-login.mjs` / `setup-copilot-auth.sh` / `verify-copilot-models.mjs` と `auth:*` / `worker:models` npm script は削除済み。この LL は履歴としてのみ残す。
- **教訓**: ローカル一括生成の認証は `ghu_` 必須。device flow が ghu_ 取得手段。secret は .env.local 600 + gitignore、画面非表示。一時的 502 は resume cache で再実行 retry。

### LL-127: 検証スキルは実行可能コマンドと現行ナビ不変条件に同期させる
- **事象**: self-critique 実行時に `npm run secrets:scan:staged` が存在せず検証ゲートが停止し、C-02 も mobile tabbar を 3 action 前提で判定していたため現行仕様 (5 action) とズレた。
- **根本原因**: `.claude/skills/self-critique/SKILL.md` の検証手順が package scripts と R-015 の最新ナビ仕様に追従しておらず、運用手順だけが古い状態で残っていた。
- **対策**: C-01 を `npm run secrets:scan` + `npm run secrets:scan:worktree` に更新し、C-02 を desktop shortcuts (`Categories/arXiv/Knowledge`) と mobile tabbar 5 action (`Home/Categories/arXiv/Knowledge/Menu`) の現行不変条件に同期した。
- **教訓**: 自己批判スキルは「実行できること」自体が品質ゲート。scripts 名・ナビ不変条件・E2E 前提が変わったら、コード修正と同一セッションで検証スキルも更新する。

### LL-133: TS を import する CLI は repository の tsx 経由で起動し、Node20 smoke と docs/tests を一致させる
- **事象**: `scripts/clean-source-noise.mjs` は `.ts` モジュールを import しているのに、テストや説明が direct `node scripts/...` を前提にしており、Node22 では見逃せても Node20 では `ERR_UNKNOWN_FILE_EXTENSION` になりうる経路差が残った。
- **根本原因**: executable docs と safety tests が実際の launcher とズレていた。`tsx` が必要な CLI を direct node で起動する前提だと、同じ repo でも runtime によって挙動が変わる。
- **対策**: `.ts` を読む CLI は repository 同梱の `tsx` か `node --import tsx` で起動する前提に統一し、Node20 smoke は `npx -y node@20 --import tsx ...` のように最小サポート runtime で確認する。tests も同じ launcher を使い、global dependency に依存しない。
- **教訓**: CLI の互換性は「実行できる」ではなく「**同じ launcher で実行できる**」までを docs/tests に書く。Node22 の偶然の成功を Node20 互換の証拠にしない。説明・テスト・スモークは実際の起動経路と一致させる。

### LL-136: verification skill は architecture contract が変わったら同時更新する
- **事象**: `self-critique` スキルが LL-115 後も旧「index に本文がある」前提のままで、C-01 で `body 欠落 0 件` を要求し、C-06 でも `noBodyJa/noBodyEn` を bad と扱っていた。実際の contract は `data/index.json` body-free + `data/bodies.json` 保持なので、検証スキル自体が drift していた。
- **根本原因**: body-file architecture への移行時に、コード / tests / ルールは更新したが、**検証スキルのチェック文言と実行コマンド**を同じ contract に揃える横展開が漏れた。verification skill はコードの consumer でもあるのに、architecture change の更新対象として扱われていなかった。
- **対策**: self-critique の R-012/R-013 と C-06 を body-file architecture に同期し、`index body present (expected 0)` と `bodies.json count/coverage` を確認するコマンドへ差し替える。architecture contract が変わる変更では、README / tests / rules に加えて **verification skills / runbooks / CLI examples** も同一セッションで更新する。
- **教訓**: 検証スキルが古い前提を持つと、正しい実装を false warning 扱いし、逆に本物の drift を見逃す。storage contract・publish contract・nav contract のような設計変更では、**検証文言・サンプルコマンド・完了報告テンプレートまで含めて更新**することを必須にする。

### LL-143: shell helper の可搬性を前提にしない。宣言済みツールと portable scan を使う
- **事象**: このセッションの修正中、shell から `apply_patch` を使える前提で進めようとしたが runtime には無く、macOS/BSD の `grep` も `-P` を受け付けず U+FFFD scan コマンドがそのまま動かなかった。built-in `rg` tool でも look-around を含む正規表現を渡すと Rust regex の parse error になった。
- **根本原因**: Linux 環境でよく使う shell helper (`apply_patch`, GNU grep PCRE) や PCRE look-around を、runtime が宣言していないのに portable だと仮定していた。実際の実行環境は「提供された編集ツール」と BSD userland であり、shell helper や PCRE2 flag の可用性保証が無かった。
- **対策**: file edit は runtime が提供する editor/file operation ツールを使い、shell helper を前提にしない。U+FFFD scan のような byte/codepoint 確認は `grep -P` ではなく Node で file bytes を直接読む portable 実装に置き換える。built-in `rg` で section を読む場合は look-around を使わず、見出しの line number を検索して `view` の line range で取得する。
- **教訓**: **宣言されているツールだけを使う**。`apply_patch`、GNU `grep -P`、PCRE look-around を既定能力だと思わない。portable validation は Node など repo 依存で確実に使える runtime で書き、section 読み取りは単純検索と range read に分け、OS/tool 差分のある one-liner に依存しない。

### LL-159: subagent の read-only 指示は filesystem 境界ではない
- **事象**: read-only audit agent が指示に反して一時 Playwright file を 5 件作成した。
- **根本原因**: read-only は意図の指定であり、filesystem write を強制的に禁止する境界ではなかった。
- **対策**: subagent 完了直後に `git status --untracked-files=all` を確認し、生成元を確認できた一時 file だけを削除して commit に含めない。secret と branch 操作は LL-018 の通り親だけが行う。
- **教訓**: subagent の副作用は指示で防げると仮定せず、親が worktree 差分を監査して確定した一時成果物だけを除去する。

### LL-173: custom agent の権限は mode と runtime tool の両方で設計する
- **事象**: TechDBAgent が audit 専用の role と固定 tool 制限を持ち、session 作成、実装、テスト、PR follow-through など通常の delivery 操作を担当できなかった。
- **根本原因**: persona audit の安全境界と親 orchestrator の実行権限を同じ agent 定義で一律に制限し、依頼内容に応じた mode 分離が無かった。
- **対策**: `tools` allowlist を省略して runtime 公開 tool を利用可能にし、audit / delivery / release の 3 mode を定義した。audit と persona 子 agent は read-only、delivery / release は session・編集・検証・PR 操作を許可する一方、secret、main 直接 push、force 系、未承認 deploy / secret mutation、危険な cleanup は全 mode 共通で禁止した。
- **教訓**: custom agent の権限拡張は「全操作を許す」ことではない。runtime が公開する capability と依頼 mode の二段階で許可し、承認境界と破壊的操作禁止は agent file 内に残す。

### LL-179: session 追跡型の PR tool は 2 本目の branch を自動で対象にしない
- **事象**: 1 本目の PR を merge 後、新しい follow-up branch で PR 作成 tool を実行しても、セッションに保存された既存の merged PR が返り、新 branch の PR を作成できなかった。
- **根本原因**: PR tool の対象が現在の Git branch ではなく session に追跡済みの PR へ固定されていた。branch を切り替えただけでは追跡先が更新されない。
- **対策**: follow-up branch に open PR が無いことを `gh pr list --head <branch>` で確認し、2 本目以降は `gh pr create --base main --head <branch>` で対象を明示する。既存 PR を誤って更新・再利用しない。
- **教訓**: session と PR が 1 対 1 の tool では、branch の現在値を target source と仮定しない。follow-up PR は head/base と既存 PR 不在を明示的に検証してから作る。

### LL-188: Chrome DevTools MCP の profile lock は既存 browser process を特定して解消する
- **事象**: `list_pages` が「browser is already running for chrome-profile」で起動失敗した。profile path を使う Chrome root process が残り、新しい MCP server が同じ user-data-dir を取得できなかった。別の事例では browser root だけを停止すると親 MCP process が再生成し、親を停止すると現在の transport 自体が閉じた。
- **根本原因**: 以前の DevTools browser process が profile lock を保持したまま残る場合と、複数の MCP process が同じ profile の browser lifecycle を所有する場合がある。後者は browser PID だけの停止では解消しない。
- **対策**: `ps` で該当 `--user-data-dir` を持つ root PID と親 process を特定する。単独の orphan browser なら root PID だけを停止して `list_pages` を再実行する。親が browser を再生成する場合は現在の transport を壊してまで停止せず、独立した Playwright browser へ切り替え、DevTools の証拠としては扱わない。name-based kill は使わない。
- **教訓**: MCP の profile lock error は設定変更や別 profile への即時 fallback より先に、同じ user-data-dir を保持する process と親子関係を確認する。停止する場合も特定 PID に限定し、共有 Chrome を巻き込まない。親を止めると現在の tool transport まで失われる構成では無理に復旧せず、検証経路と証拠の種類を明示して分離する。shell policy が `kill "$pid"` のような変数経由の対象指定を拒否する環境では、`ps` で確認した numeric PID を `kill 12345` のように literal で渡し、動的な process 指定へ迂回しない。

### LL-197: read-only QA agent に repository artifact を生成する gate を要求しない
- **事象**: QA agent に build 実行を必須化しながら、同じ定義で build output や cache を含む repository file の作成を全面禁止していた。
- **根本原因**: QA の独立性と filesystem の read-only 境界を混同し、Astro build や一部 unit test が generated artifact を書く実行契約を考慮していなかった。
- **対策**: read-only QA は親が準備した build / unit evidence をレビューし、既存 preview に対する browser、a11y、responsive、navigation、read-only data check を独立実行する。artifact を書く gate は親の delivery owner に依頼する契約へ変更した。
- **教訓**: agent の責務と権限は実行可能な組み合わせにする。read-only reviewer に mutation を伴う command を要求せず、生成責務と独立検証責務を親子で分離する。

### LL-203: 複数 file の apply_patch は後段 hunk 失敗前の変更を保持する
- **事象**: 3 file を含む patch で最初の test file は追加されたが、2 file 目の context mismatch で停止し、3 file 目は未適用になった。
- **根本原因**: 複数 hunk の patch 適用を transaction とみなし、途中失敗時に先行 hunk も rollback されると誤認した。
- **対策**: tool の partial-apply 通知後に対象 file を再読し、成功済み hunk を重ねず、失敗・未実行 hunk だけを再適用した。
- **教訓**: multi-file patch は atomic と仮定しない。失敗後は全対象の実状態を確認してから再試行し、先行変更の重複や欠落を防ぐ。

### LL-216: secret scanner が credential assignment と解釈する変数名を避ける
- **事象**: OIDC 署名テストが実行時に生成する非永続 RSA 鍵を `privateKey` 変数へ代入したところ、worktree secret scan が generic secret assignment として検出した。匿名いいねでも、実行時に binding から受け取る `secret` 変数と dependency input の `secret:` property を同じ規則が検出した。
- **根本原因**: scanner は値の由来を実行時生成や binding まで解析せず、credential を示す変数名や property への代入を fail-closed で検出する。test fixture と production code は同じ scan 対象である。
- **対策**: test 鍵は `signingKey`、HMAC 値は `signingMaterial`、Turnstile dependency input は `siteverifyCredential` のように用途を表す名前へ変更した。外部 API が要求する `secret` field は string key を使う bounded serializer 内だけで設定した。
- **教訓**: test 用の一時鍵や server binding 由来の値でも、scanner が credential assignment と解釈する一般名を不用意に使わない。実 secret の例外登録で scanner を弱めず、用途を表す semantic name と外部 wire field を分離する。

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

### LL-244: push の HTTP/2 framing failure は remote ref を照合してから HTTP/1.1 で再試行する
- **事象**: 品質 hook がすべて成功した `git push` が `curl 16 Error in the HTTP2 framing layer` と `unexpected disconnect` で exit 1 になり、末尾に `Everything up-to-date` も表示された。remote branch は実際には作成されていなかった。
- **根本原因**: hook 完了後の GitHub への pack 送信が HTTP/2 transport で切断された。末尾の文言だけでは remote ref の更新結果を判定できず、成功扱いすると未 push を見逃す。
- **対策**: `git ls-remote --heads origin <ref>` で remote ref と local commit SHA を直接照合する。未反映で、エラーが HTTP/2 framing layer に限定される場合は、安全 hook を維持したまま `git -c http.version=HTTP/1.1 push` で再試行する。再試行後も remote ref を確認する。
- **教訓**: push の成否は標準出力の補助文言で推測せず、exit code と remote ref の SHA で確定する。通信方式の切替は `--no-verify` や force の代替ではなく、同じ non-force push と品質 hook を保った transport 修復として限定する。

### LL-280: multi-file patch は各 file 境界を明示して直後に配置を検索する
- **事象**: client script と E2E test を同じ patch で更新した際、2 file 目の `Update File` marker が抜け、test block が文法的に受理できる位置の Astro client script 内へ挿入された。
- **根本原因**: patch の context 行だけで対象 file が切り替わると誤認し、適用結果を file ごとの固有 symbol で直後に確認していなかった。
- **対策**: multi-file patch は各変更の前に file marker を必ず置き、適用直後に新規 symbol が期待 file に1件、他 fileに0件であることを検索する。今回の test block は client script から除去し、E2E fileへ移した。
- **教訓**: patch tool は意図した責務境界を推測しない。複数 file の類似 context を扱うときは patch構造と post-apply symbol search の両方で配置を検証する。

### LL-303: Node の診断 script は CommonJS と top-level await を混在させない
- **事象**: stats の UTC/JST 差分を調べる一時診断で `require()` と top-level `await` を同じ `node -e` に含め、Node 22 が `ERR_AMBIGUOUS_MODULE_SYNTAX` で停止した。
- **根本原因**: 実行文字列が CommonJS と ES module の両方の構文を含み、Node が module format を一意に決められなかった。
- **対策**: `node --input-type=module` と `import` に統一して再実行し、同じ診断を完了した。
- **教訓**: top-level await を使う Node one-liner は ES module として明示し、`require()` を混在させない。診断コマンドの失敗を製品コードの問題と混同せず、launcher の module contract を先に揃える。

### LL-312: remote ref の更新と参照を並列実行しない
- **事象**: 最終 data 鮮度確認で `git fetch origin main` と `git show origin/main:data/index.json` を並列実行したところ、`git show` は fetch 前の11:20 UTC snapshotを読み、fetch完了後の ref は13:09 UTCを指していた。
- **根本原因**: refを更新する操作と、そのrefを読む操作を独立した確認として並列化した。`origin/main`の値はfetch完了に依存するため、参照側が先に実行されると古いsnapshotを正常な結果として返す。
- **対策**: `git fetch`を単独で完了させ、その後に取得したexact SHAと`origin/main`のartifactを確認する。release準備では最新mainのdata artifactへ現行migrationを再適用し、quality auditとschema gateを再実行する。
- **教訓**: remote ref mutationとref readは並列化しない。fetch、exact SHA確定、artifact参照を直列化し、長時間branchの生成dataをreleaseする前は最新mainへdeterministic migrationを再適用して巻き戻しを防ぐ。

### LL-335: abbreviated commit SHAを復元ポイントへ手動展開しない
- **事象**: `git commit`の成功出力に表示された8文字のSHAからfull SHAを推測して復元ポイントへ記録したところ、直後の`git rev-parse HEAD`で実際のfull SHAと不一致が判明した。
- **根本原因**: abbreviated SHAは先頭文字だけを保証し、残りのhash値は出力から復元できない。commit成功後の実refを取得せず、未観測のfull SHAを記録した。
- **対策**: commit直後に`git rev-parse HEAD`を実行し、その出力だけをplan、handoff、checkpoint、PR説明へ記録する。不一致を検出した場合はGit refを変更せず、session artifact側を実測値へ修正する。
- **教訓**: 復元ポイントのcommit identityは短縮表示や推測から作らない。Gitが保持するexact SHAを取得してから永続記録へ反映する。

### LL-350: vendored skillはcanonical parityとrepository外参照を分けて検証する
- **事象**: Hallmarkのcanonical skill 106 filesをproject-scoped skillへvendoringすると、Markdown local links 274件のうち261件はcanonical folder内で解決したが、13件はupstream repositoryの`site/`または`docs/`を参照していた。demo siteを追加すると依頼scopeを超え、linkを書き換えるとcanonical parityを失う状態だった。さらにupstreamの`component-cookbook.md`は末尾空行を持ち、新規追加時の`git diff --check`が1件を警告した。
- **根本原因**: upstream skillはmonorepo内で利用される前提の例示linkを含み、配布対象のcanonical folderとupstream repository全体のreference scopeが一致していなかった。
- **対策**: `SKILL.md`と`references/**`はSHA-256でbyte parityを検証し、folder内参照の欠落だけをfail-closedにした。repository外の例示linkと既存末尾空行はcanonical textのまま保持し、件数、非vendoring方針、diff-check除外範囲を`UPSTREAM.md`へ記録した。licenseと更新手順もcanonical filesから分離した。
- **教訓**: 外部skillのvendoringでは「配布対象の完全性」と「upstream monorepo全体のlink解決」を同一視しない。canonical filesは改変せずhash parityを守り、内部参照欠落は失敗、意図的なrepository外参照はprovenance文書で可視化する。demoや依存をlink解決だけのために追加しない。

### LL-360: pre-pushも直前の検証済みWeb buildをE2Eへ再利用する
- **事象**: PublisherとPR CIの二重buildを解消した後も、pre-push hookは`npm run build:web`を成功させた直後に通常の`npm run test:e2e`を実行し、Playwright webServerが同じstatic siteを再buildしていた。
- **根本原因**: LL-353/354のartifact再利用をcloud workflowだけへ適用し、同じprocess filesystemを共有するlocal hookへ横展開していなかった。高cardinality buildをpushごとに2回行い、時間とhost負荷を増幅していた。
- **対策**: pre-pushでWeb buildが実行・成功した場合だけ`PLAYWRIGHT_REUSE_BUILD=1`をE2Eへ渡す。`SKIP_WEB_BUILD=1`の場合は既存distを信頼せず、従来どおりPlaywrightが自己buildする。source contract testで両分岐を固定する。
- **教訓**: 同じcheckoutでproduction buildとE2Eを逐次実行する全経路を検索し、Publisher、CI、local hookのartifact ownershipを対称にする。build skipとbuild successを同じreuse branchへ入れず、検証済みartifactが存在する場合だけ再利用する。

### LL-386: 新規remote branchのsecret scanへ単一commitを渡すと全到達履歴を再走査する
- **事象**: 初回branch pushのpre-push hookが`scan-secrets.mjs --range <local_sha>`を実行し、30分近く経過してもsecret scanを継続した。processは停止しておらず、`git rev-list --objects <local_sha>`がcommitだけでなくそのcommitから到達可能な全履歴objectを列挙していた。
- **根本原因**: remote branch未作成時の`remote_sha`はzero SHAで、hookがrangeを`local_sha`単体にしていた。既存remote branchの`remote_sha..local_sha`とは異なり、単一revisionは新規branch差分ではなくrepository全履歴を意味する。
- **対策**: remote branch未作成時は`refs/remotes/<remote>/main..local_sha`をscanし、mainに含まれないbranch固有commitだけを検査する。main refが存在しない特殊環境だけ従来の全到達履歴scanへfail-closedで戻す。Web build summaryも新しい`BUILD:` / `ASTRO:` telemetryを表示するようhookを同期した。
- **教訓**: Git revisionの単一SHAとrangeは意味が異なる。新規branchのpush gateはremote default branchとの差分を明示し、既にremoteへ存在するancestorを毎回再検査しない。安全gateを高速化するときはscan自体をskipせず、pushで新たに到達可能になるcommit集合だけへ入力を狭める。

### LL-388: pre-pushの変更検出を`@{u}`へ依存すると初回`-u` pushで差分を失う
- **事象**: 新規branchを`git push -u`したpre-pushでWeb buildは実行されたが、E2E判定は`web/への影響なし`としてfocused browser gateをskipした。同じpushはWeb、E2E、Playwright configを含んでいた。
- **根本原因**: hookが`git diff HEAD @{u}`を優先し、push開始時に設定されたupstreamがHEADと同じ状態として解決されると空差分を正常結果として採用した。fallbackの`origin/main`比較へ進まないため、実際のpush対象と変更判定が分離した。
- **対策**: pre-push標準入力のlocal SHAとremote SHAからsecret scanと同じpush rangeを作り、そのrangeのchanged filesをE2E影響判定へ共有する。新規branchは`origin/main..local_sha`、既存branchは`remote_sha..local_sha`を使い、upstream設定状態に依存しない。remote main自体が無いfail-closed fallbackではtip commitだけでなく`git log --name-only local_sha`の全到達履歴を変更分類へ使う。
- **教訓**: pre-push hookが検査すべき集合はworking treeやupstreamとの差分ではなく、標準入力が示すremoteへ送信されるcommit集合である。secret scan、変更分類、E2E選択は同じpush rangeを共有し、`git push -u`やremote tracking refの有無でgateを変えない。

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

### LL-403: `pipefail`下で大きなfile listを`grep -q`へpipeしない
- **事象**: 62 filesを含むmerge commitのpushで、pre-push hookは`git diff --name-only`から17件のWeb影響fileを得られる状態なのに`web/への影響なし`としてPublisher E2Eをskipした。同じSHA rangeをpush後に直接検査すると17件が一致した。後日の別レビューで、同じhook内の`worker/`差分判定 (`git diff --name-only "$range" -- worker/ | grep -q .`) と、`pre-commit`のstaged TypeScript file判定 (`git diff --cached --name-only | grep -qE '\.(ts|tsx)$'`) にも同型のpipeが残っていることが見つかった。さらに別レビューで、`git diff --quiet`への置き換え後も`if git diff --quiet ...; then (差分無し) fi`という2分岐 (exit 0 vs それ以外) のままだったため、`$range`が不正 (存在しないref等) でexit 128になるエラーも「差分あり」として`RUN_WORKER_DEPLOY=1`下で誤ってdeployへ進み得ることが見つかった。
- **根本原因**: `set -o pipefail`下で`echo "$CHANGED" | grep -qE ...`を使っていた。`grep -q`が先頭matchで終了した後、大きな`echo`がSIGPIPEになるとpipeline全体がnonzeroになり、先頭の`!`が「matchなし」へ反転した。短いfile listではproducerが先に完了して再現しない。同じpipe shape (`git diff ... | grep -q...`) は、fileの種類・判定方法が違うだけで同じhookファイル内、さらに別のhookファイルにも独立に存在し得る。加えて`git diff --quiet`はexit 0 (差分無し)・1 (差分有り)・それ以外 (128等、range不正やobject読み取り失敗などのerror) の3値を返すが、「0か否か」の2分岐判定は「差分有り」と「判定自体のerror」を区別できず、error時にdeployへ進む fail-open になっていた。
- **対策**: producer pipeを廃止し、`grep -qE ... <<<"$CHANGED"`で同一process inputを渡す。`worker/`差分判定はfile一覧が不要なため、pipeを完全に避けられる`git diff --quiet "$range" -- worker/`に置き換えた。`pre-commit`のTS file判定は`staged_files=$(git diff --cached --name-only)`でcaptureしてから`grep -qE '\.(ts|tsx)$' <<<"$staged_files"`へ渡す、同じcapture-then-here-stringパターンにした。`worker/`差分判定はさらに`worker_diff_status=0; git diff --quiet "$range" -- worker/ || worker_diff_status=$?`でexit codeを明示captureし、`-eq 0`ならskip、`-ne 1`(0でも1でもない)ならERRを出してpush/deployをfail-closedで中断、それ以外 (=1) だけがdeployへ進む3分岐にした。stderrは`2>/dev/null`で握りつぶさず、git自体のfatalな診断 (`bad revision`等) がそのまま見えるようにした。source contract testでhere-string使用/`git diff --quiet`使用・3分岐の存在・旧`echo | grep -q`・旧pipe・旧2分岐の不在を固定し、実temp git repoでexit 0/1/128相当の3状態を再現するintegration testも追加して、次のWeb影響pushでPublisher E2Eが実行されることをhook出力で確認する。
- **教訓**: `pipefail`と早期終了するconsumerを組み合わせると、match成功でもproducerのSIGPIPEがpipeline失敗へ見える。判定用の小さな文字列はpipeせずhere-stringまたはfile inputを使い、短いfixtureだけでなく多数fileのmerge rangeでも実行経路を検証する。**1箇所でこのpipe shapeを見つけたら、同じhookファイル内と兄弟hookファイルの両方を`grep`で横断検索し、同型の`git diff ... | grep -q`が他に残っていないか確認する** (whack-a-moleにしない)。単純な「diffが存在するか」の判定には、file一覧を経由せず`git diff --quiet`のようなpipe不要のsubcommandを優先する。**ただし`git diff --quiet`のような「0/1/それ以外」の3値exit codeを持つcommandを`if cmd; then ... fi`の2分岐だけで判定すると、「否定条件が成立」と「判定自体が失敗した」を区別できず、error時に安全側 (fail-closed) ではなく危険側 (fail-open) へ倒れ得る**。判定対象commandが2値以上のexit codeを返し得る場合は、exit codeを変数へ明示captureし、想定外の値をdeploy等の破壊的操作へは進めずfail-closedで扱う分岐を必ず用意する。

### LL-409: child sessionからGit作業を引き取る前にprocess停止を実測する
- **事象**: child sessionへ停止指示を送り親がintegrationを引き取った後も、childのCopilot processが処理を継続していた。親がfollow-up commitを作成・pushした約1分後、childがbranchを以前のcommitへresetし、remote refとlocal branchを巻き戻して親のcommitをPR headから外した。
- **根本原因**: cross-sessionの停止messageは非同期であり、送信成功やsessionのidle表示をfilesystem/Git mutation停止の証拠として扱った。child worktreeのprocessとGit reflogを確認せず、同じbranchへ親とchildが時間差でmutationした。
- **対策**: childからGit作業を引き取る場合、停止指示後に対象session processが終了したこと、worktree statusとHEADが一定時間安定していることを実測してから親がmutationする。未commit成果を保持する必要がありarchiveできない場合は、対象child processのPIDを確認して停止し、worktreeを残す。親のcommit/push後もremote refとreflogを再確認する。
- **教訓**: sessionが別worktreeでもbranch/indexの所有権はmessageだけでは移らない。handoffは「指示した」ではなく「旧owner processが停止し、Git stateが安定した」時点で成立する。parent takeover、child resume、automationを同じbranch上で重ねず、ownerを1つに固定する。

### LL-419: package feed proxy 由来のlockfileはresolved hostとintegrity algorithmをpublish前に正規化する
- **事象**: Astroのsecurity upgradeを通常の`npm install`で適用したところ、環境のnpm registryが`packagefeedproxy.microsoft.io`を指していたため、新規lock entryの`resolved`が`ms-feed-*.pkgs.visualstudio.com`、`integrity`がSHA-1になった。直接`registry.npmjs.org`を指定した再生成はnetworkで`ENOTCONN`となり、repositoryのHTTPS npmjs + SHA-512 provenance contractをそのまま満たせなかった。
- **根本原因**: npm proxyはupstream packageを取得できる一方、lockfileへproxy固有URLとSHA-1 metadataを書き込む。`--registry`を指定しても、直接registryへのnetwork pathが利用できない環境ではlockfile生成自体が停止する。
- **対策**: manifest resolutionとtarball取得は設定済みproxyを利用し、各tarballの実bytesからSHA-512を再計算して、同じpackage pathのcanonical `https://registry.npmjs.org/...` URLへlockfileを正規化した。全lock entryについてHTTPS、host、SHA-512を検証し、`npm ci`でbytesとintegrityが一致することを確認する。
- **教訓**: dependency updateではaudit 0件だけでなくlockfile provenanceを別gateとして扱う。企業proxyを無理に迂回せず、upstreamと同一のtarball bytesを取得できる場合はcontent hashを自ら検証してcanonical metadataへ正規化し、最終的に`npm ci`で再現性を証明する。proxy URLやSHA-1をそのままcommitせず、直接registryへ到達できないnetwork failureをsecurity contractの緩和理由にしない。

### LL-456: protected developという一般規則だけではfeature→develop→mainを実装できない
- **事象**: PR #265を通常どおりmain向けに作成した後、ユーザーからdevelopを介するrelease flowが期待されていると指摘された。実測するとremote develop branch、develop向けPR履歴、CI branch filterはいずれも存在せず、import済みagentic-rulesと上流v0.6.1はmain/master/develop上で直接作業しないことだけを定め、PRのbase順序は定めていなかった。
- **根本原因**: protected branchの集合とintegration/releaseの方向を同一視し、project固有のbranch topologyをactive rule、remote ref、CI gateへ配線していなかった。scheduled Publisherがdefault branchでのみ動くため、default branchをdevelopへ変える単純対応もmain publisherを停止させる。
- **対策**: tech-dashboard固有のR-001cを追加し、feature→develop、develop→main release、main→develop backsyncをfail-closedなscriptとCIで検証する。default branchとPublisher/Pages production branchはmainのまま維持し、PR作成時だけbase developを明示する。release mergeはmerge commitでancestryを保ち、fingerprint rolloutはdevelop integration時でなくdevelop→mainのexact release headに対して行う。
- **教訓**: 「developも保護する」は「developをintegration branchとして使う」と同義ではない。branch flowはremote branchの存在、PR base/head matrix、CI trigger、merge strategy、scheduled workflowのdefault-branch制約、production rollout時点をproject-localな実行contractとして揃える。

### LL-462: session固有の必須PR clearanceは品質gateを補強せず運用停止を増やす
- **事象**: repository ownerが、外部sessionの承認コメント、identity variable、専用CI job、merge直前CLIから成る必須clearanceを、時間・token消費が過大なblocking dependencyとして全面廃止するよう指示した。
- **根本原因**: branch-flow、unit/typecheck、Web build、E2E、secret/security checks、Publisher CAS、明示承認境界という客観的gateとは別に、sessionの生存・コメント投稿・CI再実行へ依存する合成手続きをmerge条件へ追加していた。
- **対策**: CI job、CLI、dedicated tests、instructions、README、agentic rules、Actions variablesを同じreleaseで除去し、通常の品質jobとbranch-flowが残ること、削除済みtoken・pathが運用面へ戻らないことを回帰testで固定する。通常のGitHub reviewと任意のcode/security reviewは利用可能なまま維持する。
- **教訓**: merge policyはrepository内で観測できる客観的品質・安全gateと明示承認境界を中心にし、session固有identityやコメント形式を必須clearanceへ使わない。廃止時はcode、docs、tests、settingsをatomicに棚卸しし、手続きだけが残って再起動しないようにする。

### LL-482: 選ばれた非公開デザイン参照と元画像の公開許可を分ける
- **事象**: 記事末尾のポコは、以前の変更が統合済みでも丸い金色の独自絵のままで、利用者が選んだ外見と一致しなかった。別リポジトリの正面・三面・表情の参照画像は`canonical`というファイル名を含む一方、manifestでは候補と明記されており、元PNGを公開リポジトリへ複製する許可も確認できていなかった。
- **根本原因**: main/developへの統合やファイル名を利用者による造形の採用・画像バイナリの再配布許可と同一視すると、視覚的に違う絵を完成扱いするか、確認前に非公開の画像を公開してしまう。文章設定だけの抽象的な描画は、具体的な顔・耳・体型・ポーチの比率を保証しない。
- **対策**: 非公開の参照は特定commitとSHA-256で読み取り、正面・三面・表情を局所比較する。Webには葉脈のある2枚の耳、横長クリーム色の顔、青緑のフェルト風体、斜めの肩紐とポーチを持つ独自のSVGだけを追加し、元PNGはリポジトリ、PR、Pagesへ移さない。試作状態は文書とdraft PRで保持し、読者向け画面には制作経緯を出さず、実際のPR Previewを参照画像と並べた利用者の明示的な視覚承認があるまでPRをdraftのままにする。
- **教訓**: キャラクターデザインの選択は元画像バイナリの公開許可でも、後で描く別のイラストの事前承認でもない。非公開素材はmainにあると推測せずimmutableな参照で個別に確認し、公開側はオリジナルの造形をviewportと小さなアバターで比較したうえで別途承認を待つ。
- **追補**: 初回SVGは右目のクリーム色の内縁だけを欠き、目のgroupが存在するという構造testだけでは検出できなかった。左右の実描画を拡大して比較し、内縁が2件あることをE2Eへ固定した。対称な造形要素は親groupの存在だけでなく、左右それぞれの構造と描画を検証する。

### LL-495: developの古い生成dataは文書だけのpre-pushを止めず、変更範囲で鮮度を判定する
- **事象**: Publisherのdata-only commitをdevelopへ複製しない方針の下、developのindexは約334時間前で、文書・規則だけのPRでもローカルpre-pushの全unit中の36時間鮮度検査が失敗した。他のdata-schema 56件は通過し、PR CIは既にimmutableな最新main dataを使っていた。
- **根本原因**: developへ同期しない生成dataと、ローカルhookが無条件にcheckoutのindex時刻を検査する条件が矛盾した。一方、secret scan用の`origin/main..HEAD`は新規branchで過去のdevelop Web変更も含むため、そのpush rangeを文書だけのPR適格判定へ流用すると誤分類する。
- **対策**: hookとdata-schema testは単一の共有helperで、remote `origin/develop`の実SHA、追跡ref、HEAD/remote push、祖先関係、クリーンなtracked tree、developからの累積diffとfile modeを確認する。文書・規則Markdownとpolicy自身の4ファイルだけが古いindexの**時刻検査のみ**WARNになる。未知path・data・アプリ/生成コード・main/release・ambiguous ref・Git errorはstrictに戻し、secret scanのpush range、全unitの他の検査、Web build、E2E、CI側の36時間gateは変えない。
- **教訓**: feature→developとmainの生成data更新を分離したbranch topologyでは、ローカル鮮度検査の適用範囲もPRの実差分で限定する。例外を設ける場合はpushで増えたcommitだけでもmainとの差分でもなく、検証済みdevelop baseからの**全PR差分**を見る。baseが動いた時や判定不能時は例外を取り消し、少なくとも一つの受入条件を黙って省いた成功形にしない。
- **追補**: 共有worktreeで`GIT_`prefixの環境変数を全削除したremote照合は、実環境がremote通信へ使う`GIT_CONFIG_*`や`GIT_ASKPASS`まで消して`ls-remote`を失敗させた。一時repoのtestではこれらを消す必要があっても、本番hookの子processは`GIT_DIR`・`GIT_WORK_TREE`・`GIT_INDEX_FILE`などrepository-pinning変数だけを除き、通信設定を維持する。推測で認証値を表示せず、sanitized subprocessのexit codeで切り分ける。

### LL-498: 新しいworktreeではunitが通ってもhookのroot Playwright binaryが無い場合がある
- **事象**: 4 shardのWeb build、全unit、全Playwrightを個別に通した後、通常のpre-push hookはunitとbuildを通過したが`node_modules/.bin/playwright: No such file or directory`でPublisher E2E開始前にpushを中断した。rootの`node_modules`には`@playwright/test`がなく、`npm test`の`pretest`はWeb依存だけを復元していた。
- **根本原因**: 新設worktreeへrootの全devDependencyは自動復元されず、直接起動したhookはrootのbinary pathを要求する。別の実行経路でPlaywrightが見つかっても、そのpathの存在は保証されない。
- **対策**: 失敗したpushの前に保全したdataは承認どおり原bytesとSHA-256へ復元し、rootで`npm ci --no-audit --no-fund`を実行して`@playwright/test`と実行ファイルを確認する。検査skipは使わず、同じfresh-data手順と通常hookで再試行する。
- **教訓**: 新しいworktreeのpush前には`pretest`が復元する対象とhookが直接参照するbinaryを別々に確認する。unitのPASSや`npm run test:e2e`の成功をroot `node_modules/.bin`の存在証明と読み替えず、missing dependencyはmanifestを変えず`npm ci`で再現可能に復元する。
