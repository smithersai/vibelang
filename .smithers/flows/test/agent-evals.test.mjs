import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { evalsDir } from "../../evals/agent-evals/lib.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const smthrs = path.join(repo, ".smithers/node_modules/.bin/smthrs");
const smithersRoot = path.join(repo, ".smithers");

function evalEnv(extra = {}) {
  return {
    ...process.env,
    ...extra
  };
}

function runSmthrs(args, env) {
  return new Promise((resolve) => {
    execFile(process.execPath, [smthrs, ...args], {
      cwd: repo,
      env: evalEnv(env),
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      timeout: 180_000
    }, (error, stdout, stderr) => resolve({ status: error ? error.code ?? error.signal : 0, stdout, stderr }));
  });
}

async function evaluate(fixtures, name) {
  const dir = mkdtempSync(path.join(os.tmpdir(), `agent-evals-${name}-`));
  try {
    const file = path.join(dir, "run.json");
    const run = await runSmthrs(["eval", "run", "agent-evals", "--root", smithersRoot, "--output", file, "--format", "json"],
      { AGENT_EVALS_FIXTURES_DIR: fixtures });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    return await runSmthrs(["eval", "compare", file, "--root", smithersRoot, "--format", "json"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function brokenFixtures(t, edit) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agent-evals-fixtures-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(path.join(repo, "scripts/agent-evals"), dir, { recursive: true });
  edit(dir);
  return dir;
}

test("scripts/agent-evals/run.mjs is retired and smthrs eval discovers both suites (#466)", async () => {
  assert.equal(existsSync(path.join(evalsDir(repo), "run.mjs")), false);
  const res = await runSmthrs(["eval", "list", "--root", smithersRoot, "--format", "json"]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const names = JSON.parse(res.stdout).suites.map((s) => s.name).sort();
  assert.ok(names.includes("agent-evals"), `missing agent-evals in ${names}`);
  assert.ok(names.includes("agent-evals-live"), `missing agent-evals-live in ${names}`);
});

// Every run writes .smithers/.flows. Runs that start together on a clean checkout race to create its score store.
describe("agent-evals against its committed baseline (#466)", { concurrency: false }, () => {
  test("the committed references pass and the untouched bases fail", async () => {
    const compared = await evaluate(path.join(repo, "scripts/agent-evals"), "committed");
    assert.equal(compared.status, 0, compared.stdout + compared.stderr);
    assert.equal(JSON.parse(compared.stdout).verdict._tag, "Passed");
  });

  test("a reference that retries once fails the comparison", async (t) => {
    const fixtures = brokenFixtures(t, (dir) => {
      const reference = path.join(dir, "tasks/retry/reference/profile.vibe");
      writeFileSync(reference, readFileSync(reference, "utf8").replace("times: 3", "times: 1"), "utf8");
    });
    const compared = await evaluate(fixtures, "reference");
    assert.equal(compared.status, 1, compared.stdout + compared.stderr);
    assert.match(compared.stdout + compared.stderr, /retry\/reference/);
  });

  test("a base that already retries fails the comparison", async (t) => {
    const fixtures = brokenFixtures(t, (dir) =>
      cpSync(path.join(dir, "tasks/retry/reference/profile.vibe"), path.join(dir, "sample/src/profile.vibe")));
    const compared = await evaluate(fixtures, "base");
    assert.equal(compared.status, 1, compared.stdout + compared.stderr);
    assert.match(compared.stdout + compared.stderr, /retry\/base/);
  });
});

test("agent-evals-live runs end-to-end with a stubbed claude CLI on PATH spending nothing (#466)", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agent-evals-live-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stubBin = path.join(dir, "bin");
  mkdirSync(stubBin, { recursive: true });
  const claudeStub = path.join(stubBin, "claude");
  writeFileSync(claudeStub, '#!/bin/sh\necho \'{"type":"result","subtype":"stub"}\'\nexit 0\n', "utf8");
  chmodSync(claudeStub, 0o755);

  const outFile = path.join(dir, "live.json");
  const res = await runSmthrs(
    ["eval", "run", "agent-evals-live", "--root", smithersRoot, "--output", outFile, "--format", "json"],
    {
      PATH: `${stubBin}:${process.env.PATH ?? ""}`,
      AGENT_EVALS_AGENTS: "claude",
      AGENT_EVALS_TASKS: "retry",
      AGENT_EVALS_CONDITIONS: "without",
      AGENT_EVALS_DIR: path.join(dir, "work")
    }
  );
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.suite, "agent-evals-live");
  assert.equal(parsed.cases.length, 1);
  assert.equal(parsed.cases[0].case, "retry/claude/without");
  assert.equal(parsed.cases[0].observations[0].score, 0);
});
