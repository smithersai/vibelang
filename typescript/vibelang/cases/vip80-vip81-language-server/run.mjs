// run-seconds: 120 (one language server session with a 60-second request deadline)
// Opens main.vibe in the language server and prints what an editor shows:
// diagnostics for the file as written, hovers over the new forms, where a
// definition request lands, and the diagnostic for an edit that misspells a
// SQL column.
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Connection } from "../../lsp-connection.mjs"

const dir = path.dirname(fileURLToPath(import.meta.url))
const server = fileURLToPath(new URL("../../../built/local/tsc", import.meta.url))
const uri = pathToFileURL(path.join(dir, "main.vibe")).href
const source = fs.readFileSync(path.join(dir, "main.vibe"), "utf8")

const positionOf = (text, needle, offset = 0) => {
  const index = text.indexOf(needle)
  if (index < 0) throw new Error(`main.vibe has no ${JSON.stringify(needle)}`)
  const before = text.slice(0, index + offset)
  return { line: before.split("\n").length - 1, character: before.length - before.lastIndexOf("\n") - 1 }
}
const hoverText = (hover) => {
  const contents = hover?.contents
  const value = typeof contents === "string" ? contents : Array.isArray(contents) ? contents.map((c) => c.value ?? c).join("\n") : contents?.value ?? ""
  return value.replace(/\s+/g, " ").trim()
}
const codes = (items) => items.map((d) => `${d.source ?? ""}${d.code}@${d.range.start.line + 1}:${d.range.start.character + 1}`)

const connection = new Connection(server, ["--lsp", "--stdio"], dir)
try {
  const rootUri = pathToFileURL(dir).href
  await connection.request("initialize", {
    processId: process.pid,
    rootUri,
    workspaceFolders: [{ uri: rootUri, name: "case" }],
    capabilities: {
      general: { positionEncodings: ["utf-16"] },
      textDocument: {
        hover: { contentFormat: ["markdown", "plaintext"] },
        diagnostic: { dynamicRegistration: false },
        definition: { linkSupport: false }
      },
      workspace: { workspaceFolders: true, configuration: true }
    }
  })
  connection.notify("initialized", {})
  connection.notify("textDocument/didOpen", { textDocument: { uri, languageId: "vibe", version: 1, text: source } })
  const pull = async () => (await connection.request("textDocument/diagnostic", { textDocument: { uri } })).items
  const hover = async (needle, offset = 0) =>
    hoverText(await connection.request("textDocument/hover", { textDocument: { uri }, position: positionOf(source, needle, offset) }))

  console.log("diagnostics as written:", JSON.stringify(codes(await pull())))

  const rows = await hover("joinedRows =")
  console.log("sql row hover names the inferred row:", /readonly id: string & Brand<"NoteId">/.test(rows) && /readonly authorName: string \| null/.test(rows))
  const pure = await hover("image_pixel_count(header)")
  console.log("pure fn hover:", /image_pixel_count: \(hdr: .*\) => bigint/.test(pure))
  const effect = await hover("image_decode(input, header)")
  console.log("effect fn hover names its error and capability:", /ImageDecodeError/.test(effect) && /FfiCallError/.test(effect) && /FfiCapability/.test(effect))
  const schema = await hover("ImageHeader.alloc", 0)
  console.log("repr C schema hover carries the layout:", /size: 12/.test(schema) && /channels: 8/.test(schema))

  const definition = await connection.request("textDocument/definition", { textDocument: { uri }, position: positionOf(source, "image_decode(input, header)") })
  const target = Array.isArray(definition) ? definition[0] : definition
  const declared = positionOf(source, "image_decode(input: slice<u8>")
  console.log("definition of a foreign call is its declaration:", target?.uri === uri && target.range.start.line === declared.line)

  // An edit that misspells a column: the diagnostic lands inside the template.
  const edited = source.replace("SELECT n.id, n.title,", "SELECT n.id, n.titel,")
  connection.notify("textDocument/didChange", { textDocument: { uri, version: 2 }, contentChanges: [{ text: edited }] })
  const misspelled = positionOf(edited, "n.titel")
  const after = await pull()
  console.log("diagnostics after misspelling a column:", JSON.stringify(codes(after)))
  console.log("the diagnostic starts on the misspelled column:", after.length === 1 && after[0].range.start.line === misspelled.line && after[0].range.start.character === misspelled.character)
  console.log("message:", after[0]?.message)
} finally {
  await connection.close()
}
