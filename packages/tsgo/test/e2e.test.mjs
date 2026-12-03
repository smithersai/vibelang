// End to end on stock TypeScript 7 + patches/tsgo-contentmappers-ext.patch,
// driven by the pure JS test mapper in test/mapper/proxy.mjs, which handles
// transform, checkFile, queryType, and transformEmit.
//
//   sh scripts/tsgo/build.sh && VIBELANG_TSGO_REQUIRE=1 node --test packages/tsgo/test/e2e.test.mjs
//
// Without a built tsgo the test skips, unless VIBELANG_TSGO_REQUIRE=1.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tsgoPath } from '../index.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));

let tsgo;
try {
  tsgo = tsgoPath();
} catch (error) {
  if (process.env.VIBELANG_TSGO_REQUIRE === '1') throw error;
}
const skip = tsgo ? false : 'no patched tsgo; run sh scripts/tsgo/build.sh (VIBELANG_TSGO_REQUIRE=1 makes this fail)';

let work;
let run;
before(() => {
  if (skip) return;
  work = mkdtempSync(join(tmpdir(), 'vibelang-tsgo-e2e-'));
  cpSync(join(here, 'fixture'), work, { recursive: true });
  const mapper = join(work, 'node_modules/vibelang-tsgo-test-mapper');
  mkdirSync(mapper, { recursive: true });
  cpSync(join(here, 'mapper/package.json'), join(mapper, 'package.json'));
  cpSync(join(here, 'mapper/proxy.mjs'), join(mapper, 'proxy.mjs'));
  cpSync(join(here, 'mapper/prelude'), join(work, 'node_modules/vibelang-ts-mapper'), { recursive: true });
  const result = spawnSync(tsgo, ['-p', '.', '--pretty', 'false', '--runExternalCode'], { cwd: work, encoding: 'utf8' });
  run = { status: result.status, out: result.stdout + result.stderr };
});
after(() => {
  if (work && process.env.KEEP !== '1') rmSync(work, { recursive: true, force: true });
});

const lines = () => run.out.split('\n').filter(Boolean);

test('tsc -p checks .vibe and // @vibe .ts through the test mapper', { skip }, () => {
  // Errors reported, outputs written: exit status 2.
  assert.equal(run.status, 2, run.out);
  // A `|>` parses only because the mapper projected the file: no syntax
  // errors in either the .vibe file or the directive-gated .ts file, and the
  // plain .ts file sees their exported types.
  assert.doesNotMatch(run.out, /TS1\d{3}/, run.out);
  assert.doesNotMatch(run.out, /directive\.ts|plain\.ts/, run.out);
});

test('checkFile replaces a TypeScript diagnostic at its .vibe position', { skip }, () => {
  const replaced = lines().filter((l) => l.includes('checkFile replaced TS2322'));
  assert.equal(replaced.length, 1, run.out);
  assert.match(replaced[0], /^src\/math\.vibe\(11,14\): error [A-Z]*9002: checkFile replaced TS2322: Type 'string' is not assignable to type 'number'\./);
  assert.doesNotMatch(run.out, /error TS2322/, run.out);
});

test('checkFile adds a warning built from a reverse queryType and projectFileNames', { skip }, () => {
  const added = lines().filter((l) => l.includes('checkFile: answer'));
  assert.equal(added.length, 1, run.out);
  assert.match(added[0], /^src\/math\.vibe\(3,14\): warning [A-Z]*9001: checkFile: answer has type number \((\d+) project files\)$/);
  assert.ok(Number(/\((\d+) project files\)/.exec(added[0])[1]) >= 3, added[0]);
});

test('transformEmit rewrites mapped declarations and leaves unmapped ones', { skip }, () => {
  const vibe = readFileSync(join(work, 'out/math.d.vibe.ts'), 'utf8');
  assert.match(vibe, /^\/\/ transformEmit: math\.d\.vibe\.ts\n/);
  assert.match(vibe, /export declare const rewritten = "declaration output renames this";/);
  assert.doesNotMatch(vibe, /__rewriteMe/);
  assert.match(vibe, /export declare const answer: number;/);
  const directive = readFileSync(join(work, 'out/directive.d.ts'), 'utf8');
  assert.match(directive, /^\/\/ transformEmit: directive\.d\.ts\n/);
  assert.match(directive, /export declare const viaDirective: string;/);
  const plain = readFileSync(join(work, 'out/plain.d.ts'), 'utf8');
  assert.doesNotMatch(plain, /transformEmit/);
  assert.match(plain, /export declare const total: number;/);
  assert.ok(!existsSync(join(work, 'out/math.js')));
});
