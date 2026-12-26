/**
 * theme-candidates.mts — read-only shortlist of events that could carry a
 * theme article (B, docs/09-editorial-quality-plan.md 5.1), with the material
 * a human needs to approve or reject each one.
 *
 * It does not write, generate or publish anything, and it sends nothing
 * outside: it reads the data of a git ref (default origin/main) with
 * `git show` and prints a report. Approving a candidate stays a human act.
 *
 * A candidate is one event (articles published within a short window that
 * share distinctive terms) that satisfies the plan's entry conditions:
 *   - at least three independent publishers (feeds of one organisation, and
 *     organisations tied by a partnership such as OpenAI and Microsoft, are
 *     one), and
 *   - at least one of them a third party (not the vendor announcing it).
 * The rules live in scripts/lib/theme-candidates.ts, which is unit-tested.
 *
 * Usage:
 *   npm run theme:candidates                      # last 14 days of origin/main
 *   npm run theme:candidates -- --days 30
 *   npm run theme:candidates -- --topic voyager   # material for one topic
 *   npm run theme:candidates -- --json
 */
import { execFileSync } from "node:child_process";
import {
  THEME_CANDIDATE_RULES,
  findThemeCandidates,
  materialForTopic,
  type ThemeSourceEntry,
} from "./lib/theme-candidates.ts";
import { hasUsableDetailSummary } from "../web/src/lib/detail-addressability.ts";

function argValue(name: string): string | null {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] ?? null : null;
}

const ref = argValue("--ref") ?? "origin/main";
const days = Number(argValue("--days") ?? "14");
const topic = argValue("--topic");
const asJson = process.argv.includes("--json");
if (!Number.isFinite(days) || days <= 0) {
  console.error(`ERR: THEME_ARG: --days must be a positive number, got ${argValue("--days")}`);
  process.exit(1);
}

function showJson<T>(path: string): T {
  const text = execFileSync("git", ["show", `${ref}:${path}`], {
    maxBuffer: 1 << 30,
    stdio: ["ignore", "pipe", "pipe"],
  }).toString("utf8");
  return JSON.parse(text) as T;
}

const index = showJson<{ generatedAt: string; entries: ThemeSourceEntry[] }>("data/index.json");
const bodyIds = new Set<string>();
const dataFiles = new Set(
  execFileSync("git", ["ls-tree", "--name-only", ref, "data/"]).toString("utf8").split("\n"),
);
for (const path of ["data/bodies.json", "data/bodies-0.json", "data/bodies-1.json", "data/bodies-2.json", "data/bodies-3.json"]) {
  if (!dataFiles.has(path)) continue;
  for (const id of Object.keys(showJson<{ bodies?: Record<string, unknown> }>(path).bodies ?? {})) bodyIds.add(id);
}

const now = Date.parse(index.generatedAt);
const summarized = index.entries.filter((entry) => hasUsableDetailSummary(entry));

function materialLine(entry: ThemeSourceEntry): string {
  const body = bodyIds.has(entry.id) ? "body" : "no-body";
  return `    - ${entry.publishedAt?.slice(0, 10) ?? "undated"} [${entry.source}] imp${entry.importance} ${body} ${entry.id}\n`
    + `      ${entry.titleJa || entry.title}\n      ${entry.url}`;
}

if (topic) {
  const material = materialForTopic(summarized, topic);
  if (asJson) {
    console.log(JSON.stringify({ ref, topic, ...material }, null, 2));
  } else {
    console.log(`ref ${ref}, index generatedAt ${index.generatedAt}, topic "${topic}"`);
    console.log(`articles: ${material.entries.length}, independent publishers: ${material.independentVoices.length}`
      + ` (${material.independentVoices.join(", ") || "-"}), third-party: ${material.thirdPartyPublishers.join(", ") || "none"}`);
    console.log(`meets entry conditions: ${material.meetsEntryConditions ? "yes" : `no (${material.unmet.join("; ")})`}`);
    for (const entry of material.entries) console.log(materialLine(entry));
  }
} else {
  const candidates = findThemeCandidates(summarized, { now, windowDays: days });
  if (asJson) {
    console.log(JSON.stringify({ ref, days, rules: THEME_CANDIDATE_RULES, candidates }, null, 2));
  } else {
    console.log(`ref ${ref}, index generatedAt ${index.generatedAt}, window ${days} days, summarized entries ${summarized.length}`);
    console.log(`rules: ${JSON.stringify(THEME_CANDIDATE_RULES)}`);
    console.log(`candidates: ${candidates.length}`);
    for (const candidate of candidates) {
      console.log(`\n* ${candidate.terms.join(" / ")}  — ${candidate.entries.length} articles,`
        + ` ${candidate.independentVoices.length} independent publishers (${candidate.independentVoices.join(", ")}), third-party: ${candidate.thirdPartyPublishers.join(", ")},`
        + ` span ${candidate.spanHours}h, max importance ${candidate.maxImportance}`);
      for (const entry of candidate.entries) console.log(materialLine(entry));
    }
  }
}
