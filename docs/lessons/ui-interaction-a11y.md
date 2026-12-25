# Lessons: 操作、focus、読み上げ、motion

> 索引と追記の手順は [README.md](README.md)。

### LL-019: モバイル固定導線は専用 E2E で遷移と focus を検証する
- **事象**: モバイル下部タブバーに link と button が混在し、見た目の確認だけでは Categories / Sources / Status 遷移や Search focus の回帰を検知できない状態だった。
- **根本原因**: desktop smoke test と Pagefind search test は存在したが、mobile viewport で fixed bottom navigation を直接操作する E2E がなかった。button 内の icon / label など child element を click した場合の outside-click 判定も未検証だった。
- **対策**: `tests/e2e/smoke.spec.ts` に mobile viewport 専用テストを追加し、下部タブ表示、footer 非表示、各 link 遷移、Search button focus を検証する。button / popover の outside-click 判定では `target === button` ではなく `button.contains(target)` を使う。
- **教訓**: mobile 固定導線、sticky header、floating action など viewport 依存 UI を変更した場合は、desktop E2E とは別に mobile viewport の操作テストを追加する。icon 付き button は child click でも同じ挙動になるように検証する。

### LL-054: direct shortcut は hamburger の active state / menu item から除外する
- **事象**: Categories を直接導線として header / mobile tabbar に出した後も、Categories 選択時に Menu button まで active 表示になり、PC の hamburger 内にも Categories が残っているように見えた。
- **根本原因**: mobile Menu button の active 条件が `pageKey !== "timeline"` で、Categories のような direct shortcut page まで menu-owned page と見なしていた。さらに E2E は Home から menu を開いた時の Categories 非表示だけを確認し、Categories ページ上での menu active state / menu contents を検証していなかった。
- **対策**: `menuOwnsCurrentPage` を `navItems` (hamburger 内の item) 由来にし、Categories を除外する。E2E で Categories ページの mobile tabbar は Categories のみ active、Menu は非 active、PC / mobile の `#site-menu` に Categories が無いことを確認する。
- **教訓**: direct shortcut と hamburger-owned destination を明確に分ける。shortcut に昇格した page は menu item / menu active 判定 / E2E のすべてから除外する。

### LL-078: Decorative motion must still pass reduced-motion and focus semantics
- **Incident**: A homepage motion refresh added scroll reveal and animated hero layers, but persona review found existing ticker/marquee components still animated under `prefers-reduced-motion: reduce`, and inactive ticker slides remained exposed as focusable links.
- **Root cause**: Global motion safeguards do not cover component-scoped styles, and visually hidden carousel slides are not automatically hidden from keyboard or assistive technology.
- **Mitigation**: Add reduced-motion overrides inside component styles, disable auto-advance for reduced motion, set inactive ticker slides to `aria-hidden="true"` and `tabindex="-1"`, and add Playwright checks for reduced motion plus mobile first-view density.
- **Lesson**: Animation features need accessibility acceptance criteria from the start: compositor-only properties, `prefers-reduced-motion`, no hidden focus targets, and viewport metrics for first actionable content.

### LL-100: class の `display` は UA の `[hidden]{display:none}` を打ち消す → toggle/filter が無効化される
- **事象**: glossary に「カテゴリ別 / A-Z」ビュー切替と検索フィルタを実装したが、Playwright で `offsetParent` ベースに表示カード数を測ると、切替後も**両パネルが同時表示** (50+50=100 枚) され、JS の `panel.hidden = true` / `card.hidden = true` が視覚的に効いていなかった。論理的な属性カウント (`:not([hidden])`) では正常に見えたためテストを最初すり抜けた。
- **根本原因**: `.gl-stack { display:flex }` / `.gl-card { display:flex }` という **author の class セレクタ (詳細度 0,1,0)** が、ブラウザ UA スタイルシートの `[hidden] { display:none }` を上書きしていた。`[hidden]` の UA ルールも詳細度 0,1,0 だが、**author スタイルは UA スタイルより優先**されるため、`display:flex` が常に勝ち、`hidden` 属性を付けても要素が消えなかった。JS の `el.hidden = true` は属性を立てるだけなので、CSS 側で打ち消されると無効になる。前バージョンの検索フィルタも実は同じ理由で視覚的にカードを隠せていなかった (属性ベースの e2e がそれを見逃していた)。
- **対策**: `display` を class で当てる要素には、必ず `[hidden]` 変種を同梱して属性を勝たせる: `.gl-stack[hidden], .gl-group[hidden] { display:none; }` / `.gl-card[hidden] { display:none; }` (属性付きセレクタは詳細度 0,2,0 で class 単独に勝つ)。e2e は属性 (`:not([hidden])`) ではなく **`offsetParent !== null` の視覚的レンダリング数**で検証し、「非アクティブ panel が本当に消えている (表示カード数が 1 panel 分=50 で、100 でない)」を回帰ガードにした。
- **教訓**: `el.hidden`/`hidden` 属性で表示制御する要素に、`display:flex|grid|block` を class で当てると **UA の `[hidden]` が打ち消されて hidden が無言で壊れる**。`display` を持つ class には `&[hidden]{display:none}` を必ずセットにする (または `[hidden]{display:none !important}` を global reset に入れる)。表示/非表示の e2e は属性ではなく `offsetParent`/`toBeVisible`/`toBeHidden` で**実レンダリング**を見る (属性カウントは CSS 打ち消しを検出できない)。複数要素を出し分ける toggle は「合計レンダリング数が 1 ビュー分か」を数えると二重表示を一発で検出できる。

### LL-113: スクロールリビールは 1 要素に 1 機構だけ — IntersectionObserver と scroll-driven animation を二重がけしない
- **事象**: ユーザーから「PC でスクロールしたとき記事パネルの表示が遅い。パネルの半分以上の余白が出ないと表示されない」と指摘。Timeline の記事カードが、ビューポートに入ってもすぐにフェードインせず、かなりスクロールが進むまで薄いままだった。
- **根本原因**: 同一の記事カード `<article class="card" data-reveal="card">` に **2 系統のリビール機構が同時適用**されていた。(a) `Portal.astro` の `[data-reveal]` IntersectionObserver (`opacity:0`→`.is-visible`、`rootMargin:"0px 0px -10% 0px", threshold:0.08` で**フォールド上端から10%上がるまで発火しない**)、(b) `portal.css` の `.timeline-section .card` scroll-driven animation (`animation-range: entry 0% entry 42%`、`@keyframes card-scroll-reveal` で opacity 0.72→base)。Chrome/Edge (PC) は scroll-driven をネイティブ対応するため両方走り、CSS animation が base style を override する仕様上、**scroll-driven の opacity がカードを支配し、カードが 42% スクロールインするまで不透明化が完了しない**。これが「半分以上余白が出ないと出ない」体感の主因。Firefox は scroll-driven 非対応で IntersectionObserver だけ効くので、ブラウザ間で挙動も食い違っていた。
- **対策**: scroll-driven 機構を撤去し **IntersectionObserver の one-shot リビールに一本化**。(1) `portal.css`: `@supports (animation-timeline: view())` 内の `.timeline-section .card` ブロックと `@keyframes card-scroll-reveal` を削除、reduced-motion の `animation:none` リストから `.timeline-section .card` を除去。(2) `Portal.astro`: observer を `{ rootMargin:"0px 0px 12% 0px", threshold:0 }` に変更し**カード上端がフォールドに入る手前 (12%リード) で即発火**。(3) `.is-visible` トランジションを `0.56s`→`0.4s`、stagger を `35ms`→`22ms` にしてキビキビ化。modern-web-guidance の `scroll-entry-exit-effects` ガイド (R-014) は「native 対応では scroll-driven、非対応では IntersectionObserver フォールバック、**両方を同一要素で走らせない**」とするが、今回ユーザーが求めるのは「スクロールしたら即出る」one-shot なので、全ブラウザ対応の IntersectionObserver に寄せる判断が正当。Playwright 実測で、カード上端がフォールド下 36px (まだ非表示) の時点で既にリビール開始 (opacity 0.13)、上端が視界に入った直後に opacity 1.00 を確認。`[data-reveal]` の `opacity:0` base は `html.motion-ready` (JS 付与) スコープなので JS 無効/reduced-motion 時は常時表示で安全。
- **教訓**: スクロールリビールは **1 要素 1 機構**を厳守する。IntersectionObserver (JS、全ブラウザ、one-shot 向き) と scroll-driven animation (CSS、Chromium 系のみ Baseline、連続スクロール連動向き) を**同じ要素に二重がけしない** — CSS animation が base/JS スタイルを override し、ブラウザ間で挙動が割れ、発火タイミングが遅く感じる。「スクロールしたら即表示」が要件なら IntersectionObserver、「スクロール量に連動して変化」が要件なら scroll-driven を選び、**どちらか一方**にする。one-shot リビールの「遅い」は (a) observer の `rootMargin` を負値 (フォールドより内側で発火) にしている、(b) 競合する scroll-driven animation が居る、の 2 つを疑う。発火を早めるには `rootMargin` の下端を**正値** (`0px 0px 12% 0px` = フォールド手前で先読み発火) にする。UI モーション修正は印象でなく Playwright で「要素上端のフォールド相対位置 vs opacity/is-visible」を実測して回帰を防ぐ (R-021)。

### LL-155: dismiss 経路は 1 つの close contract に集約する
- **事象**: search の Escape は値・結果・active state・focus を全て閉じたが、outside click は一部 state だけを閉じ、値と focus を残した。後に、検索結果を再描画する言語切替も search root の外側にあるため、language-change handler の直後に document outside-click handler が検索を閉じていた。
- **根本原因**: close state transition を経路ごとに重複実装し、open widget の状態を意図的に変更する外部 control を interaction boundary に含めていなかった。
- **対策**: close button、Escape、outside click を shared `closeSearch()` に統一し、input focus も trigger と同じ open state を確立する。outside-click 判定では search trigger に加えて language toggle を除外し、開いた検索結果を active language で再描画する。mobile の native close target は 44px 以上で検証する。
- **教訓**: dismissible widget は開閉の副作用を単一 contract に集約し、全 close 経路で value、results、ARIA/state、focus の後始末を同じにする。widget 外の control が開いた状態を更新する場合、その control は outside-click の close 対象ではなく interaction boundary の一部として扱い、実操作順序で回帰検証する。

### LL-161: focus 復帰は「opener が自分の副作用で消える」場合に可視 fallback を用意する
- **事象**: search を閉じたとき opener (起動要素) に focus を戻す実装で、mobile の Menu→Search 経路だけ focus が `<body>` に落ちた。Menu 内の Search trigger で search を開くと、その副作用で Menu が閉じて **opener 自身が hidden になる**ため、閉じたとき復帰先が非表示要素になっていた。
- **根本原因**: focus 復帰先を「opener の参照」1 点に固定していた。dismissible widget を開く動作が別の overlay (menu) を閉じる副作用を持つと、opener がその場で不可視になり、復帰先として無効になる。
- **対策**: `restoreSearchFocus()` は保存した opener が可視 (`isConnected && getClientRects().length>0 && !disabled`) な場合のみそこへ戻し、不可視または keyboard shortcut 起動で opener が `null` の場合は同種の可視コントロール (最初の可視 `[data-menu-trigger]`) へ fallback する。E2E は「復帰先が hidden な特定要素と等しい」ではなく「focus 先が可視かつ同種 role の要素」を assert する。
- **教訓**: focus 復帰は「元の要素」ではなく「到達可能な等価コントロール」を最終目標にする。opener が hidden 化する場合だけでなく、`/` や `Cmd/Ctrl+K` を `<body>` focus から使って opener が無い場合も early return せず可視 fallback に切り替える。テストも要素同一性でなく可視性・role で検証する。

### LL-166: visual active と `aria-current="page"` は別の状態として判定する
- **事象**: category detail や archive month で親 section の shortcut を visual active にする目的で `pageKey` を使った結果、現在 URL と一致しない親 link にも `aria-current="page"` が付いていた。top-level page の bare `Sidebar` では Timeline まで active になっていた。
- **根本原因**: section context を示す見た目の highlight と、現在の page そのものを示す accessibility semantic を 1 つの boolean で表現していた。
- **対策**: visual active は `pageKey` / sidebar の明示 `active` で維持し、`aria-current="page"` は正規化した pathname と href が完全一致する link だけに付ける。Sidebar の default は neutral にし、Timeline 系ページだけ `active="all"` を明示する。
- **教訓**: ancestor section の強調は navigation context、`aria-current` は exact destination である。両者を分離し、1 page 内で current page link が重複しないことを E2E で確認する。

### LL-176: fixed mobile navigation の視覚位置と DOM / keyboard 順序を分離しない
- **事象**: mobile tabbar は CSS で画面下部に fixed 表示されていたが、DOM では footer 後に置かれ、主要 content より後の keyboard navigation 順序になっていた。寸法 E2E も複数 `boundingBox()` の暗黙待機に依存していた。
- **根本原因**: CSS の視覚配置だけを primary navigation の順序とみなし、DOM 順序と一括レイアウト snapshot を acceptance criteria に含めていなかった。
- **対策**: tabbar を header / site menu 直後、main content より前へ移し、DOM order を E2E で固定した。関連するカード寸法は visible state を先に確認し、1 回の `getBoundingClientRect()` snapshot で検証する。
- **教訓**: fixed UI は見た目が下にあっても DOM / focus 順序は別である。primary navigation は content より前に置き、視覚位置、DOM 順序、focus、viewport 寸法を別々に検証する。

### LL-184: native dialog でも focus containment と復帰を操作経路ごとに検証する
- **事象**: hamburger menu を native `<dialog>` へ変更しても、Tab の連続操作と Menu から Search を開く経路では focus の containment / 復帰先を実ブラウザで保証する必要があった。
- **根本原因**: modal primitive の採用だけで keyboard contract が完成すると仮定し、複数 trigger、別 overlay への遷移、hidden opener を含む focus state transition を分けていなかった。
- **対策**: showModal/close、Tab/Shift+Tab trap、Escape/backdrop、visible opener への focus 復帰を共通 close contract に統合し、desktop/mobile の複数経路を E2E で検証した。
- **教訓**: native primitive は semantic と top layer を提供するが、アプリ固有の opener と overlay 連携までは設計しない。modal は open/close、containment、dismiss、focus restoration を経路別に実測する。

### LL-190: accessible name は visible label を置換せず補助説明を分離する
- **事象**: Sidebar link の長い `aria-label` が画面上のカテゴリ名・件数と一致せず、装飾用2文字タイルも visible label 判定へ混ざった。generic focus anchor の `aria-label` は role 上禁止され、低コントラストの小文字も Lighthouse で検出された。
- **根本原因**: visible label、accessible name、補助説明、装飾文字を 1 つの `aria-label` へ押し込み、共通の muted token も AA contrast を満たす値として設計していなかった。
- **対策**: link は visible text から自然な accessible name を作り、分類の補助情報は `aria-describedby` へ分離した。装飾タイルは `aria-hidden` + CSS generated content にし、focus anchor から禁止 ARIA を除去した。E2E は件数 node の visible / visually-hidden text を正規化してそのまま accessible name と比較し、単位をテスト側で重複付与しない。`--muted-2` と該当タイル色を normal text で 4.5:1 以上になる値へ変更し、desktop / mobile Lighthouse で Accessibility 100、failed audit 0 を確認した。
- **教訓**: accessible name は visible label を含む短い名前に保ち、詳細は description に分ける。装飾文字は DOM text として操作名へ混ぜず、色 token は実際の背景との contrast ratio を共通設計時に検証する。

### LL-198: touch target の製品基準は mobile 実寸テストまで配線する
- **事象**: PRODUCT.md で mobile touch target 44px 以上を定義したが、言語切替 button は 44x38px のまま残った。
- **根本原因**: 文書化した acceptance criterion を既存の小型 control へ横展開せず、navigation tab だけの寸法検証で合格としていた。
- **対策**: mobile `.lang-btn` の min-height を44pxへ揃え、390x844 viewport で JA/EN button の bounding box が幅・高さとも44px以上であることを E2E に追加した。
- **教訓**: 製品基準を追加したら、主導線だけでなく同じ viewport にある全 interactive control を inventory し、文書、CSS token、DOM寸法テストを同じ変更で揃える。

### LL-219: trust / status 表示は visual class だけでなく metadata と accessible relationship を揃える
- **事象**: release regression の persona audit で、記事カードの authority badge には `data-source-type` があるのに詳細ページでは欠け、Status の要確認 source は色と class と近接テキストだけで状態を表していた。
- **根本原因**: 同じ trust / health 情報を複数 surface へ展開した際、見た目と visible text だけを横展開し、machine-readable metadata と accessible name / description の関係を共通 contract として検証していなかった。
- **対策**: 詳細ページの authority badge に `data-source-type` を追加した。Status の要確認 list は各 link を状態説明の `small` と `aria-describedby` で関連付け、list item に `data-source-status` を付与した。Worker Health section も status summary を `aria-describedby` で明示し、E2E で属性と参照先を検証する。
- **教訓**: trust、freshness、error state を複数画面へ出すときは、visible label、`data-*` metadata、accessible relationship の3層を同じ意味に揃える。動的でない status を安易に live region にせず、既存の見出しと説明を `aria-labelledby` / `aria-describedby` で関連付ける。

### LL-230: Astro frontmatter import は browser script の binding にならない
- **事象**: `ArticleLike.astro` の frontmatter で client initializer を import し、template 下部の `<script>` から呼び出したところ、static build は通ったが browser では control が hydration されなかった。
- **根本原因**: Astro frontmatter は server/build scope で実行され、client `<script>` bundle の lexical scope に binding を作らない。server import を browser script から参照できると誤認していた。
- **対策**: browser で使う initializer は `<script>` block 内で明示 import し、Playwright で control が enabled になるまで検証した。
- **教訓**: Astro component では server frontmatter と client script を別 module として扱う。browser runtime の dependency は client `<script>` 内で import し、build success だけで hydration success と判断しない。

### LL-231: async toggle の native disabled は focus を失わせる
- **事象**: いいね mutation 中の多重操作を防ぐため focused button に `disabled` を付けると、keyboard activation 後に focus が失われた。
- **根本原因**: native disabled control は focusable でなくなり、処理中の短い state transition でも keyboard user の現在位置を破棄する。
- **対策**: busy 中は `aria-disabled="true"` と `aria-busy="true"` を付け、event handler 側の guard で再操作を拒否した。完了後も同じ button に focus が残ることを E2E で固定した。
- **教訓**: 一時的な async busy state で focused toggle を native disabled にする場合は focus loss を検証する。focus 維持が必要なら semantic state と activation guard を併用し、`aria-disabled` だけで操作抑止したつもりにならない。

### LL-235: sibling action を持つ card は親を interaction group にし、reaction と保存を操作地点で区別する
- **事象**: Knowledge card の hover で article link だけが 2px 移動し、兄弟要素の like button が元位置に残った。また複数 persona が like を記事保存や reading list と誤認し得ると報告し、設定なしの unavailable 状態は count が `—` のままで理由を判別しにくかった。
- **根本原因**: nested interactive content を避けるため link と button を兄弟に分けた後も、motion を link 単体へ残して card 全体の interaction group として扱っていなかった。機能の非目標も privacy page だけに記載し、操作地点の visible copy と accessible description へ配線していなかった。
- **対策**: hover / focus-within の transform を親 card へ移し、reduced-motion では停止する。Knowledge lane と各 like control で「匿名の公開リアクションであり記事保存ではない」ことを明示する。count hydration が完了した ready control だけを表示し、unavailable control は visual / accessibility / pointer path から除外する。desktop / tablet / mobile の target 寸法、Home 非表示、card 内配置を E2E で固定する。
- **教訓**: sibling action を持つ clickable card は、視覚 motion と focus state を親 interaction group に適用する。reaction / save / bookmark のように見た目が近い機能は、詳細文書だけでなく操作地点の visible copy と accessible name / description で違いを明示する。optional action が利用不能なら記号だけの壊れた affordance を残さず、主 link を完全に解放する。

### LL-240: popover の author display は閉状態を上書きするため明示 hidden contract を持たせる
- **事象**: reaction error toast の close button は `hidePopover()` を正常に実行したが、toast は画面上に残り続けた。さらに native `:popover-open` と fallback data attribute を同じ selector list にすると、popover pseudo-class 非対応 browser では fallback rule 全体が無効になり得た。
- **根本原因**: `.reaction-toast { display:grid }` という author style が、閉じた popover を非表示にする browser の既定 style を上書きしていた。加えて selector list は 1 selector でも無効だと rule 全体が破棄されるため、native state と互換 fallback の対応範囲が逆転していた。
- **対策**: toast に `hidden` を初期設定し、show 前に解除、全 dismiss 経路で再設定する。`.reaction-toast[hidden] { display:none }` を `display:grid` より強い明示規則として追加し、native `:popover-open` と fallback data attribute は別 rule にする。static contract test と実 browser test で native / fallback の両経路を固定する。
- **教訓**: native popover や `hidden` を使う要素へ author `display` を指定する場合、閉状態が本当に描画されないことを実ブラウザで検証する。互換 fallback を experimental pseudo-class と同じ selector list にまとめず、未対応 selector が fallback まで無効化しない構造にする。open API の成功と visual close は別であり、native/fallback 共通の明示状態を持たせる。

### LL-248: focus 復帰先は可視 wrapper ではなく実際に focusable な trigger を保持する
- **事象**: reaction error toast の close button で toast は閉じたが、元のいいね button へ focus が戻らなかった。popover の離脱 transition 中も close button が一時的に描画されるため timing を疑ったが、animation frame 後も復帰しなかった。
- **根本原因**: `showReactionToast()` に元の button ではなく `[data-reaction-control]` wrapper を渡していた。wrapper は可視なので既存の `isVisibleFocusTarget()` を通過したが、programmatic focus を受け取れず `.focus()` が no-op になった。可視性は focusability の証拠ではなかった。
- **対策**: mutation 開始時に `getButton(activeControl)` で実 button を取得し、通常失敗、permanent failure、reconciliation failure の全 toast 経路で同じ button を復帰先として保持する。button が失効した場合は既存の article link fallback を使う。実 browser test で明示 close 後に toast が hidden になり、元 button が focus を保持することを初回実行で確認した。
- **教訓**: dismissible UI の focus return は container や見た目上の control group ではなく、実際に focusable な opener を保存する。判定は connected / visible だけで完了させず、focus 対象の element type と tab focus contract を確認する。transition timing と復帰先の妥当性を分けて診断し、`document.activeElement` と保存対象を実測する。

### LL-251: visual toast と screen-reader announcement は独立した常設 surface に分ける
- **事象**: reaction failure の読み上げを一時的な visual toast に依存すると、toast の hidden / popover lifecycle、focus移動、dismiss timing によって assistive technology への通知が失われ得た。
- **根本原因**: 視覚的な recovery affordance と非同期状態の programmatic announcement を同じ動的 DOM node に持たせ、表示 lifecycle と live-region lifecycle を結合していた。
- **対策**: toast は visual copy と close buttonだけを持ち、`role=status` / `aria-live` を付けない。document body に常設する `#reaction-status-live` が成功・失敗・service unavailable を `aria-live=polite` で通知する。E2E で常設 live region の一意性と属性、toast に live-region role が無いこと、失敗 copy が live regionへ反映されることを固定した。
- **教訓**: transient visual notification と assistive announcement は目的と lifecycle が違う。toast を閉じても読み上げ contract が壊れないよう、常設 live region と visual surface を分離する。

### LL-255: 44px touch target は subpixel 丸めを含む実寸で保証する
- **事象**: reaction button に `min-height: 44px` を指定していても、`390x844` の Playwright 実測が `43.999969px` となり、初回だけ 44px 下限を下回って retry に依存した。後続の Home 回帰では、44px の CTA が親の reveal animation 中に `scale(0.996)` を継承し、`43.824px` まで縮小した。
- **根本原因**: CSS の宣言値と browser が返す device scale 後の `DOMRect` は常に完全一致するとは限らず、境界値ぴったりの実装には subpixel 丸めの安全余白が無かった。さらに interactive child を持つ祖先の transform は、子の指定寸法を満たしていても描画上の touch target 全体を縮小する。
- **対策**: reaction button の最小高を 45px にし、shared reveal は scale を使わず translate だけにする。E2E は実 `DOMRect` が 44px 以上であることを検証し、retry success を合格扱いしない。
- **教訓**: touch target や overflow のような物理寸法要件は CSS 宣言値ではなく browser 実寸で判定する。厳密な下限には 1px 程度の安全余白を持たせ、対象要素だけでなく祖先の transform も確認する。interactive control を含む reveal は target の描画寸法を縮めない。

### LL-258: optional overlay を隠すときは予約領域も解放し、主 link の focus を明示する
- **事象**: Knowledge card の匿名いいねを unavailable として非表示にしても、source と title は overlay 用の右 padding 70px を保持し、768px では本文幅の約 28% を使えなかった。同じ card link は `outline:0` で既定 focus ring も消していた。
- **根本原因**: optional control の visual state と sibling content の layout state を別々に実装し、非表示を `opacity` / `visibility` だけで完了とみなした。card 全体の border 変化を link 自身の明瞭な focus indicator の代替にもしていた。
- **対策**: default は予約領域なしとし、card が unavailable 以外の reaction control を持つ場合だけ scoped `:has()` で右 padding を付ける。非対応 browser は重なり回避を優先して従来 padding を fallback として保持する。card link は高コントラストの `:focus-visible` outline を持たせ、ready / unavailable の padding と focus の実 computed style を E2E で固定する。
- **教訓**: progressive enhancement の optional overlay は使える時だけ主 content の領域を借り、使えない時は pointer path だけでなく layout space も完全に返す。親や兄弟の hover 表現で link 自身の keyboard focus を代用せず、focusable element に明示的な indicator を置く。

### LL-259: hydration 前の hidden control も SSR から inert にする
- **事象**: 匿名いいねは client 初期化後に loading / unavailable control を `aria-hidden` と `inert` の両方で操作経路から外していたが、server-rendered HTML は `aria-hidden="true"` と disabled button だけで、`inert` が hydration 後にしか付かなかった。
- **根本原因**: 初期 HTML と client state transition のアクセシビリティ契約を別々に実装し、短い pre-hydration 状態を検証対象から外していた。
- **対策**: `ArticleLike` の loading wrapper に SSR 時点から `inert` を付け、client が ready / busy へ遷移した時だけ解除する。component source test で loading、`aria-hidden`、`inert` の組み合わせを固定する。
- **教訓**: progressive enhancement の optional control は hydration 後だけ安全にするのではなく、初期 HTML から同じ focus / accessibility contract を満たす。client initializer は SSR の安全状態を解除する役割に限定する。

### LL-266: 記事詳細の操作は主目的ごとに1つへ集約する
- **事象**: 記事詳細に`Copy link`と`Copy title + URL`、複数の元記事link、収集鮮度badgeが並び、ユーザーからbuttonとtagが邪魔で、mobileの`元記事を読む`も判別しにくいと指摘された。
- **根本原因**: share、source health、本文遷移を追加するたびに既存controlとの目的重複を見直さず、運用情報まで読者の主要action列へ積み上げていた。mobileでは短いCTAだけが残り、遷移先hostを操作前に判断できなかった。
- **対策**: 外部遷移はhost名付きの`元記事を読む`1件、copyはtitleとURLをまとめる1件へ統合した。記事詳細からcollection freshnessと重複外部linkを除き、source healthはStatusなど本来の運用面に残した。pill型tag群は補助的な`関連トピック`link列へ弱め、mobile CTAは本文幅の44px以上の操作面として検証する。
- **教訓**: 記事詳細のaction stripは機能数でなく読者の目的で整理する。同じURLを扱うcontrolを複数置かず、読む、共有する、反応するを各1つの明確なgroupへ分ける。tagは主要actionと同じ視覚強度にせず、運用telemetryは読者の判断に直接必要な場合だけ表示する。mobile CTAは動詞だけでなく遷移先を操作前に示す。

### LL-293: lane-aware detail は primary navigation の context まで伝播する
- **事象**: arXiv 記事詳細の breadcrumb、category link、関連記事は `/arxiv/` を指していたが、Portal には `pageKey="timeline"` を渡していたため mobile Home が active のままだった。
- **根本原因**: content 内の lane routing と app shell の navigation context を別々に実装し、detail page の lane 判定を Portal まで伝播していなかった。
- **対策**: arXiv detail は Portal へ `pageKey="arxiv"`、通常記事は `timeline` を渡す。desktop shortcut と mobile tabbar は arXiv だけを visual active にし、detail URL と一致しない親 linkへ `aria-current` を付けないことを E2E で固定した。
- **教訓**: lane-aware route は breadcrumb や戻り先だけで完了しない。primary navigation の visual context まで同じ lane 判定を共有し、ancestor highlight と exact `aria-current` を分離して検証する。

### LL-299: lane-aware detail は全ての補助導線を同じ destination へ揃える
- **事象**: arXiv detail の breadcrumb、hero、関連記事は `/arxiv/` を指していたが、右 rail の Category link だけ `/c/research` を指し、現在の論文を含まない一覧へ遷移していた。
- **根本原因**: 主要導線だけを `laneHref` / `laneName` へ移行し、同じ template 下部の補助 link を category metadata のまま残していた。
- **対策**: 右 rail も `laneHref`、`laneName`、`laneEmoji` を使い、arXiv detail の全補助導線から Research category link が消えることを E2E に固定した。
- **教訓**: route context を category から lane へ切り替えるときは breadcrumb、primary nav、hero、関連記事、rail、footer action を全量検索し、単一 destination helper へ揃える。

### LL-340: fixedなdisclosure contentはclosed状態をauthor CSSで明示する
- **事象**: Source disclosureのpanelは`<details>`を閉じても、fixed配置とauthorのdisplay指定により画面上へ残る経路があった。
- **根本原因**: native disclosureの閉状態だけへ非表示を委ね、子panelのauthor CSSがbrowser既定の非表示contractを上書きし得ることを検証していなかった。
- **対策**: `.source-disclosure:not([open]) > .source-disclosure-panel`を明示的に`display:none`へし、closed、open、close、reopen、Enter、Space、click、mobileの全状態を実ブラウザで検証した。
- **教訓**: native disclosureやpopoverの子をfixed配置する場合、APIや属性の状態だけでなく実描画を確認する。author displayを持つcontentは閉状態の非表示規則も同じcomponentで所有する。

### LL-378: mobile fixed controlはtabbarとの実hit-testingで検証する
- **事象**: `390x844`の記事詳細で`#ed-fab`は44x44pxを満たしていたが、下端がmobile tabbar開始位置と約1px重なり、中心点のhit targetがMenu tabになっていた。
- **根本原因**: touch targetの自身寸法だけを検証し、同じviewportにある高z-index fixed navigationとの矩形交差と`elementFromPoint()`を acceptance criteriaへ含めていなかった。
- **対策**: FABを既存mobile menu sheetと同じsafe-area対応offsetでtabbar上へ移し、z-indexを上げずnavigationを優先する。E2EでFAB寸法、tabbarとの8px以上の距離、中心点のhit targetを直接検証する。
- **教訓**: fixed controlは44px寸法とpage overflowだけでは操作可能性を証明できない。fixed header/footer/tabbarが同居する場合は、各矩形の非交差と実hit-testingを同じviewportで確認し、navigationより上へ重ねるのではなく安全距離を確保する。

### LL-398: 複合linkのaccessible nameを一部の子要素だけへ固定しない
- **事象**: LighthouseでTop 3のlinkとright railのranking linkが`label-content-name-mismatch`になった。Top 3はtitleだけを`aria-labelledby`へ指定し、同じlink内の可視summaryをaccessible nameから除外していた。right railは可視`#tag`やcategoryを含むrowへ別の`aria-label`を上書きしていた。
- **根本原因**: linkの名前を短く整えるため、可視contentの一部だけをaccessible nameとして指定した。視覚上は正しくても、visible labelがaccessible nameへ含まれず音声利用者の認識と一致しなかった。
- **対策**: 複合linkは`aria-labelledby`/`aria-label`を外し、可視title、summary、source、category、countから自然なaccessible nameを生成するようにした。単位だけをvisually-hidden textで補足し、Lighthouseの該当nodeを再監査する。
- **教訓**: cardやranking row全体が1つのlinkである場合、accessible nameを一部の見出しだけへ固定しない。可視contentを自然な名前へ含め、補足単位だけをhidden textで加える。label-in-nameはスクリーンショットや通常のrole確認では見逃すため、Lighthouse/axeのnode単位結果を完了gateに含める。

### LL-413: modal dialog の外に見せた操作面は backdrop 越しに再操作できない
- **事象**: 390x844 の mobile viewport で `#site-menu` を `showModal()` すると、下部 tabbar に見えている唯一の Menu button を再度押して閉じられなかった。dialog sheet 自体は tabbar の上で止まっていたが、button の中心を `document.elementFromPoint()` で調べると dialog/backdrop が返った。
- **根本原因**: modal `dialog` は top layer と viewport 全体の backdrop を生成し、dialog 外の tabbar を inert にする。通常の document stacking context にある button を z-index だけで上げても top layer/backdrop より前面には出せないため、見た目だけでは操作契約を回復できない。
- **対策**: mobile Menu の実 button を開いている dialog の child へ一時的に移し、元の grid cell は placeholder で保持する。placeholder の実測 rect を dialog 内の button に適用するため、元の 5 action tabbar geometry を保ったまま、top layer 内で同じ button を pointer/touch toggle として使える。close 時は DOM を復元し、Escape/backdrop の native close では opener へ focus を戻す。`matchMedia("(max-width: 720px)")` の change では responsive layout を待って dialog を閉じ、変更後に visible な trigger を選んで focus を戻す。E2E は center hit test、同一 button の toggle close、sheet/tabbar の境界、focus containment、Escape/backdrop と breakpoint transition の focus restoration、横 overflow を同時に確認する。
- **教訓**: native modal overlay と固定 navigation を共存させるとき、modal 外の visible control を「重なって見えるから操作できる」と見なさない。interactive control を top layer の owned subtree へ移すか、非 modal primitive の keyboard/inert contract を明示的に実装する。portal した control は responsive breakpoint をまたいで残さず、`elementFromPoint()` と実際の pointer click、viewport 変更後の focus を regression test に入れ、z-index の見た目だけで合格にしない。

### LL-426: 見た目で覆われたcontrolはTab・pointer・AXから自動的には消えない
- **事象**: 390x844と375x667で固定Searchの閉じるボタンがJA/EN言語切替と1,848平方CSS px重なり、言語ボタンの中心hit targetは閉じるボタンになった。一方、背面のJA/ENはvisible判定、Tab順、accessibility treeに残っていた。
- **根本原因**: 固定overlayをviewport端へ配置しながら、同じHeader内の既存controlとの矩形交差とhit-testingを検証していなかった。z-indexで見えなくなっても、背面controlのfocusabilityとaccessibility semanticsは変わらない。
- **対策**: 980px以下のSearchは実測したvisible Header下端から8px下へ配置し、375/390/720/721pxでSearch、閉じる、言語切替、全Header controlのDOMRect非交差、中心hit target、44px操作面、Tab/Shift+Tab、AX snapshot、言語切替、focus復帰、overflowをE2Eへ固定した。
- **教訓**: overlayの回帰検証はz-indexとスクリーンショットだけで終えない。covered controlが無いことをDOMRectと`elementFromPoint()`で確認し、覆う設計を採る場合はfocusable要素へ`aria-hidden`だけを付けず、`hidden`または`inert`を実際の操作状態と同期する。両controlを残す場合は双方が可視・操作可能であることをTab順とAX treeまで実測する。

### LL-433: mobile密度のための`display:none`はページ目的をaccessibility treeからも消す
- **事象**: 購読actionをmobileへ残すPageHeroで説明文を`display:none`にしたため、視覚Heroはcompactになった一方、screen reader利用者は同じページ目的を取得できなかった。actionへ付けた`data-mobile-priority`もCSS、script、testのconsumerがなくdead attributeだった。
- **根本原因**: 視覚密度の調整と支援技術向けの情報可用性を同じdisplay propertyへ委ね、Hero regionのaccessible descriptionを明示していなかった。実装用classで既にmobile優先actionを識別できるのに、同じ状態を未使用のdata属性へ重複していた。
- **対策**: PageHero descriptionを1要素のままHeroの`aria-describedby`へ関連付け、mobile優先Heroではvisually-hidden patternでlayoutから外しつつaccessibility treeへ残した。JA/ENのactive description、320/375/390/414pxとdesktopのHero高、44px action、横overflowをbrowser testで固定し、dead data属性を削除した。
- **教訓**: responsive密度のために意味のある本文を隠す場合、`display:none`を使う前に視覚だけを隠すべき情報かを判定する。landmarkの目的説明はDOMを複製せず単一要素をprogrammatic descriptionへ接続し、active language、visual geometry、accessibility treeを同じviewport contractで検証する。状態classが契約の単一情報源ならconsumerのないdata属性を残さない。

### LL-440: 表示modeの操作面は切替buttonだけでなく各panel内の導線まで検証する
- **事象**: arXivのCards/Compact切替buttonをmobileで45pxへ広げ、Cards panelの記事title linkも45pxへ揃えたが、Compact panelの`CompactRow` anchorは34pxのまま残った。E2EはCompactへ切り替えてpanel表示だけを確認したため、全Compact記事linkが44px未満でも通過した。
- **根本原因**: view switch controlとactive panel内のreader-facing navigationを別々の操作契約として棚卸しせず、既定Cards modeのtarget寸法をalternate Compact modeへ横展開していなかった。
- **対策**: `CompactRow`はmobile breakpointで45px以上のblock sizeを持たせる。E2Eは375px/390pxでCompactへ切り替え、filter後の全visible anchorについてDOMRect、非交差、横overflow、center hit ownershipを測り、実際に記事detailへ遷移して戻った後もCompact stateを保持し、Cardsへ再切替できることを固定する。
- **教訓**: tabs、segmented controls、Cards/List切替のtouch-target監査は切替buttonやdefault panelだけで完了にしない。全modeを実際にactivateし、各panel内の主要link/buttonの寸法、hit-testing、navigation、state復帰を同じviewportで検証する。

### LL-471: visually-hiddenな共有buttonの言語spanも表示言語と同じ階層で隠す
- **事象**: full E2Eのcold Archive mobileでdocument自体の横scrollは0でも、記事ごとの共有button内で隠したENタイトルの`span`が最大700px以上まで張り出し、全DOMRectの非交差検証に失敗した。さらにその修正後も、body直下の共有結果live regionが幅1px・左端-1pxとなった。
- **根本原因**: JA/ENを包含する親`span.visually-hidden`の子を言語別表示にしたが、親だけのclipは子自身の矩形を縮めない。また`visually-hidden` utilityの`margin:-1px`をbody直下で使うと、左端0の要素が-1pxに配置される。
- **対策**: JA/ENの各spanへ`visually-hidden`を付けて実矩形を拘束し、body直下の常設live regionは`left:1px`を明示して負のmarginを相殺する。`left:0`では位置に負marginが加わり-1pxのままなので補正にならない。Archiveの実cold targetでmobile非交差を再検証する。
- **教訓**: 多言語のvisually-hiddenはclipする親だけでなく各言語variant自身の矩形を測る。body直下へ置くaccessible-only nodeはutilityの負marginで境界外へ出ない位置に固定する。page-level`scrollWidth=innerWidth`だけでは子要素のclient rectがviewport内とは限らない。

### LL-474: clipboard失敗時のnative promptは視覚的な回復導線の代わりにならない
- **事象**: desktopとmobileのpersona監査で共有buttonを押すと、クリップボードの`NotAllowedError`を検出していても、案内は`1x1px`の視覚非表示live regionにしか現れなかった。browser promptに手動コピー文を渡したが、ブラウザ/自動化環境ではprompt自体が表示されず、利用者は何をコピーすべきか分からなかった。
- **根本原因**: 非同期の失敗通知を読み上げsurfaceへ置き、browser promptが必ず可視になると仮定した。正常時の共有シートとクリップボード成功しかE2Eで可視性を検証していなかった。共有componentのscoped CSSは数千の記事HTMLへ反復inliningされ、コストも増えていた。
- **対策**: clipboard失敗は`showModal()`でタイトルとURLを読み取り専用textareaへ表示し、textを選択済みにしてkeyboard/mobileで手動コピー可能にした。Chromiumの初回実測ではdialog末尾の閉じるbuttonからTabを押すと`<body>`へfocusが落ちたため、textareaと閉じるbutton間をTab/Shift+Tabで明示wrapする。閉じる/Escapeは元のbuttonへfocusを戻し、JA/ENのname/description、viewport安全域、スクリーンリーダーと可視contentをE2Eで検証する。共有controlとdialogのCSSは共通`portal.css`へ移し、数千ページへstyleを複製しない。
- **教訓**: ネイティブ共有、clipboard、手動コピーの3段階は実browserで**視覚面とaccessible面の両方**を検証する。`role=status`が存在しても視覚利用者へ回復方法が伝わるとは限らず、native modalでもブラウザ実装によって末尾Tabでfocusがbodyに落ちることがある。大量SSGで共通componentのstyleを増やすとroute数分複製されるため、全ページ共通の操作styleはbundle共通CSSへ置く。

### LL-487: 固定の「ページ上部へ」は読書中の実文字に重なる場合がある
- **事象**: 記事の固定FABはmobile tabbarとの最終距離を8px以上にしても、スクロール時に実テキストのRangeへ重なった。元のPreviewと幅変更後の双方で390pxの本文が最大391 CSS px²、948pxの関連記事が最大454px²、1181/1280pxの右レールが最大1064px²、1440/1680pxの右レールが最大834px²遮蔽された。1784px以上の余白に出る幅だけは重なりが無かった。
- **根本原因**: `position:fixed`でviewport右端へ置いた44pxボタンの下を本文やstickyレールが流れるため、画面全体の横overflow0、ボタン自身の44px、tabbarとの安全距離、中心hit-testのいずれも文字の可視性を保証しなかった。mobileで入口の8px transformだけを止めても、本文との遮蔽は残った。1180px以下だけをin-flowへ移しても、1181–1680pxの右レールで同じ問題が続く。
- **対策**: 初版は文字・画像・操作面を実矩形で照合して交差中だけ隠したが、読書中にほぼ見えないことを利用者が拒否した。最終判断はLL-491の常時表示を優先し、↑の丸い52pxボタンを画面右下の一定座標に固定する。本文やレールとの重なりは了承済みとし、mobile tabbarとfooterには固定の間隔を取り、メニュー等のモーダル中だけ操作を外す。JavaScriptが無い時は同じanchorが記事末尾に残り、2個目のボタンは出さない。
- **教訓**: fixedな補助操作はスクロール中に文字へ重なり得る。非交差を絶対条件にすると狭い画面やsticky railのある画面では操作自体が消えるため、利用者が重なりを許容して常時表示を優先した場合は、実際の操作可用性、tabbar/footerとの間隔、focusとpointerを受入条件へ切り替える。

### LL-489: FABのhover tooltipはボタンと別の表示矩形を持つ
- **事象**: ↑ボタン自体は実文字と非交差なのに、当初左へ固定表示したhover labelは948/1181/1280/1440pxの読書中に本文文字へ重なった。
- **根本原因**: ボタンの52px円だけを安全判定に使い、focus/hover時に別の幅で広がるlabelを同じ遮蔽判定に含めていなかった。
- **対策**: 初版はtooltipまで本文と非交差になる場合だけボタンを表示したが、常時表示が優先になったため、説明は上方の一定位置でJA/ENを表示し、viewport内とtabbar/footerとの間隔を確保する。tooltipは`pointer-events:none`で円の外側のclickを奪わず、hover/focusで文が読めることを検証する。本文・レール文字との交差は利用者が明示許容した。
- **教訓**: fixed controlの可視状態には本体と追加説明の別々の矩形がある。本文との非交差を満たすために操作を消すかどうかは利用者の優先順位で決め、常時表示の場合もtooltipの言語、可視性、viewport内配置、pointer非干渉を別々に検証する。

### LL-490: 固定FABの座標と可視性は別の受入条件である
- **事象**: 記事の↑ボタンは内容との交差を避ける候補探索で、390pxでは下端offsetが69/133/261px、1280pxでは記事側余白と画面端をスクロール位置ごとに行き来した。利用者には読書中にボタンが飛び回って見えた。
- **根本原因**: ボタンとtooltipの非交差だけを成功条件とし、同一viewportでの固定座標という操作の予測可能性を検証していなかった。1181–1440pxの右レールでは画面右下が9/9標本で塞がるため、到達性を求めて移動するほど位置の揺れが増えた。
- **対策**: 画面右下に1つのanchorを定め、モバイルtabbarの高さとsafe area、desktop footerの高さを使いscrollと無関係なoffsetにする。衝突時に隠す案は最終的に利用者から「最下部に行かないと表示されない」と再指摘されたため撤回した（LL-491）。位置の固定と本文上でも操作できることを両方E2Eで守る。
- **教訓**: 可用性を最大化する位置探索は空間的な一貫性と対立し、同座標のまま隠す方法も操作の可用性と対立する。固定座標と常時可視は別々に合否判定し、どちらか片方が正しいだけで完成とみなさない。

### LL-491: 読書中の固定操作は本人が重なりを許容したら「常時可視」を優先する
- **事象**: 画面右下に固定した↑を、本文や右railの実文字とtooltipが交差する間だけ隠すPreviewでは、390pxは最下部付近、1181–1440pxはsticky railのためほぼ全scroll位置で見えなかった。利用者は「最下部に行かないと表示されないので、オーバーレイされてもいいので常時表示して欲しいです」と優先順位を変更した。
- **根本原因**: 見た目の非交差を補助操作の利用可能性より優先し、「右下の座標を固定」「読書中いつでも押せる」を独立の受入条件にしていなかった。安全な位置が無い中間幅では衝突検知が機能するほどFABの意味を失った。
- **対策**: 本文・対話・rail・画像を読書中に走査して隠す処理を撤去し、52pxの丸いlinkを全scroll位置で同じ画面右下へ表示する。位置はmobile tabbarの実高とdesktop footerの実高に固定の余白を足して決め、重なりを許容した本文文字のために読書幅は削らない。modal中のkeyboard/inertだけは保ち、hover/focusのJA/EN tooltipは円外のpointerを取らない。全幅・top/mid/endで座標、可視性、hit、focus、tabbar/footer間隔、同記事上部への遷移、no-JSをE2Eと実ブラウザで固定する。
- **残余トレードオフ**: local built previewの1280x900では、実right-rail記事linkの矩形`x=1055..1253`とFAB`x=1204..1256`が右端49pxで重なる。この49px内のhitはFABだが、残り149pxはJA/ENとも可視・クリック可能で、FABのhover/focus tooltipを表示しても操作できた。同じ実linkへTabで到達しEnterでHTTP 200の記事へ遷移することも確認した。これは「円内だけpointerを取る」優先の下で残る限定的な遮りであり、rail link全面をクリック可能と誤って報告しない。検証用fixtureはこの198px link/49px重なり/149px残余を再現し、44px以上の操作帯とtooltip表示中のpointer・Tab/Enterを守る。
- **教訓**: collision-freeとalways-availableは狭いviewportでは両立しないことがある。本人が実際の遮蔽を知った上で可用性を選んだ場合、旧い非交差assertionを残して機能を隠さず、意図したオーバーレイと他の主要操作面の安全を分けて測る。

### LL-507: `preventScroll`付きのfocusは、ページの拡大中に入力欄を画面の外へ残す
- **事象**: 検索を開いた時に読んでいた位置が動かないよう、入力欄のfocusを`{ preventScroll: true }`へ変えた。ピンチで拡大した画面で検索を開くと、入力欄が見えている範囲の外に残った。merge前のreviewで見つけた。
- **根本原因**: 検索欄は画面内に固定表示されるので、スクロールは要らないと考えた。拡大中に見えているのは画面の一部 (visual viewport) だけで、`preventScroll`は、その範囲を入力欄へ動かすブラウザの処理まで止める。viewportの幅だけを変えるE2Eでは、拡大した状態にならない。
- **対策**: `window.visualViewport.scale`が1以下の時だけ`preventScroll`を使う。smoke E2EでCDPの`Emulation.setPageScaleFactor`を使って2倍に拡大し、入力欄が見えている範囲に入ることを確かめる。
- **教訓**: 固定表示の要素も、拡大中は見えている範囲の外にあり得る。focusに伴うスクロールを止める変更は、拡大した状態でも確かめる。
