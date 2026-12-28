import assert from "node:assert/strict"
import {test} from "node:test"
import {mkdirSync,mkdtempSync,writeFileSync,rmSync,cpSync} from "node:fs"
import {join} from "node:path"
import {tmpdir} from "node:os"
import {createRequire} from "node:module"
import {publishedEntrypoints,compareApiIdentity} from "./api-identity.mjs"
import {checkProperty} from "./testing/property.mjs"
import {createEs5FixtureGuard} from "./testing/fixture-libraries.mjs"
const require=createRequire(new URL("../docs/tools/package.json",import.meta.url))
const stockTs=require("typescript"),fc=require("fast-check")
const {ts,assertLibraries}=createEs5FixtureGuard(stockTs,"Conditional-export fixtures")
const compilerOptions={lib:["lib.es5.d.ts"]}
const nativeOptions={...compilerOptions,strict:true,noEmit:true,types:[],module:ts.ModuleKind.Preserve,moduleResolution:ts.ModuleResolutionKind.Bundler}
function nativeIdentity(root,changed,before="fixture",after="after") {
 const consumer=join(root,"consumer.ts")
 writeFileSync(consumer,'import type {X as Before} from '+JSON.stringify(before)+';\n'+
  'import type {X as After} from '+JSON.stringify(after)+';\n'+
  'declare let before:Before; declare let after:After; before=after; after=before;\n')
 const program=ts.createProgram([consumer],nativeOptions)
 assertLibraries()
 assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d=>d.code),changed?[2322,2322]:[],
  "native assignments retain selected types and reject changed aliases in both directions")
}
function fixture(targets,fn) {
 const root=mkdtempSync(join(tmpdir(),"api-identity-conditions-"))
 const pkg=join(root,"node_modules/fixture")
 try {
  mkdirSync(pkg,{recursive:true})
  writeFileSync(join(pkg,"package.json"),JSON.stringify({name:"fixture",type:"module",exports:{".":targets}}))
  for(const name of ["first","second","third"])
   writeFileSync(join(pkg,name+".d.ts"),"export type X=string;")
  return fn(pkg,root)
 } finally {rmSync(root,{recursive:true,force:true})}
}
function check(targets) {
 fixture(targets,(pkg,root)=>{
  const expected=[...new Set([ts.ModuleKind.ESNext,ts.ModuleKind.CommonJS].map(mode=>
   ts.resolveModuleName("fixture",join(root,"consumer.ts"),{module:ts.ModuleKind.ESNext,moduleResolution:ts.ModuleResolutionKind.Bundler},ts.sys,undefined,undefined,mode).resolvedModule?.resolvedFileName
  ).filter(Boolean))].sort()
  assert.deepEqual([...new Set(Object.values(publishedEntrypoints(pkg,ts)))].sort(),expected,JSON.stringify(targets))
 })
}
test("default before types selects the first resolved condition",()=>check({default:"./first.js",types:"./second.d.ts"}))
test("types before default selects types",()=>check({types:"./second.d.ts",default:"./first.js"}))
test("import and require before types retain their selected declaration surfaces",()=>check({import:"./first.js",require:"./third.js",types:"./second.d.ts"}))
test("nested condition objects preserve declaration condition order",()=>check({import:{default:"./first.js",types:"./second.d.ts"},require:{types:"./third.d.ts",default:"./second.js"}}))
test("null conditional alternatives follow stock tsc selection",()=>check({default:null,types:"./second.d.ts"}))
test("nested and array nulls stop only the matching consumer paths",()=>{
 check({import:{default:null,types:"./first.d.ts"},require:null})
 check(["./missing.d.ts",null,"./second.d.ts"])
 check({import:null,require:"./first.d.ts",types:"./second.d.ts"})
 check({import:"./first.d.ts",default:null,types:"./second.d.ts"})
})
test("excluded declarations stay private while reachable missing entries fail closed",()=>{
 fixture("./first.d.ts",(pkg,root)=>{
  const writeExports=exports=>writeFileSync(join(pkg,"package.json"),JSON.stringify({name:"fixture",exports}))
  const visible={".":"./first.d.ts"}
  writeExports({...visible,"./private":{default:null,types:"./second.d.ts"},
   "./hidden/*":{default:null,types:"./*.d.ts"},"./empty/*":{default:null,types:"./absent/*.d.ts"}})
  assert.deepEqual(publishedEntrypoints(pkg,ts),{".":join(pkg,"first.d.ts")})
  const after=join(root,"node_modules/after");cpSync(pkg,after,{recursive:true})
  writeFileSync(join(after,"second.d.ts"),"export type X=number;")
  assert.equal(guardedCompare(pkg,after).identical,true)
  for(const target of ["./missing.d.ts",{browser:null,default:"./missing.d.ts"},{import:null,require:"./missing.d.ts"},
   {import:"./first.d.ts",require:"./missing.d.ts"}]){
   writeExports({...visible,"./broken":target})
   assert.ok(Object.values(publishedEntrypoints(pkg,ts)).includes(join(pkg,"missing.d.ts")))
   const result=guardedCompare(pkg,pkg)
   assert.equal(result.identical,false,JSON.stringify(result))
   assert.equal(result.comparisonComplete,false,JSON.stringify(result))
   assert.ok(result.environmentDiagnostics.some(d=>d.blocking&&d.diagnostic.includes("missing.d.ts")),JSON.stringify(result))
  }
 })
})
test("an absent earlier target still permits a later resolvable condition",()=>check({default:"./missing.js",types:"./second.d.ts"}))
test("selected semantic changes fail while unreachable types changes pass",()=>{
 fixture({default:"./first.js",types:"./second.d.ts"},(pkg,root)=>{
  const after=join(root,"node_modules/after");cpSync(pkg,after,{recursive:true})
  writeFileSync(join(after,"second.d.ts"),"export type X=boolean;")
  assert.equal(guardedCompare(pkg,after).identical,true)
  nativeIdentity(root,false)
  writeFileSync(join(after,"first.d.ts"),"export type X=number;")
  const result=guardedCompare(pkg,after)
  assert.equal(result.comparisonComplete,true,JSON.stringify(result))
  assert.ok(result.typeDifferences.some(d=>d.export==="X"),JSON.stringify(result))
  nativeIdentity(root,true)
 })
})
test("property: ordered conditional candidates match stock tsc",async()=>{
 await checkProperty(fc,{
  name:"api-identity-conditional-object-order",
  rule:"Published names and types come from the entrypoint TypeScript resolves. An earlier matching export condition can shadow a later types condition.",
  command:"node --test scripts/api-identity-conditions.test.mjs",
  arbitrary:fc.record({defaultFirst:fc.boolean(),branch:fc.constantFrom("default","import","require"),missing:fc.boolean()}),
  numRuns:24,
  check:({defaultFirst,branch,missing})=>{
   const conditional=[branch,missing?"./missing.js":"./first.js"],typed=["types","./second.d.ts"]
   check(Object.fromEntries(defaultFirst?[conditional,typed]:[typed,conditional]))
  }
 })
})


test("published source exports resolve mirrored sidecars without hiding real changes",()=>{
 for(const inherited of [false,true]){
  fixture({types:"./src/value.vibe",default:"./lib/value.js"},(pkg,root)=>{
   mkdirSync(join(pkg,"src"),{recursive:true})
   mkdirSync(join(pkg,".cache/types/src"),{recursive:true})
   writeFileSync(join(pkg,"src/value.vibe"),"export effect function neverParseThis() { try sleep(1) }")
   writeFileSync(join(pkg,".cache/types/src/value.d.vibe.ts"),"export type X=string;")
   if(inherited){
    writeFileSync(join(pkg,"base.json"),JSON.stringify({vibe:{sidecarDir:".cache/types"}}))
    writeFileSync(join(pkg,"tsconfig.json"),JSON.stringify({extends:"./base.json",compilerOptions:{rootDirs:[".",".cache/types"]}}))
   }else writeFileSync(join(pkg,"tsconfig.json"),JSON.stringify({compilerOptions:{rootDirs:[".",".cache/types"]},vibe:{sidecarDir:".cache/types"}}))
   const after=join(root,"node_modules/after");cpSync(pkg,after,{recursive:true})
   assert.ok(Object.keys(publishedEntrypoints(pkg,ts)).length>0)
   for(const [a,b]of [[pkg,pkg],[pkg,after]]){
    const result=guardedCompare(a,b)
    assert.equal(result.identical,true,JSON.stringify(result))
   }
   nativeIdentity(root,false,"./node_modules/fixture/.cache/types/src/value.d.vibe.ts","./node_modules/after/.cache/types/src/value.d.vibe.ts")
   writeFileSync(join(after,".cache/types/src/value.d.vibe.ts"),"export type X=number;")
   const changed=guardedCompare(pkg,after)
   assert.equal(changed.comparisonComplete,true,JSON.stringify(changed))
   assert.ok(changed.typeDifferences.some(d=>d.export==="X"),JSON.stringify(changed))
   nativeIdentity(root,true,"./node_modules/fixture/.cache/types/src/value.d.vibe.ts","./node_modules/after/.cache/types/src/value.d.vibe.ts")
  })
 }
})

function guardedCompare(before,after) {
 const result=compareApiIdentity(ts,before,after,{compilerOptions})
 assertLibraries()
 return result
}

test("conditional-export fixture libraries retain native missing BigInt errors",()=>{
 fixture({types:"./first.d.ts"},(pkg,root)=>{
  writeFileSync(join(pkg,"first.d.ts"),"export type X=BigInt;")
  const after=join(root,"node_modules/after");cpSync(pkg,after,{recursive:true})
  const program=ts.createProgram([join(pkg,"first.d.ts")],nativeOptions)
  assertLibraries()
  assert.ok(ts.getPreEmitDiagnostics(program).some(d=>d.code===2583))
  const result=guardedCompare(pkg,after)
  assert.equal(result.comparisonComplete,false)
  assert.equal(result.identical,false)
  assert.equal(result.environmentDiagnostics.filter(d=>/TS2583/.test(d.diagnostic)).length,2,JSON.stringify(result))
  assert.ok(result.environmentDiagnostics.some(d=>d.blocking&&d.export==="X"&&/unresolved or erroneous/.test(d.diagnostic)),JSON.stringify(result))
 })
})

test("consumer mode and simultaneously active conditions select the compared pair",()=>{
 for(const sibling of ["import","development"]){
  fixture({browser:"./first.d.ts",[sibling]:"./second.d.ts",default:"./third.d.ts"},(pkg,root)=>{
   writeFileSync(join(pkg,"second.d.ts"),"export type X=number;")
   const after=join(root,"node_modules/after");cpSync(pkg,after,{recursive:true})
   writeFileSync(join(after,"package.json"),JSON.stringify({name:"after",type:"module",
    exports:{".":{[sibling]:"./second.d.ts",browser:"./first.d.ts",default:"./third.d.ts"}}}))
   const customConditions=sibling==="import"?["browser"]:["browser",sibling]
   const select=name=>ts.resolveModuleName(name,join(root,"consumer.ts"),{...nativeOptions,customConditions},
    ts.sys,undefined,undefined,ts.ModuleKind.ESNext).resolvedModule.resolvedFileName
   assert.equal(select("fixture"),join(pkg,"first.d.ts"))
   assert.equal(select("after"),join(after,"second.d.ts"))
   const result=guardedCompare(pkg,after)
   assert.ok(result.typeDifferences.some(d=>d.export==="X"&&d.entrypoint.includes("browser")),JSON.stringify(result))
  })
 }
})

test("excessive custom-condition combinations report an unavailable comparison",()=>{
 const targets=Object.fromEntries(Array.from({length:9},(_,i)=>["custom"+i,"./first.d.ts"]))
 fixture(targets,pkg=>{
  const result=guardedCompare(pkg,pkg)
  assert.equal(result.comparisonComplete,false)
  assert.match(result.environmentDiagnostics[0].diagnostic,/custom export conditions/)
 })
})
