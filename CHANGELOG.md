# 変更履歴

TECH Dashboard の利用者向け機能、データ契約、収集・公開基盤に関する主要な変更を記録します。
定期生成されるデータのみの更新、表記修正、内部整理は原則として省略します。

## 運用ルール

- 未リリースの変更は `Unreleased` に追記します。
- `main` へ反映する際に日付付きセクションへ移します。
- 利用者向け UI、データ schema・taxonomy、Publisher・Worker の運用契約を変更した場合は同じ変更単位で更新します。
- このファイル導入前の詳細な履歴は Git の commit と pull request を参照してください。

## Unreleased

### 追加

- 記事ページの noindex を、条件を満たす記事だけ外せる切り替えを用意しました。**既定は現状のままで、記事ページは引き続き全件 noindex です。sitemap も変わりません。** `web/src/lib/detail-index-policy.ts` の `DETAIL_INDEX_MODE` が切り替えで、`"none"`（既定）、`"editorial"`（独自記事だけ）、`"bodied"`（以前の条件）の 3 つです。`"editorial"` の対象は、承認済みで、リリースと changelog 以外で、段階 2 の長い要約と考察（日本語 250 字以上）があり、日本語の本文が 1,000 字以上で、元記事から取った画像がある記事です。要約待ち、未承認、古くなった記事は、どの値でも noindex のままです。robots meta、sitemap、英語版は同じ判定を通るので、値を変えるだけで揃います。2026-12-25 22:31 UTC の main のデータでは、`"editorial"` の対象は 0 件、`"bodied"` は 607 件でした。実測は `npm run index:readiness` で出し直せます。解除の条件、AdSense 再申請の準備、判断事項は [docs/10-noindex-adsense-readiness.md](docs/10-noindex-adsense-readiness.md) にあります。解除と再申請は行っていません。`web/src/**` と `package.json` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- テーマ別統合記事（B）の候補を一覧する `npm run theme:candidates` を追加しました。読み取りだけで、生成も公開もしません。独立した発行元が 3 者以上で、そのうち 1 者以上が第三者の報道である出来事だけを出します。同じ組織の複数フィードは 1 者（Microsoft、GitHub、VS Code は 1 者）、提携関係にある発行元も同じ出来事では合わせて 1 者（いまは OpenAI と Microsoft の 1 組。Microsoft は OpenAI の独立出典に数えません）、同じ記事の転載は 1 本と数え、Zenn と Qiita の投稿は材料として並べますが発行元には数えません。`-- --topic <語>` で、特定の話題の材料と、足りない条件を出します。
- 古くなって個別ページが無くなった記事（cold 記事）の以前の URL `/e/<id>/` を開くと、月別アーカイブの中のその記事の位置へ 302 で移るようにしました（[docs/08-cold-article-links.md](docs/08-cold-article-links.md) の案C）。これまでは 404 でした。対象は月別アーカイブに載っている 1,355 件で、英語版（`/en/e/<id>/`）と HEAD も同じです。対応表は build が `/cold-anchors/<IDの1文字目>.json`（16 ファイル、合計約 62KB、`no-store`）として出し、Pages Function だけが読みます。収集元が変わって ID が入れ替わった古いリンクの転送表も、cold 記事を送り先にできるようになり、280 件から 328 件に増えました。
- 同じ出来事を報じた記事の束を、Publisher が毎回数えて `data/index.json` の `health.eventBundles` に書くようにしました（編集品質 段階 3 の影。[docs/09-editorial-quality-plan.md](docs/09-editorial-quality-plan.md) 5.4）。公開から 7 日以内の記事を比べ、72 時間以内でタイトルがほぼ同じ組（`duplicate`）と、タイトルが近く固有名詞・数値が 2 つ以上一致する組（`sameEvent`）を、新しい順に最大 20 束まで載せます。計測だけで、記事は 1 件も束ねず、表示も変わりません。モデルを呼ばないので生成費用は増えません。
- 要約の失敗の内訳を数えられるようにしました。要約 Worker の `/health` が、直近 6 時間に失敗した記事を「再試行待ち」「検証で不採用」「dead-letter queue へ移った」に分けた件数（`recentFailures`、URL は含みません）を返し、Publisher も同じ内訳を `health.summaryFailures` に書きます。GitHub Actions「Diagnose Cloudflare」は、要約に加えて本文の Queue と DLQ の滞留、直近の期間に DLQ へ移ったメッセージ数も読むようになりました。
- 上の 3 件と、下の「変更」の先頭 2 件（カードの要約、Home の先頭記事の写真）は `web/src/**`、`web/functions/**`、`harness/**`、`worker/src/**`、`worker-summarizer/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- 重要度 3 の記事に限り、元記事の全文を材料にした長い本文と要約、そして「考察」を試験的に付けるようにしました（編集品質 段階 2。[docs/09-editorial-quality-plan.md](docs/09-editorial-quality-plan.md) 6.5）。対象は、これから本文を作る重要度 3 の記事だけです。既に本文がある記事は作り直さず、重要度 2 以下の記事は何も変わりません。本文は日本語で最大 1,200〜2,000 字（全文が短い記事はそれに応じて短く）、記事ページの要約は 200〜300 字になり、考察（300〜500 字）は本文の下に「考察」の見出しを付けて、事実の説明と分けて表示します。考察に書くのは、読者にとって何が変わるか、このサイトの過去記事との関係（その記事へリンクします）、まだ分かっていないことの 3 つだけです。書いたモデルとは別のモデルが、全文と照らして全ての文を確認します。要約か本文に出典で確かめられない文が 1 つでもあれば、その記事は従来の形式で掲載し、考察にあれば考察だけを外して掲載します。考察の固有名詞と数値は、全文か引用した過去記事に無ければ、確認の前に外します。全文を取得できない記事と、全文が 1,200 字未満の記事は従来の形式のままです。一覧やカードに出る短い要約は変わりません。`worker-body/wrangler.toml` の `BODY_EDITORIAL_STAGE2` を `1` 以外にすると止まります。
- 本文と記事対話の生成に使ったトークン数も、要約と同じ仕組みで記録するようにしました（段階 0b）。本文 Worker (`tech-dashboard-body`) が Queue の配信 1 回ごとに 1 件の構造化ログ (`event: "body-usage.v1"`) を残し、GitHub Actions「Diagnose Cloudflare」の `Body generation usage` に、呼び出しの種類ごと（本文、記事対話、段階 2 の本文・考察・照合）とモデルごとのトークン数、段階 2 が適用された件数と従来形式に戻った件数・理由が出ます。この記録のための API 呼び出しや KV への読み書きは増やしていません。見方は README の「本文生成のトークン使用量」にあります。
- 上の 2 件は `worker/src/**`、`worker-body/src/**`、`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。段階 2 は、本文 Worker と Publisher の両方が同じ fingerprint になってから投入された job でだけ動くので、deploy の途中で古い側が残っていても従来の形式で処理されます。release の時点で生成済みでもサイトのデータに未反映の要約と本文は 1 回作り直しになるため、未反映が最も少ない data commit の直後に release を始めてください。費用の見積もりは docs/09 の 6.5 にあります（重要度 3 は直近 30 日で 1 日 1.3 件。単価は未確認の仮定です）。
- 要約の生成に使ったトークン数と、その結果を記録して集計できるようにしました。自動検証に通らなかった要約や途中で切れた回答は、保存されなくてもトークンを使いますが、その量を確かめる方法がありませんでした。要約 Worker (`tech-dashboard-summarizer`) が Queue の配信 1 回ごとに 1 件の構造化ログ (`event: "summary-usage.v1"`) を Workers Logs に残し、GitHub Actions「Diagnose Cloudflare」が Step Summary に、結果ごとの件数、種類・モデル・日 (UTC) ごとのトークン数、保存されなかった回答に使った割合とその理由、その回答にトークンを多く使った記事を出します。使用量が返らなかった呼び出しがあるなど、合計が実際より少ない可能性があるときは、その理由も出します。この記録のために API 呼び出しや KV への読み書きは増やしておらず、プロンプト、モデル、再試行の動きも変えていません。本文と記事対話 (`tech-dashboard-body`)、ローカルの収集とバックフィルは、まだ記録していません。見方は README の「要約生成のトークン使用量」にあります。`worker/src/**` と `worker-summarizer/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。release の時点で生成済みでもサイトのデータに未反映の要約と本文は 1 回作り直しになるため、未反映が最も少ない data commit の直後に release を始めてください。`health.summaryQueueBacklog` と `health.bodyBacklog` が減るのを待つ必要はありません (読み戻しの上限を直すまで減りにくく、その修正もこの release に入ります。下の「修正」)。
- 画面幅 1180px 以下で右レールが隠れる間も、記事の目次と話題のトピックを使えるようにしました。記事詳細では本文の直前に折りたたみ式の目次（初期は閉じた状態、キーボードで開閉可、各リンク 44px 以上）を、Home ではカテゴリフィルターの直下に右レールと同じ順位 (`rankTopicTags`) の話題トピックをチップ列で表示します。1181px 以上の表示は変わりません。
- 英語版に独立した URL を付けました。日本語版の `/status/` に対して英語版は `/en/status/` で、記事詳細を含む全ページが対象です。JavaScript を実行しない crawler にも英語の title・description・canonical が届き、日本語版と英語版は `hreflang` (`ja` / `en` / `x-default`) で相互にリンクします。英語表示への切り替え、シェア、OG URL も `/en/` を使います。以前の `?lang=en` 付き URL は引き続き英語で開き、canonical は `/en/` 側を指します。日本語版の URL、`noindex` の対象、`sitemap.xml` の収録範囲は変わりません。`web/src/**` と `web/functions/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- 前日 (日本時間) の主要な更新を 1 ページで読める「朝ダイジェスト」(`/digest/`) を試作として追加しました。「まず読む」3 件に続けて「あわせて確認」を最大 7 件並べます。重要度 高の記事は件数に関係なく載せ、公開から遅れてサイトに届いた分は翌朝のページに載せます。更新が少ない日は、直前 3 日の更新を日付付きで補います。既存のデータだけで作るため、毎日の生成費用は増えません。メニューの「Digest」から開けます。検索エンジンの index 対象からは外しています。あわせて、Timeline の日付見出しと編集方針の「重要度と掲載順の基準」へ直接移動したとき、見出しが固定ヘッダーに隠れないようにしました。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- Publisher が毎回、記事ごとに要約・本文・画像が揃っているかを数え、`data/index.json` の `health.editorialReadiness` に書くようにしました。全記事・重要度別・その回の新着の内訳と、「要約が無い記事は掲載しない」としていたら止まった新着の件数（`gateShadow`）、日本語要約の文字数の中央値が入ります。計測だけで、掲載される記事は変わりません（`stage: "shadow"`）。項目の意味と、これを使う掲載ゲートの段階計画は [docs/09-editorial-quality-plan.md](docs/09-editorial-quality-plan.md) にあります。`harness/**` と `worker/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。

### 変更

- Home の記事カードの要約を、3 行から 4 行に増やしました。3 行では、PC の 3 列表示（カード幅 236px）で要約（中央値 117 字）の約半分（約 58 字）しか見えていませんでした。4 行で約 77 字、スマートフォン（390px）では中央値の要約が最後まで見えます（途中で切れるカードは 24 枚中 24 枚から 11 枚に減少）。カードの高さは 22px 増えます。重要度 3 の記事（2 列幅のカード）に段階 2 の長い要約（200〜300 字）がある時は、カードにもその要約を使い、PC で 5 行、スマートフォンで 6 行まで見せます。長い要約を持つ記事はまだ無いため、今の表示で変わるのは行数だけです。
- Home の先頭記事の写真の読み込み順を見直しました。写真が大きく出る幅 721px 以上では、ページの先頭で先読み（preload、高優先度）します。スマートフォンでは写真は小さなサムネイルで、最初に大きく描かれるのは文字のため、写真を高優先度にするのをやめ、表示を止めているスタイルシートと帯域を取り合わないようにしました。手元の計測（Lighthouse のモバイル相当の回線・CPU 制限、5 回の中央値）で、モバイルの LCP は 924ms から 864ms、PC は 308ms から 304ms でした。
- AI 要約がまだ無い記事を、一覧に出さないようにしました（編集品質の段階 1）。対象は Home の Timeline・Spotlight・Top 3・Ticker・Daily Summary、カテゴリ、タグ、ソース別、関連記事、前後の記事、朝ダイジェスト、サイト内検索です。要約が付いた次の更新から一覧に出ます。期限は無く、重要度による例外もありません。要約を作れない記事は一覧に出ないままになります。「準備中」の定型文とタイトルの写しは、要約が無いものとして扱います。この判定は要約の生成キューと同じで、2026-12-25 13:01 UTC の main のデータ 2,000 件では両者が全件一致しました（要約あり 1,993 件、要約待ち 7 件）。日本語か英語のどちらかだけに要約がある記事は、従来どおり一覧に出し、もう一方の言語では言語バッジ付きで表示します。記事ページ（`/e/<id>/`、英語版は `/en/e/<id>/`）は残るので、直接の URL や共有済みのリンクは開けます。要約待ちのページは従来どおり `noindex` で広告が無く、今回から検索インデックスにも入りません。RSS と JSON feed は以前から要約のある記事だけを配信しており、変わりません。記事は `data/index.json` に載ったままなので、Publisher、生成キュー、archive の動きも変わりません。状態ページの「要約待ち」の件数は、一覧ではなく記事ページのある記事から数えるようにし、今までと同じ値を表示します。`health.editorialReadiness.stage` は `"shadow"` から `"summary-gate"` に変わります。項目名と数え方は同じです。経緯と設計は [docs/09-editorial-quality-plan.md](docs/09-editorial-quality-plan.md) 4.2 節にあります。`web/src/**`、`harness/**`、`worker/src/**`、`scripts/publisher-impact.ts` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- スマートフォン表示（画面幅 720px 以下）で、Home のカテゴリフィルター直下にある「話題のトピック」も閉じた状態から始めるようにしました。これまでは記事一覧の直前にタグのボタンが常に並び、390px 幅で約 196px、320px 幅で約 246px を使っていました。閉じた状態の高さは 54px で、上のフィルターと同じです。見出しの行全体が開閉ボタン（高さ 44px 以上、キーボードでも開閉可）で、閉じたままでも「#agent · #claude · #mcp ほか4件」のように上位 3 件と残りの件数が分かります。開くと従来どおり全てのタグ（各 44px 以上）が並び、タグのページへ移動できます。ページを開き直すと閉じた状態に戻ります。英語版 (`/en/`) も同じです。721px 以上の表示は変わりません。「表示カテゴリのフィルター」の歯車と「話題のトピック」の「#」は同じ 12px 幅の枠に置き、端末のフォントで記号の幅が変わっても 2 つの見出しの左端が揃うようにしました（歯車の幅は macOS で約 7.8px、Linux で約 11.7px と違い、枠が無いと見出しが最大 3.7px ずれました）。このため、スマートフォン表示のフィルターの見出しは、Home と一覧ページで約 4px 右に寄ります。フィルターの見出しの下の行（「9 / 13 カテゴリを表示」と「4 件を非表示中」）は、常に 1 行に収めるようにしました。320px 幅ではこの 2 つが行の幅をほぼ使い切り（macOS のフォントで残り 0.3px）、文字幅の広いフォントでは 2 行に折り返して、閉じたフィルターが下の「話題のトピック」より 21px 高くなっていました。収まらないときは「カテゴリを表示」の側を末尾から「…」で省略し、先頭の数字と「N 件を非表示中」は省略しません。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- スマートフォン表示（画面幅 720px 以下）で、Home の「次に見る Top 3」のカードに余白を足し、タイトルの文字を軽くしました。「文字が強すぎて余裕がないように見える」という指摘への対応です。カードの高さは、タイトルが 2 行のとき 104px から 129px、3 行のとき 125px から 153px になりました（390px 幅。文字がカードの高さに占める割合は約 80% から約 70%）。上下の余白は 8px から 14px と 12px、タイトルと要約の間は 2px から 6px、要約と出典の行の間は 5px から 11px、カード同士の間は 6px から 8px です。タイトルは 16px のまま、極太の書体（W8）から太字（700）に替え、行の高さを 21px から 24px に広げました。3 枚のカードは余白と文字の設定が同じで、高さの違いはタイトルの行数（1 行につき 24px）だけです。1 行のタイトルは 2 行のカードと同じ高さになり、番号は常にタイトルの 1 行目と同じ高さに並びます。タイトルは従来どおり 3 行までで、文字の色、写真の上の幕とぼかしは変えていません（写真が真っ白な場合のタイトルのコントラストは 8.1:1 から 8.3:1）。3 枚を合わせた高さは約 63〜87px 増えます。英語版 (`/en/`) も同じです。721px 以上の表示は変わりません。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- スマートフォン表示（画面幅 720px 以下）で、Home と一覧ページの「表示カテゴリのフィルター」を閉じた状態から始めるようにしました。これまでは記事一覧の直前に 13 カテゴリのボタンが常に並び、約 270px を使っていました。見出しの行全体が開閉ボタン（高さ 44px 以上、キーボードでも開閉可）で、閉じたままでも「9 / 13 カテゴリを表示」「4 件を非表示中」のように現在の状態が分かります。開いたときの並びと選択の保存は従来どおりで、ページを開き直すと閉じた状態に戻ります。721px 以上の表示は変わりません。Home のフィルター直下にある「話題のトピック」は今回は変えていません。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- 要約の作り直しで無駄に生成する経路を3つ止めました。(1) 失敗した記事を2時間再投入しない仕組みは直近の1件にしか効いていませんでしたが、失敗した全URL (最大250件) に効くようにしました。cooldown中に Queue の retry で要約が保存された場合は、終了を待たずに取り込みます。cooldownで空いた枠は、本文生成に回らないようにしました。(2) KV の1日の書き込み上限 (1,000件) に達して要約を保存できなかったとき、要約 Worker は 00:00 UTC まで生成せずに ack します。上限到達後は KV に印を残せないため Worker の isolate のメモリで覚えます。新しい isolate は上限を知らないため、1〜2件生成してから止まります。(3) 要約 Worker は生成の前に KV を読み、Publisher が使える要約が既にあれば Claude API を呼びません。KV を読めないときも生成せず Queue の retry に回します。生成しなかった配信も使用量の記録に残ります。(2) は `paused`、(3) は呼び出し 0 回の `stored` で、KV を読めなかったときは呼び出し 0 回の `retry` です。要約 Worker の `/health` に、直近 6 時間に失敗した記事の件数 `recentFailureCount` を追加しました (後で成功した記事を含むことがあります)。`/status`、`/metrics.json`、本番監視の要約待ち件数には cooldown 中の記事も数え、残り時間の目安も同じ件数から計算します。`worker/src/**`、`worker-summarizer/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- 記事 ID の転送表 (旧 `/e/<id>/` から現 ID への 301) を、release PR を merge する直前に `npm run redirects:refresh -- --dry-run` / `--apply` で確認・更新できるようにしました。対応関係が同じならファイルを書き換えません。表を `web/redirects/` へ移して Publisher fingerprint の対象から外したので、consumer を deploy した後に更新しても deploy をやり直さずに済みます。release PR の CI も同じ確認を実行し、表が古ければ失敗します。あわせて、旧 ID を転送するかどうかを、その記事ページがあるかどうかで決めるようにしました。旧 ID が archive に残っていても、ページが無ければ転送します。記事が掲載から外れた後は、archive の中でページのある ID へ転送します。これまでの表は 2026-11-20 以降の履歴だけから作っていたので、それより前に入れ替わった ID は 404 のままでした。記事ページを始めた 2026-05-07 からの履歴で作り直し、転送を 86 件から 280 件に増やしました。複数の記事の URL で公開されたことのある ID は、どの記事のものか決められないため、新しい転送には使いません。301 には `Cache-Control: no-store` を付け、旧 ID のページが戻った時にブラウザが覚えた古い転送を使わないようにしました。`package.json` と `web/functions/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- 要約と本文が共有する 1 回の実行あたりの生成枠 (35) を、件数ではなく費用で数えるようにしました。要約 1 件を 1、本文 1 件を 6 と数えます。本文の投入は、1 回の実行で最大 35 件から最大 5 件に減ります。要約の読み戻しを直すと枠が空き (下の「修正」)、それを従来どおりすべて本文に回すと、生成費用が修正前より増えるためです。本文 1 件は Claude を 3 回呼び、費用は要約 1 件の約 5.3 倍と見積もりました (公開済みの本文のうち 458 件の、入力と出力の文字数から。思考トークンは記録が無いため含みません)。本文は新しい記事から作るため、新着が 1 時間に 5 件以上ある間は、本文の無い古い記事の順番が回りません (2026-12-24 に公開された記事は 114 件で、1 時間に約 5 件です)。会話の修復は従来どおり最大 5 件ですが、新しい本文も待っている時は枠を分け合います (枠が 5 件なら、新しい本文に 3 件、修復に 2 件)。前回の修復でも会話が出来なかった記事は後に回します。Status の「直近runの生成枠」には、上限の計算では本文 1 件を要約の数件分と数えることを添えました。`worker/src/**` と `web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- サイトのデータ更新を、毎時からおおむね 2〜3 時間に 1 回へ変えました。データ更新 1 件ごとに Cloudflare Pages が全ページを作り直しており、月約 750 回の build が無料枠 (月 500 回) を超えていたためです。収集と要約・本文の生成は毎時のまま続け、main への data commit だけを間引きます。直前の data commit から 2 時間未満は見送り、2 時間以上で新着記事が 1 件以上あれば commit、新着が無ければ 3 時間以上かつ差分がある時だけ commit します。見送った run が集めた記事は、次の run が直前の data commit 以降の全 batch を取り直して拾います (ソースごとの巡回は従来どおり約 6 時間周期)。間隔は `worker/src/index.ts` の定数だけで決まり、workflow input や repository variable では変えられません。あわせて R-026 を改定しました (site-owner 承認 2026-12-24)。「変化が無ければ commit しない」既存の判定は `health.lastRunAt` が毎回変わるため一度も効いておらず、直近 14 日の data commit 346 件のうち 12% は見える変化のない commit でした。
- 「話題のトピック」(Home・タグページの右カラム) と「注目のタグ」(記事詳細、カテゴリページ) の順位を、直近 7 日に何ソースが取り上げたかで決めるようにしました。2 ソース以上が取り上げたタグだけを載せ、arXiv 論文は数えず、`mcp-server` と `mcp` のような同義のタグは 1 つにまとめます。`release`・`github`・`changelog`・`news` など記事の種類や掲載元を表すタグは出しません。件数の代わりに「8ソース」のようにソース数を表示し、対象期間を見出しの下に書いています。1 つのソースが同じタグを大量に投稿しても順位は上がりません (同数のときの比較でも 1 ソース 3 件まで)。
- Home と一覧ページの右カラムから「Most active sources」を外しました。配信元の稼働状況 (`/status`) へのリンクは「鮮度」カードに残しています。カテゴリページの「主なソース」は変わりません。
- Home の「今日見るべきもの」を「いま読むべき重要記事」に改めました (数日前の記事も載るため)。見出しの横に、選定の基準 (重要度・情報源・新しさ、AI 要約済み) と掲載記事の対象期間 (直近 N 日) を 1 行で示します。バナーのボタンは「重要記事を見る」になりました。
- Top 3 の順位をメダル風の数字から 01 / 02 / 03 に変え、右カラムの順位番号と同じ書体・大きさに揃えました。重要度が最も高い記事にだけ「重要度 高」のチップが付きます。
- Daily Summary の「主要な更新」は、上の Spotlight と Top 3 に出ている記事を繰り返さなくなりました。その結果 1 件も残らないときは「主要な更新は上の『いま読むべき重要記事』に表示しています。」と表示します。
- 右カラムの「鮮度」から「過去7日」の件数を外しました (Daily Summary の 7 日合計と集計範囲が違う数字が並んでいたため)。Daily Summary、右カラム、カテゴリページの補足パネルで英語のままだった見出しやラベル (Yesterday、7-day、Last 7 days、Top categories + lanes、Freshness、Category focus、Top sources など) は表示言語に合わせて切り替わり、読み上げ用のラベルと表も同じ言語になります。Daily Summary 上部の「Daily Summary」の表記は英語のままです。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- 記事詳細から、左端の細い色の線を 2 か所外しました。関連記事カードの左端にあった 2px のカテゴリ色の線をなくし、折りたたみ式の目次 (幅 1180px 以下) の項目は、ポインターを載せたときに背景色だけが変わります (左の線は出ません)。文字の位置、カードの枠線、右レールの目次の現在位置の線は変わりません。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- `data/index.json` に二重に入っていた記事画像の URL を 1 つにしました。`image.origSrc` は画像のある 1,824 件すべてで `image.src` と同じ値だったため、異なる場合だけ保存します。2026-12-24 時点の main のデータでは、7,930,258 bytes が 6,930,660 bytes になる計算です。このファイルが 8,000,000 bytes を超えると Publisher が data commit の前に止まり、新しい記事が公開されなくなりますが、残りは 69,742 bytes でした。あわせて、7,500,000 bytes に達したら残りの bytes を Publisher の run に警告として出し、ログの `bytes` を文字数ではなく実際の bytes にしました。release 後の最初の run だけは、複数月の archive からも重複分をまとめて外すため、変更ファイルが増えます。表示は変わりません。`harness/**`、`worker/src/**`、`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- 過去記事の検索に使う `/cold-archive-search.json` を、956,872 bytes から 372,674 bytes に減らしました。タグや収集元のように繰り返し出てくる値を辞書にまとめ、リンク先などブラウザ側で組み立てられる値を省いています。検索結果は変わりません。このファイルが 1,000,000 bytes を超えると site の build が止まります。記事は増え続けるため、元の形式では 2027 年 1 月下旬、新しい形式では早くて 2027 年 8 月に達する見込みです。800,000 bytes を超えたら、build は成功のまま、残りの bytes を CI に警告として出します。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- RSS (`/rss.xml`、`/rss/<category>.xml`、`/rss/arxiv.xml`、`/rss/knowledge.xml`) と JSON Feed (`/feed.json`) の各項目のリンク先を、元記事から当サイトの記事ページ (`https://techdb.studio344.net/e/<id>/`) に変えました。記事ページには要約と考察があり、元記事へのリンクもあります。元記事の URL は各項目の本文の最後に「元記事: URL」として残し、JSON Feed では `external_url` にも入れます。項目の識別子は変えていません。RSS の `<guid>` は元記事の URL のまま (`isPermaLink` は `false` に変更)、JSON Feed の `id` は記事 ID のままです。識別子で既読を管理するリーダーでは、既読の項目が未読に戻りません。リンク先や本文で既読を管理するリーダーでは、配信中の項目 (feed ごとに最大 100 件) がもう一度届くことがあります。`/rss/major.xml` のリンク先と識別子は以前から当サイトの記事ページと event ID で、本文に「元記事: URL」が加わるだけです。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。

### 修正

- backsync のあとで Publisher が `main` に新しいデータを入れると、`develop` の CI の「pin immutable main data」が `refusing to replace PR-modified data` で失敗し続ける問題を直しました。直前の修正は backsync で取り込んだ生成データが「現在の `main` と完全に同じ」ことを条件にしていたため、`main` が 1 commit 進むだけで条件を外れていました。`scripts/ci-current-data.mjs` は、共通祖先とも現在の `main` とも異なるパスについて、`main` の履歴にそのパスの同じ版（ファイルモードと内容、または削除）があるかを調べ、あれば `main` 由来として受け入れます。`main` の履歴にない内容、`main` が行っていない削除や追加、`main` の内容を別のパスへ移したもの、ファイルモードだけ変えたものは従来どおり拒否します。履歴の走査は該当パスがあるときだけ 1 回行い、2026-12-26 時点のリポジトリ（データの commit 約 2,900 件）では prepare 全体で約 1.4 秒でした。`scripts/ci-current-data.mjs`、`tests/**`、`README.md` だけの変更のため Publisher fingerprint は変わりません。
- backsync で `main` の生成データを `develop` に取り込んだ直後、CI の「pin immutable main data」が `refusing to replace PR-modified data` で失敗する問題を直しました。`scripts/ci-current-data.mjs` は `main` との共通祖先から変わった生成データを手編集として拒否しますが、backsync は共通祖先を動かさないため、`main` と完全に同じデータまで拒否していました。拒否するのは「共通祖先から変わっていて、かつ現在の `main` とも異なる」パスだけにしました。`main` と 1 バイトでも異なる生成データ（追加・削除を含む）は従来どおり拒否します。あわせて、この比較でファイル名の変更を追加と削除として数えるようにしました。`scripts/ci-current-data.mjs` と `tests/**` だけの変更のため Publisher fingerprint は変わりません。
- サイド列の「主要な更新」の行を 1 つずつ開く e2e（`tests/e2e/smoke.spec.ts`）が、データやフォントによって失敗する問題を直しました。このテストはポインターを viewport 座標で直接動かしますが、ページを動かさないままだと、2 行目を開いた時の 3 行目は高さ 900px の画面の下端から約 50px 上（y=843）にあり、詳細のタイトルが 1 行増える、フォントが変わるなどで下端を越えると、ポインターが何にも当たらず 3 行目が開きませんでした。テストの最初にボードを画面の中央へ動かし、ポインターの移動先が画面内にあることも確かめるようにしました。確認する内容は減らしていません。画面の表示と動作は変わらず、`tests/**` だけの変更のため Publisher fingerprint も変わりません。
- 英語表示で、カテゴリフィルターの「N hidden」（非表示中の記事の件数）が常に 0 のままだった問題を直しました。件数の表示は日本語用と英語用に 1 つずつありますが、日本語用だけを書き換えていました。日本語表示の「N 件を非表示中」は変わりません。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- スマートフォンで、背景画像の中の文字が記事タイトルに重なって読みにくい問題を直しました。Home の「次に見る Top 3」は、スマートフォンではカード全体が文字なのに、上端が薄い (不透明度 0.30) デスクトップ用の幕をそのまま使っていたため、白い見出し画像の上ではタイトルのコントラスト比が 2.3:1 まで落ちていました。スマートフォンでは幕を全体に濃く (0.72〜0.94) し、背景画像を 3px ぼかして色と形だけを残します (最悪条件で 8.3:1)。デスクトップの幕も、4 行タイトルの 1 行目が掛かる位置を濃くしました (0.30→0.42、34% 位置 0.60→24% 位置 0.80、最悪条件 4.75:1→11:1)。記事カードのタイトル帯は不透明度 0.68・ぼかし 8px から 0.86・14px にし、写真の下側は帯へ向かって暗くなります (全画面幅)。スマートフォンの Spotlight は、切り抜かれた見出し画像の文字がタイトルの横で読めてしまうため、サムネイルを暗く・ぼかして表示します。
- スマートフォンの記事カードの縦の配分を見直しました。画像は高さ 180px 固定からカード幅の約 62% (390px の端末で 222px) に広げ、タイトル帯は 3 行分の最低高さをやめてタイトルの行数に合わせます (2 行タイトルで帯の下に約 21px の空きが出ていました)。「要約を準備中」のカードは、バッジ・出典行とシェアボタンを横に並べ、画像より下の高さを 80px から 62px に詰めました。シェアボタンのタップ領域 (44px) は変わりません。カードは角丸 12px・影付きにし、カード間の余白を 14px から 20px に広げました。カードの幅 (358px) は変えていません。
- デスクトップの記事カードで、3 行で省略したタイトルの下に 4 行目の上端が見えていた表示を直しました。
- 記事カードを押すと元記事 (外部サイト) へ直接移動する場合があった問題を直しました。AI 要約がまだ無い記事には記事ページ `/e/<id>/` を作らず、カードを元記事へリンクしていたためです (2026-08-25 の thin content 対策)。要約待ちの記事にも記事ページを作り、Spotlight・Top 3・記事カード・関連記事・Ticker など、サイト内のカードとタイトルは常に本サイトの記事ページへ移動します。要約待ちのページは、タイトル・出典の抜粋・「元記事を読む」を表示し、要約が届くと同じ URL に要約が入ります。要約待ちのページにも、他の記事ページと同じ位置に注意書きを 1 つ出します。ただし AI が作った文章はまだ無いので、「AI 生成の要約」とは書かず、「このページに AI 生成の要約・解説はまだありません。表示しているのはタイトルと収集元の抜粋で、元記事全文の転載・翻訳ではありません」と実態を書きます (抜粋が無い記事は「タイトルだけ」)。検索エンジン向けには常に `noindex, follow` で sitemap に載せず、広告枠も出しません。データから削除済み (`dropped`) の記事と、アーカイブ月ページだけに残る cold 記事は、従来どおり元記事へリンクします。RSS・JSON feed の項目リンクは変えていません。朝ダイジェストと主要更新 (`/updates/`) は、従来どおり要約のある記事だけを載せます。記事 ID の転送表の決め方も変わりません。`scripts/publisher-impact.ts` が参照する `web/src/lib/**` を変えたため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- 収集した記事に読めない文字 (U+FFFD) が 1 つでも入ると、Publisher が data commit を出せなくなる不具合を直しました。2026-12-25 は記事 1 件のためにデータ検査が失敗し、2026-12-24T23:31Z を最後に data commit が止まりました。feed と記事ページは UTF-8 として読むため、別の文字コードのページ、途中で切れた多バイト文字、配信元が既に持っていた U+FFFD は、検査なしでタイトルと抜粋に入っていました。この文字と、絵文字などが文字数の上限で半分に切れた残りを、取り込み時 (タイトル、feed の抜粋、記事ページの抜粋) と、`data/index.json`・月別 archive へ書き出す時の両方で取り除きます。書き出し時にも取り除くので、要約 cache など他の経路から入った文字や、既に archive にある文字も、次の Publisher 実行で消えます。記事ページの抜粋は、U+FFFD が本文の 2% を超える場合は文字コードの読み違いとみなし、取得できなかったものとして feed の抜粋を使い続けます。データ検査 (`tests/data-schema.test.ts`) は緩めていません。本文 shard (`data/bodies-*.json`) は対象外です。`harness/**` と `worker/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- 読めない文字 (U+FFFD) と、半分に切れた絵文字などの残りを、本文 shard (`data/bodies-*.json`) へ保存する前にも取り除くようにしました。2026-12-25 の修正は `data/index.json` と月別 archive だけが対象で、AI 解説本文と記事対話は対象外でした。本文と対話にこの文字が 1 つ入ると、同じデータ検査 (`tests/data-schema.test.ts`) で data commit が止まります。Publisher が生成済みの本文と対話を KV から取り込む時 (`mergeBodies`) に取り除き、本文が文末まで書かれているかの判定と対話の検証は、取り除いた後の文字列で行います。取り除くと発言が空になる対話は保存せず、本文だけを保存します。保存済みの本文と対話は書き換えません。データ検査は緩めていません。`worker/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- CI の e2e を不安定にしていたメニューと検索の不具合を直しました。(1) メニューを閉じた直後、スクロール固定の解除とフォーカスの復帰が 1 フレーム以上遅れ、すぐ開き直すとメニューが消えることがありました。閉じると同時に復帰します。(2) ページの script が読み込まれる前にメニューを押すと反応が失われていました。押したことを覚えておき、準備ができしだい開きます。(3) 幅 720px 以下でスクロール中にメニューから検索を開くと、検索欄が画面の外 (ページ先頭) に出ていました。画面内に表示し、読んでいた位置も保ちます。あわせて e2e は、記事カードの外部画像と favicon を実サイトから取得せずローカルの画像で返すようにし、外部サイトの応答速度で timeout しないようにしました。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- 同じ URL を 2 つの収集元が配信する記事 (openai-blog / openai-news、github-blog-ai / github-copilot、qiita-copilot / qiita-vscode など) で、記事 ID が収集のたびに入れ替わり、それまでの `/e/<id>/` が 404 になる問題を直しました (2026-11-20 以降の main data 履歴で 78 URL)。Publisher と archive の統合は内容を新しい方から取りつつ、ID・収集元・収集元が決めるカテゴリーを既に公開済みの行に固定します。既存の旧 ID は `scripts/generate-entry-id-redirects.mjs` が生成する対応表 (`web/redirects/entry-id-redirects.data.ts`。古い Pages Functions バンドラは JSON の import 属性を解釈できないため TypeScript モジュールとして生成) で、ページが無い場合だけ現 ID へ 301 します。`harness/**`、`worker/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の手順が必要です。
- 要約待ちの記事が減らず、Worker Health が 2026-12-24 19:01 JST から毎回失敗していた問題を直しました。要約 Worker は止まっておらず、出来上がった要約を Publisher が KV から読み戻せていませんでした。1 回の実行で読み戻す要約は 35 件までで、main に残るのは data commit をした実行が読んだ分だけでした。この日は data commit を 2〜3 時間に 1 回へ間引き、新着も 1 日 0〜27 件 (前日までの 6 日間) から約 270 件に増えたため、読み戻しが追いつかなくなりました。読まれなかった記事は要約が無いものとして再投入され、出来ている要約まで作り直していました。読み戻しの上限 `KV_LOOKUP_CAP` を 35 から 300 に上げ、待っている記事をすべて確認してから、足りない分だけを投入します。要約の確認は従来どおり同時に 35 件までです。あわせて、Worker Health のエラー文に考えられる原因を並べました。KV の確認が上限で止まっていればその上限を先に、そうでなければ Queue の配信停止・大量の新着・release による要約の無効化を挙げます (判定の閾値は変えていません)。`worker/src/**` と `scripts/run-publisher.ts` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。release の時点で main に反映されていない要約は作り直しになります。そのため Worker Health は、release 後の最初の data commit から次の data commit まで失敗し続けることがあります。
- 料金やプランを扱う一部の日本語記事に、AI 要約がいつまでも付かない問題を直しました。原因は要約の検証 (commercial plan の grounding) で、出典に「日本語」「日本円」「米国太平洋時間」や、プランと関係のない文脈の国名があると、それをプランの対象地域とみなして要約にも同じ国名を要求していたことです。該当の 4 記事は毎時 enqueue されては検証で落ち、job が DLQ へ送られていました (2026-12-23 実測: 24 時間で DLQ 72 件、成功 3 件)。国名は、言語・通貨・時間帯の一部ではなく、プランや料金の語の近くにあるときだけ対象地域として扱います。インド向けプランのように対象地域が明記された記事には、従来どおり地域・プラン・料金の記載を要求します。
- 要約 Worker (`tech-dashboard-summarizer`) の失敗時の動きを変えました。検証で落ちた要約を作り直すとき、何が落ちたかをプロンプトに添えます。作り直しても検証を通らない要約は KV に保存せず、job を DLQ へ送らずに ack し、`/health` の `issue` に `status: "rejected"` と理由コード (`commercial-plan-conflict:summaryJa` など) を残します。その記事は Publisher が次回以降の実行で再 enqueue し、落ちた URL には従来の retry と同じ 2 時間の cooldown がかかります。出力が空・JSON として読めない場合と API エラーは、従来どおり Queue の retry と DLQ の対象です。`harness/**`、`worker/src/**`、`worker-summarizer/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- 本番ヘルスチェック (`npm run health:prod`、Worker Health) が summary Queue の滞留を見るようにしました。`data/index.json` の要約待ち件数 (`summaryQueueBacklog` と cooldown 中の `summaryQueueCooldownCount` の合計) が 1 回の上限 `queueCap` を超えると警告、2 倍以上で失敗にします。2026-11-27 に Cloudflare の Queue が Paused になり backlog が 66〜87 まで積み上がった状態を、どこにもエラーが出ないまま見逃していたためです。
- 掲載から外れた記事が再び収集されたとき、月別 archive に保存していた AI 要約が、仮の文 (定型文やタイトルの写し) で上書きされる問題を直しました。2026 年 12 月だけで 9 記事、延べ 12 回起きていました。archive へ統合するとき、仮の文では保存済みの要約を置き換えません。保存済みの要約も、今の題名と抜粋に照らして検証し (不要な文の混入、出典との食い違い、原文の写し)、通った言語だけを残します。日英そろった新しい AI 要約が届けば、従来どおり入れ替わります。すでに失われた要約は、この変更では戻りません。`harness/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- 記事のタイトルに `<meta …>` や `<body>` のような HTML の書き方が入っていると、その記事の英語表示 (`?lang=en`) が 500 になることがある問題を直しました。Astro は属性値の `<` と `>` をそのまま出力するため、head を英語へ置き換える Pages Function がタイトルの文字をタグと読み違えていました。ブラウザーと同じ手順で head を読み (`web/functions/_shared/head-tags.ts`)、値の中の文字をタグとして扱わないようにしました。新しい `/en/` の URL も同じ処理を使います。`web/functions/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。

## 2026-12-24

### 変更

- 毎時の Publisher run が full reconciliation (typecheck、全 unit、Astro + Pagefind build、E2E、約 7 分) になっていた問題を直しました。bridge の Cron dispatch が input を送らず、`full_reconcile` の既定値 `true` を引き継いでいたためです。dispatch は `dry_run=false` と `full_reconcile` を毎回明示し、毎時は増分 gate だけ、02:17 UTC 以降の最初の dispatch だけ full reconciliation にします (同日に reconcile run が既にあれば繰り返さず、起動できなければ 08:17 UTC まで次の tick へ持ち越します)。`workflow_dispatch` の `full_reconcile` の既定値は `false` になり、手動の full reconciliation は `-f full_reconcile=true` の明示が必要です。収集・変更検知・data commit・effects flush はどちらの mode でも同じです。`.github/workflows/publisher.yml` と `worker/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。毎時 run は main への反映時点で増分になります (既定値の変更による)。bridge が full reconciliation を dispatch するのは bridge の deploy 後で、それまでの毎日の full reconciliation は GitHub 側の `17 2 * * *` schedule だけが担います。
- 公式ブログなどの新着記事が掲載されない問題を直しました。1 ソースの掲載枠 (既定 50 件) が埋まっていると、枠の選抜が重要度を最優先するため、まだ要約されておらず重要度が仮の 1 のままの新着は、要約済みで重要度 2〜3 の既存記事に必ず負けていました。掲載されないので要約もされず、重要度も付かないままでした (2026-12-23 時点で OpenAI Blog の最新掲載は 8 月 12 日、収集自体は成功)。各ソースの直近 7 日の新着を、枠の一部 (tier 1 は 40%、tier 2 は 20%、tier 3 は 10%) で先に確保し、残りを従来どおり重要度と鮮度で選びます。research カテゴリの上限 (120 件) でも同じ新着を先に残します。全体の上限 (2,000 件)、ソースごとの枠、1 回の実行で要約 Queue に送る件数の上限は変えていません。フィードに日付が無い記事と、要約の根拠ゲートを通らない記事は新着枠の対象外です。`worker/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。

## 2026-12-23

### 追加

- Home 右カラム (1181px 以上) の「主要な更新」で、各行をその場で開けるようにしました。閉じた行は 1 行のタイトルだけを表示し、開くとタイトル全文、2 行の要約、出典、「記事を開く」リンクが出ます。開くのは同時に 1 行だけで、マウスはホバーで開いて行から離れると閉じ、タップと Enter / Space は行のボタン (`aria-expanded`) で開閉し、Escape で閉じます。開いた行の高さは最も長い内容に揃えるため、行を切り替えても次の行がポインターの下からずれません。1180px 以下は従来どおりリンクの行です。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。

### 変更

- 全ページ共通の枠幅 (`--content-max`) を 1560px から 1680px に広げました。増えた幅は本文列に入ります (1920px 画面の Home でカード 3 列の各幅が約 267px から約 307px)。Header、パンくず、ページヒーロー、Footer は従来どおり枠幅に揃います。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- 左右レールの幅を配分し直しました。1680px の枠では左のカテゴリレールを 252px から 220px に狭め、右レールを 252px から 296px に広げて、Daily Summary と「主要な更新」のタイトルに幅を回します (Home、Status などレールのあるページ)。1181〜1359px は 216px / 240px で、本文列の幅は変わりません。記事詳細も同じカテゴリレールを使い、空いた幅は右レール (最大 360px から 392px) に入るため、記事の列幅は変わりません。
- 記事詳細のヒーロー画像を暗く半透明に表示するようにしました。白地に大きな文字が入った OGP 画像 (Qiita など) が、画像の下端に重なるタイトルパネルと競合していたためです。もともと暗い写真やロゴの見え方はほぼ変わらず、ヒーローの大きさも変わりません。
- 記事詳細の本文の読み幅の上限 (日本語 40em = 640px、英語 68ch) を外しました。本文・注記・記事対話 (ポコと TECH ガイド) は記事パネルの左右 32px ガターの間いっぱいに広がり、AI 要約と同じ幅になります。

### 修正

- Home の Daily Summary「今日 / 直近の主要な更新」が記事なしにならないようにしました。対象日の記事がすべて既定ミュートのレーン (例: Local Models の 1 件だけ) だと、カテゴリフィルターで全行が隠れて案内文だけの空パネルになっていました。対象日の行を先頭に置いたまま、表示中のレーンの行が 10 件に満たない間は、記事のある前の日から新しい順に補います (対象日の行は押し出しません)。補った行には出典の後ろに日付 (例: 12/19) を付け、見出しはすべて今日の記事のときだけ「今日の主要な更新」、それ以外は「直近の主要な更新」にします。同シリーズのリリースの「+N」まとめは同じ日の中だけで行います。あわせて右カラム (1181px 以上) では、このパネルを Daily Summary のグラフとカテゴリより上に移しました (CSS の order だけで、ホバー展開の動作は変わりません)。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- Home 右カラム (1181px 以上) の「主要な更新」で、タッチ操作のタップ直後にブラウザが送る擬似的なマウスのホバーを無視するようにしました。これがホバーとして扱われると、タップで開いた行がタップ自身のクリックですぐ閉じることがありました。あわせて、開いている行とは別の行をタップしたときに、その行が開かずに閉じたり、行が詰まって下の行が反応したりする問題も直しました。タップは必ず触れた行を開き、同じ行をもう一度タップすると閉じます。マウスのホバー展開とキーボード操作の動作は変わりません。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- 記事詳細 (1181px 付近) で、ヒーローが縦に長いと右レールが高さ 0 になって消える問題を直しました。右レールは最低 280px (固定時の高さがそれより小さい場合はその高さ) を保って内側でスクロールし、ページをスクロールすると従来どおり固定時の高さまで伸びます。
- 記事カードのフッターが 2 行に折り返したとき (先頭カードの 981px 付近)、シェアボタンの 44px の操作範囲が上の行の時刻に 4px 重なる問題を直しました。1 行のフッターは変わりません。
- Home をタブレット幅 (721〜900px) かつ高さ 900px 以下の画面で開くと、「次に見る Top 3」の見出しが固定フッターの下に隠れていた問題を直しました (幅 900px・高さ 844px で見出し下端が 897.6px、表示できる範囲は 806px まで)。この画面サイズでは、バナーのボタン 2 段を見出しの右に並べ、Ticker を 901px 以上と同じ 1 行 (ラベル・見出し・操作ボタン) にし、「今日見るべきもの」の上の余白を 901px 以上と揃えます。見出し下端は 771〜789px になります。Ticker の操作ボタンは 44px のままで、Spotlight の高さ 400px も変えていません。高さが 900px を超えるタブレットと、720px 以下・901px 以上の表示は変わりません。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。

## 2026-12-19

### 変更

- 全ページ共通レイアウト (`web/src/layouts/Portal.astro`) の `<head>` に Google Analytics 4 (測定 ID `G-2340PJKDVF`、gtag.js) を追加しました。測定 ID は `web/src/lib/site.ts` の `GA_MEASUREMENT_ID` に置き、本番のカスタムドメイン (`SITE_URL` の hostname) でだけ読み込むため、pages.dev・ローカルプレビュー・E2E からは送信しません。プライバシーページに「このサイトでは、利用状況の把握のために Google Analytics を使用しています。」の開示と第三者サービス欄を追加し、更新日を 2026-12-10 にしました。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- 記事詳細ページ (`/e/<id>/`) の枠幅 (`--content-max`) を 1680px から 1480px に狭めました。トップ・一覧ページの 1360px は変わりません。Header、パンくず、Footer は従来どおり各ページの枠幅に揃います。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- トップ・一覧ページの枠幅 (`--content-max`) を 1360px から 1480px に広げ、記事詳細ページと同じ幅に揃えました。全ページが 1480px の枠を共有するため、記事詳細ページ用の幅の上書きは削除しました。Header、パンくず、Footer は従来どおり枠幅に揃います。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- 全ページ共通の枠幅 (`--content-max`) を 1480px から 1560px に広げました。Header、パンくず、ページヒーロー、Footer は従来どおり枠幅に揃います。`web/src/**` の変更のため Publisher fingerprint が変わり、release 時は R-027 の consumer-first / bridge-last の手順が必要です。
- arXiv・Knowledge・用語集のレーンページ (`.layout.lane-layout`) が独自の 1240px 上限を持ち、Header・パンくず・ページヒーローと左端がずれていた問題を直しました。レーンページも共通の枠幅を使い、左レールが他の要素と同じ左端から始まります。
- 記事詳細で、本文 (`.ed-body-prose`) と記事対話・注記が記事枠の中央に寄り、見出しブロックや AI 要約と左端がずれていた問題を直しました。本文の読み幅 (日本語 40em = 640px、英語 68ch) はそのままに、見出し・AI 要約・AI 生成の注記・本文・記事対話が同じ左端から始まります。

### 修正

- 記事の画像で、内容と関係のないプレースホルダーを「画像なし」として扱うようにしました。対象は GitHub アバター (`avatars.githubusercontent.com`、Gravatar)、arXiv のサイトロゴ、GitHub ブログ / changelog の汎用バナー (`/changelog-social/`、テーマ既定画像、`generic-*` アップロード)、`og-default` / `opengraph-default` 画像です。判定は `web/src/lib/image-quality.ts` の 1 か所にまとめ、表示時 (index と archive の読み込み)、収集時 (`normalize`)、Publisher の og:image 処理で共通に使います。これまで 60px のアバターなどが高さ 320px のヒーロー枠に引き伸ばされ、ぼやけていました。
- GitHub Releases の記事は、投稿者アバターの代わりにリポジトリのソーシャルカード (リポジトリページの og:image) を使うようにしました。取得はリポジトリごとに 1 回で、同じリポジトリのリリースすべてで共有します。
- Publisher の og:image 取得を `worker/src/og-image.ts` に移して改修しました。1 回の実行あたりの上限 `OG_BUDGET_PER_RUN` を 1 から 24 に上げています (同じホストへは 4 件まで)。取得の失敗は種類 (blocked / timeout / no-image / low-quality / http-error / network) ごとに `og.v1` へ記録し、種類に応じた待ち時間 (最初の再試行は 6 時間〜30 日後で、失敗するたびに倍、上限 30 日) の後で再取得します。一度失敗した URL を二度と取得しない以前の動作はなくなりました。YouTube 記事には動画 ID から組み立てた `i.ytimg.com` のサムネイルを使い、arXiv の記事ページは取得しません。データを壊す恐れのあった `npm run ogp:backfill` (`scripts/fetch-missing-ogp.mjs`) は廃止しました。
- 毎時の Publisher の全件検証 (full reconcile) が、公開するデータの中身しだいで `tests/web-sitemap.test.ts` で止まる作りを直しました。このテストは「本文つきで index 条件を満たす hot 記事」「本文なしの hot 記事」「本文つきの release 記事」などが公開データに 1 件以上あることを前提にしていましたが、条件を満たす hot 記事は 0〜1 件を行き来しており、0 件の時間帯は公開が止まります (2026-11-30 に約 10 時間)。ページ単位の判定は、本文あり・本文なしの記事を 1 件ずつ選び、tier・lane・公開保留を付け替えたコピーで確かめるようにしました。同じ全件検証で走る `tests/e2e/publisher.spec.ts` も同じ hot 記事を必須にしていたため、到達確認は詳細ページを持つ任意の hot 記事で行い、sitemap の期待値は選んだ記事が条件を満たすかどうかに合わせるようにしました。判定ルール自体と sitemap の出力は変えていません。

## 2026-12-02

### 変更

- 「Deploy Workers」の environment `cloudflare-production` から承認者の設定を外し、手動実行すると承認待ちなしで deploy が進むようにしました (実行できる branch は main / develop のまま)。人の確認は main への merge 前の承認で行います。
- Home の補足文字 (右カラムの対象範囲の注記、Daily Summary の日付・バッジ凡例・保持期間の注記) を 12px に揃え、凡例は狭い幅で見出しの下へ折り返すようにしました。Ticker は Spotlight に加えて Top 3 と同じ記事も表示せず、右カラムの「過去7日」は英語表示で「Last 7 days」になります。

## 2026-11-29

### 変更

- Google AdSense の審査対策として、記事詳細ページ (`/e/<id>/`) を一律に検索エンジンの index 対象から外しました。要約と解説本文は短い抜粋から LLM が書いたもので事実確認をしていないため、人手で書いた・確認した内容が揃うまでは sitemap に載せず `noindex, follow` で配信します。ページ自体は従来どおり開けるので、一覧カード、フィード、外部からのリンクは 404 になりません。切り替えは `web/src/lib/detail-index-policy.ts` の `DETAIL_PAGES_INDEXABLE` 1 か所で、ページ単位の条件 (本文あり、release/changelog 以外など) はそのまま残しています。
- 全ページの `<head>` に AdSense のサイト確認用 meta タグ (`google-adsense-account`) を出すようにしました。広告 script は従来どおり同意後にだけ読み込み、この tag 自体は何も読み込みません。

## 2026-11-28

### 追加

- 要約が届かないときの切り分け用に、手動実行専用の読み取り診断 GitHub Actions「Diagnose Cloudflare」を追加しました。summary Queue と DLQ の滞留、KV の日別書き込み数 (無料枠の 1,000/日との比較)、summarizer と bridge の実行 status、summarizer のログを読み、Step Summary に結果と判定を出します。Cloudflare 側は何も書き換えません。token の権限が足りない項目は、その項目だけ `FAILED` と理由を表示します。

## 2026-11-27

### 変更

- Daily Summary のカテゴリ一覧で、長い名前 (例: OpenHands/OpenCode) がタブレット幅で切れないよう、スラッシュの後で 2 行目へ折り返すようにしました (最大 2 行)。
- リポジトリを GitHub organization `Studio344` へ移したため、Publisher の実行元チェック、bridge の OIDC 検証 (`PUBLISHER_REPOSITORY` / `PUBLISHER_WORKFLOW_REF`)、「Deploy Workers」の実行条件、本番ヘルスチェックとサイトのリポジトリリンクを `Studio344/tech-dashboard` に合わせました。「Deploy Workers」は target `bridge` で `update_dispatch_token` を選ぶと、environment secret `DISPATCH_TOKEN` を bridge の `GITHUB_DISPATCH_TOKEN` として登録します。
- bridge の OIDC 検証で、`sub` を GitHub の immutable subject 形式 (owner ID と repository ID 入り) で照合するようにしました。期待値は `PUBLISHER_OIDC_SUBJECT_PREFIX` で設定し、未設定の bridge は `/health` が `503 bridge-misconfigured` を返します。移管後のリポジトリが immutable subject を使っていたため、Publisher が bridge で 401 になっていた問題を直します。

## 2026-11-26

### 追加

- 要約・本文・記事対話の生成を Anthropic Claude API (`claude-opus-5-5`) だけで行うようにしました。GitHub Copilot 経由の呼び出し、Copilot 用の認証スクリプト (`auth:setup` / `auth:rotate` / `auth:device`) とモデル確認 (`worker:models`) は廃止しました。各 Queue consumer には `ANTHROPIC_API_KEY` secret が必須で、未登録の間は job が明示エラーで retry し、consumer の `/health` が `ok: false` と `configError` を返します。モデル設定は `claude-` で始まる ID だけを受け付けます。
- Worker 3 本 (`tech-dashboard-summarizer`、`tech-dashboard-body`、`tech-dashboard-harness`) の deploy と `ANTHROPIC_API_KEY` の登録を、手動実行専用の GitHub Actions「Deploy Workers」から行えるようにしました。フォークからの PR や通常の push では動かず、secret は保護ルール付きの environment `cloudflare-production` に置きます。

### 変更

- 本番の要約 Worker と本文 Worker のモデルを `claude-sonnet-5-5` に変えました (各 `wrangler.toml`)。毎時の生成コストを抑えるためです。ローカルの collector とバックフィル系スクリプトのコード既定は `claude-opus-5-5` のままです。

## 2026-10-08

### 修正

- 同じ記事を複数の公式feedが収集してcanonical URLの勝者IDが変わっても、Publisherとdata migrationが保存済みのAI解説本文・6発言対話・model・生成日時を新IDへ引き継ぐようにしました。異なる有効な保存記録が衝突した場合は公開を停止し、保持対象外の記事だけを従来どおり削除します。旧単一ファイルからの自動復元は行いません。

## 2026-10-07

### 変更

- AI解説本文を記事IDの決定論的hashで4つのJSON shardへ分け、合計18MB (hard 20MB)・各shard 9MB (hard 10MB)の別々の容量gateで保持するようにしました。初回のPublisher runは同一main SHAの既存本文と会話をlosslessに4 shardへ移し、旧単一ファイルは復旧用に凍結して残します。Web、Publisher、CI、migrationは4 shardの完全性とindexに記録したSHA-256を照合し、初回移行後は容量不足による旧9MB除外をbounded Queueへ戻します。
- 本文保存の容量上限で生成対象から除外中の記事がある場合、Status で本文待ちの合計と除外件数を分けて表示し、全件が一定時間で処理されるかのような見込み時刻を表示しないようにしました。`/metrics.json` の本文 Queue ETA も数値ではなく `null` にします。

## 2026-09-29

### 追加

- 主要情報の汎用的な新着追跡として、Node Publisherが初回は既存記事を基準点にし、以後の要約済み実効重要度 High (3/3) だけを月別append-only履歴と単調増加cursorへ記録するようにしました。JSON manifestと月別履歴は`/updates/`（cursorは初期値`"0"`を含む10進文字列）、RSSは最新100eventを`/rss/major.xml`で配信します。SEO向けnoindexは閲覧可能記事の追跡を止めません。外部サービスへの自動投稿はまだ有効化していません。
- 記事詳細、Timeline・Knowledge の記事カード、Home の Spotlight にシェア操作を追加しました。コンパクトな Top 3・Ticker・一覧行は記事詳細から共有できます。利用可能な端末では共有シートを開き、非対応時は表示言語を保持したタイトルと記事URLをコピーします。コピーも拒否された場合は、手動で選択・コピーできるダイアログを表示します。

### 変更

- 旧body consumerが新版jobのfingerprintを転記して生成した旧配役の対話を、新PublisherがPoko対話として取り込まないようにしました。body consumerのコード由来の会話revisionを検証し、通常本文・既存本文への追加の両方で旧cacheを拒否します。本文と保存済みのJA/EN6発言は保持し、欠けた対話は共有Queue枠内でboundedに修復します。通常の旧consumer drainは維持し、会話promptだけの変更に限る代替安全条件は別承認が必要です。
- 記事詳細の幅配分を CSS viewport に合わせました。狭いデスクトップ・パネル幅では記事を中央の読みやすい単列へ寄せ、Categories はヘッダーと記事のカテゴリ導線から引き続き利用できます。1181px 以上では本文の読み幅を保ったまま右の目次・出典情報を表示し、広い画面では右レールを段階的に広げました。ポコとTECHガイドの対話見出しがサイトヘッダーと重なる問題や、レールと目次がスクロール時にヘッダーへ隠れる問題を直し、狭い画面のパンくず・関連トピックと目次の操作面も広げました。丸い↑ボタンは記事を読んでいる間も画面右下の同じ位置に表示し、本文やレール上に重なっても操作できます。mobile tabbar・記事のfooterは固定の間隔で避け、メニュー等のモーダル操作中だけ隠します。日本語の操作名は「ページ上部へ」、英語では「Scroll to top」です。
- 記事詳細の日本語・英語の AI 解説を左揃えの読書カラムへ整え、過度な字間伸長を解消しました。出典・公開日時・重要度は見出し直下で確認でき、関連トピックは読める表示名と全件開示へ、比較指標と収集記録はキーボードでも開ける記事情報へ整理しました。カテゴリ内での重要度比較も表示中の重要度と同じ尺度に揃え、要約の生成状態と元記事への確認導線は本文近くに残しています。
- develop向けPRとdevelop pushのCIは、同じremote main SHAから取得した生成dataをunit、Web build、E2Eで共有します。mainの36時間鮮度ゲートを維持し、PRが変更した生成dataは上書きせず拒否します。
- 記事末尾のAI対話を、ポコの選ばれた非公開デザイン参照の特徴から描き起こした試作SVGと、TECH Dashboard 独自の「TECHガイド」で見せるようにしました。参照画像そのものはサイトへ配置しません。対話欄では制作過程でなくAI生成と記事の要約・収集情報をもとにした内容であることを簡潔に説明し、狭い幅では絵の下の全幅に配置して日本語の語中分断を防ぎます。スマートフォンでも両方のキャラクターを表示し、対話の読み幅を保ちます。既存の保存済み台本と記事の事実は変更せず、旧配役への明らかな呼びかけのみ表示時に調整します。今後の対話生成も新配役に合わせます。

## 2026-09-17

### 変更

- Publisher を Cloudflare Cron Trigger から起動する仕組みを追加しました。GitHub の予約実行はこのリポジトリで大きく遅延・間引きされ、毎時の予定が 1 日 5〜9 回しか動かず、サイトの更新が平均 3 時間おきになっていました。bridge Worker が 30 分ごとに最新の Publisher 実行を確認し、実行中でなく 50 分以上経っていれば GitHub に実行を指示します(約 1 時間に 1 回)。GitHub のトークン(`GITHUB_DISPATCH_TOKEN`、このリポジトリの Actions 読み書き権限)を Worker に登録すると有効になり、未登録の間は何もしません。

## 2026-09-15

### 変更

- 2026-09-14 に入れた Publisher の起動時刻変更(毎時 13 分・43 分、1 回あたりの上限半減、収集バッチの 30 分切り替え)を取り消し、変更前の設定(毎時 0 分、上限 35、1 時間ごとのバッチ切り替え)に戻しました。変更後 9 時間で定期実行は 1 回しか起動せず、変更前の 2 週間の起動時刻も 0〜59 分に均等に散っていたことから、原因は毎時 0 分の混雑ではなく GitHub の予約実行そのものの遅延と間引きだと判断しました。上限を半分にしたまま起動回数が増えないと処理量だけが落ちるため、元に戻しています。起動を Cloudflare の定期実行へ移す対応を別途進めます。

## 2026-09-14

### 変更

- Publisher の定期実行を毎時 0 分から、毎時 13 分と 43 分の 1 時間 2 回に変更しました。毎時 0 分は GitHub の予約実行が最も混み合う時刻で、2026-08-30 以降は 1 日 24 回中 5〜9 回しか起動せず、サイトの更新が平均 3 時間おきになっていました。Worker Health の失敗 27 件のうち 18 件はこの間隔超過が原因です。1 回あたりの本文・要約の投入上限と記事本文の取得上限は半分にし、1 時間あたりの処理量を据え置いたうえで、Cloudflare KV の 1 日あたり書き込みが無料枠を超えないようにしました(実行回数 × 上限を 900 件以下に固定するテストを追加)。収集ソースの 6 バッチも 30 分ごとに切り替え、同じ時間帯の 2 回の実行が同じソースを取り直さないようにしています。

### 変更

- 記事詳細の「ソラと博士の読みどころ」から登場人物紹介のカードを削除し、スマートフォンでの読みやすさを直しました。375px 幅の実測で、対話の文字は 13.5px・本文幅 241px(1 行 約 18 文字)と、記事本文の 16.5px・305px より小さく、さらに発言ごとにアバター分だけ左右へ字下げされて視線の起点が動いていました。スマートフォンではアバターを名前の行に移して吹き出しを全幅にし、文字を 15.2px・行送り 1.85 に広げています(1 行 約 22 文字)。デスクトップ表示は従来どおりです。

### 修正

- 要約 Worker のフォールバック末尾に指定していた `claude-sonnet-4.6` が API から提供されなくなっており、gpt-5.6 系が一時的に失敗した実行で打つ手がなくなっていました。要約自体は前段のモデルで生成できていましたが、Worker の死活確認が 1 日 2 回ほど 503 を返し、Worker Health ワークフローが 2026-09-04 以降 108 回中 18 回失敗していました。フォールバックを `claude-sonnet-5` に更新し、コード既定値と許可リスト、ドキュメントの記載も揃えました。あわせて `npm run worker:models` を追加し、設定したモデルが API に存在するかを確認できるようにしています(`COPILOT_PAT` 未設定時はスキップ)。

(なし)

## 2026-09-13

### 変更

- 記事本文抽出レーン(毎時 40 件)の取得順を、本文の生成対象に合わせました。レーンを live 集合の確定後(per-source / category cap と INDEX_LIMIT の後)に移し、その実行で本文 job になる記事を本文パイプラインと同じ入力(retention・committed bodies・前回 pending・`BODY_LOOKUP_CAP`・同一時刻)で先に選定し、KV に本文が既にある記事(取り込みのみで再生成されない)を除いて取得したうえで、選定結果を `preferredCandidateIds` としてパイプラインに pin します。取得した記事がそのまま生成対象になり、先読みした KV はパイプラインが再利用するため bridge リクエストは増えません。その後に新着、要約済みだが抜粋が薄く本文の根拠ゲートを通れない記事(無制限の backlog でも新着を飢餓させない順序)、既存 backfill の順です。これまでは取得枠が最新のフィード項目に使われ、本文は 200 字前後の説明文から約 330 字で生成され続けていました。health に `excerptFetchPrioritized` / `excerptFetchUnlockable` / `excerptBodyBatchPinned` / `excerptBodyBatchEnqueued` を追加し、data-schema 検証に整合性ゲートを足しています。
- Worker の deploy 鮮度ゲート `npm run worker:freshness` を追加しました。Queue consumer(`tech-dashboard-summarizer` / `tech-dashboard-body`)と Free bridge の最新 deploy が、ソースの最新 commit より古い場合に失敗します。2026-08-13〜09-04 の間 consumer が未 deploy のまま放置され、対話生成・本文長の改善・GPT-5.6 チェーンが本番に届いていなかった見落としの再発防止です。リリース手順(README)に手順 0 として組み込みました。

## 2026-09-04

### 修正

- 日本語のタイトルや語句で検索したときに、その記事自体が 1 件も出ないことがある問題を修正しました。検索インデックスは記事本文と別にクエリを分割するため、ラテン文字と日本語が混ざった長いタイトルでは分割位置が食い違い、当の記事に到達できませんでした。長い日本語クエリでは語句単位の窓(`web/src/lib/search-relaxation.ts`)でも検索し、結果を追加候補として連結します。掲載中の日本語タイトル 60 件で実測し、自記事に到達できる件数が 49 件から 58 件に増えました。既存の完全一致判定が候補を絞るため、無関係な記事が上位に来ることはありません。
- 記事本文抽出レーン(2026-09-03 リリース)が `contentSnippet` を記事本文で置き換えた結果、Publisher の fail-closed 検証がその本文からカテゴリを再導出して不一致(github-changelog: tech-news → copilot)を検出し、毎時公開が停止した問題を修正しました。収集時のフィード文を `feedSnippet` として保持し、キーワードフィルター・カテゴリ・重要度・Knowledge 適格性はフィード文で評価します(記事本文はモデル入力専用)。Worker / 移行 / 検証が同じ評価器を共有するため、既存データの移行はありません。修正前に本文化された entry(フィード文を持たない 10 件)は「検証不能」として保存済みのカテゴリ・Knowledge 判定を維持し、次回フィードを再収集した時点でフィード文を補完します。

## 2026-09-03

### 追加

- 収集時に元記事ページ本文を取得して抜粋(`contentSnippet`)にする「記事抜粋レーン」を追加しました。フィードの説明文は 100〜300 字が大半で、抜粋量に比例する本文長バンドが約 330 字で頭打ちになっていたため、記事ページの主要テキストを決定論的に抽出し(`<article>`→`<main>`→本文、ナビ・フッター・スクリプト除去、30 字未満の行を除外)、収集側と本文生成側で共有する 900 字上限に揃えます。毎時 40 件まで(新着優先、その後は既存記事を新しい順に backfill)、試行結果は `excerptOrigin` として記録し失敗を毎時再試行しません。取得失敗時はフィード説明文を維持します。
### 変更

- サイト監査 第 2 弾(表示側)。読者に不要な内部情報と紛らわしい表示を整理しました: サムネイル隅の取得元トークン(og / media)を非表示に、クエリなしで /search/ を開いたときに検索パネルが自動展開して見出しを隠す挙動をやめ(「検索を開く」で開く。?q= やタグからの検索リンクは従来どおり即座に開く)、Status の「匿名いいねの設定状態」からシークレット名の一覧を撤去、About の仕組み説明を内部フィールド名・KV・commit 等を使わない読者向けの 4 ステップに書き直し、編集方針の広告記述を About / Privacy と同じ「掲載しています」に統一し見出し横の「59 sources」を削除、記事詳細の重要度が「重要度 重要度 Info」と二重に見える問題と凡例の英語固定を修正、要点を再掲するだけだったプルクォートを廃止、Daily Summary の注記から内部用語(JST ライブ / archive / 保持ポリシー / lanes)を除き 0 件のときは凡例を出さない、ブラウザタブの記事タイトルで出典名が「Anthropic Engineeri…」と語中で切れる問題と日付のみの記事に「00:00 UTC」が付く問題を修正、arXiv のフィルターチップにモバイルでも分野の意味が分かる title を付与。
- 旧世代の AI 解説本文に自動付与していた見出し「概要 / 詳細 / 背景 / 今後の展望」を廃止しました。段落の位置だけから導いた見出しは内容と一致しないことが多く、全記事が同じ目次になっていたためです。見出しと目次は本文が「## 」で持つ場合のみ表示します。
- サイト監査(UI/UX・内容・内部情報露出)の第 1 弾として、読者に不要な運用情報を全ページから取り除きました。フッターの「batch 2/6 · sources 10/10 · summary 6 · body N pending · harness v0.1 · powered by Astro + Claude Opus」は「正常に更新中 · 更新 2h ago」のような平易な状態表示だけに整理し(詳細は /status に集約)、ヒーローの稼働表示も「index 更新」等の内部用語を排して「更新」に統一。要約未生成カードは「要約を準備中」の一語だけを示し、キュー状態の説明と /status への誘導を外しました。記事詳細の「Queue に投入済み」、カテゴリのトレンド注記(`data/stats.json`・vivid)、アーカイブの hot/warm/cold・snapshot・artifact 説明も読者向けの言葉に置き換えています。
- 日付見出し(TODAY / YESTERDAY / SAT, AUG 29)と 2 ページ目以降の見出し「Entries」を日英切替対応にしました(JA では「今日 / 昨日 / 8月29日(土)」「記事一覧」)。
- モバイルのカード表示を改善しました: 日本語タイトル・要約の不自然な折返し(word-break: keep-all)を解消し要約を 5 行まで表示、重要度ピルが「重要 / 度 / Info」と折れないよう固定、理由ラベルは省略せず次の行に折返し、Status ページの「最新記事」ラベルとカテゴリ一覧の内訳チップの文字欠けを修正。
- 右レールの「Trending topics」から #release / #changelog / #news / #bug-fix などの記事種別タグを除外し、話題のタグだけを表示するようにしました。

### 修正

- 生成コンテンツの品質(サイト監査 第 2 弾)。要約・本文・対話の生成契約と品質ゲートを見直しました: ①日本語記事の見出しは著者の原題をそのまま使い(AI による言い換えを禁止、既存 116 件は原題に戻す)、英語見出しは要約の切り詰めではなく自然な英語ヘッドラインを生成、②本文・対話が「抜粋」「収集元」「既存の要約」「タグ」など生成材料に言及することを禁止し、タグを事実として渡さない、③ソラ×博士の対話は記事ごとに 3 種類の会話の型を使い分け、「簡単に言うと」「それって何が嬉しいの？」等の決まり文句を禁止、④リリースノートの要約は「バグ修正や安定性の改善」だけを不可とし具体的な変更点を必須化、⑤要約に git トレーラー・「Read the full article」・「appeared first on」などのフィード定型文や、ハングル等の他言語スクリプトが混入した場合は不正として再生成、⑥「The post … appeared first on …」だけの抜粋は本文の根拠として認めない。既存データは `scripts/reconcile-content-quality.mts` で整合(原題復元・汚染要約の再生成・根拠不十分/材料言及の本文の再生成)。

### 修正

- タイムライン後方ページなどで cold tier の記事カード(約 215 件)のタイトルが元記事へ直接遷移していた問題を修正しました。cold 記事にも記事詳細ページを生成し(`noindex, follow`・sitemap 非掲載)、タイトルは常に本サイト内へ遷移します。アーカイブ専用の cold 行(route 非生成)はアーカイブ月ページで従来どおり元記事リンクを維持します。要約が存在しない記事(素材不足の RC リリース等)のみ、引き続き元記事へリンクします。

- 毎時 Publisher が 2026-08-30 以降、チャット graft 数を含む `bodyMerged` がルックアップ数の不変条件を超えて全 run 失敗していた問題を修正しました。telemetry に `chatLookupCount` を追加し、不変条件を「bodyMerged ≤ bodyLookupCount + chatLookupCount」に拡張。あわせて chat graft の毎時上限を 20→120 に引き上げ、backfill 済み全記事の対話表示が約 1 日で行き渡ります。
- gpt-5.6 生成の本文が約 330 字と短かった問題に対応しました。原因はモデルではなく、出典抜粋量に比例する長さ制限(捏造抑止)に対して収集抜粋が 280 字に切り詰められていたこと。収集上限を本文生成側の予算と同じ 900 字に引き上げ、豊富なフィードは正当に 540〜900 字の本文を得ます。既存の短文 133 件は削除し(`scripts/prune-short-model-bodies.mts`)、毎時パイプラインが再生成します。

### 変更

- デスクトップ表示(768px 以上)の全体密度を 90% に引き締めました(ユーザーフィードバック「ブラウザ倍率 90% がちょうどいい」)。モバイルはタッチターゲット契約を維持するため 100% のままです。

- 記事カードのタイトルが常に本サイトの記事詳細ページ(要約ページ)へ遷移するようになりました。従来は公開ゲート未承認(hold)の記事だけタイトルが元記事へ直接遷移していましたが、hold 中の記事にも詳細ページを生成し(`noindex, follow`・sitemap 非掲載)、ゲートは検索エンジンへの公開制御(index 可否と sitemap の段階解放)に専念します。要約未生成・cold/dropped の記事は引き続き元記事へリンクします。
- モバイル表示でカード footer の「元記事」「記事詳細」ラベルが「元…」と省略される問題を修正しました。タグが多い場合はリンク pill が潰れず折り返して次の行に配置されます。

### 追加

- 記事の AI 解説本文に完結性ゲートを追加しました。文の途中で切断された本文(旧生成設定の max_tokens 枯渇由来、index 対象の 16.9% で実測)は本文なし扱いとなり、ページは noindex のダイジェスト表示に退避、毎時パイプラインが現行モデルで自動再生成して復帰します。新規生成時も切断出力は保存前に拒否します。
- 記事詳細ページに「ソラと博士の読みどころ」を追加しました。固定の編集部キャラクター 2 人(ソラ: AI とテクノロジーに興味津々の初心者、博士: なんでも知っているやさしいテック博士)が、その記事について 3 往復のチャット形式で議論します。会話は記事の要約・収集メタデータだけを材料に生成され(新規事実の持ち込みと水増しは生成時と保存時の二重ゲートで拒否)、AI 生成である旨を明示します。既存記事へは KV 経由の backfill (`scripts/backfill-article-chats.mts`) と毎時 Publisher の chat-missing lookup lane で段階的に反映されます。
- 情報源に標準化団体公式の MCP Blog (`blog.modelcontextprotocol.io`) と Microsoft Research Blog を tier 1 で追加しました。どちらも登録前に実フィード検証を行い、Microsoft Research は AI/ML タイトル signal を必須とする title-scope keyword filter と `maxEntriesPerRun` で firmwide feed の noise を除外します。未検証の拡充候補と検証手順は `docs/source-candidates.md` に整理しました。
- `/editorial-policy/`(編集方針)ページを追加しました。情報源の選定基準、重要度と掲載順の基準、AI 要約の生成と品質管理、訂正・削除ポリシー、広告と編集の独立、お問い合わせ (`#contact`) を JA/EN で明文化し、ハンバーガーメニュー・フッター・About・sitemap から到達できます。
- release/changelog タイトルを version 形状で決定論的に分類する共有 module `web/src/lib/release-signal.ts` を追加しました(patch/prerelease/nightly = routine、x.Y.0 = minor、x.0.0 = major)。既存データの過大 importance を安全に降格する migration `scripts/rescore-release-importance.ts`(dry-run 既定・`--apply` 必須)も追加しています。

- production Web buildを1回だけ再利用し、desktop/mobileのHome判断面、検索、RSS/OPML購読発見、実404回復、optionalな要約待ち状態をローカル計測するPlaywrightジャーニーを追加しました。出力はstep条件・操作上限・document navigation列・viewport/scroll・route・失敗観測と、現行runだけの情報値である経過msを含む64KiB以下のJSONです。合否は到達性と複雑度だけで判定し、timingの履歴baseline保存、過去比較、delta警告・失敗は行いません。
- site-wide RSS、全カテゴリRSS、arXiv RSS、Knowledge RSSを重複なく一括購読できる静的`/feeds.opml`を追加しました。AboutのJA/EN購読actionと全ページのOPML autodiscoveryから利用でき、JSON FeedはRSSとしてbundleへ含めません。
- Knowledge専用レーンへ静的な`/rss/knowledge.xml`、ページ固有のRSS autodiscovery、JA/ENの購読actionを追加しました。feedはKnowledge画面と同じ公開可能なevergreen記事だけを、既存RSSの順序・上限・XML安全契約で配信します。
- Searchでcold tierの記事をtitleまたはtagから回収し、個別detail routeを復活させず、canonical URL由来のstable anchorを持つ月別Archiveへ遷移できるようにしました。結果は既存Pagefindのexact/category/tag/rankingへ追加的に合成し、JA/EN、source authority、一致理由を維持します。
- arXiv専用レーンへ静的な`/rss/arxiv.xml`、ページ固有のRSS autodiscovery、JA/ENの購読actionを追加しました。feedはHTMLレーンと同じarXiv membershipと公開可能要約の判定を使い、Research RSSにはarXivを戻しません。autodiscoveryのRSS名は各feed固有、JSON Feed名はsite-wideと明示します。
- live/warm の記事詳細、カテゴリ・タグ・月別 Archive と各ページネーションを実際の静的 route 生成条件から列挙する `/sitemap.xml` と、canonical Sitemap directive を持つ `/robots.txt` を追加しました。sitemap は重複・外部・query URL を拒否し、50,000 URL / 50 MB の上限を build 時に fail-closed で検証します。
- Homeと記事詳細へJA/EN別のOpen Graph・Twitter Card metadataとHomeのWebSite構造化データを追加しました。元記事画像が無い記事はrepository-ownedの1200x630 PNGを使用し、`?lang=en`ではPages Functionが静的本文を維持したままcrawler向けheadを英語へ局所化します。
- 日本語・英語の要約やタイトルが片言語だけ利用できる場合に、表示言語の出典を明示する共通 fallback 表示を追加しました。
- 日次サマリーと要約表示の品質契約を固定する unit test、responsive geometry を固定する E2E を追加しました。
- AI 要約待ちの記事へ、収集元の抜粋を「AI 要約ではない」と明示して表示し、元記事を開く前にも内容を判断できるようにしました。
- 検索結果へカテゴリ・タグ・タイトル・source・要約の一致理由、source authority、検索順位の比較基準を追加しました。
- 表示言語 (JA/EN) を `?lang=` の URL query として保持し、EN に切り替えて共有した記事・検索・カテゴリ URL がローカルストレージのない新しいブラウザでも EN を再現できるようにしました。日本語は既定のまま URL に param を付けません。
- About と Status に GitHub Issues への「問題を報告」導線と、稼働状態が ERR の場合の切り分けガイダンス (収集遅延は不具合ではなく、長時間の ERR や誤分類・翻訳欠落・壊れたリンクを報告対象とする案内) を追加しました。
- Status に、匿名いいね機能 (D1 binding・識別子署名用シークレット・Turnstile 検証シークレット・Turnstile 公開サイトキー) の設定状態を確認できる「匿名いいねの設定状態」カードを追加しました。値そのものは一切表示せず、boolean のみを返す読み取り専用 `GET /api/reactions/config` を progressive enhancement で読み、「設定済み / Configured」「未設定 / Not configured (未設定の項目を列挙)」「確認できません / Check unavailable (endpoint 未到達)」の 3 状態を区別して表示します。いずれも安全に degrade する任意機能として neutral tone で表示し、ERR/WARN 相当の色は使いません。
- bilingual `/privacy/`、version付きの明示的な広告opt-in、production custom-domain限定のAdSense gate、local設定消去、current-browser匿名いいね削除を追加しました。未選択・未知・壊れた・旧version・preview/pages.devはfail-closedで広告OFFとなり、閲覧・検索・Archive・RSS・JSON Feedは同意なしで利用できます。
- Google AdSenseのpublisher identityからauthorized seller recordを生成するroot `/ads.txt`を追加し、ID形式をbuild時にfail-closedで検証するようにしました。

### 追加

- Timeline に常時表示のカテゴリフィルターを追加しました。定常リリース・ツール固有の話題が多い Editor / Cline / Aider / Local LLM / Agent Frameworks の各カテゴリは既定でグレーアウト(非表示)になり、チップをクリックすると表示に切り替えられます(任意のカテゴリを非表示にすることも可能)。選択はこの端末の localStorage にのみ保存され、検索・カテゴリページ・RSS には影響しません。既定の非表示はサーバー描画時に適用されるため JavaScript なしでも機能し、非表示件数はフィルター横に明示されます。
- カテゴリ表示名「AI Editors」を「Editor」に変更しました(VS Code カテゴリと並んだときの重複感を解消)。
- Aider カテゴリを廃止し、既存記事(live 10 件 + archive 10 件)と収集ソース `aider-releases` を OpenHands / OpenCode レーンへ統合しました(オーナー決定)。唯一のソースが 2026-02 以降休眠でカテゴリ最少の 10 件だったため、独立レーンの価値がありませんでした。`/c/aider` は消滅し、タクソノミーは 13 カテゴリになります。
- Timeline の見出し「深掘り一覧 / Deep-dive timeline」を「記事一覧 / Articles」に変更し、カテゴリフィルターの説明文とタイムラインの節注記(自明な補助文言)を削除しました。
- 記事本文にセクション見出し(項目)と、見出しベースの目次を追加しました。既存の約 1,300 本文には位置と語彙シグナルだけから導出した構造見出し(概要/詳細に加え、キューが検出できた場合のみ 背景/今後の展望)を付与し、内容を誤ってラベル付けしないことを優先しています。右レールの目次は段落の抜粋ではなくセクション見出しを表示し、読んでいるセクションに追従します。Worker の本文生成プロンプトには「## 」で始まる記事固有の見出し行(3〜5 個)を必須とする契約を追加し、今後生成される本文は記事内容に即した見出しを持ちます(既存本文への反映は Worker 再デプロイ後の再生成時)。

### 変更

- パンくずリストをトップページ以外の全ページへ揃えました。従来は `/arxiv/`・`/knowledge/`・`/glossary/` にはあり、同じ階層の `/categories/`・`/status/`・`/about/`・`/archive/`・`/editorial-policy/`・`/privacy/`・`/search/` には無いという不揃いな状態でした。トップページはトレイルの起点なのでパンくずを持たず、それ以外のページはヘッダー直下の同じ位置に必ずトップへ戻るパンくずを表示します。e2e で固定しています。
- トップページのヒーロー右側の 3 カード(「できること」「収録中ソース」「更新頻度」)を、数値主体のタイルへ作り替えました。旧カードは h1 とタグラインが数カラム左で既に述べている内容を散文で言い直しており、事務的な印象の主因になっていました。新しいタイルは「掲載中 1837(現在の Timeline · arXiv レーン除く)」「日次 15(8/25 JST · 公開日基準、直近 14 日のスパークライン付き)」「収録ソース 55/59」と、他のページの PageHero メトリクスと同じ 数値 / ラベル / 母集団 の型で表示します。稼働状態はカードではなくタイル下の 1 行に移し、文言も /status・/about と同じ語彙(「定期収集が遅延 · index 更新 …」)に統一しました(収集頻度の説明はタグラインが担うため重複を削除)。統計が空・0 件・全ソース稼働などの状態は既存の表現へ安全に縮退します。
- トップ / カテゴリ / arXiv / Knowledge の各ヒーローの高さを揃えました。arXiv だけ className に `page-hero-top-level` が無く、メトリクスが 3 列 2 行ではなく 2 列 3 行になって 91px 高くなっていた(トップページより高い)ため、これを修正。Knowledge にも 6 つ目のメトリクス(直近 7 日)を追加して 3 ページとも同じ 6 メトリクス構成に統一し、カテゴリにもモバイル優先アクションを持たせてモバイルの構成を揃えました。ヒーロー見出しの件数チップはモバイルで非表示にしています(同じ数値がメトリクスに出ており、長いタイトルを 2 行に折り返させて高さを崩す原因になっていたため)。実測: デスクトップ 221/312/221 → 221/221/221(トップは 258 で最も高い)、モバイル 291/302/328 → 302/302/302。トップページで記事を前面に出す面すべてに適用しました。「今日 / 直近の主要な更新」ボードはミュート中のカテゴリの行を非表示にし、件数表示と行番号も表示中の行だけで数え直します(カテゴリを有効化すると、その行がランク順で現れます)。Spotlight・Top 3・見出しティッカーは既定ミュートのカテゴリを候補から除外します — これらは「今対応すべきもの」を示す枠であり、既定ミュートのレーンは定常リリースのノイズであるためです(該当記事は記事一覧とボードに残ります)。
- モバイルのカテゴリフィルターを、折り返した大きなピル(実測約 413px、画面のほぼ半分)から、Daily Summary の「Top categories + lanes」と同じ密度の 2 列グリッドに変更しました。13 カテゴリすべてとミュート状態がスクロールなしで一覧でき、ラベルはサイドバーと同じ短縮名に揃えています(完全名は title 属性で保持)。常時表示とページの横スクロールなしは維持しています。
- 記事詳細の本文が広い画面 (約 1,400px 以上) で左に寄って見える問題を修正しました。行長キャップ (約 45 全角字) された本文列がカード左端に張り付き、右レールとの間に大きな空白ができていたため、段落・引用・区切り・見出しからなる読書カラムをカード内で中央配置し、Playwright に中央配置とセクション見出しの回帰検証を追加しています。
- 記事詳細ページの本文タイポグラフィを読みやすさ優先へ引き上げました。本文をデスクトップ 16px・モバイル 15.5px へ拡大し、冒頭段落はカテゴリ色のアクセント border 付きリード段落(17px)として強調して、開いた直後に記事の要点へ視線が入るようにしました。
- 重要度バッジ・HOT 強調・重要記事グルーピングなどの表示を、保存済み importance ではなく実効 importance(`effectiveImportance`)で判定するようにしました。旧採点バグで importance 3 のまま残っている patch release(例: `Cline CLI v3.0.58` の「重要度 High」)が、データ移行や Worker 再デプロイを待たずに「Low」表示になります。
- cline-releases のモノレポ部品タグ(`sdk/core` / `sdk/agents` 等の slash 付きタグ)を title-scope の excludeKeywords で収集対象から除外しました。同一リリースで複数の近接重複カードが並ぶノイズを止めます(トップレベルの Desktop / CLI / SDK リリースは残ります)。既存の保存済みエントリは Worker 再デプロイ後のマージ時に同ルールで除去されます(LL-077)。
- 重要度採点の欠陥を修正しました。旧実装は "v1." / "v2." / "v3." の部分一致を major keyword として扱い、`Cline CLI v3.0.58` のような patch release を importance 3 に採点していました(live index の release の 78% が該当)。新実装は version 形状で判定し、patch/prerelease は importance 1 になります。Web 層のランキング・Featured・Top 3 も保存済みの過大 importance に依存せず routine release を decision 枠から除外します。
- AI 要約が未生成 (deterministic pending fallback のみ) の記事は、個別記事ページ `/e/[id]/` と sitemap から除外するようにしました(thin content 対策)。一覧・検索・カテゴリには引き続き表示され、リンクは元記事へ直接遷移し、要約が生成されると詳細ページが復活します。publisher-impact の detail upsert 判定も同じ addressability gate を共有します。
- AI 要約プロンプトを更新し、最初の節で最も具体的な変更点(機能名・数値・モデル名・範囲)、最後の節で誰に効くかを必ず述べる contract にしました。「〜が発表されました」だけの要約と「この記事は」等の定型導入を禁止し、importance の基準を patch/prerelease = 1 に明確化しました。
- 一覧カードの日本語要約を 2 行 clamp から 3 行 clamp に拡大し、文字サイズと行間をわずかに引き上げて、hover なしで要約全文を読めるようにしました(英語要約は 2 行のまま)。
- カテゴリページ `/c/[slug]/` に canonical URL と JA/EN の Open Graph / Twitter Card metadata を追加し、`/sample/article` に `noindex` を付与しました。
- Publisher jobのGitHub Actions wall-time timeoutを60分へ拡張しました。明示的なfull incremental-shadow bootstrap用の余裕だけを増やし、Astroの18分build・static file数・RSS resource guardは引き続き内部契約でfail-closedに維持します。
- Incremental shadow publishのR2 uploadに、開始件数と1件目・100件ごと・完了時だけを出すbounded progress diagnosticsを追加しました。各checkpointはread-back検証済みbyte数を表示し、uploadログ量がroute数に比例して無制限に増えないようにしました。
- Incremental shadowのcontent-addressed uploadは、HTTP 408/429/5xxや一時的なnetwork/read-back失敗だけを最大3回・1秒/2秒のbounded backoffで再試行するようにしました。metadata/digest不一致などのcontract failureは従来どおり即時fail-closedにし、数千object中1件の一過性R2 502でactivation全体が失敗する再発を防ぎます。
- Incremental shadowのR2 upload検証を、edgeで変化し得るHEADの`etag`/`content-length`比較から、認証済みGETで実bytesを読み戻してbyte数とSHA-256を再計算する方式へ変更しました。PUT時のFixedLengthStream、R2 checksum、content-addressed key、activation前のfail-closed検証は維持します。
- Incremental shadowのR2 uploadを、bounded validation streamからCloudflare `FixedLengthStream`へ接続する既知長streamへ変更しました。最大5MiBのroute objectをWorker内でbufferせず、R2 SHA-256検証とread-backを維持したまま、production R2がgeneric変換streamをHTTP 502で拒否するbootstrap障害を解消します。
- body Queueの単一記事で本文生成が繰り返し失敗してもservice全体を503にせず、entry warningとruntime failureを分離するようにしました。missing KV bindingは例外ではなく構造化JSON 503を返します。
- 通常PRを`working branch -> develop`、production releaseを`develop -> main`へ分離し、CIが誤ったbase/headをfail-closedに拒否するbranch-flow gateを追加しました。default branchとPublisher/Pages production branchはmainのまま維持し、releaseはmerge commitでancestryを保ちます。
- session 固有の承認コメントと repository variable に依存する必須 PR clearance を廃止しました。branch-flow、unit/typecheck、Web build、E2E、secret/security checks、Publisher CAS、deploy承認境界は維持し、通常の GitHub review と任意の code/security review は引き続き利用できます。
- 毎時Publisherを変更data・route impact・schema・CASの増分gateへ分離し、全Astro/Pagefind/E2E reconciliationを毎日02:17 UTC・manual・PR CIへ移しました。impact manifestは変更detail/body IDと、pagination/category/tag/feed/sitemap/search/global shellの波及を記録し、unrelated historical detailをGitHub Actionsで毎時再renderしません。
- Fully-free incremental servingの第2段階として、既存Astro detail pageをroute単位でJA/ENのcontent-addressed HTMLへpre-renderし、専用R2/D1 shadow generationへ手動dual-publishできる無効既定の経路を追加しました。production Pages、custom domain、scheduled Publisherは変更せず、detail-only coverage、traffic未観測、budget超過ではcutoverをfail-closedに拒否します。
- staleな3,200 HTML route上限を撤去し、Cloudflare Freeの20,000 static filesから余裕を引いた18,000 files、18分build、RSS、route-family growth、crawl/detail parityのprovider-aligned gateへ置き換えました。productionはPages Git Integrationを維持し、Healthはcommitted indexとpublic metrics snapshotの一致を検証します。
- Knowledgeはsource-levelのevergreen retentionを候補母集団として維持しつつ、raw title/snippet/source contextの共有契約で提供開始・一般提供・preview・月次告知・award・event登録などの告知専用記事を除外するようにしました。告知形式のtitleでもsetup、API parameter、CLI運用などの具体的なprocedural evidenceを持つ記事は維持します。Timeline、カテゴリ、検索、Archive、canonical URL、要約、AI解説本文は維持し、Knowledge HTMLとKnowledge RSSだけを同じ適格性契約へ揃えます。
- Knowledgeのfresh entryは、掲載可否の判定とartifactへ保存するraw source contextを同じ800文字上限から導出するようにしました。判定根拠が旧280文字境界より後ろにあるGoogle Cloud告知でもPublisher gateが再現でき、lossyなprior/archive restampは保存済みの除外を具体的なprocedural evidenceなしに解除しません。
- RSSとJSON Feedの各記事へ、reader-facingな出典名、出典区分、重要度、検証済み要約をまとめた短いdecision digestを追加しました。JSON Feedは標準の`summary`と`content_text`へ同じ内容を出し、既存のprivate extension、記事集合、順序、上限、canonical URLは維持します。
- remote summary cacheの反映で記事が要約待ちから公開可能へ変わっても、全addressable detailのJA/EN metadata titleが重複しないようにしました。同じ原題・source表示名・公開時刻が衝突する場合だけ、既存のsource URL pathを事実ベースの識別子として付与し、canonical URLとsource provenanceは維持します。要約Queueもfinal entry集合から1回だけ候補を選び、その同じsnapshotを送信・healthへ保存するため、実送信7件とfinal候補6件のようなstage混在を防ぎます。
- sparseまたはtitle-onlyのsource inputでは十分な収集元contextがない限りAI要約・解説本文を生成せず、公式title/snippetから決定論的に抽出できる料金plan・対象地域・価格/決済、または既存productのnamed platform展開と矛盾する生成結果をsummary/body cache、Publisher、sidecarの全経路で拒否するようにしました。United Statesの略記と英語の代名詞`us`を区別し、先行platformの言い回しやsnippet切り詰めでも既知のplatform展開hallucinationを準備待ちへ戻します。不合格cacheは再生成対象へ戻し、記事は収集元の抜粋を伴う準備待ち状態に留まります。
- AI要約待ちの記事は、画面上の原題をHTML title・Open Graph・Twitter Card・構造化データへ揃え、要約未生成をdescriptionへ明示するようにしました。長い原題でも160文字以内に原題の先頭、出典、カテゴリ、準備中状態を残し、要約済み記事のmetadata、canonical URL、出典情報は従来どおり維持します。
- Categoriesのcompact directory、arXivのsource filter・Cards/Compact切替、Home・カテゴリ・arXivのCards/Compact両表示の記事linkをmobileで45px以上の操作面に揃え、375px/390pxでも横overflowや操作密度を崩さないようにしました。
- PrivacyのJA/EN説明へCloudflare Web Analytics (RUM)を明記し、任意のAdSense同意とは独立して通常閲覧時に性能・request情報がCloudflareへ送信される場合があること、保持とcontrolはCloudflareのpolicyに従うことを公開しました。カテゴリRSSの案内も実装済みの`/rss/<category>.xml`へ訂正しました。
- 初回の広告同意promptを全viewportで通常flow内のcompact stripへ変更し、Spotlight・Top 3・記事詳細・Search・focus可能なcontrolを覆わないようにしました。Google AdSenseが任意であること、拒否しても全機能を利用できること、外部mediaは別に読み込む場合があることを維持し、JA/ENの許可・拒否・プライバシー詳細controlは45px以上の操作面と具体的なaccessible nameを持ちます。別tabで広告選択が未決定へ戻った場合や言語切替でstrip高が変わった場合も、開いているSearchをstripの下へ再配置します。同意未決定のdesktopではFooterを通常flowへ戻し、Top 3のsource controlを覆わないようにします。決定後は既存の固定Footerへ復帰します。
- AboutのMenu説明とPageHeroでRSS/JSON Feed購読を明示し、カテゴリRSSを含む購読actionだけをmobileでも44px以上の操作面で表示するようにしました。mobileではHero説明文より購読actionを優先し、既存metricと他のPageHero action契約は維持します。
- カテゴリ画面の RSS link と autodiscovery を、query を無視する全体 feed から静的な `/rss/<category>.xml` へ変更しました。各 feed は該当カテゴリのAI要約済み記事だけを最大100件配信し、全体 `/rss.xml` は従来どおり維持します。
- RSS autodiscoveryを維持したまま、JSON Feedのalternate linkをendpointと同じ標準MIME type `application/feed+json`へ揃えました。
- JSON Feedの本文とautodiscoveryを維持したまま、Cloudflare Pagesの`/feed.json`配信を標準MIME type `application/feed+json`へ揃え、production health checkでMIME driftを検出するようにしました。
- Home の Spotlight と Top 3 は、異なる source が同じモデル発表を扱う場合も1つの話題として重複を抑え、別の重要更新を判断枠へ補充するようにしました。
- Categories の Research overview で、arXiv を除くキュレーション Research と専用 arXiv 論文レーンの件数・移動先を分けて表示し、両方へ直接移動できるようにしました。
- 外部 Google Fonts の render-blocking stylesheet と多数の日本語font requestを廃止し、OS標準のsans-serif stackへ切り替えました。文字情報とアクセシビリティtreeを維持しながら、mobile LCPと初期network負荷を削減します。
- 匿名いいねのcurrent-browser削除をTurnstile設定から分離し、same-origin DELETEがD1の票・rate-limit行とHttpOnly cookieを冪等に削除できるようにしました。privacy disclosureにはURL-visibleな言語・検索query、外部media、保持期間、第三者serviceを実装どおり明記します。
- 匿名いいねにactive identity rowと`article_likes(voter_hash)` indexを追加し、identity確認、rate-limit、票変更を同一D1 transactionへまとめました。current-browser DELETEと並行するPUTは削除済みidentityの票・rate-limit行を再生成できません。
- cold / dropped の記事カードは存在しない内部 detail route ではなく canonical source URL を開くようにし、hot / warm は従来どおり内部 detail を使います。新しいタブで開く source link は共有 `noopener noreferrer nofollow`、共通の `↗`、表示言語別の読み上げ補足を持ちます。production build は sitemap URL と生成済み canonical HTML の双方向 parity、redirect-only 除外、標準 HTML parser が抽出した実要素の href を各 HTML の canonical route 基準で解決し、全内部 detail link が実在することを fail-closed で検証します。
- 記事詳細の「タイトルと URL をコピー」は EN 表示時に `?lang=en` を含む URL を共有できるようにし、共有相手が別ブラウザで開いても表示言語が一致するようにしました。
- Publisher が実英語要約から安全に導出できる `titleEn` を publish 前に自動補完し、日本語コミュニティ記事の英語表示で原題 fallback が連続する状態を減らすようにしました。
- 毎時 Publisher は生成データに関係する Home・記事詳細・metrics・Archive・404 の専用 E2E を実行し、全 UI 回帰は PR CI で維持するようにしました。成功した Publisher の完了後は Worker Health を自動確認します。
- Publisher は収集開始前、data commit直前、Queue/KV effects送信直前にFree bridgeのpublisher fingerprintを確認し、rollout不一致時にdataだけを先行公開しないようにしました。
- PR CI は unit・typecheck と Web build を独立jobに分け、runner中断後に失敗したbuildだけを再実行できるようにしました。
- 大規模な静的Web buildとPlaywright、毎時Publisherは、公開repository向けのUbuntu 24.04 ARM runnerで実行するようにしました。
- Astro の静的ページ生成をlocal/Cloudflareでは2並列、16GB GitHub runnerでは1並列へ変更し、phase別 CPU/RSS・route/file数をbounded telemetryとして記録するようにしました。低頻度tagはexact searchへ送って静的生成量を抑え、route/file数はprovider-aligned budgetとfamily telemetryで監視します。
- Astro childのV8 old-spaceを512MiBへ制限し、detail route生成中の一時objectを小さい世代で回収するようにしました。V8 heap・external・arrayBuffers・route進捗とprocess tree RSSを継続計測し、GitHub Actionsでは12,000MiBのRSS上限を超えるbuildをfail-closedにします。
- Archive は閲覧可能な要約付き履歴と、live収録時点のhot統計snapshotを含む保存行を分けて表示し、All-time・月別・metrics APIの母集団を明示するようにしました。
- モバイル記事詳細の「トップに戻る」ボタンを下部tabbarの上へ配置し、スクロール後も操作できるようにしました。
- 収集後に別公式ブログへ移転した既知記事は、canonical publisher・元記事URL・検索metadataを移転先へ揃え、収集元feedを記事詳細へ別表示するようにしました。
- 記事詳細の前後記事を関連記事カードから除外し、同じリンクが連続して重複表示されないようにしました。
- Archiveのwarm記事は保持契約どおり内部detail routeを生成し、cold記事は存在しないdetail pageではなく元記事へ直接遷移するようにしました。
- 公開日補正で月が変わった同一記事をArchive全月で1件へreconcileし、月別件数・All-time・statsの重複加算を防ぐようにしました。
- 検索は authority・importance・鮮度の後段ランキングを適用する前に十分な候補を確認し、同日の完全一致記事が古い候補の後ろに隠れにくくなりました。Spotlight は「最新」ではなく実際の優先度を示す表現へ統一し、記事詳細の原題言語ラベルを H1 本文から分離しました。
- 要約待ちカードを Status / Footer と同じ Queue・収集状態契約へ統一し、個別記事の準備待ちと全体 Queue の稼働を分け、停止中は解消目安を表示しないようにしました。Status の AI 要約可用性には公開スナップショットの観測時刻を明示し、記事詳細では固定 Footer が要約のみの案内を覆わないようにしました。
- Home の Header、Hero、Ticker、Featured、Top 3 を再構成し、モバイル・タブレットでは本文幅を広げ、デスクトップでは Hero の左右比率と余白を調整しました。
- Header、breadcrumb、Hero、Ticker、本文、Footer の共通 gutter を揃え、1280px 前後の Categories とカテゴリ詳細で主カラム幅・左 rail 位置が切り替わらないようにしました。タブレットでは主要 shortcut 名と 44px 操作面を維持します。
- Ticker のカテゴリ・タグと記事タイトルを 2 行へ分離し、Spotlight と同じ記事の重複表示を除外しました。
- Ticker は同一 source と配信 platform を各 2 件までに抑え、要約済み・重要度・source authority・配信形式を基準に構成するようにしました。要約待ちは判断枠へ出さずTimelineに残し、Home と meta description は community source を含む収集範囲と「毎時 1 バッチ、各 source 約 6 時間周期」という実運用へ統一しました。
- Ticker は代替候補がある場合に同じ source を連続表示せず、Spotlight と Top 3 は重複する重要度・出典の説明を減らして要約済み候補とsource多様性を明示するようにしました。
- Top 3 は重複した出典情報を整理し、記事固有の要約を残して判断材料と表示密度を両立させました。
- 記事詳細の要約、言語 provenance、外部記事への導線を整理しました。
- 当日の JST 集計と過去日の archive-backed 統計を分離し、日次・カテゴリ推移の表示契約を揃えました。
- Daily Summary の 7 日グラフとカテゴリ概要を小型化し、表示時に一度だけ立ち上がる棒グラフモーションと reduced-motion 対応を追加しました。
- 要約 Queue の未使用枠を AI 解説本文の生成へ動的に配分し、生成済み本文を次回 Publisher で優先的に取り込みつつ、pending と通常候補を合わせた本文 lookup を 1 run の上限内に収めるようにしました。
- Status と footer に要約・AI 解説本文の Queue mode、backlog、共有生成枠を表示し、run 停止中の ETA を再開待ちへ置き換えました。記事詳細では要約待ちと本文の収録済み・Queue 投入済み・要約のみを別の状態として識別できます。
- 全 PageHero 指標へ母集団・期間・snapshot provenance を必須化し、arXiv、Glossary、Timeline・カテゴリ・タグのページ送りまで同じ説明契約へ統一しました。Archive の重複 KPI、無分母の peak 比率、カテゴリ/source 件数、Status の掲載閾値と生成枠、Knowledge の各source説明、Home右railの件数単位も具体化しました。
- `collectedAt` 基準の `NEW` を `新規収集 / INDEXED` へ変更し、記事の公開日時ではなくDashboardへの収録時刻を示す状態だと明確化しました。
- Research を含む taxonomy、source filter、live/archive の tag・stats 同期を更新しました。
- AWS ML Blogの一般QuickSight機能・BI運用記事・DeepRacer端末告知と、一般宇宙・防衛・副業案内・AI写真講評・indie game投資記事をAgent Frameworks / Tech Newsから除外し、正当なAI/ML・agentic engineering記事は維持するtitle-scope filterへ更新しました。
- actual title corpus に基づき、AWS Weekly Roundup、GeForce NOW・Logitech G Cloudなどのconsumer cloud gaming、Gemini Startup Forumの募集・cohort記事、一般software投資、connected-car cloud、臨床code predictionをTech News / Knowledge / Researchから除外し、source filterのkeep/drop契約を強化しました。
- GitHub Changelog と Google Developers Blog は feed 全体を Copilot / Gemini へ一括分類していたため、Xcode runner イメージ、SSO/Settings、secret scanning、Dependabot、Visual Studio Subscription、GitHub Code Quality、GHES、npm、Google Pay 決済・Sign in with Google セッションなど無関係な GitHub/Google プラットフォーム記事を Tech News へ再分類し、実 Copilot/Gemini 記事は維持する title/snippet ベースの分類ルールへ更新しました。`llm/llms`、`coding-agent/coding-agents`、`llm-agent/llm-agents`、`ai-model/ai-models`、`foundation-model/foundation-models`、`autonomous-agent/autonomous-agents`、`guardrail/guardrails` のタグ単数・複数ゆれも共通 alias で統一しました。既存 live/archive/stats は canonical URL 損失 0・body 損失 0 で migration 済みです。
- 品質監査にregistryの全evergreen sourceを母集団とする収集・stamp・両言語要約件数と、summary/body Queueのbacklog・candidate・実enqueue・lookup・merge・ETAを追加し、0 entry、stamp欠落、未観測値を省略または0件へnormalizationしないようにしました。既存artifactで同一runの共有enqueue合計から実body enqueueを安全に導出できる場合は、その値もmigrationで補完します。
- 10 件以上の記事で使われるタグだけをfull静的ページ化し、従来公開済みの2-9件tag URLは小さなnoindex recovery pageから完全一致検索へ戻れるようにしました。
- 共通 canvas と左 Sidebar の有効幅を広げ、Home と Status の右 rail を中間幅まで段階的に維持する responsive layout へ変更しました。
- Trending Topics と Most Active Sources に順位、件数、カテゴリ、相対量を加え、狭い rail でも比較しやすい視覚階層へ変更しました。
- Status を pipeline run、収集失敗、掲載量、Queue の状態別に再構成し、低活動を障害 alert と区別できる source directory と filter に変更しました。run telemetry が未記録の場合は、エラー 0 件ではなく記録なしと表示します。
- Status の見出しから重複する運用値を除き、run 依存の Queue 待機を中立表示にしました。共有生成枠の未観測理由と、登録・評価可能・未収録 source の母集団も明示しました。
- Status のAI解説本文Queueで、今回反映数、送信件数の未計測状態、ETAが基準にする1 runのenqueue上限を分けて表示しました。
- Status の共有生成枠を合計値と内訳へ分け、Footer のQueue表示をサイト全体の状態として明示し、個別記事の準備状態と区別しました。
- Publisher の統計を差分更新から、immutable baseline の live index と全 archive を使う完全再構築へ変更しました。
- 緊急Direct Uploadはcleanなmainと`origin/main`の一致をbuild前後・upload後に検証し、検証済みcommit SHAをdeploymentへ明示するようにしました。
- `tech-dashboard-harness`のWorker deploy直後にrelease verifierからの`/health`が旧fingerprintを返す場合に備え、`node scripts/verify-worker-deploy.mjs`によるbounded pollingで観測経路の安定収束を確認するようにしました。全edge PoPの収束証明ではなく、毎時の運用監視 (`npm run health:prod`) とPublisherの自動precondition確認は従来どおりimmediateかつfail-closedのままです。

### 修正

- 記事詳細ページ `/e/[id]/` のタイトルブロックが、要素セレクタで全ページに効くグローバルな sticky header CSS(暗色半透明背景・backdrop blur・sticky 配置)を継承し、タイトル周辺が濃いプレート状にずれて重なって見える本文レイアウト崩れを修正しました。記事詳細内の header は static 配置・透明背景へ明示的に上書きし、ページ上部のグローバル sticky header は従来どおり維持します。
- モバイルの記事詳細で「元記事を読む」CTA だけが角丸なしの full-bleed で画面端まで到達し、直下の共有ボタンと幅・角丸が揃わない問題を修正しました。両ボタンを同じ内側余白・角丸・全幅で揃え、44px 以上の操作面を維持します。
- モバイルのTimeline記事タイトルから固定4行clampとhidden overflowを外し、feedタイトルが長くなっても全文を自然に折り返して表示するようにしました。SpotlightとTop 3のfirst-view向けclamp、44px以上の操作面、横overflow契約は維持します。
- evergreen記事のarchive行へsummaryが供給されない経路を塞ぎました。`selectArchiveUpdateEntries`は「今回変化したentryだけ」をarchiveへ流すため、変化のない安定したevergreen entryはarchive行が二度と更新されず、旧`compactArchiveEntry`に剥がされたsummaryが入らないまま残っていました (実測128件)。この状態でcapにevictされると、tierだけwarmへ昇格して「warmなのにsummary無し」という不正recordが生まれ、publisherのfail-closed検証を恒久停止させ得ました。evergreenは変化の有無に関わらず常にarchive更新対象へ含め、昇格側もbilingual summaryが揃っている行だけに限定します。data gateも、archive層が修復できない状態 (summary未供給のままevictされたhot行) では落ちないよう対象を限定しました。
- evergreen記事がlive indexのcap (`PER_SOURCE_CAP` / `CATEGORY_CAPS` / `INDEX_LIMIT`) でevictされた際に、全ての閲覧面から消える問題を修正しました。capはevergreenを考慮せず永久にevictするため、archive行はtier `hot`のまま凍結し、LL-044でsummaryを剥がされた状態で固定されていました。結果として月別Archive (summary必須) にも個別記事ページ (warm由来) にも現れず、`data/archive/{YYYY-MM}.json`にだけ存在する記事になっていました。archive書き出し時にevergreenのsummaryを保持し、liveから外れたevergreen行をwarmへ昇格するようにし、既に凍結していた78件はgit履歴のsummaryを復元してwarmへ戻しました (R-022)。
- Knowledgeの告知専用判定を、Gartner Magic Quadrantの評価記事、title途中の`Introducing`・`What's new`・`New Capabilities Announced`まで拡張しました。`Today, we're announcing`や一般的な`This post covers ... how you access it`という告知定型文は、保存済み除外をhow-toとして再採用する根拠にせず、具体的なsetup・API parameter・CLI手順は引き続き維持します。
- ResearchカテゴリRSSを、HTMLのResearch一覧と同じarXiv除外predicateへ接続しました。`/rss/research.xml`はキュレーションResearchだけを配信し、全体RSS・JSON Feed・他カテゴリRSS・専用arXivレーンは従来の母集団を維持します。
- RSSの共有serializerはXML 1.0で許可される文字だけをcode point単位で保持し、NUL、禁止制御文字、孤立surrogate、U+FFFE/U+FFFFを除去してからentity escapeするようにしました。全体RSSとカテゴリRSSは同じfail-safe契約を使い、日本語とastral Unicode、TAB/LF/CRを維持します。
- mobileの購読action付きPageHeroは説明文を視覚的にだけ畳み、JA/ENのページ目的をHeroのaccessible descriptionとして支援技術へ残すようにしました。購読actionの44px操作面とcompactなHero高は維持します。
- モバイル・タブレットで Search を開いた際、固定された閉じるボタンが JA/EN 言語切替を覆いながら背面の言語ボタンが Tab・支援技術から到達できていた問題を修正しました。Search は実測した Header 下端の下へ配置し、短いタブレット画面では残りの viewport 高へ検索結果を収めて内部スクロールできるようにしました。閉じる・言語切替の44px操作面、focus復帰、言語切替、検索状態を維持します。
- 記事のJA/EN別social descriptionを160文字で機械的に切らず、収まる最長の完全文を優先し、`.NET`、`U.S.`、`Dr.`を誤った文末にせず、文境界が無い場合も単語・grapheme・HTML entityを壊さず省略記号を付けるようにしました。
- modal Menuを開いている間は背景documentのscroll位置を固定し、wheel・keyboard・touch操作で本文が動かないようにしました。Menu内の長いnavigationは引き続きscrollでき、閉じた後は元の位置とfocusを復元します。
- 初回訪問のモバイル表示で、広告同意promptを保存済み状態から初回paint前に配置し、本文全体が後から約205px移動するlayout shiftを防ぐようにしました。許可・拒否済み、Privacy画面、preview hostでは従来どおりpromptを表示しません。
- 本番の `/sitemap.xml` と `/sitemap-index.xml` が 404 で、robots.txt に Sitemap directive が無かったため、単一の standards-compliant sitemap を静的配信するよう修正しました。記事詳細と sitemap は同じ addressability policy を共有し、cold / dropped 記事は月別 Archive のみに残します。
- モバイルで開いた navigation sheet の top-layer backdrop が下部 tabbar の Menu 操作を遮る問題を修正しました。実際の Menu button を sheet の top layer へ一時的に移し、同じ位置・同じ操作面で閉じられるようにして、Escape・backdrop・Search 遷移時の focus restoration を維持しました。
- 広い Zenn AI feed の Local LLM 判定を、`DiffusionGemma`、`LLM` / `SLM`、`Ollama`、明示model/runtime、`VRAM`、`ローカルLLM` / `ローカルAI` などタイトル上の主題根拠へ限定し、本文中または題名中のbare「ローカル」だけを理由に、業務・DB・一般AIデモが `local-llm` として掲載されないようにしました。正当なDiffusionGemma推論とVRAM動画モデルの記事を保持し、既存の live/archive data にも同じ source filter を再適用しています。変更したPublisher fingerprintのrolloutはR-027に従い、PR-headのQueue consumer deployとdrain、merge後の旧harness mismatch観測、明示承認後のbridge/harness deployの順で行います。
- 静的build時に固定されていた「N分前・N時間前」を閲覧時と1分周期で再計算し、Status、Home、記事一覧・詳細、PageHero、footerが古い経過時間を表示し続ける問題を修正しました。6時間の遅延境界を越えた場合は、run、Queue、Home、About、要約待ちcardも同じ状態へ切り替わります。
- AboutのPurpose、Freshness、History、Pipeline説明をJA/EN切替へ接続し、EN表示で収集方針だけが日本語のまま残る問題を修正しました。
- Statusのsource掲載状態は公開スナップショット時点の絶対日時として表示し、相対時刻だけが古くなる状態を廃止しました。Aboutのrun指標も同じsnapshotから一体で更新し、欠落telemetryはJA/ENそれぞれで記録なしと表示します。
- Publisher、PR CI、pre-push の検証で同じ静的サイトを二重 build せず、直前に検証済みの `web/dist` を Playwright preview へ再利用するようにし、E2E 開始前の build timeout を防ぎました。
- 並行worktreeのpreview portが重ならないよう、absolute worktree pathのSHA-256から`PLAYWRIGHT_PORT`を決定し、既存serverを再利用しない検証contractへ統一しました。
- Status の全 source が最近掲載済みの場合も、初期表示件数を 0 件ではなく実際の表示件数へ一致させました。
- Source disclosure の固定パネルが閉じた状態でも残る問題を修正し、開閉・再表示・キーボード操作を回帰テストで固定しました。
- Timeline の `arXiv moved` 表記を、arXiv 専用ページへのリンクと分離先が分かる説明へ置き換えました。
- 当日・前日に掲載記事がない場合も、Featured と重複しない最新掲載日の記事を Ticker に表示するようにしました。
- 901〜1100px の中間幅で Sidebar のカテゴリ名が詰まる問題を修正し、右 rail の有無にかかわらず同じ幅契約を適用しました。
- `/search?q=` と `/search/?q=` のどちらでも query と検索結果が一致することを回帰テストで固定しました。
- 存在しない記事・カテゴリ・タグ URL が Home を HTTP 200 で返す soft-404 を廃止し、検索・アーカイブ・Home の回復導線を持つ専用 404 ページを追加しました。
- 狭い viewport で Header control や記事パネルが見切れ、不要な横スクロールや過度な折り返しが発生する問題を修正しました。
- Featured thumbnail とカード幅の不一致、画像周辺の不要な余白を修正しました。
- 要約品質、タイトル言語、body retention、live/archive metadata の不整合を修正しました。
- Taxonomy migration後の本文保持対象数を最終indexから、backlogと解消目安をPublisherと同じ`needsBody`契約から再計算し、Status向けtelemetryが古いsnapshotを残す問題を修正しました。
- Amazon Quickの公式原題が生成titleとsummaryでAmazon QuickSightへ置き換わる問題を修正し、Publisher最終化とmigrationで製品名を保持しました。矛盾する既存AI解説本文はsidecarから失効させ、正しい情報からの再生成対象へ戻しました。
- Publisher runtime fingerprint を現行の生成契約へ同期しました。
- Pagefind を含む本番 Web build が CI job 全体の時間上限や大量の静的 route log、長時間の無出力で中断されないよう、品質 gate の実行上限と Astro build のheartbeatを調整しました。
- Web build の開始時に古い `dist` を削除し、廃止した静的ルートが成果物へ残らないようにしました。
- 新規作業branchのpre-push secret scanを`origin/main..HEAD`へ限定し、既にremoteへ存在する全履歴を毎回再走査しないようにしました。
- pre-pushのWeb影響判定をupstream状態ではなく実際のpush rangeから導出し、初回branch pushでfocused E2Eを誤って省略しないようにしました。
- Full PlaywrightとVitestを1 workerで実行し、同一hostのpeak負荷を抑えるようにしました。pre-pushは生成Home・記事詳細・metrics・Archive・404のPublisher E2Eを実行し、warm/cold・exact tag・navを含む全PlaywrightはPR CIで必須とします。
- 共有されたタグ検索 URL の大文字小文字やアクセント表記が異なっても、完全一致の対象記事を回収できるようにしました。
- 完全一致タグ検索と一般検索を独立した期限で実行し、一般検索が遅い場合もタグから対象記事へ戻れるようにしました。
- Linux のフォントメトリクスでも中間幅の Hero と固定 Footer が過度に伸びず、優先記事と重ならないようにしました。
- archive index baseline が `null`、`false`、`0` などの非 object JSON でも欠落扱いされる経路を廃止し、存在する baseline を必ず fail-closed で検証するようにしました。
- `data/bodies.json` が evergreen・importance 2/3 の蓄積で運用上限へ近づき、scheduled Publisher run が失敗する問題を修正しました。retention の boolean gate (evergreen・importance 2/3・直近日数) とは別に、実バイト量が 9,000,000 bytes の target を必ず超えないよう importance の低い記事の最古から決定論的に prune する budget enforcement を追加し、既存データへも同じ policy を一度だけ適用しました。evergreen は最優先 (最後に prune される) ですが絶対的な免除ではなく、他の全 tier を prune してもなお target を超える場合は evergreen も最古から last-resort として prune されます。budget で prune された記事は次回以降の生成候補から永続的に除外し (disabled/エラー時のモード遷移でも記憶を保持)、registry 変更等で優先度が改善した場合は自動的に候補へ復帰します。10MB の hard ceiling test は安全網として維持し、上限自体は変更していません。prune された記事は要約と原文リンクを引き続き表示します。
