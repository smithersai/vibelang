// The minimal valid context of each inline form in the VibeLang column of
// SKILL.md's "Forms" table. check-skill-forms.ts puts each form where %FORM%
// stands, replacing each `…` in it with the next `fill` value (or the only
// one), and compiles every program with no diagnostic allowed. A form with no
// context here, or a context whose form the table no longer shows, fails.

export type FormContext = { form: string; program: string; fill?: string[] }

const notFound = "export error NotFound { id: string }\n"
const users = "export interface User { id: string }\n" + notFound + "export service Users { find(id: string): User!NotFound }\n"
const runnable = "declare function a(): number!!\ndeclare function b(): string!!\n"
const worker = "declare function w(): number!!\n"
const delivery = "export data Delivery { Waiting; Sent { tracking: string } }\n"
const inEffect = (setup: string) => setup + "export effect function example() { return %FORM% }\n"
const statement = (setup: string) => setup + "export effect function example() { %FORM% }\n"
const exported = (setup = "") => setup + "export %FORM%\n"
const value = (setup = "") => setup + "export const example = %FORM%\n"

export const formContexts: FormContext[] = [
  { form: "effect function load(id) { … }", program: exported(), fill: ["return id"] },
  { form: "effect { … }", program: value(), fill: ["return 1"] },
  { form: "try e", program: inEffect("declare const e: number!!\n") },
  { form: "throw err", program: statement(notFound + "declare const err: NotFound\n") },
  { form: "e catch (err) => …", program: inEffect(notFound + "declare const e: string!NotFound\n"), fill: ["err.id"] },
  { form: "e catch () => v", program: inEffect(notFound + "declare const e: string!NotFound\nconst v = \"guest\"\n") },
  { form: "e catch effect (err) => { … }", program: inEffect(notFound + "declare const e: string!NotFound\n"), fill: ["try log(err.id); return err.id"] },
  { form: "e catch effect (err) => match (err) { when NotFound: …; default: throw err; }", program: inEffect(notFound + "export error Gone\ndeclare const e: string!(NotFound | Gone)\n"), fill: ["\"guest\""] },
  { form: "error E { id: string }", program: exported() },
  { form: "error Timeout", program: exported() },
  { form: "schema error E { id: string }", program: exported() },
  { form: "service Users { find(id: string): User!NotFound }", program: exported("export interface User { id: string }\n" + notFound) },
  { form: "static readonly key = \"app/Users\"", program: "export service Users { find(id: string): string!!; %FORM% }\n" },
  { form: "static readonly defaultValue = () => ({ … })", program: "export service Settings { readonly retries: number; %FORM% }\n", fill: ["retries: 3"] },
  { form: "Context.Reference", program: value() },
  { form: "const users = try Users; try users.find(id)", program: users + "export effect function example(id: string) { %FORM% }\n" },
  { form: "try (try Users).find(id)", program: users + "export effect function example(id: string) { return %FORM% }\n" },
  { form: "Layer.effect(Users, effect { …; return { … } })", program: value(users), fill: ["const prefix = \"u\"", "find: (id: string) => succeed({ id: prefix + id })"] },
  { form: "Layer.succeed(Users, impl)", program: value(users + "declare const impl: Users.Shape\n") },
  { form: "provide AppLive, Users = u { try a(); try b() }", program: statement(users + "export service Clock { now(): number!! }\ndeclare const AppLive: Layer.Layer<Clock>\ndeclare const u: Users.Shape\ndeclare function a(): void!!Clock\ndeclare function b(): void!!Users\n") },
  { form: "schema User { id: string; nick?: string; role: \"admin\" | \"member\"; home: Address }", program: exported("export schema Address { city: string }\n") },
  { form: "schema Code = \"a\" | \"b\"", program: exported() },
  { form: "data Delivery { Waiting; Sent { tracking: string } }", program: exported() },
  { form: "Delivery.Waiting()", program: value(delivery) },
  { form: "Delivery.Sent({ tracking })", program: value(delivery + "const tracking = \"1Z\"\n") },
  { form: "data Outcome<A, E> { … }", program: exported(), fill: ["Ok { value: A }; Err { error: E }"] },
  { form: "match (x) { when \"a\": 1; when { _tag: \"Sent\", let tracking }: tracking; default: 0; }", program: value(delivery + "declare const x: \"a\" | Delivery\n") },
  { form: "fork w()", program: inEffect(worker) },
  { form: "fork.in(scope) w()", program: worker + "export effect function example(scope: Scope.Scope) { return %FORM% }\n" },
  { form: "fork.scoped w()", program: inEffect(worker) },
  { form: "Scope", program: "export type Example = %FORM%.Scope\n" },
  { form: "fork.detached w()", program: inEffect(worker) },
  { form: "join f", program: worker + "export effect function example() { const f = fork w(); return %FORM% }\n" },
  { form: "try.all [a(), b()]", program: inEffect(runnable) },
  { form: "try all([a(), b()])", program: inEffect(runnable) },
  { form: "try.race [a(), b()]", program: inEffect(runnable) },
  { form: "try.any [a(), b()]", program: inEffect(runnable) },
  { form: "try.allSettled [a(), b()]", program: inEffect(runnable) },
  { form: "Exit", program: "export type Example = %FORM%.Exit<number>\n" },
  { form: "for concurrent(4) (const x of xs) { try f(x) }", program: statement("declare const xs: number[]\ndeclare function f(x: number): void!!\n") },
  { form: "for concurrent (…)", program: statement("declare const xs: number[]\ndeclare function f(x: number): void!!\n").replace("%FORM%", "%FORM% { try f(x) }"), fill: ["const x of xs"] },
  { form: "for try (const x of s) { … }", program: statement("declare const s: Stream.Stream<number>\n"), fill: ["try log(x)"] },
  { form: "effect function* ticks() { yield 1; try sleep(\"1 second\"); yield 2 }", program: exported() },
  { form: "uninterruptible { try a(); restore { try b() } }", program: statement(runnable) },
  { form: "interruptible { try poll() }", program: statement("declare function poll(): void!!\n") },
  { form: "try scoped(effect { const r = try acquireRelease(open(), (r) => close(r)); … })", program: inEffect("declare function open(): { id: number }!!\ndeclare function close(r: { id: number }): void!!\n"), fill: ["return r.id"] },
  { form: "try ensuring(effect { … }, cleanup)", program: inEffect("declare const cleanup: void!!\n"), fill: ["return 1"] },
  { form: "try onExit(effect { … }, (exit) => …)", program: inEffect(""), fill: ["return 1", "log(exit._tag)"] },
  { form: "match (try exit(load())) { when Exit.Success(let v): v; when Exit.Failure(let cause): …; }", program: inEffect(notFound + "declare function load(): number!NotFound\n"), fill: ["Cause.squash(cause)"] },
  { form: "try sync(() => count * 2)", program: inEffect("const count = 2\n") },
  { form: "try promise(() => load())", program: inEffect("declare function load(): Promise<number>\n") },
  { form: "try Effect.try({ try: () => JSON.parse(s), catch: (e) => new Bad({ e }) })", program: "export error Bad { e: unknown }\nexport effect function example(s: string) { return %FORM% }\n" },
  { form: "try tryPromise({ try: (signal) => sdk.get(id, { signal }), catch: (e) => new Bad({ e }) })", program: "export error Bad { e: unknown }\ndeclare const sdk: { get(id: string, options: { signal: AbortSignal }): Promise<string> }\nexport effect function example(id: string) { return %FORM% }\n" },
  { form: "try withSpan(effect { … }, \"load\")", program: inEffect(""), fill: ["return 1"] },
  { form: "export effect function main() { … }", program: "%FORM%\n", fill: ["try log(\"started\")"] },
  { form: "NodeRuntime.runMain(Effect.provide(main(), NodeServices.layer))", program: "import * as NodeRuntime from \"@effect/platform-node/NodeRuntime\"\nimport * as NodeServices from \"@effect/platform-node/NodeServices\"\nexport effect function main() { try log(\"started\") }\n%FORM%\n" },
  { form: "await runPromise(main())", program: "export effect function main() { return 1 }\nexport const example = %FORM%\n" }
]
