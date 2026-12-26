# Lessons: Worker、Queue consumer、KV、要約 backlog

> 索引と追記の手順は [README.md](README.md)。

### LL-008: 長文生成 backfill は timeout / concurrency / model fallback を用意する
- **事象**: 全記事の `bodyJa` / `bodyEn` を長文生成する際、Copilot hosted model の一部がレスポンスを返さず処理が停止した。
- **根本原因**: 長文 JSON 生成はモデル・負荷・出力長の影響を受けやすく、単発 request に timeout が無いと bulk backfill 全体が詰まる。
- **対策**: `SUMMARIZE_MAX_TOKENS`、`SUMMARIZE_TIMEOUT_MS`、`SUMMARIZE_CONCURRENCY` で出力長 / request timeout / 並列度を制御し、必要に応じて `SUMMARIZE_MODEL` を `claude-opus-4.7` から `gpt-5.5` に切り替える。
- **教訓**: bulk 生成タスクは「生成品質」だけでなく「失敗しても再開できる運用性」を先に組み込む。

### LL-030: `export { ... } from "./..."` はローカル binding を作らない (Worker summarize 全失敗)
- **事象**: Cloudflare Worker の毎時 run で `summarized: 0, summarizeErrors: 15` が連続発生し、placeholder 要約が実 AI 要約に置き換わらなかった。`wrangler tail` で確認すると `(warn) [worker] summarize err <url>: ReferenceError: buildPrompt is not defined` が全 entry で出ていた。
- **根本原因**: [worker/src/index.ts](../../worker/src/index.ts) で `export { buildPrompt, parseResponse } from "./prompt.ts";` と **re-export のみ** していた。ECMAScript 仕様上、`export ... from` は他モジュールの export を中継するだけで、**現モジュールのローカルスコープには binding を作らない**。同モジュール内の `callCopilot` が `buildPrompt(e)` を呼び出した瞬間 `ReferenceError` になる。TypeScript の型チェックは re-export を通じて symbol が見える錯覚を起こすため、`tsc --noEmit` でも検出できなかった。長期間動いていたのは esbuild の古い挙動が偶然 binding を生成していたためで、wrangler/esbuild の更新後に問題が顕在化した。
- **対策**: `import { buildPrompt, parseResponse } from "./prompt.ts";` を追加し、`export { buildPrompt, parseResponse };` と分離。Worker を即時 deploy。コメントで「import を必ず分離し、`export ... from` のみは禁止」と明記。
- **教訓**: 同モジュール内で symbol を **呼び出す目的** で必要な場合、re-export 一行で済ませない。`import` + `export` を必ず分離する。TypeScript の `noUnusedLocals` 等は再 export パターンを誤検知から守らないので、runtime テスト (実 fetch を mock で叩く統合テスト or wrangler tail) で初めて気付くことが多い。CI を毎時 run の結果 (`summarized` / `summarizeErrors` ヘルス) で監視する。

### LL-031: Worker wall-time に opus 4.7 の長文生成が収まらない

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
- **対策**: (1) `worker/src/index.ts` の OG `KV.put` を try/catch で囲み、上限到達時は warn ログだけ出して publish/enqueue は続行。(2) `worker-summarizer/src/index.ts` の queue handler で、エラーメッセージに `KV put() limit exceeded` を含む場合は `msg.retry()` ではなく `msg.ack()` する (retry すると max_retries=2 で DLQ に流れて回収不能になるため。次の UTC midnight 後の cron が同じ entry を再度 enqueue する。その前の毎時 run も再投入して作り直しになるため、LL-504 で上限到達後は生成せずに ack するようにした)。(3) `ENQUEUE_MAX_NEW` を 50 → 30 に下げ、`24 cron × 30 + ~24 OG = ~744 writes/day` で free tier 1000 にマージンを残す。
- **教訓**: Cloudflare の制約は subrequest / wall-time / CPU time / simultaneous connections に加えて **KV daily write quota** もある。bulk migration はその日の予算を一気に食うので、本番デプロイの直前に流すと cron が壊れる。重要な per-message 処理 (Queue consumer 等) は KV cap エラーを「リトライ可能エラー」と「明日に持ち越す daily-rate エラー」で扱い分け、DLQ に無駄に流さない。本番運用が free tier の制限に張り付くなら、`ENQUEUE_MAX_NEW` や `OG fetch cap` で日次予算を明示的に設計する。

### LL-062: KV_LOOKUP_CAP=60 が fallback の永続化を引き起こす (Queue starve)
- **事象**: 484 件の `summaryJa` fallback が存在し、Queue consumer が動いているにもかかわらず 7 日以上解消しなかった。
- **根本原因**: `worker/src/index.ts` の `allFallback.slice(0, KV_LOOKUP_CAP)` が cap=60 のため、484 件中 424 件は KV チェックされず `lookedUpUrls` にも入らない。`maybeEnqueueSummaryJobs` は `!lookedUpUrls.has(e.url)` を「real summary あり → skip」と解釈していたため、424 件は Queue にも投入されず永久に fallback のまま固定された。round-robin なしの enqueue では常に最新 30 件が選ばれ、古い fallback は cap の外に出た瞬間に詰まる。
- **対策**: KV_LOOKUP_CAP デフォルトを 60 → 500 に引き上げ。`uncheckedFallbackUrls` を導入し cap 超過分も "enqueue すべき fallback" として追跡。`maybeEnqueueSummaryJobs` に round-robin オフセットを追加し、ENQUEUE_MAX_NEW=35 で全 fallback が平均 ~14 時間でキューを一周するよう設計。heartbeat KV + `/health` endpoint で cron の死活を監視可能に。
- **教訓**: `lookedUpUrls` の「absent = real summary」の仮定は、cap で切り捨てた fallback が存在すると崩れる。KV read cap と enqueue 対象の判定は同じ集合で行わなければならない。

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

### LL-079: Queue-only Workers still need a fetch health endpoint
- **Incident**: While investigating fallback debt, `tech-dashboard-summarizer` returned Cloudflare error 1101 for `/health`, which looked like a Worker outage even though the Queue consumer binding still existed.
- **Root cause**: The Worker exported only `queue()`. Cloudflare treats direct HTTP requests as FetchEvents, and a queue-only script without `fetch()` throws "Handler does not export a fetch() function."
- **Mitigation**: Add a minimal `/health` fetch handler that returns non-secret runtime configuration (`model`, timeout, max tokens, binding/secret presence). Keep it read-only and do not write KV from health checks.
- **Lesson**: Queue consumer liveness and HTTP fetch liveness are separate. Public health checks must be implemented explicitly; otherwise diagnostics create false 500s and obscure the real backlog issue.

### LL-080: Repeated summarizer retries need producer-side cooldown
- **Incident**: Production health repeatedly showed `recentIssue=true` for the same Zenn URLs with `Error: incomplete summary`, while the harness kept enqueueing new summary jobs every cron and `summaryQueueBacklog` stayed high or grew.
- **Root cause**: The summarizer recorded the latest retry in `summarizer.issue.v1`, but the harness producer did not read that issue before selecting the next queue batch. The same URL could therefore be selected again in the next cap-sized window even though the latest attempt had just failed.
- **Mitigation**: Harness queue selection reads the recent summarizer failures and temporarily excludes those URLs via a short `SUMMARY_RETRY_COOLDOWN_MS` cooldown (only the latest URL until LL-504). The excluded count is exposed as `summaryQueueCooldownCount` in heartbeat health. The summarizer still retries later, but the producer keeps other fallback jobs moving meanwhile.
- **Lesson**: Queue retry state should feed back into producer selection. Otherwise one pathological URL can create noisy health warnings and consume queue capacity while unrelated fallback entries wait.

### LL-088: drain throttle は ENQUEUE_MAX_NEW ではなく KV_LOOKUP_CAP が subrequest を食う (sendBatch は1 subrequest)
- **事象**: 要約バックログ (455件/31%) の drain が遅い (drain est 46h)。`worker/wrangler.toml` は `ENQUEUE_MAX_NEW=10` / `KV_LOOKUP_CAP=20` と保守的で、これは 2026-05-31 に「21:00Z cron が subrequest 上限超過」したため両方を下げた経緯による。バックログを速く減らしたいが、両値を上げると再び cron を壊す懸念があった。
- **根本原因**: 2 つの cap は subrequest への効き方が**全く違う**のに、2026-05-31 incident で**まとめて**下げられていた。(a) **enqueue は `Queue.sendBatch` (最大100件で1 subrequest)** なので `ENQUEUE_MAX_NEW` を 10→30 にしても collector の subrequest は増えない (1 sendBatch のまま)。`ENQUEUE_MAX_NEW` の唯一のコストは consumer 側の **KV write** (1 job=1 KV.put) で、これは Free-tier 1000 writes/day (LL-043) で律速される。(b) **`KV_LOOKUP_CAP` は 1 entry=1 KV GET subrequest** なので、これが subrequest の真のレバー。2026-05-31 に上限を超えたのは `KV_LOOKUP_CAP=500` (+collection+archive+redirect) のため。(c) consumer は `max_concurrency=2`・~120 jobs/h 容量で、producer cap (10/h) が真のボトルネック。consumer は当時 generate 前に KV を pre-check しなかった (`processJob` は直接 Copilot を叩いた。LL-504 で pre-check を追加済み) ので、`KV_LOOKUP_CAP < ENQUEUE_MAX_NEW` だと未検証 (uncheckedFallbackUrls) の speculative enqueue が増え、既に cached な URL を無駄に再生成しうる。
- **対策**: `ENQUEUE_MAX_NEW` 10→30 (LL-043 文書化済み安全値。30×24=720 + OG/heartbeat ≈770/day < 1000 KV cap)、`KV_LOOKUP_CAP` 20→40 (verified-missing で 30 enqueue を満たす。40 GET/cron は cron を壊した 500 の 8% で subrequest 余裕大)。`KV_LOOKUP_CAP ≥ ENQUEUE_MAX_NEW` を維持して speculative 無駄を抑える。typecheck + `wrangler deploy --dry-run` で toml 妥当性を確認し、明示承認のうえ collector worker を deploy (R-008/LL-073)。デプロイ後は `/metrics.json` の `summaryQueueDrainEstimateHours` 低下とエラー無しを確認する。
- **教訓**: Worker の throttle を上げ下げする前に、各 cap が **どの budget (subrequest / KV write / CPU / wall-time)** を消費するかを 1 つずつ特定する。「subrequest 超過したから関連 var を全部下げる」と、subrequest と無関係な var (sendBatch 経由の enqueue 数) まで巻き添えで絞られ、不要に性能を落とす。`sendBatch`/`getMany` のような batch API は「件数 ≠ subrequest 数」なので、件数 cap を subrequest コストと混同しない。変更は典型1 inv の subrequest 実測 (LL-036 の profiler) か、安全側の小幅増 + デプロイ後 tail 監視で検証する。
- **追補 (2026-12-25, LL-508)**: `KV_LOOKUP_CAP ≥ ENQUEUE_MAX_NEW` だけでは足りなくなった。data commit を間引いてからは、commit する run が前回の commit 以降に出来た要約をまとめて読むため、下限は R-026 にある。上限を上げても subrequest 制限には掛からない。Publisher は Node job で動き、bridge は 1 request で 1 key だけ読むため、増えるのは 1 日の request 数と KV read 数 (Free はどちらも 100,000/day) だけである。

### LL-098: Knowledge は収集済みでも AI 要約待ちで表示されない (evergreen を要約キュー優先にする)
- **事象**: AWS/Meta/Netflix を追加・Worker デプロイ後、収集は成功 (本番データに 8 ソース・evergreen 64 件) しているのに、`/knowledge` ページは **13 件・3 ソースしか表示されない**とユーザーが指摘 (スクショ)。
- **根本原因**: `/knowledge` の `KNOWLEDGE_ENTRIES = ALL_ENTRIES.filter(evergreen)`、`ALL_ENTRIES = RAW_ENTRIES.filter(isPublishableEntry)`。`isPublishableEntry = hasGeneratedSummary && !isDeterministicFallbackEntry` なので、**実 AI 要約が完了したエントリだけ表示**する。新規収集 evergreen 64 件のうち 51 件は `summaryJa` が決定的 fallback (`このエントリは {source} から…`) のまま (AI 要約待ち)。`summaryEn` は RSS snippet で実テキストだが、`isDeterministicFallbackEntry` は **JA か EN のどちらかが pending なら fallback 扱い**にするため除外される (LL-028 の bilingual 要件の裏返し)。さらに要約キュー (`selectSummaryJobBatch`) は全 backlog (531 件) を均等ラウンドロビンで処理し **evergreen に優先度が無い**ため、cap 30/h・drain 18h で Knowledge ソースの記事が表示されるまで何時間もかかっていた (LL-087 の backlog がそのまま Knowledge 可視性に直結)。
- **対策**: `selectSummaryJobBatch` で **evergreen エントリを最優先**にした。eligible を `evergreenEligible` / `restEligible` に分け、jobs にまず evergreen を全部 (cap 上限まで) 入れ、残り枠を従来の cap-sized ラウンドロビン窓で `restEligible` から埋める。evergreen は少数 (~51 件) なので 2-3 cron で実 bilingual 要約が付き、`isPublishableEntry` を満たして `/knowledge` に出る。news backlog のラウンドロビン公平性は `restEligible` 側で維持。worker-queue test に「evergreen が news より先・重複なし・hour offset 不変で先頭固定」を追加 (175 unit PASS)。Worker 再デプロイで反映 (R-008/LL-073)。
- **教訓**: (1) 「収集済み」と「表示される」は別。表示が品質ゲート (`isPublishableEntry` = 実 AI 要約済み) を持つページでは、**収集 → 要約 → 表示**の各段で件数を確認する (`data/index.json` の raw count ≠ ページ表示 count)。(2) 一部だけ表示する**非同期 enrichment (要約キュー)** がある画面に新ソースを足すときは、その enrichment の **backlog と優先度**を確認する。優先度が無いと新ソースが backlog の最後尾に並び「収集したのに出ない」状態が長く続く。重要レーン (Knowledge) は enrichment を優先する。(3) bilingual 必須の品質ゲート (LL-028) は「片方 fallback でも除外」する。AI 要約待ちが多いと表示が痩せるので、要約 backlog (LL-087) の解消は表示品質に直結する。

### LL-102: 要約 backlog が drain しない真因は「merge 側 round-robin が 1件/時間」— enqueue 側だけ LL-076 で直し対称側を直し忘れていた
- **事象**: ユーザーから「毎回記事要約処理でスタックしている、なぜ再発防止が効かないのか」と指摘。LL-008/010/026/037/075/080/087 と要約スタック対策を重ねてきたのに backlog が ~38% に張り付いたまま。
- **計測 (推測でなく実データ)**: 直近28hの origin/main commit を追うと **realSummaryJa は +10件 (0.36件/時) しか増えていない**のに enqueue は 35件/時。`fallbackTotal` は entries と 1:1 で増加 (net-zero drain)。一方 **KV には `s:` 要約キーが 2844件**あり index の実要約 1268件より遥かに多い (= 生成済みだが未反映が大量)。KV を直接読むと実要約 (claude-opus-4.7) が入っているのに index 側は boilerplate のままのエントリが存在。
- **根本原因**: 要約パイプラインは 2 つの round-robin 窓を持つ。**(A) enqueue 窓** (`selectSummaryJobBatch`, summarizer に投げる) は LL-076 で「cap/時間」進むよう修正済み → 生成は数時間で一周。**(B) KV-lookup/merge 窓** (`worker/src/index.ts` の `rrHourOffset`, KV の要約を index に反映) は **`Math.floor(Date.now()/3600_000) % allFallback.length` で 1件/時間しか進まない**まま放置されていた → 627件を一周するのに **627時間 (26日)**。結果、summarizer は要約を生成して KV に書くが、collector がそれを読み戻す窓が crawl するため merge が 0.36件/時に律速され、KV に要約が溜まる一方で index の backlog が永久に減らない。LL-076 は対称な 2 つの窓の片方 (enqueue) だけを直し、もう片方 (merge) を見落としていたのが「再発防止が効かない」正体。
- **対策**: 両窓を単一の `roundRobinStart(nowMs, total, cap)` ヘルパー (summary-queue.ts) に統一し、enqueue と KV-lookup の両方で `(hour*cap)%total` で cap/時間進めるようにした (merge 窓は 627h→~8h で一周)。subrequest コストは不変 (読む件数は KV_LOOKUP_CAP のまま、進む位置だけ変更)。`roundRobinStart` の単体テスト (cap/時間で進む・1件/時間でない・ceil(total/cap)時間で全件被覆) を追加。Worker 再デプロイで反映 (R-008/LL-073)。デプロイ後 realSummaryJa が急増することを実測で検証する。
- **教訓**: 同じ「round-robin は cap 単位で進める」不変条件を**複数箇所**で持つときは、必ず**単一ヘルパーに集約**して対称性を担保する。片方だけ直すと、もう片方が同じバグを抱えたまま残り「対策したはずなのに効かない」になる (LL-076→LL-102 はまさにこの再発)。enrichment パイプラインの drain は「生成 (enqueue)」と「反映 (merge/lookup)」の**両方の throughput** を別々に計測する — 生成が速くても反映が律速だと net-zero になる。診断は health の集約値 (`fallbackTotal`) だけ見ず、KV キー数 vs index 反映数のような**生成済みストックと反映済みフローの差**を見る。`fallbackTotal` は summary と body の両欠落を含む混合指標なので、web 可視の「実 summaryJa あり」件数の推移を別途追う。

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

### LL-111: GitHub API fetch に timeout が無く、publish 中の hang が "stuck pre-publish" を生む
- **事象**: Worker Health workflow が断続的に fail。harness `/health` が 503 / `cron appears stuck after pre-publish heartbeat (104m old)` を返す。data commit に数時間の空き（例: 08:00→12:00 UTC で 09/10/11 が欠落）。次の正常 cron で自然回復するため恒久原因が見えにくかった。
- **根本原因**: `worker/src/index.ts` の GitHub API helper (`ghGetFile` / `ghGetFileRaw` / `ghJson` → `ghCommitFiles`) と `resolveCopilotToken` が **bare `fetch`（timeout 無し）**だった。publish フェーズ（archive 読み込み + Git Data API commit）中に GitHub が hang すると `fetch` が無限待機し、Cloudflare が invocation を **catch 不能なまま wall-time で kill** する。`scheduled()` の `catch` が走らないので `writeFailureHeartbeat` が呼ばれず、直前の "pre-publish" heartbeat が更新されないまま 30 分（`HEALTH_PREPUBLISH_STUCK_MS`）を超えて "stuck" と判定される。collector（rss/anthropic）は 8s timeout を持っていて collection 側は保護済みだったが、**後から足した GitHub helper だけ timeout が抜けていた**（横展開漏れ）。pre-publish heartbeat はコレクション後・publish 前に書かれるので、stuck の名指しどおり stall は publish フェーズで起きていた。
- **対策**: `fetchWithTimeout`（AbortController で hang を throw に変換）と `ghFetch`（timeout + 429/5xx・no-response の retry 2 回 + backoff）を追加し、`ghGetFile`/`ghGetFileRaw`/`ghJson` を `ghFetch` 経由、`resolveCopilotToken` を `fetchWithTimeout` 経由にした。これで (a) hang は 15s で throw → `scheduled` catch → error heartbeat → 次 cron が clean に retry（多時間 stuck が消える）、(b) 一過性の GitHub blip は **cron 内 retry で回復** → error heartbeat すら出さず health が flapping しない。Git Data API の retry は冪等（blob/tree は content-addressed、orphan commit は GC、ref PATCH は同 sha で no-op）なので安全。`evaluateHarnessHealth` は変更不要（一過性は retry で吸収、恒久障害のみ error）。`tests/worker-github-fetch.test.ts` に retry/timeout の単体テストを追加。Worker は Git Integration 非対象（LL-073）なので明示承認のうえ再デプロイして実反映する。
- **教訓**: 外部 API の bare `fetch` は「失敗」より「hang」が怖い。hang は Cloudflare の wall-time kill を誘発し、**catch されない = error heartbeat も残らない**ので、監視上は "stuck" や原因不明の stale として現れる。全ての外部 `fetch` に AbortController timeout を必須化し、I/O 待ちを bounded にする。同種の helper が複数（collector は timeout 有り、GitHub helper は無し）あるときは、**低レベル fetch helper を追加・変更したら timeout の有無を横展開チェック**する。timeout で throw に変換すれば、既存の `catch` → failure heartbeat → 自動 retry の仕組みがそのまま効く。flapping を「health 判定を緩める」で隠さず、retry で**根本（一過性失敗）を吸収**してから、恒久障害だけ alert する設計にする。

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

### LL-152: subrequest budget は enrichment 合算と archive touched scope の両方で守る
- **事象**: harness Worker 更新後の batch 2/4 は sources 14/14 と summary enqueue 35 まで完了したが、pre-publish heartbeat 後に Too many subrequests by single Worker invocation で失敗し、data commit が作られなかった。summary/body lookup を 80+25 から 40+20、さらに 35+10 へ下げても同じ batch は再失敗した。
- **根本原因**: publishHistoryFiles のコメントは変更月だけ読む契約だったが、呼び出し側が全 contentReady entries を渡していたため、変更の有無に関係なく live entry を持つ最大 15 archive 月を毎回 raw fetch していた。incremental stats も old touched months を引いた後に全 live entries を再加算する実装で、この全月 read を暗黙の前提にしていた。lookup cap だけを下げても archive read の無駄が残るため budget exhaustion は解消しなかった。
- **対策**: body-free index の prior/next を canonical URL で比較し、新規または変更 entry の月だけを archive merge 対象にした。stats は old touched-month 全体を引き、merged touched-month 全体だけを足す対称 delta に修正し、baseline 欠落時のみ全 live 月を bootstrap する。加えて summary lookup/enqueue を 35、body lookup/enqueue を 10、固定 KV overhead 込み 50 以下へ制約した。同じ batch 2/4 を 2026-07-11 06:25 UTC に強制実行し、HTTP 200、sources 14/14、data commit c737c984 の作成を確認後、診断 cron と batch 固定を撤去した。
- **教訓**: subrequest cap は KV など個別 pipeline の局所値だけでなく、archive/history の fan-out を含む invocation 全体で設計する。incremental 処理のコメントが changed/touched-only を約束するなら、入力集合と stats delta も同じ touched 集合へ揃える。Worker deploy の完了判定には、失敗した同一 batch の publish 成功と通常 schedule への復帰を含める。
- **追補 (2026-12-25, LL-508)**: この節の summary lookup の上限 35 は、Worker の subrequest 制限に合わせた値である。Publisher は Node job へ移り、この制限は無くなったため、`KV_LOOKUP_CAP` は 300 に上げた。summary enqueue の上限 35 は KV の日次書き込み枠 (LL-043、LL-101) による値で、今も有効である。

### LL-175: summary-only consumer は timeout と token budget も短い contract に揃える
- **事象**: summarizer は `titleJa + summaryJa + summaryEn` だけを生成する summary-only contract へ移行済みなのに、設定は旧 long-form body 時代の 180 秒 timeout と 6000 tokens を保持していた。
- **根本原因**: prompt / completion contract の変更時に worker config と retry budget を対称更新せず、失敗 request が queue slot を長時間占有できる状態を残した。
- **対策**: primary timeout を 60 秒、recovery timeout を 45 秒、max tokens を 1600 に縮小し、`worker-summarizer/wrangler.toml` と config test を同じ値へ同期した。既存の Queue retry と concurrency 2 は維持する。
- **教訓**: 非同期 enrichment の contract を短くしたら、prompt だけでなく token、timeout、retry、health 表示を同時に揃える。長い旧 budget は品質余白ではなく backlog の slot 占有時間になる。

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

### LL-200: harness の実測 CPU は Free plan 10ms 上限を超え、成功 run は 0.6-1.6 秒を使う
- **事象**: 2026-07-12 03:00-07:00 UTC の scheduled run が `exceededResources` で連続失敗し、04:00-07:00 は CPU 10,000us で終了した。同じ Worker version の 08:00 run は CPU 1,535,030us で成功した。
- **根本原因**: harness は multi-megabyte JSON と 1,700 件超の entry を parse、merge、serializeするため、10ms CPU では完走できない。`worker/wrangler.toml` は Paid 前提をコメントにだけ書き、deploy 時に必要な CPU contract を宣言していなかった。
- **対策**: `[limits] cpu_ms = 30000` を宣言した deploy は Workers Free で Cloudflare code `100328` により拒否され、既存 production Worker は置換されなかった。課金変更は行わず、重い publisher を GitHub Actions Node jobへ移し、WorkerはOIDC認証済みの軽量KV/Queue bridgeへ置き換える設計に変更した。
- **教訓**: 外部fetch待ちとCPU使用量を混同せずAnalyticsの`cpuTimeUs` / `outcome`を実測する。Free planで重い処理のCPU limit宣言を外すだけでは実行不能を隠すため、boundedなbridgeとCPUを使うNode jobへ責務を分離する。

### LL-208: stale publisher の commit 拒否だけでは Queue / KV の副作用を防げない
- **事象**: parent SHA の contract 再検証で stale data commit は拒否できたが、その検証より前に summary/body job を enqueue していた。失敗した invocation の job を consumer が処理すると、古い taxonomy 由来の importance / tags / body が KV に残り、後続の新 publisher が cache hit として採用できた。
- **根本原因**: publisher contract を Git commit の境界だけに適用し、非同期 Queue と KV cache を同じ互換性境界に含めていなかった。さらに既存 legacy cache を互換読み込みするため、旧 consumer が job fingerprint を落とすと新しい stale output まで legacy に見える移行穴があった。
- **対策**: summary/body job と cache record に publisher fingerprint を伝播し、明示 mismatch は mergeせず再 enqueue する。既存 fingerprint 無し cache はテキスト互換を維持するが metadata は採用しない。更新済み consumer は fingerprint 無し job を `legacy-unversioned-job` として明示的な不一致にし、初回 rollout は consumers を先に更新してから harness guard を有効化する。
- **教訓**: automated publisher の互換性 gate は最終 commit だけでなく、commit 前に発生する Queue、KV、object storage など全副作用へ伝播する。既存 legacy data と新しい unversioned write を区別できる migration marker を持たせ、consumer-first の rollout 順序まで contract に含める。

### LL-212: Workers Free では Paid CPU limitを宣言できず、heavy publisherをNode jobへ移す必要がある
- **事象**: `tech-dashboard-harness`へ`[limits] cpu_ms = 30000`を設定してdeployしたところ、Workers Free accountはCloudflare code`100328`でversion作成前に拒否した。
- **根本原因**: multi-megabyte dataのparse / merge / serializeと品質検証を行うpublisherはFree WorkerのCPU budgetと非互換で、Paid用limitもFree planでは設定できない。limitを削るだけではdeploy後の`exceededResources`を再発させる。
- **対策**: heavy publisherをserialized GitHub Actions Node 22 jobへ移し、Cloudflare WorkerはGitHub Actions OIDC検証とboundedなKV/Queue転送だけを行うFree bridgeに限定した。Pages deployはCloudflare Pages Git Integrationのまま維持した。
- **教訓**: runtime planの非互換は設定値の調整だけで回避しない。workloadをCPU処理とI/O bridgeに分け、各platformのbudgetに収まる責務だけを配置する。

### LL-273: operational labelは同じ意味のmetricを表示する
- **事象**: footerの`summary queue`表示が実queue backlogではなくdeterministic fallback件数を使い、Statusのqueue backlogと異なる数値を同じ意味のように表示していた。後にbody QueueのETAは`bodyEnqueueCap`で計算しているのに、説明文が`bodyEnqueueCandidates`を計算根拠として表示した。
- **根本原因**: fallback coverageとqueue backlog、candidate数とenqueue上限を近似値として扱い、labelと実計算fieldの意味を一対一に固定していなかった。
- **対策**: footerのrun判定と表示を`summaryQueueBacklog`へ統一する。body Queue ETAはmetricsへ`bodyEnqueueCap`を配線し、visible copyとmachine-readable属性も同じcapを根拠として表示する。E2Eで各値の一致を検証する。
- **教訓**: operational metricは似た相関指標で代用しない。表示label、計算input、`data-*`属性、Statusのsource of truthを同じfieldへ揃え、候補件数、上限、実送信数、実反映数を別の意味単位として扱う。

### LL-327: 非同期enrichmentの共有枠は実enqueue件数で再配分し、次回lookup対象を引き継ぐ
- **事象**: 要約Queueのbacklogがほぼ空でも本文Queueは10件/runへ固定され、保持対象の本文なし記事が約435件残っていた。さらにrun Nで生成した本文をrun N+1の通常選択窓が直ちに読まないため、生成済み本文がKVにあっても`data/bodies.json`への反映が遅れた。pending lookupと通常candidateへ同じ35件capを個別適用すると、1 runで最大70件のKV GETも発生し得た。
- **根本原因**: summaryとbodyが同じKV write予算を消費するのに固定capを別々に持ち、summaryの未使用枠をbodyへ渡していなかった。生成対象と反映対象もrunを跨ぐidentityを共有せず、round-robinの次の窓へ進んでいた。さらにpendingと通常candidateを別budgetとして扱い、結合後のlookup総数を制限していなかった。
- **対策**: 合計35件/runの共有enqueue上限を設け、実際にenqueueできたsummary件数を差し引いた残りだけをbodyへ割り当てる。body enqueue成功IDをhealthへ保存し、次回runでは通常candidateより先に一度lookupする。lookupはpendingを先に総上限へ充当し、残枠だけを通常candidateへ渡す。missは継続保持せず通常候補へ戻し、成功分だけを次回pendingとして記録する。
- **教訓**: 同じ外部quotaを使う複数enrichmentは固定capの合計でなく、優先pipelineの実消費量から残枠を動的に配分する。非同期生成と次回反映は同じidentityで接続し、成功、部分成功、missの各状態が枠を永久占有しない引き継ぎ契約を持たせる。優先集合と通常集合を結合するI/Oは各集合でなく結合後の総数を単一capで制限する。
- **追補 (2026-12-25, LL-508)**: 共有枠は件数ではなく費用で数える。要約1件を1、本文1件を6と数える (`bodyEnqueueAllowance`)。本文はClaudeを3回呼び、費用は要約1件の約5.3倍と見積もったためである。本文は1 runで最大5件になる。対話の修復に使えるのは、本文の枠の半分 (端数切り捨て) か、新しい本文を入れて余る枠の、多い方までとする。前回の修復でも対話が出来なかった記事は後に回す。新しい本文が待っている時、修復の枠は2件以下 (本文の枠が1件なら0件) に減る。失敗し続ける記事がその枠を占めると、ほかの修復が止まるためである。

- **追補 (2026-12-26)**: 対話の修復は、新しい本文を入れて余った枠だけを使う（最大 5 件のまま）。本文の枠の半分を修復に残すのをやめた。直近 8 回の実行で本文の枠 35 件のうち 5 件が修復に使われ、その間、本文を待つ記事は約 290 件あった。修復 1 件は本文 1 件と同じ費用で、既に本文があるページに対話を足すだけなので、本文が無いページを先にする。本文待ちが枠を埋めている間、修復は進まない。あわせて、公開から 7 日以内の重要度 3 の記事を、1 回の実行につき 1 件だけ、より新しい記事の前に送る（`selectBodyJobBatch`）。1 件に限るのは、生成に失敗し続ける記事が 1 回おきに戻ってきても、取られる枠を 1 件に抑えるためである。

### LL-328: enrichment telemetryはproducerからUIまで同じoptional contractで配線する
- **事象**: AI解説本文の生成枠を改善しても、旧heartbeatには本文Queueや共有枠のfieldが無く、Statusとfooterで0件と表示すると「backlogなし」と誤読される状態だった。producerは`bodyDrainEstimateHours`、Webは`bodyQueueDrainEstimateHours`を期待するfield driftもあり、Queueが`disabled`、`missing-binding`、`error`でもbacklog 0から処理待ちなしと表示できた。run停止中も保存済みETAを確定的に表示し、EntryCardだけが共通Queue helperを迂回して停止中にも解消目安を出していた。StatusのAI利用可否も最後にpublishされた観測値を現在状態のように表示していた。記事詳細もsidecar本文の有無だけでは、要約待ちとQueue投入済み本文を区別できなかった。
- **根本原因**: producer、heartbeat、Web型、metrics、Status、footer、EntryCard、記事詳細を別々に追加し、古いsnapshotとの互換性、Queue mode、run状態、観測時刻と状態provenanceをend-to-endの単一契約として定義していなかった。Node Publisher移行後もWeb telemetryの正本が`data/index.json.health`であることと、Free bridgeのKV writeが`og.v1`だけである責務境界が明文化されていなかった。
- **対策**: summary/bodyの実enqueue数、body backlog、merge数、pending ID、共有上限と残枠をartifact healthへ保存し、canonical fieldを`bodyQueueDrainEstimateHours`へ統一する。Webは旧`bodyDrainEstimateHours`を移行期間だけfallback読込する。Queue表示は全surfaceで共通helperを使い、modeをbacklogより優先し、`enabled`かつbacklog 0だけをclear、run `err`時のETAを収集再開待ちにする。StatusのAI可用性は`published-snapshot`と観測時刻を明示する。記事詳細は本文の`ready`/`queued`/`summary-only`と要約の`ready`/`pending`を別属性で示す。Node Publisherは`heartbeat.v1`をdeferred KV effectsから除外し、Free bridgeのwrite allowlistを広げない。
- **教訓**: 非同期処理の運用改善は生成器だけで完了しない。producer、永続telemetry、型、API、全表示surface、読者向け状態、テストを同じfield名とoptional semanticsで配線し、未観測を0、待機中を完了、停止中のsnapshotを将来時刻の約束や現在状態として表示しない。telemetryの正本、観測時刻、transport allowlistも同じcontractに含める。

### LL-330: Astro frontmatterの未宣言propertyはbuild成功だけでは検出できない
- **事象**: `EntryCard.astro`が`QueueDisplay`に存在しない`showEstimate`と`estimateHours`を参照し、active QueueでもETA分岐が常にfalseになる状態だった。root typecheck、Astro build、現在snapshotを使うE2Eは成功していた。
- **根本原因**: rootの`tsc --noEmit`はAstro frontmatterを型検査せず、`astro build`もこのproperty不一致を停止条件にしなかった。E2Eの実snapshotは`waiting-for-run`状態で、active分岐へ到達しなかった。共通helperが完成済みの`labelJa`/`labelEn`を返すのに、component側で別のETA契約を再実装していた。
- **対策**: EntryCardのactive表示を`QueueDisplay.labelJa`/`labelEn`へ直接接続し、未宣言property参照を削除した。source contract testでEntryCardが宣言済みlabelだけを使うことを固定し、active QueueのETA整形は`deriveQueueDisplay()`のunit testで実snapshotと独立して検証する。
- **教訓**: Astro componentがtyped view modelを消費する場合、build成功をproperty契約の証拠にしない。表示済み文字列を返す共通helperを単一情報源にし、実dataで現れないstateはunit fixtureとsource contractで固定する。独立reviewで見つかった未宣言fieldは、そのfieldを追加して局所実装を延命するより既存contractへconsumerを戻す。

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

### LL-345: telemetry未記録をエラー0件として正常化しない
- **事象**: `data/index.json`にWorker healthが無い場合、Statusの直近batch収集エラーが0件となり、確認対象の全sourceが成功したと表示されていた。
- **根本原因**: nullableな`WORKER_HEALTH`から`wh?.sourcesFailed.length ?? 0`で件数を導出し、観測不能と観測済み0件を同じ値へ潰した。ページ内のrun状態は未記録を識別していたが、収集エラーcardだけが別契約だった。
- **対策**: 収集エラー件数を`number | null`で保持し、未記録では`n/a`、`記録なし`、`data-collection-telemetry-state="unavailable"`を表示する。観測済み0件だけを成功として扱い、source contractとE2Eで両状態を分けた。
- **教訓**: operational telemetryでは未観測、0件、1件以上を別状態として扱う。nullish defaultで未観測を0へ変換せず、同じページのrun、Queue、個別metricが同じavailability contractを共有する。

### LL-370: view-timeの時刻更新は依存するrun/Queue状態まで同じtickで再評価する
- **事象**: 相対時刻を閲覧時に更新した最初の実装では、footerの`run 11h ago`だけが新しくなる一方、Homeのcadence、Aboutのrun、要約待ちcard、StatusのQueueがbuild時の`healthy / active`を保持し、同じ画面内で時間と状態が矛盾した。さらにAboutだけが`metrics.json`を独立pollingすると、Worker時刻は新しいのにrun stateは古いsnapshotのままになった。
- **根本原因**: 表示文字列のhydrationを独立したformatting処理とみなし、そのtimestampを入力にする`deriveWorkerRunStatus()`と`deriveQueueDisplay()`の再計算をconsumer全体へ伝播していなかった。run stateはfooter、Status、Home、About、EntryCardに分散し、Aboutのpollingも同じhealth入力を原子的に更新していなかった。
- **対策**: 共通clock tickでrun状態とsummary/body Queueを再導出し、footer、Status hero/PageHero、Home cadence/warning、About、全pending cardへ同じ結果を配信する。正常時に隠すHome warningはDOMを保持して状態変化時に表示し、authorの`display`が`hidden`を打ち消さない明示CSSも追加した。Aboutの独立pollingを外して同一snapshotへ統一し、source掲載状態のように全派生値をlive再計算しない面は相対時刻を使わず、絶対日時と`published-snapshot` provenanceを表示する。
- **教訓**: derived stateを持つUIで基準時刻だけを更新しない。timestamp、severity、copy、tone、Queue mode、accessible nameを1つのstate transitionとして扱い、threshold crossingをE2Eで再現する。全入力を原子的に更新できない場合は一部だけpollingせず、snapshotとして固定して絶対時刻とprovenanceを示す。optional warningを後から表示する場合は、SSR時にDOMが無い構造ではなく安全なhidden初期状態とclient更新契約を用意する。

### LL-392: Queueのcandidate、実enqueue、merge、未観測を同じ数値へ潰さない
- **事象**: body Queueは`bodyEnqueueCandidates`とshared enqueue合計を記録していたが、artifact healthに個別の`bodyEnqueued`が無く、Web metricsでは実enqueueが`null`になった。quality-auditも旧deterministic fallback markerだけを独自判定し、Queue fieldとKnowledgeの収集・要約非対称を表示していなかった。
- **根本原因**: producer内部ではcandidate、実送信、lookup、mergeを別々に計測していたが、永続telemetryと監査consumerへ同じfieldをend-to-endで配線していなかった。field欠落を0件として補うと、未観測と観測済み0件も区別できない。
- **対策**: body pipeline healthへ実送信件数`bodyEnqueued`を追加し、candidate、cap、lookup、pending lookup、merge、backlog、ETAと分離した。既存artifactは同一runの`enrichmentEnqueued - summaryQueueEnqueued`が非負で両fieldとも観測済みの場合だけ`bodyEnqueued`をmigrationで補完する。quality-auditはshared summary quality contractを再利用し、summary/body/shared Queue snapshotとKnowledge source別coverageを表示する。data schemaは候補、実送信、反映、共有budgetの不変条件を検証する。
- **教訓**: 非同期enrichmentのtelemetryはeligible、backlog、candidate、cap、実enqueue、lookup、merge、ETAを別の意味単位として永続化する。consumerはfield欠落を0へnormalizationせず未観測として扱い、生成器、artifact、監査、Web metricsを同じfield名と不変条件へ揃える。

### LL-444: remote enrichment後のidentityとtelemetryは同じfinal snapshotから導出する
- **事象**: Publisher run `30459203097`ではremote summary cache反映後に、異なるsource URLを持つ2記事が同じ英語metadata titleへ収束した。同じrunで要約Queueはpre-publish集合から7件送信した一方、persisted healthはfinal集合の候補6件を保存し、`summaryQueueEnqueued=7`が`enqueueCandidates=6`を超えた。scheduled run `30473429412`でも同じmetadata重複が再現した。失敗runはdata commitとeffects flushを行わなかった。
- **根本原因**: metadata identityが生成title、reader-facing source表示名、公開時刻だけで構成され、cache反映でpending title branchからready title branchへ変わると、異なるURL pathのidentity差が失われた。Queue側は送信前の`afterCache`からjobを選び、fallback適用、retention、index cap、title補完後の`finalEntries`からcandidate/backlogを再計算していたため、実送信とhealthが別の母集団を表していた。
- **対策**: 全addressable detailのJA/EN title pairを先に生成し、実際に衝突するentryだけへcanonical source URLの最終path segmentを事実ベースのdiscriminatorとして付与する。pathでも衝突する場合だけ既存entry IDを最終fallbackにし、canonical URLとsource provenanceは変更しない。Queueは`finalEntries`からbatchを1回だけ選び、そのbatchを送信して`summaryQueueSnapshotStage=final-entries`、candidate、backlog、実送信、ETAへ共有する。実送信が同じbatchのcandidate/backlogを超える場合はclampせずfail-closedにする。
- **教訓**: remote cache mergeのようにentryの公開可否や表示branchを変える処理がある場合、reader-facing identityと運用telemetryをmerge前後で別々に導出しない。不可逆な送信とpersisted healthは同じfinal snapshotを共有し、別stageを残す必要がある場合はfield名とsnapshot stageを明示する。実送信数を後段candidateへ丸めて整合したように見せず、母集団の不一致をtestで失敗させる。

### LL-457: body consumerにもentry/runtime issue scopeを横展開する
- **事象**: release後のbody Queueは18件から0件まで正常にdrainしたが、1件のArs Technica記事が空本文を3回返しただけでbody `/health`がHTTP 503になった。site/Publisher/bridgeは正常で、service全体の停止ではなかった。
- **根本原因**: summarizerではLL-181によりentry-specific failureとruntime failureを分離済みだったが、body consumerは`repeatCount >= 3`だけでglobal errorにしていた。同じ非同期consumer familyへの横展開が漏れていた。cache binding欠落時もhealth判定前に`.get()`して構造化503へ到達できなかった。
- **対策**: body issue recordへ`entry|runtime` scopeを保存し、旧recordもerror textから復元する。empty/short body、incomplete/ungrounded body、insufficient source groundingはentry warning/HTTP 200、認証・timeout等のruntime repeatだけHTTP 503とする。binding存在確認後だけissueを読み、missing bindingはJSON 503を返す。legacy marker、runtime repeat、missing bindingをunit testへ固定する。
- **教訓**: 同型consumerを分離してもhealth semanticsは自動共有されない。あるconsumerでservice availabilityとpathological itemを分けたら、兄弟consumerのissue write/read、legacy marker、binding failureを全て横断監査し、単一itemでglobal healthを落とさない。

### LL-492: job fingerprint のechoは会話を生成したconsumer codeの証明ではない
- **事象**: 旧 `worker-body` は新版jobのpublisher fingerprintをそのまま `b:` cacheへ転記して旧ソラ/博士の6発言を生成できた。新版Publisherは同じfingerprintのcacheを通常本文mergeで採用し、既存本文向けのchat-only lookupはfingerprint自体を検査せず会話を追加できた。
- **根本原因**: job由来の互換性markerと、実際に生成したconsumerのprompt/persona revisionを同一視した。chat-only laneはKVを読むだけで不適合cacheの再生成経路も持たなかった。
- **対策**: 新版consumerはコンパイル済みの会話revisionをcurrent jobで生成した6発言にのみ付け、旧/無印jobでは本文だけを生成する。Publisherはjob/cache fingerprintとcompiled revisionの双方を通常・chat-only・最終mergeで確認し、本文と既存sidecarのrevisionなし対話は保持する。不適合または未生成の会話は共有Queue枠から最大5件/runで再送し、修復不能はtelemetryへ明示する。直接KVへ書く旧backfillは停止する。旧consumerの新版fingerprint echoを2経路で失敗させるRED commitから実装し、consumer sourceをfingerprint対象へ加えた。
- **教訓**: producerが送ったversionをconsumerがechoしてもconsumerのコード出自は証明されない。生成者由来のmarkerを別に記録・検証し、read pathだけでなく最終merge境界を守る。cacheを拒否するだけではlivenessを保証できないので、boundedな再送と修復不能のrelease STOPをセットにし、受入済みの旧sidecarを一括失効させない。

### LL-494: 保存予算で除外中の本文 Queue に全件の有限 ETA を示さない
- **事象**: `data/bodies.json` が9MBの保存上限にほぼ達した本番snapshotで、持ち越された`bodyBudgetEvictedIds`に322件あり本文Queueの候補から除外されていた。それでも`bodyBacklog=588`と1 runの上限30件から`bodyQueueDrainEstimateHours=20`が保存され、公開Statusは全件が20時間ほどで処理されるように見えた。直近の実送信は6件だった。
- **根本原因**: 生成器のcapによる割算は、容量制限による永続的な候補除外も実送信数の変動も考慮しない。保存済みの数値をそのまま公開ETAにすると、Queueが動いていても処理対象外の本文に完了時刻を約束する。
- **対策**: Webは今回のprune数ではなく持ち越し済みの除外ID集合を検証・重複排除して数える。除外がある間は本文待ちと除外件数を別々に示し、Statusとmetricsの有限ETAを抑止する。未記録と空集合を区別し、Queueの停止・障害・収集再開待ちは従来の状態を保つ。生成器・Queue設定・保存済みartifactは変更しない。
- **教訓**: throughputからの見込みは、対象の全件が実際に処理可能な場合だけreader-facingに出す。eligibilityと保存budgetはcapとは別のgateであり、持ち越し除外が1件でもあれば全件ETAを隠す。未記録を0件へ補完せず、見込みの有無、待機件数、除外件数、ARIA/機械可読値を同じsnapshotで揃える。

### LL-503: 検証で必ず落ちる要約jobをQueue retryとDLQに回さず、落ちた理由を残す
- **事象**: summary DLQが296件で、24時間にDLQ送り72件・成功3件だった (2026-12-23、Diagnose Cloudflare)。`/health`は`incomplete summary for <URL>`だけを返し、どの検証で落ちたかは分からなかった。`data/index.json` (2,000件) を検証関数に通すと、要約待ちでgrounding済みの4記事すべてが`commercial-plan-conflict`に該当した。
- **根本原因**: `commercialPlanProfile`の地域判定が出典全文の`日本`・`米国`を拾い、「日本語」「日本円」「米国太平洋時間」「日本のCEO」をプランの対象地域として要約にも要求した。忠実な要約はその国名を書かないため毎回落ちた。地域を要求された6記事のうち、実際に対象地域を持つインド向け2記事だけが通っていた。consumerは同じプロンプトで2回試し、Queueが2回redeliverした後DLQへ送り、Publisherは毎時同じ記事を再enqueueした (cooldownはissue markerの1 URLだけ)。
- **対策**: 地域は言語・通貨・時間帯の複合語を除き、プラン・料金語の前後48文字にあるときだけ対象地域とする。consumerは落ちた検証のコードをerrorと作り直しのプロンプトに入れ、作り直しても検証で落ちる要約は保存せずackして`status: "rejected"`を記録する。Publisherのcooldownは`rejected`も対象にする。空・parse不能の出力とAPIエラーは従来どおりretryとDLQに残す。
- **教訓**: 決定的な検証で落ちるjobをredeliverしても結果は変わらず、consumerのいないDLQは誰も読まない。落ちた理由をコードで残し、再試行の経路を1つ (Publisherの再enqueue) に絞る。語の一致だけで事実profileを作る検証は、実データで「要求された件数」と「通った件数」を数えて誤検知を確かめる。

### LL-504: 失敗の印は全件に持たせ、印を書けない失敗は印に頼らず止める
- **事象**: 要約の無駄な生成を調べると、(1) 2時間のcooldownが直近に失敗した1 URLにしか効かず、同じ時間帯に失敗した他の記事は次の毎時runで再投入された。(2) KVの日次書き込み上限に当たった要約は生成後に捨ててackし、待ちがないため上限解除まで毎時作り直しえた。(3) consumerは「producerが確認済み」という前提で保存済み要約を見ずに生成したが、producerが読むのは`KV_LOOKUP_CAP`件だけで、窓の外の記事と処理待ちの重複jobは未確認のまま届いた。
- **根本原因**: `summarizer.issue.v1`は`/health`用に最新1件を上書きする印で、cooldownの記録を兼ねていた。上限到達時の`deferred`の印も同じKVへ書くため、必要な時にだけ必ず書けなかった。
- **対策**: 印に`recentFailures`を持たせ、失敗1件につき書き込み1回のまま最大250件を残す (`worker/src/summary-cooldown.ts`)。cooldown中のURLはenqueueしないがKVは読み、retryで保存された要約をすぐ取り込む。上限到達はisolateのメモリで覚えて00:00 UTCまで生成しない。consumerは生成前に`isUsableSummaryCacheEntry` (producerと同じ判定) でKVを確かめる。cooldownで空いた共有枠は本文jobに渡さない。cooldown中のURLはKVの照会枠からも外さない (外すと代わりに照会した記事から保存済みの要約が多く見つかり、減った要約jobの分だけ本文jobが増えた)。上限中のackは結果`paused`として使用量の記録に残す。
- **教訓**: 障害Xを記録する印を、Xで使えなくなる保存先に置かない。「最新1件」の表示用の記録を、対象ごとの制御に流用しない。費用のかかる処理は、producerの確認を信用せず実行の直前に自分で確かめる。片方のjobを止めて空いた共有枠が、別の有料jobに使われないかも数える。費用は回数でなく、jobごとの単価を掛けて比べる (本文jobは3回呼ぶ)。使用量の記録とこの対策を別branchで作って統合した時、競合しなかった場所に食い違いが残った (上限中のackが記録に無い、集計が生成を省いた記事を未保存と数える、isolateのメモリがテスト間に残る)。片方が増やした終わり方を、もう片方の記録・集計・表示が扱えるか確かめる。エラー文の一致で全体を止める判定には、外から来る文字列を含む自前のエラーを通さない (上限の文言をURLに含む記事が1件あるだけで、全記事の生成が止まりえた。RSSの`<link>`は正規化されない)。

### LL-508: data commitを間引いたら、KVから要約を読み戻す上限も見直す
- **事象**: 2026-12-24 10:01 UTCからWorker Healthが毎回失敗した (要約待ち75〜110件)。エラー文は「the summarizer is not draining the Queue」でQueueの配信停止を疑わせたが、data commitのたびに新しい要約が反映されており、要約Workerは動いていた。mainの履歴からの再現計算では、17:30 UTCに待っていた109件のうち約45〜80件は要約がKVに出来上がっており、読まれていないだけだった。
- **根本原因**: Publisherは毎時35件まで要約を投入するが、KVから読み戻すのも1 runで35件までで、mainに残るのはdata commitをしたrunが読んだ分だけだった。R-026でcommitを2〜3時間に1回へ間引いた結果 (07:36 UTC)、作る量は3時間で最大105件、残せる量は35件になった。同じ日の03:30 UTCのrelease (#415) は、満杯の収集元にも新しい記事の枠を設けており、1日の新着は0〜27件 (前日までの6日間) から約270件に増えていた。10:01 UTCのcommitで新着が一度に69件入り (うち32件はopenai.comの過去記事)、滞留が失敗の基準を超えた。再現計算で各data commitが失敗になる割合は、実際の条件で97〜100%、間引きなしで0〜2%、その過去記事なしで0〜24%だった。確認しなかった記事は要約が無いものとして再投入するため、出来上がっている要約まで作り直していた (再現計算では07:00 UTC以降の350件のうち約120件が重複)。35件は1 invocationのsubrequest制限に合わせた値で (LL-152)、Node jobへ移った後も見直されていなかった。生成と反映の処理量が食い違う、LL-102とLL-116と同じ型の再発である。
- **対策**: `KV_LOOKUP_CAP`を300に上げ、待っている記事をすべて確認してから不足分だけを投入する (要約の確認は同時に35件まで)。空いた枠がすべて本文へ回ると生成費用が増えるため、共有枠は要約1件を1、本文1件を6と数える (公開済み本文458件の文字数からの試算で約5.3倍。思考トークンは含まない)。Worker Healthのエラー文は、確認が上限で止まっていればその上限を先に、そうでなければQueueの停止・大量の新着・releaseによる無効化を挙げる。見送りを挟んだ複数runの回帰テストと、上限がcommit間隔に対して足りることの検査を`tests/publisher-commit-throttle.test.ts`に置く。
- **教訓**: 書き込みを間引く変更では、1時間に作る量と、1時間あたりに残せる量を比べる。実行環境を移したら、古い制約に合わせた上限の理由を1つずつ確かめる。監視のエラー文には、同じ数値になる別の原因も書く。枠を空ける修正では、空いた枠を次に何が使い、費用がいくらになるかまで確かめる。fingerprintが変わるreleaseでは、mainに未反映の要約が作り直しになる (R-027)。release後の最初のdata commitから次のdata commitまでWorker Healthが失敗し続けても、修正の失敗と取り違えない。
