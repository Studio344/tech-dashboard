/* Proposal only: rebuilds the opening of a real article page in a same-origin frame. */
(function () {
  // Shared pictures that are the article's title set as a picture.
  const TITLE_CARD = /^(qiita-user-contents\.imgix\.net|opengraph\.githubassets\.com)$/i;
  function isTitleCard(src) {
    const u = new URL(src);
    return TITLE_CARD.test(u.hostname) || (u.hostname === "res.cloudinary.com" && u.pathname.startsWith("/zenn/")) || u.hostname === "static.zenn.studio";
  }
  window.applyHero = function (doc, v, id) {
    const hero = doc.getElementById("ed-hero");
    const panel = hero.querySelector(".hd-ahead");
    const img = hero.querySelector(".ed-hero-img");
    const kind = !img ? "none" : isTitleCard(img.src) ? "titlecard" : "photo";
    if (v === "now") return kind;
    doc.documentElement.dataset.try = v;
    const css = doc.createElement("link");
    css.rel = "stylesheet"; css.href = "/hero-try/try.css";
    doc.head.append(css);
    const pill = hero.querySelector(".ed-cat-pill").getAttribute("href");
    const category = pill.startsWith("/arxiv") ? "research" : pill.replace(/^\/c\//, "").replace(/\/$/, "");
    const color = getComputedStyle(hero).getPropertyValue("--c").trim();
    const hi = panel.classList.contains("hd-hi");
    let figure = hero.querySelector(".hd-ahero-figure");
    const art = v === "c" || kind !== "photo";
    if (!figure) { figure = doc.createElement("figure"); figure.className = "hd-ahero-figure"; hero.prepend(figure); }
    hero.dataset.picture = art ? "art" : "photo";
    if (art) figure.innerHTML = window.heroArt(category, color, id, hi);
    else figure.querySelectorAll(".hd-fallback").forEach((n) => n.remove());
    const main = doc.querySelector(".entry-detail");
    const head = main.querySelector(".ed-head"), sum = main.querySelector(".ed-tldr");
    const toc = main.querySelector(".entry-toc-inline");
    if (v === "a") { const t = doc.createElement("div"); t.className = "try-intro"; t.append(head); if (sum) t.append(sum); panel.append(t); }
    // Contents, folded, go after the opening paragraphs, before the first section.
    const prose = main.querySelector(".ed-body-prose.i18n-ja");
    const first = prose && prose.querySelector("h2");
    if (toc && first && first.previousElementSibling) prose.insertBefore(toc, first);
    return kind;
  };
})();
