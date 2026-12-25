// Lessons Learned (docs/lessons) の自動検査。
//
//   node scripts/lesson-checks.mjs check   違反、索引の古さ、登録漏れがあれば exit 1
//   node scripts/lesson-checks.mjs index   docs/lessons/README.md を登録簿から再生成
//
// package.json は publisher fingerprint の対象なので、npm script は足さない。
// CI と pre-push では tests/lesson-checks.test.ts が同じ検査を実行する。
//
// 登録簿は scripts/lesson-checks.registry.json (全教訓の分類) と
// scripts/lesson-checks.rules.json (静的に検査する規則と違反サンプル)。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REGISTRY_PATH = "scripts/lesson-checks.registry.json";
export const RULES_PATH = "scripts/lesson-checks.rules.json";
export const LESSONS_DIR = "docs/lessons";
export const INDEX_PATH = `${LESSONS_DIR}/README.md`;
export const ALWAYS_LOADED_PATH = ".github/copilot-instructions.md";
/** 常時読み込む指示の上限。超えたら詳細を docs/ へ移す。 */
export const ALWAYS_LOADED_MAX_BYTES = 32_000;

export const THEMES = {
  "deploy-cloudflare": "Cloudflare Pages / Worker の deploy、build、incremental serving",
  "worker-queue": "Worker、Queue consumer、KV、要約 backlog",
  "publisher-ci": "Publisher、CI workflow、fingerprint",
  "data-schema": "data/ の schema、archive、stats、migration",
  "sources-taxonomy": "収集元、keyword filter、カテゴリ、Knowledge 適格性",
  "summary-content": "要約・本文・題名・対話の品質",
  "search-seo-feeds": "検索、sitemap、metadata、RSS / JSON feed",
  "ui-layout": "layout、responsive、表示密度、指標の見せ方",
  "ui-interaction-a11y": "操作、focus、読み上げ、motion",
  i18n: "日英表示、時刻と言語の表記",
  testing: "unit / E2E の書き方と実行",
  "git-agent-ops": "Git、hook、secret、agent の作業手順",
  "privacy-reactions": "同意、広告、リアクション API",
};
export const STATUSES = {
  guarded: "既存テスト",
  new: "静的検査",
  manual: "人が判断",
  obsolete: "対象消滅",
};
const RULE_KINDS = new Set(["forbid", "require", "npm-script-exists"]);

/** `*` は 1 階層、`**` は 0 階層以上。`[` などは文字として扱う。 */
export function globToRegExp(glob) {
  const source = glob
    .split(/(\*\*\/|\*\*|\*)/)
    .map((part) => {
      if (part === "**/") return "(?:[^/]+/)*";
      if (part === "**") return ".*";
      if (part === "*") return "[^/]*";
      return part.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  return new RegExp(`^${source}$`);
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

function matchesAny(path, globs = []) {
  return globs.some((glob) => globToRegExp(glob).test(path));
}

/** @param {{paths: string[], read: (path: string) => string}} repo */
export function evaluateRule(rule, repo) {
  if (!RULE_KINDS.has(rule.kind)) throw new Error(`${rule.id}: unknown kind ${rule.kind}`);
  // 規則ファイルは違反サンプルを持つため対象から外す。
  const paths = repo.paths.filter(
    (path) => path !== RULES_PATH && matchesAny(path, rule.files) && !matchesAny(path, rule.exclude),
  );
  const violation = (path, line) => ({ id: rule.id, path, line, message: rule.message });

  if (rule.kind === "require") {
    // 守るべき file ごと消えた場合も違反にする。
    if (paths.length === 0) return [violation(rule.files.join(", "), 0)];
    const pattern = new RegExp(rule.pattern, rule.flags);
    return paths.filter((path) => !pattern.test(repo.read(path))).map((path) => violation(path, 0));
  }

  if (rule.kind === "npm-script-exists") {
    const scripts = JSON.parse(repo.read("package.json")).scripts;
    return paths.flatMap((path) => {
      const text = repo.read(path);
      return [...text.matchAll(/\bnpm run ([a-z][\w:-]*)/g)]
        .filter((match) => !Object.hasOwn(scripts, match[1]))
        .map((match) => violation(path, lineOf(text, match.index)));
    });
  }

  const pattern = new RegExp(rule.pattern, `${rule.flags ?? ""}g`);
  return paths.flatMap((path) => {
    const text = repo.read(path);
    return [...text.matchAll(pattern)].map((match) => violation(path, lineOf(text, match.index)));
  });
}

/** 既知の違反は件数で固定する。増えても減っても報告し、直したら登録を消させる。 */
export function applyKnownViolations(rule, violations) {
  const known = rule.knownViolations ?? [];
  const remaining = violations.filter(({ path }) => !known.some((entry) => entry.path === path));
  for (const { path, count } of known) {
    const actual = violations.filter((violation) => violation.path === path);
    if (actual.length > count) remaining.push(...actual);
    if (actual.length < count) {
      remaining.push({
        id: rule.id,
        path,
        line: 0,
        message: `既知の違反が ${count} 件から ${actual.length} 件に減りました。${RULES_PATH} の knownViolations を更新してください。`,
      });
    }
  }
  return remaining;
}

export function checkRules(rules, repo) {
  return rules.flatMap((rule) => applyKnownViolations(rule, evaluateRule(rule, repo)));
}

/** 違反サンプルを、ファイルへ書かずに重ねた repository view を返す。 */
export function withSample(repo, sample) {
  const exists = repo.paths.includes(sample.path);
  const before = exists ? repo.read(sample.path) : "";
  let after;
  if (sample.find !== undefined) {
    const occurrences = before.split(sample.find).length - 1;
    if (occurrences !== 1) {
      throw new Error(`${sample.path}: sample.find must match once, found ${occurrences}`);
    }
    after = before.replace(sample.find, () => sample.replace);
  } else {
    after = before + sample.append;
  }
  return {
    paths: exists ? repo.paths : [...repo.paths, sample.path],
    read: (path) => (path === sample.path ? after : repo.read(path)),
  };
}

export function openRepository(root = ROOT) {
  // hook から呼ばれても別 repository を見ないよう、GIT_* を継承しない (LL-408)。
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
  );
  const result = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`git ls-files failed: ${result.error?.message ?? result.stderr}`);
  }
  const paths = [...new Set(result.stdout.split("\0").filter(Boolean))]
    .filter((path) => existsSync(join(root, path)));
  const cache = new Map();
  return {
    paths,
    read(path) {
      if (!cache.has(path)) cache.set(path, readFileSync(join(root, path), "utf8"));
      return cache.get(path);
    },
  };
}

export function loadRegistry(root = ROOT) {
  return JSON.parse(readFileSync(join(root, REGISTRY_PATH), "utf8"));
}

export function loadRules(root = ROOT) {
  return JSON.parse(readFileSync(join(root, RULES_PATH), "utf8"));
}

/** docs/lessons/<theme>.md から教訓の見出しを集める。 */
export function readLessons(root = ROOT) {
  return readdirSync(join(root, LESSONS_DIR))
    .filter((name) => name.endsWith(".md") && name !== "README.md")
    .flatMap((name) => {
      const text = readFileSync(join(root, LESSONS_DIR, name), "utf8");
      return [...text.matchAll(/^### (LL-\d{3,}): (.+)$/gm)].map((match) => ({
        id: match[1],
        title: match[2],
        theme: name.slice(0, -".md".length),
      }));
    });
}

export function checkRegistry(root = ROOT) {
  const problems = [];
  const lessons = readLessons(root);
  const registry = loadRegistry(root);
  const rules = loadRules(root);
  const byId = new Map(registry.map((entry) => [entry.id, entry]));
  const seen = new Set();
  if (byId.size !== registry.length) problems.push(`${REGISTRY_PATH}: 教訓 ID が重複しています`);
  for (const lesson of lessons) {
    if (seen.has(lesson.id)) problems.push(`${lesson.id}: 見出しが重複しています`);
    seen.add(lesson.id);
    const entry = byId.get(lesson.id);
    if (!entry) problems.push(`${lesson.id}: ${REGISTRY_PATH} に分類がありません`);
    else if (entry.theme !== lesson.theme) {
      problems.push(`${lesson.id}: 登録は ${entry.theme} ですが ${lesson.theme}.md にあります`);
    }
  }
  for (const entry of registry) {
    if (!seen.has(entry.id)) problems.push(`${entry.id}: 本文が docs/lessons にありません`);
    if (!Object.hasOwn(THEMES, entry.theme)) problems.push(`${entry.id}: 未知の theme ${entry.theme}`);
    if (!Object.hasOwn(STATUSES, entry.status)) problems.push(`${entry.id}: 未知の status ${entry.status}`);
    const hasRule = rules.some((rule) => rule.id === entry.id);
    if ((entry.status === "new") !== hasRule) {
      problems.push(`${entry.id}: status "new" と ${RULES_PATH} の規則が対応していません`);
    }
    if (entry.status === "guarded") {
      const files = entry.evidence.match(/[\w./-]+\.(?:ts|mjs|yml)(?=:\d)|scripts\/git-hooks\/[\w-]+/g) ?? [];
      if (files.length === 0) problems.push(`${entry.id}: 根拠のテストが書かれていません`);
      for (const file of files) {
        if (!existsSync(join(root, file))) problems.push(`${entry.id}: 根拠の ${file} がありません`);
      }
    }
  }
  for (const rule of rules) {
    if (!byId.has(rule.id)) problems.push(`${rule.id}: 登録されていない教訓の規則です`);
  }
  return problems;
}

export function renderIndex(root = ROOT) {
  const lessons = readLessons(root);
  const byId = new Map(loadRegistry(root).map((entry) => [entry.id, entry]));
  const count = (test) => lessons.filter((lesson) => test(byId.get(lesson.id))).length;
  const cell = (text) => text.replaceAll("|", "\\|");
  const lines = [
    "# Lessons Learned 索引",
    "",
    "> `node scripts/lesson-checks.mjs index` で生成する。直接編集しない。",
    "",
    "過去の障害と対策の全文を theme 別に置く。常時読み込まず、触る領域の file だけを読むか、`LL-xxx` で検索する。",
    "",
    "## 追記の手順",
    "",
    "1. 該当 theme の file 末尾へ `### LL-xxx: 題名` と事象・根本原因・対策・教訓を書く。番号は索引の最大値の次を使う。",
    `2. \`${REGISTRY_PATH}\` に分類を足す。\`guarded\` は守っているテストを、\`manual\` は機械検査できない理由を書く。`,
    `3. source の文字列で検査できる教訓は \`new\` とし、\`${RULES_PATH}\` に規則と違反サンプルを足す。`,
    "4. 恒久ルールにすべきものは `docs/rules/README.md` に R-xxx として足す。古くなった教訓とルールは更新または削除する。",
    "5. `node scripts/lesson-checks.mjs index` と `npm test -- tests/lesson-checks.test.ts` を実行し、コードの修正と同じ commit に含める。",
    "",
    "## theme",
    "",
    "| file | 範囲 | 件数 |",
    "|---|---|---|",
    ...Object.entries(THEMES).map(
      ([theme, label]) => `| [${theme}.md](${theme}.md) | ${label} | ${count((entry) => entry?.theme === theme)} |`,
    ),
    "",
    "## 検査の状態",
    "",
    "| 状態 | 意味 | 件数 |",
    "|---|---|---|",
    `| ${STATUSES.guarded} | 既存の test / hook / CI が違反を検出する | ${count((entry) => entry?.status === "guarded")} |`,
    `| ${STATUSES.new} | \`scripts/lesson-checks.mjs\` が違反を検出する | ${count((entry) => entry?.status === "new")} |`,
    `| ${STATUSES.manual} | 判断や運用手順で、機械検査できない | ${count((entry) => entry?.status === "manual")} |`,
    `| ${STATUSES.obsolete} | 対象のコードや方針がもう無い | ${count((entry) => entry?.status === "obsolete")} |`,
    "",
    "## 全教訓",
    "",
    "| ID | 教訓 | file | 状態 | 根拠 |",
    "|---|---|---|---|---|",
    ...lessons
      .sort((a, b) => Number(a.id.slice(3)) - Number(b.id.slice(3)))
      .map(({ id, title, theme }) => {
        const entry = byId.get(id);
        return `| ${id} | ${cell(title)} | ${theme} | ${STATUSES[entry?.status] ?? "未分類"} | ${cell(entry?.evidence ?? "")} |`;
      }),
    "",
  ];
  return lines.join("\n");
}

export function checkDocuments(root = ROOT) {
  const problems = checkRegistry(root);
  if (readFileSync(join(root, INDEX_PATH), "utf8") !== renderIndex(root)) {
    problems.push(`${INDEX_PATH}: 索引が古いため node scripts/lesson-checks.mjs index を実行してください`);
  }
  const alwaysLoaded = readFileSync(join(root, ALWAYS_LOADED_PATH));
  if (alwaysLoaded.length > ALWAYS_LOADED_MAX_BYTES) {
    problems.push(
      `${ALWAYS_LOADED_PATH}: ${alwaysLoaded.length} bytes で上限 ${ALWAYS_LOADED_MAX_BYTES} を超えています。詳細は docs/rules か docs/lessons へ移してください`,
    );
  }
  if (/^### LL-\d+/m.test(alwaysLoaded.toString("utf8"))) {
    problems.push(`${ALWAYS_LOADED_PATH}: 教訓の本文は ${LESSONS_DIR} へ書いてください`);
  }
  return problems;
}

function main(command) {
  if (command === "index") {
    writeFileSync(join(ROOT, INDEX_PATH), renderIndex());
    console.log(`[lessons] ${INDEX_PATH} を更新しました`);
    return 0;
  }
  if (command !== "check") {
    console.error("usage: node scripts/lesson-checks.mjs <check|index>");
    return 2;
  }
  const rules = loadRules();
  const violations = checkRules(rules, openRepository());
  const problems = checkDocuments();
  for (const { id, path, line, message } of violations) {
    console.error(`${path}${line ? `:${line}` : ""} [${id}] ${message}`);
  }
  for (const problem of problems) console.error(problem);
  if (violations.length + problems.length > 0) return 1;
  console.log(`[lessons] OK: ${rules.length} 規則、違反なし`);
  return 0;
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv[2]);
}
