/**
 * Exact multi-pattern byte counting (Aho-Corasick).
 *
 * The lab's publication gate is "this byte string occurs 0 times in one
 * version and at least once in the other". Counting must therefore be exact
 * and must include overlapping occurrences and patterns that are substrings
 * of other patterns, which rules out `grep -o` style leftmost-longest
 * matching. One automaton pass over a corpus counts every pattern at once, so
 * thousands of candidates over a few hundred megabytes stay in seconds.
 */

/** Upper bound on automaton states per pass; 256 Int32 transitions per state. */
const MAX_STATES_PER_PASS = 120_000;

interface Automaton {
  next: Int32Array;
  /** Pattern index ending exactly at this state, or -1. */
  terminal: Int32Array;
  /** Nearest proper-suffix state that is terminal, or 0 for none. */
  outLink: Int32Array;
}

function build(patterns: readonly Buffer[]): Automaton {
  let states = 1;
  for (const pattern of patterns) states += pattern.length;
  const next = new Int32Array(states * 256).fill(-1);
  const terminal = new Int32Array(states).fill(-1);
  let used = 1;
  patterns.forEach((pattern, index) => {
    let state = 0;
    for (const byte of pattern) {
      const slot = state * 256 + byte;
      let target = next[slot] as number;
      if (target === -1) {
        target = used;
        used += 1;
        next[slot] = target;
      }
      state = target;
    }
    // Duplicate patterns are rejected by the caller, so a state has one owner.
    terminal[state] = index;
  });

  const fail = new Int32Array(used);
  const outLink = new Int32Array(used);
  const queue = new Int32Array(used);
  let head = 0;
  let tail = 0;
  for (let byte = 0; byte < 256; byte += 1) {
    const target = next[byte] as number;
    if (target === -1) next[byte] = 0;
    else {
      queue[tail] = target;
      tail += 1;
    }
  }
  while (head < tail) {
    const state = queue[head] as number;
    head += 1;
    const failState = fail[state] as number;
    outLink[state] = (terminal[failState] as number) !== -1 ? failState : (outLink[failState] as number);
    for (let byte = 0; byte < 256; byte += 1) {
      const slot = state * 256 + byte;
      const target = next[slot] as number;
      const viaFail = next[failState * 256 + byte] as number;
      if (target === -1) next[slot] = viaFail;
      else {
        fail[target] = viaFail;
        queue[tail] = target;
        tail += 1;
      }
    }
  }
  return { next, terminal, outLink };
}

function scan(automaton: Automaton, data: Uint8Array, counts: Float64Array, base: number): void {
  const { next, terminal, outLink } = automaton;
  let state = 0;
  for (let i = 0; i < data.length; i += 1) {
    state = next[state * 256 + (data[i] as number)] as number;
    let hit = (terminal[state] as number) !== -1 ? state : (outLink[state] as number);
    while (hit !== 0) {
      const slot = base + (terminal[hit] as number);
      counts[slot] = (counts[slot] as number) + 1;
      hit = outLink[hit] as number;
    }
  }
}

/**
 * Count occurrences of every needle in every buffer. Matches never span two
 * buffers. Needles must be non-empty and unique.
 */
export function countOccurrences(
  needles: readonly string[],
  buffers: Iterable<Uint8Array>,
): Map<string, number> {
  const unique = new Set(needles);
  if (unique.size !== needles.length) throw new Error("countOccurrences: duplicate needles");
  const encoded = needles.map((needle) => {
    if (needle.length === 0) throw new Error("countOccurrences: empty needle");
    return Buffer.from(needle, "utf8");
  });
  const counts = new Float64Array(needles.length);

  const passes: { start: number; end: number }[] = [];
  let start = 0;
  let stateBudget = 1;
  encoded.forEach((pattern, index) => {
    if (stateBudget + pattern.length > MAX_STATES_PER_PASS && index > start) {
      passes.push({ start, end: index });
      start = index;
      stateBudget = 1;
    }
    stateBudget += pattern.length;
  });
  if (encoded.length > start) passes.push({ start, end: encoded.length });

  const list = Array.isArray(buffers) ? (buffers as Uint8Array[]) : [...buffers];
  for (const pass of passes) {
    const automaton = build(encoded.slice(pass.start, pass.end));
    for (const data of list) scan(automaton, data, counts, pass.start);
  }
  const out = new Map<string, number>();
  needles.forEach((needle, index) => out.set(needle, counts[index] as number));
  return out;
}
