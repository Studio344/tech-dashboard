/**
 * hero-art.ts: the drawing at the top of an article that has no picture of its
 * own to show large: none at all, or a card with the article's title set as a
 * picture (hybrid-design.ts heroPhotoSrc). One flat drawing per category, in
 * the category colour. It is the same on every build (the small differences
 * between articles come from the entry id) and holds no outside picture, font
 * or logo. The page labels it as an illustration, so nothing in it may pass for
 * a figure from the source: no charts, no numbers, no product marks.
 *
 * Imports no data artifact so unit tests can exercise it directly.
 */

interface Palette {
  bg: string;
  main: string;
  mid: string;
  cream: string;
}

type Random = () => number;
type Drawing = (k: Palette, r: Random) => string;

/** Xorshift seeded with the FNV-1a hash of the entry id: 0 <= value < 1. */
function seeded(id: string): Random {
  let h = 2166136261;
  for (const ch of id) {
    h ^= ch.codePointAt(0) ?? 0;
    h = Math.imul(h, 16777619);
  }
  // Xorshift never leaves 0, so an id that hashes to 0 takes the offset basis.
  if (h === 0) h = 2166136261;
  return () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    return (h >>> 0) / 4294967296;
  };
}

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

/** `t` of colour `a` over colour `b`, both #rrggbb. */
function mix(a: string, b: string, t: number): string {
  const channel = (color: string, at: number) => Number.parseInt(color.slice(at, at + 2), 16);
  return `#${[1, 3, 5]
    .map((at) => Math.round(channel(a, at) * t + channel(b, at) * (1 - t)).toString(16).padStart(2, "0"))
    .join("")}`;
}

const n = (value: number): number => Math.round(value * 10) / 10;
const R = (x: number, y: number, w: number, h: number, f: string, r = 0, o = ""): string =>
  `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${r}" fill="${f}"${o && ` ${o}`}/>`;
const C = (x: number, y: number, r: number, f: string, o = ""): string =>
  `<circle cx="${n(x)}" cy="${n(y)}" r="${r}" fill="${f}"${o && ` ${o}`}/>`;
const P = (d: string, s: string, w: number): string =>
  `<path d="${d.replace(/-?\d+\.\d+/g, (value) => String(n(Number(value))))}" fill="none" stroke="${s}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;

const DRAWINGS: Readonly<Record<string, Drawing>> = {
  // A model on your own machine: a die with its grid of weights.
  "local-llm"(k, r) {
    let s = "";
    for (let i = 0; i < 9; i++) {
      const a = 128 + i * 47;
      s += R(a + 218, 20, 20, 590, k.mid, 6) + R(300, a - 43, 600, 20, k.mid, 6);
    }
    s += R(360, 75, 480, 480, k.main, 28) + R(392, 107, 416, 416, k.bg, 14);
    const row = Math.floor(r() * 7);
    for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
      s += C(432 + x * 56, 147 + y * 56, 15, y === row ? k.cream : k.main);
    }
    return s;
  },
  // Two halves of one connector about to meet.
  mcp(k, r) {
    const d = 20 + r() * 40, y = 315;
    return P(`M-40 ${y + 190} C160 ${y + 190} 120 ${y} 300 ${y}`, k.mid, 44)
      + P(`M1240 ${y - 190} C1040 ${y - 190} 1080 ${y} 900 ${y}`, k.mid, 44)
      + R(270, y - 120, 250 - d, 240, k.main, 36) + R(520 - d, y - 74, 84, 34, k.cream, 6) + R(520 - d, y + 40, 84, 34, k.cream, 6)
      + R(680, y - 120, 250, 240, k.main, 36) + R(680, y - 78, 96, 42, k.bg, 6) + R(680, y + 36, 96, 42, k.bg, 6);
  },
  // A terminal session with a waiting cursor.
  claude(k, r) {
    let s = R(330, 60, 660, 430, k.mid, 24) + R(210, 130, 660, 430, k.main, 24) + R(230, 182, 620, 358, k.bg, 12);
    s += C(246, 156, 9, k.bg) + C(276, 156, 9, k.bg) + C(306, 156, 9, k.bg);
    s += P("M276 236 l44 38 l-44 38", k.cream, 18);
    s += R(350, 256, 200 + r() * 220, 34, k.main, 8);
    for (let i = 0; i < 3; i++) s += R(350, 336 + i * 46, 120 + r() * 320, 20, k.mid, 8);
    return s + R(276, 478, 30, 44, k.cream, 3);
  },
  // Braces holding indented lines.
  codex(k, r) {
    let s = P("M400 90 C300 90 360 290 260 315 C360 340 300 540 400 540", k.main, 46)
      + P("M800 90 C900 90 840 290 940 315 C840 340 900 540 800 540", k.main, 46);
    const ind = [0, 50, 100, 100, 50, 0];
    ind.forEach((d, i) => { s += R(430 + d, 130 + i * 66, 110 + r() * (230 - d), 32, i === 2 ? k.cream : k.mid, 10); });
    return s;
  },
  // Branches that leave and come back.
  copilot(k, r) {
    const a = 380 + r() * 80, b = 760 + r() * 60;
    let s = P("M-20 440 H1220", k.main, 34)
      + P(`M${a - 160} 440 C${a - 60} 440 ${a - 90} 190 ${a + 30} 190 H${b - 60} C${b + 60} 190 ${b + 30} 440 ${b + 140} 440`, k.mid, 34);
    [a - 160, b + 140].forEach((x) => { s += C(x, 440, 48, k.main) + C(x, 440, 22, k.bg); });
    return s + C(a + 60, 190, 48, k.cream) + C(a + 60, 190, 22, k.bg) + C(b - 70, 190, 48, k.mid) + C(b - 70, 190, 22, k.bg);
  },
  // Several kinds of input overlapping in one place.
  gemini(k, r) {
    const t = r() * 40;
    return C(450, 250 + t, 200, k.mid) + C(750, 250 - t / 2, 200, k.main, 'fill-opacity=".92"') + C(600, 420, 190, k.main, 'fill-opacity=".55"')
      + C(600, 305, 66, k.cream) + R(160, 90, 90, 90, k.main, 12) + R(960, 440, 110, 26, k.cream, 8) + R(960, 486, 70, 26, k.mid, 8);
  },
  // A selection and the caret that made it.
  cursor(k, r) {
    let s = "";
    for (let i = 0; i < 7; i++) {
      const w = 260 + r() * 420;
      s += R(220, 62 + i * 76, w, 46, i === 3 ? k.main : k.mid, 8);
      if (i === 3) s += R(220 + w + 18, 62 + i * 76 - 34, 18, 114, k.cream, 4);
    }
    return s;
  },
  // Panes: files, editor, output.
  vscode(k, r) {
    let s = R(200, 70, 800, 490, k.main, 24) + R(222, 92, 190, 446, k.bg, 10) + R(432, 92, 546, 286, k.bg, 10) + R(432, 398, 546, 140, k.mid, 10);
    for (let i = 0; i < 6; i++) s += R(246, 122 + i * 52, 60 + r() * 80, 20, i === 1 ? k.cream : k.mid, 6);
    for (let i = 0; i < 4; i++) s += R(462 + (i % 3) * 34, 126 + i * 58, 120 + r() * 260, 24, i === 2 ? k.cream : k.main, 6);
    return s;
  },
  // A thread passed through the work, loop by loop.
  cline(k, r) {
    let d = "M-20 430";
    for (let i = 0; i < 4; i++) {
      const x = 130 + i * 270, h = 300 + r() * 120;
      d += ` C${x + 80} 430 ${x + 250} ${430 - h} ${x + 130} ${430 - h} C${x + 10} ${430 - h} ${x + 130} 430 ${x + 270} 430`;
    }
    return R(0, 430, 1200, 200, k.mid) + P(d, k.main, 32) + [260, 530, 800, 1070].map((x) => C(x, 520, 15, k.cream)).join("");
  },
  // Frames left open on one side.
  opencode(k, r) {
    let s = "";
    [290, 205, 120].forEach((q, i) => {
      const g = 60 + r() * 60, f = [k.mid, k.main, k.cream][i] ?? k.main;
      s += P(`M${600 + q} ${315 - g / 2} V${315 - q * 0.86} H${600 - q} V${315 + q * 0.86} H${600 + q} V${315 + g / 2}`, f, 34);
    });
    return s + C(600, 315, 34, k.main);
  },
  // One coordinator, several workers, their results coming back.
  "agent-fw"(k, r) {
    const top = 110 + (r() - 0.5) * 24, middle = 315 + (r() - 0.5) * 24, bottom = 520 + (r() - 0.5) * 24;
    const ys = [top, middle, bottom];
    let s = "";
    ys.forEach((y) => { s += P(`M380 315 C520 315 500 ${y} 620 ${y} H760`, k.mid, 22); });
    s += P(`M860 ${top} H960 C1040 ${top} 1000 315 1080 315`, k.mid, 22) + P(`M860 ${middle} H1080`, k.mid, 22) + P(`M860 ${bottom} H960 C1040 ${bottom} 1000 315 1080 315`, k.mid, 22);
    s += R(180, 205, 220, 220, k.main, 40) + C(290, 315, 48, k.bg);
    const on = Math.floor(r() * 3);
    ys.forEach((y, i) => { s += R(680, y - 70, 200, 140, i === on ? k.cream : k.main, 26) + R(714, y - 12, 90, 24, k.bg, 8); });
    return s + C(1080, 315, 40, k.main);
  },
  // Papers under a lens. No chart: a drawn result could pass for the paper's own.
  research(k, r) {
    let s = R(350, 40, 480, 640, k.mid, 14, 'transform="rotate(6 590 360)"') + R(290, 60, 500, 640, k.main, 14);
    s += R(340, 112, 260, 30, k.bg, 6);
    for (let i = 0; i < 13; i++) s += R(340, 172 + i * 32, 290 + r() * 110, 14, k.bg, 6, 'fill-opacity=".5"');
    return s + P("M868 470 L960 562", k.cream, 40) + C(770, 372, 142, k.cream) + C(770, 372, 112, k.bg)
      + R(700, 330, 140, 18, k.main, 6) + R(700, 364, 110, 18, k.main, 6) + R(700, 398, 128, 18, k.main, 6);
  },
  // The front page, and the world it reports on.
  "tech-news"(k, r) {
    let s = R(230, 50, 620, 620, k.mid, 10, 'transform="rotate(-4 540 360)"') + R(270, 70, 620, 620, k.main, 10);
    s += R(310, 112, 540, 62, k.bg, 4) + R(310, 202, 250, 220, k.bg, 4);
    for (let i = 0; i < 8; i++) s += R(590, 202 + i * 29, 180 + r() * 80, 15, k.bg, 4, 'fill-opacity=".55"');
    for (let i = 0; i < 6; i++) s += R(310, 452 + i * 29, 480 + r() * 60, 15, k.bg, 4, 'fill-opacity=".55"');
    return s + C(435, 312, 72, k.main) + C(880, 470, 130, k.bg) + C(880, 470, 112, k.cream)
      + P("M772 470 H988 M792 414 H968 M792 526 H968", k.bg, 10) + P("M880 360 C806 420 806 520 880 580 C954 520 954 420 880 360 M880 360 V580", k.bg, 10);
  },
};

/** Categories with a drawing of their own; the others share the neutral one. */
export const HERO_ART_CATEGORIES: readonly string[] = Object.keys(DRAWINGS);

/** Overlapping shapes: says nothing about a topic, so it fits any. */
const NEUTRAL_DRAWING = "gemini";

/** The drawing as an SVG string for a 1200 x 630 box that may be cropped on any side. */
export function heroArt(category: string, color: string, entryId: string): string {
  if (!HEX_COLOR_RE.test(color)) throw new Error(`heroArt: expected a #rrggbb colour, got "${color}"`);
  const ground = "#1c1a17";
  const palette: Palette = {
    bg: mix(color, ground, 0.26),
    main: color,
    mid: mix(color, ground, 0.52),
    cream: "#fff6e6",
  };
  const draw = (Object.hasOwn(DRAWINGS, category) ? DRAWINGS[category] : undefined) ?? DRAWINGS[NEUTRAL_DRAWING]!;
  // The ground runs past the box, so a crop never shows an edge.
  return `<svg viewBox="0 0 1200 630" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">`
    + `<rect x="-1200" y="-630" width="3600" height="1890" fill="${palette.bg}"/>${draw(palette, seeded(entryId))}</svg>`;
}
