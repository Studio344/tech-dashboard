# Lessons: Cloudflare Pages / Worker の deploy、build、incremental serving

> 索引と追記の手順は [README.md](README.md)。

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

### LL-013: pre-push の Worker deploy は明示 opt-in にする
- **事象**: `scripts/git-hooks/pre-push` が `main` push の `worker/` 差分を検知すると、既定で `wrangler deploy` を実行する状態だった。
- **根本原因**: ローカル hook はユーザーの認証状態・環境変数・作業端末に依存するため、品質ゲートと本番反映が同じ既定フローに混在していた。
- **対策**: `RUN_WORKER_DEPLOY=1` が明示された場合だけ Worker deploy を実行するように変更し、README / SPEC / 本ルールを同期した。
- **教訓**: push 前の品質ゲートは既定実行でよいが、本番 Worker 反映は明示 opt-in に分離する。

### LL-073: taxonomy 修正後に Worker を deploy しないと古い分類で再汚染される
- **事象**: main の data を復旧後、`/diag/run-batch` で Worker を手動実行すると `zed-releases` が再び `vscode` として publish され、Tech News / Research ノイズや stats bucket 不整合も再発した。
- **根本原因**: Cloudflare Pages は main push で更新されるが、Worker runtime は Git Integration の対象外。repo 上の `harness/registry.ts` / collector / stats 修正を main に入れても、Worker を deploy しない限り本番 cron は古い registry / publish logic のまま動く。
- **対策**: taxonomy / source filter / archive-stats logic に触れたら、data 修復 commit 後に明示承認を得て `worker/` を deploy する。deploy 前後で `/health` と `tests/data-schema.test.ts` を確認し、古い Worker が data を再汚染しないことを確認する。
- **教訓**: data artifact の修復だけでは publisher の再発を止められない。Worker-generated data が schema gate を破った場合は「data を直す」だけでなく「Worker runtime が最新か」を同じ incident の必須確認にする。

### LL-124: Pages preview URLはbranch名やdeployment IDから推測しない
- **事象**: PR #121の本番検証では誤ったper-deploy URLが`Deployment Not Found`を返し、PR #165ではfull branch名から組み立てたURLが404になった。一方、Cloudflare PagesのPRコメントが示すexact commit previewと、切り詰められたbranch previewはどちらもHTTP 200だった。
- **根本原因**: commit previewのhost prefixとCloudflare内部deployment UUIDを同一視し、branch previewのslugも元branch名から完全に再構成できると仮定した。Cloudflareはbranch slugを正規化・切り詰めるため、推測URLは正しいdeploymentが存在しても404になり得る。
- **対策**: Preview URLとBranch Preview URLはCloudflare PagesのPRコメントまたはdeployment APIが返した文字列を正本としてそのまま使う。productionはcustom domainとmain pages.dev aliasを確認する。HTMLマーカーを複数確認する場合はexact URLを1回だけ取得し、保存したresponseを繰り返し検査する。build成否はPages checkとdeployment stagesも別途確認する。
- **教訓**: deploymentの存在やcontent不在を、推測したURLの404から断定しない。PagesのURL identityはproviderが返したexact valueで検証し、HTTP status、deployment stage、HTML内容を別の証拠として扱う。

### LL-204: `npm exec --prefix` は Wrangler の config 探索 cwd を切り替えない
- **事象**: `npm --prefix worker exec wrangler deploy -- --dry-run` を実行すると、Worker config ではなく repository root で auto-config が動き、`Could not detect a directory containing static files` で失敗した。
- **根本原因**: `npm exec --prefix` は binary の解決先を Worker package に寄せても、Wrangler process の current working directory を `worker/` へ変更しなかった。debug log の `configFileType:none` と `Running autoconfig detection in .../tech-dashboard` で確認した。
- **対策**: `npm --prefix worker run deploy -- --dry-run` とし、package script を Worker package cwd で実行した。`worker/wrangler.toml` が読み込まれ、300.81 KiB bundle と全 binding を検証して exit 0 になった。
- **教訓**: config discovery が cwd 依存の CLI は `npm exec --prefix` を chdir の代用にしない。package script (`npm --prefix <dir> run ...`) または明示的な cwd で起動し、失敗時は tool log の config path / cwd を確認する。

### LL-220: deploy認証のHTML 521はcredential再発行前にprovider API障害を確認する
- **事象**: fingerprint-safe rolloutでsummary/body consumerをdeployしたところ、2本ともWranglerのOAuth refreshがHTMLのbot challenge pageを受け取り、HTTP 521でversion作成前に停止した。同時刻のCloudflare StatusはDashboardとAPIのdegraded performanceを公表していた。
- **根本原因**: local Wranglerのstored OAuth access tokenは期限切れだったが、更新に使うCloudflare API側も進行中の障害でrefresh requestを処理できなかった。project設定やWorker bundleの失敗ではなく、期限切れtokenとprovider API outageが同時に発生していた。
- **対策**: token値を表示せずverify endpointでstored tokenの失効を確認し、Cloudflare Status APIで未解決incidentとaffected API componentを確認した。障害中に新規API token発行やmanual secret差し替えへ切り替えず、公式復旧後に既存refresh tokenでWrangler認証を再試行する。deploy後はversion作成結果と各`/health`を確認してからrolloutを続ける。
- **教訓**: deploy auth errorがHTML、bot challenge、5xxを返した場合は、credential不備とprovider outageを分離して確認する。外部API障害中にblind retryや新規credential発行へ進まず、公式status、secretを出さないtoken verify、version未作成の3点を証拠に安全停止する。

### LL-222: staged rolloutは特定ログでなく旧writerのpublish不能を実測する
- **事象**: PR #135 merge後の旧harness cronでpublisher contract mismatchを確認する計画だったが、`wrangler tail`はrun開始直後に`outcome=exceededCpu`を返し、mismatchログを出さなかった。mainには新しいdata commitが作られず、旧health heartbeatも更新されなかった。
- **根本原因**: release gateを特定のmismatchログへ固定し、実際のdeployment versionがそのguardへ到達できることを事前確認していなかった。旧runtimeはmismatchを記録する前にCloudflare FreeのCPU上限で終了したため、期待したログと安全上の実態がずれた。
- **対策**: mismatchを確認済みとは報告せず、tailのterminal outcome、merge後data commit 0件、stale heartbeatの3点で旧writerがpublishしていないことを確認した。その後Free bridgeへ即時置換し、fetch-only deployment、`status=bridge`のhealth 4回連続200、Publisherのdata commitとdeferred effects flush成功まで検証した。
- **教訓**: staged rolloutの本質的な安全条件は「旧writerが新しいmainへpublishできないこと」であり、特定のログ文言ではない。原則として旧harnessのmarker mismatchを観測する。deployment provenanceやguard到達性を確認できずmismatchを観測できない場合に限り、その事実を明記し、bridge deploy前にterminal failure、merge後data commit不在、旧heartbeat非更新をすべて実測してfail-closedを実証する。いずれかを確認できなければ停止してユーザー判断を求める。

### LL-324: 高cardinalityの静的route削減はclean buildと決定論的な回収導線をセットにする
- **事象**: 3,099種類のtagを1件利用でも静的page化した結果、tag関連routeが約3,419件、`web/dist/t`が約236MBまで増えた。生成対象を減らした通常build後も、削除済みrouteのHTMLが既存`dist`へ残り、削減効果を正しく測れなかった。低頻度tagを一般検索へ送るだけでは、Pagefindの候補上限により対象記事を確実に回収できなかった。
- **根本原因**: 高cardinalityのfacet値と専用静的routeを1対1で対応させ、専用pageを持たない値の決定論的な検索契約を用意していなかった。Astro buildが旧出力を自動削除すると仮定し、stale artifactを含む件数と容量を計測していた。一般検索の近似順位と候補上限もexact tag intentの代替にしていた。
- **対策**: 2件以上の記事で使われる1,027 tagだけを静的page化し、低頻度tagは`q`と`tag`を持つ検索URLへ送る。記事detailへ反復可能なPagefind tag filter metadataを出し、明示tag intentではfilter-only検索を一般検索より優先してURL重複を除く。手入力開始時はtag intentを解除する。Web buildは最初に`dist`を削除し、clean buildで`web/dist/t`約115MB、全体約371MB、6,609 fileまで減ったことを確認した。
- **教訓**: tagやfacetの種類数が記事数に近づく場合、全値を静的route化しない。専用pageの閾値と、専用pageを持たない値から対象contentへ必ず戻れるexact retrievalを同じ情報設計として用意する。静的route削減の計測は生成先をcleanにしてから行い、一般検索の上位候補だけを決定論的な回収導線にしない。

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

### LL-348: 高cardinalityなAstro buildではroute単位logをCIへ流し続けない
- **事象**: 6,609 fileを生成するmain CIのWeb buildが、Astroの静的route logを約245KB出力した途中で停止した。再実行ではActionsの受信時刻が`22:26`なのにAstro内部時刻が`22:12`のroute行が現れ、14分以上log transportが進まないままstepがcancelされた。route logを完全silent化した次のrunも、今度はbuild開始から約10分間出力がなくcancelされた。typecheck、unit、同commitのlocal buildは成功していた。
- **根本原因**: build成果物の検証に不要なroute単位の詳細logを数千行流す経路と、長時間buildで全く出力しない経路の両極端を作っていた。前者はlog I/O、後者はrunner/providerの無出力監視に弱い。GitHub側の最終cancel理由は明記されていないため、provider停止との比率は断定しない。
- **対策**: Astro本体は`--silent`でroute logを抑制し、Node wrapperが30秒ごとに1行だけASCII heartbeatを出す。終了code/signalをfail-closedで伝播し、Pagefindは従来どおりindex結果を出力する。production build、CI、pre-push、Playwright webServerは同じwrapperを共有し、config testでsilent spawn、heartbeat、timer cleanup、Pagefind継続を固定する。
- **教訓**: 高cardinalityな静的siteではbuildの成功判定に必要なsummaryと低頻度heartbeatだけをCIへ出し、routeごとの生成logも完全な無出力も避ける。timeoutを延長する前に、CPU、file数、log量、最終出力時刻を分けて測り、生成物と検索indexのcontractを維持したままI/Oをboundedにする。

### LL-374: 緊急Direct Uploadはbuild前後のorigin/main CASを必須にする
- **事象**: Pages Git Integrationがclone後にbuild log 0件のまま35分timeoutを繰り返したため、最新mainと思っていた`d02d72fb`を緊急Direct Uploadした。しかし待機中にPublisherが`0a1ca655`を生成し、Git Integration productionも成功していたため、手動uploadが新しいdata snapshotを約50分分巻き戻した。
- **根本原因**: 旧`deploy:legacy`は`npm run build`と`wrangler pages deploy`を直列実行するだけで、local branch、worktree、`origin/main`との一致を確認しなかった。build/upload中にautomated Publisherがmainを進めても、古いartifactをproductionへ置けた。
- **対策**: `deploy-pages-legacy.mjs`でcleanな`main`と`HEAD === origin/main`をbuild前、build後、upload後に確認する。build後にmainが進んだ場合はupload前に停止し、Wranglerへ検証済みcommit hashと`commit-dirty=false`を明示する。Unix系ではcommit messageもargvで渡す。WindowsはNode 22で`.cmd`の直接spawnが失敗するため、固定・検証済みtokenだけを`cmd.exe`へ渡し、自由文messageはshell境界へ渡さない。upload中のdriftも成功扱いせず即時に可視化する。
- **教訓**: emergency deployもrepository snapshotのCAS外に置かない。自動Publisherが動くrepositoryでは「数分前に最新だったlocal main」をdeploy根拠にせず、build直前とupload直前にremote refを再取得する。upload API自体にCASが無い場合はupload後もrefを確認し、driftを成功として報告しない。

### LL-385: 数千routeのAstro buildはserial prerenderと重複HTMLを実測してから並列度を上げる
- **事象**: 最新mainのproduction buildをAstroとPagefindへ分離して計測すると、Astroは3,734 HTML、416MBをserial生成して738.9秒、最大RSS 3.17GBを使用し、Pagefindは137.4秒、最大RSS 1.59GBだった。記事detailは2,361 route・244.2MB、tagは1,212 route・123.7MBで、両者がHTMLの大半を占めた。Cloudflare Pagesのclone後build log 0件timeoutはbuild command開始前のprovider stageであり、このlocal計測だけで同じ根本原因とは断定できない。
- **根本原因**: Astroの`build.concurrency`既定値1で数千の独立pageを直列render/writeし、低頻度tag pageと全pageへ繰り返す検索metadataが生成量を増やしていた。記事detail helperもrouteごとにlive entriesを繰り返しscanしていた。route削減だけの比較ではAstro wall timeが横ばいだったため、I/O待ちを含むserial prerenderが主なlocal bottleneckと確認できた。
- **対策**: tag full pageの閾値を2件から10件へ上げ、低頻度tagは既存のPagefind exact filterへ送る。従来公開済みの2-9件tag URLはAstro renderへ戻さず、build後に生成する小さなnoindex recovery HTMLで200と検索導線を維持する。検索metadataを共通client bundleへ移し、記事向けcategory/source/tag indexをmodule-level Mapへ集約した。Astroは公式の`build.concurrency: 2`でrender/writeを2並列化し、3回の比較buildでAstro生成を237秒、535秒、267秒で完了した。full HTMLは2,869件、324.6MBへ減り、Pagefindは94-150秒で完了した。build wrapperは30秒heartbeat、phase別process-tree CPU/RSS、route family、file数、出力容量を記録する。当時の3,200 HTML proxyは後にLL-455でprovider-aligned file/time budgetへ置換した。16GB GitHub runnerはLL-389の実測に基づきconcurrency 1へ制限する。
- **教訓**: static buildの停止をtimeout延長やrunner retryで隠さず、Astroと検索indexを分け、route family、HTML総量、wall、CPU、RSSを測る。`build.concurrency`はroute削減、共有index、serialization削減を先に行った後、single-thread CPUではなく独立pageのI/O待ちが大きい場合に小さい値から採用する。並列度を上げるとRSSも増えるためwall timeとpeak RSSを実行基盤ごとに複数回確認し、route budgetを生成器側でfail-closedにする。build wrapperを変更したら長時間buildの前に`node --check`を実行し、構文失敗を即時に検出する。

### LL-407: Worker deploy の edge propagation は immediate な /health 確認では判定できない
- **事象**: `tech-dashboard-harness` へ新 fingerprint (`sha256:32e93f...`) を deploy した直後、`wrangler deployments list` は当該 version を 100% と報告し、local dry-run bundle も新 fingerprint を含んでいたが、cache-busting query 付きの immediate `/health` 確認は依然として旧 fingerprint (`sha256:d5e68...`) を返し続けた。60 秒待って 5 回連続で確認したところ、すべて新 fingerprint に揃った。
- **根本原因**: Cloudflare の deployment API が 100% を報告した直後でも、release verifierからの`/health`は旧fingerprintを返し、60秒後には新fingerprintへ安定した。`/health`は`cache-control: no-store`を返し、unique queryでも再現したが、Cloudflare内部の正確な配信経路は観測できないため「全edge PoPの伝播状態」までは断定しない。このrepositoryにはrelease直後の観測差を扱う仕組みが無く、`scripts/check-production-health.mjs`の`validateBridge()` (毎時`worker-health.yml`が実行) と`scripts/run-publisher.ts`の`verifyBridgePublisherContract()` (毎時Publisher runのprecondition) はどちらもimmediateかつfail-closedな単発チェックのみだった。これは正しい設計 (R-027のrecurring checkはstale fingerprintを無期限に許容してはならない) だが、deploy直後に人間が同じsingle-shot確認を手動で行うと、短い観測差を「bundleが壊れている」と誤解しかねない。
- **対策**: `scripts/verify-worker-deploy.mjs` を新設し、`pollForFingerprint()` (fetch/sleep/clock を injectable にした pure helper) で bounded polling を実装した。既定は timeout 120s、interval 5s、requiredConsecutive 3 で、1 回の一致だけでは成功と判定しない (flapping 対策)。timeout 経過後も一致しなければ fail-closed で exit 1 にする (R-027 の意味論は維持)。各 attempt (fetch + body 読み取り) は `AbortController` と、残り予算だけを使う `setTimeoutImpl` (既定 `setTimeout`、test では injectable) への race で個別に bound し、attempt 開始前にも deadline を確認して残り予算を超えて sleep しないようにした (独立 review が「`timeoutMs` は attempt 完了後にしか確認されず、fetch/body 読み取りが hang すると無期限に block し得る」という gap を merge 前に検出し、修正した)。root `package.json` は critical path のため npm script alias は追加せず (追加すると fingerprint が drift する)、`node scripts/verify-worker-deploy.mjs` として直接起動する既存 script 群と同じ運用にした。`scripts/git-hooks/pre-push` の `RUN_WORKER_DEPLOY=1` 経路で `wrangler deploy` 成功後に非 blocking で実行するようにした (deploy 自体は既に成功しているため、propagation 待ちで無関係な push をブロックしない。`SKIP_WORKER_DEPLOY_VERIFY=1` で個別に skip 可能)。`check-production-health.mjs` と `verifyBridgePublisherContract()` は一切変更せず、両方とも immediate/fail-closed のまま維持することをコメントで明記した。
- **教訓**: 「deploy API が100%と報告した」と「release verifierの観測経路が新bundleへ安定収束した」は別の事実であり、後者はbounded pollingと連続成功条件を持つ専用ツールで確認する。ただし単一観測点の連続成功は全edge PoPの収束証明ではない。一方、無関係な原因 (自動化のscheduled precondition) を「propagation待ちだから」と安易にretry対象へ広げるとR-027のfail-closed契約が弱まるため、release時専用の確認とrecurringな自動チェックは明確に別のツール・別のsemanticsとして分離する。**「bounded polling」を名乗るhelperは、attempt間の経過時間だけでなく、各attemptが呼ぶI/O自体 (fetch、body読み取り) も明示的にboundしなければ、実際にはunboundedになり得る**。`await fetchImpl(...)`にtimeoutや`AbortSignal`を渡さないまま「timeoutMsでboundしている」と主張するコメントは、hangする実装やtest doubleに対して簡単に嘘になる。この種のgapはdeterministicな「fetchがresolveもrejectもしない」regression test (injectable timer/clockでreal waitなし) がないと検出しにくいため、bounded-retry helperには必ずそのようなテストを対にする。

### LL-420: Astro client scriptのgeneric arrowはstrict compilerでTSX tagと解釈され得る
- **事象**: Astro 6から7へのsecurity upgrade後、`Portal.astro`のclient scriptにあった`const withDeadline = <T>(...) =>`がRust compilerでHTML tag開始として解釈され、`Unexpected token`でproduction buildが停止した。root typecheckとunit testはこのtemplate compile errorを検出しなかった。
- **根本原因**: `.astro`内のclient scriptはTypeScriptを含められるが、単一generic parameterのarrow syntaxはJSX/HTMLと曖昧である。旧compilerが受理していた曖昧構文をAstro 7のstrict parserが拒否した。
- **対策**: TSXのdisambiguation syntaxである`<T,>`へ変更し、Web treeの`.astro`にあるgeneric arrowを全量検索した。production Astro buildとfull Playwrightを実行してruntime互換性まで確認した。
- **教訓**: Astro major upgradeではtypecheckだけで互換性を判断せずproduction buildを必須にする。`.astro`内のgeneric arrowは`<T,>`またはfunction declarationを使い、`<T>(...) =>`の曖昧構文を残さない。

### LL-459: generation identity、renderer shell、route objectを別のcontent identityにする
- **事象**: 初期shadow contractはgeneration revisionをrenderer shell digestと同一にした。shellはcode release間で不変なため、複数data commitが同じrevisionになりactivationできなかった。uploadも5MiB route objectをWorker内でbuffer/hashする実装になり、Freeの10ms CPU制約と矛盾した。
- **根本原因**: code asset identity、data generation identity、route content identityを1つのhashへ潰し、R2がstream upload時にSHA-256 checksumを検証できる契約を利用していなかった。
- **対策**: generationはexact source commitから独立に導出し、shellと各JA/EN routeは別content-addressed keyにした。route shardはvariant byte数を保持し、serve時のR2 object sizeを照合する。authenticated uploadは`Content-Length`を先にboundし、検証streamを同じbyte数のCloudflare `FixedLengthStream`へpipeしてからR2へ渡し、R2 SHA-256 checksumとread-back metadataで検証する。専用D1はexact source commit、coverage route family、budget、active/previous revisionを保存する。
- **教訓**: immutable deliveryではcode shell、data snapshot、object bytesのidentityを分離し、pointerだけをatomicに切り替える。Free Workerをbridgeに使う場合、大きなpayloadをJS memoryでhashせずstorage側のchecksum検証とstreamingを使い、quota計算に必要なbyte数はmanifestへ明示する。

### LL-461: R2へ渡す変換streamはContent-Length headerだけでは既知長にならない
- **事象**: 初回incremental shadow bootstrapは2,731 detail routeのJA/EN parity、data commit、36件のdeferred effects flushまで成功したが、最初のR2 shell uploadがHTTP 502となった。remote R2は0 object、D1 generationは0件・active/previousはnullのまま保たれた。
- **根本原因**: upload request自体は正しい`Content-Length`を持っていたが、`boundedPassthroughStream()`が返すgeneric `ReadableStream`を`R2Bucket.put()`へ渡した時点で既知長のruntime metadataが失われた。unit testのMemoryR2は任意streamをbufferして受理したため、Cloudflare production runtimeのknown-length制約を再現していなかった。
- **対策**: declared lengthとmax sizeを検証する既存streamを、同じ長さで構築したCloudflare `FixedLengthStream`へpipeし、R2にはそのreadable側を渡す。R2 checksum、content-addressed key、metadata read-back、5MiB上限は維持する。testは注入したfixed-length factoryのreadableがR2 fakeへ渡り、declared byte数と一致することを検証する。client errorもboundedなstructured response detailを保持する。
- **教訓**: HTTP requestに`Content-Length`があっても、そのbodyをgeneric transformへ通した後のstreamがstorage APIにとって既知長とは限らない。streaming uploadのproduction parityは「ReadableStreamを渡した」だけで証明せず、platform固有のlength metadataと実remote object creationを確認する。bootstrap失敗時はR2/D1の不変状態をread-backし、partial activationがないことを先に証明してから修正する。

### LL-463: R2 uploadのread-backはedge response headerではなく実bytesで検証する
- **事象**: FixedLengthStream修正後のincremental shadow bootstrapはshell objectのPUTとmetadata応答まで成功したが、直後のHEAD検証で`failed read-back verification`となった。remote R2から同objectを取得すると4,283 bytes、SHA-256はcontent-addressed keyと完全一致し、D1のactive/previous pointerはnullのまま保たれていた。
- **根本原因**: Publisher clientがread-back成功条件をHEAD responseの`etag`と`content-length`の完全一致へ固定していた。失敗logは各header値を記録していないためremoteでどちらが変化したかは断定できないが、実bytesが正しいにもかかわらずheader比較だけで拒否したfailure pathは特定できた。R2のdurable integrity proofとedge HTTP response headerを同一視していた。
- **対策**: PUT時のFixedLengthStream、R2 SHA-256 checksum、custom metadata、bounded size検証を維持し、read-backは同じ認証endpointからGETした実bytesの長さとSHA-256をclient側で再計算する。成功応答に`etag`/`content-length`が無くても通り、同長digest mismatchとlength mismatchはfail-closedになるdeterministic testを追加する。
- **教訓**: content-addressed storageのread-back検証をedgeが合成・正規化し得るHTTP headerだけへ依存させない。保存済みobjectの実bytesをboundedに読み戻してcontent identityを再計算し、headerは補助telemetryとして扱う。generic errorを追加する場合もstatus、期待/実byte数、期待/実digestを秘密値なしで出し、次のremote failureを同じ一文へ潰さない。

### LL-466: 数千objectのcontent-addressed uploadは一過性1件をbounded retryで吸収する
- **事象**: 60分wall-clockへ拡張したfull bootstrapは5,495件を検証し、5,400件のbounded progressまで到達したが、途中1件のR2 PUTだけがHTTP 502 `content_write_failed`を返し、45分後にactivationを行わずrun全体がfailureになった。D1 pointerは未変更で、成功済みobjectはimmutable R2へ残った。
- **根本原因**: content-addressed PUT/GETは冪等なのにclientは一過性の408/429/5xx、network error、read-back body errorを1回で永久失敗としていた。数千回の外部requestでは単発transientの累積確率を無視できず、1件のfailureが全objectの検証完了までrunを消費した後でactivationを止めた。
- **対策**: 各objectは60秒request timeoutを維持したまま、transient errorだけを最大3回、1秒/2秒backoffで再試行する。retry回数と対象keyをbounded logへ出し、4xx contract rejection、metadata不一致、digest/byte mismatchは再試行せずfail-closedにする。
- **教訓**: immutable/content-addressed writeの大規模fan-outでは、永続的なcontract failureと一過性transport/storage failureを分離する。冪等性が証明できる単位だけを小さい固定回数で再試行し、全job retryや無制限backoffへ広げない。成功済みobjectとactivation pointerを分離しておけば、失敗時もpartial cutoverせず安全に再実行できる。

### LL-493: bridge-last rolloutの事前gateへ新版Publisherの実処理結果を要求しない
- **事象**: 旧consumer drainの代替安全条件へ、新版cacheから本番sidecarへ6発言がgraftされたread-backをmain merge前の必須条件として置きかけた。
- **根本原因**: R-027のbridge-last順序では、旧bridgeが新版Publisherのfingerprintを拒否する。main mergeと別承認のbridge置換が終わる前は新版jobを処理できず、post-releaseの実結果をpre-mergeに要求すると達成不能な循環gateになる。1 runのbounded repair telemetryも全件進捗の証拠ではない。
- **対策**: PRE-MERGEはimmutable diff、旧binaryの新job echoを含むRED→GREEN、全chat ingressのコード上の拒否、既存sidecar6発言の保持、別途承認されたconsumerのpublic revision read-backに限定する。POST-MERGE/bridge置換後は実cacheと同じIDのsidecar反映・修復進捗・既存本文の不変を確認し、不能ならproduction完了宣言と追加反映を停止して承認済みrollbackを検討する。provider read-backが無ければ前段で旧drain代替を承認しない。
- **教訓**: staged rolloutのgateは各段階で実際に観測可能な事実だけを前提にする。code-safetyとproduction livenessを分け、後段でしか起きない副作用を前段の通過条件へ持ち込まない。bounded telemetryを全件の実証に読み替えない。

### LL-506: Pages Functionで静的HTMLを全文デコードすると、無料枠のCPU時間を超える
- **事象**: `/en/<path>`を作るFunctionは、元の静的HTMLを全文デコードして`<head>`を書き換え、全文をエンコードし直していた。8MBある`/en/archive/2026-07/`のCPU時間は、workerdで中央値30msだった。無料枠の上限は10msで、月別アーカイブ5か月分が上限前後かそれ以上になり、Error 1102になる恐れがあった。merge前のreviewで見つけた。
- **根本原因**: 言語で変わるのは`<head>` (最大33KB) だけなのに、処理量がページ全体の大きさに比例していた。単体テストとE2EはNodeで動き、CPU時間の上限が無いため、全件成功していた。
- **対策**: 先頭128KBの中で最後の`<body`を探し、そこまでをデコードして書き換え、残りはbyte列のまま渡す。同じページは約5msになり、built page 5,043件の応答は変更前と1バイトも変わらない。bodyを文字列へ戻す変更は、UTF-8でないbyteを混ぜた単体テストが失敗させる。
- **教訓**: Functionの処理量は、ページの大きさでなく、変える部分の大きさに比例させる。静的ページを加工するFunctionは、いちばん大きいページのCPU時間をworkerdで測り、無料枠の10msと比べる。Nodeで成功したことを、本番の上限に収まる証拠にしない。
