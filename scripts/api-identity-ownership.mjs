// Which projected files a declaration snapshot side owns.

/**
 * Whether file belongs to the side whose projected package directory is base.
 * A projection (apiProjection) mirrors the package's ancestors inside one
 * temporary directory, so a declaration for a source above the package lies
 * outside base and is still that side's own. Only node_modules directories
 * below the selected snapshot or projection belong to dependencies.
 */
export function ownsFile(base, file) {
  base = base.replaceAll("\\", "/")
  file = file.replaceAll("\\", "/")
  if (file === base) return true
  if (file.startsWith(base + "/")) return !file.slice(base.length).includes("/node_modules/")
  const scope = /^(.*\/migrate-api-projection-[^/]+)\/level-0(?:\/level-\d+)*$/.exec(base)?.[1]
  return scope !== undefined && file.startsWith(scope + "/") && !file.slice(scope.length).includes("/node_modules/")
}
