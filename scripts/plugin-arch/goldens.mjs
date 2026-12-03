#!/usr/bin/env node
// Parity goldens for the TypeScript port of the mapper (plan work item B).
//
//   node scripts/plugin-arch/goldens.mjs [--out DIR] [--check]
//
// Runs the Go mapper's checking projection (vibelangmapper.Project with
// FileContextOf, through typescript/tsc/cmd/vibelang-goldens) over every
// .vibe/.vibex input under typescript/vibelang/cases/, the ts-mapper test
// fixtures, and the mapper's Go fuzz corpus. It writes one JSON per input to
// artifacts/plugin-arch/goldens/<relative path>.json as
// { text, extension, segments, diagnostics, supplemental } and index.json
// with counts and a sha256 per golden. --check regenerates into memory and
// fails when any committed golden differs.
//
// VIBELANG_GOLDENS_BINARY names a prebuilt vibelang-goldens; otherwise it is
// built into .cache/bin.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const check = args.includes('--check');
const outIndex = args.indexOf('--out');
const out = outIndex >= 0 ? resolve(args[outIndex + 1]) : join(root, 'artifacts/plugin-arch/goldens');

const sourceRoots = ['typescript/vibelang/cases', 'packages/ts-mapper/test'];
const fuzzRoot = 'typescript/tsc/internal/vibelangmapper/testdata/fuzz';

function walk(dir, keep, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.cache') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, keep, found);
    else if (entry.isFile() && keep(entry.name)) found.push(path);
  }
  return found;
}

export function inputs() {
  const requests = [];
  for (const sourceRoot of sourceRoots) {
    for (const path of walk(join(root, sourceRoot), (name) => /\.vibex?$/.test(name))) {
      requests.push({ path });
    }
  }
  for (const path of walk(join(root, fuzzRoot), () => true)) {
    requests.push({ path, fuzz: true, name: `${path}.vibe` });
  }
  return requests.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function binary() {
  if (process.env.VIBELANG_GOLDENS_BINARY) return process.env.VIBELANG_GOLDENS_BINARY;
  const built = join(root, '.cache/bin/vibelang-goldens');
  const result = spawnSync('go', ['build', '-trimpath', '-o', built, './cmd/vibelang-goldens'], {
    cwd: join(root, 'typescript/tsc'),
    env: { ...process.env, CGO_ENABLED: '0' },
    stdio: 'inherit',
  });
  if (result.status !== 0) throw new Error('goldens: go build ./cmd/vibelang-goldens failed');
  return built;
}

async function project(requests) {
  const child = spawn(binary(), [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const results = [];
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const done = (async () => {
    for await (const line of lines) results.push(JSON.parse(line));
  })();
  for (const request of requests) {
    if (!child.stdin.write(`${JSON.stringify(request)}\n`)) {
      await new Promise((ok) => child.stdin.once('drain', ok));
    }
  }
  child.stdin.end();
  const status = await new Promise((ok) => child.on('close', ok));
  await done;
  if (status !== 0 || results.length !== requests.length) {
    throw new Error(`goldens: vibelang-goldens exited ${status} after ${results.length}/${requests.length} inputs`);
  }
  return results;
}

const posix = (path) => path.split(sep).join('/');

async function main() {
  const requests = inputs();
  const results = await project(requests);
  const files = {};
  const totals = { inputs: 0, vibe: 0, vibex: 0, fuzz: 0, withDiagnostics: 0, withSupplemental: 0, errors: 0, bytes: 0 };
  const rendered = new Map();
  for (const [i, result] of results.entries()) {
    const request = requests[i];
    const rel = posix(relative(root, request.path));
    totals.inputs++;
    if (request.fuzz) totals.fuzz++;
    else if (rel.endsWith('.vibex')) totals.vibex++;
    else totals.vibe++;
    let golden;
    if (result.error) {
      totals.errors++;
      golden = { error: result.error };
    } else {
      const { text, extension, segments, diagnostics, supplemental } = result;
      if (diagnostics.length) totals.withDiagnostics++;
      if (supplemental.length) totals.withSupplemental++;
      golden = { text, extension, segments, diagnostics, supplemental };
    }
    const body = `${JSON.stringify(golden)}\n`;
    if (body.includes(root)) throw new Error(`goldens: ${rel} embeds the checkout path ${root}`);
    totals.bytes += Buffer.byteLength(body);
    rendered.set(`${rel}.json`, body);
    files[`${rel}.json`] = createHash('sha256').update(body).digest('hex');
  }
  const index = {
    generator: 'scripts/plugin-arch/goldens.mjs',
    oracle: 'typescript/tsc/cmd/vibelang-goldens (vibelangmapper.Project, FileContextOf)',
    positions: 'UTF-8 byte offsets',
    segment: ['virtualStart', 'virtualEnd', 'originalStart', 'originalEnd', 'kind', 'features'],
    counts: totals,
    files,
  };
  const indexBody = `${JSON.stringify(index, null, 2)}\n`;
  if (check) {
    let bad = 0;
    const committed = existsSync(join(out, 'index.json')) ? JSON.parse(readFileSync(join(out, 'index.json'), 'utf8')) : { files: {} };
    for (const [name, hash] of Object.entries(files)) {
      if (committed.files[name] !== hash) {
        bad++;
        if (bad <= 20) console.error(`goldens: ${name} differs`);
      }
    }
    for (const name of Object.keys(committed.files)) {
      if (!(name in files)) {
        bad++;
        console.error(`goldens: ${name} has no input`);
      }
    }
    console.log(`goldens: ${totals.inputs} inputs, ${bad} differ`);
    process.exit(bad ? 1 : 0);
  }
  rmSync(out, { recursive: true, force: true });
  for (const [name, body] of rendered) {
    const path = join(out, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  }
  writeFileSync(join(out, 'index.json'), indexBody);
  console.log(`goldens: wrote ${totals.inputs} goldens (${(totals.bytes / 1e6).toFixed(1)} MB) to ${posix(relative(root, out))}`);
}

await main();
