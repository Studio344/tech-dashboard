# Lessons: 検索、sitemap、metadata、RSS / JSON feed

> 索引と追記の手順は [README.md](README.md)。

### LL-148: Pagefind の近似候補を exact match 不在時に表示すると recovery state が偽装される
- **事象**: 検索語を含む結果が無い場合でも Pagefind 上位 10 件の近似候補を表示し、カテゴリやタグの navigation page が記事より上位に出た。
- **根本原因**: Pagefind ranking をそのまま actionable result と扱い、候補解決後の exact 判定と result type の優先順位を表示条件にしていなかった。
- **対策**: 上位 30 候補を解決して exact result だけを残し、article を navigation result より先に stable sort する。exact 0 件は closest match を出さず recovery links を表示する。
- **教訓**: 全文検索の近似候補は exact hit の代替ではない。検索 UI は exact 判定、result type 優先度、0 件 recovery を分離して検証する。

### LL-158: async search の close は世代 token で未完了 Promise を無効化する
- **事象**: overlay を閉じても未完了の Pagefind Promise が後から DOM を更新し、検索 UI を再表示できた。また exact match で Unicode 表記差を吸収できなかった。
- **根本原因**: close が非同期処理の所有世代を無効化せず、await 後の DOM write に open state 検査がなかった。
- **対策**: monotonic generation token を close 時に更新し、全 await 後に generation と open state を確認してから DOM を更新する。exact-match policy は維持し、query と result の両方を Unicode normalize して `cafe` と `café` を一致させる。
- **教訓**: dismissible async UI は state を閉じるだけでなく、過去世代の非同期結果を全て失効させる。

### LL-167: bilingual DOM を検索 index に渡すときは title metadata を単一値で明示する
- **事象**: 記事 detail の H1 に JA / EN span を同居させたところ、Pagefind の自動 title 抽出が両方の text を連結し、検索結果 title が重複して見えた。
- **根本原因**: CSS で片方を非表示にしても static indexer は DOM text を読み、表示言語の状態を推測しない。
- **対策**: article head に `data-pagefind-meta="title[content]"` の meta を置き、表示用に選定した単一 title を明示する。E2E で metadata が 1 件で JA title と一致することを確認する。
- **教訓**: 多言語表示の DOM 構造と検索 index の文書 model は分ける。indexer が読む title / filter / sort は explicit metadata で単一値を渡す。

### LL-171: 検索の Unicode 正規化と focus 復帰は script と起動経路を限定しない
- **事象**: exact search が NFKD 後に全 combining mark を削除し、日本語の濁点・半濁点まで失った。また `/` shortcut は opener を保存せず、Escape 後の focus が body に落ちた。
- **根本原因**: Latin accent folding を全 script に一律適用し、click trigger だけを search opener と仮定していた。
- **対策**: combining mark は Latin 文字に続く場合だけ除去し、他 script は保持して NFC へ戻す。keyboard shortcut は起動時の active element が到達可能なら opener として保存し、close 時に focus を復帰する。
- **教訓**: Unicode normalization は言語横断の文字削除にしない。dismissible UI の opener は click、keyboard、programmatic の全経路で記録する。

### LL-186: 検索の自然言語 intent と表示 label は taxonomy metadata を単一情報源にする
- **事象**: `local model` や `benchmark` の検索で記事がカテゴリ入口より先に並び、検索 meta には `local-llm` / `research` など内部 slug が露出した。
- **根本原因**: Pagefind の article-first ranking に category intent がなく、検索表示も filter の raw category value を直接描画していた。
- **対策**: `CATEGORY_META.searchAliases` を追加し、query が alias と一致する場合だけ該当 category landing page を先頭へ boost した。検索 meta は同じ metadata の `shortLabel` を使い、slug を表示しない regression test を追加した。
- **教訓**: taxonomy の slug は URL / filter key、label は読者向け表示、alias は検索 intent である。3 者を metadata に集約し、UI が raw slug を直接表示したり個別 synonym table を持ったりしない。

### LL-193: Pagefind の exact search は上位 N 件の近似候補だけを hydrate しない
- **事象**: Pagefind の上位30候補だけを hydrate して exact 判定していたため、31件目以降にある完全一致の記事が検索結果から消えた。exact article が先に12件集まると101件目の category candidate へ到達せず、`open source model` の Local Models 入口も消えた。また Pagefind 初期化完了まで input listener が付かず、読み込み中の入力を URL 初期値で上書きし得た。
- **根本原因**: ranking candidate の取得件数と最終表示件数を同じ上限で扱い、Pagefind の近似順位に taxonomy intent の到達性を依存させた。非同期 index load と検索 UI の state ownershipも分離していなかった。
- **対策**: Pagefind candidate は30件単位で段階 hydrate し、exact article が十分集まるか安全上限へ達するまで走査してから上位10件へ ranking する。taxonomy alias が完全一致する場合は `CATEGORY_META` から canonical category result を合成し、Pagefind 順位に依存せず入口を先頭へ出す。検索 input、listener、URL 初期値は index load より先に確立し、load 完了後は初期値ではなくその時点の input value を再検索する。
- **教訓**: approximate search engine の上位 N 候補は exact hit の全量ではない。candidate hydration と final display cap を分離し、known taxonomy intent は検索 index の偶然の順位ではなく metadata から決定論的に提示する。非同期 index の readiness が input state を所有しない設計にする。

### LL-199: Pagefind の category result は indexed page ではなく canonical destination へ正規化する
- **事象**: CI の検索 E2E で `open source model` の category intent が `/c/local-llm/` ではなく `/c/local-llm/page/7/` を返した。
- **根本原因**: exact intent の synthetic category result は同じ slug の Pagefind candidate が無い場合だけ追加していた。paginated category page も同じ slug と判定されたため canonical result の追加を止め、検索 index が拾った任意の page URL を navigation destination として残していた。
- **対策**: Pagefind の全 category result を `/c/{slug}/` へ正規化して slug 単位で重複排除し、exact taxonomy intent は metadata 由来の canonical result で置き換える。E2E は category result に `/page/{n}/` が残らないことを検証する。
- **教訓**: 検索 index が返す文書 URL と、ユーザーを案内する semantic destination は分ける。section intent は indexed pagination の順位や URL に依存させず、taxonomy metadata から canonical landing page を決定する。

### LL-275: 片言語の要約完成を表示待ちにせず、検索も同じ品質契約を使う
- **事象**: 日本語または英語の一方に読める要約が完成していても、もう一方が pending または汚染判定だと entry 全体が publishable から外れ、Home の優先枠や検索で利用できなかった。Pagefind も raw excerpt と内部 source/category slug、route path を表示し得たため、完成済み要約がある記事でも読者が検索結果から内容を判断しにくかった。
- **根本原因**: Web の publishability が bilingual all-or-nothing で、既存の truthful cross-language fallback と非対称だった。検索 index と結果描画も通常カードの summary quality / label helper を再利用せず、Pagefind の raw excerpt と filter key を読者向け情報として扱っていた。
- **対策**: JA/EN のどちらか一方が `isSummaryNoise()` を通れば publishable とし、他言語では既存の `summaryForLangWithFallback()` と原文言語 badge を使う。Featured / Top-3 は同じ publishable pool から選ぶ。記事詳細は検証済み JA/EN summary を別々の Pagefind metadata に出し、検索結果は active language の検証済み summary、`sourceLabel()`、category metadata、semantic page label を表示する。raw excerpt、内部 slug、route path は reader-facing metadata に使わず、言語切替時は開いている検索結果を再描画する。
- **教訓**: 非同期の多言語 enrichment は「全言語完成まで非表示」にすると、完成済み内容まで backlog に巻き込んで読者の待ち時間を増やす。公開可否、カード表示、ranking、検索 index、検索結果は同じ usable-summary contract を共有し、不足言語だけを provenance 付き cross-language fallback で補う。検索 engine の raw field と内部 taxonomy key をそのまま UI に出さず、通常画面と同じ reader-facing helper を通す。

### LL-279: 検索の内部 key 非表示と source/category intent を同時に維持する
- **事象**: Pagefind の article exact match から raw source/category filter を除外すると内部 slug の誤表示は防げたが、検索 help が案内する source/category 名での記事検索まで成立しなくなった。
- **根本原因**: reader-facing metadata への変換と検索対象からの除外を同じ処理として扱い、認識済み内部 key を安全な表示 label へ変換して exact-match corpus に残す経路がなかった。
- **対策**: article の exact-match text には、metadata map で認識できた source/category の表示 label だけを追加する。未知の raw key は空へ落として検索結果にも表示せず、表示 source 名から該当記事へ到達できる E2E を追加する。
- **教訓**: 内部 taxonomy key を UI から隠すとき、検索 intent まで削除しない。raw key は直接使わず、単一 metadata で解決できた reader-facing label だけを検索、表示、accessible metadata の共通 contract にする。

### LL-308: 構造化データの headline、description、inLanguage は同じ言語に揃える
- **事象**: 記事詳細の JSON-LD は JA 表示用 title を `headline` に使いながら、`inLanguage` は元記事 title の補正済み言語を使っていた。英語記事では日本語 headline と `inLanguage: en` が同じ `NewsArticle` 内に混在した。
- **根本原因**: visible page title と元記事 provenance の用途を分離せず、JSON-LD の各 field を異なる表示契約から組み立てていた。
- **対策**: JSON-LD は補正済み元記事言語を基準に、その言語の title と usable summary を headline / description に使う。該当言語の summary がなければ同言語 headline へ fallback し、visible JA/EN UI と social metadata は従来の表示契約を維持する。
- **教訓**: bilingual page の構造化データでは page default language、表示中の language、元記事 language を混同しない。1つの entity 内の自然言語 field は同じ provenance を共有し、headline text と `inLanguage` の組み合わせを実 DOM で検証する。

### LL-314: 要約待ちの正直な状態はsocial metadataと構造化データにも伝播する
- **事象**: 記事本文は「AI 要約 準備待ち」と明示していたが、要約が無い記事のmeta description、OG、Twitter、JSON-LD descriptionはheadlineをそのまま複製していた。
- **根本原因**: visible pending stateとmetadata fallbackを別々に組み立て、descriptionの非空化をtitle echoで済ませていた。共有時やcrawlerからは要約待ちが分からず、headlineとdescriptionの意味も重複した。
- **対策**: JA / ENのpending descriptionを単一の状態copyとして定義し、本文、social metadata、JSON-LDへ共有する。JSON-LDは補正済み元記事言語を維持し、その言語のpending descriptionを使う。
- **教訓**: enrichment待ちを正直に表示する契約は画面本文だけで完了しない。meta description、OG、Twitter、structured dataも同じ生成状態へ接続し、headline echoで完成済みのように見せない。

### LL-325: exact facet検索はindex値とURL intentを同じkeyへ正規化する
- **事象**: 低頻度tagの共有URLで`q=Video&tag=Video`のように大文字小文字が変わると、Pagefindのtag filterが小文字のindex値に一致せず、一般検索へ静かにfallbackして対象記事を回収できなかった。
- **根本原因**: app内で生成するtag URLが小文字であることに依存し、Pagefind filter metadata、静的route key、URLの`tag` intentを共通のcanonical keyへ正規化していなかった。exact filterは文字列完全一致なので、一般検索のcase-insensitive挙動では代替できない。
- **対策**: `normalizeTagKey()`を追加し、tag count・静的route・link・Pagefind filter metadata・client-side intent比較の全境界で同じNFKC相当の検索正規化と小文字化を適用した。大文字へ変更した共有URLでもsingleton記事が先頭に戻り、手入力でintentが解除されるE2Eを追加した。
- **教訓**: facetのexact検索はin-app linkの表記だけを正規形と仮定しない。indexへ書く値、route key、共有URL、client filter値を同じhelperでcanonicalizeし、手編集・copy・Unicode表記差でも決定論的な回収契約を維持する。

### LL-351: 後段rankingは必要な候補母集団を確保してから早期終了する
- **事象**: HomeのTickerには当日公開のCopilot記事が4件あったが、`Copilot`検索の上位は3日以上前の記事だった。Pagefindのraw候補を実測すると当日記事はindex 56-59に存在したが、検索clientは先頭batchでexact articleが12件集まると候補hydrationを終了していた。
- **根本原因**: authority、importance、鮮度の後段sortはhydration済み候補にしか適用できないのに、終了条件をexact件数だけで決めてPagefindの近似順位を候補母集団として固定していた。後段rankingが正しくても、新しいexact hitを読む前に終了すると鮮度signalを比較できない。さらに各候補の1.2秒timeoutが高負荷時に異なるcandidateを落とし、`/search?q=`と`/search/?q=`で上位10件が揺れた。
- **対策**: 30件batchと90候補のminimum windowを維持し、一般検索の全体deadlineを9秒、候補hydrationの個別上限を2.5秒へ広げた。E2Eは先頭12件の古いexact hit、途中77件の近似候補、index 89の新しいexact hit、window外2件を用意し、新しい候補が後段sortで先頭になりwindow外をhydrateしないことと、slash有無で結果集合が一致することを固定した。
- **教訓**: approximate search engineの結果へ独自rankingを重ねる場合、表示件数と候補走査件数を分離する。早期終了は「十分な表示件数」だけでなく、ranking signalを比較できる最小候補windowと、通常負荷差で同じ候補をhydrateできる個別deadlineを満たしてから行う。実corpusのraw候補位置、deterministic fixture、同queryのroute表記差で結果集合を検証する。

### LL-381: Archiveのbrowsable判定は遷移先のaddressabilityまで保証する
- **事象**: Archiveはsummary-readyなwarm/cold 2,277件をbrowsableと表示したが、detail routeはlive indexだけから生成していた。1,421件はlive外で、warm 518件とcold 903件のカードが存在しない`/e/{id}/`へ遷移した。
- **根本原因**: 表示可能なsummaryを持つことと、個別detail routeを持つことを同一視した。R-022のwarm addressabilityと、coldは月次Archive内のみという保持契約がroute生成とEntryCard linkへ配線されていなかった。
- **対策**: live entryに加えてarchive warm entryもdetail static pathへ含める。cold cardはcanonical元記事URLへ直接遷移し、`元記事 / Original article`とexternal属性を表示する。E2Eはlive外warm routeのHTTP成功とcold cardのsource destinationを実artifactから選んで検証する。
- **教訓**: 「閲覧可能」はDOMにcardを描画できることではなく、操作後の遷移先まで到達できることを意味する。retention tierごとのaddressabilityをroute生成、link label、target/rel、404回帰へ一貫して反映する。

### LL-397: 検索順位は結果だけでなくmatch provenanceと比較順を表示する
- **事象**: `Copilot`検索で1か月前の公式記事が2日前の記事より上に3件連続し、`benchmark`ではカテゴリ入口の次にNews/Policy記事が出た。検索結果にはexact/approximate、title/tag/source/summaryのどこで一致したか、authority・importance・recencyのどの順で比較したかが表示されなかった。
- **根本原因**: exact候補を後段sortしていても、authorityをrecencyより先に比較し、利用者へranking contractを説明していなかった。Pagefindの近似候補取得、category intent pin、reader-facing result metadataは整備済みだったが、match理由と時間tierが欠けていた。
- **対策**: category/tag intentを先頭へ固定し、articleは7日以内、30日以内、それ以前のrecency tierを先に比較してからauthority、importance、公開日を適用した。各resultへcategory/tag/title/source/summaryのmatch scopeを表示し、JA/ENのranking noteとzero/recovery copyを同じsearch stateへ接続した。source一致はmatch provenanceとして表示するが、専用intentとして先頭固定するとは説明しない。
- **教訓**: searchのtrustは正しいsortだけでは成立しない。候補取得、intent pin、match field、ranking signalの順序を可視化し、古い高authority記事がrecent resultを無条件に押し下げない時間tierを持たせる。内部slugやraw excerptではなくreader-facing metadataでprovenanceを説明する。

### LL-399: exact facet検索を一般検索と同じPromiseの成否へ依存させない
- **事象**: 低頻度tagから開く`q`+`tag`検索で、Pagefindのtag filterは対象記事を返せる一方、同時に実行した一般検索が3.5秒を超えると`Promise.all`全体がrejectし、完全一致記事を捨てて検索failureを表示した。実ブラウザでは`classifier`のsingleton tagから対象detailへ戻れなかった。
- **根本原因**: exact facet retrievalと一般検索を1つのaggregate deadlineへまとめ、片方の遅延を両方の失敗として扱った。facet検索は決定論的な回収導線、一般検索は補助候補という優先度の違いを非同期contractへ反映していなかった。
- **対策**: 明示tag intentがある共有URLでは一般検索を実行せず、canonical tag filterだけを8秒の専用deadlineで取得する。`tagHref()`は記事cardから低頻度tagの16進entry IDを付与し、liveとwarm archiveを合わせたindexed detail corpusでsingletonとなるtagだけを、現行snapshotのgeneratedAtをquery versionに持つ`tag-recovery.json`の正本と照合してPagefind読込前にexact resultへ合成する。browser fetchとCloudflare Pagesの`_headers`は`no-store`を指定する。URL改変、stale ID、mapping取得失敗ではdirect resultを出さず通常tag filterへ戻す。
- **教訓**: exact category/source/tag retrievalをapproximate/full-text検索の可用性へ従属させない。一方、URLのresource IDは形式検証だけで信頼せず、実際に検索indexへ入るfacet→resource mappingへ照合してからdirect resultに使う。通常検索とfacet検索のmode、deadline、direct identity、mapping validation、intent解除を別のstate contractとして検証する。

### LL-402: rankingに使うtrust signalは検索結果にも可視化する
- **事象**: Pagefind検索は記事を鮮度tier、source authority、重要度で比較していたが、結果行はsource、カテゴリ、重要度、日付だけを表示し、公式、論文、コミュニティ、報道のauthorityを省いていた。Homeと記事詳細には同じauthority badgeがあり、検索中だけtrust判断が1 click遅れた。
- **根本原因**: ranking noteへ比較順を追加した際、ranking inputを各resultのreader-facing metadataへ対称適用しなかった。Pagefind filterにはauthorityが存在していたが、sort専用の内部値として扱っていた。
- **対策**: 許可済みauthority kindを固定JA/EN labelへ解決し、記事resultのtoplineへ既存badge tokenで表示する。未知値は描画せず、language toggle、machine-readable authority、mobile幅をE2Eで検証する。
- **教訓**: 検索やTop listで順位を説明する場合、比較に使うtrust signalを説明文だけへ置かず各候補で確認できるようにする。内部filter値を直接表示せず、通常cardと同じreader-facing vocabularyへ変換する。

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

### LL-423: static HTMLのquery状態はclient更新だけではsocial crawlerへ届かない
- **事象**: `?lang=en`でUIと`meta[name=description]`はclient-sideに英語へ切り替わったが、Homeと記事のOpen Graph・Twitter metadataは生成HTMLに無いか日本語固定で、JavaScriptを実行しないsocial crawlerは英語previewを取得できなかった。
- **根本原因**: static hostingではquery違いが同じHTML fileへ解決され、`history.replaceState`やclient DOM mutationはcrawlerが最初に受け取るresponse bodyを変更しない。既存の共有URL言語contractをcrawler-visible metadata contractと同一視していた。
- **対策**: canonical static pageへJA/EN値を持つlocalization markerを1組だけ生成し、Home・記事詳細の`?lang=en` requestだけをPages Functionでhead限定変換する。canonical linkと本文は変更せず、default requestはstatic responseをそのまま返し、required metadata欠落時はfail-closedにする。
- **教訓**: queryで表すshareable UI stateをsocial previewへ反映する場合、client scriptの表示結果をcrawler responseの証拠にしない。別static routeまたはboundedなserver-side response変換が必要であり、generated HTML、edge transform、canonical、重複tag、non-JavaScript responseを別々に検証する。
- **更新 (2026-12-25)**: 英語版は全HTMLページを`/en/<path>`で配信するようにした (`web/functions/en/`、`web/functions/_shared/english-pages.ts`)。canonicalも英語版の自URLに変える。Home・記事詳細の`?lang=en`は、以前に共有されたURLのために残した互換で、同じhead変換を使う。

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

### LL-434: XML entity escapeの前にXML 1.0の文字集合をcode point単位で検証する
- **事象**: 全体RSSとカテゴリRSSを共有serializerへ集約しても、文字列の`& < > " '`だけをescapeしていたため、feed dataにNUL、禁止C0制御文字、孤立surrogate、U+FFFE/U+FFFFが混ざるとXML consumerがfeed全体を拒否できる状態だった。
- **根本原因**: markup delimiterのescapeとXML documentへ出力可能な文字集合のvalidationを同じ完成条件として扱い、UTF-16 code unitでなくUnicode code pointを確認する前処理が無かった。
- **対策**: shared RSS helperは`for...of`でcode pointを走査し、XML 1.0の`#x9/#xA/#xD/#x20-#xD7FF/#xE000-#xFFFD/#x10000-#x10FFFF`だけを保持してからentity escapeする。pure helperと全体・カテゴリroute fixtureで禁止文字除去、TAB/LF/CR、日本語、astral Unicode、well-formed XMLを固定する。
- **教訓**: XML serializerはentity escapeだけで安全化を完了しない。文字集合validationを先に行い、isolated surrogateを除去しつつvalid surrogate pairをastral code pointとして保持する。共有serializerを使う全routeとactual data fixtureの両方でdocument全体のwell-formednessを検証する。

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

### LL-441: 完全文優先のdescription短縮では先頭の状態文だけを独立させない
- **事象**: 要約待ち記事のsocial descriptionを`AI summary pending.`から始まる複数文として組み立ててから160文字へ短縮した結果、英語titleが84文字以上になると完全文優先helperが先頭の状態文だけを返し、title、source、categoryをすべて落とした。現行corpusは要約待ち0件だったためbrowser testがearly returnし、corpus invariant testもready用title helperだけを呼んでproductionのpending分岐を検証していなかった。
- **根本原因**: 可変長fieldを含む完成文全体へsentence-aware truncationを適用し、短縮後も残すべき情報の優先順位を定義していなかった。生成dataで現在存在しないstateをbrowser corpusだけへ依存し、production branchとtest branchも非対称だった。
- **対策**: sourceとcategoryを先に安全な上限へ収め、固定部分から残り文字予算を計算してtitleだけをellipsis付きで短縮してから、必ず160文字以内になるdescriptionを構築する。英語は不定冠詞に依存しない語順へ変更する。unit testは長いtitleでもpending、title prefix、source、categoryが全て残ることを固定し、corpus testはproductionと同じsummary有無判定でready/pending title helperを切り替える。E2Eは文字数上限のためfull title一致を要求せず、安定したtitle prefixとsource/category provenanceを検証する。
- **教訓**: 完全文を優先する短縮helperへ先頭だけで完結する状態文を渡すと、後続の判断情報がまとめて消える。variable fieldを組み立て前にboundし、最終文の必須fieldが残ることをdeterministicな長文fixtureで検証する。generated corpusにoptional stateが無い場合はearly returnだけでcoverageを主張せず、pure fixtureとproduction分岐を共有したinvariant testで補う。

### LL-445: 検索結果の種類をdestination URLだけから推定しない
- **事象**: cold Archive記事を`/archive/{month}/#...`へ接続すると、既存検索はURL prefixだけで通常のArchive pageと分類し、記事用のsource authority、重要度、公開時期rankingを適用できなかった。さらにactual cold結果を既存Pagefind結果と同列にsortすると、common queryで古いcold記事が上位10件を占め、現行記事やnavigation resultを押し出した。
- **根本原因**: content identityとnavigation destinationを同一視し、result kindをURL構造から逆算していた。補助indexを追加的な回収経路として扱わず、既存検索と同じ候補母集団へ無条件に混ぜていた。
- **対策**: cold recordへ明示的な`resultKind`を持たせ、destinationはArchive anchorのまま記事用metadataとranking contractを適用する。明示category/tag intentとPagefind exact結果を先に保ち、cold候補は残り枠を補完する。singleton tag fast-pathはcold indexを確認でき、同tagのcold候補が0件の場合だけ「唯一」と表示する。
- **教訓**: 検索resultの意味は遷移先URLと別の契約である。Archive anchor、外部source、canonical landing pageへ遷移する記事でも、authorityや一致理由を失わない明示kindを持たせる。補助indexは既存結果を置換・抑制せずfail-openで合成し、common queryとexact recoveryの両方を実corpusで検証する。

### LL-447: 補助検索indexはprimary検索と並行取得するだけでなく先行結果を即描画する
- **事象**: cold Archive indexとPagefindを同時にfetchしても、両方をawaitしてから最終結果を描画していたため、primary Pagefindが即時完了しても補助indexの2.5秒timeoutまで利用者へ結果を出せなかった。cold exact件数をPagefind候補走査の早期終了へ含めると、primary exact記事のhydrateも途中で止められた。
- **根本原因**: I/Oの並行開始をUIの非blocking contractと同一視し、結果描画と候補countのownershipを分離していなかった。
- **対策**: Pagefindの検索・hydrateをeager promiseへ集約し、結果が得られた時点でgeneration guard付きの共通rendererへ先行描画する。cold index到着後は同じrendererで追加更新し、早期終了countはPagefind由来候補だけを数える。singleton tagの安全確認中もPagefind結果を先に表示し、fast-path確定後だけ置換する。
- **教訓**: 補助indexのfail-openは「失敗してもprimaryを残す」だけでなく「遅くてもprimaryを待たせない」ことを含む。fetch開始、hydrate、描画、最終mergeを別の状態として扱い、先行結果の表示時刻を遅延fixtureで直接検証する。

### LL-468: 要約済みと公開許可を同じ配信gateへ潰さない
- **事象**: 初期の主要更新RSSでは`PUBLISHABLE_ENTRIES`に加えて`publicationHold === false`を条件にした。しかし最新checkoutでは承認manifestのbaseline以降に404件の新着があり、そのうちHigh 27件は全件`publicationHold=true`だった。一覧では記事を閲覧できても、主要更新追跡は新着を1件も出せない構成だった。
- **根本原因**: `publicationHold`は検索index/sitemapを段階公開するSEO上のgateで、記事カードと詳細の閲覧禁止ではない。検索エンジンへのindex許可と読者へ公開済みの情報発信を同じbooleanで制御した。
- **対策**: ユーザー判断により、`selectMajorUpdates()`は要約品質、実効High、詳細route、hot/warm、時刻、topic/source重複を維持し、SEO専用holdで除外しない。イベントには発見時のholdをsnapshotとして記録しても、投稿の可否には流用しない。
- **教訓**: `noindex`とprivate/未公開は別契約である。読者に一覧・詳細が公開されているなら、検索向け段階indexの未承認を新着配信の禁止条件にしない。異なる公開境界を再利用すると新着が永続的に0件になるため、母集団とholdの意味を実データで確かめる。
