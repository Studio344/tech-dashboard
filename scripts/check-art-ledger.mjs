/**
 * Release PR check: no drawing that main has recorded may be lost or changed
 * (data/art-motifs.json, web/src/lib/art-ledger.ts). A develop that was synced
 * from main and then put back to an empty file would do that without a
 * conflict, and every article would change its drawing.
 *
 * Usage: node scripts/check-art-ledger.mjs <ref of main>
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const PATH = "data/art-motifs.json";

/** Ids of `main` that `merged` lacks or has with another number. */
export const lostDrawings = (main, merged) => Object.keys(main).filter((id) => merged[id] !== main[id]);

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const ref = process.argv[2];
  if (!ref) throw new Error("use: node scripts/check-art-ledger.mjs <ref of main>");
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (git("ls-tree", "--name-only", ref, "--", PATH).trim() === "") {
    console.log(`OK: ${PATH} is not on main yet`);
  } else {
    const lost = lostDrawings(JSON.parse(git("show", `${ref}:${PATH}`)), JSON.parse(readFileSync(PATH, "utf8")));
    if (lost.length > 0) {
      console.error(`ERR: ${PATH} would lose or change ${lost.length} drawings that main has (${lost.slice(0, 5).join(", ")}). Take main's file.`);
      process.exitCode = 1;
    } else {
      console.log(`OK: ${PATH} keeps every drawing of main`);
    }
  }
}
