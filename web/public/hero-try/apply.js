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
    // b1, b2, b3: the labels' colour. A trailing "s": the low version on a wide screen.
    const tone = /^b([123])(s?)$/.exec(v);
    if (tone) v = "b";
    doc.documentElement.dataset.try = v;
    if (tone) doc.documentElement.dataset.tone = tone[1];
    const low = tone && tone[2] && doc.defaultView.innerWidth > 820;
    if (low) doc.documentElement.dataset.low = "";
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
    const drawArt = () => { hero.dataset.picture = "art"; figure.innerHTML = window.heroArt(category, color, id, hi) + `<figcaption>${doc.documentElement.lang === "en" ? "Illustration" : "イメージ図"}</figcaption>`; };
    if (art) drawArt();
    else {
      figure.querySelectorAll(".hd-fallback").forEach((n) => n.remove());
      // A picture that does not load gives way to the drawing, in the same box.
      if (img.complete && img.naturalWidth === 0) drawArt(); else img.addEventListener("error", drawArt);
    }
    const main = doc.querySelector(".entry-detail");
    const head = main.querySelector(".ed-head"), sum = main.querySelector(".ed-tldr");
    const toc = main.querySelector(".entry-toc-inline");
    if (v === "a" || low) { const t = doc.createElement("div"); t.className = "try-intro"; t.append(head); if (sum) t.append(sum); panel.append(t); }
    // Importance stays with the labels; reading time and the folded contents share
    // the summary's label row instead of taking a line and a box of their own.
    const read = head.querySelector(".ed-read");
    const label = sum && sum.querySelector(".ed-tldr-label");
    if (read && label) label.append(read);
    if (toc && label) label.append(toc);
    return kind;
  };
})();
