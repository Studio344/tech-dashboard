# Lessons: 同意、広告、リアクション API

> 索引と追記の手順は [README.md](README.md)。

### LL-229: お気に入りを設計する前に記事 route の保持契約を確認する
- **事象**: 記事のお気に入り、いいね、マイページを計画したが、live index から外れた記事 detail route は長期保持されないため、お気に入り登録しても後から閲覧できない状態になり得るとユーザーが指摘した。
- **根本原因**: 保存 UI と account 設計を先に検討し、保存対象 route の addressability、archive tier、削除後の復元契約を前提条件として確認していなかった。
- **対策**: お気に入り、マイページ、account を scope から外し、記事保存を約束しない匿名公開いいねだけへ縮小した。公開 copy と仕様には、いいねが route 保持を延長しないことを明記した。
- **教訓**: bookmark、favorite、reading list は UI 機能ではなく content retention contract である。実装前に対象 URL が保存期間中に addressable かを確認し、保証できなければ一時的な reaction と永続保存を分離する。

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

### LL-239: optional reaction は状態、意味、回復、件数境界を1つの製品契約として磨く
- **事象**: 匿名公開いいねの基本動作は完成していたが、heart icon が保存に見え、loading/unavailable control が壊れた affordance として残り、Knowledge の説明は mobile で消え、記事詳細の reaction は source/share utility と混在していた。mutation failure は視覚通知が弱く、大きな count は card title と競合し得た。
- **根本原因**: API 成功系と control 単体の操作を中心に実装し、optional feature の availability、保存との意味差、direct-entry hierarchy、視覚的な失敗回復、桁増加を同じ acceptance criteria で検証していなかった。
- **対策**: thumbs-up icon と可視の `いいね / Like` label、ready-only reveal、control と同じ availability に同期する非保存・非ランキング説明、記事詳細の専用 reaction panel、compact visible count + localized exact accessible count、原因別 toast を導入した。意味説明は shared copy から Knowledge、記事詳細、About、control description へ配線する。失敗時は optimistic state を戻して server truth を再取得し、focus を維持する。`1440x900`、`768x900`、`390x844`、`375x667` で target、overflow、toast/tabbar、JA/EN、reduced motion を E2E で固定する。
- **教訓**: optional reaction は「押せる」だけで完成ではない。icon 単体で保存やランキングに誤認させず、機能が使える時だけ control と説明が一緒に自然に現れ、何ではないかが操作地点で分かる必要がある。複数 surface の製品契約は shared copy を単一情報源にし、失敗しても状態と focus を回復し、件数や viewport が変わっても主 content を圧迫しないことまでを acceptance criteria にする。visible count と accessible exact value、visual toast と button description の役割を分離し、同じ失敗を重複読み上げしない。

### LL-242: async mutation の失敗再同期は後続操作の世代を上書きしない
- **事象**: いいね更新に失敗すると control を即座に再操作可能へ戻してから server truth を GET していたため、再同期中にユーザーが再試行すると、先行 GET の古い結果と失敗通知が後続 mutation の成功状態を上書きできた。
- **根本原因**: entry ごとの非同期 mutation に所有世代がなく、await 後の snapshot、busy state、toast を「現在も最新の操作か」確認せず適用していた。rollback で再操作を許すことと、先行 Promise の失効を分離していなかった。
- **対策**: entry ID ごとに単調増加する operation version を持ち、mutation response と失敗後 reconciliation の await 後に version を検証する。新しい操作が開始済みなら古い snapshot、busy 解除、announcement、toast をすべて破棄する。Playwright で先行失敗の GET を保留し、後続 retry 成功後に古い GET を返しても成功状態が維持される競合を固定した。
- **教訓**: 楽観更新を rollback 後すぐ再試行可能にする UI は、再同期を待つだけでなく過去世代の非同期結果を失効させる必要がある。async state machine は operation ID / generation を持ち、data、busy、notification の全副作用を同じ所有権 gate へ通す。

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

### LL-256: async 再照合は成功応答後にも世代を検証し、全体 deadline を共有する
- **事象**: 匿名いいねの再照合は fetch 前と error 後に operation version / service generation を確認していたが、成功応答の直後には確認していなかった。古い GET が成功すると、後続のいいね成功や service-wide invalidation 後の state を上書きできた。また各 poll が 15 秒の通常 request timeout を持ち、4 回直列で失敗通知が約 76 秒遅れ得た。
- **根本原因**: stale guard を失敗経路にだけ置き、成功した await も別 operation が進む非同期境界であることを見落としていた。個別 request の timeout を polling state machine 全体の deadline と誤認し、retry ごとに同じ budget を再付与していた。
- **対策**: authoritative GET の成功直後と DOM 反映直前に operation version / service generation を再確認する。再照合全体は 5 秒の absolute deadline を共有し、各 read は残予算と 1.25 秒上限の小さい方だけを使う。実 browser test で stale な成功応答が新しい state を上書きしないことと、全 read が応答しなくても 6.5 秒以内に recovery を表示することを固定する。
- **教訓**: async state machine の stale guard は error path だけでなく、状態を利用するすべての await 成功後に置く。retry budget は request ごとにリセットせず operation 全体の absolute deadline として共有し、利用者への失敗通知時間を上限付きにする。

### LL-410: 静的buildが知り得ないruntime bindingは同一origin read-onlyのbooleanだけendpointで確認する (LL-100再発込み)
- **事象**: 匿名いいねが`PUBLIC_TURNSTILE_SITE_KEY`未設定で完全に隠れて見えるproduction監査に対し、D1 binding・HMAC secret・Turnstile secretの各readinessを値を一切出さずtruthfulに確認する手段がなかった。実装中、新設した`.reaction-config-flag-list`にも`display:flex`を付けたため、LL-100と全く同型の「authorのclass display指定がUAの`[hidden]{display:none}`を打ち消し、`hidden`属性のtoggleが効かない」バグを自分で再発させ、Playwright E2Eで検出した。
- **根本原因**: Astro `output:"static"`はbuild時にCloudflare Pages Functionのruntime binding (D1・secret) へ一切アクセスできず、`data/index.json`由来の`/metrics.json`もharness/worker生成物なのでPages Functionのbindingを知り得ない。この2つのartifactのどちらにも「configured」を書けないため、read-onlyかつboolean-onlyの新しいsame-origin runtime endpoint (`GET /api/reactions/config`) を追加する必要があった。加えて、`hidden`属性でtoggleするlistへ新規にauthor CSSで`display`を指定する際、LL-100を読んでいたのに同じ罠を踏んだ。
- **対策**: `web/functions/_shared/reactions.ts`に`evaluateReactionConfig(env)`(D1 binding・HMAC secret 32文字閾値・Turnstile secret・public site keyのboolean 4つ + aggregate `configured`のみを返し、値は絶対に返さない)と`handleGetReactionConfig`を追加し、静的route `web/functions/api/reactions/config.ts`をmount。HMAC 32文字閾値は`requireSecret`と共有の`hasMinLength()`へ集約し、fail-closed gateとconfig health checkの判定基準を単一化した。Status側は`web/src/lib/reaction-config-health.ts`(pure derivation、tone は`ok`/`neutral`のみでERR/WARNは絶対に使わない — 安全にdegradeする任意機能だから)と`web/src/lib/reaction-config-client.ts`(6秒timeout・malformed payload guard・例外を投げないbounded fetch)を新設し、SSRは neutral な「確認中」を出し、progressive enhancementで「設定済み(ok)」「未設定(neutral、欠落項目をJA/ENで列挙)」「確認できません(neutral、未設定とは別文言)」の3状態へ解決する。`.reaction-config-flag-list[hidden]{display:none}`を明示追加してLL-100の再発を修正した。
- **教訓**: 静的siteのbuild-time artifactが原理的に知り得ないruntime-onlyな設定状態 (D1/secret bindingなど) は、値を返さないboolean-onlyのread-only same-origin endpointをprogressive enhancementで読む以外に真実を得る方法がない。表示は「未設定」と「確認不能 (endpoint未到達)」を必ず区別し、安全にdegradeする任意機能はabsence/未到達をERR/WARNにしない。`hidden`属性でtoggleする要素へ新しくauthor CSSの`display`ルールを書くときは、既存LLを読んでいても機械的にLL-100の罠を踏み得るため、`[hidden]{display:none}`の明示ペアを追加した直後に実ブラウザ (Playwrightの`toBeHidden()`) で検証する。fail-closedな閾値判定 (HMAC 32文字など) はgateとhealth checkの両方で同じhelperを共有し、判定基準がdriftしないようにする。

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

### LL-422: `hidden`をCSSだけで上書きするとclient failure時にvisible+inertのdead UIを作る
- **事象**: 同意promptの初回layoutを予約するため、root data属性がvisibleなら`[hidden]`要素へ`display:grid`を適用した。deferred client bundleが失敗するとpromptは画面に見える一方、DOM上は`hidden inert`のままでbuttonを操作できない状態になった。
- **根本原因**: 見た目のdisplayとHTMLのhidden/inert semanticsを別々の実行経路へ分け、CSS stateだけを初回paintへ先行させた。client JavaScriptが必ず実行されることを操作可能性の前提にしていた。
- **対策**: prompt markup直後のparser-blocking inline scriptが実際のhidden/inertを初回paint前に設定し、deferred client未実行時にも選択を保存できる最小fallbackを所有する。fallbackは広告scriptを読み込まず、clientがreadyなら既存delegated handlerへ処理を譲る。inline parserはshared `parsePrivacyConsent()`と全record境界を実browserで照合する。
- **教訓**: 初回paintの状態をCSSで先行させる場合でも、visible、focusable、operableの3契約を同時に満たす必要がある。`hidden`/`inert`をauthor displayで打ち消して見た目だけを変えず、client bundle failureを実際に遮断してdead controlとpremature trackingが無いことを検証する。

### LL-438: first-use同意面は全viewportで通常flowに置き、判断面との非交差を直接測る
- **事象**: productionの広告同意promptはdesktopで`540x143px`の`position:fixed`、`z-index:65`となり、1440x900では3件目のTop 3 linkと右railのfocus可能なlinkを覆った。mobileは通常flowへ戻していたが`358x195px`となり、390x844のFeaturedを`y=529`まで押し下げた。複数personaが同じfirst-use obstructionを報告した。
- **根本原因**: LL-418でmobileだけをinline化し、desktopのfixed overlayを残した。promptも説明、44pxのPrivacy link、縦積みの許可・拒否buttonをcard化しており、非遮蔽と初回判断密度を同じresponsive contractで検証していなかった。
- **対策**: consent state、localStorage schema、cross-tab撤回、初回paint bootstrap、client failure fallbackを変更せず、全viewportでcontent canvas内のcompact stripへ統一した。Google AdSenseが任意であること、拒否しても全機能を使えること、source mediaは別読込の場合があることを短く可視化し、Privacy、拒否、許可を45px以上の操作面へ並べた。SearchはHeaderだけでなく現在表示中の同意strip下端もposition基準にし、cross-tabでstripがhiddenからvisibleへ変わるconsent eventと言語切替で高さが変わるeventの両方で再配置する。同意未決定のdesktopではFooterを通常flowへ戻し、決定後だけ既存fixed Footerへ復帰させる。320/360/375/390/414/720/721/768/1280/1440pxと決定論的なpending/ready記事詳細、Search open中のcross-tab state変更と言語切替で、全priority surface・focusable・FooterとのDOMRect非交差、center hit target、tabbar geometry、JA/EN accessible name、keyboard focus、390/375pxのFeatured `y<=420`を固定した。
- **教訓**: privacy選択を明示する必要があっても、first-use consentをdecision surfaceへ重ねてよい理由にはならない。modalでない同意面はviewportごとの例外を作らず通常flowに置き、同意control自身の寸法だけでなく、主要判断card、記事本文、focusable、fixed navigationとの非交差とhit-testingを実ブラウザで検証する。truthful copy、同等の許可・拒否、Privacyへのreturn path、fail-closedな第三者script gateはcompact化と同時に維持する。
