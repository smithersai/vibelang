// Hooks of the eth slice: the EIP-55 `checksum` literal hook and the scripted `solidity` / `vyper` loaders.
// No test runs solc or vyper: the loaders return a fixed artifact, or a fixed diagnostic when the body asks for one
// with a `// scripted-error: <line>:<column> <text>` comment (as eth-lang's own tests script its Compiler service).

const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n, 0x000000000000808bn, 0x0000000080000001n,
  0x8000000080008081n, 0x8000000000008009n, 0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n,
  0x000000000000800an, 0x800000008000000an, 0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
]
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14]
const MASK = (1n << 64n) - 1n
const rot = (v, n) => n === 0 ? v : ((v << BigInt(n)) | (v >> BigInt(64 - n))) & MASK

/** Keccak-256 (Ethereum's, not SHA3-256) of the bytes, as lowercase hex. */
export function keccak256(bytes) {
  const rate = 136
  const padded = new Uint8Array(Math.ceil((bytes.length + 1) / rate) * rate)
  padded.set(bytes)
  padded[bytes.length] ^= 0x01
  padded[padded.length - 1] ^= 0x80
  const a = new Array(25).fill(0n)
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n
      for (let b = 7; b >= 0; b--) lane = (lane << 8n) | BigInt(padded[off + i * 8 + b])
      a[i] ^= lane
    }
    for (let round = 0; round < 24; round++) {
      const c = [0, 1, 2, 3, 4].map((x) => a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20])
      for (let x = 0; x < 5; x++) {
        const d = c[(x + 4) % 5] ^ rot(c[(x + 1) % 5], 1)
        for (let y = 0; y < 25; y += 5) a[x + y] ^= d
      }
      const b = new Array(25)
      for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rot(a[x + 5 * y], ROT[x + 5 * y])
      for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) a[x + 5 * y] = b[x + 5 * y] ^ (~b[((x + 1) % 5) + 5 * y] & MASK & b[((x + 2) % 5) + 5 * y])
      a[0] ^= RC[round]
    }
  }
  let hex = ""
  for (let i = 0; i < 4; i++) for (let b = 0; b < 8; b++) hex += Number((a[i] >> BigInt(8 * b)) & 0xffn).toString(16).padStart(2, "0")
  return hex
}

/** The EIP-55 spelling of an address. */
export function toChecksumAddress(address) {
  const lower = address.slice(2).toLowerCase()
  const hash = keccak256(new TextEncoder().encode(lower))
  return `0x${[...lower].map((c, i) => (/[a-f]/.test(c) && parseInt(hash[i], 16) >= 8 ? c.toUpperCase() : c)).join("")}`
}

/** `match` literal hook: a mixed-case address must carry a valid EIP-55 checksum; all-lowercase skips the check. */
export function checksum(text) {
  const body = text.slice(2)
  if (body === body.toLowerCase() || body === body.toUpperCase()) return {}
  return toChecksumAddress(text) === text ? {} : { error: `${text} is not a valid checksummed address. Fix the typo, or write it in lowercase to skip the check.` }
}

function scripted(language) {
  return (input) => {
    const marker = /\/\/ scripted-error: (\d+):(\d+) (.*)/.exec(input.text)
    if (marker) return { value: null, diagnostics: [{ line: Number(marker[1]), column: Number(marker[2]), category: "error", code: language === "solidity" ? "SOL" : "VYP", text: marker[3] }] }
    return { value: { abi: [], bytecode: "0x00", compiler: `${language} (scripted)` } }
  }
}

export const solidity = scripted("solidity")
export const vyper = scripted("vyper")

export default { literals: { checksum }, loaders: { solidity, vyper } }
