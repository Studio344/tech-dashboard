/**
 * tests/deploy-workers-workflow.test.ts
 *
 * Guards the manual Worker deploy workflow (R-001 exception, 2026-11-26).
 * The repository is public, so the workflow must never run from a fork PR or
 * an ordinary push, must keep its secrets in per-target environments, and
 * must hand the Anthropic key and the dispatch token to wrangler on stdin so
 * they never hit a log. Since 2026-11-29 (site-owner choice) the consumers run
 * from develop in `cloudflare-consumers` with no reviewer, while the bridge
 * keeps the reviewed `cloudflare-production` environment and main only.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const workflow = readFileSync(join(ROOT, ".github/workflows/deploy-workers.yml"), "utf8");
const onSection = workflow.slice(workflow.indexOf("\non:\n"), workflow.indexOf("\npermissions:\n"));

/** Text of one top-level job, up to the next job or the comment above it. */
function job(name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  expect(start, `job ${name}`).toBeGreaterThan(-1);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}\S/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

function secretsIn(text: string): Set<string> {
  return new Set([...text.matchAll(/\$\{\{\s*secrets\.([A-Z_]+)\s*\}\}/g)].map((m) => m[1]));
}

describe("Deploy Workers workflow", () => {
  it("only runs when dispatched by hand", () => {
    expect(onSection).toContain("workflow_dispatch:");
    expect(onSection).not.toMatch(/^\s{2}(push|pull_request|pull_request_target|schedule|workflow_run|repository_dispatch):/m);
    expect(workflow).toContain("if: github.repository == 'Studio344/tech-dashboard'");
  });

  it("keeps read-only repository access and no OIDC token", () => {
    expect(workflow).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(workflow).not.toContain("id-token: write");
    expect(workflow).toContain("persist-credentials: false");
  });

  it("checks the target and branch in a job with no environment and no secrets", () => {
    const check = job("check");
    expect(check).not.toContain("environment:");
    expect(secretsIn(check).size).toBe(0);
    expect(check).toContain("consumers:refs/heads/develop | bridge:refs/heads/main) ;;");
    expect(check).not.toContain("consumers:refs/heads/main");
  });

  it("runs the consumers from develop only, in their own environment", () => {
    const consumers = job("consumers");
    expect(consumers).toContain("needs: check");
    expect(consumers).toContain(
      "if: github.repository == 'Studio344/tech-dashboard' && inputs.target == 'consumers' && github.ref == 'refs/heads/develop'",
    );
    expect(consumers).toMatch(/environment:\n\s+name: cloudflare-consumers\n/);
    expect(consumers).not.toContain("cloudflare-production");
    expect(secretsIn(consumers)).toEqual(
      new Set(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "ANTHROPIC_API_KEY"]),
    );
    expect(consumers).toContain("for dir in worker-summarizer worker-body; do");
    // The consumers job never touches the bridge Worker.
    expect(consumers).not.toMatch(/cd worker &&|--prefix worker /);
  });

  it("keeps the bridge on main behind the reviewed production environment", () => {
    const bridge = job("bridge");
    expect(bridge).toContain("needs: check");
    expect(bridge).toContain(
      "if: github.repository == 'Studio344/tech-dashboard' && inputs.target == 'bridge' && github.ref == 'refs/heads/main'",
    );
    expect(bridge).toMatch(/environment:\n\s+name: cloudflare-production\n/);
    expect(secretsIn(bridge)).toEqual(
      new Set(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "DISPATCH_TOKEN"]),
    );
    expect(bridge).not.toContain("ANTHROPIC_API_KEY");
    expect(bridge).not.toMatch(/worker-summarizer|worker-body/);
  });

  it("has only the check, consumers and bridge jobs", () => {
    const jobsSection = workflow.slice(workflow.indexOf("\njobs:\n"));
    const names = [...jobsSection.matchAll(/^ {2}([a-z][a-z0-9_-]*):$/gm)].map((m) => m[1]);
    expect(names).toEqual(["check", "consumers", "bridge"]);
  });

  it("passes secrets through env and the API key through stdin only", () => {
    const secretUses = [...workflow.matchAll(/\$\{\{\s*secrets\.([A-Z_]+)\s*\}\}/g)];
    expect(new Set(secretUses.map((match) => match[1]))).toEqual(
      new Set(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "ANTHROPIC_API_KEY", "DISPATCH_TOKEN"]),
    );
    for (const line of workflow.split("\n").filter((l) => l.includes("${{ secrets."))) {
      expect(line, line).toMatch(/^\s+[A-Z_]+: \$\{\{ secrets\.[A-Z_]+ \}\}$/);
    }
    expect(workflow).toContain(
      `printf '%s' "\${ANTHROPIC_API_KEY}" | npx --no-install wrangler secret put ANTHROPIC_API_KEY`,
    );
    expect(workflow).not.toMatch(/secret put ANTHROPIC_API_KEY\s+["$]/);
    expect(workflow).not.toMatch(/set -x|echo "\$\{?ANTHROPIC_API_KEY/);
    expect(workflow).toContain(
      `printf '%s' "\${DISPATCH_TOKEN}" | npx --no-install wrangler secret put GITHUB_DISPATCH_TOKEN`,
    );
    expect(workflow).not.toMatch(/secret put GITHUB_DISPATCH_TOKEN\s+["$]/);
    expect(workflow).not.toMatch(/echo "\$\{?(GITHUB_)?DISPATCH_TOKEN/);
  });

  it("never names an Actions secret with the reserved GITHUB_ prefix", () => {
    // GitHub refuses to store secrets whose names start with GITHUB_.
    expect(workflow).not.toMatch(/secrets\.GITHUB_/);
  });

  it("stores the dispatch token only in the bridge", () => {
    expect(workflow).toContain("echo \"::error::update_dispatch_token applies to bridge only.\"");
    expect(job("bridge")).toContain("if: env.UPDATE_DISPATCH_TOKEN == 'true'");
    expect(job("bridge")).toContain("(cd worker && printf '%s'");
    expect(job("consumers")).not.toContain("DISPATCH_TOKEN");
  });

  it("is the only workflow that deploys Workers", () => {
    const dir = join(ROOT, ".github/workflows");
    for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
      if (file === "deploy-workers.yml") continue;
      expect(readFileSync(join(dir, file), "utf8"), file).not.toMatch(/wrangler (deploy|secret)/);
    }
  });
});
