// Resolves the stock TypeScript 7 binary built with
// patches/tsgo-contentmappers-ext.patch (scripts/tsgo/build.sh).
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** The binary's file name for a platform: `tsgo` or `tsgo.exe`. */
export function binaryName(platform = process.platform) {
  return platform === 'win32' ? 'tsgo.exe' : 'tsgo';
}

/** Where scripts/tsgo/build.sh writes the binary for a platform and architecture. */
export function localBuildPath(platform = process.platform, arch = process.arch) {
  return join(here, 'native', `tsgo-${platform}-${arch}${platform === 'win32' ? '.exe' : ''}`);
}

/**
 * The per-platform prebuilt package name. Hook for later: publish
 * `vibelang-tsgo-<platform>-<arch>` packages holding `tsgo` (or `tsgo.exe`)
 * at their root and list them as optionalDependencies here.
 */
export function platformPackage(platform = process.platform, arch = process.arch) {
  return `vibelang-tsgo-${platform}-${arch}`;
}

/** Every location tsgoPath tries, in order, with where each came from. */
export function candidates(options = {}) {
  const { env = process.env, platform = process.platform, arch = process.arch } = options;
  const found = [];
  if (env.VIBELANG_TSGO) found.push({ source: 'env', path: env.VIBELANG_TSGO });
  found.push({ source: 'local', path: localBuildPath(platform, arch) });
  const resolve = options.resolve ?? createRequire(import.meta.url).resolve;
  try {
    const manifest = resolve(`${platformPackage(platform, arch)}/package.json`);
    found.push({ source: 'package', path: join(dirname(manifest), binaryName(platform)) });
  } catch {
    // Not installed; prebuilt platform packages are not published yet.
  }
  return found;
}

/**
 * The patched tsgo for this platform: $VIBELANG_TSGO, then the local build,
 * then the platform package. Throws when none exists.
 */
export function tsgoPath(options = {}) {
  const exists = options.exists ?? existsSync;
  const all = candidates(options);
  const hit = all.find(({ path }) => exists(path));
  if (hit) return hit.path;
  const { platform = process.platform, arch = process.arch } = options;
  throw new Error(
    `vibelang-tsgo: no patched tsgo for ${platform}-${arch}. Tried ${all.map((c) => c.path).join(', ')}. ` +
      `Run \`sh scripts/tsgo/build.sh\`, set VIBELANG_TSGO, or install ${platformPackage(platform, arch)}.`,
  );
}
