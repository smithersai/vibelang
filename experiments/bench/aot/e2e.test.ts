import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const bun = process.execPath;
const compiler = process.env.VIBELANG_TSC_BIN;
const interop = join(import.meta.dir, "interop-fixtures", "effect4-interop.ts");
const interopStdout = JSON.stringify({
  effect: "4.1.6",
  cold: {
    results: [18, 42],
    events: [2, 6].flatMap(base => [
      `layer:${base}`, `release child:${base}`, `release inner:${base}`, `release layer:${base}`, `release outer:${base}`,
    ]),
  },
  race: {
    result: "winner",
    events: ["sleep started", "sleep interrupted", "AOT interrupted", "release inner", "release outer"],
  },
}) + "\n";

function inScratch(check: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "vibelang-aot-bun-e2e-"));
  try {
    check(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function run(cmd: string[], cwd: string, timeout = 15_000) {
  const result = Bun.spawnSync({ cmd, cwd, stdout: "pipe", stderr: "pipe", timeout });
  const stdout = result.stdout.toString();
  const stderr = result.stderr.toString();
  expect(result.exitCode, `${cmd.join(" ")}\n${stdout}${stderr}`).toBe(0);
  return stdout;
}

test("Effect 4.1.6 interop under interpreted Bun", () => {
  inScratch(dir => expect(run([bun, "--no-install", "--no-env-file", "run", interop], dir)).toBe(interopStdout));
}, 20_000);

test("Effect 4.1.6 interop in a trimmed standalone Bun executable", () => {
  inScratch(dir => {
    const executable = join(dir, "effect4-interop");
    run([bun, "compile", "--trim", interop, "--outfile", executable], dir, 90_000);
    expect(run([executable], dir)).toBe(interopStdout);
  });
}, 110_000);

for (const fixture of ["hello", "bench_suite"]) {
  test.skipIf(!compiler)(`prebuilt VibeLang CLI compiles and runs ${fixture}.vibe`, () => {
    inScratch(dir => {
      const executable = join(dir, fixture);
      run([
        resolve(compiler!), "aot", join(import.meta.dir, `${fixture}.vibe`), "--target=bun",
        "--bun", bun, "--threads", "1", "--outfile", executable,
      ], dir, 90_000);
      const stdout = run([executable], dir);
      if (fixture === "hello") {
        expect(stdout).toBe("Hello, VibeLang!\n");
        return;
      }
      expect(Array.from(stdout.matchAll(/ chk= (-?\d+)(?: released= (\d+))?$/gm), match => match[0])).toEqual([
        " chk= 2489603", " chk= 600000", " chk= 600000", " chk= 39000145", " chk= 627148710",
        " chk= 350600594 released= 200000", " chk= 648330048", " chk= 810412560",
      ]);
    });
  }, 110_000);
}
