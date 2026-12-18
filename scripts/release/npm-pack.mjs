// npm 11 lists archives in an array. npm 12 keys them by package name.
// Keep accepting the single record used by older pack implementations.
export function packedArchive(stdout) {
  const result = JSON.parse(stdout)
  const records = typeof result?.filename === "string" ? [result] : Object.values(result ?? {})
  const [archive] = records
  if (records.length !== 1 || typeof archive?.filename !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._+-]*\.tgz$/.test(archive.filename)) {
    throw new Error("Expected one local tarball filename from npm pack --json")
  }
  return archive
}
