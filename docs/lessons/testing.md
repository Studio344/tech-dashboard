# Lessons: unit / E2E の書き方と実行

> 索引と追記の手順は [README.md](README.md)。

### LL-047: web build と Playwright webServer build を並列実行しない
- **事象**: UX 変更の検証で `npm --prefix web run build` と `npx playwright test ...` を並列に実行したところ、両方が `web/dist` を同時に削除/生成し、`ENOENT ... _noop-middleware.mjs` や `manifest_*.mjs` で失敗した。
- **根本原因**: `playwright.config.ts` の `webServer.command` は `npm --prefix web run build && npm --prefix web run preview ...` であり、単体 build と同じ `web/dist` を mutation する。並列検証すると Astro/Pagefind の生成物が競合する。
- **対策**: UI 検証は `npm --prefix web run build` を単独実行し、その完了後に Playwright を実行する。競合後は同じ checkout の Astro / Playwright process が終了していることを確認してから `rm -rf web/dist web/.astro && npm --prefix web run build` で生成物を掃除する。process が再生成中に cleanup すると `Directory not empty` が発生するため、他 session の process は勝手に停止せず所有元と終了状態を確認する。
- **教訓**: tool 呼び出しは独立している場合だけ並列化する。`web/dist`、`.astro`、Pagefind index など同じ生成物を触る build/test/cleanup は逐次実行し、manifest 消失や cleanup 失敗を source regression と誤認しない。

### LL-059: 競争力はテストだけでなく persona journey で検証する
- **事象**: build / E2E が通っていても、「大手競合と対等か」「忙しい技術者が実際に読む判断をできるか」はテスト結果だけでは判断できなかった。
- **根本原因**: 既存テストは DOM・遷移・データ品質を検証するが、ユーザーの行動目的、迷い、信頼、共有判断、深掘り導線の摩擦を表現しない。
- **対策**: `.github/agents/TechDBAgent.agent.md` と persona agents を作成し、Dev Lead / Mobile Commuter / Tech PM / AI Researcher の複数視点で Playwright 回遊を行う。自己批判スキルの C-08 に組み込み、persona 間で重複した問題は severity を上げる。
- **教訓**: 競争力レビューは「仕様通り動く」ではなく「実ユーザーが目的を達成できる」ことを検証する。UX / taxonomy / navigation / trust 表示の変更では persona journey を完了ゲートに含める。

### LL-082: ローカル e2e の TickerBar テストはデータ鮮度依存で誤検知する
- **事象**: data-schema 修正後にローカル e2e を実行すると `home renders primary sections` が 1 件 fail。`.tb-slide:not(.is-active)` が 0 件 (TickerBar のスライドが 1 枚だけ) になっていた。
- **根本原因**: `TickerBar.astro` は `publishedAt` が「今日 (JST)」、今日が 0 件なら「昨日」の `MAIN_TIMELINE_ENTRIES` だけをスライド化する。ローカルの `data/index.json` は前日収集 (generatedAt 06-09 17:01) で、テスト実行日 (06-10) には今日の MAIN_TIMELINE 記事が 1 件に枯渇していた。`git stash` で元データ (origin/main HEAD) に戻してビルドしても 1 スライドで再現し、私の変更とは無関係と確認できた。CI は 2026-06-08 21:00 まで success (e2e 含め 3 分台で完走) しており、Worker push 直後の新鮮データでは today 記事が複数あって PASS する。
- **対策 (初回)**: テスト仕様変更はせず (テストコード保護)。私の data-schema 修正と無関係な既存の鮮度依存挙動として扱う。切り分けには CI の success 実績確認と `git stash` での元データビルド再現が有効だった。
- **対策 (2 回目・恒久 / Two-strike)**: 2026-06-11 の早朝 (JST 05:32) push でも同じ test が deterministic に fail し、pre-push e2e を阻害した (今日公開の publishable entry が 1 件で `.tb-slide` が 1 枚)。Two-strike ルールに従い test を robust 化: `home renders primary sections` の inactive-slide assertion を「inactive slide が 1 枚以上あるときだけ aria-hidden/tabindex を検証する」count ガードに変更。LL-078 の a11y 意図 (inactive slide は AT 非表示・非 focusable) は保持し、「今日の slide が 1 枚」という正当な状態では vacuous に通す。テスト本来の意図を弱めず鮮度依存だけを除去した。
- **教訓**: 自分の変更後に e2e が落ちたら、まず「元データでも再現するか」を `git stash` + クリーンビルドで確認し、blast radius を切り分ける。`now = new Date()` をビルド時に評価する日付依存コンポーネントは、古いローカルデータや早朝 JST (今日の記事が少ない時間帯) で誤検知しやすい。鮮度依存の flaky test は「件数が増える前提」を assert すると低活動時間帯に必ず落ちる。同じ flaky が 2 回以上 work をブロックしたら、件数前提を count ガードに変えて恒久 robust 化する (Two-strike)。`reuseExistingServer: true` の preview が古い dist を配信する場合もあるため、port を kill して `web/dist` / `web/.astro` を消してから再ビルドして検証する。

### LL-125: E2E は「先頭カード」を前提にしない。要件状態を持つカードを選んで検証する
- **事象**: `mobile featured panel and thumbnails keep fallback layout` が、先頭の `article.card.has-thumb` に `.summary .s-text` がある前提で落ちた。実データでは先頭 2 件が pending-summary カードでも正常で、テストだけが deterministic に失敗した。
- **根本原因**: レイアウト検証と内容状態検証を同じ要素（先頭カード）に混在させ、`pending` を正常状態として扱っていなかった。加えて Status では「count>0 の error source」に `no data` や inside-threshold 理由を許すと意味論が崩れるが、テストがその不変条件を持っていなかった。
- **対策**: E2E は (1) レイアウト検証は先頭カード等の位置/寸法に限定、(2) summary 幅検証は `.summary .s-text` を持つカードを明示選択、(3) pending カードは `.summary-state` が見え summary text が無いことを正常として明示検証、に分離する。記事詳細の回遊テストも、最初の `/e/` リンクが常に enrich 済みだと仮定せず、**prose / digest / pending の 3 状態を有効状態として分岐検証**する。pending detail 専用の回遊は arbitrary first-link loop をやめ、**ホーム上で実際に `.summary-state` を持つ card を selector で見つけ、その href だけを検証**する。pending card が 0 件なら fully summarized data を valid とする count guard を置く。mobile card 系の summary 幅・pending 状態検証も、**その状態を持つカード数を先に数え、0 件なら fully summarized / no-pending data を valid と扱う**。Status には「count>0 の error row は `no data` / `inside freshness threshold` を表示しない」回帰テストを追加する。
- **教訓**: feed 駆動 UI の E2E は「最初の N 件」や「必ず pending がある」を仕様化しない。まず必要状態を selector で絞ってから assert し、pending/fallback を valid state として個別に検証する。詳細ページでも「先頭リンクは本文/要約済み」を前提にせず、**そのデータ状態ごとの honest UI (prose, summary-only, pending)** を state-specific assertion で確認し、対象 state が 0 件なら count guard で fully summarized data も valid と扱う。意味論の不変条件（Status の error/no-data など）は DOM テキストで明示的にゲート化して再発を防ぐ。

### LL-137: filtered feed の `collectedAt` は source last-checked telemetry ではないので、quality audit は inactivity を Critical にしない
- **事象**: `quality-audit` が zenn-ai / simonw-blog / techcrunch を `Critical` と判定したが、根拠は「live index に残る最新 qualifying entry の `collectedAt` が古い」だけだった。include/exclude filter で recent item が全落ちすると、source は正常収集でも retained entry は古く見える。
- **根本原因**: `quality-audit/run.ts` が per-entry `collectedAt` を pipeline health と同一視し、freshness `error` を source ごとに `Critical` 加算していた。`data/index.json` は retained entries しか持たず、「その source を最後にいつチェックしたか」は aggregate telemetry (`health.sourcesAttempted` / `sourcesOk` / `sourcesFailed`) にしか存在しないのに、この2種類のシグナルを混同していた。
- **対策**: quality audit は retained/listed-entry freshness を `🟠 inactive` / `🟠 stale` として**非 Critical の活動シグナル**に格下げし、severity 集計は (a) empty index、(b) aggregate telemetry で attempted 全件 failed のみを `Critical` にする。partial source failure は 1 Warning、stale/inactive listed source が 2 つ以上ある場合も 1 Warning にグループ化する。SKILL.md / tests も同じ契約に同期する。
- **教訓**: filtered feed の `collectedAt` は「その source の最新 retained item の age」であって「collector の最終成功時刻」ではない。quality audit では **pipeline run health と listed-entry activity を分離**し、Critical は aggregate run telemetry から、stale/inactive は grouped Warning として扱う。activity gap を隠さず出しつつ、pipeline outage と誤判定しないことが重要。

### LL-160: health telemetry は snapshot 全体の完全性を先に検証する
- **事象**: 個別 field の nullish default により、欠落 telemetry が false green になり得た。
- **根本原因**: aggregate health 判定前に telemetry snapshot の必須 field と型を検証していなかった。
- **対策**: `lastRunAt`、boolean の `copilotOk`、有限かつ非負の `sourcesAttempted` と `sourcesOk`、array の `sourcesFailed` が全て存在する場合だけ aggregate health を評価する。
- **教訓**: 必須 telemetry が 1 つでも欠ける snapshot は non-healthy とし、field 単位の default で正常化しない。

### LL-178: rotating UI の E2E は DOM 先頭ではなく安定した操作面を選ぶ
- **事象**: detail 導線の E2E が `a[href^="/e/"]` の DOM 先頭を click し、ticker の inactive slide (`aria-hidden="true"`, `tabindex="-1"`) を選んだ。auto-advance 中の active slide や sticky header が pointer event を奪い、初回は 30 秒 timeout、retry だけ成功した。
- **根本原因**: global selector の先頭がユーザー操作可能だと仮定し、同じ URL pattern を持つ rotating ticker と静的 Timeline card を区別していなかった。retry 成功を selector の正しさの代替にできない。
- **対策**: detail page を開く smoke test は `main article.card h3.title` 内の静的 Timeline link を共通 selector にし、ticker の hidden state を click 対象から除外した。retry 回数は増やさず、テスト対象の surface と状態を selector 自体に含める。
- **教訓**: carousel / ticker / tab panel の hidden node は DOM に残る。E2E の click selector は URL や tag 名だけでなく、所有 surface と actionable state を指定する。初回失敗後の retry PASS は成功ではなく flake として修正する。

### LL-187: static preview の E2E は変更後の build artifact を先に更新する
- **事象**: CSS / client script を変更しても、既存 preview server が古い `web/dist` を配信し、ブラウザ計測が修正前の挙動を示し得た。別 worktree を検証するつもりで親 checkout の cwd から build / Playwright を実行し、別 artifact の結果を対象 branch の証拠として扱いかけた事例もある。
- **根本原因**: Playwright の preview は source を直接変換せず static build artifact を読む。さらに `reuseExistingServer: true` は同じ port の既存 preview を再利用し、Bash tool は明示しなければ親 session の cwd で起動するため、source、worktree、dist、server の所有者を一致させないと別 revision を正常に検証できる。
- **対策**: UI 変更後は検証対象 worktree の絶対 path へ明示的に `cd` し、`git rev-parse HEAD` と cwd を確定する。`playwright.config.ts` の `webServer.url` から実際の対象 port を確認して既存 preview を停止し、その worktree で `npm run build:web` を単独完了させた後に Playwright / browser 寸法検証を行う。build と Playwright は `web/dist` 競合を避けて逐次実行する。
- **教訓**: static preview の証拠は対象 worktree の source、現在の dist、server process の組み合わせに対する証拠である。慣例的な port や親 checkout の成功結果を使い回さず、cwd、HEAD、artifact 更新時刻、server 所有者、build 成功を同じ検証単位で確定する。

### LL-189: worktree secret scan と unit test は一時 directory を共有し得るため逐次実行する
- **事象**: unit test と `npm run secrets:scan:worktree` を並列実行すると、test が生成・削除する一時 directory を scanner が走査するタイミングと競合し得た。
- **根本原因**: 2 コマンドを read-only な独立検証とみなしたが、unit test は worktree 内に一時 file / directory を作る場合があり、worktree scan は同じ path 集合を読み取る。
- **対策**: unit test の完了後に worktree secret scan を単独で再実行する。build と Playwright の `web/dist` 競合と同様、同じ file tree を mutation / scan する gate は並列化しない。
- **教訓**: command 自体が read-only に見えても、test fixture や生成物の lifecycle を確認してから並列化する。最終 secret scan は一時成果物が片付いた安定状態で行う。

### LL-192: Astro template の helper 移行は全 callsite 検索と production build で検証する
- **事象**: favicon helper を共通化した際、article detail 下部に残った旧 `host()` 呼び出しを見落とし、root `npm run typecheck` は通ったが Astro build が `host is not defined` で停止した。
- **根本原因**: helper の主要な利用箇所だけを置換して local function を削除し、同じ `.astro` template 全体の callsite を再検索しなかった。root TypeScript check は Astro template の runtime identifier を完全には検出しない。
- **対策**: 対象 file と web tree を旧 symbol / endpoint で全量検索し、残る callsite を共有 `sourceHost()` へ移行した。その後 production Astro build を再実行した。
- **教訓**: helper 抽出では定義と目立つ callsite だけで完了にしない。旧 symbol を全量検索し、Astro / template code は typecheck に加えて production build で runtime binding を検証する。

### LL-206: worktree 全量 scanner と一時 file を作る test を並列実行しない
- **事象**: `secrets:scan:worktree` と全 unit test を並列実行すると、test が作成直後に削除した `.apply-summary-cache-test-*` directory を scanner が列挙し、`could not open directory` warning が出た。test 完了後に scanner を単独再実行すると warning は消えた。
- **根本原因**: scanner と test は build artifact を共有しないため独立とみなしたが、scanner は worktree 全体、test は worktree 配下の一時 path を同時に操作しており、列挙と削除の race があった。
- **対策**: worktree secret scan は一時 file を作る test と逐次実行し、warning が出た場合は test 終了後に単独再実行して clean な PASS を確認する。
- **教訓**: command の依存性は主要 output directory だけで判断しない。worktree 全量 scanner、watcher、backup は、worktree 内に一時 path を作る test/migration と同じ filesystem scope を共有する。

### LL-215: contract の許可拡張子を増やしたら negative fixture も未対応拡張子へ更新する
- **事象**: publisher contract の fingerprint 対象へ `.mjs` を追加した後も、fail-closed test は `.mjs` を「未対応拡張子」の fixture として使い続け、全体テストで失敗した。
- **根本原因**: production allowlist と negative fixture が同じ拡張子集合に依存しているのに、allowlist 変更時の更新対象として test fixture を確認していなかった。
- **対策**: negative fixture を実際に未対応の `.txt` へ変更し、`.mjs` / `.yml` は fingerprint 対象として保持した。
- **教訓**: allowlist を拡張するときは positive coverage だけでなく、fail-closed test が依然として allowlist 外の値を使っているか確認する。許可対象そのものを negative fixture に残さない。

### LL-221: 複数状態を検証するE2Eは先頭記事でなく必要状態のカードを選ぶ
- **事象**: 最新data migration後、記事詳細のauthorityとTL;DR source linkを同時に検証するE2Eが、先頭Timeline cardのpending-summary記事を開いて`.ed-tldr-source`不在で失敗した。pending detail自体は正常だった。
- **根本原因**: trust metadataの検証対象を`first()`で選び、TL;DR source linkが存在するsummarized状態をlocatorで限定していなかった。feed順が変わると、テストが必要とする状態と選択記事の状態がずれた。
- **対策**: HomeのTimeline cardを`.summary .s-text`の有無で絞り、そのcard内のdetail linkだけを開く。pending状態のテストは既存のstate-specific testへ分離したまま維持する。
- **教訓**: feed駆動UIでstate-specific要素を検証する場合、必要状態を持つcontainerをlocatorで選んでから遷移する。先頭記事や固定順位を、summary、body、fallbackなどの状態保証として使わない。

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

### LL-238: 検証コマンドは repository の runner と専用検索 tool を使う
- **事象**: `tests/data-schema.test.ts` を `node --test` で起動して Vitest runner の初期化エラーを起こし、複数の正規表現を埋め込んだ shell command も quote mismatch で構文エラーになった。別のfresh worktreeでは`npm exec vitest`がrepositoryの`pretest`を迂回し、`web/node_modules`未復元のままWeb tsconfigを解決できず停止した。いずれも製品コードの失敗ではなかった。
- **根本原因**: test file が使う runner と repository の既存実行経路を確認せず、専用の code search tool で分けて実行できる検索まで quote の多い shell command にまとめた。さらにpackage scriptへ組み込まれた依存復元などの前処理を、binary直接起動でも実行されると仮定した。
- **対策**: data schema は `npm test -- tests/data-schema.test.ts`などrepository script経由で再実行し、code search は `rg` tool、publisher fingerprint は CLI が実装している `npm run publisher:contract -- --dry-run` で検証する。未実装の `--check` を推測で使わず、fresh worktreeでdirect runnerが必要な場合は先に対応するpre-scriptを明示実行する。
- **教訓**: 検証失敗は最初に実装失敗と launcher/shell 失敗を分ける。test framework は repository の script または対応 runnerを使い、検索は専用 tool へ分離して shell quoting を検証リスクにしない。`pretest`やbuild wrapperのようなrepository固有の前処理がある場合、binary直接起動を同等経路として扱わない。

### LL-252: browser mock は route だけでなく HTTP method contract も固定する
- **事象**: identity `POST` と desired-state `PUT` を別 endpoint contractとして設計していたが、Playwright route mock は URL だけに一致し、client が誤った method を送っても成功 response を返せた。
- **根本原因**: mock response の形だけを server contract に合わせ、request method を end-to-end assertion に含めていなかった。API unit test が正しくても browser client の wiring drift は検出できなかった。
- **対策**: shared identity mock は全 request が `POST`、mutation mock は全 request が `PUT` であることを route handler 冒頭で fail-closed に検証する。
- **教訓**: browser E2E の API mock は URL、method、request envelope、response envelopeを実 handler と同じ contract で固定する。client-only mock の成功を end-to-end wiring の証拠にしない。

### LL-263: 閉じたdisclosureの検証値を`innerText`で先取りしない
- **事象**: Top-3 source disclosureの回帰テストが、閉じた`<details>`内のfull-labelを`innerText()`で先に取得して空文字になり、開いた後の実全文との比較に失敗した。
- **根本原因**: `innerText()`は描画状態に依存し、閉じたdisclosureの非表示contentからrendered textを返さない。DOMに文字列が存在することと、現在renderされている文字列を同じAPIで検証していた。
- **対策**: disclosureを開く前の期待値は常時DOMにある省略labelの`textContent()`から取得し、open後はpanelの可視性とfull-labelの`toHaveText()`を別々に検証する。
- **教訓**: hidden、closed、inactiveなUI stateの内容を期待値として読む場合はDOM contentとrendered textを区別する。非表示状態の値は`textContent()`、表示後の利用者向け検証は`toBeVisible()`と`innerText`/`toHaveText()`を使い分ける。

### LL-267: generated corpus依存のUI状態は存在を前提にしない
- **事象**: E2Eがpending summary、日本語title fallback、Top Nカテゴリ内の`Research + arXiv`を現在の生成dataに必ず含むと仮定した。Publisherが全件を正常補完した場合やカテゴリ分布が変わった場合、正当な対象0件で失敗した。
- **根本原因**: deterministicな表示contractと、時刻ごとに変わるgenerated corpusの状態分布・ranking sliceを同じbrowser testで必須化していた。品質改善や新着分布によってoptional stateが消える正常系を考慮していなかった。
- **対策**: browser testは対象状態を持つcardやranking rowをselectorで選び、0件ならfully enriched corpusまたはTop N圏外をvalidとするcount guardを置く。存在する場合だけhrefやcopyを検証し、fallback/ranking helper自体の挙動は生成dataに依存しないfixture/unit testで固定する。
- **教訓**: data-driven UIのoptional stateは「存在する場合の表示」と「存在しない正常状態」を分けて検証する。実corpusに特定fallbackや特定カテゴリがTop Nにあることを回帰条件にせず、deterministic logicはfixture/unit、現在のstate distributionはschema/quality telemetryで検証する。

### LL-269: DOMRectの検証用projectionはassertする全fieldを保持する
- **事象**: Top-3 disclosureの実targetは`44px`だったが、E2Eの`visibleRect()`が`DOMRect.height`を返却objectへ含めず、`sourceHeight`を常に`0`として失敗した。
- **根本原因**: visibility判定ではheightを読んでいたため測定済みだと誤認し、返却projectionからheightだけが欠落していることを見落とした。
- **対策**: geometry projectionへwidthとheightの両方を保持し、同じobjectから操作target寸法と兄弟要素の交差を検証する。
- **教訓**: browser測定helperで`DOMRect`をplain objectへ変換するときは、後段assertが参照するfieldを明示的に列挙する。`undefined ?? 0`は測定漏れを実寸0と偽装するため、必要fieldのprojectionと型を同じ変更で確認する。

### LL-277: Playwright の text assertion は locator 件数と表示単位を実 DOM contract に合わせる
- **事象**: Home の freshness 回帰が `article.featured, .top-rank` の2要素へ単一要素用 `toContainText()` を使って strict mode で失敗した。検索回帰は、実装が `.search-hit-excerpt` を描画しているのに未実装の `.search-hit-summary` を探し、外側要素へ切り替えると非表示の JA/EN badge text まで `textContent` に混ざった。
- **根本原因**: collection locator と単一 element assertion の契約を区別せず、実 DOM の class と text node 境界を確認しないままテスト専用 selector を仮定していた。visual snapshot では要約が正しく表示されていても、outer container の `textContent` は hidden language variant を含む。
- **対策**: Featured と Top-3 を別 locator で検証し、検索要約本文の span に安定した `.search-hit-summary` class を付けて fallback badge と本文を分離した。E2E はその本文 span を直接検証し、raw excerpt の不在と言語切替後の内容を固定する。PageHero、Status、検索 title のように同じ container 内へ本文、補助 label、fallback badge がある場合は、`.page-count > .i18n-en` や `.search-hit-title > span[lang="en"]` のように意味単位の direct child を選ぶ。
- **教訓**: Playwright の locator は「何件に一致するか」と「どの text node を意味単位として読むか」を先に決める。複数 surface の同じ不在条件は個別 assertion または件数対応 API を使い、i18n badge を含む container 全体ではなく安定した semantic child を対象にする。bilingual DOM の descendant selector は非表示の別言語、legend、badge まで拾うため、意味単位を所有する親から direct child で限定する。失敗時は screenshot だけでなく accessibility snapshot と実 DOM class を確認し、製品回帰と test selector drift を分ける。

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

### LL-294: fallback E2E は production helper と canonical label を使う
- **事象**: summary fallback の E2E が raw field の非空判定を独自実装したため、production helper が認識する片言語 fallback を選べず早期終了した。badge も旧 `ORIGINAL` label を期待し、現行 component と不一致だった。
- **根本原因**: fixture 選択の品質判定と表示 label を test 側へ複製し、`summaryForLangWithFallback()` と `LanguageFallbackBadge` の契約変更へ追従していなかった。
- **対策**: E2E の対象 entry は production の `summaryForLangWithFallback()` で選び、summary badge は component の `AI 要約 EN` / `Japanese AI summary`、title badge は `原題 EN` / `Japanese title` 契約へ同期した。fallback がない fully bilingual corpus は引き続き valid state とする。
- **教訓**: data-driven fallback test は raw field の近似判定を作らない。fixture selection、visible provenance、component label を production helper と同じ contract から検証し、実 corpus に対象があるのに test が skip する状態を防ぐ。

### LL-301: lane 分離の集計テストは実 corpus の当日分布に依存させない
- **事象**: Home KPI と `/metrics.json` の一致 E2E は、当日の arXiv 件数が 0 だと all-lane 集計を Timeline-only に退行させても通過できた。
- **根本原因**: 2 surface の結果一致だけを検証し、異なる lane を同じ日に持つ deterministic fixture で母集団そのものを固定していなかった。
- **対策**: 同日に Timeline と arXiv、前日に Timeline を持つ fixture を追加し、活動件数は全レーン 2 件、decision board は Timeline 1 件になることを純粋 helper で検証した。
- **教訓**: 複数 consumer の一致は同じ誤実装でも成立する。母集団の分離を守るテストは、各集合の件数が必ず異なる fixture を用いて期待値を独立に固定する。

### LL-305: 複数状態の E2E は二値の else へ潰さない
- **事象**: AI 要約の生成状態は `bilingual`、`ja-only`、`en-only` の3値を持つのに、記事詳細 E2E は `bilingual` 以外をすべて `ja-only` の文言で検証していた。正当な `en-only` entry では英語要約が利用可能なのに「英語要約は準備中」を期待していた。
- **根本原因**: UI が3状態へ拡張された後も test の条件分岐を二値のまま残し、enum の全値を明示的に扱わなかった。
- **対策**: E2E を3分岐にし、JA/EN の両表示で各 generation scope の固有文言を検証した。片言語 fallback 専用 test も production helper を使う既存契約として維持した。
- **教訓**: state attribute が enum を持つ UI では、正規表現で全値を許可するだけでなく、その後の assertion も全値を明示分岐する。新しい state を追加したら表示 copy、fallback、E2E の exhaustive handling を同時に更新する。

### LL-334: DOMRect同士の相対寸法は微小なsubpixel誤差を許容する
- **事象**: mobile Featuredのmedia railがcard高との差2px以内であることを検証するE2Eが、`card=180.2031555px`、`rail=178.203125px`となり、差が`2.0000305px`だったため初回とretryなし再実行で失敗した。画面上の差は設計許容値と同じ2pxで、横overflowや本文幅の回帰は無かった。
- **根本原因**: browserの`DOMRect`はlayout unitから浮動小数点へ変換され、親子要素でも末尾の丸めが一致しない。raw値を`rail >= card - 2`で比較すると、物理的には2px差でも数万分の1pxだけ境界を超えてfalse negativeになる。
- **対策**: 親子の高さ差を直接計算し、設計許容値2pxに`0.01px`のsubpixel epsilonだけを加えて検証する。touch targetなど物理的な下限はLL-255の安全余白を維持し、製品寸法の閾値自体は緩めない。
- **教訓**: 関連要素の相対geometryはraw `DOMRect`の完全な境界一致を要求せず、描画丸めより十分小さい明示epsilonを使う。一方、操作寸法やoverflowの実要件はepsilonで救済せず、CSS側に安全余白を持たせる。

### LL-341: async検索のcontainer表示を結果準備完了とみなさない
- **事象**: `/search?q=Copilot`のE2Eで結果containerがvisibleになった直後にhitを取得すると、内部は`Searching for Copilot...`のままで0件となり、slash有無の結果比較が失敗した。
- **根本原因**: overlayと結果containerの表示をPagefindの非同期検索完了と同一視し、結果itemの出現を待っていなかった。
- **対策**: query復元、guide非表示、container表示を確認した後、`.search-hit`が1件以上になるまで待ってから両routeのhrefを比較するようにした。
- **教訓**: async UIのE2Eは外枠の可視性ではなく、利用者が判断するready stateを待つ。loading copy、result item、empty stateのいずれで完了を表すかをcomponent contractに合わせる。

### LL-349: E2Eの数値contractはtemplate由来の前後空白を意味差として扱わない
- **事象**: Publisherが新しい共有生成枠telemetryを記録したsnapshotで、Statusの値は`35/35`と正しく表示されたが、E2Eは`strong`のtextを前後空白なしの`^\d+/\d+$`へ固定していたため`" 35/35 "`を拒否した。通常のlocal snapshotはtelemetry未記録branchだったため、この分岐を通らなかった。
- **根本原因**: HTML templateの改行・indent由来空白と、利用者が読む数値ratioの意味を同一視した。生成dataにより初めて現れるoptional branchをcurrent corpusだけのlocal E2Eで完全に覆えると仮定していた。
- **対策**: ratioの形式と全体一致は維持しつつ、前後のHTML空白だけを`\s*`で許容する。Publisher生成snapshotのrecorded branchで同じE2Eを通し、未記録branchの`Not recorded`契約も維持する。
- **教訓**: E2Eでtextの意味を検証するときは、内部空白や数値形式は厳密に守り、template formattingだけが作る前後空白を製品回帰にしない。optional telemetryは未記録と記録済みの両状態を別contractとして扱い、Publisher生成後の実snapshotでも検証する。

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

### LL-363: PlaywrightのboundingBoxはDOMRectと同じpropertyを持たない
- **事象**: tablet Search overlayのE2Eで`locator.boundingBox()`の返値へ`left` / `right`を参照し、実UIは表示・focus済みなのに`undefined`を数値比較してtestが停止した。
- **根本原因**: browser内の`getBoundingClientRect()`が返す`left` / `right`と、Playwrightの`boundingBox()`が返す`x` / `y` / `width` / `height`を同じshapeとして扱った。
- **対策**: 左端は`box.x`、右端は`box.x + box.width`で検証し、tablet Search overlayのviewport内配置、inputとclose buttonの44px操作寸法を同じE2Eへ固定した。
- **教訓**: browser evaluation内のDOMRectとPlaywright APIのBoundingBoxを混同しない。geometry helperは返却shapeを明示し、存在しないpropertyをoptional defaultや型assertionで0へ偽装せず、x/y/width/heightから必要な端点を導出する。

### LL-365: localized表示文字列をE2Eの数値source of truthにしない
- **事象**: Statusの掲載数を`掲載 6件 / 6 live entries`へ明確化した後、E2Eが`innerText`を`Number()`へ渡して`NaN`になった。後段の`count > 0`が常にfalseとなり、長期非掲載rowの意味検証が実質的に無効化された。時刻selectorも最初の入れ子spanを拾っていた。
- **根本原因**: 読者向けの多言語copyと、テストが必要とする数値・状態を同じDOM textから復元しようとした。
- **対策**: rowへ`data-live-entry-count`、時刻へ`.source-latest-age`を付け、E2Eはmachine-readable値と専用semantic nodeを参照する。
- **教訓**: localization、単位、badgeを含む表示文字列は機械判定の入力にしない。数値、enum、timestampは`data-*`、`datetime`、専用classなど安定したcontractで公開し、E2Eのfilter条件が`NaN`や空文字で静かに無効化されないことを確認する。

### LL-387: 同一previewへ複数Playwright workerを当てると高負荷環境で無関係testが同時timeoutする
- **事象**: full Playwrightを2 workerで実行すると、Publisher E2Eと全UI smokeが同じpreviewへ並行アクセスし、Home、Status、検索、responsive geometryなど無関係なtestがrunごとに異なる位置でtimeoutした。対象testは1 workerのretryなし実行で成功し、製品assertionの共通failureは確認されなかった。
- **根本原因**: `fullyParallel: false`でもspec fileはworker間で並列実行され、静的HTMLが大きいHomeやArchiveのload、Pagefind hydration、複数viewport計測が同一previewとhost resourceを同時に消費していた。host loadが高い環境では、test間の競合が製品状態の失敗に見えた。
- **対策**: full Playwrightを`workers: 1`、Vitestを`maxWorkers: 1`へ固定し、browser suiteとsubprocess系unit testのpeak負荷を抑える。timeout、retry、geometry閾値は緩めず、responsive matrixは1 navigation後のviewport変更、複数routeの静的contractはbrowser内fetchへ集約してI/O自体も削減する。pre-pushは生成Home・記事詳細・metrics・Archive・404のPublisher E2Eを実行し、warm/cold・exact tag・navを含む全PlaywrightはPR CIのclean runnerで必須とする。
- **教訓**: 1つのpreviewを共有するbrowser suiteでは、spec file並列が常に高速化になるとは限らない。大きな静的page、検索index、viewport行列を含む場合はpeak resourceと失敗位置を実測し、無関係testのtimeoutが移動するならworker数を下げて実行を決定論的にする。受入閾値やtimeoutを緩める前に、同一artifactへの同時負荷を除く。local pre-pushとPR CIの責務を分ける場合もE2E自体をskipせず、変更で壊し得るcritical surfaceをlocal gateへ残す。

### LL-391: 複数worktreeのPlaywright previewは固定portを共有しない
- **事象**: Publisher E2Eとcommit後のpre-push E2Eが300秒のwebServer timeoutで停止した。`4322`は別worktreeのAstro previewが約3時間保持し、HTTP 404を返していた。今回のPlaywrightが起動したpreviewは空いている`4323`へ自動退避したため、Playwrightは設定済み`4322`のready stateを待ち続けた。
- **根本原因**: `reuseExistingServer: true`と固定portを複数worktreeで共有し、portを保持するprocessのrepository identityを確認せず別artifactを信頼していた。明示port overrideは手動実行には使えても、portを指定しないpre-pushでは固定`4322`へ戻るため恒久対策にならなかった。さらにstatic Homeのviewport行列が幅ごとに`page.goto()`を繰り返し、server負荷時にtest budgetを消費していた。
- **対策**: absolute worktree pathのSHA-256から12000-31999のpreview portを決定し、`PLAYWRIGHT_PORT`の明示overrideもfail-closedで検証する。Playwrightは`reuseExistingServer: false`として自分が起動したserverだけを使い、server command、baseURL、readiness URLを同じportへ接続する。別worktreeのprocessは停止しない。同一static routeのresponsive matrixは1回のnavigation後にviewport変更と2 frameのreflow待機で測る。
- **教訓**: 複数worktreeでbrowser testを並行するrepositoryでは、固定portとexisting-server再利用をartifact ownershipの証拠にしない。手動overrideだけでなく通常E2Eとpre-pushの既定経路もworktree固有にし、port、server process、workspace、dist snapshotを同じtest contractへ接続する。static responsive testはroute変更がない限り再navigationせず、focused retryなし実行でserver層とassertion層を分離する。

### LL-395: Pagefindのfacet件数はlive indexだけでなくindexed detail corpus全体で数える
- **事象**: singleton tag recovery E2Eがlive indexでは1件の`acquisition`を選んだが、Pagefindはwarm archive detailもindexするため、case variantのexact tag検索では複数の過去記事が返り別記事が先頭になった。
- **根本原因**: testのsingleton母集団を`data/index.json`だけから作り、実検索indexの母集団であるlistable live entryとwarm archive detail routeを一致させていなかった。検索filter自体は正しくcase-normalizeされていた。
- **対策**: E2Eのtag countをlive indexと全月warm archiveのID dedupe集合から算出し、実際にPagefind上でsingletonなtagだけをcase-variant回帰へ使う。
- **教訓**: 検索やfacetのE2E fixtureは表示中のlive集合ではなく、検索engineが実際にindexするroute corpusから選ぶ。static route、archive retention、検索metadataの母集団が異なる場合は同じ正規化とdedupeをtest側にも共有する。

### LL-408: 一時git repoへspawnするtestは親processのGIT_DIR等を明示的にcleanしないと、git hook内実行時にだけ落ちる
- **事象**: `worker/`差分判定のfail-closed修正を検証するintegration testが、`npx vitest run`単体実行や繰り返し再実行 (8回超) では毎回PASSしたが、実際の`git push`実行 (pre-pushフックが`npm test`を呼ぶ経路) の中でだけ1回failした。失敗内容は「genuineなworker/差分があるrangeなのに『差分なし』と判定された」という、テストの主張と正反対の結果だった。
- **根本原因**: git hook (pre-push/pre-commit等) はその子processへ`GIT_DIR`等のgit-repository-pinning環境変数を設定する場合があり、test内で`spawnSync("git", ...)`する際に`env`を明示cleanせず`process.env`をそのまま継承すると、その`GIT_DIR`が意図した一時repoではなく**外側の実repoの`.git`**を指してしまう。結果、一時repo用に作ったcommit・rangeが実repoの`.git`へ誤って解決され、`git diff --quiet`が想定と異なる結果を返す。通常のterminalから`npx vitest run`する分には`GIT_DIR`は未設定なので再現せず、`git push`のpre-pushフック経由で`npm test`を実行したときにだけ発現する、環境依存の低頻度flakeに見えた。`GIT_DIR="$(pwd)/.git" npx vitest run ...`で環境変数を強制注入すると、同じ失敗が確実に再現した。
- **対策**: `spawnSync`で一時repoへgitコマンドを実行する全箇所 (repo初期化・commit・rev-parseのrun helper、bash snippetを実行するrunner) を、`GIT_`prefixの環境変数を全て削除した`env`で起動するよう統一した (`tests/protected-branch-guard.test.ts`が既に持っていた`cleanEnv()`と同じ考えを、prefix一致で汎用化した`cleanGitEnv()`として実装)。`GIT_DIR`/`GIT_WORK_TREE`/`GIT_INDEX_FILE`を明示的に注入して再現し、修正後は再現しないことを確認した。
- **教訓**: 一時git repoへ`spawnSync`でgitコマンドを実行するtestは、親processの環境をそのまま継承しない。特にgit hook自身やCIのgit操作から呼ばれるtest runでは`GIT_DIR`/`GIT_WORK_TREE`/`GIT_INDEX_FILE`等が設定され得るため、一時repoを対象にする全てのgit subprocess呼び出しでこれらを明示的に取り除く。通常のterminal実行だけでPASSを確認しても、hookから呼ばれる経路での再現性は別途確認しないと見逃す。同種のtest helperをrepository内に複数作る場合は既存の`cleanEnv()`を横展開し、独自に環境継承する新しいhelperを増やさない。

### LL-421: document-startのCLS probeはDocumentを監視し、geometryを最初のanimation frameで採取する
- **事象**: 広告同意promptのpre-paint回帰testで、`addInitScript()`直後に`document.documentElement`へMutationObserverを付けるとobserverが動かず、DOM挿入直後の`getBoundingClientRect()`はpromptが初回layoutへ参加していても高さ0を返した。
- **根本原因**: document-startでは`documentElement`が未確立の場合があり、DOM nodeの挿入通知時点はstyle/layoutが確定した最初のpaint機会より早い。DOMへ存在することと初回layout geometryが確定したことを同じ時点として扱っていた。
- **対策**: observerは常に存在する`Document`を監視し、対象nodeと操作要素が揃った後の最初の`requestAnimationFrame()`でcomputed displayとgeometryを採取する。CLSはdocument-startでPerformanceObserverを開始し、layoutが複数frame安定した後に`takeRecords()`を含めて評価する。
- **教訓**: first-paint UIの回帰testはDOM挿入、style/layout確定、paint後のshiftを別の観測点として扱う。document-startで未確立nodeへobserverを付けず、初回geometryはanimation frame、CLSはbuffered PerformanceObserverと安定frameで検証する。

### LL-428: Playwright testからJSON-backedなWeb data moduleを直接importしない
- **事象**: CategoriesのE2Eでcanonical `ARXIV_ENTRIES` / `RESEARCH_ENTRIES`を直接参照するため`web/src/lib/data.ts`をimportしたところ、Playwright runnerのNode ESM評価が`data/index.json needs an import attribute of type: json`でtest収集前に停止した。
- **根本原因**: VitestとAstro buildはJSON importを処理できる一方、Playwright設定下のNode ESM loaderはJSON-backed moduleを同じ変換経路で評価しない。production collectionの再利用をtest runnerのmodule互換性と同一視していた。
- **対策**: canonical collection利用はsource contractで固定し、browser E2EはSSRが出力した動的`data-entry-count`とreader-facing text、href、geometryを検証する。lane分離の集合契約はJSON非依存fixtureでproduction helperをunit testする。
- **教訓**: browser E2Eからbuild-time JSONをimportするmoduleを直接読み込まず、純粋なJSON非依存helper、source contract、生成DOMのmachine-readable属性へ責務を分ける。test収集時のloader failureと製品runtime failureを混同しない。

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

### LL-454: ローカル合成ジャーニーの経過時間をCI合否へ使わない
- **事象**: 5分判断ジャーニーの初版はdesktop/mobileの到達結果に加え、合計`elapsedMs <= 300000`を完了条件にしていた。独立運用レビューで、同じ製品状態でもCI runnerやhost負荷により壁時計時間が変わるため、回帰ではない速度差でgateが失敗すると指摘された。
- **根本原因**: 利用者の「5分以内に判断できる」という製品目標と、ローカルPlaywright runのwall-clockを同一の測定値として扱った。合成browserの経過時間は比較用の参考値にはなるが、実利用者のfield dataでも決定論的な複雑度でもない。
- **対策**: 経過msは`timingAssessment:"informational-only"`として現行runのmachine-readable outputへ残し、合否判定から完全に除外した。履歴baseline、過去run比較、delta警告・失敗は実装しない。各stepは必要状態への到達、viewport別のclick/fill上限、期待document navigation列との完全一致、unexpected runtime error不在、completion時のviewport/scroll、正確な404・検索回復経路だけでfail-closedに判定する。operation timeoutは性能基準ではなく、hangをboundedに停止してbrowser contextをcleanupする安全機構として別testで固定する。
- **教訓**: synthetic journeyの速度値をfield performanceやUX成功率として扱わない。CIの合否はrunner速度に左右されない到達性、操作数、navigation identity、状態遷移、回復経路へ分解し、wall-clockは現行runの一時的な診断情報に限定する。履歴へ保存してbaseline化、過去値と比較、deltaを警告・失敗へ変換しない。hang防止deadlineとperformance thresholdも同じ数値契約へ混ぜない。

### LL-464: browser journeyの検索queryへ可視provenance badgeを混ぜない
- **事象**: current dataの先頭Timeline記事が別言語title fallbackかつpackage versionだけの原題だったため、decision journeyがlink全体の`innerText()`から`原題 EN langchain-openai==1.5.0`をqueryにした。badge除去後の`langchain-openai==1.5.0`もPagefindのexact候補にならず、desktop/mobileの後続3stepを実行できなかった。通常の検索・RSS・UI E2E 167件は成功していた。
- **根本原因**: 複合linkの可視textを記事titleそのものと同一視し、`LanguageFallbackBadge`とexternal-link hintをtest queryへ含めていた。さらに最初のcardを無条件に選び、package/version identifierのような全文検索に向かないtitleを候補から除外していなかった。accessible/readableなprovenance copyはUIとして正しいが、検索対象のresource titleとexact search fixtureは別の意味単位である。
- **対策**: journeyはactive languageのtitle spanをcloneし、既知のprovenance badgeとexternal-link hintだけを除去する。そのうえで先頭12件をboundedに走査し、十分な日本語本文または複数wordを持ち、`=`等のidentifier構文を含まないreader-facing titleだけをexact queryへ使う。候補が無いcorpusは既存のtruthful zero-result回復を検証する。coldなPagefind hydrateもstep全体の20秒deadline内で完了できるよう、exact result待機を8秒にboundした。実current dataでdesktop/mobile全5stepをretryなしで完了させる。
- **教訓**: 複合linkの`innerText()`やDOM先頭をそのままsearch query/identityへ使わない。badge、状態、new-tab hintを含むvisible labelと検索対象titleを分け、候補集合から検索fixtureとして安定したresourceを明示的に選ぶ。条件付きcorpusではbounded scanとzero-result fallbackの両方をcontractにする。

### LL-472: 古いsnapshotの7日chartが全0件でも、表示とstatsの一致が正しければ成功である
- **事象**: 現行checkoutの`data/index.json`が約8日前のgeneratedAtで、新たな収集が無いまま時刻が進んだためHomeの7日chartが全0件となり、full browser testの固定`sum>0`が失敗した。`data-schema.test.ts`の36時間鮮度gateも同じ理由で失敗した。
- **根本原因**: chartの目的は実際の`stats.byDay`をその日付で表示することなのに、E2Eが「直近7日の収集は常に1件以上」を必須化していた。固定のローカル生成snapshotは時間経過で正当に当日窓から外れる。
- **対策**: E2Eは全barの表示値と`stats.byDay`の同一日付を厳密比較したまま、記録側の窓に非0がある場合だけ「画面にも非0がある」を検証する。最新dataを仮装せず、ローカルの一時的な鮮度gateに限り`ALLOW_STALE_DATA=1`で全unitを検証し、本番へはそのままcommitしない。
- **教訓**: generated artifactを使用するUIのE2Eは時間が過ぎるだけで壊れる活動量下限を固定しない。表示値と保存された同日bucketの一致を主契約とし、productionの鮮度監視とローカルsnapshotの時間経過を別のgateにする。

### LL-478: Timelineのfilter済みcardはDOMに残るため共有E2Eで先頭nodeを操作しない
- **事象**: mainの最新生成dataで`main article.card`の最初の1件がカテゴリfilterにより`display:none`となり、共有button自体はhydration済みでも7件の共有E2Eの複数操作がhidden要素を選んで失敗した。直後の可視cardでは同じbuttonが45pxで操作可能だった。
- **根本原因**: category filterはcardをDOMから削除しない。`locator("main article.card").first()`を「最初に見えている記事」と誤認し、buttonの実表示や状態を区別せずclick対象にした。
- **対策**: markupの配線件数は全cardで検証したまま、操作・寸法・詳細遷移の対象は`article.card:visible`へ限定した。実main snapshotで7件の共有E2Eをretryなしで再実行した。
- **教訓**: filterやtabで非表示のfeed itemはDOMに残る。data駆動E2Eの操作対象はDOM先頭でなく利用者から到達可能な可視itemを選び、SSR配線の件数検査とは別に保持する。

### LL-480: 共有E2Eは可視先頭カードでなく共有先の種類を指定する
- **事象**: developのCIで手動コピーのEN検証だけが失敗した。先頭の可視Timelineカードは元記事URLを共有する外部記事で、実際のコピー内容は正しく外部URLのままだったが、テストはサイト内部記事向けの`?lang=en`を期待していた。新しいmainデータでは先頭が内部記事に変わり、同じテストが偶然通った。
- **根本原因**: `article.card:visible`は表示状態だけを保証し、`data-share-target`の`detail`/`source`を保証しない。`buildArticleSharePayload()`は内部detailだけに言語queryを付け、外部sourceのURLは変更しない契約である。
- **対策**: 失敗したCIのimmutable main snapshotで旧テストを再現し、手動コピーのJA→ENテストは可視の`data-detail-destination="internal"`かつ`data-share-target="detail"`を選ぶ。共有URLがcanonical siteのdetail routeでquery/hashを持たないことを先に検証し、ENでは`?lang=en`が付くことを固定する。外部sourceを変更しない既存unit gateは維持する。
- **教訓**: データ駆動のE2Eで「先頭の可視記事」を内部routeや共有payloadの代用にしない。操作対象は表示状態とdestination kindの両方で選び、URLの言語付与は内部detailと外部sourceで異なる契約として検証する。
- **更新 (2026-12-25)**: 内部detailの英語の共有URLは`?lang=en`から`/en/e/<id>/`に変わった。外部sourceのURLを変えないことと、対象の選び方は同じ。

### LL-497: Web unitの旧file mockは実shard globと独立にしないとfull suiteだけ失敗する
- **事象**: legacy modeでは通るWebのunit testが、4 shardを一時配置して全unitを実行した時に5件失敗した。indexを旧fixtureだけでmockしたtestは実shardと保存modeが一致せず、旧`bodies.json`だけをmockしたtestは実shardが優先され、想定した5件でなく現行1,156件を読んだ。
- **根本原因**: JSON importのmockは`import.meta.glob`が見つける別の実ファイルを隔離しない。片方のstorage modeしか持たない開発データで成功したことを、移行前後の全unitで成功する証拠として扱った。
- **対策**: synthetic indexを使うcollection testは本文reader自体をmockし、本文の品質・出典判定はstorage入力を受けるpure helperへ独立fixtureを渡す。実readerのmode、index marker、raw shard digestは別のschema/Publisher/Web build testで検証する。legacyと4 shardの双方で同じfull suiteを実行する。
- **教訓**: 保存形式の移行でfixtureを旧fileだけへ差し込むと、globや自動発見した新fileがmockをすり抜ける。生成dataの任意modeに依存しないunit fixtureを作り、productionのfail-closed guardをtest環境だけで無効化しない。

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
