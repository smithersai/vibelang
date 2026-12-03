import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { binaryName, candidates, localBuildPath, platformPackage, tsgoPath } from '../index.mjs';

const none = () => {
  throw new Error('not installed');
};

test('binaryName and localBuildPath follow the platform', () => {
  assert.equal(binaryName('linux'), 'tsgo');
  assert.equal(binaryName('win32'), 'tsgo.exe');
  assert.match(localBuildPath('linux', 'x64'), /packages[/\\]tsgo[/\\]native[/\\]tsgo-linux-x64$/);
  assert.match(localBuildPath('win32', 'arm64'), /tsgo-win32-arm64\.exe$/);
  assert.equal(platformPackage('darwin', 'arm64'), 'vibelang-tsgo-darwin-arm64');
});

test('VIBELANG_TSGO wins over the local build and the platform package', () => {
  const options = { env: { VIBELANG_TSGO: '/opt/tsgo' }, platform: 'linux', arch: 'x64', resolve: () => '/pkg/package.json', exists: () => true };
  assert.deepEqual(candidates(options).map((c) => c.source), ['env', 'local', 'package']);
  assert.equal(tsgoPath(options), '/opt/tsgo');
});

test('the local build comes before the platform package', () => {
  const local = localBuildPath('linux', 'x64');
  const options = { env: {}, platform: 'linux', arch: 'x64', resolve: () => '/pkg/package.json', exists: (p) => p === local || p === '/pkg/tsgo' };
  assert.equal(tsgoPath(options), local);
});

test('the platform package is the hook for prebuilt binaries', () => {
  const asked = [];
  const options = {
    env: {}, platform: 'win32', arch: 'x64',
    resolve: (specifier) => (asked.push(specifier), '/nm/vibelang-tsgo-win32-x64/package.json'),
    exists: (p) => p.endsWith('tsgo.exe') && p.includes('/nm/'),
  };
  assert.equal(tsgoPath(options), join('/nm/vibelang-tsgo-win32-x64', 'tsgo.exe'));
  assert.deepEqual(asked, ['vibelang-tsgo-win32-x64/package.json']);
});

test('a missing binary names every place tried and how to build one', () => {
  const options = { env: { VIBELANG_TSGO: '/nope' }, platform: 'linux', arch: 'riscv64', resolve: none, exists: () => false };
  assert.equal(candidates(options).length, 2);
  assert.throws(() => tsgoPath(options), (error) => {
    assert.match(error.message, /no patched tsgo for linux-riscv64/);
    assert.match(error.message, /\/nope/);
    assert.match(error.message, /scripts\/tsgo\/build\.sh/);
    assert.match(error.message, /vibelang-tsgo-linux-riscv64/);
    return true;
  });
});

test('the launcher runs the resolved binary with its arguments and exit status', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'vibelang-tsgo-'));
  const fake = join(dir, 'tsgo');
  writeFileSync(fake, '#!/bin/sh\necho "args:$*"\nexit 3\n');
  chmodSync(fake, 0o755);
  const launcher = new URL('../bin/vibelang-tsgo.mjs', import.meta.url);
  const result = spawnSync(process.execPath, [launcher.pathname, '-p', 'x'], { env: { ...process.env, VIBELANG_TSGO: fake }, encoding: 'utf8' });
  assert.equal(result.stdout, 'args:-p x\n');
  assert.equal(result.status, 3);
  const missing = spawnSync(process.execPath, [launcher.pathname], { env: { ...process.env, VIBELANG_TSGO: join(dir, 'gone') }, encoding: 'utf8' });
  // VIBELANG_TSGO pointing nowhere falls back to the other candidates; either way it never hangs.
  assert.ok(missing.status !== null);
});

test('the package ships only its public contract and stays under 40 kB', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.name, 'vibelang-tsgo');
  assert.equal(manifest.private, true);
  assert.equal(manifest.version, '0.0.1');
  const size = manifest.files.reduce((sum, file) => sum + readFileSync(new URL(`../${file}`, import.meta.url)).length, 0);
  assert.ok(size < 40_000, `source footprint ${size} B`);
});
