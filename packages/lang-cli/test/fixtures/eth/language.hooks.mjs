// Hooks of the eth slice: the EIP-55 `checksum` literal hook, the scripted `solidity` / `vyper` loaders and the
// `abi` loader for human-readable signatures.
// No test runs solc or vyper: the loaders return a fixed artifact, or a fixed diagnostic when the body asks for one
// with a `// scripted-error: <line>:<column> <text>` comment (as eth-lang's own tests script its Compiler service).
import { splitTrailingComment } from "vibelang-lang/scan"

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

// Like eth-lang's Compiler, the Solidity loader compiles the body wrapped on its first line
// (`pragma solidity ^0.8.20; contract <Name> {<body>}`), so compiler lines equal body lines and first-line columns
// are shifted by the wrapper: it reports them shifted and returns the wrapper's width as `prefixLength`.
function scripted(language) {
  return (input) => {
    const prefixLength = language === "solidity" ? `pragma solidity ^0.8.20; contract ${input.declaration ?? "C"} {`.length : 0
    const marker = /\/\/ scripted-error: (\d+):(\d+) (.*)/.exec(input.text), line = Number(marker?.[1])
    if (marker) return { value: null, prefixLength, diagnostics: [{ line, column: Number(marker[2]) + (line === 1 ? prefixLength : 0), category: "error", code: language === "solidity" ? "SOL" : "VYP", text: marker[3] }] }
    return { value: { abi: [], bytecode: "0x00", deployedBytecode: "0x00" }, prefixLength }
  }
}

export const solidity = scripted("solidity")
export const vyper = scripted("vyper")

// Human-readable ABI signatures, as eth-lang's `abi` form reads them (its parser is Voltaire's parseHumanReadable;
// this is the subset without structs): function, event, error, constructor, fallback and receive.
const ELEMENTARY = /^(?:address|bool|string|bytes(?:[1-9]|[12][0-9]|3[0-2])?|u?int(?:8|16|24|32|40|48|56|64|72|80|88|96|104|112|120|128|136|144|152|160|168|176|184|192|200|208|216|224|232|240|248|256)?|function)$/
const MUTABILITY = ["pure", "view", "nonpayable", "payable"]
const normalize = (s) => s.replace(/\s+/g, " ").replace(/\s*([(,;{}])\s*/g, "$1").replace(/\s+\)/g, ")").trim()
function close(s, open) {
  for (let i = open, depth = 0; i < s.length; i++) if (s[i] === "(") depth++; else if (s[i] === ")" && --depth === 0) return i
  throw new Error(`Unbalanced parentheses in "${s}"`)
}
function split(list) {
  const parts = []
  let depth = 0, start = 0
  for (let i = 0; i < list.length; i++) {
    if (list[i] === "(") depth++
    else if (list[i] === ")") depth--
    else if (list[i] === "," && depth === 0) (parts.push(list.slice(start, i)), (start = i + 1))
  }
  if (parts.length || list.slice(start).trim()) parts.push(list.slice(start))
  return parts.map((p) => p.trim())
}
function param(raw, indexed) {
  let type, rest
  if (raw.startsWith("(") || raw.startsWith("tuple(")) {
    const open = raw.indexOf("("), end = close(raw, open), m = /^((?:\[(?:[1-9]\d*)?\])*)(.*)$/.exec(raw.slice(end + 1))
    type = { type: `tuple${m[1]}`, components: split(raw.slice(open + 1, end)).map((p) => param(p, false)) }
    rest = m[2].trim()
  } else {
    const t = raw.replace(/^address payable/, "address"), space = t.indexOf(" ")
    const m = /^([a-zA-Z$_][\w$]*)((?:\[(?:[1-9]\d*)?\])*)$/.exec(space < 0 ? t : t.slice(0, space))
    if (!m || !ELEMENTARY.test(m[1])) throw new Error(`Invalid type in "${raw}"`)
    type = { type: `${m[1] === "uint" ? "uint256" : m[1] === "int" ? "int256" : m[1]}${m[2]}` }
    rest = space < 0 ? "" : t.slice(space + 1)
  }
  for (const word of rest ? rest.split(" ") : []) {
    if (word === "indexed" && indexed) type.indexed = true
    else if (["memory", "calldata", "storage"].includes(word)) continue
    else if (type.name === undefined && /^[a-zA-Z$_][\w$]*$/.test(word)) type.name = word
    else throw new Error(`Unexpected "${word}" in parameter "${raw}"`)
  }
  return type
}
function signature(source) {
  const sig = normalize(source), space = sig.search(/[ (]/), keyword = space < 0 ? sig : sig.slice(0, space), body = space < 0 ? "" : sig.slice(space).trim()
  const open = body.indexOf("(")
  if (open < 0) throw new Error(`Missing "(" in "${source}"`)
  const end = close(body, open), name = body.slice(0, open).trim(), inputs = (indexed) => split(body.slice(open + 1, end)).map((p) => param(p, indexed))
  let tail = body.slice(end + 1).trim()
  if (keyword === "function") {
    let outputs = []
    const ret = tail.search(/(?:^| )returns ?\(/)
    if (ret >= 0) {
      const o = tail.indexOf("(", ret), c = close(tail, o)
      outputs = split(tail.slice(o + 1, c)).map((p) => param(p, false))
      tail = tail.slice(0, ret).trim()
    }
    const words = tail ? tail.split(" ") : []
    if (words.some((w) => !MUTABILITY.includes(w) && w !== "external" && w !== "public")) throw new Error(`Unexpected modifier in "${source}"`)
    return { type: "function", name, stateMutability: words.find((w) => MUTABILITY.includes(w)) ?? "nonpayable", inputs: inputs(false), outputs }
  }
  if (keyword === "event") return { type: "event", name, inputs: inputs(true), ...(tail === "anonymous" && { anonymous: true }) }
  if (keyword === "error") return { type: "error", name, inputs: inputs(false) }
  if (keyword === "constructor") return { type: "constructor", stateMutability: tail.includes("payable") ? "payable" : "nonpayable", inputs: inputs(false) }
  if (keyword === "fallback" || keyword === "receive") return keyword === "receive" ? { type: "receive", stateMutability: "payable" } : { type: "fallback", stateMutability: tail.includes("payable") ? "payable" : "nonpayable" }
  throw new Error(`Unknown signature kind "${keyword}"`)
}

/** The `abi` loader: inline signatures (one per line or `;`), or a JSON ABI file named by `abi X from "./x.json"`. */
export async function abi(input) {
  if (input.path !== undefined) {
    const { readFile } = await import("node:fs/promises")
    const parsed = JSON.parse(await readFile(input.path, "utf8")), items = Array.isArray(parsed) ? parsed : parsed?.abi
    if (!Array.isArray(items)) return { value: null, diagnostics: [{ category: "error", code: "ABI", text: `${input.path} is not a JSON ABI (an array, or an object with an abi array).` }] }
    return { value: { abi: items }, inputs: [input.path] }
  }
  const items = [], diagnostics = []
  input.text.split("\n").forEach((line, i) => {
    for (const piece of splitTrailingComment(line)[0].split(";")) {
      const text = piece.trim()
      if (!text) continue
      try {
        items.push(signature(text))
      } catch {
        diagnostics.push({ line: i + 1, column: line.indexOf(text) + 1, category: "error", code: "ABI", text: `Not an ABI signature: ${text}. Write it like: function balanceOf(address owner) view returns (uint256)` })
      }
    }
  })
  return { value: diagnostics.length ? null : { abi: items }, diagnostics }
}

// The loaders' own diagnostic codes, for `vibe-lang explain SOL` (the shape of an entry of vibelang-lang/codes.json).
const scriptedNote = "In this slice the loader is scripted: it reports the error a `// scripted-error: <line>:<column> <text>` comment in the body asks for, and compiles anything else."
export const codes = {
  SOL: {
    title: "Solidity compiler error",
    explain: `Reported by the \`solidity\` loader (solc 0.8.30), which compiles the body of a \`contract\` written in Solidity, wrapped as \`pragma solidity ^0.8.20; contract <Name> {<body>}\`. The text is the compiler's own message; the position is moved from the compiled text to the language file. ${scriptedNote}`,
    bad: "contract Token solidity {\n  uint256 public n\n  // scripted-error: 2:19 ParserError: Expected ';' but got '}'\n}",
    good: "contract Token solidity {\n  uint256 public n;\n}",
  },
  VYP: {
    title: "Vyper compiler error",
    explain: `Reported by the \`vyper\` loader (vyper 0.4.3), which compiles the body of a \`contract\` whose language is \`vyper\`. The text is the compiler's own message; the position is moved from the compiled text to the language file. ${scriptedNote}`,
  },
  ABI: {
    title: "Not a human-readable ABI",
    explain: "Reported by the `abi` loader: a line of an `abi` body is not a human-readable signature (function, event, error, constructor, fallback or receive), or the file named by `from` is not a JSON ABI.",
    bad: "abi Token {\n  function balanceOf(address owner) view returns\n}",
    good: "abi Token {\n  function balanceOf(address owner) view returns (uint256)\n}",
  },
}

export default { literals: { checksum }, loaders: { solidity, vyper, abi }, codes }
