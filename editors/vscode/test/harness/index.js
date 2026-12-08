const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vscode = require("vscode")

async function waitFor(label, fn) {
  const ends = Date.now() + 20000
  while (Date.now() < ends) {
    const value = await fn()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error("Timed out waiting for " + label)
}

async function run() {
  const workspace = process.env.VIBELANG_TEST_WORKSPACE
  const extension = vscode.extensions.getExtension("vibelang.vibelang")
  if (process.env.VIBELANG_TEST_PASS === "untrusted") {
    // D79; docs/user/src/setup/vscode.md §3. Let VS Code gate activation;
    // calling activate() on a mock cannot test this security boundary.
    assert(!vscode.workspace.isTrusted, "VS Code did not enter Restricted Mode")
    const document = await vscode.workspace.openTextDocument(
      vscode.Uri.file(path.join(workspace || vscode.workspace.workspaceFolders[0].uri.fsPath, "main.vibe"))
    )
    await vscode.window.showTextDocument(document)
    await vscode.commands.executeCommand("vscode.executeHoverProvider", document.uri, document.positionAt(0))
    const extension = vscode.extensions.getExtension("vibelang.vibelang")
    assert(!extension?.isActive, "VibeLang activated in an untrusted workspace")
    assert(
      !(await vscode.commands.getCommands(true)).includes("vibelang.restartServer"),
      "server command registered in Restricted Mode"
    )
    assert(
      !fs.existsSync(process.env.VIBELANG_TEST_SERVER_MARKER),
      "untrusted workspace executed its compiler"
    )
    console.log("ok   trust: Restricted Mode prevents activation and compiler execution")
    return
  }
  assert.ok(extension, "VSIX is installed")
  await extension.activate()
  const file = vscode.Uri.file(path.join(workspace, "main.vibe"))
  const doc = await vscode.workspace.openTextDocument(file)
  await vscode.window.showTextDocument(doc)
  assert.equal(doc.languageId, "vibe")
  const diagnostics = await waitFor("source diagnostics", () => {
    const items = vscode.languages.getDiagnostics(file)
    return items.some((d) => String(d.code?.value ?? d.code) === "2322") && items
  })
  assert.deepEqual(
    diagnostics.map((d) => d.range.start.line),
    [1]
  )
  const hovers = await vscode.commands.executeCommand(
    "vscode.executeHoverProvider",
    file,
    new vscode.Position(0, 13)
  )
  assert.ok(hovers.some((h) => h.contents.some((c) => (c.value ?? c).includes("number"))))
  if (process.env.VIBELANG_TEST_PASS === "typescript-off") {
    const tsFile = vscode.Uri.file(path.join(workspace, "plain.ts"))
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(tsFile))
    await waitFor("TS diagnostics", () =>
      vscode.languages.getDiagnostics(tsFile).some((d) => String(d.code?.value ?? d.code) === "2322")
    )
  }
}
module.exports = { run }
