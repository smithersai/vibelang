import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const register = new URL("../../core/run-register.mjs",import.meta.url).href
const runner = new URL("../../core/run.mjs",import.meta.url).href
function project(t) {
  const dir=mkdtempSync(join(tmpdir(),"vibe-run-"))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  function write(name,source) { const path=join(dir,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,source) }
  write("package.json",'{"type":"module"}')
  write("tsconfig.json",JSON.stringify({compilerOptions:{module:"NodeNext",target:"ES2022",strict:true,skipLibCheck:true,noEmit:true,outDir:"dist"},include:["src"]}))
  function run(entry,args=[],viaCLI=false){
    write("cli.mjs",`import {runCommand} from ${JSON.stringify(runner)};process.exitCode=await runCommand(process.argv.slice(2));`)
    const parameters=viaCLI ? ["cli.mjs",entry,...args] : ["--import",register,entry,...args]
    return spawnSync(process.execPath,parameters,{cwd:dir,encoding:"utf8"})
  }
  return {dir,write,run}
}

test("executes plain TypeScript, relative emitted names and mixed module formats",t=>{
  const {dir,write,run}=project(t)
  write("src/value.cts",'const value: number=5; export = {value,format:typeof __dirname};')
  write("src/vars.d.ts",'declare const __dirname: string; declare const process: {argv:string[]};')
  write("src/reader.mts",'import x from "./value.cjs";export const get=()=>[x.value,x.format]')
  write("src/index.ts",'import {get} from "./reader.mjs";console.log(JSON.stringify([get(),process.argv.slice(2)]));')
  const r=run("src/index.ts",["--project","space here"],true)
  assert.equal(r.status,0,r.stderr)
  assert.deepEqual(JSON.parse(r.stdout),[[5,"string"],["--project","space here"]])
  assert.equal(existsSync(join(dir,"dist")),false)
})

test("register maps stack frames to authored plugin input",t=>{
  const {write,run}=project(t)
  write("vibe.config.json",'{"plugins":["./extra.mjs"]}')
  write("extra.mjs",`export default {name:"shift",forms:["change"],transform({source}){const i=source.indexOf("change value");return {edits:i<0?[]:[{start:i,end:i+12,text:"let\\n value"}]}}}`)
  write("src/boom.vibe",'change value = 1;\nexport function fail(){\n  throw new Error("oh no")\n}\n')
  write("src/index.ts",'import {fail} from "./boom.vibe.js";fail();')
  const r=run("src/index.ts")
  assert.notEqual(r.status,0)
  assert.match(r.stderr,/boom\.vibe:3:/)
})

test("project-wide plugin diagnostics and disabled syntax prevent entry side effects", t=>{
  const {write,run}=project(t)
  write("src/index.ts",'console.log("ENTRY RAN")')
  write("src/bad.vibe","reject proof")
  const noPlugin=run("src/index.ts")
  assert.notEqual(noPlugin.status,0)
  assert.match(noPlugin.stderr,/bad\.vibe\(1,/)
  assert.equal(noPlugin.stdout,"")
  write("vibe.config.json",'{"plugins":["./guard.mjs"]}')
  write("guard.mjs",`export default {name:"guard",forms:["proof"],transform({source}){return {edits:source.includes("reject proof")?[{start:0,end:12,text:"export {}"}]:[]}},checkProject({sources}){return [...sources].filter(([,s])=>s.startsWith("reject proof")).map(([fileName])=>({fileName,start:0,length:6,message:"unproved obligation"}))}}`)
  const r=run("src/index.ts")
  assert.notEqual(r.status,0)
  assert.match(r.stderr,/bad\.vibe\(1,1\).*unproved obligation/)
  assert.equal(r.stdout,"")
})
