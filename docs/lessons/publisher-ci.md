# Lessons: Publisher、CI workflow、fingerprint

> 索引と追記の手順は [README.md](README.md)。

### LL-004: GitHub Actions は本リポジトリの billing で起動できない
- **事象**: deploy workflow を追加したが job が `recent account payments have failed or your spending limit needs to be increased` で起動失敗。
- **対策**: そもそも GitHub Actions に依存しない構成 (R-001) を採用。
- **教訓**: 「workflow file を作った」だけでは検証完了ではない。job が実際に成功した run まで確認するか、依存しない設計に変える。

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

### LL-027: CI success 後も stale Worker が invalid data を再投入する
- **事象**: `f800209` で `data/index.json` の summary/body 欠落を 0 件にして CI が success したが、その後の毎時 Worker run が `bodyJa` / `bodyEn` 欠落 entry を main に再投入し、CI failure が連続した。
- **根本原因**: CI は push 後に `tests/data-schema.test.ts` で検知していたが、production Worker の publish 前 gate には同じ summary/body 欠落防止が無かった。さらに Worker runtime は Git Integration では自動 deploy されないため、repo 上の修正と実行中 Worker が乖離し得る。
- **対策**: Worker publish 前に deterministic summary/body fallback を適用し、`health.summaryFallbacks` / `health.bodyFallbacks` を記録する。ローカル修復 script も cache 不在 entry を補完できるようにする。Worker 修正後は明示承認を得て deploy する。
- **教訓**: data artifact の CI gate は「検知」だけであり、automated publisher の再発防止にはならない。Worker / bot / cron が main に push する repo では、publisher 側にも同じ publish 前品質 gate を持たせる。

### LL-174: CI の頻発失敗は artifact 上限、Worker fan-out、browser wait を別々に制御する
- **事象**: 直近 workflow 履歴で CI と Worker Health の失敗が繰り返され、data artifact サイズ、Worker の invocation 負荷、Playwright の locator 待機がそれぞれ release を阻害していた。
- **根本原因**: `data/bodies.json` が本文を無期限保持し、collector は 1 run の source fan-out が大きく、E2E は複数 locator の `boundingBox()` を並列に待っていた。異なる budget を 1 つの「CI flake」として扱うと、局所 retry だけで再発する。
- **対策**: body retention を evergreen / importance 2-3 / 直近 30 日に限定して `bodies.json` を 1,432 件から 1,021 件、約 6.74 MB に縮小した。source rotation は 4 から 6 batch に分け、1 invocation の collection fan-out を抑えた。E2E の関連寸法計測は、表示待機後に 1 回の DOM evaluation で複数 `DOMRect` を取得する形へ変更した。
- **教訓**: CI / health failure は disk size、subrequest / CPU、browser implicit wait の budget ごとに測る。artifact は retention policy、Worker は bounded batch、E2E は explicit state wait と synchronous DOM snapshot で予防し、retry 回数を増やして隠さない。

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

### LL-205: publisher contract は start 時だけでなく commit の親 SHA でも再検証する
- **事象**: 独立 code review で、収集開始時の marker 検証後に main の runtime contract が更新されると、旧 runtime が新しい HEAD を親に stale data commit を作れる race が見つかった。publisher guard 初回導入でも、deploy 前に開始済みの guard 無し invocation が merge 後まで残る余地があった。
- **根本原因**: contract check が長い collection の開始時に 1 回だけで、`ghCommitFiles()` が実際に親として採用する `headSha` を検証していなかった。また Worker deploy が旧 invocation を即時停止すると仮定し、Cron Trigger の最大 duration 15 分を release choreography に含めていなかった。
- **対策**: `ghCommitFiles()` は ref 取得直後、tree 作成前に `worker/publisher-contract.json` を厳密な `headSha` で再読して fingerprint を検証する。初回導入は PR-head deploy 後に fail-closed を確認し、16 分待って旧 invocation を drain してから mergeする。covered directory に未知拡張子が入った場合も fingerprint updater は無言で除外せず fail-closed にした。
- **教訓**: 長時間 publisher の互換性 gate は start-of-run だけでは race を閉じない。生成物が commit / write する直前に、実際の compare-and-swap 対象 revision で契約を再検証する。新 guard の bootstrap では、guard を持たない旧 invocation の最大寿命も release 手順に含める。

### LL-209: Pagefind build の timeout は実測時間と job 全体の予算に余裕を持たせる
- **事象**: `npm run build:web` は成功したが、続く `npm run test:e2e` が test 実行前のwebServer起動待ちで180秒timeoutした。後のPR CIではunit/typecheck成功後、Pagefindを含むWeb buildがjob上限でcancelされE2Eがskipされた。2026-07-18にはbounded heartbeat導入後も、E2E jobが25分上限、別runnerではunit/Web build jobが25分上限へ到達した。どちらもlocalの全97 E2Eと別CI runの同一buildは成功し、assertion failureは出ていなかった。
- **根本原因**: data増加に比例するstatic buildと全E2Eに対し、Playwright webServerとCI job全体のtimeoutがcloud runnerの停止・速度変動へ十分な余裕を持っていなかった。heartbeatは無出力cancelを防ぐが、job全体のhard limitは延長しない。dependency install、browser install、static build、全E2Eの合計予算と、個々のbuild時間を分けて設計する必要がある。
- **対策**: Playwright webServer timeoutを300秒、CIのunit + typecheck + web build jobとE2E jobをともに45分へ広げ、buildとE2EはLL-047のとおり逐次実行する。`tests/worker-config.test.ts`で両jobの45分以上を固定する。E2E failureはtest assertion、preview起動timeout、job全体のtimeout、runner cancelを分け、build logのphase別所要時間で切り分ける。
- **教訓**: static page と検索 index が data 件数に比例して増えるサイトでは、E2E webServer と CI job 全体の timeout を固定の小さい値にしない。通常 build と前処理の実測値に十分な余裕を持たせ、timeout 延長で assertion failure を隠さない。

### LL-211: contract 一致だけでは publisher の data snapshot race を閉じない
- **事象**: 独立 code review で、`runHarness()` が branch 名の raw URL から古い index / bodies / archive / stats を読んだ後、`ghCommitFiles()` が同じ contract を持つ新しい main HEAD を親に採用し、古い data snapshot を巻き戻せる race が見つかった。
- **根本原因**: publisher contract は runtime 互換性を保証するが、同じ runtime が作る連続 data commit の revision identity は保証しない。branch CDN read と commit parent 取得が別時点だったため、contract 再検証が通っても baseline と parent が同じ repository snapshot とは限らなかった。
- **対策**: run 開始時に main HEAD SHA を取得し、contract と全 baseline artifact をその immutable SHA から読む。`ghCommitFiles()` は current ref が captured SHA と完全一致しない場合、tree 作成前に fail-closed にし、commit parent も captured SHA へ固定する。raw SHA read と parent drift 拒否を regression test に追加した。
- **教訓**: 長時間 publisher は schema/runtime compatibility と data revision concurrency を別の gate で守る。contract fingerprint だけで満足せず、read snapshot と write parent を同じ revision に固定し、compare-and-swap で ref drift を拒否する。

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

### LL-336: GitHub-hosted runnerのshutdown signalをE2E assertion失敗と同一視しない
- **事象**: PR CIのE2E jobがPlaywrightのtest名やassertion failureを1件も出さず、開始約3分24秒後にexit code 143で終了した。job終端には`The runner has received a shutdown signal`が記録され、同じcommitのlocal pre-pushでは96件すべてがretryなしで成功していた。
- **根本原因**: GitHub-hosted runner serviceがshutdown signalを受け、Playwrightのstatic build中にprocessをSIGTERMで停止した。check summaryの`E2E tests failure`とexit codeだけでは、製品testの失敗とrunner infrastructureの終了を区別できなかった。
- **対策**: `gh run view <run> --job <job> --log-failed`だけで原因が不足する場合は、Actions logs archiveの該当job終端を確認し、assertion、webServer timeout、job timeout、runner shutdownを分ける。runner shutdownが明記され、同一SHAの製品gateが成功している場合だけfailed jobを再実行し、test assertion failureでは先に実装修正を行う。
- **教訓**: CIの赤状態を製品回帰と推測しない。process exit code、test runner出力、job終端messageを合わせて発生layerを確定し、原因を特定した再実行と根拠のないblind retryを区別する。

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

### LL-455: providerの実上限と無関係な総HTML proxyを毎時buildの合否にしない
- **事象**: Publisherが17回以上連続失敗し、最新runではAstro自体は約109秒・約2.25GiB RSSで完了した後、project固有の`3207 > 3200` HTML route guardだけで停止した。直近成功artifactは約7,682 filesでCloudflare Freeの20,000 files上限には十分収まっており、6件前後のevergreen/warm detail増加がstale guardを越えただけだった。毎時PublisherとPages Git Integrationは同じstatic siteを2回buildしていた。
- **根本原因**: 過去のroute削減時に置いた3,200件proxyをprovider resource limitのように維持し、evergreenのaddressabilityと経時成長を反映していなかった。hourly data processing、全static reconciliation、production deployの責務も同じrunへ重ねていた。
- **対策**: 毎時runはimmutable data snapshotと変更entry/body/archiveを比較するimpact manifest、data schema、secret、CASだけを検証する。manifestは変更detail IDだけを列挙しつつ、index変更がpagination/category/tag/feed/sitemap/search/global shellへ波及することを明示する。全Astro/Pagefind/E2E reconciliationは毎日02:17 UTC・manual・code-change PRへ分離した。3,200 HTML上限を撤去し、18,000 static files、18分build、12GiB GitHub RSS、route-family growth、crawl/detail parityを独立gateにした。productionはこのsliceではPages Git Integrationを維持し、成功Publisher後のhealthはpublic `metrics.json.indexGeneratedAt`がcommitted indexへ追いつくまでbounded waitする。scheduled healthは6時間周期へ下げ、Publisher失敗の二重failureを毎時作らない。
- **教訓**: regression proxyはprovider quotaや利用者向け不変条件の代わりにならない。incremental publishを設計するときはnew detailだけでなくaggregate、feed、sitemap、search、global shellのinvalidationをmachine-readableに宣言し、全reconciliationを低頻度に分離する。external deploy切替はcurrent productionを残したままpreview/rollbackを証明できる別sliceにし、未検証のcredentialやdeploy pathを復旧作業へ混ぜない。

### LL-458: upload差分とsource-level増分生成を同一視しない
- **事象**: 第1段階で毎時GitHub Actions側のfull Astro/Pagefindを除去しても、Pages Git Integrationはdata commitごとに全siteをbuildし続けた。Workers Static Assetsは未変更fileのuploadを省略できるが、localの全出力tree生成とmanifest scanは残る。
- **根本原因**: transfer量の削減と、変更routeだけを生成するincremental renderingを同じ「増分配信」として扱いかけた。またdetailはbodyだけでなくglobal health、関連entry、metadata title衝突、trending tagを埋め込むため、index変更時のchanged IDだけでは完全なinvalidationにならない。
- **対策**: feature-gatedな第2段階は既存Astro detail pageをNode側でroute objectへpre-renderし、full snapshot 2,694件のJA/EN semantic parityを検証した。現sliceはbody-only changeだけをexact detail + search deltaとしてshadow-safeにし、index/archive/stats changeはglobal blockerとしてcutoverを拒否する。production Pages buildは維持する。
- **教訓**: true incremental generationは、変更inputから再生成route集合を決定し、その集合外をrenderしないことで証明する。upload hashの再利用だけを根拠にせず、route dependency、tombstone、aggregate、feed、sitemap、searchを同じgenerationへ含めるまで全体cutoverしない。

### LL-465: full bootstrapのjob wall-clockと内部resource guardを同一のtimeoutにしない
- **事象**: incremental-shadowの初回full bootstrapは、full reconcile、snapshot生成、data push、deferred effects flushまで成功し、約606MB・5,405 filesのverified publish中にもR2/upload errorを出さなかったが、Publisher job全体の固定30分timeoutだけでcancelされた。
- **根本原因**: Astro buildには18分、static file数、RSSのfail-closed guardがある一方、GitHub Actionsのjob timeoutは収集・検証・commit・effects・初回全object uploadを含む外側のwall-clockだった。内部resource guardとorchestration全体の時間余裕を同じ30分へ潰していた。
- **対策**: GitHub Actionsのjob timeoutはinput expressionを使えないためliteral 60分へ拡張し、18分build・18,000 files・12GiB RSS・network timeout・CAS・deferred effectsの各内部guardは変更しない。uploadは開始、1件目、100件ごと、完了だけをread-back検証済みbyte数とともに記録する。
- **教訓**: 明示的なfull bootstrapの外側wall-clockを広げるとき、内部のCPU/RSS/file/network budgetまで緩めない。job timeoutは全工程のorchestration上限、各resource guardは個別の安全上限として別々に固定し、長時間I/Oはbounded progressで「進行中」と「停止」を区別できるようにする。

### LL-467: GitHub schedule の欠落は起動時刻の分布で原因を判定してから直す

- **事象**: Publisher の `0 * * * *` が 1 日 24 回中 5〜9 回しか起動せず、Worker Health が `publisher run is stale` で失敗し続けた。「毎時 0 分が混雑している」と判断して `13,43 * * * *` に変更し 1 回あたりの上限を半減したが、変更後 9 時間で定期実行は 1 回だけで、処理量だけが落ちたため取り消した。
- **根本原因**: 変更前 2 週間の起動時刻は 0〜59 分に均等に分散しており、特定の枠の混雑ではなく GitHub の予約実行そのものが遅延・欠落していた。6 時間ごとの別ワークフローも同日に 41 分〜約 5 時間遅れていた。判断の前にこの分布を見ていなかった。
- **対策**: 起動を Cloudflare Cron Trigger から `workflow_dispatch` する方式に移した(`worker/src/publisher-dispatch.ts`)。直近の run が 50 分以内なら dispatch しないため、GitHub 側の遅れた run と重複しない。
- **教訓**: 定期実行の欠落を直す前に、実際の開始時刻の分布と他ワークフローの遅延を確認する。起動方式に依存する設定(上限値など)は、起動回数の改善を実測で確認してから変える。監視の失敗原因は 1 件の標本で決めず、期間内の全件を分類する。

### LL-470: Astro componentのclient script追加はincremental detailのasset shell契約も変える
- **事象**: 共有componentへclient scriptを追加すると通常のWeb buildは成功したが、`tests/incremental-renderer.test.ts`の実detail renderはscript moduleを4件、synthetic production shellは3件と数え、body-only incremental shadowをfail-closedで拒否した。
- **根本原因**: detail HTMLに出るAstro module script数がcomponent importで変わるのに、asset shell fixtureは旧script構成を固定していた。UI変更と増分rendererのproduction shellを別の変更面として扱っていた。
- **対策**: synthetic fixtureへinline bootstrapと共有component moduleを含む4 module構成を反映し、shadow rendererの対象testを再実行した。production artifactのshell captureと実detail render parityも確認対象とする。
- **教訓**: UIへclient scriptを増減したら、通常のAstro buildだけでなく、built detailのmodule script inventory、incremental asset shellのfixture、実renderのmodule parityを同じ変更で確認する。件数不一致を静かに無視してshellを継ぎ足さない。

### LL-473: incremental shadowのsemantic hashへAstro dev属性とasset間改行を含めない
- **事象**: 現行Web buildからasset shellを取得し、同じindexのdetailを増分rendererで再生成すると、リンク・metadata・script moduleは一致しているのに`incremental detail HTML does not match the static semantic snapshot`でparityが失敗した。
- **根本原因**: `AstroContainer`のserver renderは全DOM elementへ`data-astro-source-file`/`data-astro-source-loc`を付けるが、static production buildには無い。さらにstatic writerがheadのasset間へ追加する改行を、semantic snapshotがparse後のdocument SHAへそのまま含めていた。reader-facing contentとは無関係な開発用属性と書式差が一致条件を厳しくしていた。
- **対策**: document digestに限りdev-only source属性を除去し、head/bodyの直接の空白専用text nodeだけを正規化する。metadata、本文、script/styleの内容は引き続きparity検証し、実Web buildのcapture→render→verify-parityと改変metadata拒否testを通す。
- **教訓**: semantic parityで無視する差分は何でもではなく、toolchainが挿入する非意味的な属性とcontainer直下のformatting whitespaceへ厳密に限定する。synthetic fixtureだけで合格とせず、実production buildと実rendererを同じsnapshotで比較する。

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

### LL-499: GitHub Actionsのbranch-filtered runs一覧をPublisher鮮度の正本にしない
- **事象**: Worker Healthが`publisher run is stale`で失敗した時、`publisher.yml/runs?branch=main&per_page=10`は9月のrunを先頭に返した。同時刻のunfiltered `?per_page=40`には10月5日のmainで成功した`Publisher / reconcile`が含まれ、同じvalidatorはunfiltered一覧でエラー0件、filtered一覧で約39,600分の誤った遅延を報告した。
- **根本原因**: GitHub APIのserver-side `branch=main`検索が観測時には新しいmain runを返さず、古い部分集合を鮮度判定へ入力した。API内部でなぜその差が生じたかは未確認である。`isPublishingRun()`は既に各runの`head_branch === "main"`を確認していたため、server-side filterへの依存は不要だった。
- **対策**: workflow-runs APIから上限40件のunfiltered一覧を取得し、mainのscheduled runまたは明示されたpublish/reconcile dispatchだけをローカルで選ぶ。developなど他branchとdiagnostic dry-runは除外し、mainのrunが無い、失敗した、または本当に古い場合のfail-closed判定と180分閾値は維持する。実APIのfiltered/unfiltered対照に加え、混在runとmain不在の回帰testで固定した。
- **教訓**: 監視APIのfilter付き結果が古いと疑う場合は、同時刻のboundedなunfiltered結果とrun単位のbranch/eventを比較してから原因を切り分ける。アラート閾値を緩めて隠すのではなく、取得量を制限した上でローカルの既存適格判定を適用し、別branchやdry-runの成功で本番失敗を覆わない。

### LL-505: releaseのたびに作り直す生成物をfingerprintの対象フォルダに置かない
- **事象**: 記事IDの転送表 (#420) はmainのdataが進むと古くなるため、merge直前の作り直しが要る。ところが作り直すと、対応関係が同じでもヘッダーの`sha`と`indexCommits`が変わり、表が`web/functions/`にあるためPublisher fingerprintも変わった。consumerをdeployした後に表を直すと、deployからやり直しになる。
- **根本原因**: fingerprintの対象はフォルダ単位で、data生成にもWorkerにも使わない表まで含んでいた。生成スクリプトは中身が同じでも毎回ファイルを書いていた。さらに「旧IDがindexかarchiveに残っている」ことを「旧IDのページがある」とみなし、archiveでhotやcoldになってページの無い旧IDを転送の対象から外していた (2026-12-25時点の該当は0件)。履歴も2026-11-20以降しか読まず、それより前に入れ替わって転送できるIDが194件漏れていた。スクリプトの出力からは、期間の外を調べていないことが分からなかった。
- **対策**: 表を`web/redirects/`へ移し、`npm run redirects:refresh`の`--dry-run`で確認、`--apply`で更新する。対応関係が同じならファイルに触らない。転送元と転送先は、ページを作る側と同じ条件 (`isAddressableDetailEntry`、archiveはwarmだけ) で決める。例外として、掲載中で要約待ちの記事は転送元にせず、転送先にはほかにページのあるIDが無い時だけ使う。表は記事ページを始めた2026-05-07からの履歴で一度作り直し、以後は既にある行を残して新しい分を足す (旧IDのページが戻った行は外す)。既にある行は、作った時のURLだけで行き先を更新する。複数の記事のURLで公開されたことのあるID (不正なdataが2回入り、26件ある) は、別の記事へ送らないよう、新しい転送元にも転送先にも使わず出力に並べる。履歴の欠落、shallow clone、壊れたJSON、生成した形式でない表では書き込まずに失敗する。301には`Cache-Control: no-store`を付け、旧IDのページが戻った後にブラウザが古い301を使い続けないようにする。
- **教訓**: 何度も作り直す生成物は、fingerprintやdeployの対象にならない場所へ置き、中身が同じなら1バイトも変えない。「ページがある」かどうかをIDの有無で代用せず、ページを作る側と同じ条件で判定する。期間を区切って履歴を読む道具は、一度は全期間で実行し、期間の外に残っているものを数える。
