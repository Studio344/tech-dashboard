# Lessons: layout、responsive、表示密度、指標の見せ方

> 索引と追記の手順は [README.md](README.md)。

### LL-022: カテゴリ推移グラフは `data/stats.json` を単一情報源にする
- **事象**: Sidebar の Categories sparkline は live entries の直近 7 日、Categories ページのカードは `data/stats.json` の月次推移を使っており、同じカテゴリでも記事数グラフが一致しなかった。
- **根本原因**: archive-backed な推移表示と live entries ベースの短期 sparkline が別々に実装され、期間とデータソースが分かれていた。
- **対策**: `web/src/lib/stats.ts` にカテゴリ別月次推移 helper を置き、Sidebar と Categories ページの両方から参照する。
- **教訓**: retention / trend を示す UI は `data/stats.json` を source of truth にする。新しいカテゴリ推移 UI を追加する場合は、ページ内で独自集計せず共有 helper を使う。

### LL-023: Sources と Status は運用確認面として分離しない
- **事象**: `/sources` と `/status` がどちらも source freshness / source metadata を扱い、ユーザーからページの意義が重複していると指摘された。
- **根本原因**: source inventory と source health を別ページにしたため、確認導線が分かれ、視認性の高い Status ページと情報が重複した。
- **対策**: source registry、freshness、Worker health は `/status` に統合し、`/sources` は互換リダイレクトにする。Nav も Status に一本化する。
- **教訓**: 運用確認系 UI は最も視認性の高い 1 画面を source of truth にする。新しい source 関連情報を追加する場合は `/status` に載せ、別ページを増やさない。

### LL-046: モバイル固定 UI は DOM 子要素数と CSS 列数を二重管理しない
- **事象**: モバイル表示で画面下部の tabbar が崩れ、4 項目の下部メニューに対して右側に空きが出る状態だった。
- **根本原因**: `Portal.astro` の `.mobile-tabbar` は 4 項目だったが、CSS 側が `grid-template-columns: repeat(5, minmax(0, 1fr))` のままで、DOM 子要素数と grid 列数が一致していなかった。既存 E2E は表示と遷移だけを確認しており、bounding box、item 幅、横スクロールを検証していなかった。
- **対策**: `.mobile-tabbar` を `grid-auto-flow: column` と `grid-auto-columns: minmax(0, 1fr)` に変更し、項目数へ追従させた。`tests/e2e/smoke.spec.ts` の mobile tabbar テストに viewport 幅、横スクロールなし、item count、item bounding box の検証を追加した。再発防止として `.claude/skills/ui-display-guard/SKILL.md` を追加した。
- **教訓**: モバイル固定導線、sticky header、floating action など viewport 依存 UI は、表示されるだけでは合格にしない。CSS に item 数を二重管理しない設計にし、Playwright で `scrollWidth <= innerWidth` と固定 UI の bounding box を必ず検証する。

### LL-048: ページ上部バナーは個別カードではなく共通 PageHero にする
- **事象**: Categories / Status のページ上部感が再び弱くなり、モバイル・PC ともページに入った直後に「どの画面か」が分かりにくくなった。
- **根本原因**: Categories は `main` 内の overview card、Status は Worker Health card をページ入口の代替としており、レイアウトや個別ページ改修で簡単にページバナー感が失われる構造だった。トップページ UX 改善時も `index.astro` 専用の `banner` だけを整え、一覧系ページの共通入口パターンを作らなかった。
- **対策**: `web/src/components/PageHero.astro` と `web/src/styles/portal.css` の共通 `.page-hero` / `.page-hero-metrics` / `.page-hero-actions` を使い、通常ページでは `layout` の前に配置する。モバイルでは説明文を 2 行 clamp、actions を非表示、metrics を 2 列・最大 4 件にしてファーストビューを圧迫しない。E2E で desktop/mobile の page-hero 表示、compact height、横スクロールなしを検証する。
- **教訓**: ページの入口情報 (title / purpose / KPI / primary anchors) は個別ページ内カードに紛れ込ませず、共通 page-level component/class と E2E 寸法ゲートで守る。特に mobile は「存在する」だけでなく高さ上限も検証する。

### LL-049: Categories は詳細カードだけでなく compact directory を先に置く
- **事象**: Categories ページに page hero と大きなカテゴリカードはあるが、全カテゴリ名を一望できず、ユーザーがページ全体をスクロールしないとカテゴリ構成を把握できなかった。
- **根本原因**: 詳細カードは trend / type / 最新更新まで載せるため 1 カードあたりの高さが大きく、一覧把握には情報量が多すぎた。Sidebar は desktop では補助になるが mobile では非表示で、ページ本体に compact な category index が無かった。
- **対策**: `categories.astro` の詳細カード群の前に `#category-directory` を追加し、全カテゴリを 2〜5 列のコンパクトリンクグリッドで表示する。表示内容はカテゴリ名、group、live count に絞り、30d / delta は aria-label に含める。E2E でリンク数、desktop/mobile の高さ上限、横スクロールなし、リンク遷移を検証する。
- **教訓**: 「探索用の詳細カード」と「一望用の一覧」は別UIにする。カテゴリや source のような情報アーキテクチャページでは、詳細カードより先に compact directory / index を置き、モバイルでも Sidebar 依存にしない。

### LL-050: mobile で header nav の一部を page top に残さない
- **事象**: Archive / About が mobile bottom navigation に含まれず、代わりに header 内 `.nav` の残りリンクとしてページ上部に表示され続けた。ユーザーから「ナビゲーションバーになく、ページ上部に表示される」と再指摘された。
- **根本原因**: mobile CSS が `.nav [data-mobile-primary] { display: none; }` で Timeline / Categories / Status だけを隠し、Archive / About を header nav の折り返し行として残していた。さらに primary navigation の所有者が header と tabbar に分裂していた。
- **対策**: header の inline nav を廃止し、desktop header は `Categories` / `arXiv` / `Knowledge` の direct shortcut と `Menu` に、mobile bottom tabbar は `Home / Categories / arXiv / Knowledge / Menu` の 5 action に整理する。Archive / About などの secondary destination は `#site-menu` から遷移する。
- **教訓**: viewport ごとに primary navigation の source of truth を分裂させない。direct shortcut は desktop header と mobile tabbar の両方で同じ destination を指し、それ以外の secondary link は hamburger menu に集約する。

### LL-051: top-level Archive にだけ breadcrumb が出る不一致を防ぐ
- **事象**: Categories / Status / About には breadcrumb が無い一方で、top-level の `/archive/` にだけ `Home › Archive` の breadcrumb が表示され、ページ構造が不揃いに見えた。
- **根本原因**: `archive/index.astro` が古い overview 構成のまま `breadcrumb={breadcrumb}` を `Portal` に渡していた。PageHero 導入後も、top-level page の breadcrumb 有無を検証する E2E が無かった。
- **対策**: `/archive/` から breadcrumb prop を削除し、top-level primary destination (`/categories/`, `/status/`, `/about/`, `/archive/`) では `.crumb-bar` が描画されないことを E2E で検証する。Breadcrumb は archive month や detail page など深い階層だけに残す。
- **教訓**: top-level nav destination の page context は `PageHero` に統一する。breadcrumb は「戻る親階層が必要な深いページ」専用とし、top-level には混在させない。

### LL-052: top-level PageHero は width / KPI grid を揃える
- **事象**: Timeline 以外の top-level page で PageHero の幅感が揺れ、サイトデザインの一体感が弱く見えた。
- **根本原因**: `.page-hero` の外側幅は同じでも、Categories / About は 6 KPI・3列、Archive / Status は 4 KPI・2列で、右側 KPI ブロックのカード幅と余白密度がページごとに違っていた。E2E も「表示されること」しか見ておらず、top-level hero の幅・KPI数・KPIカード幅を比較していなかった。
- **対策**: top-level page (`/categories/`, `/archive/`, `/status/`, `/about/`) の PageHero に `page-hero-top-level` を付け、6 KPI / 3列 / 同一 inner width / 同一 metric width を標準にする。Archive / Status は KPI を 6 件に補い、E2E で top-level hero class、inner width、metric count、metric width 差を検証する。
- **教訓**: 共通コンポーネントでもデータ件数・列数がページごとに違うと見た目の幅感は揺れる。top-level の visual system は class と寸法テストで固定し、ページ個別の KPI 数に任せない。

### LL-053: ナビ項目が増えても direct shortcut と secondary destination を分ける
- **事象**: mobile tabbar が `Home / Categories / Archive / Status / About / Search` の 6 項目になり、ユーザーから「ナビゲーションメニューが多すぎる」と指摘された。
- **根本原因**: 以前の再発防止で「全リンクを mobile tabbar に載せる」方向に寄せたため、項目数が増えるほど固定 UI が圧縮され、primary action の優先順位も分かりにくくなった。
- **対策**: `Portal.astro` に shared hamburger menu (`#site-menu`) を置き、desktop header は `Categories` / `arXiv` / `Knowledge` の direct shortcut と Menu、mobile bottom tabbar は `Home / Categories / arXiv / Knowledge / Menu` の 5 action にする。Search は desktop input と menu 内補助 action に移し、Archive / Status / About は menu-owned secondary destination にする。E2E で item count、menu open/close、menu link 遷移、Search 補助 action、横スクロールなしを検証する。
- **追加対策**: `#site-menu` は banner / search / tabbar より上の layer に置き、mobile header には `z-index` を付与する。E2E では menu link の実クリックを通し、背面 CTA が pointer event を奪わないことを確認する。
- **教訓**: fixed bottom navigation は Home、3 つの direct explore shortcut、Menu の 5 action に固定する。secondary destination を直接追加せず、重要な探索入口 (Categories / arXiv / Knowledge) は hamburger に隠しすぎない。

### LL-056: Categories 表示は live index を主指標にし、archive stats を前面に出しすぎない
- **事象**: data 修復後も Categories ページの詳細カードが `all time` / `30d` (archive + stats 由来) を前面に出しており、修正前のカテゴリ偏りが残って見えた。
- **根本原因**: category directory は live count を表示していたが、詳細カードと hero は `STATS.byMonth` / `STATS.byDay` を主表示していた。archive を含む履歴統計と現在の live index の目的が混ざっていた。
- **対策**: Categories の詳細カードは `live` / `live 30d` / `sources` を主指標にし、`all time` を前面から外す。Research group label も `Research / Papers` にして `Research Research` の重複表示を避ける。E2E で category card が `live` を含み、`all time` を含まないことを検証する。
- **教訓**: Categories は「今どのカテゴリを読むか」の画面なので live index を主表示にする。長期推移や all-time は Archive / stats 文脈に寄せ、カテゴリカードでは補助以下にする。

### LL-063: モバイル下部タブは主要導線に絞り、overflow UI には min-width:0 と fallback を持たせる
- **事象**: 6 項目の mobile tabbar が詰まって見え、最重要導線の Timeline も他の項目に埋もれていた。Categories / Archive の初期表示は KPI が縦に伸びて、ページ上部のバナー感や「何ができるページか」の説明が弱かった。
- **根本原因**: 下部固定ナビに全ページ導線を詰め込んでいた。横スクロールの quick link を grid 子要素に入れる際、親/子に `min-width: 0` が無いと flex contents の min-content 幅でページ全体が横に広がる。
- **対策**: mobile tabbar は Categories / Status / Timeline / Search / More の主要 5 項目に整理し、Timeline を中央の強調ボタンにする。grid 子に `min-width: 0` を明示。EntryCard / Featured は `onerror` で `.failed` を付与し、fallback を表示する。
- **教訓**: モバイル固定導線は「全部置く」ではなく頻用導線 + More に分け、最重要導線は中央に置いて視覚的ヒエラルキーを作る。

### LL-068: モバイル中央アクションは同列配置のまま強調する
- **事象**: mobile tabbar の Timeline 中央ボタンが大きく浮きすぎ、Status / Search の表示領域へ被って見えた。
- **根本原因**: `.mobile-home` が `translateY(-13px)` で grid track より縦にはみ出していた。縮小後も `translateY()` が残ると「別列に浮いたボタン」に見え、同列ナビとしての一体感を損なった。
- **対策**: 中央ボタンの `translateY()` を撤廃し、全タブと同じ `min-height` / row に揃える。強調は枠線、背景色、font-weight だけで表現する。
- **教訓**: 固定ナビの中央アクションは、同列配置を崩してまで floating button 化しない。目立たせる場合はサイズや位置ではなく、色・枠線・active 状態で表現する。

### LL-069: visual audit は duplicate controls と broken image fallback を直接検証する
- **事象**: mobile で header と bottom tabbar の両方に hamburger が表示され、Featured panel は空の overlay link が grid item としてレイアウトに参加して崩れた。EntryCard / Featured の外部サムネイルも image load failure 時に fallback が表示されず broken image icon が残り得た。
- **根本原因**: Persona / self-critique のレビューが「導線があるか」「E2E が通るか」に偏り、DOM 上の visible duplicate controls、grid child の通常 flow 参加、`img.onerror` 後の fallback 表示まで検証していなかった。
- **対策**: mobile では `header .menu-trigger` を非表示にし、`#site-menu` を bottom tabbar 起点の bottom-sheet に統一。Featured の空 overlay link は削除して通常のタイトルリンクをクリック対象にし、thumb/body の grid flow を安定化する。Featured / card thumbnail は image と deterministic fallback を同じ grid cell に重ね、synthetic error event で fallback を表示する E2E を追加する。
- **教訓**: UI レビューはスクリーンショット印象だけでは不十分。duplicate controls、bounding box、通常 flow に残った invisible element、画像失敗時の表示を Playwright で直接検査する。

### LL-070: mobile first-view は「壊れていない」だけでなく余白量を測る
- **事象**: build / smoke / persona audit が通っていても、mobile first-view で hero 後の stats と長い section note が縦余白を作り、最初の Featured article が 483px 付近まで下がっていた。
- **根本原因**: レビュー基準が overflow / fixed nav / クリック可否に偏り、「最初の判断対象が何 px で出るか」「重複情報が first-view を押し下げていないか」を測っていなかった。
- **対策**: mobile では hero と重複する stats を非表示にし、section note / count を畳んで Featured を 326px 付近まで上げた。E2E に `featuredBox.y <= 340` の寸法ゲートを追加する。
- **教訓**: UX レビューでは vertical density を定量化する。`scrollWidth` だけでなく、first actionable content / first article の `y` 座標、前後セクションの gap、重複 KPI の有無を Playwright で記録する。

### LL-071: mobile 通常カードのサムネイルは補助情報として扱う
- **事象**: Deep-dive timeline の mobile 通常カードで OGP thumbnail がカード幅いっぱい・高さ 168px で表示され、画像の存在感が本文より強く、どこまでが 1 つの記事パネルか分かりづらかった。
- **根本原因**: desktop の media card を mobile で単純に縦積みし、thumbnail をカード上端に全面表示したため、カード境界より画像の白背景や次カード画像が視覚的な区切りになっていた。E2E も thumbnail fallback と panel height は見ていたが、通常カードの thumbnail サイズとカード間 gap を測っていなかった。
- **対策**: mobile 通常カードは本文を full-width のまま維持し、OGP thumbnail は非表示にする。要約バッジは本文と横並びにせず縦積みにして、要約テキストも full-width で読ませる。カードごとに border / shadow / margin gap を強め、E2E で本文幅、summary text 幅、mobile thumbnail 非表示、隣接カード gap、desktop thumbnail fallback を検証する。
- **教訓**: mobile の記事一覧では OGP 画像を主役にしない。読む判断に必要な title / summary / source を優先し、通常カードの thumbnail は mobile では省略してよい。通常カードの表示修正では「画像が出るか」だけでなく「画像・バッジ・横並び UI が記事境界や本文折り返しを邪魔していないか」を寸法で確認する。

### LL-083: DailySummary の「LAST 7 DAYS」が stats プロップ未渡しで publishable-live fallback に潰れ、収集停止に見えた
- **事象**: トップの「LAST 7 DAYS」グラフが `9,2,1,0,1,1,1` と激減し、ユーザーに「新しい記事が追加されていない」と認識された。実際は `origin/main` が毎時更新され (HEAD=4fd5520, 06-11 05:01 JST)、Cloudflare Pages も最新 commit を 20 分前に production deploy 済みで、収集パイプラインは正常 (`health.sourcesOk=13/13`, `sourcesFailed=[]`, `stats.totals.last24h=184`, 06-11 の collectedAt は 493 件)。
- **根本原因**: `web/src/pages/index.astro` が `<DailySummary entries={primaryEntries} now={now} />` と **`stats` プロップを渡していなかった**。`DailySummary.astro` は本来 `stats.byDay` (archive 込み全件日次, LL-022 / LL-032 の単一情報源) でバーを描く設計だが、`stats` が `undefined` だと `liveCountByDay` (= `isPublishableEntry` を通った AI 要約済み live entry を `publishedAt` で集計) に silent fallback する。`isPublishableEntry` は deterministic fallback (要約バックログ `fallbackTotal=349`, 25%) を除外するため、直近日ほど publishable が少なく、バーが 1 桁に潰れていた。`stats.byDay` の実値は `78,32,60,86,113,86` で健全。
- **対策**: index.astro で `import { STATS } from "../lib/stats.ts";` し `<DailySummary entries={primaryEntries} stats={STATS} now={now} />` を渡す。ビルド出力の spark バーが `78,32,60,86,113,86`(+当日は stats 未集計のため live fallback) になることを確認。回帰防止に `tests/e2e/smoke.spec.ts` へ「7-day バー 7 本の max > 20」を assert する非鮮度依存テスト (`home Last 7 days chart reflects stats.byDay activity`) を追加。
- **教訓**: `stats.byDay` を使う設計のコンポーネントに stats を渡し忘れると、silent fallback で「収集停止」に見える致命的な誤表示になる。retention / trend を示す UI は LL-022 / LL-032 の通り `data/stats.json` を単一情報源にし、**stats を消費する component には必ず stats prop を渡す**。「非空か」だけでなく「正しい母集団 (全件 vs publishable のみ) を数えているか」を回帰テストで数値ガードする (agentic §4.7)。chart が collection 実態でなく enrichment backlog に引きずられていないかを疑う。

### LL-084: カテゴリ trend/sparkline は live index ではなく stats.byDay を集計源にする (LL-083 の兄弟)
- **事象**: トップ「LAST 7 DAYS」と同じ「記事が更新されない」誤認が、サイドバー / カテゴリページの30日スパークラインでも発生。本番 HTML 実測で直近日 (例 copilot 06-10:0, 06-12:0, 06-14:0) が 0 付近に潰れて見えていた。実際の収集は健全 (origin/main は毎時更新・直近24時間で224件)。
- **根本原因**: `web/src/lib/stats.ts` の `categoryDailyTrend` が、コメントには「derived from data/stats.json」と書いてあるのに実装は live `ALL_ENTRIES` を `publishedAt` で数えていた。live index は per-source cap / retention tier (LL-032/LL-066) で古い entry を evict するため、直近日が過少カウントされる。この関数は `categoryDailySpark`・`categoryWeekOverWeek` 経由でサイドバー・カテゴリカード・カテゴリ詳細 Trend・WoW KPI の4面に波及していた。
- **対策**: `categoryDailyTrend` を `STATS.byDay` (archive 込み全件日次, LL-022/LL-032 の単一情報源) の `byCategory[category]` を集計源にするよう変更。コメントどおりの contract に実装を一致させた。typecheck / build:web / e2e (`category trends match`, `category detail trend chart`) で検証。`stats.byDay.byCategory` は直近日も 7〜11 カテゴリ分の実数を保持済み。
- **教訓**: 「LAST 7 DAYS」(LL-083, DailySummary) と同じ root-cause family。日次/週次の trend 可視化は live index ではなく stats.byDay を集計源にする。コメントに source of truth を書いたら実装が本当にそれを読んでいるか確認する (コメントと実装の乖離は静かに退行する)。新しい trend UI を足すときは `categoryDailyTrend` / `stats.byDay` を経由させ、live entries を直接 `publishedAt` で数えない。

### LL-091: lane ページに Timeline サイドバー + 重い EntryCard を流用すると破綻する
- **事象**: ユーザーから「arXiv と Knowledge ページに Timeline カテゴリのサイドバーがあるのはおかしい。Knowledge はレイアウトがひどい」と指摘。実際 `/arxiv` と `/knowledge` が `<Sidebar active="..." />` (Timeline カテゴリ一覧, `aside.left`) を表示し、別レーンなのに無関係なカテゴリナビが出ていた。さらに Knowledge は `EntryCard` (Timeline 用の重いカード, 高さ261-304px) を 2 列 grid で並べ、グループパネル高が GitHub Copilot Blog で 1299px、Anthropic Engineering (3件) で 757px まで伸び、**巨大な空白パネル**が連続していた。
- **根本原因**: (a) lane ページ (arXiv/Knowledge) を実装するとき、既存の news Timeline ページのレイアウト (`.layout` 3カラム + `Sidebar`) をそのままコピーしたため、Timeline 専用の `Sidebar` (カテゴリ一覧) を別レーンに持ち込んでいた。`Sidebar` の `active` 型に `"arxiv"` まで足していたのが「arXiv でも出して良い」という誤った前提を強化していた。(b) Knowledge の知見一覧に Timeline 用 `EntryCard` を流用。EntryCard は OGP サムネ・タグ・要約・メタを持つ高さのあるカードで、3-7 件を 2 列 grid に置くと「カード高 × 行数 + グループ padding」でパネルが過剰に縦伸びし、内容に対して空白が支配的になった。
- **対策**: (1) `Sidebar` は **news Timeline 系ページ専用**と R-023 で明文化。lane ページからは `Sidebar` import を削除。(2) `.layout.lane-layout` (2カラム: main + 右 rail、`max-width:980px` で右 rail 非表示・1カラム化) を `portal.css` に追加し、arXiv/Knowledge をこれに切替。(3) Knowledge は `EntryCard` をやめ、`.knowledge-item` の軽量リストカード (タイトル + 2行 clamp 要約 + 相対時刻、`titleForLangWithFallback`/`summaryForLangWithFallback` で多言語) に変更。グループ高は GitHub Copilot 1299→795px、Anthropic 757→411px に圧縮。(4) lane ページ固有の補助 (arXiv code meaning/tags、Knowledge sources) は右 `aside.right` に集約。(5) E2E に「lane ページに `.layout aside.left` が 0 件」「`.layout.lane-layout` 表示」「Knowledge グループ高が item 数に対し過大でない」を追加。
- **追加根本原因 (2026-06-16 中間幅の崩れ)**: 上記 (2) の `.lane-layout` 基本ルールは 2 カラムだったが、ユーザーが「ウィンドウを狭めると壊れる」と指摘。実測すると **981-1180px で 3 カラム (`188px 628px 220px`、左に幅 188px の空カラム)** になっていた。真因はグローバル CSS の **timeline 専用レスポンシブ media query が `.lane-layout` にも適用されていた**こと: `@media (max-width:1180px) and (min-width:901px) { .layout:has(> aside.right:not(:empty)) { grid-template-columns: 188px minmax(0,1fr) 220px } }`。`.lane-layout` も `aside.right` を持つのでこの 3 カラムルールにマッチし、しかも media query は base の `.lane-layout` ルールより**後ろ**にあるため上書きしていた (R-009 系: グローバル CSS の詳細度/順序が後勝ちでレイアウトを壊す)。`@media (max-width:1100px) { .layout { 200px 1fr } }` も同様に lane を 2 カラム左 200px 化していた。
- **追加対策**: timeline 専用の `.layout` media query を `.layout:not(.lane-layout)` にスコープして lane を除外し、`.lane-layout` には `.layout.lane-layout` の高詳細度 + **自前の完結したレスポンシブ集合** (≥1181px: `1fr 300px` / 981-1180px: `1fr 260px` / ≤980px: 1 カラム + 右 rail 非表示) を与えた。E2E に「lane ページは全幅 (1280/1180/1100/1000/981/980/901/768/390) で 3 カラムにならない・`aside.left` 無し・横スクロール無し」の回帰テストを追加。検証は 1 幅だけでなく**ブレークポイント前後を含む複数幅**で grid 列数を実測する。
- **教訓**: ページを新設するとき、既存ページの layout を丸ごとコピーすると、そのページ専用の構造 (Timeline カテゴリ sidebar) まで持ち込んでしまう。**そのページの情報設計に合うレイアウトか**を確認する。一覧表示のカードは「一覧の密度」に合った重さを選ぶ — 詳細閲覧用の重いカード (OGP/タグ/メタ付き) を恒久知見の一覧に流用すると、空白だらけで可読性が落ちる (LL-049 の "詳細カード vs compact 一覧" と同型)。新ページの完了ゲートにスクショ + グループ/パネル高の寸法測定を入れ、「表示されている」だけでなく「縦密度が適切か」を確認する。**さらにレイアウト検証は 1 幅 (例: 1280px) だけで合格にしない**: グローバル CSS の `.layout` 等の共有セレクタには複数の media query があり、新バリアントが中間幅で意図せず上書きされる。`:has()` や属性ベースの共有ルールは新クラスにも match するので、新レイアウトは (a) 共有 media query を `:not(.new-variant)` で除外し、(b) 自前の完結したレスポンシブ集合を高詳細度で与え、(c) E2E でブレークポイント前後の複数幅 (desktop / mid / tablet / mobile) の grid 列数・横スクロールを実測する。

### LL-093: 「空白を消す」に振りすぎて殺風景化 + Astro scoped style はコンポーネント境界を跨がない
- **事象**: LL-091 で Knowledge の巨大空白を直す際、EntryCard をやめて `.knowledge-item` の**テキストだけのリスト**にした。ユーザーから「レイアウトが酷い、サムネイルもない、殺風景で見づらい」と再指摘。実際、同じグレーの箱が延々と続き視覚階層ゼロ・サムネイル無し・1280px で 1 列のみで右に大きく間延びしていた (agentic §9.5「殺風景化も禁止」に違反)。
- **根本原因**: (a) LL-091 で「縦密度を上げる=テキストリスト化」と短絡し、視覚的魅力 (サムネイル・色・階層) を犠牲にした。evergreen entry の OGP 画像保有率は 23% (5/22) しかなく「画像が無いからテキストだけ」にしたが、これは**画像が無いなら deterministic artwork を出す** (LL-064/CategoryThumb と同型) で解決すべきだった。(b) 作り直しで `KnowledgeCard.astro` コンポーネントを新設したが、その `.kg-*` スタイルを**呼び出し側の `knowledge.astro` の `<style>` ブロックに書いた**。Astro の scoped style は `[data-astro-cid-XXXX]` をそのコンポーネントのテンプレート要素にだけ付与するため、`knowledge.astro` スコープの `.kg-thumb` は `KnowledgeCard.astro` が描画する `.kg-thumb` 要素 (別 cid) に**一切適用されなかった**。結果 `aspect-ratio:16/9` が効かず thumb 高が 22px に潰れた (CSS は「存在する」が「適用されない」)。
- **対策**: (1) `KnowledgeCard.astro` を作り、全カードに **16:9 サムネイル** (実 OGP 画像 `entry.image` を `object-fit:cover`、無い/壊れたら `onerror` で `has-image` を外し**カテゴリ色グラデ + 絵文字の deterministic artwork** にフォールバック) + favicon + host + 相対時刻 + タイトル(3行clamp) + 要約(2行clamp) + カラータグを表示。(2) 2 列レスポンシブグリッド (`repeat(2,minmax(0,1fr))`, ≤620px で 1 列) で間延び解消。hover で持ち上げ。(3) **`.kg-*` スタイルは要素を所有する `KnowledgeCard.astro` 自身の `<style>` に置く** (scoped style はコンポーネント境界を跨がない)。`.knowledge-card-grid` のように呼び出し側 (`knowledge.astro`) のテンプレートに直接ある要素だけ呼び出し側に残す。(4) E2E に「各グループ先頭カードの `.kg-thumb` 高が >80px (16:9 が効いている=潰れていない)」を追加。
- **教訓**: (1) 「縦密度を上げる/空白を消す」は「装飾を全部削る」ではない (agentic §9.5: 殺風景化も禁止)。一覧カードは**サムネイル・色・視覚階層**を保ったまま compact にする。画像が無い前提のソースでも、broken thumb ではなく deterministic artwork (カテゴリ色 + 絵文字グラデ) を必ず出す (LL-064)。(2) **Astro の `<style>` は scoped で、別コンポーネントが描画する要素には適用されない**。子コンポーネントの要素のスタイルは子コンポーネントの `<style>` に書く。呼び出し側に書くと「CSS は存在するのに効かない」無言の崩れになる (computed で `aspect-ratio` が見えても要素に cid 属性が無ければ未適用)。要素の `data-astro-cid-*` 属性とスタイルのスコープ cid が一致するか、崩れたら必ず確認する。(3) UI 修正の検証は寸法実測 (thumb 高・カード高) + スクショ目視の両方を完了ゲートにする。

### LL-094: 画像が無いカードに大きな fallback artwork を出すのは逆に無駄 + image フィールドの型を確認する
- **事象**: LL-093 で「画像が無いなら deterministic artwork (16:9 の大きな絵文字グラデ) を出す」と決めたが、ユーザーから「サムネイルに画像がないのに、無駄に絵文字のデザインだけが大きく表示されていて無駄」と指摘。evergreen の 77% が画像無しなので、大きな絵文字ブロックが大量に並んで冗長だった。さらに調査で `KnowledgeCard` が `entry.image` を `<img src={entry.image}>` に直接渡していたが、**`image` は文字列でなく `{ src, origSrc, alt, width, height, source }` オブジェクト**で、画像ありカードは `src="[object Object]"` で実画像が出ていなかった (EntryCard は `entry.image.src` と `typeof img.src === "string"` で正しく扱っていた)。
- **根本原因**: (a) 「画像が無いなら必ず artwork で埋める」を一律適用したのが過剰。一覧では**画像がある記事だけサムネイルを出し、無い記事はサムネイル領域ごと省く**のが密度・情報量ともに最適。artwork は「全カードを 16:9 に揃える」ための装飾だったが、内容ゼロの 16:9 が大量に並ぶと逆に無駄スペースになる。(b) `entry.image` の型を確認せず文字列と仮定した。既存の EntryCard が `image.src` を使っていたのを見れば気付けた (横展開の確認不足)。
- **対策**: (1) `hasImage = typeof entry.image?.src === "string" && len>0` に修正し、`<img src={entry.image.src}>` にする。(2) 画像が**無い/壊れた**カードは `.kg-thumb` を**描画しない** (`{hasImage && <div class="kg-thumb">}`、`onerror` で card に `no-image` を付け thumb を `remove()`)。(3) 画像無しカードは殺風景化を防ぐため、**左端にカテゴリ色の細い 3px アクセント** + favicon 左の小さな絵文字マークだけにする (大きな artwork は廃止)。(4) 画像ありは従来どおり 16:9 サムネイル。(5) E2E を「描画された `.kg-thumb` は全て高さ >80px (=実画像、潰れ無し)。no-image カードは `.kg-thumb` を持たない」に更新。実測で画像あり4件 (naturalWidth 1920)・画像なし9件 (thumb 無し・カード高 153px) を確認。
- **教訓**: (1) fallback は「全要素を埋める」より「無いものは出さない」方が良い場合がある。一覧サムネイルは「画像がある時だけ出す」+「無い時はテキスト中心 + 小さなアクセント」が密度・情報量で優れる。装飾で 16:9 を無理に揃えると content の無い大箱が並ぶ。(2) **データフィールドの型を仮定しない**。`entry.image` のような構造体を `<img src>` に渡す前に型定義 (`data.ts` の `image?: { src: ... }`) と既存の使用箇所 (EntryCard) を確認する。`[object Object]` 系のバグは型を見れば防げる。(3) 同種 UI (EntryCard) が既にある場合、その実装の data の扱い方を横展開で参照する。

### LL-095: ナビ位置 (左/右) はサイト全体で揃える + lane rail は簡素にしない
- **事象**: ユーザーから「Timeline や Categories ページは左にナビがあるのに、arXiv や Knowledge は右にあって分かりづらい。見栄えも簡素でつまらない」と指摘。実際 Timeline/Categories は `Sidebar` (`aside.left`) が左、lane ページ (arXiv/Knowledge) は補助情報を `aside.right` に置いており、ページ間でナビ位置が左右に割れていた。
- **根本原因**: R-023 で「lane に Timeline カテゴリ sidebar を出さない」を正しく決めたが、**ナビの左右位置の一貫性**を考慮せず、lane を作るとき「補助だから右」と安易に右 rail にした。サイト内でナビ位置が割れると、ユーザーは毎ページ目線を左右に振り直すことになり摩擦になる。さらに lane rail は `side-card` にテキストを並べただけで、Timeline sidebar のようなブランド感・情報密度が無く簡素だった。
- **対策**: (1) `.layout.lane-layout` を `grid-template-columns: 264px minmax(0,1fr)` (左 rail + main) に変更し、DOM でも `aside.lane-rail` を main より前に置く。Timeline/Categories と同じ**左ナビ**に統一。`aside.right` は廃止。(2) lane rail をリッチ化: 先頭に `.lane-rail-id` (カテゴリ色グラデ背景 + 色付きアイコン + レーン名 + 説明 + 大きな件数 stat) を置き、その下に lane 固有補助 (arXiv=code meaning/paper tags、Knowledge=sources/Tip) を並べる。`--cat-color` を lane 色 (arXiv `#93c5fd` / Knowledge `#34d399`) に設定。(3) 既存の lane-layout 用 media query (LL-091 の `:not(.lane-layout)` スコープ) はそのまま活かし、≥981px=2カラム / ≤980px=1カラム + rail 非表示。E2E に「`aside.lane-rail` が main より左」「`aside.right` 0 件」「全幅で 3 カラム化なし・横スクロールなし」を追加。実測で rail left 48 < main left 336、全幅 OK。
- **教訓**: (1) **ナビゲーション位置 (左/右、上/下) はサイト全体で統一する** (NN/g の一貫性原則)。1 ページだけ違う側にナビを置くと「補助情報としては正しい」配置でも、回遊時の認知負荷になる。新ページを作るときは既存ページのナビ位置を確認し揃える。(2) サイドバー/レールは `side-card` を並べるだけにせず、ページの identity (アイコン + 名前 + 主要 stat) を先頭に置いて情報の入口にする。簡素 = つまらない。(3) UI の「分かりやすさ」はコンポーネント単体でなく**ページ間の一貫性**で決まる。レイアウト変更時は単ページのスクショだけでなく、姉妹ページ (Timeline ⇔ lane) と並べて構成が揃っているか確認する。

### LL-096: サムネ有無でカードの寸法を変えない (一覧は全カード同一レイアウト)
- **事象**: LL-094 で「画像があるカードだけ 16:9 サムネを出し、無いカードはサムネ無し」にしたところ、ユーザーから「サムネイルの有無でパネルのサイズが変わると見づらい。有無に関わらず同じレイアウトにして」と指摘。実際、画像ありカードは高さ 381px (縦 16:9 サムネ + body)、画像なしは 153px (body のみ) で、グリッド内で高さがバラバラだった。
- **根本原因**: LL-093→094 で「縦型カード + 上に 16:9 サムネ」を採り、サムネの有無でカードの**主要寸法 (高さ) が変わる**構造にした。一覧グリッドでは隣接カードの高さがバラつくと視線が乱れて読みづらい。「画像があるかどうか」はカードの寸法を決める軸にすべきでなかった。LL-094 の「無いものは出さない」を寸法まで適用したのが行き過ぎ。
- **対策**: **横型 (horizontal) カードに変更し、全カードを同一レイアウト・同一高さに統一**。`.kg-card-link` を `grid-template-columns: 116px minmax(0,1fr)` (固定幅サムネ枠 + body)、`min-height: 116px` にし、サムネ枠は**画像有無に関わらず常に存在**する。画像ありは実画像を `object-fit:cover`、画像なしは枠内に**小さな絵文字 (1.7rem) + カテゴリ色の控えめなグラデ**を出す (LL-094 の「大きな 16:9 が無駄」は枠が 116px と小さいので解消)。`.kg-card { display:flex }` + `.kg-card-link { width:100% }` でグリッド行内で高さを揃える。実測で全 13 カードが同一高さ 140px (`uniqueHeights:[140]`)、画像あり4・なし9 すべて同寸。E2E に「全 knowledge カードが単一高さ」「各カードに `.kg-thumb` が 1 つ」を追加。
- **教訓**: 一覧/グリッドのカードは、**コンテンツの有無 (画像・要約・タグ等) でカードの主要寸法を変えない**。可変要素は固定枠の中で吸収する (画像枠は常に同サイズ、中身が画像かプレースホルダーかだけ変える)。「無いものは出さない」(LL-094) は良い原則だが、**それを寸法に適用するとカード高がバラついて一覧が乱れる**。要素の出し分けは「枠内の中身」で行い、「枠の有無」で行わない。サムネ付き一覧は縦型 (サムネ上) より**横型 (サムネ左 + 固定幅)** の方が高さを揃えやすい。検証は「全カードの高さが 1 種類か」を実測する。

### LL-103: カテゴリ一覧は vendor グループ定義順でなくアルファベット順 + 絵文字アイコンにする (ナビは予測可能な順序を優先)
- **事象**: ユーザーから「サイドバーのカテゴリがバラバラ。アイコン付き・アルファベット順にしないのはなぜ」と指摘。サイドバーは vendor group (Microsoft→Anthropic→OpenAI→…) で分け、グループ内は `CATEGORY_META` 定義順、アイコンは 2 文字タイル (Co/Cl) だった。9 グループ中 5 つが 1 カテゴリのみでグループ分けの利点が薄く、順序が定義順なので予測不能に見えていた。
- **根本原因**: `CATEGORY_META` は authoring 順で、各表示箇所 (Sidebar / categories directory / about coverage) がそれをそのまま定義順で `.map` していた。絵文字は `CATEGORY_META.emoji` に定義済みだが未使用で、代わりに 2 文字 initial を表示していた。
- **対策**: `data.ts` に `CATEGORIES_BY_NAME` / `CATEGORIES_BY_SHORT_LABEL` (アルファベット順) と `shortLabel` フィールドを追加し単一ソース化。**ナビ系一覧** (Sidebar、categories の compact directory、about coverage) をアルファベット順 + アイコンに統一。ただし **Sidebar は狭い/高密度なので絵文字より 2 文字タイル (brand color) の方が読みやすい** とユーザー指摘 (スクショ: 絵文字 + sparkline + count で長い名が truncate・絵文字の視覚ノイズ) → サイドバーは 2 文字タイルに戻し、幅のある categories ディレクトリ/カード・about coverage は絵文字を維持 (アイコンの種類は面の密度で使い分ける)。categories の**詳細カード**は探索文脈のため group 構造を維持しつつ、group も group 内もアルファベット順 + 絵文字に。**活動順 (DailySummary の主要カテゴリ=件数 desc) は目的が違うので順序維持**。Knowledge ページの Sources nav は当初「出所別だから件数順」と判断したが、ユーザーが「アルファベット順? 絵文字?」とスクショで再指摘 → ナビ一覧の一貫性を優先し **Knowledge sources も A→Z + favicon アイコン** (`sourceLabel` でソート、source URL から favicon) に統一。e2e に「サイドバー 14 件が A→Z かつアイコンが非 ASCII (絵文字)」「categories directory が A→Z」「Knowledge sources が A→Z + favicon」の回帰テストを追加。
- **教訓**: 一覧の並び順は**その一覧の目的**で決める。ナビ/ディレクトリ (探す) は**予測可能な A→Z**、ダッシュボード (今の活動) は**件数/新しさ順**。レーンの source グルーピングも、ナビとして並べるなら A→Z にする (ユーザーは「一覧は基本 A→Z」を期待する — 件数順は活動ダッシュボードだけに留める)。authoring 定義順をそのまま UI に出すと「バラバラ」に見える。並び順とラベル/アイコンは `CATEGORY_META` 由来の単一ソース helper (`CATEGORIES_BY_*`) に集約し、各ページが独自に `.map(定義順)` しない。アイコンはデータに既にあるなら (emoji) それを使い、2 文字コードのような代用を出さない。LL-057 の parent-group taxonomy は categories 詳細カードで維持し、ナビ系はフラット A→Z にするという**面ごとの使い分け**で両立する。

### LL-114: ページ別の max-width ハードコードはレイアウト drift を生む — 基底から継承して単一情報源にする
- **事象**: ユーザーから「記事ページ (`/e/[id]`) と Dashboard ページ (`/`) でサイドバーと中央パネルの幅が違う。記事ページの方が中央パネルが広くて良いので合わせてほしい」と指摘。実測すると Dashboard はワイド画面でキャンバス全体が中央寄せで両側に大きな余白が出て「狭く」見えていた。
- **根本原因**: 両ページとも同じ `.layout` (sidebar + main grid, `max-width:1440px`) を使うのに、Dashboard だけ `.home-layout` で `max-width:1180px` を**ページ別にハードコード上書き**していた。記事ページは `.layout` の 1440px を使うのでワイド画面いっぱいに広がり sidebar が左寄せ。Dashboard は 1180px で中央寄せのため、同じ sidebar 幅・同じ grid なのに「中央パネルが狭い」体感になっていた。ユーザーの「記事ページの方が中央パネルが広い」は視覚的には正しいが、技術的には Dashboard の main **カラム**自体はむしろ広かった (right rail が無いため)。真因は「キャンバス全体の max-width 上限」がページ別にずれていたこと。
- **対策**: `.home-layout` から `max-width:1180px` を**削除**し、基底 `.layout` の 1440px を継承させた (`grid-template-columns: 232px minmax(0,1fr)` は維持し right rail 無しの 2 カラムは保つ)。1440 を再ハードコードせず「継承」にしたのは、将来 `.layout` の canvas 幅を変えたとき両ページが自動追従し、**単一情報源**になるため。Playwright で 1512/1440/1280/1100/760px を実測し、両ページが同一キャンバス幅・同一 sidebar 左位置・横スクロール無し・モバイル単一カラム化を確認。
- **教訓**: 同じレイアウト基底を共有するページで「幅が違う」と言われたら、ページ別の `max-width` / `width` ハードコード上書きを疑う。差分を修正するときは**別の固定値を再ハードコードせず基底から継承**させ、単一情報源にする (LL-022/032/083 の「単一情報源」原則と同型)。レイアウト幅の体感差は印象でなく Playwright で複数 viewport の canvas/sidebar/main の bounding box を実測して切り分ける (R-021)。「中央パネルが狭い」の正体が main カラム幅ではなくキャンバス全体の中央寄せだった、のように体感と実測がずれることがある。

### LL-122: Timeline の「記事パネルが間延び」は右 rail 不在 — 既存の孤立 CSS を再利用し全 timeline 面に rail を設置
- **事象**: ユーザーから「timeline 画面は右サイドバーが無いので記事パネルが間延びして見える。右側サイドバーを設置しないか」と指摘。実測すると 1440px で home の main カラムが ~1130px まで広がり、記事カードが全幅に伸びて右境界が無く、視線の終端が定まらない「間延び」状態だった。さらに調査で `/page/[n]`・`/t/[tag]`・`/t/[tag]/page/[n]` は `<aside class="right"></aside>` を**空のまま**描画しており (pre-existing の空カラムバグ)、3 カラム grid の右トラックが常に空白だった。
- **根本原因**: (1) 基底 `.layout` は元々 3 カラム (`232px 1fr 280px`) だが、home は `.home-layout` で 2 カラム上書きして右 rail を持たなかった (LL-114 で max-width 上書きは消したが、2 カラム構成と右 rail 不在はそのまま残っていた)。右トラックが無い分 main が広がり間延びした。(2) commit `e5f25f8` で home 用の rail CSS (`.home-right`/`.home-side-metric`/`.home-source-row` 一式) が**実装されたが未配線のまま孤立** (orphaned CSS) していた。(3) deep-dive ページ群は右 aside を置きながら中身を入れ忘れた空カラムだった。要するに「rail を出す CSS は全部あるのに、どの timeline 面でも配線されていなかった」。
- **対策**: 孤立 CSS を**作り直さず再利用**する単一の `web/src/components/TimelineRightRail.astro` を新設 (3 カード: TODAY'S PULSE = `DASHBOARD_METRICS` の 4 metric tile + /status リンク、MOST ACTIVE SOURCES = `entries.slice(0,200)` の上位 5 ソース + All source status リンク、TRENDING TAGS = `trendingTags(10)` の tag cloud)。home (`index.astro`) は `.home-layout`→`.layout` に戻して rail を配線、deep-dive 3 ページの空 aside を同コンポーネントで置換 (paged は `MAIN_TIMELINE_ENTRIES`、tag 系は `all` + `#${tag} insights` ラベル)。dead な `.home-layout` CSS を削除。レスポンシブは既存の `:has(> aside.right:not(:empty))` ルールがそのまま効き、≥1181px=rail 280px / 901-1180px=compact 220px / ≤900px=rail 非表示 2 カラム / ≤760px=1 カラム。lane ページ (`/arxiv`,`/knowledge`) は `.layout` の media query が `:not(.lane-layout)` scope なので不変 (R-023/LL-091)。結果 1440px の main が 1130→824px に constrain され間延び解消。E2E に「home desktop で rail + 3 カード可視・`.home-layout` 0 件」「rail が main を <850px に constrain・3 grid track・横スクロール無し」「mobile で rail hidden」「lane ページに `aside.right` 0 件・`lane-rail` 可視」を追加 (29 tests PASS)。
- **教訓**: (1) 「UI 要素が無い/空に見える」と言われたら、まず**その要素の CSS が既に存在して未配線 (orphaned) でないか**を grep で確認する — 作り直す前に再利用できることが多い (今回 rail CSS は 100% 揃っていて配線だけが欠けていた)。(2) 共有レイアウト基底 (`.layout`) を**ページ別クラスで上書き**すると、その上書きが意図を外れて残りやすい (LL-114 で max-width は消したが 2 カラム化は残存)。基底に寄せて単一情報源にする。(3) 同じ aside を持つ複数ページ (home/paged/tag/tagpaged) は**1 コンポーネントに集約**して配線漏れ・空カラムを一掃する。(4) レイアウト密度の体感問題 (間延び/狭い) は印象でなく複数 viewport の main/rail の bounding box を Playwright で実測して before/after を出す (R-021/LL-114)。空 aside は「描画されているが中身が無い」静かなバグなので、E2E で `:not(:empty)` か中身の存在を assert する。

### LL-120: 縮んではいけないロゴ/ticker 見出しは中間幅 (721-960px) で潰れる — 固定 + 中間 breakpoint で防ぐ
- **事象**: ユーザーから「幅を狭めるとサイトロゴが縮む、ticker (主要な更新) の記事タイトルが潰れて何の記事か分からない」と指摘。
- **根本原因**: `.logo` に `flex-shrink:0`/`white-space:nowrap` がなく中間幅で圧縮/折返し。ticker の 2 行フル幅レイアウトが ≤720px のみで、721-960px の「中間 squeeze zone」で見出しが潰れていた。
- **対策**: `.logo`/`.logo-mark` を `flex-shrink:0`、`.logo` に nowrap。TickerBar に `@media (max-width:960px)` 2 行 grid を追加し squeeze zone を被覆。R-021 検証で logo 全幅 168x25px 固定、見出し 768px=523/900px=655px と可読、横スクロール 0。
- **教訓**: ロゴ等「縮めてはいけない要素」は flex-shrink:0 + nowrap を初手で。レスポンシブは 1 幅でなく **breakpoint 前後 (720/768/900/960)** を実測し中間 squeeze zone を塞ぐ (LL-091 と同型)。

### LL-126: Status の run 判定は hero/footer で単一 helper を共有し、同一ページ矛盾を E2E で検知する
- **事象**: `/status` で hero は `Run ERR` なのに footer が `run ok` を表示し、同一ページ内で run 状態が矛盾した。
- **根本原因**: `status.astro` は `lastRunHours > 6` を err 判定していたが、`Portal.astro` footer は stale run を見ず `copilotOk/sourcesFailed/fallbackPercent` だけで run ラベルを決めていた。判定ロジックが 2 箇所に分散して drift し、text と dot tone の visual state まで揃っていなかった。
- **対策**: `web/src/lib/run-health.ts` に typed helper `deriveWorkerRunStatus()` を追加し、hero/footer の run 判定を共通化。`lastRunAt`・`copilotOk`・`sourcesFailed`・`fallbackPercent`・pending 件数を同一入力で評価し、footer の dot も同じ derived tone を class/data 属性で受けるようにした。E2E に「Status hero の `Run (OK|WARN|ERR)` と footer の `run ...` が一致する」回帰テストと dot tone 検証を追加した。
- **教訓**: 同じ意味の状態ラベル (run health) を複数 UI 領域で出す場合、判定を各コンポーネントに書かない。単一 helper に集約し、text だけでなく visual tone も DOM 上の同一ページ整合性として E2E で直接ゲート化する。

### LL-128: グリッドの列再定義時は子要素の明示配置と境界幅検証を同時に行う
- **事象**: 901-1180px の中間幅で `.top-rank-item` を 3 トラック化した際、`rank-meta` が暗黙 auto-placement で 24px 列に落ち、鮮度バッジが 1 文字縦積みになってカード高さが 700px 近くまで暴走した。
- **根本原因**: ブレークポイントで `grid-template-columns` だけを変更し、`rank-title` / `rank-meta` / `rank-reason` の列・行を全レイアウトで明示しなかった。ページ右 rail の有無で Top-3 パネル幅が大きく変わるのに、viewport 単位の見た目確認だけで component 幅の再配置を検証していなかった。
- **対策**: Top-3 パネルを named inline-size container にし、container query で狭幅時の再配置（title→meta→reason）を制御。`rank-meta` / `rank-title` / `rank-reason` を全 relevant レイアウトで明示配置し、`rank-freshness` / `featured-freshness` は `white-space: nowrap` + 最小幅で atomic に保つ。E2E に境界幅行列 (1181/1180/1100/1050/1000/981/960/901/900/768/390) の bbox・高さ・overflow・badge 寸法チェックを追加。
- **教訓**: グリッド列を再定義するときは「子要素の配置定義」と「境界幅検証」を必ずセットで行う。右 rail 等で利用可能幅が変わる画面は、viewport ブレークポイントだけでなく component 幅を基準に container query で再配置する。

### LL-134: Truthful labels still mislead when identical words hide different semantics
- **事象**: Home の `sources`、Status hero の `Source coverage`、footer の `last batch ... src` がすべて truthful な値なのに、実際には「live entries を持つ active registry sources」「freshness threshold 内の sources」「直近 batch で成功した sources」という**別の母集団**を指していたため、4-persona audit で「同じ sources なのに意味が違う」「pending の横の鮮度 OK が要約完了に見える」と誤読された。さらに Featured と Top-3 は entry ID だけ重複排除していたため、同一 source stream (例: Zed Releases) が両方の decision slot を占有できた。
- **根本原因**: 数値自体は正しくても、ラベルが generic すぎると UI 上で意味が衝突する。特に decision slot / health metric / pending state のような判断導線では、「何の freshness か」「どの source 集合か」「stream 単位か entry 単位か」を明示しないと、truthful data でも誤解を生む。
- **対策**: Home は `Active registry sources` / `収録中ソース` として live-entry coverage を明示し、Status hero は `Fresh sources` と freshness semantics を名指しする。footer の `last batch ... src` は batch semantics のまま維持する。detail の freshness badge には `data-freshness-scope="collection"` と `収集鮮度 OK` / `Source fresh` を付け、Summary pending の隣でも要約完了と誤読されないようにする。Top-3 の候補プールは Featured の **source** も除外し、decision slot の source diversity を保証する。
- **教訓**: UI の warning は「値が嘘か」だけでなく「値の意味が一意に読めるか」で発生する。generic label (`sources`, `freshness`) が複数の母集団・工程に跨るなら、semantic name に分解する。decision-critical slots の重複排除は entry ID だけでなく **source stream 単位**で行う。pending enrichment の隣に出す badge は scope (`collection`, `summary`, `body`) を機械可読属性でも明示する。

### LL-142: freshness の scope は article / source / run を分離して明示する
- **事象**: article detail が viewed entry 自身の `collectedAt` を source freshness として表示していたため、古い記事を読むと source 自体が stale に見えた。一方 quality audit は aggregate `health.lastRunAt` の stale run を severity に反映しておらず、実際には data generation が止まっていても Critical にならなかった。
- **根本原因**: `collectedAt` という 1 つの時刻を、(a) その記事の収集時刻、(b) source の最新 listed activity、(c) pipeline run health の 3 つの意味で混用していた。scope ごとの helper が分かれておらず、article/source/run の freshness が UI と audit で混線していた。
- **対策**: article detail には `latestListedActivityForSource()` を追加し、同一 source の最新 listed entry collectedAt を source freshness に使う。aggregate run health は `deriveWorkerRunStatus()` を quality audit から再利用し、`lastRunAt > 6h` を Critical、`copilotOk=false` を Warning に統一する。viewed article の age (`publishedAt` / own `collectedAt`) は source freshness と分けて扱う。
- **教訓**: freshness は **article age / source activity / pipeline run health** の 3 scope を明示的に分ける。同じ `collectedAt` を使っていても、どの集合の最新値かで意味が全く違う。helper と UI ラベルは scope 単位で共有し、混同を防ぐ。

### LL-150: 後勝ちの重複 media query は非表示にした rail を再表示する
- **事象**: max-width 1100px で right rail を隠しても、後方の 901-1180px ルールが `display:block` を再適用し、980px 付近で 3 カラムが復活した。
- **根本原因**: 同じ selector 群の breakpoint 範囲が非対称で、後に宣言された compact 3-column rule が hide rule と重なっていた。
- **対策**: 3-column range を 981-1180px に限定し、980px 以下は既存 2-column layout と hidden rail を維持する。境界 981/980 の track 数、rail visibility、main 幅、overflow を E2E で固定する。
- **教訓**: responsive range は表示側と非表示側を同じ境界で対称に定義する。重複 media query は CSS 順序で再有効化されるため、境界直前と直後を必ず測る。

### LL-151: source freshness は選択記事の age ではなく source aggregate activity を参照する
- **事象**: Home の Spotlight / Ranked Top 3 が選択記事自身の `collectedAt` で source-feed freshness を判定し、同じ source に新しい listed entry があっても古い記事を stale 表示し得た。
- **根本原因**: 表示ラベルを source-feed freshness に明確化した一方、Home の参照時刻は article age のままで、detail page の source 集約判定とも分岐していた。
- **対策**: `latestListedCollectedAtForEntry()` を共通 helper とし、同 source の最新 listed collection 時刻、選択記事の `collectedAt`、`publishedAt` の順で参照する。Home と detail の両方を同 helper に統一した。
- **教訓**: source freshness は source aggregate activity から判定し、選択記事の age と混同しない。同じ status を出す画面は参照時刻 helper まで共有して drift を防ぐ。

### LL-177: operational status は表示文、programmatic scope、クリック領域を同じ意味単位にする
- **事象**: Status hero の scope 説明が日本語だけで、説明語と実カード見出しも一致していなかった。3 枚の summary card は同じ `data-health-scope` を持ち、`+0` が run 差分か backlog 総数か判別しにくかった。footer は run label だけが link で、隣接する詳細文は同じ表示単位に見えてもクリックできなかった。
- **根本原因**: 運用指標を追加する際、表示 copy、i18n、機械可読属性、pointer affordance を別々に実装し、同じ scope を一意に追跡できる end-to-end contract を持たせていなかった。
- **対策**: `PageHero` に optional bilingual description を追加し、Status 説明を実カード名へ一致させた。summary throughput / backlog / ETA に固有 `data-health-scope` と共通 domain を与え、run 差分値には説明を付けた。footer は run label と batch / pending detail を 1 つの link に統合し、E2E で各 scope、言語切替、全クリック領域を検証した。
- **教訓**: operational dashboard の metric は、見出し、説明、値の母集団、機械可読 scope、クリック領域を 1 つの意味単位として設計する。多言語画面では hero の補助文も toggle 対象にし、隣接して一体に見える status text は一部だけを link にしない。

### LL-185: first-view の判断密度は先頭位置ではなく判断面の末端まで測る
- **事象**: Spotlight と Top-3 の開始位置は viewport 内でも、desktop/tablet の 3 件目は 900px より下にあり、優先記事を一度に比較できなかった。
- **根本原因**: section の `y` だけを density gate にし、panel 全体の bottom と rail による component inline-size を測っていなかった。
- **対策**: 重複 hero links を除去し、761px 以上かつ十分な container 幅では Top-3 を 3 列へ再配置した。tablet の Spotlight を compact 化し、1440x900 / 768x900 で Top-3 panel bottom が viewport 内に入る E2E を追加した。
- **教訓**: 「見え始める」と「比較に必要な全件が見える」は別である。decision-critical group は先頭座標だけでなく最後の item / panel bottom を viewport 境界で検証し、component 幅の変化は container query で扱う。

### LL-191: 外部 favicon endpoint は Cookie、browser issue、全 render spot の実解像度まで監査する
- **事象**: Google S2 favicon endpoint が `NID` Cookie を返し、Lighthouse の third-party cookie / inspector issue を発生させて Best Practices を 77 に落としていた。Cookie を返さない endpoint へ移行後も、Knowledge 見出しの `22px` と記事詳細 byline の `18px` が、32px favicon を高 DPR 端末で拡大するため、mobile Lighthouse の低解像度画像 audit をそれぞれ失敗させた。
- **根本原因**: 小さな装飾画像を無害な外部 asset とみなし、response header、browser issue、natural size と DPR の関係を render spot ごとに確認していなかった。Knowledge だけを直して記事詳細を残したため、同じ helper を使う別 surface で再発した。
- **対策**: `web/src/lib/favicon.ts` に host 正規化と favicon URL を集約し、Cookie を返さない icon endpoint へ全 render spot を移行した。32px endpoint を使う favicon は `16px` 以下で表示し、記事詳細 E2E でも寸法上限を固定する。unit test、全量検索、desktop/mobile Lighthouse で endpoint と解像度を検証する。
- **教訓**: third-party image でも Cookie、ORB、Content-Type、redirect、低解像度拡大の問題を起こす。外部 asset endpoint は response header と DevTools issue に加えて natural size、表示寸法、DPR を確認する。同じ helper の利用箇所は1箇所だけ直さず全 render spot を検索し、表示上限を回帰テストで共有する。

### LL-195: ranking の表示根拠は実スコアと同じ helper から導出する
- **事象**: Top-3 UI は source authority を選定根拠として表示したが、実際の score は importance、recency、release penalty だけで authority を使っていなかった。
- **根本原因**: ranking logic と説明文を別々に実装し、UI が実際には使っていない signal を根拠として表示できた。authority を score へ加えた後も、加算式を `×` と表示し、release/changelog adjustment を説明から落とす drift が残った。
- **対策**: `decisionRankScore()` を共通 helper にし、importance、source authority、recency、source type を同じ加算式へ統合した。説明文も `+` と release/changelog adjustment を明示し、authority だけが異なる同条件 entry の順位が変わる unit test を追加した。
- **教訓**: decision-critical ranking の説明可能性は copy ではなく実装 contract で保証する。表示する signal は必ず score に入り、score の変更は helper と regression test を通す。

### LL-225: mobile grid の stretch と広すぎる sticky selector はカードと補助 panel を同時に壊す
- **事象**: `390x844` の Knowledge card で thumbnail が `92x146px` の縦長 strip になり、`/categories/` の directory と category detail の右 panel がスクロール後も viewport に追従した。
- **根本原因**: mobile breakpoint は grid column 幅だけを変更し、`.kg-thumb` の幅・高さ・self alignment を定義していなかったため、CSS Grid の既定 stretch が card 高まで thumbnail を引き伸ばした。sticky も `aside.right` 全体へ適用され、navigation ではない `.category-side-panel` を巻き込んでいた。sticky selector から除外しただけでは `align-self:start` も失われ、panel が grid row 全高へ stretch する副作用が出た。
- **対策**: mobile thumbnail を `84x84px` の固定正方形として `96px` column 内の中央へ配置し、card 高 `148px` を維持した。category directory と category side panel は `position:static` に戻し、side panel には `align-self:start` を明示した。Playwright で mobile thumbnail の寸法・中央位置・本文非重複・横 overflow と、`1440px` / `1000px` の scroll 前後で category panel が流れ、左 Sidebar だけ sticky offset を保つことを固定した。
- **教訓**: breakpoint で grid track を変えるときは grid item の幅・高さ・`align-self` も一緒に定義する。sticky は broad な `aside` selector ではなく、追従すべき navigation surface だけへ適用する。追従解除の検証は computed style だけで終えず、scroll 前後の座標と意図して残す sticky surface を同時に測る。

### LL-226: uniform card height は画像なし entry の placeholder slot を要求しない
- **事象**: Knowledge 165 件中 104 件 (63%) が実画像を持たず、先頭 12 件でも 11 件が絵文字 placeholder だったため、固定 thumbnail slot が知見の scan を助けず本文幅を削る装飾になっていた。
- **根本原因**: LL-096 の「画像有無で card 寸法を変えない」を「全 card に同じ thumbnail slot を必ず描画する」と解釈し、card 高の一貫性と optional media の有無を分離していなかった。少数の実画像より placeholder が支配的な Knowledge lane では、uniform slot が情報密度を下げた。また fixed height だけを指定して Grid row を auto のままにすると、本文の min-content 高が `160.36px` まで row を押し広げ、`148px` card 内の thumb 中心が `7.18px` ずれた。
- **対策**: card 高は desktop/mobile とも固定したまま、実画像がある entry だけ `.kg-thumb` を描画する。`.kg-card-link:has(.kg-thumb)` で画像ありの 2 column layout を適用し、非対応 browser は server-rendered `.has-image` class で補完する。画像なし・画像失敗時は thumbnail slot を除去して本文を全幅へ広げる。Grid row は `minmax(0, 1fr)` へ拘束し、Playwright で全 card の構造、寸法、synthetic error 後の column 解放を検証する。
- **教訓**: 一覧の rhythm は card 外形の統一で守り、情報がない装飾枠まで統一しない。optional media は実 content があるときだけ表示し、失敗時は空枠や generic artwork ではなく text-first layout へ戻す。fixed-height Grid は column だけでなく row の min-content expansion も拘束し、全 item の中心と overflow を実測する。

### LL-241: sticky header がある hash navigation は実測済み target offset と選択状態を持たせる
- **事象**: Knowledge の Sources rail から source anchor へ移動すると URL hash は変わるが、見出しが sticky header の直下へ入り、どの source を選んだかも視覚的に判別しにくかった。初期値 `92px` も desktop header の実測高 `108.59px` より小さく、見出し上端が header 内へ約 16px 入った。
- **根本原因**: hash link の到達だけを navigation 完了とし、target の viewport 座標と `:target` の視覚状態を acceptance criteria にしていなかった。offset を見た目だけで選ぶと、responsive content を含む header の実高に足りない。
- **対策**: source heading に `scroll-margin-top: 120px` を設定し、target を含む group の border と focus ring を強調した。Playwright で link click 後の target top が header bottom より 8px 以上下にあり、対象 group の target styling が適用されることを固定した。
- **教訓**: sticky header を持つページ内 navigation は hash 変更だけで合格にしない。offset は header の DOM 寸法より大きいことを実測し、target offset、見出しの可視性、選択 group の視覚的な手掛かりを座標と computed style で検証する。

### LL-261: decision density は下段panelだけでなく上段の可変metadataをstress testする
- **事象**: Publisher生成後の`768x900` E2EでTop-3下端が固定footerの安全領域を約25px越えた。現行dataでは余白が約17.5pxしかなく、Featuredのsource名を長い実在相当ラベルへ置換するとmetadataが2行から4行へ増え、Top-3下端が`894.63px`まで押し下がることを再現した。Featuredを固定後もEN表示ではTop-3 geometryがJAと同一なのに、footerが`32.05px`から`49.09px`へ2行化し、安全距離が`18.52px`から`1.47px`へ減った。
- **根本原因**: Top-3自身のcard高さだけを主に検証し、同じdecision pathの上段Featuredと下段footerがdata内容やlocaleで伸びる経路を固定していなかった。Featured metadataは`flex-wrap`へ任せ、source labelに`min-width:0`、nowrap、ellipsisが無かったため、長いsource名がsource内とrow間の両方で折り返した。最初に`721-900px`だけを対象にしたが、実測すると左Sidebarや右railが再表示される`901px`以上でもmain幅が狭まり、同じwrapが再発した。footerはgeneric monospace fallbackの実メトリクスが`html[lang]`で変わり、同じASCII copyでもEN時だけ複数itemが折り返した。
- **対策**: mobile固有layoutを維持する`720px`以下を除き、Featured metadataを固定2行gridにした。authority、importance、source、timeを1行目、freshnessを2行目へ明示配置し、sourceだけを`min-width:0`とellipsisで縮める。ellipsisを使うFeatured/Top-3のsource labelはnative disclosureにし、keyboardとtouchのどちらでもfull labelを確認できるようにした。`721-900px`のfooterは各itemをnowrapにし、補助的なbuild stackだけを隠して1行へ保つ。E2Eは長いsource名を注入し、`721-1181px`を含む境界行列でmetadata高さとellipsisを、`768x900`のJA/EN双方でfooter高さ、Top-3との8px安全距離、full-label recovery、横overflowを検証する。
- **教訓**: first-viewの末端座標が変わる回帰は、失敗した下段componentだけを疑わない。上流にある可変title、metadata、badge、source labelと下流の固定UIをstress入力と全localeで測り、各panelの開始位置と高さを分離する。generic font familyは同じASCII文字列でもdocument languageにより実幅が変わり得るため、fixed footerの安全域は各localeのDOM寸法で固定する。ellipsis導入時は見た目の密度だけでなく、sighted userがfull labelを確認できる回復手段を同時に設計する。

### LL-262: fixed UIとの安全距離はviewport幅だけでなく高さとcontaining blockも検証する
- **事象**: `768x900`ではTop-3が固定footerの上に収まっても、同じtablet幅の`900x844`ではTop-3下端がfooterの安全境界を約55.5px越えた。tablet修正後の全E2Eでは、`1440x900`でもTop-3下端が安全境界を約9.4px越え、低高さの問題がtabletだけに限定されないことが分かった。またsource全文panelを`position:fixed`で追加した際、Top-3 cardのhover transformがfixed要素のcontaining blockになり、panelをviewport基準で配置できない経路があった。
- **根本原因**: responsive acceptanceを幅のbreakpointだけで定義し、固定header/footerが利用可能高さを減らす低いviewportを検証していなかった。低高さ用のpriority header余白もtabletだけを意識した値で、right rail付きdesktopの狭いmain columnではFeaturedとTop-3の合計高に対する余裕が不足した。加えてfixed overlayの祖先にtransformを残すと、見た目のhover効果がoverlayの座標系まで変更するCSS仕様を考慮していなかった。
- **対策**: `721-900px`かつ高さ`900px`以下ではbanner actionsとquick linksを同一行へまとめ、tickerのpaddingを縮めた。priority headerの上余白は高さ`900px`以下の全非mobile幅で縮め、desktopのdecision pathも固定footerから8px以上離した。Top-3 cardのtransformを撤去し、source disclosure panelをviewport基準のfixed UIとして保った。E2Eは`721/760/761/768/900px`を高さ`844px`で、`768x900`をJA/ENで測る境界行列に加え、全smokeの`1440x900`でもTop-3とfooterの安全距離を固定した。
- **教訓**: fixed UIを含むfirst-viewはwidthだけでなく実際に狭いheightもacceptance matrixへ入れ、tablet向けcompact ruleでも同じ高さのdesktopを再検証する。`position:fixed`のoverlayをcard内に置く場合は祖先の`transform`、`filter`、`perspective`を検索し、viewport基準の配置を壊さないことを実ブラウザで確認する。省略labelの回復手段はmouse hover用の`title`だけにせず、keyboardとtouchで操作できる明示controlにする。

### LL-264: 3列cardの1件だけが折り返すとGridの行高が全cardへ増幅する
- **事象**: 最新Publisher dataへ更新すると、`1440x900`のTop-3下端が固定footerへ約13px入り込んだ。3件のcardは同じ`141.48px`高だったが、1件目の`AWS Machine Learning Blog`だけmetadataが`45.40px`へ2行化し、残る2件は`24px`だった。
- **根本原因**: 3列Gridの各cardは同じrow内でstretchされるため、1件の長いsource名によるmetadata折り返しがrow高を決め、残るcardの可変rowまで引き伸ばした。source disclosureは`min-width:0`を持っていても、metadata flex内で縮む比率とtime/freshnessの固定幅を明示しておらず、source、time、freshnessの合計幅がcard本文幅を超えていた。
- **対策**: 3列Top-3ではmetadataをnowrapの1行へ固定し、source disclosureだけを`flex:1 1 0`で縮め、timeとfreshnessは`flex:0 0 auto`で保持した。省略されたsource全文は既存のkeyboard/touch対応disclosureで回復する。E2Eは長いsourceをFeaturedとTop-3の双方へ注入し、metadata高、ellipsis、固定footerとの8px安全距離を境界幅行列と`1440x900`で検証する。
- **教訓**: 同じGrid rowのcardが揃って高くなった場合、全card共通のpaddingだけでなく、最大contentを持つ1件の内部rowを測る。optional labelを省略できる設計では、recoverable labelだけへ縮小余地を与え、時刻や状態badgeのようなatomic metadataは固定幅にする。Gridのuniform heightは最長contentの折り返しを全cardへ増幅するため、実dataに加えて長いstress labelで検証する。

### LL-265: 親flex itemの配分幅より子の最小幅が大きいと内部重なりをpage overflowが検出しない
- **事象**: `761px`でTop-3のsource flex itemは`13.4px`まで縮んだが、子のdisclosure triggerは`44px`を維持し、時刻と`20.6px`重なった。右railが再表示される`981px`でも同じ衝突を確認した。一方、page横overflow、metadata高さ、ellipsisの既存E2Eはすべて合格していた。
- **根本原因**: `flex:1 1 0`は親itemを残余幅まで縮めるが、その子の`min-width:44px`までは配分計算へ反映しない。子は親のcontent boxからはみ出してもdocument全体の`scrollWidth`を増やさないため、page-level overflowだけでは兄弟要素との重なりを検出できなかった。viewport幅が1px変わる箇所でもSidebarやright railの表示切替によりcomponent幅が不連続に狭まっていた。
- **対策**: 3列Top-3で実際に狭くなる`761-836px`と`981-1028px`では、理由行にも含まれる重複時刻をmetadata rowから省き、sourceへ`44px`以上の操作幅を保証して鮮度badgeとのgapを縮めた。Source disclosureはviewport固定panelを子に持つため、祖先へ`container-type`を追加せず、既存layoutのbreakpoint境界をviewport media queryで明示した。E2Eは`761px`と`981px`を含む境界行列でsource trigger、時刻、鮮度badgeの実`DOMRect`を取得し、可視要素間の非交差とsource triggerの操作寸法を直接検証する。
- **教訓**: responsive cardの安全性は親の幅、高さ、page overflowだけで判定しない。interactive childに最小targetがあるflex rowでは、親への配分幅と子の実幅を別々に測り、兄弟の矩形交差を検査する。component queryが自然に見えても、子にviewport固定UIがある場合はcontainment contractと両立するかを先に確認し、両立しないときは実layoutの不連続点をviewport境界として固定する。

### LL-268: viewport固定panelの祖先にtransformやcontainmentを置かない
- **事象**: Source disclosure panelを`position:fixed`で画面中央と下端54pxへ配置したが、Top-3 cardのhover transformとcontainer query用containmentの内側ではviewportではなく祖先を基準に移動した。
- **根本原因**: card単体のmotionとresponsive制御だけを見て、子孫のfixed UIが祖先のcontaining block規則に依存することを設計条件へ含めていなかった。
- **対策**: disclosureを含むFeaturedとTop-3からtransformとcontainer containmentを外し、responsive切替はviewport media queryへ戻した。E2Eでdesktop/tabletのpanel水平中央とviewport下端offsetを実座標で検証する。
- **教訓**: `position:fixed`の子を持つcomponentでは、祖先の`transform`、`filter`、`perspective`、`contain`、`container-type`を変更前に検索する。hover motionやcontainer queryを導入する場合も、fixed descendantの座標系を変えないことを実ブラウザで確認する。

### LL-270: responsive境界行列は標準desktopのfirst-view安全域を代替しない
- **事象**: Top-3のresponsive境界行列は再試行なしで通過したが、全smokeの`1440x900`だけが固定footerとの8px安全距離を約2.5px下回った。
- **根本原因**: 境界行列はsource metadataの折り返しと要素交差を中心に検証し、標準desktopのfirst-view末端を同じtestへ含めていなかった。focused testの成功を全体の垂直密度が安全である証拠として扱っていた。
- **対策**: Top-3のbase上paddingを3px縮め、`1440x900`の一般home smokeとresponsive境界行列を同じproduction buildで逐次実行した。全72件のE2Eが再試行なしで通ることを完了条件にした。
- **教訓**: component固有のresponsive testと標準viewportのpage-level density testは役割が異なる。breakpoint修正後はfocused行列だけで完了せず、固定header/footerを含む代表desktopのpanel bottomと全smokeを必ず再確認する。

### LL-274: mobile actionのbreakpointはprimary navigation contractへ揃える
- **事象**: 記事詳細CTAは`620px`以下だけ縦積みだったため、primary navigationがmobile扱いになる`621-720px`で操作が横並びのままになり、狭い本文幅でCTAとcopyが圧縮された。
- **根本原因**: component固有の旧breakpointを残し、R-015のmobile navigation境界`720px`と同じviewport contractへ更新していなかった。
- **対策**: 記事詳細action stripを`720px`以下で1列化し、外部CTAを全幅52px、copyを内側余白付き48pxにした。`390px`だけでなく`621px`と`720px`でも寸法とoverflowを検証する。
- **教訓**: 同じviewportでmobile navigationが有効になるなら、主要actionのlayoutも原則として同じbreakpointへ揃える。代表mobile幅だけでなく旧境界の直後と新境界そのものを回帰行列へ含める。

### LL-276: decision surface は正常な運用情報、途中値の比較、重複 overview を置かない
- **事象**: Home の優先記事に正常時の収集鮮度 badge が常時並び、Daily Summary は集計途中の当日値を前日と percentage 比較し、arXiv は左 rail と main overview で同じ source 情報を重複表示していた。
- **根本原因**: 運用状態、集計の完全性、ページ内 navigation の情報所有者を区別せず、truthful な情報なら decision surface に追加してよいと扱っていた。正常 badge は異常の識別力を下げ、途中値の percentage は比較母集団が非対称で、重複 overview は論文一覧までの距離を延ばした。
- **対策**: Home の collection freshness は delayed/error の warning 時だけ表示する。当日は `本日ここまで` / `Today so far` と明示し、前日比 percentage を出さない。arXiv は source identity と補助説明を左 rail の単一所有にし、main は filter と論文一覧から開始する。E2E は正常 badge と重複 overview の不在、warning 時だけの意味と寸法、当日の partial label と percentage 不在を固定する。
- **教訓**: decision surface では「正しい情報」だけでなく「今ここで判断に必要か」を問う。正常運用 telemetry は異常時だけ前面化し、未完の時間窓を完了済み期間と比較せず、同じ情報の page-level owner を1つにする。削除後は主要 content への距離と残る warning/partial state を実ブラウザで検証する。

### LL-283: first-view の座標基準は安定状態と単一閾値で検証する
- **事象**: mobile first-view の full E2E は 79 件中 1 件だけ失敗し、Featured の先頭座標が `348px` で上限 `340px` を 8px 超えた。同じ画面を扱う別 E2E は `360px` を上限にしており、密度契約も分裂していた。
- **根本原因**: モバイルの主 section 見出しに `4px` の上 margin と `6px` の下 margin が残り、header、banner、ticker、layout の累積高さへ不要な外側余白を加えていた。さらに一方の test は reveal の安定状態を待たずに座標を読み、別々の数値を直接記述していた。
- **対策**: Home の主 section 見出しは内部 padding、accent border、見出し本文を維持したままモバイルの外側 margin だけを除去した。E2E は `340px` の単一定数と共有 helper を使い、`.is-visible` と座標の安定を待ってから同じ契約を検証する。
- **教訓**: first-view の密度回帰は閾値を緩める前に header から最初の判断要素までの各 bounding box と gap を分解して測る。複数 test は同じ閾値と安定した animation state を共有し、touch target や重要内容を削って座標を合わせない。

### LL-287: media regression は natural size でなく描画後の親子 geometry を測る
- **事象**: mobile 記事詳細の hero は画像の読み込み有無で高さが変わり、画像失敗時の fallback が本文を押し上げる可能性があった。
- **根本原因**: asset の存在や `naturalWidth` だけを検証し、responsive CSS 適用後の container、image、fallback の実寸を状態遷移の前後で測っていなかった。
- **対策**: hero に desktop/mobile の予約高さを持たせ、mock image の load 後と synthetic error 後に container、image、fallback の `DOMRect` を測る E2E を追加した。
- **教訓**: responsive media の安定性は source image の寸法ではなく rendered parent/image/fallback geometry で判断する。loaded、failed、mobile breakpoint の各状態で幅、高さ、overflow を実測する。

### LL-289: 重要度 signal を hero 内で重複表示しない
- **事象**: 記事詳細 hero が importance metadata と専用の `HOT` pill を同時に表示し、同じ重要度を隣接する badge で二重に伝えていた。Home の Spotlight でも role copy を `最新の高重要度記事` としたことで、隣接する importance badge と同じ signal を重複表示した。
- **根本原因**: 一覧用の attention signal を詳細 hero にも追加し、既存 metadata strip が同じ情報を所有していることを確認しなかった。decision slot の役割説明にも、すでに badge と選定根拠が示す score signal を埋め込んでいた。
- **対策**: 記事詳細の専用 `HOT` pill と dead CSS を削除し、importance は metadata の単一表示へ戻した。Spotlight の role copy は `最新の優先記事 / latest priority update` とし、具体的な選定 signal は既存 badge と rationale だけに残した。E2E で importance / freshness signal が role copy、badge、理由文へ重複しないことを固定する。
- **教訓**: decision signal は surface ごとに所有者を1つにする。目立たせる目的でも、同じ意味の badge、metadata、role copy、理由文を隣接して重ねず、既存の表示契約を先に検索する。slot の役割説明は「どの種類の判断枠か」を示し、score の内訳は別の単一 surface に任せる。

### LL-307: 状態ラベルは観測している scope を超えて健全性を示唆しない
- **事象**: footer の `run ERR` は共有 run-health helper 由来だったが、隣の説明は常に直近 batch と queue 件数だけを表示し、失敗理由を示さなかった。Ticker も JST 当日の記事集合を表すだけなのに `LIVE` と表示し、pipeline が stale な状態でも稼働中に見えた。
- **根本原因**: run health、batch telemetry、日付 bucket を別々に計算しながら、隣接する label と説明を同じ状態契約へ接続していなかった。
- **対策**: footer は共有 helper の run detail を先に表示し、batch と queue を補助情報として続ける。Ticker は運用状態を示す語を使わず、日付 bucket の `TODAY` / `LATEST` だけを表示する。E2E は run detail と queue 値、ticker の day scope と label を別々に固定する。
- **教訓**: operational UI の label は何を測っているかを一意にする。日付 bucket を service liveness と呼ばず、status と detail は同じ derived state から生成し、別 scope の telemetry は明示的な補助情報として分離する。

### LL-313: 狭い rail の状態内訳は `nowrap` の横並びへ固定しない
- **事象**: Status のカテゴリ別内訳は1280px以上とmobileでは収まる一方、right railが約220pxになる1024px / 1100pxで`body.scrollWidth`がviewportを13px超えた。
- **根本原因**: カテゴリ名と4種類の状態内訳を横並びflexにし、内訳へ`white-space: nowrap`を指定していた。共有viewport breakpointだけでは、side cardの実際のinline-sizeに応じた縮退ができなかった。
- **対策**: insight cardをinline-size containerとし、狭いcontainerではカテゴリ名と内訳を縦積み・折り返し、十分な幅だけ横並びへ戻す。981pxから1280pxの境界行列でpage overflowと内訳のcard内収まりをDOM寸法で検証する。
- **教訓**: side railの可読性はviewport幅だけでなくcomponentの利用可能幅で決まる。長い状態列を常時`nowrap`にせず、container queryとintrinsic sizingで狭幅時の積み方を変え、page overflowだけでなく子要素が親矩形内に収まることを測る。

### LL-316: 重複するmedia queryは宣言順だけでなくselector詳細度と有効範囲を揃える
- **事象**: `390x844`のFeatured cardにはmobile用の`96px`列が宣言されていたが、computed gridは`152px 156px`となり、実画像`96px`の右に`56px`の未使用領域が残って本文が過剰に折り返していた。
- **根本原因**: `max-width:900px`の`article.featured`が、後段の`max-width:720px`にある`.featured`よりselector詳細度が高かった。両media queryがmobileで同時に有効なため、後から書かれたmobile ruleでもtablet ruleを上書きできなかった。
- **対策**: tablet固有のFeatured ruleを`min-width:721px and max-width:900px`へ限定し、mobileで必要なrationale非表示はmobile blockが所有するようにした。E2Eはpage overflowやthumbnail幅だけでなく、thumbnailと本文の実gap、本文が残余幅を使うことを`DOMRect`で検証する。
- **教訓**: responsive CSSは「目的のruleがsourceに存在する」だけで合格にしない。重複するbreakpointの有効範囲とselector詳細度を確認し、computed styleと親子の実寸で未使用trackを検出する。tablet固有ruleはmobileまで流さず、境界を対称に分離する。

### LL-317: 横overflowが0でもmobileの有効幅と縦密度は悪化し得る
- **事象**: `390x844`でpage全体の横overflowは0だったが、22pxの本文gutter、固定正方形のFeatured thumbnail、line-clampで途中切れするhero copy、Top-3の重複相対時刻が重なり、headerと記事panelが詰まり、画像下に不要な余白があるように見えた。
- **根本原因**: responsive検証を`scrollWidth <= innerWidth`と個別componentの最大幅へ寄せ、実際の本文幅、mediaとcardの下端、copyのclipping、同じmetadataの重複、44px操作面を保った状態でのfirst-view密度を同じ画面契約として測っていなかった。
- **対策**: mobile Homeのgutterを16pxへ統一し、headerを1行固定、hero copyを短い完全文へ変更した。Featuredは画像とfallbackをcard高へstretchするmedia railにし、tickerは44px操作面を維持したまま余白を圧縮、Top-3は相対時刻をmetadataだけの所有にした。E2Eは320/375/390/621/720/768pxでoverflow、本文幅、header整列、media/card高、copy clipping、操作寸法、metadata重複を実寸検証する。
- **教訓**: mobile品質は横overflowの有無だけで判断しない。viewportに収まっていてもgutter、固定media枠、clamp、重複metadataの累積で判断密度は落ちる。page-levelの有効幅、親子の下端、visible copyの完全性、情報所有者、touch targetを同じviewport行列で測る。

### LL-318: mixed-content labelへ一括uppercaseを適用しない
- **事象**: Spotlightの選定根拠labelへ`text-transform: uppercase`を一括適用した結果、視覚labelだけでなく相対時刻の`23h ago`まで`23H AGO`へ変形していた。
- **根本原因**: 装飾用のuppercase領域と、表記を保持すべき動的metadataを同じtext nodeへ連結し、子要素単位のtransform契約を持たせていなかった。
- **対策**: 相対時刻を専用の`.featured-rationale-time`へ分離し、`text-transform:none`と通常のletter spacingを明示した。E2Eは可視JA側のcomputed styleと大文字`AGO`不在を検証する。
- **教訓**: uppercaseやletter spacingはcomponent全体へ無差別に適用せず、装飾labelだけを所有範囲にする。時刻、製品名、version、固有名詞など表記を保持すべき動的値は専用要素へ分離し、computed styleで検証する。

### LL-319: decision cardは同じ判断signalをmetadataと理由文へ重複表示しない
- **事象**: mobile HomeのTop-3 cardで、出典名と時刻のmetadataに加えて`公式・リリース/変更履歴・カテゴリ`の汎用理由行を全件表示し、同じ出典情報が二重に見えて縦幅とスクロール量を増やしていた。
- **根本原因**: rankingの説明可能性をcardごとの定型文で補おうとし、すでに順位、タイトル、出典、Top-3という配置文脈が所有している判断signalとの重複を整理していなかった。理由行を支える専用grid rowと固定min-heightも残り、copyだけを短くしても密度を下げにくい構造だった。
- **対策**: Top-3から汎用理由行と専用grid row、固定min-heightを削除し、順位、タイトル、出典disclosure、相対時刻、異常時だけの鮮度警告へ限定した。`390x844`でpanel高は約351pxから303pxへ縮まり、page横overflow 0、source trigger高45pxを維持した。E2Eは理由行0件、panel/card/metadataの高さ上限、source操作面、兄弟要素の非交差を検証する。
- **教訓**: decision surfaceでは1つのsignalに1つの表示所有者を決める。説明可能性は情報の反復ではなく、読者の判断を変える固有情報だけで補う。行を削除したらDOMだけでなくgrid track、min-height、gapも同時に除去し、情報量と実geometryの両方で削減効果を確認する。

### LL-320: page overflowがなくてもflex item内部のlabelはclipし得る
- **事象**: `1000px`のHeaderはpage全体の横overflowが0でも、言語切替がflex圧縮されて`EN`の末尾が見切れていた。
- **根本原因**: `.lang-toggle`が`overflow:hidden`を持ちながら既定の`flex-shrink:1`のままで、検索、shortcut、Menuと幅を競合した。pageの`scrollWidth`は増えないため、横overflow検査だけでは内部clipを検出できなかった。
- **対策**: 言語切替を`flex:0 0 auto`として操作面を保持し、shortcut labelは`721-980px`だけicon-onlyにした。`981-1100px`では検索幅とshortcut paddingを縮めてlabelを復元する。E2EはHeader全体の非overflowに加え、各言語buttonの実幅、labelの`scrollWidth <= clientWidth`、兄弟controlとの非交差を境界幅行列で検証する。
- **教訓**: flex Headerのresponsive品質はpage overflowだけで判定しない。言語切替、Menu、primary actionのようなatomic controlは縮ませず、省略可能なlabel側を先に縮退させる。一方、幅が回復した後もicon-onlyを引き延ばさず、識別に必要な文字labelを段階的に戻す。内部clipと認識性はcontrolと子labelの実寸、可視状態を別々に測る。

### LL-321: compact HeaderとTickerのsqueeze zoneは同じ境界まで検証する
- **事象**: Headerを`1100px`までcompact化しても、Tickerの2行表示は`960px`以下に限定されていたため、`1000px`ではcategory/tagと記事titleが横一列へ戻り、見出しが早く省略された。
- **根本原因**: 同じ中間幅で競合するHeaderとTickerが別のbreakpoint契約を持ち、`961-1100px`の実表示を回帰行列に含めていなかった。mobile用の外枠stackと、見出し内部のtag/title分離も1つのmedia queryへ結合していた。
- **対策**: tag/titleの2行stageをcompact Headerと同じ`1100px`まで適用し、外枠をlabel/controlsの下へstackする処理は`960px`以下だけに分離した。E2Eは`961/981/1000/1100px`でtag行がtitle行より上にあり、titleがstage全幅を使い、page overflowが無いことをDOM寸法で固定する。
- **教訓**: 同じsqueeze zoneにある隣接componentはresponsive境界を揃え、内部再配置と外枠再配置を別のcontractとして段階適用する。代表mobile幅だけでなく、旧breakpoint直後から新境界までを実ブラウザで検証する。

### LL-322: decision slotは同じ候補poolから選ぶだけでなく相互に重複排除する
- **事象**: HomeのSpotlightとTickerが同じ最新記事を同時に表示し、first-viewの2つの判断面が同じ情報を反復していた。
- **根本原因**: Top-3はSpotlightのentry IDとsourceを除外していたが、Tickerは同じ`primaryEntries`から独立選定し、Spotlightの選定結果を受け取っていなかった。
- **対策**: `TickerBar`へ除外entry IDを渡し、除外後に候補が残る最新のJST掲載日を基準日にする。E2EはSpotlight linkのhrefが全Ticker slideのhrefに含まれず、低活動時もTickerが最新掲載日へ戻ることを固定する。
- **教訓**: decision-criticalな複数slotが同じ候補poolを使う場合、各componentの内部rankingだけで多様性を期待しない。先に確定したslotのidentityを後続slotへ明示的に伝播し、除外によって当日が空になる場合も残る候補から基準日を再決定する。

### LL-323: Heroの密度はmobileの余白とdesktopの最大contentを別々に測る
- **事象**: mobile Heroは上下paddingが合計11pxしかなく詰まって見える一方、desktop Heroは本文より高い右側facts/orbitに合わせて約294pxまで伸び、過剰な余白に見えた。
- **根本原因**: Hero全体の高さだけを見てresponsive値を共有し、mobileでは2行説明と極小paddingの関係、desktopでは右側panelのmin-height、card padding、line-heightが全体高を支配する関係を分けて測っていなかった。さらに右railを最大620pxで固定したため、1280px前後では装飾とfacts側が主メッセージより広くなった。
- **対策**: mobileは短い1行説明へ切り替えて上下paddingを増やし、狭幅だけtitleを再拡大するoverrideを除去した。desktopは情報を削らず右panel幅、column比率、card padding、gap、line-height、orbit高を調整し、右railをgap込みでcopy以下の幅へ制約した。狭いdesktopではfactsを全幅で維持し、幅を消費する装飾orbitだけを非表示にした。E2Eは320/375/390pxで余白、説明行数、最初の記事位置を、1101/1239/1240/1280/1440pxでHero高、左右比率、装飾切替、column非重複、横overflowを実寸検証する。
- **教訓**: 同じHeroでもmobileの成功条件は操作面を保ったbreathing roomとfirst-decision位置、desktopの成功条件は主メッセージを圧迫しない情報railの密度である。viewportごとに高さと幅を支配する子要素を特定し、単一のpaddingやmax-heightで一括調整しない。判断情報と装飾を分離し、幅が不足する区間では判断情報を残して装飾だけを段階的に外す。

### LL-326: compactなGrid panelは兄弟要素のstretchと状態selectorの詳細度まで測る
- **事象**: Daily Summaryの棒グラフを小型化しても、同じGrid rowにあるcategory panelが高いとchart panelまで約188pxへstretchした。reduced-motion指定も通常のchart state selectorより詳細度が低く、animationとtransformが残った。
- **根本原因**: chart内部のbar高さだけを制限し、Grid rowの高さを決める兄弟panelと既定stretchを寸法契約に含めていなかった。motionの通常状態と抑制状態も異なるselector詳細度で定義し、後勝ちだけで上書きできると仮定していた。
- **対策**: bar領域を64pxへ固定し、category概要を2列化してtrend barをrow高へ影響しないabsolute配置にした。reduced-motionは通常状態と同じ`data-chart-state`を含むselectorでanimation、opacity、transformを解除した。E2Eは1440x900、768x900、390x844で両panelの高さ、bar領域、列数、横overflowを測り、通常motionとreduced-motionのcomputed styleを別々に検証する。
- **教訓**: Grid内のpanelを小型化するときは対象panelだけでなく同じrowの全兄弟要素とstretch後の実寸を測る。状態属性を使うanimationでは通常、idle、reduced-motionのselector詳細度を揃え、reduced-motionを見た目ではなくcomputed `animation-name`、`transform`、`opacity`で固定する。

### LL-329: fixed footerのcompact境界は実contentの収まりで決める
- **事象**: `900px`ではFooterが1行に収まる一方、`901px`だけcompact ruleから外れて約49pxへ2行化し、Top 3と固定Footerの8px安全距離が3-6px不足した。後にLinux CIではright railが戻る`1181px`でも同じ2行化が再発し、`1240px`では1行に収まった。記事詳細ではsummary-only noteがviewport下端へ来た時、desktopの固定Footerがnoteの大部分を覆った。
- **根本原因**: Footerのcompact境界を本文railの表示切替へ機械的に揃え、run detail、時刻、body Queue、build stackが実font metricsで1行へ収まる幅を独立に測っていなかった。またbodyのbottom paddingは文書末尾だけを守り、長文途中の要素がviewport下端を通過する際の固定Footerとの重なりを防げなかった。
- **対策**: Footerのcompact ruleを`721-1239px`へ広げ、run状態と時刻を1行で維持しつつ、詳細なbody Queueとbuild stackはStatus画面へ委ねる。`1240px`以上だけfull表示を戻す。desktopの記事詳細はFooterを通常flowへ戻し、mobileはFooter非表示と固定tabbarを維持する。境界行列の`900/901/980/981/1180/1181/1239/1240px`でFooter高、Top 3下端、安全距離、補助情報の表示、横overflowを実寸検証する。
- **教訓**: fixed header/footerが本文の利用可能領域を決める場合、compact境界は近接するlayout breakpointではなく、最も長い実contentがcross-platformで1行へ収まる最初の幅から決める。境界直後だけのsqueeze zoneはpage overflowが無くても縦方向の安全域を壊すため、前後幅で固定UI高と主要panel下端を同時に測る。長文detailでは末尾paddingだけで固定Footerとの非交差を保証せず、route単位で通常flowへ戻す選択肢を持つ。

### LL-331: cross-platformのfont metrics差には寸法閾値でなくlayoutの安全余白を持たせる
- **事象**: macOSでは全95件のE2Eが成功した一方、同じcommitとdataを使うLinux CIで`1240x900`のHeroが`265.48px`となり上限`260px`を超え、`1101x844`のFooterも`49.09px`へ2行化して上限`36px`を超えた。後続releaseでもmacOSの97件は成功したが、Linux CIだけ`1181x844`のFooterが再び`49.09px`となりretryでも失敗した。
- **根本原因**: Heroは3枚のfact cardを縦に積み、Footerは複数の可変長telemetryをflexで横並びにしていたため、OSと利用fontの文字メトリクス差が各行の高さと必要幅へ累積した。macOSの実寸が閾値に近いまま安全余白がなく、Footerのfull表示をright rail境界の`1181px`へ戻したことで、Linuxでは補助telemetryが再び折り返した。
- **対策**: E2Eの`260px`/`36px`閾値は緩めず、orbitが戻る`1240px`以上でfact cardのblock paddingを縮めた。Footerは補助的なbuild stackとbody Queue詳細を隠すcompact範囲を`1239px`まで延長し、Linuxで1行表示を確認済みの`1240px`からfull表示へ戻す。`1101/1180/1181/1239/1240px`を含む境界行列でHero高、Footer高、補助情報の表示、Top 3との安全距離を検証する。
- **教訓**: text-drivenなpanelの寸法は開発OSで閾値内に入るだけでは不十分である。縦stackと横flexには別OSのfont metrics差を吸収する余白を設け、CI差を理由に受け入れ閾値を緩めない。compact切替はviewportの名前ではなく、実コンテンツが単一行へ収まる境界の直前と直後を測って決める。

### LL-342: shared Sidebarの幅変更はright rail有無の両variantへ対称適用する
- **事象**: 901〜1100pxで通常layoutとright rail付きlayoutが別々のSidebar幅を持ち、同じカテゴリ名でもpageによって詰まり方が変わり得た。
- **根本原因**: responsive gridのmedia queryがlayout variantごとに分かれているのに、一方の列幅だけを調整すればshared Sidebar全体へ効くとみなしていた。
- **対策**: 両variantを`clamp(228px, 24vw, 236px)`へ統一し、`/categories/`と`/c/copilot/`を1000px、981pxで測定した。全カテゴリ名の非clip、main幅、横overflowを同時に固定した。
- **教訓**: shared componentのgeometryを直すときはcomponent sourceだけでなく、全layout ownerとmedia queryを検索する。right rail有無など同じcomponentを載せるvariantを境界幅で対称検証する。

### LL-343: current-day UIは低活動時の最新候補fallbackを持つ
- **事象**: local dataのJST当日と前日にTimeline候補が0件だったため、より古い記事が存在してもTicker全体が描画されず、Tickerの操作・寸法を検証する5件のE2Eが連鎖して失敗した。Ticker復帰後も、別の母集団を持つDaily Summaryと同じday scopeを要求するE2Eが失敗した。
- **根本原因**: Tickerの基準日を当日、なければ前日の2日間だけに固定し、Featured除外後に候補が残るかや、低活動・古いsnapshotでの最新掲載日を考慮していなかった。テストも現在corpusにTicker候補があることへ依存し、Daily Summaryのdecision boardとTickerの基準日を同一視していた。
- **対策**: 除外後の候補をJST日付でまとめ、未来日を除く最新掲載日を選ぶ`selectTickerDayEntries()`へ日付契約を集約した。当日、当日がFeaturedだけ、当日・前日なし、完全空のfixtureをunit testで固定した。E2EはDaily SummaryとTickerそれぞれのday scopeとlabelの整合を独立に検証する。
- **教訓**: current-dayを優先するUIでも、低活動時にsurface全体を消すか最新候補へ戻るかを明示する。実corpusの時刻分布に依存するE2Eだけで選定契約を守らず、純粋helperとdeterministic fixtureで日付fallbackと除外順序を検証する。隣接surfaceでも候補母集団や除外条件が異なる場合はscopeを無理に一致させず、各surface内の状態と表示labelを同じcontractから検証する。

### LL-347: SSRのfilter初期件数は実際のdefault branchから導出する
- **事象**: Statusの掲載activity filterは、掲載少なめsourceが1件以上なら`limited`、0件なら`all`を初期選択するが、表示件数だけを常にlimited件数から描画していた。全sourceが最近掲載済みの正常状態では、全行が見える一方で`0 / N ソースを表示`と表示し得た。
- **根本原因**: rowの`hidden`、filterの`aria-pressed`、表示件数が同じ`defaultSourceFilter`から導出されず、client側の`apply()`も初回描画では実行されなかった。現行dataはlimited sourceを含むためE2Eで分岐が覆われていた。
- **対策**: `initialVisibleSourceCount`をdefault filterと同じ分岐から算出し、JA/ENのSSR表示へ共有した。実corpusに依存しないsource contract testで、all branchと2つの表示箇所が同じ値を使うことを固定した。
- **教訓**: SSRとclient filterが共存する一覧では、初期選択、row visibility、件数、ARIAを同じdefault stateから導出する。現在corpusが片方の分岐しか持たない場合は、source contractまたはpure fixtureで未出現分岐を別途固定する。

### LL-355: highlight surface は item ranking だけでなく source と platform の集中上限を持つ
- **事象**: 4 persona監査でDev LeadとTech PMがTickerの同一stream集中を独立に報告した。最新dataを実測すると旧選定20件中、Qiitaが10件、GitHub上のCline releaseが7件を占め、同じ配信platformの連続表示で公式・報道・別community sourceの比較が難しかった。
- **根本原因**: Tickerは要約状態、重要度、配信形式、公開時刻で全候補をsortして先頭を切り出すだけで、同一sourceや同一hostnameの占有上限を持っていなかった。高頻度feedは正しいscoreでもhighlight枠を量で独占できた。
- **対策**: `selectTickerItems()`へ要約済み、重要度、source authority、配信形式、公開時刻のrankと、source・hostnameごとの最大2件を集約した。完全一覧はTimelineに維持し、Tickerだけを比較用highlightに限定する。実dataで旧20件から7件へ整理し、各platform最大2件であることをunit testとE2EのDOM属性で固定した。
- **教訓**: Featured、Ticker、Top listのようなdecision surfaceは、個別itemのscoreが正しくても高頻度streamに独占される。rankとdiversity quotaを別の契約として持ち、source IDだけでなく配信platformも実分布で測る。全件一覧とhighlight枠の責務を分け、枠を埋めるために低品質な重複候補を戻さない。

### LL-361: optional rail の有無で同じpage familyの主カラム幅を変えない
- **事象**: `1280x900`でCategoriesのmainは724px、カテゴリ詳細・About・Archiveは996pxだった。Categoriesはright railを持たずbaseの3列gridに空trackを残し、カテゴリ詳細はright railがDOMにあるため中間幅ruleが2列化していた。左railもCategoriesだけx=24、他ページはx=16へずれた。
- **根本原因**: responsive layoutをpage familyではなく`:has(aside.right)`のDOM構造だけで分岐し、right rail不在とright rail非表示が別のgrid/padding契約になっていた。Header、breadcrumb、Hero、Ticker、layout、Footerも24px/28px/1280px/1680pxの個別上限を持っていた。
- **対策**: `--page-gutter`を共有し、Header、breadcrumb、banner、PageHero、Ticker、stats、layout、Footerを同じcanvasへ接続した。Categoriesは901-1359pxでカテゴリ詳細と同じ2列exploration familyへ固定し、390/768/1180/1181/1280/1440のmain/rail/content座標をE2Eで比較する。
- **教訓**: 同一製品のpage幅は「railがDOMにあるか」ではなく、timeline/operational、exploration/content、laneなど明示的なpage familyで決める。optional railが消えるbreakpointでは、兄弟ページのmain幅とgutterをDOMRectで比較し、空grid trackや8pxの横ずれをpage overflowだけで見逃さない。

### LL-362: dashboard metric は値と同時に母集団・期間・分母を表示する
- **事象**: 4 persona監査で、`Active cats 13`、`Avg/day 5.7`、`収集エラー 0`、`共有生成枠 22/35`、Archiveの`peak 6%`などが、何の集合・期間・分母を示すか分からないと重複報告された。Archive/Aboutでは同じ値を`Archived`/`All time`や`All time`/`Archive`として隣接表示していた。
- **根本原因**: compactなKPI cardへ短いlabelと値だけを置き、計算helperが知るscopeをUI contractへ伝播していなかった。右railのTop source/tagも先頭160/200件のsample rankingであることをcomponentごとに表示していなかった。
- **対策**: `PageHeroMetric`へ`scope`とJA/EN detailを追加し、全metric consumerで可視説明とmachine-readable scopeを共有する。重複KPIはlive index、archive months、top category/sourceなど別指標へ置換し、Archiveの比率を`% of peak`、補助rankingを`entries in this month/first N entries`と明示する。Archive tierはretention contractに合わせ、warmを個別記事URL保持、coldを月次Archive内のみと説明する。
- **教訓**: dashboardの数値は非空・正しいだけでは不十分である。label、value、population、time window、denominator、snapshot provenanceを1つの意味単位として設計し、同じ値を別名で複数surfaceへ出さない。compactさを守る場合も短いdetailと`data-metric-scope`を共通componentで提供する。

### LL-364: visualization用の最小値を事実値のlabelへ流用しない
- **事象**: Archive月カードの棒を見える幅に保つ`barWidth >= 6`を、そのまま`6% of peak`という事実値として表示し、実際はpeakの1%未満の月を6%と誤表示していた。
- **根本原因**: 視認性を守る描画値と、利用者が比較・共有する集計値を同じpropertyで表現していた。
- **対策**: 正確な`peakPercent`と`peakShareLabel`を描画用`barWidth`から分離し、1%未満は`<1% of peak`、棒だけは6%の最小幅を維持する。E2Eは`data-peak-percent`と`data-visual-bar-width`を別々に検証する。
- **教訓**: chartのmin-width、clamp、対数scale、視認性floorはpresentation contractでありdata contractではない。表示label、tooltip、accessible nameは元の集計値から導出し、描画補正値を事実として出さない。

### LL-366: shared componentの品質fieldをoptionalにすると未適用routeが残る
- **事象**: Categories、Status、Archive、KnowledgeのPageHero指標へ母集団・期間を追加しても、arXiv、Glossary、Timeline・カテゴリ・タグのページ送りでは`detail` / `scope`が空のまま残った。arXivの`Showing`は初期値がtotalと重複し、filter後もSSR値80のまま変わらなかった。
- **根本原因**: `PageHeroMetric`の品質fieldをoptionalにしたため、更新したpageだけが新contractを採用し、同じcomponentの全consumerへ型エラーを出せなかった。
- **対策**: `detail`、`detailEn`、`scope`をrequiredにし、全metric-bearing routeをinventoryして更新した。E2Eは代表13 routeで全metricの`data-metric-scope`、`aria-describedby`、detail nodeを検証する。arXivの動的filterと同期しない`Showing`は削除し、Last 30dはsource別archive-backed統計へ置換した。mobileは最初の4 metricに週次比較やsnapshotなど固有情報を残し、H1と重複するPage位置を5番目へ送る。
- **教訓**: 全consumerで必須の品質contractはoptional propにしない。shared componentの新しい意味契約を導入したら、型、全callsite検索、代表route行列の3層で未適用箇所をfail-closedにする。動的filter値をHeroへ出す場合は同じstateへ接続できない限り表示しない。retention capのあるlive集合を期間統計に流用せず、mobileで表示数を減らす場合は重複値より固有の判断signalを優先する。

### LL-368: 静的buildの相対時刻は閲覧時に再計算する
- **事象**: Status、Home、記事card、footerの`1h ago`などがstatic build時点で固定され、`datetime`は約6時間前を示しているのに表示だけが1時間前のままだった。公開ページは「収集や生成の遅れを隠さない」と説明しており、古い相対時刻が運用判断を誤らせた。
- **根本原因**: server/build側の`relativeTime()`だけで文字列を生成し、`data-featured-recency`を含む表示要素へclient hydratorを配線していなかった。machine-readable timestampは正しくても、SSGされたhuman-readable labelは時間経過で必ず古くなる。
- **対策**: JSON非依存の共通`relative-time.ts`へ計算を分離し、`data-relative-time`と`datetime`または`data-datetime`を持つ要素をpage load、1分周期、visibility復帰時に再計算する。頻繁な読み上げを避けるためlive regionにはせず、prefix/suffixが必要な文だけ同じ要素のdata属性へ保持する。PageHero metricも任意の`datetime`を受け取れるようにした。
- **教訓**: SSGで相対時刻を表示する場合、build時文字列は初期fallbackに過ぎない。表示、`datetime`、更新処理を同じtimestamp contractへ接続し、テストでは任意の過去時刻へ差し替えてview-time再計算を実証する。machine-readable値が正しいだけでhuman-visibleな鮮度表示を合格にしない。

### LL-380: 同一detail内のnavigation集合は相互に重複排除する
- **事象**: 記事詳細の前後記事navigationに出た2件が、直下の同カテゴリ関連記事gridでも先頭に再表示されていた。
- **根本原因**: `adjacentInCategory()`と`relatedEntries()`が同じカテゴリ母集団から独立選定され、先に確定したnavigation IDを後続集合へ伝播していなかった。
- **対策**: 前後記事IDを関連記事候補から除外してから表示上限を適用し、E2Eで`.ed-pn-card`と`.ed-rel-card`のhref集合が交差しないことを固定する。
- **教訓**: 同一画面で同じ候補poolを使うnavigation、recommendation、rankingは各component内のself-exclusionだけで多様性を期待しない。先に確定したidentityを後続surfaceへ渡し、上限sliceより前に集合間の重複を除く。

### LL-405: 過去に2回rejectされたUI要素の再導入は、視認性だけでなく可視breakpointの一致で判定する
- **事象**: Home Top-3の`.top-rank-sub`へ比較順rationale (「重要度→出典→経過時間の順で比較」) を追加する候補を検証した。1440px・1024px・901pxでは1行に収まり視覚的な破綻は無かったが、既存CSSに`@media (max-width:900px) { .top-rank-sub { display:none; } }`があり、900px以下 (ほぼ全モバイル・小型tablet) では既存の適格性説明文ごと非表示になることが判明した。
- **判断**: 同じ箇所へのrationale追加はLL-289 (Spotlight role copyの重複signal) とLL-319 (Top-3 reason rowのクラッター) で過去2回rejectされている。今回追加しても価値を得られるのはdesktopユーザーのみで、mobile-first persona (最重要ターゲットの1つ) には一切届かない非対称なtrust signalになる。追加による副作用 (誤ったdevice間の情報格差) がメリット (desktopでの理解向上) を上回ると判断し、実装をrevertして「document and reject」した。
- **教訓**: 過去に2回rejectされたUI要素 (2-strike) を再検討する際は、単に現在のviewportで見た目が壊れないかだけでなく、その要素が実際にどのbreakpointで表示されるか (`display:none`の既存rule) を必ず確認する。追加した情報がdesktop限定で表示され、それがtrust/理解に関わる内容である場合、mobile-first persona向けの等価な代替が無い限り、非対称な情報格差を生むため追加を見送る根拠になる。

### LL-415: text LCP最適化はspeedだけでなくAX treeを比較し、安全なresource削減を選ぶ
- **事象**: 390x844、Fast 3G、4x CPUのproduction traceでHomeのLCPはTickerのtext `span.tb-title.i18n-ja`となり、1,532-2,395msのうち96.5%以上がelement render delayだった。AdSense遮断では改善せず、fold外cardへ`content-visibility:auto`を適用した比較は一部runでLCPを短縮したが、Chromium accessibility treeのheadingが35件から8件へ減り、後続記事のtitleとtrust情報がscroll前に見えなくなった。
- **根本原因**: performance比較をDOM、keyboard、find-in-page、CLSだけで評価し、assistive technologyが参照する初期AX treeを同じacceptance criteriaへ含めていなかった。一方、Google Fontsのrender-blocking stylesheetはInter 5 weightとNoto Sans JP 4 weightを要求し、network dependency treeで多数の日本語subset requestを作っていた。
- **対策**: semantic articleへの`content-visibility:auto`案を撤回した。AdSenseを同条件で遮断した上でGoogle Fontsだけを遮断する3run比較では、LCP中央値が1,584msから880msへ44%短縮し、AX heading数は35件のまま維持された。PortalからGoogle Fonts stylesheet/preconnectを除去し、bodyとSVG thumbnailをsystem font stackへ統一する。E2Eは外部font link/request不在、system fallback、390/768/1280pxのoverflowを固定する。
- **教訓**: text LCPでTTFBが低い場合、画像preloadやDOM非表示を推測で追加せず、同条件のA/BとAX treeを同時に測る。`content-visibility:auto`はDOM textやTab移動を保っても初期AX treeからsemantic contentを外す場合があるため、reader-facing feedへ適用しない。外部fontのようにaccessibility semanticsを変えずcritical requestを削減できる案を優先し、LCP中央値、network、AX件数を同じrelease gateにする。
- **follow-up**: macOSで`system-ui`を先頭にしたstackは全122件E2Eを通ったが、Linux CIでは721pxのHeader/Top-3 overflow、390pxの`Agent Frameworks` clip、Featuredのfirst-view 8px超過、320pxのcompact tagline 2行化が再現した。OS既定fontのmetricsを同一と仮定したことが原因だった。LatinはArial/Liberation互換を先頭に固定し、日本語はHiragino/Yu Gothic/Meiryo/system fallbackへ流すstackへ変更した。Linuxで残ったfirst-view差はtouch targetや本文を削らず、mobile Hero paddingの既存下限を維持しながらpriority見出しの非操作paddingを合計8px圧縮し、compact taglineは意味を保った短文へ変更してnowrapで隠さず1行へ収めた。外部font削減はnetwork gateだけで完了にせず、Linux CIの境界幅・first-view・label clipを必須とする。

### LL-427: fixed overlayを移動したら子panelのviewport予算も再計算する
- **事象**: SearchをHeader下へ移動してcontrol重なりを解消した後も、tabletの検索結果panelは旧`max-height:520px`を維持した。721x600 Homeではpanelがy=144..664、721x667 breadcrumb pageではy=180..700となり、内部scrollを末尾まで進めても最後のresultがviewport外へ残った。
- **根本原因**: fixed overlay本体のtopだけを変更し、absolute child panelの最大高を新しいtopとviewport残余高へ接続していなかった。既存E2Eも721x844だけで、短いtablet heightを検証していなかった。
- **対策**: tablet result panelを`100dvh - --search-overlay-top - Search control高 - panel gap - viewport clearance`へclampし、721x600 Homeと721x667 breadcrumb routeで末尾まで内部scrollした後のpanel/last result座標、focus、44px操作面、overflowを固定した。
- **教訓**: fixed/sticky overlayの位置を変えた場合、親の非交差だけで完了にしない。子のdropdown/listbox/dialog本文が使える残りviewport高も同じ位置変数から導出し、幅breakpointに加えて実際に短いheight、深いrouteの追加Header行、内部scroll末尾をDOMRectで検証する。

### LL-432: mobile密度調整は継続利用の主要actionを一律に隠さない
- **事象**: desktopのAboutとカテゴリ画面ではRSS/JSON Feed actionが見えていたが、`max-width:720px`の共通CSSが全PageHero actionを非表示にし、mobileではhead autodiscovery以外に購読先を見つけられなかった。
- **根本原因**: first-viewをcompactにするための表示規則が、補助shortcutと継続購読に必要な主要actionを区別していなかった。
- **対策**: PageHero actionへ明示的な`mobilePriority`契約を追加し、購読actionだけを44px以上でmobileに残した。購読actionを持つheroはmobileで説明文を畳み、既存metricを削らずcompactな高さを維持した。AboutのMenu説明とlink textも購読先が分かるJA/EN表記へ揃えた。
- **教訓**: responsive密度を下げる際はaction群を一括で隠さず、主要task、回復、継続利用に必要なactionだけを明示的にopt-inして残す。head metadataの存在を人間向けの発見可能性の代用にせず、desktop/mobile両方でlink目的と操作寸法を検証する。

### LL-446: flex pill内の固定iconは外枠とtextの両方に縮小境界を持たせる
- **事象**: 390x844のEN Archive cardで、外部link hintの`↗`がcard footer pillの右端から3pxはみ出し、page全体の`scrollWidth`が393pxになった。pill外枠へ`max-width:100%`と`overflow:hidden`を付けても、anonymous textと固定iconを含む言語spanの内部overflowは残った。
- **根本原因**: `a.url`はflex itemとして縮められても、子の言語spanはanonymous text、`white-space:nowrap`のlabel、`flex:none`のiconを持ち、自身に`min-width:0`とoverflow境界がなかった。page-level overflowだけでは、どの入れ子が境界を越えたか分からなかった。
- **対策**: visible labelを`.url-label`へ分離し、外枠pillとJA/EN言語spanの両方を`min-width:0`、`max-width:100%`、overflow制約へ接続する。labelだけをellipsis対象にし、iconは固定のまま保持する。EN Archive到達後に全DOMRectのoffenderを列挙し、page overflow 0をE2Eへ固定した。
- **教訓**: flex controlの横overflowは外枠だけをclipして完了にしない。固定iconと可変labelを持つ入れ子ごとに縮む所有者を明示し、表示言語が長い状態で親子の実寸を測る。anonymous textは縮小契約を付けにくいためsemantic spanへ分離する。

### LL-450: mobileの可変個数actionはintrinsic幅のflex wrapへ任せない
- **事象**: Aboutのmobile PageHeroへ3件目の購読actionを追加すると、320pxの英語表示でactionが3段へ折り返し、Hero高が354pxとなって既存のcompact budget 310pxを超えた。各actionは44px以上で横overflowも無かったが、first-viewの縦密度だけが悪化した。
- **根本原因**: `display:flex; flex-wrap:wrap`が各labelのintrinsic幅で改行位置を決めていたため、action数と利用可能幅から均等列を作らず、長い英語labelが別行を占有した。
- **対策**: mobile-priority action群を`grid-auto-flow:column`と`grid-auto-columns:minmax(0,1fr)`へ変更し、DOM上の可視action数へ自動追従させた。各linkは中央揃え、`min-width:0`、label内だけ折り返し可能とし、320/375/390/414pxでHero高、44px操作面、viewport内配置、横overflowを実ブラウザ検証した。
- **教訓**: mobileの主要actionを増減できるcomponentは、各labelのintrinsic幅へ列数を委ねない。DOM item数へ追従する均等gridと、各item内部の折り返しを分離し、横overflowだけでなくHero全体の縦密度も境界幅で測る。

### LL-460: 固定行数clampは将来のfeedタイトル全文表示を保証しない
- **事象**: mobile Timeline cardを4行まで許容する修正後、`Claude Codeのステータスラインを設定し...`で始まる新しい日本語titleが5行相当となり、390pxで`scrollHeight=101px`、`clientHeight=81px`の途中切れが再発した。
- **根本原因**: 4行なら当時のcorpus全件が収まるという観測値を、今後もtitle全文を表示できる不変条件として扱った。feed titleの長さは変化するため、固定最大行数を増やしても別の長いtitleで再びclippingする。
- **対策**: 下方向へ伸びられるmobile Timeline cardだけはfixed clampとhidden overflowを解除し、標準の自然な折り返しへ戻す。SpotlightとTop 3のfirst-view向けclampは維持する。E2Eは現在dataに依存せず、長い日本語stress titleをvisible Timeline cardへ注入して390/375/360pxの`scrollHeight <= clientHeight`、44px操作面、横overflow不在を検証する。
- **教訓**: 可変な外部contentの全文表示contractを「現在の最大行数」で表現しない。縦に成長できるcomponentは自然なwrapとcontent-driven sizingを使い、行数clampはfirst-view密度など明示的に省略を許すsurfaceへ限定する。回帰testは現行corpusだけでなく、契約境界を超えるdeterministic stress inputを含める。

### LL-469: 高密度の判断枠へ共有buttonを足すとmetadataと要約幅が失われる
- **事象**: Home Top 3の各cardへ45pxの共有buttonを追加すると、1440pxのmetadata行が28px以内から45pxへ拡大した。別配置で左grid列を広げると、1280pxの要約幅が180pxの最低基準に対して167pxまで縮んだ。
- **根本原因**: 3列gridの小さなdecision cardに別の操作面を常時追加し、first-viewの比較密度、source disclosure、時刻、要約の利用可能幅を同時に維持できるか先に測っていなかった。
- **対策**: Top 3のbuttonとgrid変更を取り消し、Spotlight、通常記事カード、Knowledgeカード、記事詳細だけに直接共有操作を置いた。Top 3/Ticker/compact rowは内部detail linkを保ち、記事を開いてから共有する。既存のTop 3境界幅とmobile card検証を再実行した。
- **教訓**: 「各記事の共有可能性」と「全てのコンパクト面へ共有buttonを並べること」は別である。操作を加える前に同一行のmetadata高、要約幅、44px target、first-view下端を実ブラウザで測り、内容を削ってまでactionを常設しない。

### LL-484: 対話の説明を画像横のGrid列に固定すると語中で折り返す
- **事象**: 実PR Previewの対話ヘッダーで、利用者が「文字の配置に問題」と指摘した。約948px幅の画像ではAI説明がキャラクター2人の右側だけに押し込まれ、日本語の「読みどころ」が「読みど / ころ」に分断され、AIバッジも本文へ窮屈に接していた。
- **根本原因**: `.ed-chat-duo`をGridの2行にまたがらせ、`.ed-chat-notes`を常に右列へ固定したため、説明文が長いほど画像幅を差し引いた細い列で折り返された。日本語はその列内で語中改行でき、段落内のinlineバッジも後続行の開始位置を揃えなかった。
- **対策**: 対話パネルをinline-size containerとして扱い、内容幅が930px以下では画像と見出しの次の行へ説明を2列分の全幅で置く。十分な幅のdesktopでは既存の右列配置を保つ。AIバッジと文を小さな2列Gridで揃える。なおmobileで「収集し / た情報」が残ったため、「記事の要約」「収集した情報」「読みどころを」「AI生成」だけをinlineの非分割spanにし、接続詞「をもとに」を「から」へ短縮して390pxでも2行に収めた。320pxで「読みどころ / を語る」と助詞だけが次行へ孤立する経路もあり、助詞を同じ短い単位に含めた。320〜1280pxのJA/ENで説明幅、バッジとの間隔、語句の行位置、横overflowをDOM寸法で検証する。
- **教訓**: 語中分断を`nowrap`で全段落へ強制したり短縮文だけで隠したりする前に、その文へ配分されたGrid trackの幅と隣接画像の占有を実測する。情報の階層は保ったまま、利用可能なコンポーネント幅に応じて説明の所有行を変え、バッジと本文は折返し後の開始位置まで揃える。広さの是正後も残る語中改行は、その意味単位だけを保護し、段落全体を切り詰めない。
- **追補（本文幅の対話）**: PR #386で利用者の選択により、上記の外側パネル、930pxのcontainer query、広い画面での右列配置を廃止した。現行の対話は本文と同じ幅（JA 40em / EN 68ch）と左右の余白（32px、820px以下は18px）に揃え、外側の塗りと枠を持たず、見出しの上に1pxの区切り線だけを置く。AI説明は全幅で画像と見出しの次の行に置き、AIバッジとの2列Gridと語句の非分割spanは維持する。吹き出しはポコが左、TECHガイドが右で、640px以下では全幅に揃える。塗りは話者ごとにポコ`#2c3a36`、TECHガイド`#25303f`で固定し、記事のカテゴリ色に連動させず、枠線は見せない。発言のアイコンは32px（ポコは顔の切り抜き）、文字は15pxとする。本文の幅や余白を変える時は`.ed-chat`の`--chat-measure`と`--chat-gutter`も合わせる。JA/ENでの本文との左右端の一致と、塗り・枠線・寸法がカテゴリ色で変わらないことをE2Eで確認する。

### LL-485: 記事の字間とメタデータはsource CSSでなく実表示・実母集団を測る
- **事象**: 日本語本文の字間が行ごとに伸び、記事末尾には英語slugのトピックと、平均・重要度・寿命・収集時刻が同じ重みで並んだ。Meta Oneの保存本文には不自然な空白が無い一方、実ブラウザの段落は320/390/948/1280pxで`text-align:justify`かつ`text-justify:inter-character`だった。
- **根本原因**: 両端揃えが日本語の文字間を引き伸ばした。さらに本文の`set:html`から生成された`a.kw`にはAstroのscoped属性が無く、source上の左右padding付き装飾はcomputed padding 0・下線なしで**実際には適用されていなかった**。出典の直近30件平均は比較対象0件でも閲覧記事自身の重要度を平均として返し、archive-onlyで事実と違う値を表示できた。保存済み重要度が旧データで過大なreleaseは表示側で補正されるが、カテゴリ内の同等以上件数は保存値のまま比較し、同じ行のラベルと分母が別の尺度になっていた。
- **対策**: 本文を言語別の読書幅、左揃え、自然な改行へ整え、見出しと段落の左端を揃えた。生成linkには親でscopeを保つ`:global(a.kw)`からpadding無しの下線を適用する。タグのraw key、href、検索/SEO metadataは維持して表示名だけを整え、5件を超える分はnative disclosureへ置く。出典・公開・重要度は上部に残し、収集・比較値は`dt/dd`で母集団とJSTを明記する開示面へ移した。source平均は`{average:number|null,listedCount:number}`とし、0件は「記録なし」、実件数は最大30件と区別する。カテゴリ内比較は対象記事と比較記事の双方に`effectiveImportance()`を使う。AI生成の説明は本文付近に常時表示する。
- **教訓**: Astroの生成HTMLではsource CSSにselectorが存在するだけで適用を断定しない。computed styleと実描画、保存された文章を別々に確認する。記事本文のjustify、語リンクの余白、初段落の字下げは混在言語で字間と視線の起点を乱しやすい。統計はfallbackで値を捏造せず、比較母集団0件と観測済み件数を型・表示・回帰テストで分離する。

### LL-486: 記事幅は実 CSS viewport と各レールの矩形から判断し、共通 header の子要素への誤適用を防ぐ
- **事象**: 記事詳細の2000px画像では左右と本文周辺の余白が大きく見えた。実PreviewのCSS viewportで900→901pxになると、単列の本文左右余白130/130pxから左レール228px＋右非表示による293/49pxへ急変し、1180pxでも396/144pxの非対称が残った。1280px時は左レール236px・主列996px・右レール非表示の一方で本文最大640px、対話994pxまで広がった。1360pxで右レールが突然復帰し、スクロール時には対話見出しと左右レールの先頭がサイトヘッダーへ重なった。
- **根本原因**: 共通layoutが901–1359pxで右レールを一律非表示にしつつ、901pxで左レールだけを復帰させ、記事に特有の読書幅と右側の目次・出典情報を考慮していなかった。`<header class="ed-chat-head">`は全`header`へ適用するsticky/暗色背景/blur/z-indexを継承し、aside/TOCのtop 72–80pxも実ヘッダー下端109–117pxより上だった。画像の物理ピクセル幅はbrowser zoomやDPRを含むため、CSS viewportと同一視できない。
- **対策**: 記事だけの`.layout.entry-layout`を設け、901–1180pxでは片側だけのTimelineカテゴリレールを隠し、主列を最大960pxで中央へ寄せた。Header Categoriesと記事Heroのカテゴリリンクは残す。1181–1359pxは左/本文/右の3列、広幅では右レールを最大360pxへ伸ばし、本文640px/68chと共通1680pxキャンバスは保つ。対話ヘッダーの誤継承をscopeして打ち消し、stickyレール・TOCとanchorの位置をヘッダー下へ移した。狭幅のbreadcrumb/topicと新たに表示するTOCの操作面も45pxへ広げた。固定ボタンの重なりに関する利用者判断はLL-491へ分離する。
- **教訓**: screenshotのラスタ幅からCSS viewportを推測せず、`innerWidth`、`documentElement.clientWidth`、`visualViewport.width/scale`、DPR、`outerWidth`を分けて測る。片側railだけを残すと、横overflowが0でも本文の左右余白が250px以上偏る。読書本文のmax-widthを外して無理に広げず、狭い画面は主列を中央に戻し、両railが入る幅では余剰幅を記事特有の補助レールへ配分する。globalなelement selectorはcomponent内の同じHTML tagにも作用するため、DOMRectに加えてcomputed position/background/layerを確認する。
- **追補**: Pokoの既存E2Eは「viewportが1280pxなら対話の説明は絵の右」という近似を固定していたが、右レールを表示した後の対話は758pxで、930px以下のcontainer queryにより説明が全幅の次行に置かれる正当な状態になった。テストはviewport幅ではなく対話のcontent-box幅を測り、948pxの境界fixtureは十分広い親を持つviewportで試す。component queryの検証にpage幅のproxyを使わない。このcontainer queryと948pxの境界fixtureは、対話を本文幅に揃えたPR #386で廃止した（現行仕様はLL-484の追補）。
- **追補（左レール維持）**: PR #386で記事詳細の左カテゴリレール（`Sidebar`）を一度外し、主列を最大960px、本文を44em/76chへ広げたが、利用者から「左側メニューがあったほうがよい。記事の幅が間延びして見える」と指摘があり、同じPRで戻した。上記の3列・本文640px/68chが現行仕様である。Heroも同PRで一度220pxへ縮めたが元に戻し、320px（820px以下は190px）を現行仕様とする。右レールは目次だけを固定せず、1181px以上では高さに関係なくレール全体を`sticky`にして内部スクロールさせる。下端はLL-491の固定「ページ上部へ」ボタンより12px上で止め、ボタンを動かしたり隠したりせずにレールの文字との重なりを防ぐ（高さ789/820/821/900pxと幅1180/1181pxをE2Eで確認する）。`.rail-metrics span`のような子孫の要素selectorは、ラベル内のi18n用`span`にも枠を付けるため、直下の要素かclassに限定する。

### LL-509: 発行元の写真の上に置く部品は、写真の中の文字と重ならない隅だけに限る
- **事象**: スマホ 1 列カードの洗練案（2026-12-27、比較撮影 B+C）で、カテゴリと種別のチップを左寄せに並べたところ、Qiita の写真の中央上にあるロゴや「Qiita Advent Calendar」の文字に重なった。写真の下端 44px を面へ溶かすグラデーションは、写真の中の著者名の行（下端から約 23〜37px）に被った。同じカードの余白は 11 / 14 / 10 / 20 / 28px、角丸 18px と、4px の倍数でない値が混ざっていた。
- **根本原因**: 発行元の写真（1200×630 の og:image）は、それ自体が見出し・ロゴ・著者名を載せた 1 枚のカードで、どこに文字があるかはこちらで決められない。その上に部品や効果を足す案を、実物の写真で撮る前に寸法だけで決めていた。余白は案ごとにその場で数値を置いていた。
- **対策**: 写真の上に置くのは左右の上隅のチップ 2 つだけ（端から 12px、11px、下地 `rgba(14, 12, 10, 0.8)`）にし、色の帯とグラデーションは描かない。写真の枠は 1.905:1 にして og:image を切らずに見せる。カードの長さは 4px の倍数（内側 16px、行間 12px、カードの間 24px、角丸 16px、タイトル 16px / 24px）にそろえ、内側 < カードの間 < 日付の区切り、の順にした。チップの文字のコントラストは、白い写真の上でも全カテゴリ色で 4.5:1 以上になることを配色の定義から計算して検査する。
- **教訓**: 他者の画像の上に文字・帯・グラデーションを重ねる案は、実物の画像で撮ってから決める。置いてよいのは、その画像群で空いている場所（Qiita / Zenn の写真では上の両隅）だけで、画像の中の文字の可読性を下げる効果は足さない。余白・角丸・行送りは 4px の倍数から選び、比率で決まる写真の高さだけを例外にする。例外は検査の中に理由つきで列挙する。
- **追記（2026-12-27、横型リスト）**: スマホの一覧は、写真を右の 96×72px の枠に置く行に変わり、写真の上には何も置かなくなった（チップは写真の左の文字の行になった）。この教訓の検査は「写真の上に描かない」「4px の倍数」「カテゴリの文字のコントラスト 4.5:1 以上」として同じテストに残っている。

### LL-510: マークアップを消す変更は、その class の CSS 規則も同じ変更で消す
- **事象**: 2026-12-30 の監査で、`web/src/styles/portal.css` に、どのページも使っていない class の規則が 36 個（227 行、7,245 行中）残っていた。旧ヒーローの統計（`.stat`、`.stats-ops`、`.stat-link`）、旧 Home の優先リスト（`.home-priority-*`、`.home-ranked-meta`）、フッターの本文 Queue（`.footer-body-queue`、`.footer-stack`）、720px 以下のブロックの about カード（`.about-card`）と絵文字サムネイル（`.featured-thumb-emoji`）など。E2E は要素が 0 件であることを確かめていたが、規則は残ったままだった。
- **根本原因**: 表示を作り替える変更で、マークアップとテストだけを直し、スタイルシートは「害がない」として触らなかった。共有スタイルシートは 7,000 行あり、ある規則がまだ使われているかは読んでも分からない。そのため 720px 以下のブロックに、もう無いカードへの上書きが残り、監査のたびに「これは効いているのか」を調べ直していた。
- **対策**: 36 個の規則を消した。消す前後で、19 ページ × 6 幅（360 / 390 / 720 / 721 / 1024 / 1440px、動きの設定 2 通り）の 120 画面、253,508 要素の計算済みスタイル（`::before` / `::after` を含む全プロパティ）を比べ、118 画面が完全に一致した。残りの 2 画面の差（22 要素）は、遅延読み込みの画像が失敗する時刻の差で、同じビルドを 2 回測っても同じ種類の要素に出る。`tests/portal-css-unused-classes.test.ts` が、`web/src/styles/*.css` の selector が名指しする class が、`web/src`・`web/functions`・`web/scripts` のどこかに書かれているか（または `rank-${i}` のように接頭辞つきで組み立てられているか）を検査する。
- **教訓**: マークアップを消す変更は、その class の規則も同じ変更で消す。「残しても害がない」規則は、次に読む人が効いているかを毎回調べる費用になる。見た目を変えない掃除は、目視ではなく計算済みスタイルの前後比較で確かめ、同じビルドを 2 回測って測定のぶれ（custom property の列挙順、相対時刻の文字幅、画像の失敗時刻）を先に取り除く。class 名を実行時に組み立てる場合は、検査が読める形（完全な名前の表、または `` `prefix-${値}` ``）で書く。
