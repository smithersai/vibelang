// Verified references for benchmark-30 Categories 1-3 (15 tasks) in vibe-micro, vibe-toon, vibe-sexpr
export const REFS_1_3 = {
  "err-01-tagged-fallback": {
    micro: `err NotFound(id: string)
ef findName(id: string): string!NotFound {
 if (id === "1") return "Ada"
 fail NotFound(id)
}
pub ef run() {
 const found = findName("1") catch () => "Guest"
 const fallback = findName("99") catch () => "Guest"
 return { found, fallback }
}
`,
    toon: `err NotFound(id:string)
def findName(id:string): string!NotFound
 if id === "1": return "Ada"
 fail NotFound(id)
pub run()
 found = findName("1") catch _ => "Guest"
 fallback = findName("99") catch _ => "Guest"
 { found, fallback }
`,
    sexpr: `(err NotFound (id string))
(ef findName ((id string)) string!NotFound
 (if (== id "1") "Ada" (fail NotFound id)))
(pub run ()
 (let found (catch (findName "1") _ "Guest"))
 (let fallback (catch (findName "99") _ "Guest"))
 {found fallback})
`,
  },

  "err-02-selective-match": {
    micro: `err NotFound(id: string)
err RateLimited(retryAfter: number)
err AuthDenied(role: string)
ef callApi(kind: "nf" | "rl" | "auth"): string!(NotFound | RateLimited | AuthDenied) {
 if (kind === "nf") fail NotFound("u1")
 if (kind === "rl") fail RateLimited(5)
 fail AuthDenied("guest")
}
ef handle(kind: "nf" | "rl" | "auth"): string!AuthDenied {
 return callApi(kind) catch! (e) => match e {
  NotFound => "missing"
  RateLimited => \`retry:\${e.retryAfter}\`
  _ => fail e
 }
}
pub ef run() {
 const a = handle("nf") catch (e) => \`denied:\${e.role}\`
 const b = handle("rl") catch (e) => \`denied:\${e.role}\`
 const c = handle("auth") catch (e) => \`denied:\${e.role}\`
 return [a, b, c]
}
`,
    toon: `err NotFound(id:string) | RateLimited(retryAfter:number) | AuthDenied(role:string)
def callApi(kind:"nf"|"rl"|"auth"): string!(NotFound|RateLimited|AuthDenied)
 if kind === "nf": fail NotFound("u1")
 if kind === "rl": fail RateLimited(5)
 fail AuthDenied("guest")
def handle(kind:"nf"|"rl"|"auth"): string!AuthDenied
 callApi(kind) catch! e:
  NotFound: "missing"
  RateLimited: \`retry:\${e.retryAfter}\`
  _: fail e
pub run()
 a = handle("nf") catch e => \`denied:\${e.role}\`
 b = handle("rl") catch e => \`denied:\${e.role}\`
 c = handle("auth") catch e => \`denied:\${e.role}\`
 [a, b, c]
`,
    sexpr: `(err NotFound (id string))
(err RateLimited (retryAfter number))
(err AuthDenied (role string))
(ef callApi ((kind (| "nf" "rl" "auth"))) (! string (| NotFound RateLimited AuthDenied))
 (if (== kind "nf") (fail NotFound "u1"))
 (if (== kind "rl") (fail RateLimited 5))
 (fail AuthDenied "guest"))
(ef handle ((kind (| "nf" "rl" "auth"))) string!AuthDenied
 (catch! (callApi kind) e
  (match e
   (NotFound "missing")
   (RateLimited \`retry:\${e.retryAfter}\`)
   (_ (fail e)))))
(pub run ()
 (let a (catch (handle "nf") e \`denied:\${e.role}\`))
 (let b (catch (handle "rl") e \`denied:\${e.role}\`))
 (let c (catch (handle "auth") e \`denied:\${e.role}\`))
 [a b c])
`,
  },

  "err-03-retry-transient": {
    micro: `err Unavailable(attempt: number)
err InvalidInput(field: string)
pub ef run() {
 let transientAttempts = 0
 const flaky = ef {
  transientAttempts++
  if (transientAttempts < 3) fail Unavailable(transientAttempts)
  return \`ok-on-\${transientAttempts}\`
 }
 const okValue = try retry(flaky, { times: 3, while: (e) => e instanceof Unavailable })
 let permanentAttempts = 0
 const bad = ef {
  permanentAttempts++
  fail InvalidInput("email")
 }
 const _ignored = retry(bad, { times: 3, while: (e) => e instanceof Unavailable }) catch () => "stopped"
 return { okValue, transientAttempts, permanentAttempts }
}
`,
    toon: `err Unavailable(attempt:number) | InvalidInput(field:string)
pub run()
 transientAttempts = 0
 flaky = ef:
  transientAttempts++
  if transientAttempts < 3: fail Unavailable(transientAttempts)
  \`ok-on-\${transientAttempts}\`
 okValue = try retry(flaky, { times: 3, while: (e) => e instanceof Unavailable })
 permanentAttempts = 0
 bad = ef:
  permanentAttempts++
  fail InvalidInput("email")
 _ignored = retry(bad, { times: 3, while: (e) => e instanceof Unavailable }) catch _ => "stopped"
 { okValue, transientAttempts, permanentAttempts }
`,
    sexpr: `(err Unavailable (attempt number))
(err InvalidInput (field string))
(pub run ()
 (var transientAttempts 0)
 (let flaky (eblock
  (inc transientAttempts)
  (if (< transientAttempts 3) (fail Unavailable transientAttempts))
  \`ok-on-\${transientAttempts}\`))
 (let okValue (! (retry flaky {:times 3 :while (lam (e) (is e Unavailable))})))
 (var permanentAttempts 0)
 (let bad (eblock (inc permanentAttempts) (fail InvalidInput "email")))
 (let _ignored (catch (retry bad {:times 3 :while (lam (e) (is e Unavailable))}) _ "stopped"))
 {okValue transientAttempts permanentAttempts})
`,
  },

  "err-04-error-enrichment": {
    micro: `err ParseFailure(raw: string)
err ConfigError(key: string, detail: string)
ef parseIntStrict(raw: string): number!ParseFailure {
 if (!/^\\d+$/.test(raw)) fail ParseFailure(raw)
 return Number(raw)
}
ef readPort(key: string, raw: string): number!ConfigError {
 return parseIntStrict(raw) catch! (e) => { fail ConfigError(key, \`bad-int:\${e.raw}\`) }
}
pub ef run() {
 return readPort("PORT", "abc") catch (e) => ({ key: e.key, detail: e.detail })
}
`,
    toon: `err ParseFailure(raw:string) | ConfigError(key:string, detail:string)
def parseIntStrict(raw:string): number!ParseFailure
 if !/^\\d+$/.test(raw): fail ParseFailure(raw)
 Number(raw)
def readPort(key:string, raw:string): number!ConfigError
 parseIntStrict(raw) catch! e:
  fail ConfigError(key, \`bad-int:\${e.raw}\`)
pub run()
 readPort("PORT", "abc") catch e => ({ key: e.key, detail: e.detail })
`,
    sexpr: `(err ParseFailure (raw string))
(err ConfigError (key string) (detail string))
(ef parseIntStrict ((raw string)) number!ParseFailure
 (if (not (.test #/^\\d+$/ raw)) (fail ParseFailure raw))
 (Number raw))
(ef readPort ((key string) (raw string)) number!ConfigError
 (catch! (parseIntStrict raw) e (fail ConfigError key \`bad-int:\${e.raw}\`)))
(pub run ()
 (catch (readPort "PORT" "abc") e {:key e.key :detail e.detail}))
`,
  },

  "err-05-exit-inspection": {
    micro: `err Boom(code: number)
ef compute(failFlag: boolean): number!Boom {
 if (failFlag) fail Boom(500)
 return 42
}
ef audit(failFlag: boolean) {
 const outcome = try exit(compute(failFlag))
 return match outcome {
  Exit.Success(value) => { status: "ok", value }
  Exit.Failure(cause) => { status: "failed", empty: cause.reasons.length === 0 }
 }
}
pub ef run() {
 return [try audit(false), try audit(true)]
}
`,
    toon: `err Boom(code:number)
def compute(failFlag:boolean): number!Boom
 if failFlag: fail Boom(500)
 42
def audit(failFlag:boolean)
 outcome = try exit(compute(failFlag))
 match outcome:
  Exit.Success(value): { status: "ok", value }
  Exit.Failure(cause): { status: "failed", empty: cause.reasons.length === 0 }
pub run()
 [try audit(false), try audit(true)]
`,
    sexpr: `(err Boom (code number))
(ef compute ((failFlag boolean)) number!Boom
 (if failFlag (fail Boom 500) 42))
(ef audit ((failFlag boolean))
 (let outcome (! (exit (compute failFlag))))
 (match outcome
  ((Exit.Success value) {:status "ok" :value value})
  ((Exit.Failure cause) {:status "failed" :empty (== cause.reasons.length 0)})))
(pub run () [(! (audit false)) (! (audit true))])
`,
  },

  "svc-01-di-lookup": {
    micro: `err MissingKey(key: string)
svc GreetingStore { get(key: string): string!MissingKey }
const StoreLive = Layer.succeed(GreetingStore, {
 get: ef (key: string) => {
  if (key === "ada") return "Hello, Ada"
  fail MissingKey(key)
 }
})
ef greet(key: string) {
 const store = try GreetingStore
 return try store.get(key)
}
pub ef run() {
 provide StoreLive {
  const greeting = try greet("ada")
  return { greeting }
 }
}
`,
    toon: `err MissingKey(key:string)
svc GreetingStore: get(key:string): string!MissingKey
StoreLive = Layer.succeed(GreetingStore, { get: ef (key:string) => { if (key === "ada") return "Hello, Ada"; fail MissingKey(key) } })
def greet(key:string)
 store = try GreetingStore
 try store.get(key)
pub run()
 provide StoreLive:
  greeting = try greet("ada")
  { greeting }
`,
    sexpr: `(err MissingKey (key string))
(svc GreetingStore (get ((key string)) string!MissingKey))
(let StoreLive (Layer.succeed GreetingStore {:get (efn ((key string)) (if (== key "ada") "Hello, Ada" (fail MissingKey key)))}))
(ef greet ((key string))
 (let store (! GreetingStore))
 (! (store.get key)))
(pub run ()
 (provide StoreLive
  (let greeting (! (greet "ada")))
  {greeting}))
`,
  },

  "svc-02-composed-layers": {
    micro: `svc Prefix { readonly value: string }
svc Formatter { format(msg: string): string!! }
const PrefixLive = Layer.succeed(Prefix, { value: "[SYS]" })
const FormatterLive = Layer.effect(Formatter, ef {
 const p = try Prefix
 return { format: ef (msg: string) => \`\${p.value} \${msg}\` }
})
const AppLive = Layer.provideMerge(FormatterLive, PrefixLive)
pub ef run() {
 provide AppLive {
  const fmt = try Formatter
  return { formatted: try fmt.format("ready") }
 }
}
`,
    toon: `svc Prefix: readonly value:string
svc Formatter: format(msg:string): string!!
PrefixLive = Layer.succeed(Prefix, { value: "[SYS]" })
FormatterLive = Layer.effect(Formatter):
 p = try Prefix
 { format: ef (msg:string) => \`\${p.value} \${msg}\` }
AppLive = Layer.provideMerge(FormatterLive, PrefixLive)
pub run()
 provide AppLive:
  fmt = try Formatter
  { formatted: try fmt.format("ready") }
`,
    sexpr: `(svc Prefix (ro value string))
(svc Formatter (format ((msg string)) string!!))
(let PrefixLive (Layer.succeed Prefix {:value "[SYS]"}))
(let FormatterLive (Layer.effect Formatter (eblock
 (let p (! Prefix))
 {:format (efn ((msg string)) \`\${p.value} \${msg}\`)})))
(let AppLive (Layer.provideMerge FormatterLive PrefixLive))
(pub run ()
 (provide AppLive
  (let fmt (! Formatter))
  {:formatted (! (fmt.format "ready"))}))
`,
  },

  "svc-03-scoped-provide": {
    micro: `svc Tenant { readonly name: string }
ef currentTenant() { return (try Tenant).name }
pub ef run() {
 provide Tenant = { name: "prod" } {
  const before = try currentTenant()
  let inner = ""
  provide Tenant = { name: "sandbox" } { inner = try currentTenant() }
  const after = try currentTenant()
  return { before, inner, after }
 }
}
`,
    toon: `svc Tenant: readonly name:string
def currentTenant() => (try Tenant).name
pub run()
 provide Tenant = { name: "prod" }:
  before = try currentTenant()
  inner = ""
  provide Tenant = { name: "sandbox" }:
   inner = try currentTenant()
  after = try currentTenant()
  { before, inner, after }
`,
    sexpr: `(svc Tenant (ro name string))
(ef currentTenant () (get (! Tenant) name))
(pub run ()
 (provide (= Tenant {:name "prod"})
  (let before (! (currentTenant)))
  (var inner "")
  (provide (= Tenant {:name "sandbox"}) (set inner (! (currentTenant))))
  (let after (! (currentTenant)))
  {before inner after}))
`,
  },

  "svc-04-reference-default": {
    micro: `svc FeatureFlags {
 readonly beta: boolean
 static readonly defaultValue = () => ({ beta: false })
}
pub ef run() {
 const defaultBeta = (try FeatureFlags).beta
 let overrideBeta = false
 provide FeatureFlags = { beta: true } { overrideBeta = (try FeatureFlags).beta }
 return { defaultBeta, overrideBeta }
}
`,
    toon: `svc FeatureFlags:
 ro beta:boolean
 default: () => ({ beta: false })
pub run()
 defaultBeta = (try FeatureFlags).beta
 overrideBeta = false
 provide FeatureFlags = { beta: true }:
  overrideBeta = (try FeatureFlags).beta
 { defaultBeta, overrideBeta }
`,
    sexpr: `(svc FeatureFlags (ro beta boolean) (default (lam () {:beta false})))
(pub run ()
 (let defaultBeta (get (! FeatureFlags) beta))
 (var overrideBeta false)
 (provide (= FeatureFlags {:beta true}) (set overrideBeta (get (! FeatureFlags) beta)))
 {defaultBeta overrideBeta})
`,
  },

  "svc-05-test-layer-swap": {
    micro: `err CacheMiss(id: string)
svc Cache { get(id: string): string!CacheMiss }
svc Db { get(id: string): string!! }
ef loadProfile(id: string) {
 const cache = try Cache
 const db = try Db
 return cache.get(id) catch! () => try db.get(id)
}
pub ef run() {
 const dbLayer = Layer.succeed(Db, { get: ef (id: string) => \`db:\${id}\` })
 const hitLayer = Layer.succeed(Cache, { get: ef (id: string) => \`cached:\${id}\` })
 const missLayer = Layer.succeed(Cache, { get: ef (id: string) => { fail CacheMiss(id) } })
 let hitPath = ""
 let missPath = ""
 provide dbLayer {
  provide hitLayer { hitPath = try loadProfile("u1") }
  provide missLayer { missPath = try loadProfile("u1") }
 }
 return { hitPath, missPath }
}
`,
    toon: `err CacheMiss(id:string)
svc Cache: get(id:string): string!CacheMiss
svc Db: get(id:string): string!!
def loadProfile(id:string)
 cache = try Cache
 db = try Db
 cache.get(id) catch! _ => try db.get(id)
pub run()
 dbLayer = Layer.succeed(Db, { get: ef (id:string) => \`db:\${id}\` })
 hitLayer = Layer.succeed(Cache, { get: ef (id:string) => \`cached:\${id}\` })
 missLayer = Layer.succeed(Cache, { get: ef (id:string) => { fail CacheMiss(id) } })
 hitPath = ""
 missPath = ""
 provide dbLayer:
  provide hitLayer:
   hitPath = try loadProfile("u1")
  provide missLayer:
   missPath = try loadProfile("u1")
 { hitPath, missPath }
`,
    sexpr: `(err CacheMiss (id string))
(svc Cache (get ((id string)) string!CacheMiss))
(svc Db (get ((id string)) string!!))
(ef loadProfile ((id string))
 (let cache (! Cache))
 (let db (! Db))
 (catch! (cache.get id) _ (! (db.get id))))
(pub run ()
 (let dbLayer (Layer.succeed Db {:get (efn ((id string)) \`db:\${id}\`)}))
 (let hitLayer (Layer.succeed Cache {:get (efn ((id string)) \`cached:\${id}\`)}))
 (let missLayer (Layer.succeed Cache {:get (efn ((id string)) (fail CacheMiss id))}))
 (var hitPath "")
 (var missPath "")
 (provide dbLayer
  (provide hitLayer (set hitPath (! (loadProfile "u1"))))
  (provide missLayer (set missPath (! (loadProfile "u1")))))
 {hitPath missPath})
`,
  },

  "conc-01-try-all-fanout": {
    micro: `ef fetchUser() { return "Ada" }
ef fetchPerms() { return ["read", "write"] }
ef fetchQuota() { return 100 }
pub ef run() {
 const [user, perms, quota] = try.all [fetchUser(), fetchPerms(), fetchQuota()]
 return { user, perms, quota }
}
`,
    toon: `def fetchUser() => "Ada"
def fetchPerms() => ["read", "write"]
def fetchQuota() => 100
pub run()
 [user, perms, quota] = try.all [fetchUser(), fetchPerms(), fetchQuota()]
 { user, perms, quota }
`,
    sexpr: `(ef fetchUser () "Ada")
(ef fetchPerms () ["read" "write"])
(ef fetchQuota () 100)
(pub run ()
 (let [user perms quota] (all (fetchUser) (fetchPerms) (fetchQuota)))
 {user perms quota})
`,
  },

  "conc-02-try-race-cancel": {
    micro: `pub ef run() {
 let loserInterrupted = false
 const fast = ef { try sleep("5 millis"); return "fast" }
 const slow = onInterrupt(
  ef { try sleep("5 seconds"); return "slow" },
  () => sync(() => { loserInterrupted = true })
 )
 const winner = try.race [fast, slow]
 return { winner, loserInterrupted }
}
`,
    toon: `pub run()
 loserInterrupted = false
 fast = ef:
  try sleep("5 millis")
  "fast"
 slow = onInterrupt(ef { try sleep("5 seconds"); return "slow" }, () => sync(() => { loserInterrupted = true }))
 winner = try.race [fast, slow]
 { winner, loserInterrupted }
`,
    sexpr: `(pub run ()
 (var loserInterrupted false)
 (let fast (eblock (! (sleep "5 millis")) "fast"))
 (let slow (onInterrupt (eblock (! (sleep "5 seconds")) "slow") (lam () (sync (lam () (set loserInterrupted true))))))
 (let winner (race fast slow))
 {winner loserInterrupted})
`,
  },

  "conc-03-try-all-settled": {
    micro: `err BadItem(id: number)
ef work(n: number): number!BadItem {
 if (n === 20) fail BadItem(n)
 return n
}
pub ef run() {
 const exits = try.allSettled [work(10), work(20), work(30)]
 const successes: number[] = []
 let failures = 0
 for (const ex of exits) {
  match ex {
   Exit.Success(v) => successes.push(v)
   Exit.Failure => failures++
  }
 }
 return { successes, failures }
}
`,
    toon: `err BadItem(id:number)
def work(n:number): number!BadItem
 if n === 20: fail BadItem(n)
 n
pub run()
 exits = try.allSettled [work(10), work(20), work(30)]
 successes: number[] = []
 failures = 0
 for ex in exits:
  match ex:
   Exit.Success(v): successes.push(v)
   Exit.Failure: failures++
 { successes, failures }
`,
    sexpr: `(err BadItem (id number))
(ef work ((n number)) number!BadItem
 (if (== n 20) (fail BadItem n) n))
(pub run ()
 (let exits (settled (work 10) (work 20) (work 30)))
 (let (successes number[]) [])
 (var failures 0)
 (for-of ex exits
  (match ex
   ((Exit.Success v) (successes.push v))
   (Exit.Failure (inc failures))))
 {successes failures})
`,
  },

  "conc-04-for-concurrent-bounded": {
    micro: `pub ef run() {
 const items = [1, 2, 3, 4, 5, 6]
 let active = 0, peak = 0, processed = 0
 for par(2) (const item of items) {
  active++
  if (active > peak) peak = active
  try sleep("5 millis")
  processed += item > 0 ? 1 : 0
  active--
 }
 return { processed, respectedBound: peak <= 2 }
}
`,
    toon: `pub run()
 items = [1, 2, 3, 4, 5, 6]
 active = 0
 peak = 0
 processed = 0
 for par(2) item in items:
  active++
  if active > peak: peak = active
  try sleep("5 millis")
  processed += item > 0 ? 1 : 0
  active--
 { processed, respectedBound: peak <= 2 }
`,
    sexpr: `(pub run ()
 (let items [1 2 3 4 5 6])
 (var active 0)
 (var peak 0)
 (var processed 0)
 (for-par 2 item items
  (inc active)
  (if (> active peak) (set peak active))
  (! (sleep "5 millis"))
  (add= processed (if (> item 0) 1 0))
  (dec active))
 {:processed processed :respectedBound (<= peak 2)})
`,
  },

  "conc-05-fork-join-deferred": {
    micro: `pub ef run() {
 const gate = try Deferred.make<string>()
 const fiber = fork ef {
  const signal = try Deferred.await(gate)
  return \`done:\${signal}\`
 }
 try Deferred.succeed(gate, "go")
 const result = join fiber
 return { result }
}
`,
    toon: `pub run()
 gate = try Deferred.make<string>()
 fiber = fork ef { const signal = try Deferred.await(gate); return \`done:\${signal}\` }
 try Deferred.succeed(gate, "go")
 result = join fiber
 { result }
`,
    sexpr: `(pub run ()
 (let gate (! (Deferred.make<string>)))
 (let fiber (fork (eblock (let signal (! (Deferred.await gate))) \`done:\${signal}\`)))
 (! (Deferred.succeed gate "go"))
 (let result (join fiber))
 {result})
`,
  },
}
