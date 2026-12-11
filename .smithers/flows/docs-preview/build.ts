import { execFileSync, spawnSync } from "node:child_process";
import { statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Action, Flow } from "@smthrs/flow";
import { Node } from "@smthrs/plan";
import { Effect, Exit, Schema } from "effect";
import { execute } from "../host.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const payload = { commit: Schema.String };
const implementationVersion = "docs-preview-build/v2";
const Build = Action.make("docs-preview/Build", {
  implementationVersion,
  payload,
  success: Schema.String
});

const layer = Build.toLayer(({ commit }) => Effect.sync(() => {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  if (commit !== head) throw new Error(`Expected checkout at ${commit}, found ${head}`);

  const site = fileURLToPath(new URL("../../../site/", import.meta.url));
  const build = spawnSync("npm", ["run", "build"], {
    cwd: site,
    stdio: "inherit"
  });
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`Docs build failed (${build.signal ?? build.status})`);

  for (const page of ["index.html", "setup/language-plugins/index.html"]) {
    if (statSync(`${site}dist/public/${page}`).size === 0) {
      throw new Error(`Docs build produced an empty ${page}`);
    }
  }
  writeFileSync(`${site}dist/public/preview-commit.txt`, `${commit}\n`);
  writeFileSync(`${site}dist/public/_headers`, "/*\n  X-Robots-Tag: noindex\n");
  return commit;
}), { implementationVersion });

const preview = Flow.make("docs-preview-build", {
  description: "Build the development docs and record the source commit.",
  payload,
  success: Schema.String,
  body: Node.capture({ action: Build.name, implementationVersion }, (input) => Build.call(input))
});

const commit = process.argv[2];
if (!commit) throw new Error("Pass the source commit SHA");
const exit = await execute(preview, layer, { commit }, { memory: true });
if (Exit.isFailure(exit)) throw new Error(String(exit.cause));
