// Verified references for benchmark-30 Categories 4-6 (15 tasks) in vibe-micro, vibe-toon, vibe-sexpr
export const REFS_4_6 = {
  "res-01-scoped-acquire-release": {
    micro: `err WorkFailed(reason: string)
ef withHandle(name: string, shouldFail: boolean, log: string[]): string!WorkFailed {
 return try scoped(ef {
  const h = try acquireRelease(
   ef { log.push(\`acquire:\${name}\`); return name },
   (id) => sync(() => { log.push(\`release:\${id}\`) })
  )
  if (shouldFail) fail WorkFailed("boom")
  log.push(\`use:\${h}\`)
  return h
 })
}
pub ef run() {
 const okEvents: string[] = [], errEvents: string[] = []
 const _ok = try withHandle("h1", false, okEvents)
 const errTag = withHandle("h2", true, errEvents) catch (e) => e._tag
 return { okEvents, errEvents, errTag }
}
`,
    toon: `err WorkFailed(reason:string)
def withHandle(name:string, shouldFail:boolean, log:string[]): string!WorkFailed
 try scoped:
  h = try acquireRelease(ef { log.push(\`acquire:\${name}\`); return name }, (id) => sync(() => { log.push(\`release:\${id}\`) }))
  if shouldFail: fail WorkFailed("boom")
  log.push(\`use:\${h}\`)
  h
pub run()
 okEvents: string[] = []
 errEvents: string[] = []
 _ok = try withHandle("h1", false, okEvents)
 errTag = withHandle("h2", true, errEvents) catch e => e._tag
 { okEvents, errEvents, errTag }
`,
    sexpr: `(err WorkFailed (reason string))
(ef withHandle ((name string) (shouldFail boolean) (log string[])) string!WorkFailed
 (! (scoped
  (let h (! (acquireRelease (eblock (log.push \`acquire:\${name}\`) name) (lam (id) (sync (lam () (log.push \`release:\${id}\`)))))))
  (if shouldFail (fail WorkFailed "boom"))
  (log.push \`use:\${h}\`)
  h)))
(pub run ()
 (let (okEvents string[]) [])
 (let (errEvents string[]) [])
 (let _ok (! (withHandle "h1" false okEvents)))
 (let errTag (catch (withHandle "h2" true errEvents) e e._tag))
 {okEvents errEvents errTag})
`,
  },

  "res-02-lifo-nested-resources": {
    micro: `err TxAborted(code: string)
pub ef run() {
 const events: string[] = []
 const work = scoped(ef {
  const _db = try acquireRelease(sync(() => { events.push("acquire:db"); return "db" }), () => sync(() => { events.push("release:db") }))
  const _tx = try acquireRelease(sync(() => { events.push("acquire:tx"); return "tx" }), () => sync(() => { events.push("release:tx") }))
  fail TxAborted("rollback")
 })
 const outcome = work catch () => "aborted"
 return { events, outcome }
}
`,
    toon: `err TxAborted(code:string)
pub run()
 events: string[] = []
 work = scoped:
  _db = try acquireRelease(sync(() => { events.push("acquire:db"); return "db" }), () => sync(() => { events.push("release:db") }))
  _tx = try acquireRelease(sync(() => { events.push("acquire:tx"); return "tx" }), () => sync(() => { events.push("release:tx") }))
  fail TxAborted("rollback")
 outcome = work catch _ => "aborted"
 { events, outcome }
`,
    sexpr: `(err TxAborted (code string))
(pub run ()
 (let (events string[]) [])
 (let work (scoped
  (let _db (! (acquireRelease (sync (lam () (events.push "acquire:db") (ret "db"))) (lam () (sync (lam () (events.push "release:db")))))))
  (let _tx (! (acquireRelease (sync (lam () (events.push "acquire:tx") (ret "tx"))) (lam () (sync (lam () (events.push "release:tx")))))))
  (fail TxAborted "rollback")))
 (let outcome (catch work _ "aborted"))
 {events outcome})
`,
  },

  "res-03-uninterruptible-restore": {
    micro: `pub ef run() {
 const steps: string[] = []
 unint {
  steps.push("enter")
  restore {
   try sleep("1 millis")
   steps.push("restored")
  }
  steps.push("commit")
 }
 return { steps }
}
`,
    toon: `pub run()
 steps: string[] = []
 unint:
  steps.push("enter")
  restore:
   try sleep("1 millis")
   steps.push("restored")
  steps.push("commit")
 { steps }
`,
    sexpr: `(pub run ()
 (let (steps string[]) [])
 (unint
  (steps.push "enter")
  (restore (! (sleep "1 millis")) (steps.push "restored"))
  (steps.push "commit"))
 {steps})
`,
  },

  "res-04-producer-stream": {
    micro: `ef* integers(max: number) {
 for (let i = 1; i <= max; i++) yield i
}
pub ef run() {
 const collected: number[] = []
 for try (const n of integers(20)) {
  if (n % 2 !== 0) continue
  collected.push(n)
  if (collected.length === 3) break
 }
 return { collected }
}
`,
    toon: `gen integers(max:number)
 for i in 1..max:
  yield i
pub run()
 collected: number[] = []
 for try n in integers(20):
  if n % 2 !== 0: continue
  collected.push(n)
  if collected.length === 3: break
 { collected }
`,
    sexpr: `(gen integers ((max number))
 (for-range i 1 max (yield i)))
(pub run ()
 (let (collected number[]) [])
 (for-try n (integers 20)
  (if (!= (% n 2) 0) (continue))
  (collected.push n)
  (if (== collected.length 3) (break)))
 {collected})
`,
  },

  "res-05-ensuring-cleanup": {
    micro: `err TaskErr(msg: string)
pub ef run() {
 const log: string[] = []
 const work = ensuring(
  ef { log.push("work"); fail TaskErr("boom") },
  sync(() => { log.push("cleaned:true") })
 )
 const result = work catch (e) => \`failed:\${e.msg}\`
 return { result, log }
}
`,
    toon: `err TaskErr(msg:string)
pub run()
 log: string[] = []
 work = ensuring(ef { log.push("work"); fail TaskErr("boom") }, sync(() => { log.push("cleaned:true") }))
 result = work catch e => \`failed:\${e.msg}\`
 { result, log }
`,
    sexpr: `(err TaskErr (msg string))
(pub run ()
 (let (log string[]) [])
 (let work (ensuring (eblock (log.push "work") (fail TaskErr "boom")) (sync (lam () (log.push "cleaned:true")))))
 (let result (catch work e \`failed:\${e.msg}\`))
 {result log})
`,
  },

  "plat-01-json-parse-bridge": {
    micro: `err InvalidJson(raw: string)
ef safeParse(raw: string): unknown!InvalidJson {
 return try try!(() => JSON.parse(raw) as unknown, () => new InvalidJson({ raw }))
}
pub ef run() {
 const ok = try safeParse('{"a":1}')
 const bad = safeParse("{bad") catch (e) => e._tag
 return { ok, bad }
}
`,
    toon: `err InvalidJson(raw:string)
def safeParse(raw:string): unknown!InvalidJson => try try!(() => JSON.parse(raw) as unknown, () => new InvalidJson({ raw }))
pub run()
 ok = try safeParse('{"a":1}')
 bad = safeParse("{bad") catch e => e._tag
 { ok, bad }
`,
    sexpr: `(err InvalidJson (raw string))
(ef safeParse ((raw string)) unknown!InvalidJson
 (! (try-sync (lam () (as (JSON.parse raw) unknown)) (lam () (new InvalidJson {raw})))))
(pub run ()
 (let ok (! (safeParse '{"a":1}')))
 (let bad (catch (safeParse "{bad") e e._tag))
 {ok bad})
`,
  },

  "plat-02-module-throws-boundary": {
    micro: `module boundary {
 /** @throws {RangeError} */
 export function parsePort(raw: string): number {
  if (!/^\\d+$/.test(raw)) throw new RangeError(raw)
  const n = Number(raw)
  if (n < 1 || n > 65535) throw new RangeError(raw)
  return n
 }
}
import { parsePort } from boundary
err BadPort(reason: string)
ef loadPort(raw: string): number!BadPort {
 return try try!(() => parsePort(raw), (e) => new BadPort({ reason: e instanceof RangeError ? "RangeError" : "Other" }))
}
pub ef run() {
 const valid = try loadPort("8080")
 const invalid = loadPort("99999") catch (e) => e.reason
 return { valid, invalid }
}
`,
    toon: `module boundary:
 @throws {RangeError}
 pub fn parsePort(raw:string): number:
  if !/^\\d+$/.test(raw): throw new RangeError(raw)
  n = Number(raw)
  if n < 1 || n > 65535: throw new RangeError(raw)
  n
import { parsePort } from boundary
err BadPort(reason:string)
def loadPort(raw:string): number!BadPort => try try!(() => parsePort(raw), (e) => new BadPort({ reason: e instanceof RangeError ? "RangeError" : "Other" }))
pub run()
 valid = try loadPort("8080")
 invalid = loadPort("99999") catch e => e.reason
 { valid, invalid }
`,
    sexpr: `(mod boundary
 (throws-fn RangeError parsePort ((raw string)) number
  (if (not (.test #/^\\d+$/ raw)) (fail (new RangeError raw)))
  (let n (Number raw))
  (if (|| (< n 1) (> n 65535)) (fail (new RangeError raw)))
  n))
(import (parsePort) boundary)
(err BadPort (reason string))
(ef loadPort ((raw string)) number!BadPort
 (! (try-sync (lam () (parsePort raw)) (lam (e) (new BadPort {:reason (if (is e RangeError) "RangeError" "Other")})))))
(pub run ()
 (let valid (! (loadPort "8080")))
 (let invalid (catch (loadPort "99999") e e.reason))
 {valid invalid})
`,
  },

  "plat-03-config-provider-no-process": {
    micro: `pub ef run() {
 const provider = ConfigProvider.layer(ConfigProvider.fromUnknown({ APP_ENV: "staging" }))
 provide provider {
  const env = try Config.withDefault(Config.String("APP_ENV"), "dev")
  const region = try Config.withDefault(Config.String("APP_REGION"), "us-east")
  return { env, region }
 }
}
`,
    toon: `pub run()
 provider = ConfigProvider.layer(ConfigProvider.fromUnknown({ APP_ENV: "staging" }))
 provide provider:
  env = try Config.withDefault(Config.String("APP_ENV"), "dev")
  region = try Config.withDefault(Config.String("APP_REGION"), "us-east")
  { env, region }
`,
    sexpr: `(pub run ()
 (let provider (ConfigProvider.layer (ConfigProvider.fromUnknown {:APP_ENV "staging"})))
 (provide provider
  (let env (! (Config.withDefault (Config.String "APP_ENV") "dev")))
  (let region (! (Config.withDefault (Config.String "APP_REGION") "us-east")))
  {env region}))
`,
  },

  "plat-04-deterministic-clock-service": {
    micro: `pub ef run() {
 const fixedClock: Clock.Clock = {
  currentTimeMillisUnsafe: () => 1700000000000,
  currentTimeMillis: Effect.succeed(1700000000000),
  monotonicTimeNanosUnsafe: () => 1700000000000000000n,
  monotonicTimeNanos: Effect.succeed(1700000000000000000n),
  currentTimeNanosUnsafe: () => 1700000000000000000n,
  currentTimeNanos: Effect.succeed(1700000000000000000n),
  sleep: () => Effect.void,
 }
 provide Clock.Clock = fixedClock {
  const timestamp = try Clock.currentTimeMillis
  return { timestamp }
 }
}
`,
    toon: `pub run()
 fixedClock: Clock.Clock = {
  currentTimeMillisUnsafe: () => 1700000000000,
  currentTimeMillis: Effect.succeed(1700000000000),
  monotonicTimeNanosUnsafe: () => 1700000000000000000n,
  monotonicTimeNanos: Effect.succeed(1700000000000000000n),
  currentTimeNanosUnsafe: () => 1700000000000000000n,
  currentTimeNanos: Effect.succeed(1700000000000000000n),
  sleep: () => Effect.void,
 }
 provide Clock.Clock = fixedClock:
  timestamp = try Clock.currentTimeMillis
  { timestamp }
`,
    sexpr: `(pub run ()
 (let (fixedClock Clock.Clock) {
  :currentTimeMillisUnsafe (lam () 1700000000000)
  :currentTimeMillis (Effect.succeed 1700000000000)
  :monotonicTimeNanosUnsafe (lam () 1700000000000000000n)
  :monotonicTimeNanos (Effect.succeed 1700000000000000000n)
  :currentTimeNanosUnsafe (lam () 1700000000000000000n)
  :currentTimeNanos (Effect.succeed 1700000000000000000n)
  :sleep (lam () Effect.void)})
 (provide (= Clock.Clock fixedClock)
  (let timestamp (! Clock.currentTimeMillis))
  {timestamp}))
`,
  },

  "plat-05-promise-bridge-typed": {
    micro: `err UpstreamError(id: string, message: string)
fn fetchToken(id: string): Promise<string> {
 return id === "1" ? Promise.resolve("tok:1") : Promise.reject("bad")
}
ef getToken(id: string): string!UpstreamError {
 return try tryP(() => fetchToken(id), (cause) => new UpstreamError({ id, message: String(cause) }))
}
pub ef run() {
 const ok = try getToken("1")
 const failed = getToken("2") catch (e) => \`\${e._tag}:\${e.message}\`
 return { ok, failed }
}
`,
    toon: `err UpstreamError(id:string, message:string)
pure fetchToken(id:string): Promise<string> => id === "1" ? Promise.resolve("tok:1") : Promise.reject("bad")
def getToken(id:string): string!UpstreamError => try tryP(() => fetchToken(id), (cause) => new UpstreamError({ id, message: String(cause) }))
pub run()
 ok = try getToken("1")
 failed = getToken("2") catch e => \`\${e._tag}:\${e.message}\`
 { ok, failed }
`,
    sexpr: `(err UpstreamError (id string) (message string))
(fn fetchToken ((id string)) Promise<string>
 (if (== id "1") (Promise.resolve "tok:1") (Promise.reject "bad")))
(ef getToken ((id string)) string!UpstreamError
 (! (try-prom (lam () (fetchToken id)) (lam (cause) (new UpstreamError {:id id :message (String cause)})))))
(pub run ()
 (let ok (! (getToken "1")))
 (let failed (catch (getToken "2") e \`\${e._tag}:\${e.message}\`))
 {ok failed})
`,
  },

  "ui-01-counter-model-update": {
    micro: `rec CounterModel { count: number }
enum CounterMsg { Inc; Dec; Reset }
fn update(model: CounterModel, msg: CounterMsg): CounterModel {
 return match msg {
  Inc => { count: model.count + 1 }
  Dec => { count: model.count - 1 }
  Reset => { count: 0 }
 }
}
fn view(model: CounterModel): string { return \`Count: \${model.count}\` }
pub ef run() {
 const msgs: CounterMsg[] = [CounterMsg.Inc(), CounterMsg.Inc(), CounterMsg.Dec(), CounterMsg.Reset(), CounterMsg.Inc()]
 let model: CounterModel = { count: 0 }
 for (const m of msgs) model = update(model, m)
 return { count: model.count, view: view(model) }
}
`,
    toon: `rec CounterModel: count:number
enum CounterMsg: Inc | Dec | Reset
pure update(model:CounterModel, msg:CounterMsg): CounterModel
 match msg:
  Inc: { count: model.count + 1 }
  Dec: { count: model.count - 1 }
  Reset: { count: 0 }
pure view(model:CounterModel): string => \`Count: \${model.count}\`
pub run()
 msgs: CounterMsg[] = [CounterMsg.Inc(), CounterMsg.Inc(), CounterMsg.Dec(), CounterMsg.Reset(), CounterMsg.Inc()]
 model: CounterModel = { count: 0 }
 for m in msgs:
  model = update(model, m)
 { count: model.count, view: view(model) }
`,
    sexpr: `(rec CounterModel (count number))
(enum CounterMsg Inc Dec Reset)
(fn update ((model CounterModel) (msg CounterMsg)) CounterModel
 (match msg
  (Inc {:count (+ model.count 1)})
  (Dec {:count (- model.count 1)})
  (Reset {:count 0})))
(fn view ((model CounterModel)) string \`Count: \${model.count}\`)
(pub run ()
 (let (msgs CounterMsg[]) [(CounterMsg.Inc) (CounterMsg.Inc) (CounterMsg.Dec) (CounterMsg.Reset) (CounterMsg.Inc)])
 (var (model CounterModel) {:count 0})
 (for-of m msgs (set model (update model m)))
 {:count model.count :view (view model)})
`,
  },

  "ui-02-async-command-transition": {
    micro: `enum LoadState { Idle; Loading(query: string); Ready(items: readonly string[]); Errored(message: string) }
enum SearchMsg { QuerySubmitted(query: string); Loaded(items: readonly string[]); Failed(message: string) }
err SearchFailed(reason: string)
ef runSearch(query: string): readonly string[]!SearchFailed {
 if (query === "") fail SearchFailed("empty")
 return [\`\${query}-core\`, \`\${query}-ui\`]
}
fn update(state: LoadState, msg: SearchMsg): LoadState {
 return match msg {
  QuerySubmitted(query) => LoadState.Loading(query)
  Loaded(items) => LoadState.Ready(items)
  Failed(message) => LoadState.Errored(message)
 }
}
fn render(state: LoadState): string {
 return match state {
  Idle => "Idle"
  Loading(query) => \`Loading:\${query}\`
  Ready(items) => \`Ready:\${items.length}\`
  Errored(message) => \`Errored:\${message}\`
 }
}
pub ef run() {
 const trace: string[] = []
 let state: LoadState = LoadState.Idle()
 trace.push(render(state))
 state = update(state, SearchMsg.QuerySubmitted("vibe"))
 trace.push(render(state))
 const nextMsg = (ef {
  const items = try runSearch("vibe")
  return SearchMsg.Loaded(items) as SearchMsg
 }) catch (e) => SearchMsg.Failed(e.reason)
 state = update(state, nextMsg)
 trace.push(render(state))
 return { trace }
}
`,
    toon: `enum LoadState: Idle | Loading(query:string) | Ready(items:readonly string[]) | Errored(message:string)
enum SearchMsg: QuerySubmitted(query:string) | Loaded(items:readonly string[]) | Failed(message:string)
err SearchFailed(reason:string)
def runSearch(query:string): readonly string[]!SearchFailed
 if query === "": fail SearchFailed("empty")
 [\`\${query}-core\`, \`\${query}-ui\`]
pure update(state:LoadState, msg:SearchMsg): LoadState
 match msg:
  QuerySubmitted(query): LoadState.Loading(query)
  Loaded(items): LoadState.Ready(items)
  Failed(message): LoadState.Errored(message)
pure render(state:LoadState): string
 match state:
  Idle: "Idle"
  Loading(query): \`Loading:\${query}\`
  Ready(items): \`Ready:\${items.length}\`
  Errored(message): \`Errored:\${message}\`
pub run()
 trace: string[] = []
 state: LoadState = LoadState.Idle()
 trace.push(render(state))
 state = update(state, SearchMsg.QuerySubmitted("vibe"))
 trace.push(render(state))
 nextMsg = (ef { const items = try runSearch("vibe"); return SearchMsg.Loaded(items) as SearchMsg }) catch e => SearchMsg.Failed(e.reason)
 state = update(state, nextMsg)
 trace.push(render(state))
 { trace }
`,
    sexpr: `(enum LoadState Idle (Loading (query string)) (Ready (items (ro-arr string))) (Errored (message string)))
(enum SearchMsg (QuerySubmitted (query string)) (Loaded (items (ro-arr string))) (Failed (message string)))
(err SearchFailed (reason string))
(ef runSearch ((query string)) (! (ro-arr string) SearchFailed)
 (if (== query "") (fail SearchFailed "empty"))
 [\`\${query}-core\` \`\${query}-ui\`])
(fn update ((state LoadState) (msg SearchMsg)) LoadState
 (match msg
  ((QuerySubmitted query) (LoadState.Loading query))
  ((Loaded items) (LoadState.Ready items))
  ((Failed message) (LoadState.Errored message))))
(fn render ((state LoadState)) string
 (match state
  (Idle "Idle")
  ((Loading query) \`Loading:\${query}\`)
  ((Ready items) \`Ready:\${items.length}\`)
  ((Errored message) \`Errored:\${message}\`)))
(pub run ()
 (let (trace string[]) [])
 (var (state LoadState) (LoadState.Idle))
 (trace.push (render state))
 (set state (update state (SearchMsg.QuerySubmitted "vibe")))
 (trace.push (render state))
 (let nextMsg (catch (eblock (let items (! (runSearch "vibe"))) (as (SearchMsg.Loaded items) SearchMsg)) e (SearchMsg.Failed e.reason)))
 (set state (update state nextMsg))
 (trace.push (render state))
 {trace})
`,
  },

  "ui-03-exhaustive-view-match": {
    micro: `enum UploadStatus { Queued; Uploading(pct: number); Done(url: string); Failed(reason: string) }
type Badge = { readonly tag: string; readonly tone: string; readonly text: string }
fn viewStatus(status: UploadStatus): Badge {
 return match status {
  Queued => { tag: "span", tone: "neutral", text: "Queued" }
  Uploading(pct) => { tag: "progress", tone: "info", text: \`\${pct}%\` }
  Done(url) => { tag: "a", tone: "success", text: url }
  Failed(reason) => { tag: "alert", tone: "danger", text: reason }
 }
}
pub ef run() {
 const statuses: UploadStatus[] = [UploadStatus.Queued(), UploadStatus.Uploading(65), UploadStatus.Done("/files/a.png"), UploadStatus.Failed("timeout")]
 return statuses.map(viewStatus)
}
`,
    toon: `enum UploadStatus: Queued | Uploading(pct:number) | Done(url:string) | Failed(reason:string)
type Badge = { readonly tag: string; readonly tone: string; readonly text: string }
pure viewStatus(status:UploadStatus): Badge
 match status:
  Queued: { tag: "span", tone: "neutral", text: "Queued" }
  Uploading(pct): { tag: "progress", tone: "info", text: \`\${pct}%\` }
  Done(url): { tag: "a", tone: "success", text: url }
  Failed(reason): { tag: "alert", tone: "danger", text: reason }
pub run()
 statuses: UploadStatus[] = [UploadStatus.Queued(), UploadStatus.Uploading(65), UploadStatus.Done("/files/a.png"), UploadStatus.Failed("timeout")]
 statuses.map(viewStatus)
`,
    sexpr: `(enum UploadStatus Queued (Uploading (pct number)) (Done (url string)) (Failed (reason string)))
(type Badge (obj (ro tag string) (ro tone string) (ro text string)))
(fn viewStatus ((status UploadStatus)) Badge
 (match status
  (Queued {:tag "span" :tone "neutral" :text "Queued"})
  ((Uploading pct) {:tag "progress" :tone "info" :text \`\${pct}%\`})
  ((Done url) {:tag "a" :tone "success" :text url})
  ((Failed reason) {:tag "alert" :tone "danger" :text reason})))
(pub run ()
 (let (statuses UploadStatus[]) [(UploadStatus.Queued) (UploadStatus.Uploading 65) (UploadStatus.Done "/files/a.png") (UploadStatus.Failed "timeout")])
 (statuses.map viewStatus))
`,
  },

  "ui-04-command-service-di": {
    micro: `err ValidationErr(field: string)
svc SubmitApi { submit(name: string): string!ValidationErr }
enum FormMsg { Submitted(receipt: string); Rejected(field: string) }
ef submitCommand(name: string): FormMsg!!SubmitApi {
 const api = try SubmitApi
 return (ef {
  const receipt = try api.submit(name)
  return FormMsg.Submitted(receipt) as FormMsg
 }) catch (e) => FormMsg.Rejected(e.field)
}
pub ef run() {
 const mockApi = Layer.succeed(SubmitApi, {
  submit: ef (name: string) => {
   if (name.length === 0) fail ValidationErr("name")
   return \`rcpt:\${name}\`
  }
 })
 provide mockApi {
  const okMsg = try submitCommand("ada")
  const errMsg = try submitCommand("")
  return { okMsg, errMsg }
 }
}
`,
    toon: `err ValidationErr(field:string)
svc SubmitApi: submit(name:string): string!ValidationErr
enum FormMsg: Submitted(receipt:string) | Rejected(field:string)
def submitCommand(name:string): FormMsg!!SubmitApi
 api = try SubmitApi
 (ef { const receipt = try api.submit(name); return FormMsg.Submitted(receipt) as FormMsg }) catch e => FormMsg.Rejected(e.field)
pub run()
 mockApi = Layer.succeed(SubmitApi, { submit: ef (name:string) => { if (name.length === 0) fail ValidationErr("name"); return \`rcpt:\${name}\` } })
 provide mockApi:
  okMsg = try submitCommand("ada")
  errMsg = try submitCommand("")
  { okMsg, errMsg }
`,
    sexpr: `(err ValidationErr (field string))
(svc SubmitApi (submit ((name string)) string!ValidationErr))
(enum FormMsg (Submitted (receipt string)) (Rejected (field string)))
(ef submitCommand ((name string)) FormMsg!!SubmitApi
 (let api (! SubmitApi))
 (catch (eblock (let receipt (! (api.submit name))) (as (FormMsg.Submitted receipt) FormMsg)) e (FormMsg.Rejected e.field)))
(pub run ()
 (let mockApi (Layer.succeed SubmitApi {:submit (efn ((name string)) (if (== name.length 0) (fail ValidationErr "name")) \`rcpt:\${name}\`)}))
 (provide mockApi
  (let okMsg (! (submitCommand "ada")))
  (let errMsg (! (submitCommand "")))
  {okMsg errMsg}))
`,
  },

  "ui-05-story-replay-test": {
    micro: `rec TodoItem { title: string; done: boolean }
rec TodoModel { items: readonly TodoItem[]; filter: "all" | "active" }
enum TodoMsg { Add(title: string); Toggle(title: string); SetFilter(filter: "all" | "active"); ClearCompleted }
fn update(model: TodoModel, msg: TodoMsg): TodoModel {
 return match msg {
  Add(title) => { ...model, items: [...model.items, { title, done: false }] }
  Toggle(title) => { ...model, items: model.items.map((it) => it.title === title ? { ...it, done: !it.done } : it) }
  SetFilter(filter) => { ...model, filter }
  ClearCompleted => { ...model, items: model.items.filter((it) => !it.done) }
 }
}
fn visibleTitles(model: TodoModel): string[] {
 return model.items.filter((it) => model.filter === "all" || !it.done).map((it) => it.title)
}
pub ef run() {
 let model: TodoModel = { items: [], filter: "all" }
 model = update(model, TodoMsg.Add("write"))
 model = update(model, TodoMsg.Add("ship"))
 model = update(model, TodoMsg.Toggle("write"))
 model = update(model, TodoMsg.SetFilter("active"))
 const visibleAfterFilter = visibleTitles(model)
 model = update(model, TodoMsg.ClearCompleted())
 const remainingTitles = model.items.map((it) => it.title)
 return { visibleAfterFilter, remainingTitles, totalRemaining: model.items.length }
}
`,
    toon: `rec TodoItem: title:string, done:boolean
rec TodoModel: items:readonly TodoItem[], filter:"all"|"active"
enum TodoMsg: Add(title:string) | Toggle(title:string) | SetFilter(filter:"all"|"active") | ClearCompleted
pure update(model:TodoModel, msg:TodoMsg): TodoModel
 match msg:
  Add(title): { ...model, items: [...model.items, { title, done: false }] }
  Toggle(title): { ...model, items: model.items.map((it) => it.title === title ? { ...it, done: !it.done } : it) }
  SetFilter(filter): { ...model, filter }
  ClearCompleted: { ...model, items: model.items.filter((it) => !it.done) }
pure visibleTitles(model:TodoModel): string[] => model.items.filter((it) => model.filter === "all" || !it.done).map((it) => it.title)
pub run()
 model: TodoModel = { items: [], filter: "all" }
 model = update(model, TodoMsg.Add("write"))
 model = update(model, TodoMsg.Add("ship"))
 model = update(model, TodoMsg.Toggle("write"))
 model = update(model, TodoMsg.SetFilter("active"))
 visibleAfterFilter = visibleTitles(model)
 model = update(model, TodoMsg.ClearCompleted())
 remainingTitles = model.items.map((it) => it.title)
 { visibleAfterFilter, remainingTitles, totalRemaining: model.items.length }
`,
    sexpr: `(rec TodoItem (title string) (done boolean))
(rec TodoModel (items (ro-arr TodoItem)) (filter (| "all" "active")))
(enum TodoMsg (Add (title string)) (Toggle (title string)) (SetFilter (filter (| "all" "active"))) ClearCompleted)
(fn update ((model TodoModel) (msg TodoMsg)) TodoModel
 (match msg
  ((Add title) (spread model :items (cat model.items {:title title :done false})))
  ((Toggle title) (spread model :items (model.items.map (lam (it) (if (== it.title title) (spread it :done (not it.done)) it)))))
  ((SetFilter filter) (spread model :filter filter))
  (ClearCompleted (spread model :items (model.items.filter (lam (it) (not it.done)))))))
(fn visibleTitles ((model TodoModel)) string[]
 (.map (model.items.filter (lam (it) (|| (== model.filter "all") (not it.done)))) (lam (it) it.title)))
(pub run ()
 (var (model TodoModel) {:items [] :filter "all"})
 (set model (update model (TodoMsg.Add "write")))
 (set model (update model (TodoMsg.Add "ship")))
 (set model (update model (TodoMsg.Toggle "write")))
 (set model (update model (TodoMsg.SetFilter "active")))
 (let visibleAfterFilter (visibleTitles model))
 (set model (update model (TodoMsg.ClearCompleted)))
 (let remainingTitles (model.items.map (lam (it) it.title)))
 {:visibleAfterFilter visibleAfterFilter :remainingTitles remainingTitles :totalRemaining model.items.length})
`,
  },
}
