// Rewriter cases on the eth slice (design 5.6), shared by code-rewrite.test.mjs and the code-forms proof
// (rewriters.json). Each case is a whole .eth source and the exact lowered text after the prelude, with the
// kit diagnostics it must raise ("CODE line:column").
export const literalCases = [
  { name: "ether with decimals", source: "const a = 1.5 ether\n", lowered: "const a = 1500000000000000000n\n" },
  { name: "gwei and wei", source: "const a = 30 gwei + 7 wei\n", lowered: "const a = 30000000000n + 7n\n" },
  { name: "underscores in the number", source: "const a = 1_000 ether\n", lowered: "const a = 1000000000000000000000n\n" },
  { name: "eighteen decimals is the most ether takes", source: "const a = 0.000000000000000001 ether\n", lowered: "const a = 1n\n" },
  { name: "more decimals than the unit has", source: "const a = 0.0000000000000000001 ether\n", lowered: "const a = 0n\n", diagnostics: ["LK0110 1:11"] },
  { name: "times units", source: "const t = [90 seconds, 5 minutes, 2 hours, 7 days, 2 weeks]\n", lowered: "const t = [90n, 300n, 7200n, 604800n, 1209600n]\n" },
  { name: "1.5 days is not a whole number of seconds", source: "const t = 1.5 days\n", lowered: "const t = 0n\n", diagnostics: ["LK0110 1:11"] },
  { name: "checksummed address", source: "const a = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48\n", lowered: "const a = \"0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48\"\n" },
  { name: "bad checksum", source: "const a = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB49\n", lowered: "const a = \"0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb49\"\n", diagnostics: ["LK0110 1:11"] },
  { name: "all-lowercase address skips the checksum", source: "const a = 0x00000000000000000000000000000000000000a1\n", lowered: "const a = \"0x00000000000000000000000000000000000000a1\"\n" },
  { name: "32-byte hash", source: "const h = 0x88E96D4537BEA4D9C05D12549907B32561D3BF31F45AAE734CDC119F13406CB6\n", lowered: "const h = \"0x88e96d4537bea4d9c05d12549907b32561d3bf31f45aae734cdc119f13406cb6\"\n" },
  { name: "other hex lengths are left alone", source: "const x = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48aa + 0xff\n", lowered: "const x = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48aa + 0xff\n" },
  { name: "a number inside a word is not a literal", source: "const x1 = 1\nconst y = x1 ether\nconst z = a.5\n", lowered: "const x1 = 1\nconst y = x1 ether\nconst z = a.5\n" },
  { name: "a unit must be a whole word", source: "const e = 1 etherish\n", lowered: "const e = 1 etherish\n" },
  { name: "strings are left alone", source: "const s = \"1 ether\" + '7 days'\n", lowered: "const s = \"1 ether\" + '7 days'\n" },
  { name: "comments are left alone", source: "// 1 ether\nconst a = 1 /* 2 ether */ + 2 // 7 days\n", lowered: "// 1 ether\nconst a = 1 /* 2 ether */ + 2 // 7 days\n" },
  { name: "regular expressions are left alone", source: "const r = /1 ether/.test(\"x\")\n", lowered: "const r = /1 ether/.test(\"x\")\n" },
  { name: "template text is left alone, its holes are rewritten", source: "const t = `1 ether is ${1 ether}`\n", lowered: "const t = `1 ether is ${1000000000000000000n}`\n" },
  { name: "nested template holes", source: "const t = `a ${`b ${2 gwei} 3 gwei`} c`\n", lowered: "const t = `a ${`b ${2000000000n} 3 gwei`} c`\n" },
]

export const statementCases = [
  {
    name: "require becomes an if/throw on its line, the condition rewritten and the rule as written",
    source: "query Q on Local (floor: bigint) {\n  require floor > 1 ether else \"floor must be above one ether\"\n  return floor\n}\n",
    lowered: "export const Q = __eth.query({ name: \"Q\", chain: Local, params: [{ name: \"floor\", type: \"bigint\", optional: false }] }, effect (floor: bigint) => {\n  if (!(floor > 1000000000000000000n)) throw new __eth.RequireFailed({ where: \"Q\", rule: \"floor > 1 ether\", message: \"floor must be above one ether\" })\n  return floor\n})\n",
  },
  {
    name: "indentation and a trailing comment are kept",
    source: "query Q {\n    require 1n > 0n else \"x\" // why\n  return 1n\n}\n",
    lowered: "export const Q = __eth.query({ name: \"Q\", params: [] }, effect () => {\n    if (!(1n > 0n)) throw new __eth.RequireFailed({ where: \"Q\", rule: \"1n > 0n\", message: \"x\" }) // why\n  return 1n\n})\n",
  },
  {
    name: "a require nested in a block is a statement too",
    source: "action A (n: bigint) {\n  if (n > 0n) {\n    require n < 10n else \"small\"\n  }\n  return n\n}\n",
    lowered: "export const A = __eth.actionType({ name: \"A\", params: [\"n\"] }, effect (sender: __eth.Address, n: bigint) => {\n  if (n > 0n) {\n    if (!(n < 10n)) throw new __eth.RequireFailed({ where: \"A\", rule: \"n < 10n\", message: \"small\" })\n  }\n  return n\n})\n",
  },
  {
    name: "a line inside a multi-line string or block comment is never a statement",
    source: "query Q {\n  const s = `\nrequire x else \"m\"\n`\n  /*\n  require y else \"n\"\n  */\n  return s\n}\n",
    lowered: "export const Q = __eth.query({ name: \"Q\", params: [] }, effect () => {\n  const s = `\nrequire x else \"m\"\n`\n  /*\n  require y else \"n\"\n  */\n  return s\n})\n",
  },
  {
    name: "a call named like the rule keyword (no space after it) is host code",
    source: "query Q {\n  require(1n)\n  return 1n\n}\n",
    lowered: "export const Q = __eth.query({ name: \"Q\", params: [] }, effect () => {\n  require(1n)\n  return 1n\n})\n",
  },
  {
    name: "a require without `else` is LK0103 on its line and lowers to its indentation",
    source: "query Q {\n  require 1n > 0n\n  return 1n\n}\n",
    lowered: "export const Q = __eth.query({ name: \"Q\", params: [] }, effect () => {\n  \n  return 1n\n})\n",
    diagnostics: ["LK0103 2:18"],
  },
  {
    name: "a require whose message is not a quoted string (a template with a hole) is LK0103 at the message",
    source: "query Q (a: bigint) {\n  require a > 0n else `low ${a}`\n  return a\n}\n",
    lowered: "export const Q = __eth.query({ name: \"Q\", params: [{ name: \"a\", type: \"bigint\", optional: false }] }, effect (a: bigint) => {\n  \n  return a\n})\n",
    diagnostics: ["LK0103 2:23"],
  },
  {
    name: "statement rules apply only in the forms they list",
    source: "const x = 1\nrequire x else \"m\"\n",
    lowered: "const x = 1\nrequire x else \"m\"\n",
  },
]
