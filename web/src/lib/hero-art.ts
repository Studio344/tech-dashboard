/**
 * hero-art.ts: the drawing of every article, in its opening, on its cards and
 * on its shared links (site owner, 2027-01-02:
 * "our own drawings for all of them", because no source has been found to allow
 * its shared picture to be cropped and shown large). Flat shapes written for
 * this site: no outside picture, font, logo or product mark, and nothing that
 * could pass for a figure from the source (no charts, no numbers). The page
 * labels it as an illustration.
 *
 * A category has four to nine motifs, more where more articles come in. The
 * entry id picks the motif, the colouring, the side it faces, its size and its
 * place, so the articles of one category do not look alike and an article looks
 * the same on every visit. `spreadMotifs` then moves a motif on where the
 * articles before it have it already. Changing the order or number of motifs
 * reshuffles them.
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
/** Draws around the middle of a 1200 x 630 box. */
type Drawing = (k: Palette, r: Random) => string;
/** `false` beside a drawing that reads in one direction, so it is never mirrored. */
type Motif = Drawing | readonly [Drawing, false];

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
const GROUND = "#1c1a17";
const CREAM = "#fff6e6";

const channels = (color: string): number[] =>
  [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));
const hex = (values: readonly number[]): string =>
  `#${values.map((value) => Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, "0")).join("")}`;

/** `t` of colour `a` over colour `b`, both #rrggbb. */
function mix(a: string, b: string, t: number): string {
  const under = channels(b);
  return hex(channels(a).map((value, index) => value * t + (under[index] ?? 0) * (1 - t)));
}

/** The colour turned on the colour wheel (the hue-rotate matrix of CSS filters). */
function turnHue(color: string, degrees: number): string {
  const [r = 0, g = 0, b = 0] = channels(color);
  const c = Math.cos((degrees * Math.PI) / 180);
  const s = Math.sin((degrees * Math.PI) / 180);
  return hex([
    r * (0.213 + c * 0.787 - s * 0.213) + g * (0.715 - c * 0.715 - s * 0.715) + b * (0.072 - c * 0.072 + s * 0.928),
    r * (0.213 - c * 0.213 + s * 0.143) + g * (0.715 + c * 0.285 + s * 0.14) + b * (0.072 - c * 0.072 - s * 0.283),
    r * (0.213 - c * 0.213 - s * 0.787) + g * (0.715 - c * 0.715 + s * 0.715) + b * (0.072 + c * 0.928 + s * 0.072),
  ]);
}

/**
 * Four colourings of one lane colour. The ground and the quiet shapes also turn
 * a little on the colour wheel; the main shapes keep the lane's own colour.
 */
const COLOURINGS: readonly ((color: string, turned: string) => Palette)[] = [
  (color, turned) => ({ bg: mix(turned, GROUND, 0.26), main: color, mid: mix(turned, GROUND, 0.54), cream: CREAM }),
  (color, turned) => ({ bg: mix(turned, GROUND, 0.12), main: color, mid: mix(turned, GROUND, 0.4), cream: CREAM }),
  (color, turned) => ({ bg: mix(turned, GROUND, 0.46), main: mix(color, "#ffffff", 0.6), mid: mix(turned, GROUND, 0.78), cream: CREAM }),
  (color, turned) => ({ bg: mix(turned, GROUND, 0.8), main: mix(color, GROUND, 0.1), mid: mix(turned, GROUND, 0.5), cream: CREAM }),
];

/** Degrees the ground turns from the lane colour: with the colourings, 12 grounds. */
const HUE_TURNS: readonly number[] = [-16, 0, 16];

const n = (value: number): number => Math.round(value * 10) / 10;
const path = (d: string): string => d.replace(/-?\d+\.\d+/g, (value) => String(n(Number(value))));
/** Rectangle, circle, line and filled outline. */
const R = (x: number, y: number, w: number, h: number, f: string, r = 0, o = ""): string =>
  `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${r}" fill="${f}"${o && ` ${o}`}/>`;
const C = (x: number, y: number, r: number, f: string, o = ""): string =>
  `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="${f}"${o && ` ${o}`}/>`;
const P = (d: string, s: string, w: number): string =>
  `<path d="${path(d)}" fill="none" stroke="${s}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const F = (d: string, f: string): string => `<path d="${path(d)}" fill="${f}"/>`;
/** `count` drawings in a row. */
const each = (count: number, draw: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => draw(index)).join("");

/** The first motif of each category. */
const FIRST: Readonly<Record<string, Motif>> = {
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
  claude: [(k, r) => {
    let s = R(330, 60, 660, 430, k.mid, 24) + R(210, 130, 660, 430, k.main, 24) + R(230, 182, 620, 358, k.bg, 12);
    s += C(246, 156, 9, k.bg) + C(276, 156, 9, k.bg) + C(306, 156, 9, k.bg);
    s += P("M276 236 l44 38 l-44 38", k.cream, 18);
    s += R(350, 256, 200 + r() * 220, 34, k.main, 8);
    for (let i = 0; i < 3; i++) s += R(350, 336 + i * 46, 120 + r() * 320, 20, k.mid, 8);
    return s + R(276, 478, 30, 44, k.cream, 3);
  }, false],
  // Braces holding indented lines.
  codex: [(k, r) => {
    let s = P("M400 90 C300 90 360 290 260 315 C360 340 300 540 400 540", k.main, 46)
      + P("M800 90 C900 90 840 290 940 315 C840 340 900 540 800 540", k.main, 46);
    const ind = [0, 50, 100, 100, 50, 0];
    ind.forEach((d, i) => { s += R(430 + d, 130 + i * 66, 110 + r() * (230 - d), 32, i === 2 ? k.cream : k.mid, 10); });
    return s;
  }, false],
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
  cursor: [(k, r) => {
    let s = "";
    for (let i = 0; i < 7; i++) {
      const w = 260 + r() * 420;
      s += R(220, 62 + i * 76, w, 46, i === 3 ? k.main : k.mid, 8);
      if (i === 3) s += R(220 + w + 18, 62 + i * 76 - 34, 18, 114, k.cream, 4);
    }
    return s;
  }, false],
  // Panes: files, editor, output.
  vscode: [(k, r) => {
    let s = R(200, 70, 800, 490, k.main, 24) + R(222, 92, 190, 446, k.bg, 10) + R(432, 92, 546, 286, k.bg, 10) + R(432, 398, 546, 140, k.mid, 10);
    for (let i = 0; i < 6; i++) s += R(246, 122 + i * 52, 60 + r() * 80, 20, i === 1 ? k.cream : k.mid, 6);
    for (let i = 0; i < 4; i++) s += R(462 + (i % 3) * 34, 126 + i * 58, 120 + r() * 260, 24, i === 2 ? k.cream : k.main, 6);
    return s;
  }, false],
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
  research: [(k, r) => {
    let s = R(350, 40, 480, 640, k.mid, 14, 'transform="rotate(6 590 360)"') + R(290, 60, 500, 640, k.main, 14);
    s += R(340, 112, 260, 30, k.bg, 6);
    for (let i = 0; i < 13; i++) s += R(340, 172 + i * 32, 290 + r() * 110, 14, k.bg, 6, 'fill-opacity=".5"');
    return s + P("M868 470 L960 562", k.cream, 40) + C(770, 372, 142, k.cream) + C(770, 372, 112, k.bg)
      + R(700, 330, 140, 18, k.main, 6) + R(700, 364, 110, 18, k.main, 6) + R(700, 398, 128, 18, k.main, 6);
  }, false],
  // The front page, and the world it reports on.
  "tech-news": [(k, r) => {
    let s = R(230, 50, 620, 620, k.mid, 10, 'transform="rotate(-4 540 360)"') + R(270, 70, 620, 620, k.main, 10);
    s += R(310, 112, 540, 62, k.bg, 4) + R(310, 202, 250, 220, k.bg, 4);
    for (let i = 0; i < 8; i++) s += R(590, 202 + i * 29, 180 + r() * 80, 15, k.bg, 4, 'fill-opacity=".55"');
    for (let i = 0; i < 6; i++) s += R(310, 452 + i * 29, 480 + r() * 60, 15, k.bg, 4, 'fill-opacity=".55"');
    return s + C(435, 312, 72, k.main) + C(880, 470, 130, k.bg) + C(880, 470, 112, k.cream)
      + P("M772 470 H988 M792 414 H968 M792 526 H968", k.bg, 10) + P("M880 360 C806 420 806 520 880 580 C954 520 954 420 880 360 M880 360 V580", k.bg, 10);
  }, false],
};

/** The further motifs of each category; the first one is in FIRST. */
const MORE: Readonly<Record<string, readonly Motif[]>> = {
  "local-llm": [
    // The machine under the desk: two fans and a drive slot.
    (k, r) => {
      const fan = (y: number) => C(520, y, 104, k.bg) + each(6, (i) => {
        const a = (i * Math.PI) / 3 + r() * 0.3;
        return P(`M520 ${y} L${520 + Math.cos(a) * 78} ${y + Math.sin(a) * 78}`, k.main, 26);
      }) + C(520, y, 26, k.cream);
      return R(350, 40, 500, 560, k.mid, 30) + R(350, 40, 340, 560, k.main, 30) + fan(180) + fan(430)
        + R(730, 90, 80, 22, k.cream, 8) + each(5, (i) => R(730, 150 + i * 44, 80, 16, k.bg, 6));
    },
    // Memory modules side by side.
    (k, r) => {
      const on = Math.floor(r() * 4);
      return each(4, (i) => {
        const x = 270 + i * 175, y = 90 + (i % 2) * 40;
        return R(x, y, 130, 420, i === on ? k.main : k.mid, 14)
          + each(4, (j) => R(x + 26, y + 34 + j * 88, 78, 62, i === on ? k.cream : k.main, 8))
          + each(5, (j) => R(x + 12 + j * 23, y + 420, 14, 34, k.main, 2));
      });
    },
    // A large model pressed into thinner and thinner layers.
    (k, r) => {
      let y = 70;
      return each(6, (i) => {
        const h = 128 - i * 20, w = 620 - i * 14 - r() * 40;
        const layer = R(600 - w / 2, y, w, h, i % 2 ? k.mid : i === 4 ? k.cream : k.main, 16);
        y += h + 16;
        return layer;
      });
    },
    // A house with the work going on inside.
    (k, r) => F("M600 50 L960 330 H240 Z", k.main) + R(310, 320, 580, 260, k.mid, 10)
      + each(3, (i) => R(360 + i * 170, 380, 130, 130, i === Math.floor(r() * 3) ? k.cream : k.bg, 10))
      + C(600, 226, 46, k.bg),
  ],
  mcp: [
    // One hub, cables to every side.
    (k, r) => {
      const ends = [[240, 120], [960, 130], [225, 480], [975, 470]] as const;
      const on = Math.floor(r() * 4);
      return ends.map(([x, y]) => P(`M600 300 C${(600 + x) / 2} 300 ${(600 + x) / 2} ${y} ${x} ${y}`, k.mid, 30)).join("")
        + R(460, 170, 280, 260, k.main, 36) + each(6, (i) => R(504 + (i % 3) * 72, 222 + Math.floor(i / 3) * 90, 46, 60, k.bg, 8))
        + ends.map(([x, y], i) => R(x - 66, y - 50, 132, 100, i === on ? k.cream : k.main, 20)).join("");
    },
    // Differently shaped pegs over the holes that take them.
    (k, r) => {
      const lift = 30 + r() * 60;
      return R(210, 330, 780, 190, k.main, 28) + R(290, 380, 110, 90, k.bg, 8) + C(600, 425, 55, k.bg) + F("M800 470 L865 375 L930 470 Z", k.bg)
        + R(290, 190 - lift, 110, 120, k.cream, 8) + C(600, 230 - lift / 2, 55, k.mid) + F(`M800 ${290 - lift} L865 ${195 - lift} L930 ${290 - lift} Z`, k.mid);
    },
    // A patch panel with a few cords in place.
    (k, r) => {
      const dot = (i: number) => [330 + (i % 6) * 108, 110 + Math.floor(i / 6) * 120] as const;
      const from = Math.floor(r() * 5), to = 18 + Math.floor(r() * 5);
      const cord = (a: number, b: number, color: string) => {
        const [x, y] = dot(a), [u, v] = dot(b);
        return P(`M${x} ${y} C${x + 30} ${y + 210} ${u - 30} ${v + 130} ${u} ${v}`, color, 24);
      };
      return R(250, 40, 700, 520, k.mid, 30) + each(24, (i) => C(...dot(i), 30, k.bg))
        + cord(from, to, k.main) + cord(from + 1, 10, k.cream) + cord(13, 23, k.main);
    },
    // A bridge between two banks.
    (k, r) => {
      const h = 130 + r() * 60;
      return F("M-200 400 H330 V700 H-200 Z M870 400 H1400 V700 H870 Z", k.mid)
        + P(`M330 380 C430 ${380 - h * 1.6} 770 ${380 - h * 1.6} 870 380`, k.main, 30) + R(250, 380, 700, 36, k.main, 6)
        + each(5, (i) => {
          const x = 420 + i * 90, t = (x - 330) / 540;
          return P(`M${x} 380 V${380 - h * 1.2 * 4 * t * (1 - t)}`, k.main, 14);
        }) + C(600, 120, 46, k.cream);
    },
    // Two wheels driving each other.
    (k, r) => {
      const wheel = (x: number, y: number, radius: number, teeth: number, turn: number, f: string) =>
        each(teeth, (i) => R(x - 30, y - radius - 34, 60, 74, f, 8, `transform="rotate(${n((i * 360) / teeth + turn)} ${x} ${y})"`))
        + C(x, y, radius, f) + C(x, y, radius * 0.56, k.bg);
      const turn = r() * 20;
      return wheel(465, 350, 176, 10, turn, k.main) + C(465, 350, 40, k.main) + wheel(800, 210, 118, 7, turn + 12, k.mid) + C(800, 210, 30, k.cream);
    },
    // One line of track dividing into two.
    (k, r) => {
      const ties = (at: (t: number) => readonly [number, number, number]) => each(9, (i) => {
        const [x, y, a] = at(i / 8);
        return R(x - 62, y - 11, 124, 22, k.mid, 5, `transform="rotate(${n(a)} ${n(x)} ${n(y)})"`);
      });
      const light = r() < 0.5 ? 380 : 820;
      return ties((t) => [600, 580 - t * 520, 0]) + ties((t) => [600 + 250 * t * t, 400 - t * 340, 40 * t])
        + P("M564 600 V40 M636 600 V40", k.main, 20) + P("M564 430 C564 260 700 190 800 40 M636 430 C636 330 780 240 886 60", k.main, 20)
        + P(`M${light} 560 V330`, k.mid, 18) + C(light, 290, 56, k.main) + C(light, 290, 28, k.cream);
    },
    // A crate on the hook, others waiting below.
    (k, r) => {
      const crate = (x: number, y: number, f: string, slat: string) => R(x, y, 230, 150, f, 10) + each(3, (i) => R(x + 30 + i * 62, y + 24, 30, 102, slat, 5));
      const x = 385 + r() * 200;
      return P(`M${x + 115} -40 V70`, k.main, 18) + P(`M${x + 20} 150 L${x + 115} 70 L${x + 210} 150`, k.main, 14)
        + crate(x, 150, k.cream, k.bg) + crate(250, 420, k.main, k.bg) + crate(490, 420, k.mid, k.main) + crate(730, 420, k.main, k.bg);
    },
    // A key on its way to the lock.
    [(k, r) => {
      const gap = r() * 50;
      return C(790, 315, 180, k.mid) + C(790, 285, 56, k.bg) + F("M763 300 H817 L840 424 H740 Z", k.bg)
        + C(335 - gap / 2, 315, 104, k.main) + C(335 - gap / 2, 315, 46, k.bg) + R(425 - gap / 2, 293, 265, 44, k.main, 8)
        + R(590 - gap / 2, 330, 36, 66, k.main, 6) + R(648 - gap / 2, 330, 36, 46, k.cream, 6);
    }, false],
  ],
  claude: [
    // A list of steps, worked off from the top.
    [(k, r) => {
      const done = 2 + Math.floor(r() * 2);
      return R(290, 50, 620, 530, k.main, 28) + each(4, (i) => {
        const y = 110 + i * 112;
        return R(340, y, 76, 76, i < done ? k.cream : k.bg, 14)
          + (i < done ? P(`M358 ${y + 40} l16 18 l28 -36`, k.bg, 13) : "")
          + R(450, y + 24, 200 + r() * 180, 28, k.bg, 8, i < done ? 'fill-opacity=".45"' : "");
      });
    }, false],
    // Two speech bubbles, the answer holding a block of code.
    [(k, r) => R(220, 60, 470, 190, k.mid, 36) + F("M290 240 L290 310 L370 240 Z", k.mid)
      + R(262, 112, 300 + r() * 60, 26, k.main, 8) + R(262, 168, 180 + r() * 80, 26, k.main, 8)
      + R(430, 290, 560, 250, k.main, 36) + F("M900 530 L900 600 L820 530 Z", k.main) + R(470, 330, 480, 170, k.bg, 14)
      + each(3, (i) => R(500 + (i % 2) * 40, 356 + i * 44, 140 + r() * 220, 22, i === 1 ? k.cream : k.mid, 7)), false],
    // The same file before and after.
    [(k, r) => each(2, (side) => {
      const x = 230 + side * 390;
      return R(x, 70, 350, 490, side ? k.main : k.mid, 22) + each(7, (i) => R(
        x + 36, 112 + i * 60, 130 + r() * 140, 28,
        side && (i === 2 || i === 3) ? k.cream : k.bg, 8,
        !side && i === 2 ? "" : side && (i === 2 || i === 3) ? "" : 'fill-opacity=".55"',
      ));
    }) + P("M566 315 h66 m-26 -28 l28 28 l-28 28", k.cream, 16), false],
    // Folders opening into each other.
    (k, r) => each(3, (i) => {
      const w = 260 + Math.round(r() * 50), x = 250 + i * 90, y = 60 + i * 110, f = [k.mid, k.main, k.cream][i] ?? k.main;
      return F(`M${x} ${y + 30} q0 -24 24 -24 h130 l36 40 h${w} q24 0 24 24 v230 q0 24 -24 24 h-${166 + w} q-24 0 -24 -24 Z`, f);
    }),
    // Round after round over the same page.
    (k, r) => P("M418 215 A210 210 0 1 0 600 110", k.mid, 44) + F("M606 30 L484 110 L606 190 Z", k.mid)
      + R(500, 200, 200, 240, k.main, 18) + each(4, (i) => R(532, 236 + i * 46, 70 + r() * 66, 20, i === 2 ? k.cream : k.bg, 7)),
    // A box of tools, open at the top.
    (k, r) => {
      const lift = r() * 40;
      return P("M470 300 V190 Q470 150 510 150 H690 Q730 150 730 190 V300", k.mid, 34)
        + R(330, 130 - lift, 54, 230, k.cream, 10) + R(300, 96 - lift, 114, 74, k.mid, 12)
        + R(820, 110 + lift / 2, 44, 230, k.mid, 10) + F(`M800 ${110 + lift / 2} h84 l-18 -66 h-48 Z`, k.cream)
        + R(240, 300, 720, 270, k.main, 26) + R(240, 380, 720, 30, k.bg) + R(540, 352, 120, 86, k.cream, 12);
    },
    // A pencil at the end of the line it draws.
    [(k, r) => {
      const bend = r() * 80;
      return P(`M220 520 C330 ${420 - bend} 380 ${600 + bend / 2} 500 500`, k.cream, 26)
        + `<g transform="translate(500 500) rotate(-45)">${F("M0 0 L96 -58 V58 Z", k.cream) + F("M0 0 L40 -24 V24 Z", k.bg)
          + R(96, -58, 400, 116, k.main) + R(96, -18, 400, 36, k.mid) + R(496, -58, 40, 116, k.cream) + R(536, -58, 74, 116, k.mid, 18)}</g>`;
    }, false],
    // A shield in front of the work.
    [(k, r) => each(4, (i) => R(230, 100 + i * 112, 560 + r() * 180, 62, k.mid, 14))
      + F("M600 60 L830 140 V320 C830 460 730 540 600 590 C470 540 370 460 370 320 V140 Z", k.main) + P("M500 320 l72 76 l132 -150", k.cream, 44), false],
  ],
  codex: [
    // Keys, one of them pressed.
    (k, r) => {
      const on = Math.floor(r() * 12);
      return R(210, 110, 780, 410, k.mid, 36) + each(12, (i) => {
        const x = 250 + (i % 4) * 180, y = 150 + Math.floor(i / 4) * 116;
        return R(x, y + (i === on ? 10 : 0), 156, 92, i === on ? k.cream : k.main, 18);
      });
    },
    // Angle brackets around a stroke.
    (k, r) => P("M420 130 L220 315 L420 500", k.main, 56) + P("M780 130 L980 315 L780 500", k.main, 56)
      + P(`M${660 + r() * 30} 90 L${520 + r() * 30} 540`, k.cream, 44) + C(330, 90, 26, k.mid) + C(880, 560, 26, k.mid),
    // Sheets of code laid over each other.
    [(k, r) => each(3, (i) => R(300 + i * 90, 40 + i * 70, 440, 400, [k.mid, k.main, k.bg][i] ?? k.bg, 22))
      + R(480, 180, 440, 400, k.bg, 22, `stroke="${k.main}" stroke-width="14"`)
      + each(5, (i) => R(524 + (i % 3) * 36, 232 + i * 62, 120 + r() * 170, 30, i === 3 ? k.cream : k.main, 9)), false],
    // A loop that runs until the work is done.
    (k, r) => {
      const a = r() * 6.28;
      return C(600, 315, 250, k.mid) + C(600, 315, 170, k.bg)
        + P("M600 105 A210 210 0 1 1 418 210", k.main, 62) + F("M600 20 L600 190 L710 105 Z", k.main)
        + C(600 + Math.cos(a) * 60, 315 + Math.sin(a) * 60, 54, k.cream);
    },
  ],
  copilot: [
    // A line of text and the rest of it, offered.
    [(k, r) => each(5, (i) => {
      const w = 190 + r() * 200, y = 90 + i * 96;
      return R(230, y, w, 52, k.main, 12) + R(230 + w + 20, y, 690 - w - r() * 130, 52, i === 2 ? k.cream : k.mid, 12);
    }) + R(216, 262, 10, 92, k.cream, 4), false],
    // A route with its stops.
    (k, r) => {
      const y = [460, 200 + r() * 60, 400 - r() * 60, 150];
      return P(`M200 ${y[0]} C330 ${y[0]} 330 ${y[1]} 460 ${y[1]} S620 ${y[2]} 740 ${y[2]} S880 ${y[3]} 1000 ${y[3]}`, k.mid, 46)
        + [200, 460, 740].map((x, i) => C(x, y[i] ?? 300, 52, k.main) + C(x, y[i] ?? 300, 24, k.bg)).join("")
        + F(`M1000 ${150 + 90} C900 120 930 20 1000 20 C1070 20 1100 120 1000 ${150 + 90} Z`, k.cream) + C(1000, 96, 28, k.bg);
    },
    // Two sheets merged into one.
    (k, r) => R(210, 60, 250, 210, k.mid, 20) + R(210, 360, 250, 210, k.main, 20)
      + P("M480 165 C620 165 590 315 700 315", k.mid, 34) + P("M480 465 C620 465 590 315 700 315", k.main, 34)
      + R(700, 170, 300, 290, k.cream, 22) + each(4, (i) => R(738, 212 + i * 54, 110 + r() * 110, 24, k.bg, 7, 'fill-opacity=".8"'))
      + each(3, (i) => R(244, 98 + i * 50, 90 + r() * 80, 20, k.bg, 6) + R(244, 398 + i * 50, 90 + r() * 80, 20, k.bg, 6)),
    // A second pair of hands: two pointers in one window.
    [(k, r) => {
      const pointer = (x: number, y: number, f: string) => F(`M${x} ${y} l0 150 l38 -36 l30 62 l34 -16 l-30 -60 l54 -4 Z`, f);
      return R(240, 60, 720, 500, k.mid, 26) + R(240, 60, 720, 66, k.main, 26) + R(290, 180, 380 + r() * 200, 40, k.bg, 10)
        + R(290, 250, 300 + r() * 120, 40, k.bg, 10) + pointer(430, 300 + r() * 30, k.main) + pointer(700, 240 + r() * 40, k.cream);
    }, false],
  ],
  gemini: [
    // Picture, sound and text, one tile each.
    [(k, r) => R(240, 50, 340, 250, k.main, 26) + F("M270 270 L380 140 L450 220 L490 180 L550 270 Z", k.bg) + C(500, 116, 28, k.cream)
      + R(620, 50, 340, 250, k.mid, 26) + each(7, (i) => {
        const h = 50 + r() * 130;
        return R(654 + i * 40, 175 - h / 2, 22, h, k.cream, 10);
      }) + R(240, 340, 720, 240, k.mid, 26) + each(3, (i) => R(290, 384 + i * 56, 300 + r() * 300, 30, k.main, 9)), false],
    // Two orbits around one centre.
    (k, r) => {
      const a = r() * 6.28;
      return `<ellipse cx="600" cy="315" rx="380" ry="150" fill="none" stroke="${k.mid}" stroke-width="26" transform="rotate(${n(18 + r() * 14)} 600 315)"/>`
        + `<ellipse cx="600" cy="315" rx="380" ry="150" fill="none" stroke="${k.mid}" stroke-width="26" transform="rotate(${n(-40 - r() * 14)} 600 315)"/>`
        + C(600, 315, 112, k.main) + C(600 + Math.cos(a) * 250, 315 + Math.sin(a) * 200, 52, k.cream) + C(600 - Math.cos(a) * 270, 315 - Math.sin(a) * 210, 36, k.main);
    },
    // A long strip of context, read in one go.
    (k, r) => each(5, (i) => {
      const y = 50 + i * 108;
      return R(180 + (i % 2) * 40, y, 800, 84, i === 2 ? k.main : k.mid, 42)
        + each(4, (j) => R(230 + (i % 2) * 40 + j * 180, y + 28, 90 + r() * 60, 28, i === 2 ? k.cream : k.bg, 10));
    }),
    // Facets of one stone.
    (k, r) => {
      const x = 560 + r() * 80;
      return F(`M330 230 L470 80 H730 L870 230 L600 580 Z`, k.main) + F(`M330 230 H${x - 110} L600 580 Z`, k.mid)
        + F(`M${x - 110} 230 L${x} 80 L${x + 110} 230 Z`, k.cream) + F(`M${x + 110} 230 H870 L600 580 Z`, k.mid) + P("M330 230 H870", k.bg, 10);
    },
  ],
  cursor: [
    // The same edit at several places at once.
    [(k, r) => each(6, (i) => {
      const w = 180 + r() * 260, y = 70 + i * 86, on = i === 1 || i === 2 || i === 4;
      return R(240, y, w, 48, on ? k.main : k.mid, 9) + (on ? R(252 + w, y - 14, 16, 76, k.cream, 4) : "");
    }), false],
    // A box to type into, with its suggestions.
    [(k, r) => R(230, 70, 740, 110, k.main, 30) + C(296, 125, 24, k.bg) + P("M312 141 l20 20", k.bg, 12) + R(360, 108, 200 + r() * 200, 34, k.bg, 10)
      + R(230, 206, 740, 350, k.mid, 30) + each(3, (i) => (i === 1 ? R(254, 320, 692, 92, k.cream, 18) : "")
        + R(300, 246 + i * 104, 220 + r() * 300, 34, i === 1 ? k.bg : k.main, 10)), false],
    // A window split in two.
    [(k, r) => R(210, 60, 380, 510, k.main, 26) + R(620, 60, 370, 240, k.mid, 26) + R(620, 330, 370, 240, k.mid, 26)
      + each(6, (i) => R(250 + (i % 3) * 30, 110 + i * 74, 110 + r() * 130, 34, i === 2 ? k.cream : k.bg, 9))
      + each(2, (i) => R(660, 110 + i * 62, 120 + r() * 150, 30, k.main, 9) + R(660, 380 + i * 62, 120 + r() * 150, 30, k.main, 9)), false],
  ],
  cline: [
    // Steps climbing to the goal.
    (k, r) => each(5, (i) => R(200 + i * 150, 500 - i * 74, 170, 400 + i * 74, i % 2 ? k.mid : k.main, 10))
      + C(885, 136 + r() * 16, 44, k.cream),
    // A gate that waits for a yes.
    (k, r) => R(-200, 470, 1600, 200, k.mid) + R(300, 290, 70, 190, k.main, 14)
      + `<g transform="rotate(${n(-6 - r() * 18)} 335 330)">${R(335, 302, 620, 56, k.main, 20)}${each(4, (i) => R(430 + i * 130, 302, 62, 56, k.cream))}</g>`
      + C(335, 330, 42, k.cream),
    // Cards moving along a belt.
    (k, r) => R(-200, 400, 1600, 46, k.main) + each(9, (i) => C(130 + i * 120, 488, 38, k.mid) + C(130 + i * 120, 488, 13, k.bg))
      + each(3, (i) => {
        const h = 170 + r() * 90;
        return R(230 + i * 270, 400 - h, 200, h, i === 1 ? k.cream : k.main, 18) + R(262 + i * 270, 440 - h, 110, 24, k.bg, 7);
      }),
  ],
  opencode: [
    // A box with its lid off.
    (k, r) => F("M300 260 H900 L850 580 H350 Z", k.main) + F("M300 260 L190 170 L470 170 L560 260 Z", k.mid) + F("M900 260 L1010 170 L730 170 L640 260 Z", k.mid)
      + R(500, 60 + r() * 30, 90, 90, k.cream, 12) + C(680, 100 + r() * 40, 44, k.cream) + R(480, 380, 240, 40, k.bg, 10),
    // Blocks that fit, one still to place.
    (k, r) => {
      const gap = Math.floor(r() * 3);
      return each(9, (i) => {
        const x = 330 + (i % 3) * 184, y = 60 + Math.floor(i / 3) * 176;
        return i === 3 + gap ? "" : R(x, y, 160, 152, i % 2 ? k.mid : k.main, 20);
      }) + R(330 + gap * 184 + 30, 236 - 24, 160, 152, k.cream, 20);
    },
    // A door standing open.
    (k, r) => {
      const w = 130 + r() * 70;
      return R(370, 40, 400, 620, k.mid, 12) + R(410, 80, 320, 580, k.cream) + F(`M410 80 L${410 + w} 130 V640 L410 690 Z`, k.main) + C(410 + w - 30, 380, 14, k.bg);
    },
  ],
  vscode: [
    // Tiles added one by one.
    (k, r) => {
      const on = Math.floor(r() * 5);
      return each(6, (i) => R(270 + (i % 3) * 230, 70 + Math.floor(i / 3) * 250 - (i === on ? 20 : 0), 200, 220, i === on ? k.cream : i % 2 ? k.mid : k.main, 30)
        + C(370 + (i % 3) * 230, 180 + Math.floor(i / 3) * 250 - (i === on ? 20 : 0), 40, k.bg));
    },
    // Stopped at a line.
    [(k, r) => R(220, 50, 760, 530, k.mid, 24) + R(220, 50, 90, 530, k.main, 24) + R(310, 274, 670, 84, k.cream)
      + each(5, (i) => R(350 + (i % 3) * 44, 100 + i * 98, 180 + r() * 240, 36, i === 2 ? k.bg : k.main, 10)) + C(265, 316, 28, k.cream), false],
    // A long file and its small map.
    [(k, r) => R(220, 40, 560, 560, k.main, 24) + R(810, 40, 170, 560, k.mid, 24) + R(810, 170, 170, 130, k.cream, 10)
      + each(8, (i) => {
        const w = 120 + r() * 300;
        return R(266, 82 + i * 62, w, 30, k.bg, 9) + R(836, 74 + i * 62, w * 0.28, 12, k.bg, 5);
      }), false],
  ],
  "agent-fw": [
    // A ring of equals.
    (k, r) => {
      const at = (i: number) => [600 + Math.cos(i * 1.0472 - 1.5708) * 235, 310 + Math.sin(i * 1.0472 - 1.5708) * 235] as const;
      const on = Math.floor(r() * 6);
      return each(6, (i) => each(6, (j) => j > i && (i + j) % 2 ? P(`M${at(i).join(" ")} L${at(j).join(" ")}`, k.mid, 14) : ""))
        + each(6, (i) => C(...at(i), 66, i === on ? k.cream : k.main) + C(...at(i), 22, k.bg));
    },
    // Work handed down a line.
    (k, r) => {
      const on = Math.floor(r() * 3);
      return P("M120 315 H1080", k.mid, 30) + each(3, (i) => R(220 + i * 280, 205, 200, 220, i === on ? k.cream : k.main, 40)
        + C(286 + i * 280, 300, 20, k.bg) + C(354 + i * 280, 300, 20, k.bg) + R(276 + i * 280, 356, 88, 20, k.bg, 10)
        + P(`M${320 + i * 280} 205 v-46`, k.main, 14) + C(320 + i * 280, 146, 22, k.main));
    },
    // A tree of tasks.
    (k, r) => {
      const on = Math.floor(r() * 4);
      return [360, 840].map((x) => P(`M600 130 V200 H${x} V290`, k.mid, 22)).join("")
        + each(4, (i) => P(`M${i < 2 ? 360 : 840} 330 V410 H${240 + i * 240} V480`, k.mid, 22))
        + R(480, 50, 240, 110, k.main, 26) + R(260, 250, 200, 100, k.main, 24) + R(740, 250, 200, 100, k.main, 24)
        + each(4, (i) => R(160 + i * 240, 460, 160, 100, i === on ? k.cream : k.main, 24));
    },
    // Gears that turn together.
    (k, r) => {
      const gear = (x: number, y: number, size: number, f: string, teeth: number) => each(teeth, (i) =>
        `<rect x="${n(x - size * 0.16)}" y="${n(y - size * 1.22)}" width="${n(size * 0.32)}" height="${n(size * 0.5)}" rx="8" fill="${f}" transform="rotate(${n((i * 360) / teeth)} ${x} ${y})"/>`)
        + C(x, y, size, f) + C(x, y, size * 0.42, k.bg);
      return gear(460, 350, 175, k.main, 10) + gear(790, 210, 120, k.mid, 8) + gear(840, 480, 80, k.cream, 6 + Math.floor(r() * 2));
    },
  ],
  research: [
    // Volumes on a shelf.
    (k, r) => each(7, (i) => {
      const h = 300 + r() * 150, x = 250 + i * 98;
      return R(x, 530 - h, 82, h, i === 4 ? k.cream : i % 2 ? k.mid : k.main, 8) + R(x + 16, 566 - h, 50, 18, k.bg, 4) + R(x + 16, 596 - h, 50, 10, k.bg, 4);
    }) + R(180, 530, 840, 34, k.main, 6),
    // An open book.
    (k, r) => F("M600 150 C500 80 340 80 220 120 V520 C340 480 500 480 600 550 C700 480 860 480 980 520 V120 C860 80 700 80 600 150 Z", k.main)
      + P("M600 160 V536", k.bg, 12) + each(5, (i) => R(280, 180 + i * 56, 160 + r() * 90, 18, k.bg, 6, 'fill-opacity=".6"') + R(660, 180 + i * 56, 160 + r() * 90, 18, k.bg, 6, 'fill-opacity=".6"'))
      + R(820, 84, 56, 190, k.cream),
    // Papers that cite each other.
    (k, r) => {
      const at = [[300, 150], [560, 90], [860, 170], [420, 380], [700, 330], [930, 480], [560, 530]].map(([x = 0, y = 0]) => [x + (r() - 0.5) * 50, y + (r() - 0.5) * 30] as const);
      const links = [[0, 1], [0, 3], [1, 3], [1, 4], [2, 4], [3, 4], [4, 5], [3, 6], [4, 6], [2, 5]] as const;
      return links.map(([a, b]) => P(`M${at[a]?.join(" ")} L${at[b]?.join(" ")}`, k.mid, 14)).join("")
        + at.map(([x, y], i) => R(x - 52, y - 66, 104, 132, i === 4 ? k.cream : k.main, 12) + each(3, (j) => R(x - 32, y - 36 + j * 28, 64 - j * 12, 12, k.bg, 4))).join("");
    },
    // A flask on the bench.
    (k, r) => {
      const y = 330 + r() * 70;
      return F("M530 60 H670 V230 L860 540 Q880 580 830 580 H370 Q320 580 340 540 L530 230 Z", k.mid)
        + F(`M${530 - (y - 230) * 0.61} ${y} H${670 + (y - 230) * 0.61} L860 540 Q880 580 830 580 H370 Q320 580 340 540 Z`, k.main)
        + R(500, 40, 200, 44, k.cream, 14) + C(560, 470, 30, k.cream) + C(660, 510, 20, k.cream) + C(640, 420, 16, k.cream);
    },
  ],
  "tech-news": [
    // A mast sending to all sides.
    (k, r) => P("M600 250 L490 620 M600 250 L710 620 M540 450 H660 M515 540 H685", k.main, 26) + C(600, 220, 48, k.cream)
      + each(3, (i) => {
        const q = 130 + i * 88 + r() * 12, f = i === 1 ? k.main : k.mid;
        return P(`M${600 - q * 0.8} ${220 - q * 0.6} A${q} ${q} 0 0 0 ${600 - q * 0.8} ${220 + q * 0.6}`, f, 28)
          + P(`M${600 + q * 0.8} ${220 - q * 0.6} A${q} ${q} 0 0 1 ${600 + q * 0.8} ${220 + q * 0.6}`, f, 28);
      }),
    // Where rules are made: columns under a roof.
    (k, r) => F("M600 40 L950 210 H250 Z", k.main) + C(600, 142, 34, k.bg) + R(270, 224, 660, 44, k.mid, 6)
      + each(5, (i) => R(300 + i * 130, 284, 80, 230, i === Math.floor(r() * 5) ? k.cream : k.main, 8)) + R(240, 526, 720, 50, k.mid, 6) + R(200, 584, 800, 60, k.main, 6),
    // Front pages in a stack.
    [(k, r) => each(3, (i) => `<g transform="rotate(${n(-9 + i * 8 + r() * 4)} 600 330)">${R(330, 70, 540, 520, [k.mid, k.main, k.cream][i] ?? k.cream, 12)}</g>`)
      + `<g transform="rotate(9 600 330)">${R(376, 120, 448, 62, k.bg, 6)}${R(376, 212, 210, 160, k.bg, 6, 'fill-opacity=".75"')}${each(4, (i) => R(614, 212 + i * 42, 130 + r() * 80, 20, k.bg, 5, 'fill-opacity=".6"'))}</g>`, false],
    // A skyline with the lights on.
    (k, r) => each(6, (i) => {
      const h = 200 + r() * 300, x = 190 + i * 140;
      return R(x, 640 - h, 124, h + 60, i % 2 ? k.mid : k.main, 8) + each(6, (j) => 640 - h + 30 + Math.floor(j / 2) * 62 < 560
        ? R(x + 24 + (j % 2) * 44, 640 - h + 30 + Math.floor(j / 2) * 62, 30, 36, r() > 0.6 ? k.cream : k.bg, 4) : "");
    }) + C(930, 110, 54, k.cream),
  ],
};

/** Categories with drawings of their own; the others share the neutral ones. */
export const HERO_ART_CATEGORIES: readonly string[] = Object.keys(FIRST);

/** Inputs, orbits, strips and facets: say nothing about a topic, so they fit any. */
const NEUTRAL = "gemini";

const artSet = (category: string): string => Object.hasOwn(FIRST, category) ? category : NEUTRAL;

function motifsOf(category: string): readonly Motif[] {
  const own = artSet(category);
  return [FIRST[own]!, ...(MORE[own] ?? [])];
}

export function heroArtMotifCount(category: string): number {
  return motifsOf(category).length;
}

/** The motif that an entry id picks by itself. */
function ownMotif(category: string, r: Random): number {
  r();
  return Math.floor(r() * motifsOf(category).length);
}

/**
 * The motif of each article of one category, in the order in which lists show
 * them. Chance alone put three pencils into six neighbouring cards, so an
 * article whose motif one of the articles just before it has takes the next
 * free one. It looks back over half of the motifs, four at most: one article
 * more or less then changes the motif of about three others, not of the whole list.
 */
export function spreadMotifs(category: string, entryIds: readonly string[]): number[] {
  const count = heroArtMotifCount(category);
  const back = Math.min(4, Math.floor(count / 2));
  const motifs: number[] = [];
  for (const id of entryIds) {
    const before = motifs.slice(-back);
    let motif = ownMotif(category, seeded(id));
    while (before.includes(motif)) motif = (motif + 1) % count;
    motifs.push(motif);
  }
  return motifs;
}

/** What to draw: `motif` only where `spreadMotifs` has placed the article in a list. */
export interface ArtSubject {
  category: string;
  /** #rrggbb */
  color: string;
  entryId: string;
  motif?: number | undefined;
}

/** What the drawings of one article have in common wherever they are shown. */
interface Choice {
  motif: number;
  colouring: number;
  turn: number;
  mirrored: boolean;
}

interface Composition {
  ground: string;
  mirrored: boolean;
  shapes: string;
}

function motifAt(category: string, at: number): { draw: Drawing; mirrors: boolean } {
  const motif = motifsOf(category)[at];
  if (!motif) throw new Error(`hero-art: "${category}" has no motif ${at}`);
  return typeof motif === "function" ? { draw: motif, mirrors: true } : { draw: motif[0], mirrors: false };
}

function draw(category: string, color: string, { motif, colouring, turn, mirrored }: Choice, r: Random): Composition {
  if (!HEX_COLOR_RE.test(color)) throw new Error(`hero-art: expected a #rrggbb colour, got "${color}"`);
  const k = COLOURINGS[colouring]!(color, turnHue(color, HUE_TURNS[turn]!));
  return { ground: k.bg, mirrored, shapes: motifAt(category, motif).draw(k, r) };
}

function choose({ category, entryId, motif: placedMotif }: ArtSubject, r = seeded(entryId)): Choice {
  const index = (length: number): number => Math.floor(r() * length);
  const own = ownMotif(category, r);
  const motif = placedMotif ?? own;
  const colouring = index(COLOURINGS.length);
  const turn = index(HUE_TURNS.length);
  return { motif, colouring, turn, mirrored: motifAt(category, motif).mirrors && r() < 0.5 };
}

/** The drawing of one article, with the size and the place of its opening. */
function compose(subject: ArtSubject): Composition & { size: number; x: number; y: number } {
  const r = seeded(subject.entryId);
  const choice = choose(subject, r);
  const size = [0.92, 1.04, 1.2][Math.floor(r() * 3)]!;
  const x = n(640 + r() * 80);
  const y = n(270 + r() * 30);
  return { size, x, y, ...draw(subject.category, subject.color, choice, r) };
}

/** The shapes of a composition with their middle at (x, y). */
function placed({ shapes, mirrored }: Composition, x: number, y: number, size: number): string {
  return `<g transform="translate(${x} ${y}) scale(${mirrored ? -size : size} ${size}) translate(-600 -315)">${shapes}</g>`;
}

/**
 * The opening of an article: an SVG string for a 1200 x 630 box that may be
 * cropped on any side. The title covers the lower half on a phone and the text
 * the left third on a wide screen, so the middle of the drawing sits up and to
 * the right.
 */
export function heroArt(subject: ArtSubject): string {
  const art = compose(subject);
  return `<svg viewBox="0 0 1200 630" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">`
    + `<rect width="1200" height="630" fill="${art.ground}"/>${placed(art, art.x, art.y, art.size)}</svg>`;
}

/**
 * The same drawing for a card, as a `data:` URI for an <img>. Cards show it in
 * boxes from 84px squares to wide strips, so it is never cropped: the shapes
 * are centred and fitted, and the ground fills the rest of the box. The <img>
 * needs `object-fit: fill`, which hands the whole box to the SVG.
 *
 * In the page itself rather than a file of its own: a page of 30 cards grows by
 * about 3 KB compressed and asks for no picture at all, and the site stays far
 * from the file limit of its host.
 */
export function cardArt(subject: ArtSubject): string {
  const art = compose(subject);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="160 -20 880 670" style="background:${art.ground}">`
    + `${placed(art, 600, 315, 0.96)}</svg>`;
  return `data:image/svg+xml,${svg.replaceAll('"', "'").replace(/[%#<>]/g, encodeURIComponent)}`;
}

/** The ground of that drawing, for a box that is larger than the <img> may fill. */
export const cardGround = (subject: ArtSubject): string => compose(subject).ground;

export interface ShareArt {
  /** File name without extension. */
  key: string;
  svg: string;
}

/**
 * The picture of a shared link, 1200 x 630. Social sites take no SVG, so the
 * build turns these into PNG files (web/scripts/share-art.mjs). One file serves
 * every article with the same motif, colours and side, and the small variations
 * inside a motif come from the file name.
 */
function drawShareArt(category: string, color: string, choice: Choice): ShareArt {
  const { motif, colouring, turn, mirrored } = choice;
  const key = `${artSet(category)}-${color.slice(1).toLowerCase()}-${motif}${colouring}${turn}${mirrored ? "m" : ""}`;
  const art = draw(category, color, choice, seeded(key));
  return {
    key,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">`
      + `<rect width="1200" height="630" fill="${art.ground}"/>${placed(art, 600, 315, 0.96)}</svg>`,
  };
}

export const shareArt = (subject: ArtSubject): ShareArt =>
  drawShareArt(subject.category, subject.color, choose(subject));

/**
 * Every picture that an article of this category and colour can have. The build
 * publishes them all: an article can change its motif when one before it goes,
 * and a link that was shared earlier must not lose its picture.
 */
export function shareArtSheet(category: string, color: string): ShareArt[] {
  const sheet: ShareArt[] = [];
  for (let motif = 0; motif < heroArtMotifCount(category); motif += 1) {
    for (const mirrored of motifAt(category, motif).mirrors ? [false, true] : [false]) {
      for (let colouring = 0; colouring < COLOURINGS.length; colouring += 1) {
        for (let turn = 0; turn < HUE_TURNS.length; turn += 1) {
          sheet.push(drawShareArt(category, color, { motif, colouring, turn, mirrored }));
        }
      }
    }
  }
  return sheet;
}
