import { describe, expect, it } from "vitest";
import { countOccurrences } from "../lab/aho.ts";
import { ArchiveError, readArchive } from "../lab/archive.ts";
import { extractFromPackedBinary, extractFromText, isCandidateFile } from "../lab/extract.ts";
import { extractManifestFacts } from "../lab/manifests.ts";
import { extractSection, findVariant, findWildcard, nameVariants, notesStatusFor, type LoadedNotes } from "../lab/notes.ts";
import { tarGz, zip } from "./lab-archives.ts";

const TEXT = { layout: "text" as const, envPrefixes: ["ACME_"] };

function names(kind: string, candidates: { kind: string; name: string; basis: string }[], basis?: string): string[] {
  return [...new Set(candidates.filter((c) => c.kind === kind && (!basis || c.basis === basis)).map((c) => c.name))].sort();
}

describe("lab archive readers", () => {
  it("reads a tar.gz in memory and strips the wrapper directory", () => {
    const corpus = readArchive(tarGz({ "package.json": "{}", "src/a.ts": "export const a = 1;" }));
    expect(corpus.files.map((file) => file.path)).toEqual(["package.json", "src/a.ts"]);
    expect(corpus.unpackedBytes).toBe(2 + 19);
    expect(corpus.archiveSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("reads a deflated zip (VSIX, wheel)", () => {
    const corpus = readArchive(zip({ "package.json": '{"name":"x"}', "out/main.js": "x".repeat(5000) }));
    expect(corpus.files.map((file) => file.path)).toEqual(["out/main.js", "package.json"]);
    expect(corpus.files[0]?.data.length).toBe(5000);
  });

  it("rejects bytes that are neither gzip nor zip instead of guessing", () => {
    expect(() => readArchive(Buffer.from("<html>rate limited</html>"))).toThrow(ArchiveError);
  });

  it("reads a bare executable only when told to, and refuses anything else as raw", () => {
    const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from("--serve ACME_HOME")]);
    const corpus = readArchive(elf, { rawName: "acme-linux-amd64" });
    expect(corpus.files.map((file) => file.path)).toEqual(["acme-linux-amd64"]);
    expect(() => readArchive(elf)).toThrow(ArchiveError);
    expect(() => readArchive(Buffer.from("<html>Not Found</html>"), { rawName: "acme-linux-amd64" })).toThrow(ArchiveError);
  });
});

describe("lab exact counter", () => {
  it("counts overlapping and nested needles exactly", () => {
    const counts = countOccurrences(["aa", "--model", "--model-id"], [Buffer.from("aaaa --model --model-id")]);
    expect(counts.get("aa")).toBe(3);
    expect(counts.get("--model")).toBe(2);
    expect(counts.get("--model-id")).toBe(1);
  });

  it("never matches across two files", () => {
    const counts = countOccurrences(["ACME_HOME"], [Buffer.from("ACME_"), Buffer.from("HOME")]);
    expect(counts.get("ACME_HOME")).toBe(0);
  });

  it("refuses duplicate or empty needles", () => {
    expect(() => countOccurrences(["a", "a"], [])).toThrow();
    expect(() => countOccurrences([""], [])).toThrow();
  });
});

describe("lab candidate extraction", () => {
  it("derives a clap flag from the field the attribute decorates", () => {
    const rust = [
      "pub struct Cli {",
      "    /// Read memories.",
      "    #[arg(long, default_value_t = false)]",
      "    pub read_memories: bool,",
      '    #[arg(long = "effort", visible_alias = "reasoning-effort")]',
      "    pub level: Option<String>,",
      "}",
    ].join("\n");
    const found = extractFromText("cli/src/lib.rs", rust, TEXT);
    expect(names("flag", found, "definition")).toEqual(["--effort", "--read-memories", "--reasoning-effort"]);
  });

  it("reads yargs, commander, cobra and argparse declarations", () => {
    expect(names("flag", extractFromText("a.ts", ".option('skip-trust', {\n type: 'boolean' })", TEXT), "definition")).toEqual([
      "--skip-trust",
    ]);
    expect(names("flag", extractFromText("a.js", '.option("-m, --model <id>", "model")', TEXT), "definition")).toEqual([
      "--model",
    ]);
    expect(names("flag", extractFromText("a.go", 'cmd.Flags().StringVar(&out, "output-format", "", "fmt")', TEXT), "definition")).toEqual([
      "--output-format",
    ]);
    expect(names("flag", extractFromText("a.py", 'parser.add_argument("--no-git", action="store_true")', TEXT), "definition")).toEqual([
      "--no-git",
    ]);
  });

  it("treats a bare quoted flag as context only, never as a declaration", () => {
    const found = extractFromText("a.ts", 'spawn("rg", ["--no-index"])', TEXT);
    expect(names("flag", found, "definition")).toEqual([]);
    expect(names("flag", found, "context")).toEqual(["--no-index"]);
  });

  it("marks flags whose own declaration hides them from the help text", () => {
    const hiddenOf = (path: string, text: string) =>
      extractFromText(path, text, TEXT)
        .filter((c) => c.basis === "definition")
        .map((c) => [c.name, c.hidden === true]);
    expect(
      hiddenOf("a.rs", "#[arg(long, hide = true, requires = \"x\")]\ninner_fd: Option<i32>,\n#[arg(long)]\nshown: bool,"),
    ).toEqual([["--inner-fd", true], ["--shown", false]]);
    expect(
      hiddenOf("a.ts", 'p.addOption(\n// legacy\nnew Option("-a, --act", "Run (act)").default(false).hideHelp(),\n).addOption(new Option("--plan", "x"))'),
    ).toEqual([["--act", true], ["--plan", false]]);
    expect(hiddenOf("a.ts", '.option("old", { type: "boolean", hidden: true }).option("new", { type: "boolean" })')).toEqual([
      ["--old", true],
      ["--new", false],
    ]);
  });

  it("reads Effect CLI flags only in files that import it", () => {
    const text = 'Flag.Boolean("yolo").pipe(Flag.withDefault(false), Flag.withHidden), Flag.String("server").pipe(Flag.optional)';
    expect(names("flag", extractFromText("a.ts", text, TEXT))).toEqual([]);
    const found = extractFromText("a.ts", `import { Flag } from "effect/cli"\n${text}`, TEXT);
    expect(found.map((c) => [c.name, c.hidden === true])).toEqual([["--yolo", true], ["--server", false]]);
  });

  it("finds environment variables by accessor and by product prefix", () => {
    const found = extractFromText(
      "a.ts",
      'const a = process.env.ACME_HOME; const b = process.env["HTTP_PROXY"]; const keys = ["ACME_TRACE_FILE"];',
      TEXT,
    );
    expect(names("env", found)).toEqual(["ACME_HOME", "ACME_TRACE_FILE", "HTTP_PROXY"]);
  });

  it("finds model ids only as complete quoted literals", () => {
    const found = extractFromText("a.ts", 'const m = ["gpt-5.5-codex", "claude-opus-5-6", "gemini-3-pro"]; // gpt-5 text', TEXT);
    expect(names("model-id", found)).toEqual(["claude-opus-5-6", "gemini-3-pro", "gpt-5.5-codex"]);
  });

  it("skips tests, docs, examples and vendored trees", () => {
    for (const path of ["src/cli_tests.rs", "src/a.test.ts", "docs/usage.ts", "examples/run.py", "third_party/x/y.go", "README.md"]) {
      expect(isCandidateFile(path, [], []), path).toBe(false);
    }
    expect(isCandidateFile("src/cli.rs", [], [])).toBe(true);
    expect(isCandidateFile("src/cli.rs", [/^src\//], [])).toBe(false);
  });

  it("only proposes packed-binary tokens that have a clean boundary on both sides", () => {
    const packed = "Start one with claude --cloudMinimal mode. Use --hard-fail to stop. ACME_HOMEACME_TRACE set ACME_DEBUG=1";
    const found = extractFromPackedBinary("bin", packed, 0, { layout: "packed-binary", envPrefixes: ["ACME_"] });
    expect(names("flag", found)).toEqual(["--hard-fail"]);
    expect(names("env", found)).toEqual(["ACME_DEBUG"]);
  });
});

describe("lab manifest facts", () => {
  it("reads npm, Cargo, go.mod and pyproject dependencies", () => {
    const facts = extractManifestFacts(
      [
        { path: "package.json", data: Buffer.from('{"dependencies":{"ws":"8.23.0"},"engines":{"node":">=20"}}') },
        { path: "Cargo.toml", data: Buffer.from('[workspace.dependencies]\nsqlx = { version = "=0.9.1", features = ["x"] }\ntokio = "1"\n') },
        { path: "go.mod", data: Buffer.from("module x\n\ngo 1.24\n\nrequire (\n\tgithub.com/a/b v1.2.3\n\tgithub.com/c/d v0.1.0 // indirect\n)\n") },
        { path: "pyproject.toml", data: Buffer.from('[project]\nname = "x"\ndependencies = [\n  "litellm>=1.50",\n  "rich",\n]\n') },
        { path: "packages/other/package.json", data: Buffer.from('{"dependencies":{"left-pad":"1.0.0"}}') },
      ],
      {},
    );
    const byName = Object.fromEntries(facts.map((fact) => [fact.name, fact.value]));
    expect(byName).toEqual({
      ws: "8.23.0",
      "engines.node": ">=20",
      sqlx: "=0.9.1",
      tokio: "1",
      "github.com/a/b": "v1.2.3",
      "go (toolchain)": "1.24",
      litellm: ">=1.50",
      rich: "*",
    });
  });

  it("flattens a JSON Schema into dotted setting paths through $ref", () => {
    const schema = {
      $schema: "x",
      definitions: { Tools: { type: "object", properties: { image_generation: { type: "boolean" } } } },
      properties: { tools: { $ref: "#/definitions/Tools" }, model: { type: "string" } },
    };
    const facts = extractManifestFacts([{ path: "core/config.schema.json", data: Buffer.from(JSON.stringify(schema)) }], {});
    expect(facts.map((fact) => fact.key).sort()).toEqual(["model", "tools", "tools.image_generation"]);
  });
});

describe("lab official-notes comparison", () => {
  const notes = (text: string, complete = true): LoadedNotes => ({
    text,
    info: { status: "read", complete, sources: [] },
  });

  it("cuts one version's section out of a changelog", () => {
    const doc = "# Changelog\n\n## 2.0.0\n\n- added --effort\n\n## 1.9.0\n\n- older\n";
    expect(extractSection(doc, "2.0.0", "^## {version}\\s*$", "^## \\d")).toBe("## 2.0.0\n\n- added --effort");
    expect(extractSection(doc, "3.0.0", "^## {version}\\s*$", "^## \\d")).toBeNull();
  });

  it("matches whole tokens, so a longer flag does not count as the shorter one", () => {
    expect(findVariant("adds --effort-level", ["--effort"])).toBeUndefined();
    expect(findVariant("adds `--effort`.", ["--effort"])).toBe("--effort");
  });

  it("tries identifier spellings for multi-word flags but not for one-word flags", () => {
    expect(nameVariants({ kind: "flag", name: "--read-memories" })).toContain("read_memories");
    expect(nameVariants({ kind: "flag", name: "--model" })).toEqual(["--model"]);
  });

  it("labels named, not-named, indeterminate and unchecked", () => {
    const text = "New `--effort` flag. Improved storage handling.";
    expect(notesStatusFor({ kind: "flag", name: "--effort" }, notes(text)).status).toBe("named");
    expect(notesStatusFor({ kind: "flag", name: "--read-memories" }, notes(text)).status).toBe("not-named");
    expect(notesStatusFor({ kind: "config-key", name: "features.storage" }, notes(text)).status).toBe("indeterminate");
    expect(notesStatusFor({ kind: "dependency", name: "ws" }, notes(text)).status).toBe("indeterminate");
    expect(notesStatusFor({ kind: "size", name: "archiveBytes" }, notes(text)).status).toBe("not-applicable");
  });

  it("never concludes 'not in the notes' from an excerpt or from unread notes", () => {
    const excerpt = notes("Highlights: faster startup.", false);
    expect(notesStatusFor({ kind: "flag", name: "--read-memories" }, excerpt).status).toBe("unchecked");
    expect(notesStatusFor({ kind: "flag", name: "--read-memories" }, notes("Highlights: `--read-memories`.", false)).status).toBe("named");
    const unread: LoadedNotes = { text: "", info: { status: "unavailable", complete: false, sources: [] } };
    expect(notesStatusFor({ kind: "flag", name: "--read-memories" }, unread).status).toBe("unchecked");
  });
});

describe("lab notes wildcards", () => {
  it("counts a family written with a wildcard as naming its members", () => {
    const text = "Removed the `ACME_CAPTURE_*` debug variables. Use **bold** and `--log-*` flags, 3 * 4, src/*.ts";
    expect(findWildcard(text, ["ACME_CAPTURE_DIR"])).toBe("ACME_CAPTURE_*");
    expect(findWildcard(text, ["--log-dir"])).toBe("--log-*");
    expect(findWildcard(text, ["ACME_CAPTURED"])).toBeUndefined();
    expect(findWildcard(text, ["ACME_CAPTURE_"])).toBeUndefined();
    expect(findWildcard(text, ["ACME_HOME", "bold-thing", "src-main"])).toBeUndefined();
  });
});
