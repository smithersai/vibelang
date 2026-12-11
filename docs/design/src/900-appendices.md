# Appendices

## Appendix A. Grammar

VibeLang's grammar is TypeScript's, plus four TC39 proposals and the productions below. This appendix is the only place a VibeLang production is written, and a `.vibex` file uses these productions unchanged, read with TypeScript's JSX language variant ([VIP-39](../vips/0039-vibex.md) adds no production); chapters show examples and link here by production name. Pattern matching is pinned to commit `ba73ffe42f30f0cf56ece28bebdc28f955f2a52e` with its reconciliations ([Pattern matching](004-match.md)). Do expressions are pinned to `tc39/proposal-do-expressions` commit `3ef6d463b8163cbf222846b40d17178cca36e9e1` and the Hack pipe operator to `tc39/proposal-pipeline-operator` commit `5ac4dfd624e68b649e6f947885bf5ef67bac19f4`, each repository's head on 2026-10-28 (UTC), vendored in [`vips/tc39-do-expressions/`](../vips/tc39-do-expressions/README.md) and [`vips/tc39-pipeline-operator/`](../vips/tc39-pipeline-operator/README.md). Names not defined here (`Block`, `Type`, `UnaryExpression`, `ConciseBody`, …) are TypeScript's or ECMAScript's. `"x"` is a token; `X?` is optional; `X*` repeats; `[no LineTerminator here]` and `[lookahead ∉ …]` are ECMAScript's restrictions.

### The `[Effect]` parameter

VibeLang adds one grammar parameter, `[Effect]`, with the contextual boundaries below, following [TypeScript’s parser](https://github.com/microsoft/TypeScript/blob/v5.9.3/src/compiler/parser.ts). The parameters and body of an `effect` function, arrow, method or producer, and the body of an `effect` block, parse with `[+Effect]`. The body of any source callable without an `effect` modifier parses with `[~Effect]`, retaining TypeScript’s own `[Await]` and `[Yield]` rules; an `async match` parses with `[~Effect, +Await]`, as a nested `async` function. Class heritage, decorator expressions and computed class element names keep their enclosing source context. Class field and enum member initializers parse with `[~Effect]`, even inside an effect function. Ordinary TypeScript checks on computed field names still apply. Static blocks inherit `[?Effect]` for keyword reservation, but cannot execute Effects. A nested explicit Effect callable or block starts its own normal context.

The grammar parameter determines reservation; permission to execute additionally excludes parameter lists and `static` blocks. “Effect code” ([Running Effects](002-running.md)) is code parsed with `[+Effect]` that has that permission. A computed class key, a decorator expression and an `extends` clause are effect code when their enclosing context is: `effect function f() { class C { [try key()]() { } } }` permits the `try`.

An `effect` function or producer expression's own [Name](#name) parses with the parameters of its body, `[+Effect]` included, as ECMAScript parses every function expression's name with its body's (`AsyncFunctionExpression : async function BindingIdentifier[~Yield, +Await]opt`). So `fork` or `join` as that name is `EK1702`, as `(async function await() { })` is a SyntaxError. A declaration's name and an overload signature's take the enclosing context, as `AsyncFunctionDeclaration` does, so `export effect function fork() { }` declares `fork` in plain code. A method name is a `PropertyName` or `ClassElementName`, which ECMAScript never reserves, so `{ effect join() { } }` is valid.

Under `[+Effect]`:

- `fork` and `join` are reserved words, as `await` is under `[+Await]` (VIP-17, amended). No next-token test applies. An `IdentifierReference`, `BindingIdentifier` or `LabelIdentifier` can't be `fork` or `join`, so `join(parts)` is always a [JoinExpression](#joinexpression), `join - 1` joins `-1`, and a parameter or local named `join` is a syntax error (`EK1702`). A plain or `async` arrow head inherits the enclosing `fork`/`join` reservation, including in an Effect callable's parameter list, through its binding names, defaults and destructuring; the `async` prefix does not reset the head. This follows ECMAScript's [arrow](https://tc39.es/ecma262/#sec-arrow-function-definitions) and [async-arrow head](https://tc39.es/ecma262/#sec-async-arrow-function-definitions) context rules. Both `const g = (join) => 1` and `const g = async (join) => 1` are `EK1702` there. Each arrow body then has its own source context: a plain body is `[~Effect, ~Await]`, an ordinary `async` body `[~Effect, +Await]`. A nested `function h(join) { }` resets the head as well as its body. Outside an enclosing Effect reservation, `fork` and `join` remain ordinary identifiers even in an ordinary `async` arrow's head and body: native async's own `await` reservation does not reserve these two names. They stay ordinary `IdentifierName`s, as `await` does: `parts.join(",")`, `o?.fork`, `{ join: 1 }` and `class { join() { } }` are names. After the keyword, `/` begins a regular expression, and the operand may follow a line break, as after `await`: `join` then `f` on the next line joins `f`.
- [TryExpression](#tryexpression), [CatchExpression](#catchexpression), [ForkExpression](#forkexpression), [JoinExpression](#joinexpression), [TryAll](#tryall), [ForConcurrent](#forconcurrent), [ForTry](#fortry), the interruption blocks and [ProvideStatement](#providestatement) parse in this context. In a parameter list or `static` block, a recognized execution form receives its applicable placement diagnostic ([Running Effects](002-running.md#static-rules)). Initializers parsed with `[~Effect]` follow the recovery rule below.

The same formal-parameter boundary rejects directly evaluated `await` with `EK0102` and `yield` with `EK2104` for Effect callables, producers included. Nested source callable or context boundaries keep their own native rules; this reserves no new names and permits no parameter suspension.

Under `[~Effect]` those productions don't exist, and `fork` and `join` are identifiers. As TypeScript parses `await x` in a plain function to report "only allowed in async functions", a parser recovers by parsing these productions under `[~Effect]` and reports the construct's "outside effect code" rule, except where the tokens are also valid TypeScript, which keep their TypeScript meaning. A [ProvideStatement](#providestatement) head is the exception: it wins in any code (VIP-12, amended), so the statement `provide / a / { }` in `function f(provide: number, a: number) { provide / a / { } }` is `EK1201`; after `return` no statement can start, so `return provide / a / { }` divides.


VIP-17’s outside-code identifier promise is contextual: a plain class’s static block keeps ordinary `fork`/`join` identifiers. This deliberately differs from ECMAScript’s unconditional `[+Await]` for static blocks; VibeLang reserves these two words only in the inherited Effect context, so module classification adds no global reservation. The same call syntax in an Effect-reserved static block is a recognized operation and receives `EK1701`.

The field and enum calls below are ordinary helper calls; the class head keeps the enclosing Effect context, and the nested block establishes its own. The Effect gives `Success([2, 3, 7])`:

```vibe es
// expect-warning: EK4834
import { Effect } from "effect"
function join(n: number): number { return n + 1 }
function fork(n: number): number { return n + 2 }
effect function contextBoundaries() {
  class Base {}
  class C extends (try Effect.succeed(Base)) {
    [try Effect.succeed("read")]() { return 1 }
    value = join(1)
    program = effect { return try Effect.succeed(7) }
  }
  enum E { A = fork(1) }
  const c = new C()
  return [c.value, E.A, try c.program] as const
}
class Plain { static { join(9); fork(9) } }
```

```ts effect
import { Effect } from "effect"

function join(n: number): number { return n + 1 }
function fork(n: number): number { return n + 2 }
const contextBoundaries = Effect.gen(function* () {
  class Base {}
  class C extends (yield* Effect.succeed(Base)) {
    [yield* Effect.succeed("read")]() { return 1 }
    value = join(1)
    program = Effect.gen(function* () { return yield* Effect.succeed(7) })
  }
  enum E { A = fork(1) }
  const c = new C()
  return [c.value, E.A, yield* c.program] as const
})
class Plain { static { join(9); fork(9) } }
```

Execution stays forbidden in the initializer or static block itself:

```vibe
// expect-error: EK1701, EK0501
import { Effect } from "effect"
effect function badStatic() {
  class Reserved { static { join(1) } } // EK1701
}
effect function badEnum() {
  enum E { A = try Effect.succeed(1) } // EK0501
}
```

```text
function f(p) { return try p }     try outside effect code
function f(p) { return join p }    join outside effect code
function f(p) { return join(p) }   a call to join
provide(x)                         a call to provide: no "{" on the same line
```

### Contextual keywords

<a id="declaration-keywords"></a>**Declaration keywords.** `service`, `error`, `schema` and `data` follow TypeScript's contextual keyword `type`, whose alias declaration is `type` [no LineTerminator here] `BindingIdentifier`. [DeclarationStart](#declarationstart) has seven alternatives. The experimental `task` and `workflow` starts also require a same-line binding name, with the extra lookahead restriction shown below.

Where a TypeScript declaration can start (a `StatementListItem`, or after `export`), a `DeclarationStart` begins that declaration, longest alternative first. Anything else is ordinary TypeScript, where the word is an identifier: `const error = …`, `catch (error)`, `const e = error as Error`, `return data as User[]`, `const ok = schema satisfies Schema.Top` and `error instanceof NotFound;` (a reserved word is not a `BindingIdentifier`). After the name, the declaration's production decides the rest, and line breaks may separate its tokens as in a TypeScript `class` or `type` declaration: a body's `{` and a `schema` alias's `=` may follow line breaks. The one production-specific rule is the bodyless `error` and `schema error` form, under [ErrorDeclaration](#errordeclaration). For `task` and `workflow`, `as`, `satisfies` and `is` after the keyword keep their expression meaning. For diagnostic recovery, a recognized service header missing its body is `EK0906`, an ordinary schema header missing its required body or admitted alias form is `EK1503`, and a data header missing its variant body is `EK1604`. A custom `service` in a native TypeScript ambient source context is `EK0907`, before the same missing-body recovery. Ambientness may be explicit or inherited through nested `declare namespace`, ambient external `declare module`, `declare global` or native declaration-file contexts where the source syntax otherwise occurs; neither `export` nor a complete body, key or default creates an ambient-service form. Ordinary native ambient declarations and generated `.d.ts` output keep their native rules. Recovery does not admit another declaration form or change contextual keyword classification, native TypeScript ambient declarations, independent type-parameter/member checks, or the admitted bodyless error forms.

```text
service Users                 one service: the body follows the name, as a class body does
{ find(): User }
error Timeout                 one error declaration with the field id
{ id: string }
schema Code                   one alias, as `type Code` then `= …` is
= "a" | "b"
service as { a: string };     a service named as
service as T;  error as T;    syntax errors: `T` can't follow the declaration of `as`;
schema as T;  data as T;      write (service as T); for the TypeScript assertion
schema satisfies T;           a syntax error, as for `as`: write (schema satisfies T);
schema error = T              a schema named error: `=` is not a BindingIdentifier
schema error E { }            a schema error E
const e = error as Error      an assertion: not where a declaration starts
error instanceof NotFound;    an expression: `instanceof` is not a BindingIdentifier
error                         an expression statement: no name on the line
Timeout                       then another
```

The durable declaration lookahead leaves these expression forms available at a statement start:

```vibe es
const task = 1
const workflow = 2
type Job = number
task as Job;
workflow satisfies Job;
task is 1;
```

**Other contextual keywords.** Each word below is a keyword only before the tokens listed, on the same line, and an ordinary identifier everywhere else. Each is tested wherever its production can appear.

| Word | Keyword when followed by | Chapter |
| --- | --- | --- |
| `effect` | `function`; an arrow head, as for `async`: `(` … `)` then `=>`, `<` type parameters of such an arrow, or an identifier then `=>`; in a class or object literal: a method name (`ClassElementName`, `#m` included) then `(` or `<`, `*`, or `get` or `set` then a name ([EffectAccessor](#effectaccessor)), as TypeScript parses `async get x()`; on an `interface` or type literal member: a member name or `[`, where TypeScript parses an `async` modifier and reports TS1070 or TS1071, so that `EK0108` reports it; at a statement start, a name other than `as`, `satisfies` or `is`, then `(` or `<` ([EffectShorthand](#effectshorthand)); `{` in an expression position only, so in a heritage clause (`class C extends effect { }`, `class C implements effect { }`, `interface I extends A, effect { }`) `effect` is an identifier and `{` starts the body, as in TypeScript. `effect * rate` is a multiplication; `effect(x)` with no `=>` is a call; `class C extends effect { }` extends a value named `effect`. `effect async` and `async effect` before any of these forms parse as an [EffectModifier](#effectmodifier), so `EK0105` reports them | [Functions](001-functions.md) |
| `ef` | machine representation ([VIP-82](../vips/0082-machine-syntax-mode.md)): at a declaration start or after `export`, a same-line binding identifier (other than `as`, `satisfies` or `is`) then `(` or `<`, or `*` then a same-line binding identifier and balanced head followed by `{` or `:`; in a class or object literal, a same-line `*` or method name then `(` or `<`. Ordinary identifiers, calls (`ef(x)`), multiplications (`ef * fn(x);`), and methods named `ef()` keep TypeScript meaning | [Functions](001-functions.md) |
| `task`, `workflow` | at a declaration start, a same-line binding identifier other than `as`, `satisfies` or `is` | [Services](005-services.md#task-and-workflow-declarations) |
| `concurrent` | after `for` (line break allowed), then `(` | [Running Effects](002-running.md#for-concurrent) |
| `uninterruptible`, `interruptible`, `unint`, `intr`, `restore` | `{` (`unint` and `intr` are VIP-82 machine spellings of `uninterruptible` and `interruptible`) | [Running Effects](002-running.md#interruption-blocks) |
| `provide` | at a statement start when a valid [ProvideStatement](#providestatement) head parses, or bounded recovery relaxes only line breaks immediately before/after top-level provider commas; the ordinary provider grammar, no break after `provide` and same-line final `{` still apply; otherwise an identifier | [Services](005-services.md#provide-blocks) |
| `match`, `when`, `is`, `and`, `or`, `not` | as TC39's pattern-matching proposal says; where both parses exist, prefix `not` wins syntactically over a member/extractor rooted at an identifier `not`, before early errors and without consulting bindings | [Pattern matching](004-match.md) |

Accepted [VIP-43](../vips/0043-theorems.md) adds `theorem`, `spec` and `proof`, with the productions under [VIP-43 productions](#vip-43-productions). The compiler implements all three.

`try` and `catch` are reserved words already; VibeLang gives them expression forms under `[+Effect]`. At the start of a statement, `try` followed by `{`, on the same line or not, is TypeScript's `try` statement, as in JavaScript.

### Productions

Each declaration production starts with its own start production (`ServiceDeclaration` with `ServiceStart`, and so on); `export` and `export default` come from ECMAScript's `ExportDeclaration`, so `export error E { }` parses and `export default error E { }` is a syntax error (`export default` takes only a function or class declaration or an expression).

#### DeclarationStart

```text
DeclarationStart = SchemaServiceStart | ServiceStart | ErrorStart | SchemaErrorStart | SchemaStart | DataStart | TaskStart | WorkflowStart
```

#### ServiceStart

```text
ServiceStart     = "service" [no LineTerminator here] BindingIdentifier
```

#### SchemaServiceStart

```text
SchemaServiceStart = "schema" [no LineTerminator here] "service" [no LineTerminator here] BindingIdentifier
```

#### ErrorStart

```text
ErrorStart       = "error"   [no LineTerminator here] BindingIdentifier
```

#### SchemaErrorStart

```text
SchemaErrorStart = "schema"  [no LineTerminator here] "error" [no LineTerminator here] BindingIdentifier
```

#### SchemaStart

```text
SchemaStart      = "schema"  [no LineTerminator here] BindingIdentifier
```

#### DataStart

```text
DataStart        = "data"    [no LineTerminator here] BindingIdentifier
```

#### EffectModifier

```text
EffectModifier = "effect"
               | "effect" [no LineTerminator here] "async"   (parses, then EK0105 rejects it)
               | "async" [no LineTerminator here] "effect"   (parses, then EK0105 rejects it)
```

Each two-word form needs a function, a method name, arrow parameters or an expression-position block after it, so TypeScript's forms keep their meaning: `async effect => 1` is an `async` arrow whose parameter is `effect`, `async effect() { }` is an `async` method named `effect`, and `effect async() { }` is an `effect` method named `async`.

A recognized `effect` modifier follows TypeScript’s `async` diagnostic recovery positions too. An `abstract` declaration, ambient `declare` context, or an `interface` or type literal member with that modifier is rejected with `EK0108` ([Functions](001-functions.md#static-rules)). Recognition is syntactic: identifiers named `effect` retain their ordinary member reading. Function/class overload signatures follow TypeScript’s ordinary admission and compatibility. A starred bodyless signature parses as its `async` counterpart does and keeps TypeScript’s `TS1222`.

#### EffectFunction

```text
EffectFunction = EffectModifier [no LineTerminator here] "function" Name? TypeParameters? Params ReturnType? Block
               | "ef" [no LineTerminator here] [lookahead ∉ { as, satisfies, is }] BindingIdentifier TypeParameters? Params ReturnType? Block
               | EffectFunctionOverload
```

#### EffectFunctionOverload

```text
EffectFunctionOverload = EffectModifier [no LineTerminator here] "function" Name? TypeParameters? Params ReturnType? ";"   (function declarations only; TypeScript overload signatures and semicolon insertion)
```

Bodyless signatures follow TypeScript overload ordering, adjacent-implementation and compatibility checks, with the same name requirements as the corresponding `async` declaration. Function expressions, object-literal methods and arrows still require bodies. TypeScript rejects starred overload signatures (TS1222), `abstract async` methods (TS1243) and ambient `async` declarations (TS1040). The corresponding `effect` forms are rejected too: a starred signature keeps `TS1222`, and the other two are `EK0108`. A signature without a return annotation exposes `any`, as a bodyless `async` signature does, with TypeScript’s `TS7010` under `noImplicitAny`; it is not inferred from the implementation, so a written Effect type such as `string!!` gives the signature its checked contract.

#### EffectArrow

```text
EffectArrow = EffectModifier [no LineTerminator here] BindingIdentifier [no LineTerminator here] "=>" ConciseBody
            | EffectModifier [no LineTerminator here] TypeParameters? ArrowParams ReturnType? [no LineTerminator here] "=>" ConciseBody
```

#### EffectMethod

```text
EffectMethod = EffectClassMethod | EffectObjectMethod
```

#### EffectClassMethod

```text
EffectClassMethod = DecoratorList? Modifiers? EffectModifier [no LineTerminator here] ClassElementName "?"? TypeParameters? Params ReturnType? (Block | ";")   (TypeScript class methods and overload signatures, including semicolon insertion)
```

#### EffectObjectMethod

```text
EffectObjectMethod = EffectModifier [no LineTerminator here] PropertyName TypeParameters? Params ReturnType? Block
```

#### EffectAccessor

```text
EffectAccessor = DecoratorList? Modifiers? EffectModifier [no LineTerminator here] ("get" | "set") ClassElementName Params ReturnType? Block   (parses, then the getter/setter rule rejects it)
```

`DecoratorList` is TypeScript's class decorator list and is admitted only on class elements, with TypeScript placement checks; an object-literal method has none. This applies to producer methods and rejected accessor recovery too.

`effect get x() { }` is an `EffectAccessor`; `effect get() { }` is an `EffectMethod` named `get`. `async effect get x() { }` gets both `EK0104` and `EK0105`.

#### EffectShorthand

```text
EffectShorthand = ("effect" | "async") [no LineTerminator here] [lookahead ∉ { as, satisfies, is }] BindingIdentifier TypeParameters? Params ReturnType? Block   (at a statement start or after export; parses, then the top-level-shorthand rule rejects it)
```

The identifier-spelled expression operators `as`, `satisfies` and `is` retain their expression reading after a value named `effect` or `async`; they cannot select recovery for an invalid function shorthand. In particular, both statements below are VIP-7 `is` expressions, and the Effect succeeds with `2`:

```vibe es
class Point {}
effect function operatorHeads() {
  const effect: unknown = new Point()
  const async = 3
  let hits = 0
  effect is (Point) && (hits += 1)
  async is < 5 && (hits += 1)
  return hits
}
```

```ts effect
import { Effect } from "effect"

class Point {}
const operatorHeads = Effect.gen(function* () {
  const effect: unknown = new Point()
  const async = 3
  let hits = 0
  effect instanceof Point && (hits += 1)
  async < 5 && (hits += 1)
  return hits
})
```


`effect load() { }` and `async load() { }` outside a class or object literal are `EffectShorthand`s; write `function`. Neither token sequence is valid TypeScript there, so no program changes meaning; `effect as (Handler);` stays a TypeScript type assertion.

#### Producer

```text
Producer = EffectModifier [no LineTerminator here] "function" "*" Name? TypeParameters? Params ReturnType? Block
         | EffectModifier [no LineTerminator here] "function" "*" Name? TypeParameters? Params ReturnType? ";"   (function declarations only; parses, then TypeScript's TS1222 rejects it)
```

#### ProducerMethod

```text
ProducerMethod = DecoratorList? Modifiers? EffectModifier [no LineTerminator here] "*" ClassElementName TypeParameters? Params ReturnType? (Block | ";")   (in a class, where ";" parses, then TypeScript's TS1222 rejects it; PropertyName and Block in an object literal, with no DecoratorList or Modifiers there)
```

#### Params

```text
Params = "(" FormalParameters ")"
```

#### Name

```text
Name = BindingIdentifier   (an expression's own name: the parameters of its body, [+Effect] included, and [+Yield] for a Producer; a declaration's or overload signature's: the enclosing context's)
```

#### ReturnType

```text
ReturnType = ":" Type   (TypeScript's return-type annotation, parsed as TypeScript parses it; a type takes no Effect parameter)
```

#### ArrowParams

```text
ArrowParams = "(" FormalParameters ")"   (TypeScript's parenthesized async-arrow parameters and checks)
```

#### Modifiers

```text
Modifiers = the class-member modifiers TypeScript allows before async (static, public, private, protected, override), plus abstract for EK0108 recovery
```

#### PipeExpression

```text
PipeExpression = ShortCircuitExpression "|>" PipeBody
```

#### PipeBody

```text
PipeBody = AssignmentExpression
```

These productions carry the enclosing `In`, `Yield`, `Await` and `Effect` grammar parameters consistently. Alongside the pinned covering-production restrictions on conditional, yield, assignment and arrow bodies, an `EffectArrow` included, reject a body whose whole unparenthesized expression is a `PipeExpression`. Thus an unparenthesized chain has its unique sequential left-associated derivation; a parenthesized nested pipe remains valid with a separate topic scope. This restriction tests the whole body, not every nested occurrence of a pipe.

The open-arrow restriction is defined once under [CatchExpression](#catchexpression). It distinguishes an expression body, which can absorb a following pipe, from a closed block body.

#### EffectType

```text
EffectType = EffectOperand [no LineTerminator here] "!" [no LineTerminator here] EffectOperand [no LineTerminator here] "!" [no LineTerminator here] EffectOperand   (A!E!R)
           | EffectOperand [no LineTerminator here] "!" [no LineTerminator here] EffectOperand   (A!E)
           | EffectOperand [no LineTerminator here] "!" [no LineTerminator here] "!" [no LineTerminator here] [lookahead ≠ "{"] EffectOperand   (A!!R)
           | EffectOperand [no LineTerminator here] "!" [no LineTerminator here] "!"   (A!!)
```

#### EffectOperand

```text
EffectOperand = an ordinary TypeScript source type at the type-operator level (a primary type with postfix [] and [K], optionally after keyof, unique, readonly or infer), never an unparenthesized EffectType
```

At the optional `R` boundary after `!!`, prefer the present `R` among complete source parses when the following tokens on that line start a valid ordinary TypeScript source operand, except the existing unparenthesized `{` exclusion. A negative literal type is such an operand: `x as A!! - 1` consumes `-1` as `R`. This choice uses syntax, with no symbol lookup or whitespace distinction; parenthesize the whole omitted-`R` assertion before a following subtraction.

Only ordinary TypeScript source types are operands. The parser-only JSDoc forms `?T`, `T?`, `!T` and `*` are excluded, including inside parentheses; explicitly writing one gives the ordinary invalid-type diagnostic. At the optional-slot boundary, `?` and `*` instead remain expression operators where the surrounding expression admits them. An additional `!` follows the existing bang and non-null rules, rather than starting a JSDoc requirement. All existing line-break and union, intersection, function-type and conditional-type restrictions still apply.

```vibe
declare const x: unknown
type NegativeRequirement = number!!-1
const chosen = x as number!! ? 1 : 2 // omitted R, then conditional
const slot = x as number!! - 1      // R is -1
// @ts-expect-error: ordinary TypeScript arithmetic operand error
const product = x as number!! * 2   // omitted R, then multiplication
// @ts-expect-error: ordinary TypeScript arithmetic operand error
const subtract = (x as number!!) - 1 // omitted R, then subtraction
```

```ts effect
import type { Effect } from "effect"

declare const x: unknown
type NegativeRequirement = Effect.Effect<number, never, -1>
const chosen = x as Effect.Effect<number> ? 1 : 2
const slot = x as Effect.Effect<number, never, -1>
// @ts-expect-error: Effect values are not arithmetic operands
const product = (x as Effect.Effect<number>) * 2
// @ts-expect-error: Effect values are not arithmetic operands
const subtract = (x as Effect.Effect<number>) - 1
```

The unparenthesized `{` exclusion applies only to the optional `R` after `!!`, leaving a following function body available. A required error or requirement slot admits an ordinary object type: `A!{ reason: string }!{ service: number }` means `Effect.Effect<A, { reason: string }, { service: number }>`. The omitted-error spelling still needs `A!!({ service: number })` for that requirement.

An enclosing TypeScript tuple can mark the completed Effect type as an optional tuple element: `[A!E?]` means `[(Effect.Effect<A, E>)?]`, `[A!!?]` means `[(Effect.Effect<A>)?]`, and `[A!!-1?]` means `[(Effect.Effect<A, never, -1>)?]`. This allows omission and contributes `undefined` on indexed access, as in TypeScript; the `?` is not a JSDoc suffix inside a slot. A stray postfix `?` outside an independently admitted TypeScript punctuation context remains invalid.

A leading `<` does not start a type at the type-operator level: `x as A!! < 3` omits `R` and continues with a comparison, subject to ordinary operand checking. A generic function requirement needs parentheses, `A!!(<T>() => T)`. A leading `[` does start a tuple type, so `x as A!![0]` consumes `[0]` as `R`; `(x as A!!)[0]` requests a later element access, subject to ordinary type checking.

In an expression, `x as A!! as B` and `x as A!! satisfies B` retain the ordinary chained assertion or check when consuming the keyword as `R` would strand `B`. Priority is between complete source parses, not parser-recovery trees. This is not a token ban: TypeScript allows type aliases named `as` and `satisfies`, so a pure type `A!!as`, a required or parenthesized slot using those aliases, and `x as A!!as satisfies unknown` retain their valid present-`R` parse. When both complete source parses survive, prefer the present `R`, with no symbol lookup. A complete source parse includes TypeScript’s automatic semicolon insertion. With `x as A!!as` at the end of a line and `B` on the next, both parses complete: the present `R` ends the statement by ASI, leaving `B` a second statement, and the chained assertion continues across the line break, so the present `R` wins. On one line, `x as A!! as B` has no semicolon to insert after `as`, so only the chained assertion completes.

```vibe
type RequiredObjects = number!{ reason: string }!{ service: number }
type OptionalError = [number!string?]
type OptionalSuccess = [number!!?]
type OptionalNegative = [number!!-1?]
type GenericRequirement = number!!(<T>() => T)
type as = { service: number }
type satisfies = { other: string }
type NamedRequirement = number!!as
type OtherRequirement = number!string!satisfies

function assertions(x: unknown) {
  const asserted = x as number!! as unknown
  const checked = x as number!! satisfies unknown
  const named = x as number!!as satisfies unknown
  const tuple = x as number!![0]
  // @ts-expect-error: Effect values are not comparison operands
  const comparison = x as number!! < 3
  // @ts-expect-error: an Effect has no numeric index
  const indexed = (x as number!!)[0]
}

function lineBreak(x: unknown, B: unknown) {
  const asserted = x as number!!as
  B // a second statement: the assertion above supplies R = as
}

effect function slotBoundaryWitness() {
  const empty: OptionalError = []
  const noError: OptionalSuccess = []
  return [empty.length, noError.length, empty[0] === undefined] as const
}
```

```ts effect
import { Effect } from "effect"

type RequiredObjects = Effect.Effect<number, { reason: string }, { service: number }>
type OptionalError = [(Effect.Effect<number, string>)?]
type OptionalSuccess = [(Effect.Effect<number>)?]
type OptionalNegative = [(Effect.Effect<number, never, -1>)?]
type GenericRequirement = Effect.Effect<number, never, (<T>() => T)>
type as = { service: number }
type satisfies = { other: string }
type NamedRequirement = Effect.Effect<number, never, as>
type OtherRequirement = Effect.Effect<number, string, satisfies>

function assertions(x: unknown) {
  const asserted = x as Effect.Effect<number> as unknown
  const checked = x as Effect.Effect<number> satisfies unknown
  const named = x as Effect.Effect<number, never, as> satisfies unknown
  const tuple = x as Effect.Effect<number, never, [0]>
  // @ts-expect-error: Effect values are not comparison operands
  const comparison = (x as Effect.Effect<number>) < 3
  // @ts-expect-error: an Effect has no numeric index
  const indexed = (x as Effect.Effect<number>)[0]
}

function lineBreak(x: unknown, B: unknown) {
  x as Effect.Effect<number, never, as>
  B
}

```

```ts effect
import { Effect } from "effect"

type OptionalError = [(Effect.Effect<number, string>)?]
type OptionalSuccess = [(Effect.Effect<number>)?]

function slotBoundaryWitness() {
  const empty: OptionalError = []
  const noError: OptionalSuccess = []
  return Effect.succeed([empty.length, noError.length, empty[0] === undefined] as const)
}
```

`slotBoundaryWitness()` succeeds with `[0, 0, true]`. These type boundaries change neither execution nor the Effect's error or requirement channels.

#### TryExpression

```text
TryExpression = [+Effect] "try" UnaryExpression   (where ECMAScript has AwaitExpression)
```

#### CatchExpression

<a id="shortcircuitexpression"></a>

```text
ShortCircuitExpression = LogicalORExpression | CoalesceExpression | [+Effect] CatchExpression | PipeExpression   (ECMAScript's, plus CatchExpression and the reconciled pipe entry)
```

```text
CatchExpression = CatchHead "catch" ArrowHandler | ClosedCatchExpression
```

<a id="conditionalexpression"></a>

```text
ConditionalExpression = ShortCircuitExpression "?" AssignmentExpression ":" AssignmentExpression
                      | ShortCircuitExpression   (ECMAScript's, plus the early error below)
```

It is a Syntax Error if the `ShortCircuitExpression` before `?` is a `CatchExpression` whose handler is an `ArrowHandler`; the `?` then belongs to the arrow's body.

It is a Syntax Error if the input of a [PipeExpression](#pipeexpression) ends in an open arrow handler: a `CatchExpression` whose handler is an `ArrowHandler` with an expression body, or a `PipeExpression` whose `PipeBody` ends in one. The `|>` then belongs to the arrow's body, as `?` does above: `a catch () => b |> % + 1` is `a catch (() => (b |> % + 1))`, and `x |> % catch () => y |> % + 1` is `x |> (% catch (() => (y |> % + 1)))`. This removes a derivation, not a program. Parentheses around the handler or the whole `catch` expression, a `NonArrowHandler` and a block-bodied arrow close the handler, so a following `|>` pipes the recovered value.

It is a Syntax Error if the `ShortCircuitExpression` before `?` is a [PipeExpression](#pipeexpression). The pinned proposal gives `|>` the precedence of `=>` and assignment, looser than `?:`, and rejects a conditional as a pipe head or body, so `x |> f(%) ? 1 : 2` has one answer, a syntax error. A parenthesized pipe is a `ParenthesizedExpression`, and a pipe in either branch is an `AssignmentExpression`, so neither is affected:

```text
x |> f(%) ? 1 : 2           syntax error: write (x |> f(%)) ? 1 : 2 or x |> (f(%) ? 1 : 2)
(x |> f(%)) ? 1 : 2         the pipe result is the test
x |> (f(%) ? 1 : 2)         the conditional is the body
ok ? x |> % + 1 : 0         a pipe in a branch
```

<a id="closedcatchexpression"></a>

```text
ClosedCatchExpression = CatchHead "catch" NonArrowHandler
                      | CatchHead "catch" BlockArrowHandler
```

<a id="catchhead"></a>

```text
CatchHead = ClosedCatchExpression | BitwiseORExpression
```

#### CatchHandler

```text
CatchHandler = ArrowHandler | BlockArrowHandler | NonArrowHandler   (always a function literal; VIP-5, amended 2026-10-29)
```

<a id="arrowhandler"></a>

```text
ArrowHandler = ArrowFunction | EffectArrow   (expression ConciseBody only; no AsyncArrowFunction: VIP-5, amended)
```

<a id="blockarrowhandler"></a>

```text
BlockArrowHandler = ArrowFunction | EffectArrow   (block ConciseBody only; no AsyncArrowFunction: VIP-5, amended)
```

<a id="nonarrowhandler"></a>

```text
NonArrowHandler = FunctionExpression | EffectFunction   (no generator, async or async generator expression: VIP-5, amended)
                | "(" CatchHandler ")"
```

Recovery for a parameter list followed directly by a block after `catch`, as in `try x catch (e) { B }`, reports `EK0509` without an additional `EK0505` for that same malformed handler. It admits no block-handler production. A well-formed function literal restores the ordinary head check; independent source-context and separate syntax diagnostics remain. The [handler repair rule](002-running.md#catch) preserves source jump targets and the selected plain or Effect handler kind.

#### EffectBlock

```text
EffectBlock = EffectModifier [no LineTerminator here] "{" FunctionBody[~Yield, ~Await, +Effect] "}"   (a PrimaryExpression; the body of effect () => { … })
```

The braces hold a function body, as `(effect () => { … })()` does: `return` ends the block's Effect with a value, and `yield` is `EK2104`, and a `break` or `continue` whose target is outside the block is `EK0202`. So `const p = effect { return 1 }` parses at module top level.

Both `effect async { B }` and `async effect { B }` parse for recovery and receive `EK0105`. The block manual change is to remove `async`, retaining `effect { B }`; `async { B }` is not admitted.

#### ForkExpression

```text
ForkExpression = [+Effect] "fork" ForkOperand
               | [+Effect] "fork" "." "in" "(" AssignmentExpression ")" ForkOperand
               | [+Effect] "fork" "." "scoped" ForkOperand
               | [+Effect] "fork" "." "detached" ForkOperand
```

#### JoinExpression

```text
JoinExpression = [+Effect] "join" ForkOperand   (a line break may follow "join", as after "await")
```

#### ForkOperand

```text
ForkOperand = UnaryExpression   (await's operand, as for try; VIP-17, amended: "exactly as await")
```

#### TryAll

```text
TryAll = [+Effect] "try" "." ("all" | "race" | "any" | "allSettled") UnaryExpression
```

As in `new . target`, whitespace, comments and line breaks may separate the tokens of `try.all`, `fork.in`, `fork.scoped` and `fork.detached`: `try . all [a, b]` is `try.all [a, b]`. Any other name after `try .` or `fork .` is a syntax error: `try.map x` is `EK1803` and `fork.other e` is `EK1705`. The retired `await.all`, `await.race`, `await.any` and `await.allSettled` are `EK1802`.

#### ForConcurrent

```text
ForConcurrent = [+Effect] "for" "concurrent" ("(" AssignmentExpression ")")? "(" ForDeclaration "of" AssignmentExpression ")" Statement
```

#### ForTry

```text
ForTry = [+Effect] "for" "try" "(" ForDeclaration "of" AssignmentExpression ")" Statement
```

`ForDeclaration` is ECMAScript's, `LetOrConst ForBinding`: a `const` or `let` declaration, destructuring included (VIP-19 and VIP-20, amended). `var`, `using`, `await using` and an assignment head are syntax errors (`EK1906` in `for concurrent`, `EK2005` in `for try`): `for try (x of s)` and `for try (o.x of s)` have no declaration; write `for try (const v of s) { x = v }`.

#### Uninterruptible

```text
Uninterruptible = [+Effect] ("uninterruptible" | "unint") [no LineTerminator here] Block
```

#### Restore

```text
Restore = [+Effect] "restore" [no LineTerminator here] Block
```

#### Interruptible

```text
Interruptible = [+Effect] ("interruptible" | "intr") [no LineTerminator here] Block
```

#### ProvideStatement

A head violating only the comma-adjacent `LineTerminator` restrictions remains a recovered `provide` statement and receives `EK1202` on either side of a provider-list separator; the outside-Effect `EK1201` rule still applies. This recovery does not relax the ordinary provider grammar, the restriction after `provide` or the final provider's same-line body-opening `{`. Provider-internal newlines remain allowed. Ordinary calls, element access, subtraction and expression positions after `return` retain their existing readings.


```text
ProvideStatement = [+Effect] "provide" [no LineTerminator here] Provider ([no LineTerminator here] "," [no LineTerminator here] Provider)* [no LineTerminator here] Block
```

No line break may come between `provide` and the first provider, on either side of a comma, or between the last provider and the block's `{` (VIP-12: "its providers and block must be on one line"). Inside a provider, line breaks are free, as in any expression:

```text
provide Users = {               a provide statement: the provider ends on the line of "{"
  find: (id) => f(id) } { … }
provide A,                      syntax error: a line break after ","
  B { … }
provide(x)                      a call: no "{" on the line where the provider ends
provide[0] = 1                  in effect code too: TypeScript, provide an identifier
provide - 1                     in effect code too: TypeScript, provide an identifier
provide / a / { }               a provide statement of the regex /a/: the cover rule wins, as an arrow head does
```

#### Provider

```text
Provider = LeftHandSideExpression "=" AssignmentExpression   (Key = value)
         | ConditionalExpression                             (a Layer)
```

The durable declarations below, from TaskStart to OptionMember, are experimental: they come from the open proposal [VIP-55](../vips/0055-durable-tasks-workflows.md) and are not part of the language.

#### TaskStart

```text
TaskStart        = "task"     [no LineTerminator here] [lookahead ∉ { as, satisfies, is }] BindingIdentifier
```

#### WorkflowStart

```text
WorkflowStart    = "workflow" [no LineTerminator here] [lookahead ∉ { as, satisfies, is }] BindingIdentifier
```

#### TaskDeclaration

```text
TaskDeclaration = TaskStart "{" DurableMember* "}"   (VIP-55: exactly one CallMember; a task's CallMember writes every parameter type and its return type)
```

#### WorkflowDeclaration

```text
WorkflowDeclaration = WorkflowStart "{" DurableMember* "}"   (VIP-55: exactly one CallMember with a body)
```

<a id="durablemember"></a>
<a id="callmember"></a>
<a id="optionmember"></a>

```text
DurableMember = CallMember | OptionMember | RejectedElement   (parsed as class elements; a RejectedElement, a second CallMember or a missing one is EK5501)
CallMember    = EffectMethod named call, not static, with a body or, in a task, ending in ";" with no body
OptionMember  = "static" "readonly" PropertyName Initializer   (one option, passed through by name)
```

#### ServiceDeclaration

```text
ServiceDeclaration = ServiceStart TypeParameters? ClassHeritage? "{" (ServiceMember Separator)* "}"   (a member that ends in a Block needs no Separator, as a class method)
                   | ServiceStart TypeParameters? ":" Type "{" (ServiceMember Separator)* "}"   (only KeyMember and DefaultMember are admitted; other members parse for EK0902)
```

#### SchemaServiceDeclaration

```text
SchemaServiceDeclaration = SchemaServiceStart "{" ((MethodSignature | KeyMember) Separator)* "}"
```

The [schema service rules](../vips/0057-workers-remote.md#schema-service) restrict method parameters and return channels and define the generated RPC group.

<a id="servicemember"></a>

```text
ServiceMember = KeyMember | DefaultMember | Member   (separated as interface members)
```

#### Member

```text
Member = PropertySignature | MethodSignature | RejectedMember
```

<a id="rejectedmember"></a>

```text
RejectedMember = a ClassElement or a TypeScript TypeMember (a call or construct signature) that is not a PropertySignature, MethodSignature, KeyMember or DefaultMember   (parses, then a static rule rejects it)
```

#### KeyMember

```text
KeyMember = "static" "readonly" "key" (":" Type)? "=" StringLiteral
```

#### DefaultMember

```text
DefaultMember = "static" "readonly" "defaultValue" (":" Type)? "=" AssignmentExpression
```

A `DefaultMember` initializer uses the source class-field context: the enclosing Effect execution and `fork`/`join` reservation reset. An explicit Effect run there is outside effect code (`try e` is `EK0501`); an ordinary identifier call such as `join(...)` keeps its ordinary meaning. Native `await`/`yield`, nested callable boundaries and eager initializer/throw checks retain their native source rules. Evaluate the initializer at the declaration, with the enclosing Effect body's existing coldness; do not move it into the fallback callback because the emitted counterpart uses an options object.

#### ErrorDeclaration

```text
ErrorDeclaration = ErrorStart TypeParameters? ClassHeritage? ("{" ErrorBody "}")?   (no body: ends as a TypeScript statement)
```

The body of an `error` or `schema error` declaration is optional, as the body of TypeScript's `declare module "m"` is: when the next token after the name is `{`, however many line breaks precede it, or `<`, `extends` or `implements` on the name's line, the declaration continues; otherwise it ends as a TypeScript statement does, at `;`, a line break, `}` or the end of the file. So `error Timeout` then `const t = 1` on the next line is a declaration with no fields, then a `const`; `error Timeout` then `<T>(x: T) => x` is a declaration, then a generic arrow statement.

#### SchemaErrorDeclaration

```text
SchemaErrorDeclaration = SchemaErrorStart TypeParameters? ClassHeritage? ("{" ErrorBody "}")?   (no body: ends as a TypeScript statement)
```

#### ErrorBody

```text
ErrorBody = (Field | ClassMethod | EffectMethod | ProducerMethod | ";" | RejectedElement)*
```

#### ClassMethod

```text
ClassMethod = an ordinary TypeScript class MethodDeclaration, GetAccessorDeclaration or SetAccessorDeclaration, with its class modifiers, decorators and overload signatures
```

<a id="rejectedelement"></a>

```text
RejectedElement = a ClassElement (an EffectAccessor included) that is not a Field, ClassMethod, EffectMethod, ProducerMethod or ";"   (parses, then a static rule rejects it)
```

#### Field

```text
Field = "readonly"? PropertyName "?"? ":" Type Separator   (identifier, string/numeric or computed spelling; admission and evaluation use the declaration counterpart below)
```

For `schema` and `schema error`, computed names use native TypeScript runtime object-literal grammar and key-type checks, and execute once in native property evaluation order. For plain `error` and `data` payloads, they use native TypeScript type-member checks and are erased. A broad entity-name key can be admitted in a type member while a call, parenthesized or element-access expression receives `TS1170`; the corresponding runtime schema key can still be admitted. Independent native errors and the existing reserved-key/source-modifier checks remain.

#### Separator

```text
Separator = ";" | "," | a LineTerminator before the next token | before "}"   (after the Type is complete, as TypeScript's parseTypeMemberSemicolon)
```

Two members or fields with no `Separator` between them are a VibeLang syntax error with the owning declaration's code: `EK0908` in a `service` body, `EK1306` in an `error` or `schema error` body, `EK1504` in a `schema` body and `EK1605` in a `data` declaration's variant list or a variant's field list. Insert `;` after the first. These bodies never report TypeScript's `TS1005` or `TS1442` for it; native `class` and `interface` members keep TypeScript's codes.

#### SchemaDeclaration

```text
SchemaDeclaration = SchemaStart TypeParameters? "{" SchemaMember* "}"
                  | SchemaStart "=" Type
```

#### SchemaMember

```text
SchemaMember = Field | RejectedSchemaMember
```

#### RejectedSchemaMember

```text
RejectedSchemaMember = a TypeScript type member that is not a Field   (parses, then EK1505 rejects it)
```

#### DataDeclaration

```text
DataDeclaration = DataStart TypeParameters? "{" (Variant (Separator Variant)* Separator?)? "}"
```

#### Variant

```text
Variant = IdentifierName ("{" Field* "}" | RejectedVariantPayload)?   (a "{" after the name is its field body, after any line breaks: the LineTerminator alternative of Separator does not apply before "{")
```

#### RejectedVariantPayload

```text
RejectedVariantPayload = a parenthesized payload after a variant name   (parses for EK1606 recovery)
```

#### MatchExpression

```text
MatchExpression = "match" [no LineTerminator here] "(" Expression ")" [no LineTerminator here] MatchBody   (a PrimaryExpression; inherits the surrounding Yield, Await and Effect parameters)
```

This connects the pinned subject expression to VibeLang's [MatchBody](#matchbody), including `when` arms and the required final semicolon.

#### AsyncMatchExpression

```text
AsyncMatchExpression = "async" [no LineTerminator here] MatchExpression[~Yield, +Await, ~Effect]   (a PrimaryExpression)
```

The subject, patterns, guards and selected arm have this independent async-expression context. A source `return`, or a `break`/`continue` targeting outside that activation, is a syntax error, as specified in [Pattern matching](004-match.md#async-match); nested functions retain their own ordinary contexts. The expression can occur inside a plain function: its own `await` does not make that enclosing function async.

#### MatchBody

```text
MatchBody = "{" WhenArm (";" WhenArm)* (";" DefaultArm)? ";" "}"
          | "{" DefaultArm ";" "}"   (the pinned draft: at most one default, last, as its early errors require)
```

#### MatchArm

```text
MatchArm = WhenArm | DefaultArm
```

<a id="whenarm"></a>

```text
WhenArm = "when" MatchPattern ":" ArmBody
```

<a id="defaultarm"></a>

```text
DefaultArm = "default" ":" ArmBody
```

#### ArmBody

```text
ArmBody = [lookahead ≠ "throw"] Expression | "throw" Expression
```

#### ArrayPattern

```text
ArrayPattern = "[" MatchList "]"
```

This replaces the pinned draft's optional `MatchList`: the existing `MatchList` is nullable, so `[]` has one derivation. Empty and nonempty paths use the same cached Iterator Record and list matching; `[]` matches only an empty iterable. The snapshot's grammar parameters are inherited.

#### RegularExpressionPattern

```text
RegularExpressionPattern = RegularExpressionLiteral
                         | RegularExpressionLiteral "(" MatchList ")"
```

This is one added `MatchPattern` alternative, replacing the chapter's earlier bare-literal addition. The first branch is a Boolean regex test; the second uses the same extractor/list matching as a named `RegExp`, with the pinned nullable `MatchList` and inherited grammar parameters. The literal is evaluated once at its pattern position.

#### ModuleDeclaration

```text
ModuleDeclaration = "module" [no LineTerminator here] BindingIdentifier "{" ModuleBody? "}"
```

#### ModuleSpecifier

```text
ModuleSpecifier = StringLiteral | IdentifierReference
```

#### ImportDeclaration

```text
ImportDeclaration = an ordinary TypeScript import declaration using ModuleSpecifier
```

VIP-40: TC39's module declaration, restricted to a top-level statement of a `.vibe` or `.vibex` file. `ModuleBody` is TypeScript. An identifier `ModuleSpecifier` appears in VibeLang code of the same file only. `module` stays an identifier everywhere else.

### Notes on the productions

**Do snapshot static predicates.** For `EndsInIterationOrBareIfOrDeclaration`, `CaseBlock : { }` returns `false` for either value of `isLast` and any `labelSet`, including when the switch is nonfinal. Every `ForTry` and `ForConcurrent` production, with or without a concurrency limit, uses the native iteration rule: `isLast` equal to `true` gives `true`; otherwise a body passing `IsBreak` with that label set gives `true`; otherwise apply the predicate to the body with the same `labelSet` and `isLast`. The loop statement itself has `IsEmpty` and `IsBreak` equal to `false`. Thus nonfinal loop bodies are still visited, and a final added loop is rejected like a final native loop. Ordinary switch completion and loop jump restrictions stay unchanged. The [snapshot receipt](../vips/tc39-do-expressions/README.md#static-predicate-reconciliations) records these reconciliations without changing the upstream draft; [Running Effects](002-running.md#do-expressions) gives the completion witnesses.

**Pipe snapshot reconciliations.** The missing-topic early error checks the `AssignmentExpression` child with `ContainsOuterTopic`; the `PipeBody` boundary still returns `false`. Evaluation uses the actual `ShortCircuitExpression` input once, with `GetValue`, rather than the stale `ConditionalExpression` reference. `GetPrimaryTopicValue` reads `topicEnv.[[TopicValues]]`, not the unbound `envRec`. Binary XOR `^` and XOR assignment `^=` remain ordinary TypeScript operators despite the duplicated `%` in the token table. The [snapshot receipt](../vips/tc39-pipeline-operator/README.md) records these corrections without changing the upstream HTML; [Running Effects](002-running.md#the-pipe-operator) gives the examples.

**`catch`.** [CatchExpression](#catchexpression) sits in ECMAScript's precedence chain beside `CoalesceExpression`, and its head mirrors `CoalesceExpressionHead`: it binds like `??`, is left-associative, and can't be mixed with `??`, `||` or `&&` without parentheses, for the same structural reason `a ?? b || c` is a syntax error. The handler is a plain or `effect` arrow or function expression, possibly parenthesized, so its kind is decided by its syntax alone; any other handler is `EK0509` ([Running Effects](002-running.md#catch)). An unparenthesized expression-bodied arrow handler ends the chain: its `ConciseBody` is the longest `AssignmentExpression`, as in an ECMAScript arrow, so a later `catch` belongs to the body. Any other handler is a closed expression, after which only another `catch` or a lower-precedence operator can follow.

```text
a catch (() => b) catch (() => c)    (a catch (() => b)) catch (() => c); type-checks only when the inner catch gives an Effect: a's success (never, if a only fails) and b are both Effects
a catch () => b ? c : d              a catch (() => (b ? c : d))
a catch (e) => b catch () => c       error: under [~Effect] the arrow body is b catch () => c, parsed by recovery and reported as `catch` outside effect code (EK0504)
a catch effect (e) => b catch () => c
                                     a catch (effect (e) => (b catch (() => c)))
a catch function (e) { … }           a plain function handler
a catch (effect function (e) { … })  an effect function handler
a catch b                            syntax error: not a function literal; write a catch () => b
a catch effect { b }                 syntax error: an effect block is not a function literal
a catch class { }                    syntax error: a class is not a function literal
a catch async (e) => b               syntax error: remove async (VIP-5, amended)
a catch function* (e) { }            syntax error: remove *
```

**`for concurrent`.** A line break between `for` and `concurrent` is allowed, as in ECMAScript’s [`for await` grammar](https://tc39.es/ecma262/2025/multipage/ecmascript-language-statements-and-declarations.html#sec-for-in-and-for-of-statements) and TypeScript. After `for concurrent`, the first parenthesized group is the limit only when it parses as an `AssignmentExpression` and the next group is the for…of head. A group that holds `ForDeclaration of …` is the head, whatever follows it:

```text
for concurrent (4) (const x of xs) f(x)        limit 4
for concurrent (const x of xs) (try g(x));     no limit; the body is a parenthesized expression
```

Both loop layouts have the same Effect counterpart and give `Success(3)` here:

```vibe es
effect function multilineTotal() {
  let total = 0
  for
  concurrent (const x of [1, 2]) { total += x }
  return total
}
```

```ts effect
import { Effect } from "effect"

const multilineTotal = Effect.gen(function* () {
  let total = 0
  yield* Effect.forEach([1, 2], x => Effect.sync(() => { total += x }), {
    concurrency: "unbounded", discard: true
  })
  return total
})
```

**`!` in types.** `A!B!C` is always the three-slot form; write `(A!B)!C` to nest, and `A!!B!C` is a syntax error (`EK0302`). One rule explains every `[no LineTerminator here]` in the productions: a line break ends an Effect type. TypeScript stops its postfix type operators (`!`, `?`, `[]`) at a preceding line break, so in `x as User` followed by a line `!flag && fail()`, the type ends at `User`. A `[]` has a closing token and a slot doesn't, so the slot starts on the line of its `!`, which keeps `now(): number!!` and `later(): number!!` two members. A slot in parentheses may span lines. `R` after `!!` never starts with `{`; write `A!!({ … })` for a type-literal requirement. In a type, directly after `A!`, where the next `!` completes `A!!`, the scanner reads that `!` alone and rescans from the next character (`=`, `==`, `===` or `=>`), as TypeScript rescans `>` after type arguments only on demand; anywhere else `!=` and `!==` stay equality operators. `EffectType` is an alternative of TypeScript's `Type`, beside a function type and a conditional type. A function or constructor type's return is a `Type`, so `() => A!E` is `() => (A!E)`, as `() => A | B` is `() => (A | B)` (VIP-3, amended). `!` does not mix with `|`, `&` or conditional types without parentheses (VIP-3, amended): an `EffectType` can't be an operand of `|` or `&` or a part of a conditional type unless parenthesized, and a function or constructor type in a slot needs its own parentheses (`A!(() => B)`, not `A!() => B`). Each is a syntax error that requires parentheses (`EK0301`). `A!!B!C` is `EK0302`. Each operand sits at the type-operator level, so prefix and postfix operators bind tighter than `!`.

A `!` after a type with no slot and no second `!` after it on its line is a syntax error, as in TypeScript (TS17019); the manual change parenthesizes: `(x as Foo)!`. `T!!` is always an `EffectType`.

```text
service S {                       two members: R can't start on the next line
  now(): number!!
  later(): number!! }
effect function f(): number!! {   "{" begins the body, not R
const e: User!                    syntax error: NotFound starts a new line, so this ! has no slot
  NotFound = load()
const e: User!(                   one type: the slot starts on the line of its !
  NotFound | Timeout) = load()
const e: User!!= load()           const e: User!! = load()
x as number !== 0                 (x as number) !== 0, as in TypeScript
type T = A | B!E                  syntax error; write (A | B)!E or A | (B!E)
keyof A!E                         (keyof A)!E
A!E[]                             A!(E[]); write (A!E)[] for an array of Effects
User!![]                          Effect.Effect<User, never, []>; write (User!!)[] for an array
type Find = (id: string) => User!NotFound      (id: string) => Effect.Effect<User, NotFound>
type New = new () => User!NotFound             a constructor type returning an Effect
type G = () => A!E | B                         syntax error: ! mixed with |
A!(() => B)                       Effect.Effect<A, () => B>
X extends Y ? A!E : B             syntax error; write X extends Y ? (A!E) : B
A!E extends X ? 1 : 2             syntax error; write (A!E) extends X ? 1 : 2
x as Foo!;                        syntax error, as in TypeScript; write (x as Foo)!
x as Foo!!;                       x as Effect.Effect<Foo>
```

`(A | B)!E` is `Effect.Effect<A | B, E>`; `A | (B!E)` is `A | Effect.Effect<B, E>`.

**Fields.** A field's `Type` is parsed greedily, as in a TypeScript type member; then the field ends at `;`, `,`, a line break or `}`, so `{ a: string b: number }` is a syntax error and a union may continue on the next line:

```text
schema User { role:             one field, role: "admin" | "user"
  | "admin"
  | "user" }
```

A variant's `{` may follow a line break, as an error body's may; a line break before `{` is not a separator, so `data D { A` then `{ x: string } }` gives `A` the field `x`. `readonly` is allowed on any field; `error` and `data` fields are readonly either way. `data Empty {}` has no variants; it is an empty `Data.TaggedEnum`.

**Declarations.** `ClassHeritage` is TypeScript's class heritage, `extends` and `implements` clauses. `ServiceDeclaration`, `ErrorDeclaration` and `SchemaErrorDeclaration` are deliberately wider than the language, so `service Repo<T> { }`, `service S extends Base { }`, `error E<T> { }` and `error E { static x = 1 }` reach the coded static rules of [Failures](003-failures.md#error-declarations) and [Services](005-services.md#static-rules) instead of a generic syntax error. Grammar recovery also admits type parameters on a schema declaration with a field body and non-field members within that body for `EK1502` and `EK1505`, a parenthesized variant payload for `EK1606`, and an `abstract` effect method for `EK0108`. The alternatives don't overlap: a member that parses as a `Field`, `PropertySignature`, `MethodSignature`, `KeyMember` or `DefaultMember` is that member, never a rejected one, so `service S { a: number, b: string }` uses interface separators. `ClassMethod` includes ordinary TypeScript method overloads, getters and setters, with their class modifiers and decorator checks. A getter is accepted and the setter rule rejects a setter; a constructor parses as `RejectedElement` but gets the specific constructor diagnostic before the catch-all row. `EffectMethod` and `ProducerMethod` start with `effect` and a name, which no ordinary `ClassMethod` does (`effect() { }` is a method named `effect`). A `ClassMethod`, `EffectMethod` or `ProducerMethod` in an error body follows TypeScript's class-method checks (`private m()`, `protected`, `override`), as any class can (VIP-13); a `static` one is rejected by the `static` rule. A member gets one diagnostic: the first row of its chapter's table that names it; the `RejectedElement` or `RejectedMember` row applies only when no other row does, and a member that a [Functions](001-functions.md) `effect` rule rejects (`effect get`, `effect set`, `effect constructor`) gets the applicable Functions diagnostics, with no extra error-body category diagnostic.

```text
error E { id: string }            a Field
error E { id = "init" }           RejectedElement: an initializer
error E { private id: string }    RejectedElement: a modifier other than readonly
error E { get message() { } }     a ClassMethod (a getter)
error E { effect again() { } }    an EffectMethod
error E { m() { }; id: string }   a ClassMethod, the empty element ";", a Field
error E { effect get x() { } }    an EffectAccessor: the getter/setter rule alone
service S { a: number b: string } EK0908: no separator; write ; or a line break
error E { a: number b: string }   EK1306: no separator; write ; or a line break
error E implements I { }          parses; an implements clause is rejected
service S { static readonly key = "k" }   a KeyMember
service S { static readonly key: string = "k" }   a KeyMember
service S { static readonly key = `k` }   RejectedMember: not a string literal
service S { (x: number): string }   RejectedMember: a call signature
service S { static key = "k" }    RejectedMember: not a KeyMember
service S { x: number = 1 }       RejectedMember: an initializer
```

**Match arms.** [MatchArm](#matcharm) is the pinned draft's clause with VIP-7's `when` prefix and VIP-5's `throw` arm body. `default` is last, guards belong to `MatchPattern`, and every arm ends with `;`, the last one included; a newline is not a separator.


### ThrowExpression

<a id="throwexpressioninvalidpunctuator"></a>

[VIP-41](../vips/0041-throw-expressions.md) imports the [TC39 specification](../vips/tc39-throw-expressions/spec.emu) at commit `78b887751db4e380870a0a6bfc47319c50aa1404`. The following are its productions, with ECMAScript's other unary alternatives retained.

```text
UnaryExpression[Yield, Await] =
  "throw" UnaryExpression[?Yield, ?Await] [lookahead ∉ ThrowExpressionInvalidPunctuator]
ThrowExpressionInvalidPunctuator = "," | "<" | ">" | "<=" | ">="
  | "==" | "!=" | "===" | "!==" | "+" | "-" | "*" | "/" | "%" | "**"
  | "<<" | ">>" | ">>>" | "&" | "|" | "^" | "&&" | "||" | "??"
  | "=" | "+=" | "-=" | "*=" | "/=" | "%=" | "**=" | "<<=" | ">>=" | ">>>="
  | "&=" | "|=" | "^=" | "&&=" | "||=" | "??=" | "?"
ExpressionStatement[Yield, Await] =
  [lookahead ∉ { "{", "function", "async" [no LineTerminator here] "function",
                 "class", "let [", "throw" }] Expression[+In, ?Yield, ?Await] ";"
```

The operand and parent positions follow `UnaryExpression`; `throw` in statement position is `ThrowStatement`. The expression production has no no-line-terminator restriction after `throw`. The invalid-punctuator lookahead also applies to comma separators. Every invalid punctuator reports `EK1010` as an error. Parenthesize the operand or the throw to place an operator inside or outside it. ECMAScript automatic semicolon insertion applies. ASI can end a class field before the `*` of a following generator method. Rules about generators and where a throw is permitted remain separate. Where throwing is permitted is separately VIP-4's 2026-10-31 no-throw ruling (`EK0401`).


### VIP-43 productions

These productions belong to accepted [VIP-43](../vips/0043-theorems.md), which the compiler implements; [Appendix F](#syntax) gives their rules. A `TheoremDeclaration` or `SpecFunctionDeclaration` starts where a TypeScript declaration can start: a `StatementListItem`, or after `export`, `export default`, `declare` or `effect` on the same line, which parse and are then rule 4302. A `ProofBlock` is recognized where a `Statement` can start and is valid only as a `StatementListItem`, as a `let` declaration is. Anywhere else the three words are identifiers.

#### TheoremDeclaration

```text
TheoremDeclaration = TheoremStart TypeParameters? Params ReturnType? Block   (a return type parses, then rule 4303 rejects it)
```

#### TheoremStart

```text
TheoremStart = "theorem" [no LineTerminator here] [lookahead ∉ { as, satisfies, is }] BindingIdentifier [lookahead ∈ { "(", "<" }]
```

As in [EffectShorthand](#effectshorthand), `theorem as T`, `theorem satisfies (T)` and `theorem is P` stay expressions.

#### SpecFunctionDeclaration

```text
SpecFunctionDeclaration = "spec" [no LineTerminator here] (HoistableDeclaration | EffectFunction | EffectFunctionOverload | Producer)   (only a FunctionDeclaration is valid; generators, async and effect functions and overload signatures parse, then rule 4302 rejects them)
```

#### ProofBlock

```text
ProofBlock = "proof" [no LineTerminator here] Block
```

<!-- grammar-admission:start -->
<!-- Generated by scripts/generate-grammar-admission.mjs from docs/design/registry/grammar-admission.tsv; DO NOT EDIT. -->

### Grammar admission inventory

This implementation census records each parser or lowering hook and its specification authority. It does not admit syntax: the productions and prose above remain the independent grammar oracle. A `pending` row has no authority; `support` and `recovery` rows do not add language forms.

<details>
<summary>Parser and lowering hooks (1579 records)</summary>

| Hook | Form | Authority | Status | Reason |
| --- | --- | --- | --- | --- |
| ` parser/vibelang.go:Parser.isVibeLangFile ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | Declaration dispatch and synthesized node support |
| ` parser/vibelang.go:isVibeLangDeclarationWord ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | Declaration dispatch and synthesized node support |
| ` parser/vibelang.go:Parser.scanStartOfVibeLangDeclaration ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | Declaration dispatch and synthesized node support |
| ` parser/vibelang.go:Parser.scanStartOfVibeLangDeclarationInContext ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | Declaration dispatch in the enclosing ambient context; no additional syntax |
| ` parser/vibelang.go:Parser.isStartOfVibeLangDeclaration ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | Declaration dispatch and synthesized node support |
| ` parser/vibelang.go:Parser.parseVibeLangDeclaration ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | Declaration dispatch and synthesized node support |
| ` parser/vibelang.go:Parser.vibelangSynthesized ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | Declaration dispatch and synthesized node support |
| ` parser/vibelang.go:Parser.vibelangIntrinsic ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | Declaration dispatch and synthesized node support |
| ` parser/vibelang.go:Parser.vibelangSpanning ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | Declaration dispatch and synthesized node support |
| ` parser/vibelang.go:Parser.vibelangModifiers ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | Declaration dispatch and synthesized node support |
| ` parser/vibelang.go:Parser.vibelangAbstractMember ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | Declaration dispatch and synthesized node support |
| ` parser/vibelang.go:Parser.parseVibeLangMutable ` | ` admission:mutable-default ` | ` - ` | ` pending ` | VIP-15 preserves native writable defaults; mutable modifier is unadopted |
| ` parser/vibelang.go:Parser.nextTokenStartsMemberNameOnSameLine ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | Declaration dispatch and synthesized node support |
| ` parser/vibelang.go:Parser.vibelangReadonly ` | ` admission:mutable-default ` | ` - ` | ` pending ` | VIP-15 preserves native writable defaults; mutable modifier is unadopted |
| ` parser/vibelang.go:Parser.parseVibeLangEffectType ` | ` admission:effect-type ` | ` 900-appendices.md#EffectType ` | ` support ` | VIP-3 type shorthand and slots |
| ` parser/vibelang.go:Parser.parseVibeLangSlot ` | ` admission:effect-type ` | ` 900-appendices.md#EffectOperand ` | ` support ` | Appendix A: EffectOperand; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang.go:Parser.parseVibeLangSlotType ` | ` admission:effect-type ` | ` 900-appendices.md#EffectOperand ` | ` support ` | Appendix A: EffectOperand; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang.go:Parser.parseServiceDeclaration ` | ` admission:service ` | ` 900-appendices.md#ServiceDeclaration ` | ` admitted ` | VIP-9 member-body and written whole-shape services; legacy control branches remain pending |
| ` parser/vibelang.go:Parser.parseLayerDeclaration ` | ` admission:layer-declaration ` | ` 007-tooling.md `, ` 900-appendices.md ` | ` recovery ` | Retired layer declarations report `EK2121`; recovery retains existing diagnostics and lowering |
| ` parser/vibelang.go:Parser.parseVibeLangEntityExpression ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | Declaration dispatch and synthesized node support |
| ` parser/vibelang.go:Parser.scanLayerValueStart ` | ` admission:layer-declaration ` | ` 007-tooling.md `, ` 900-appendices.md ` | ` recovery ` | Retired layer declarations report `EK2121`; recovery retains existing diagnostics and lowering |
| ` parser/vibelang.go:Parser.parseLayerValue ` | ` admission:layer-declaration ` | ` 007-tooling.md `, ` 900-appendices.md ` | ` recovery ` | Retired layer declarations report `EK2121`; recovery retains existing diagnostics and lowering |
| ` parser/vibelang.go:Parser.scanLayerMethodStart ` | ` admission:layer-declaration ` | ` 007-tooling.md `, ` 900-appendices.md ` | ` recovery ` | Retired layer declarations report `EK2121`; recovery retains existing diagnostics and lowering |
| ` parser/vibelang.go:Parser.isStartOfVibeLangProvide ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 provider parsing and support |
| ` parser/vibelang.go:Parser.scanStartOfVibeLangProvide ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 provider parsing and support |
| ` parser/vibelang.go:Parser.scanVibeLangProvideArguments ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 provider parsing and support |
| ` parser/vibelang.go:Parser.parseVibeLangProvideStatement ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement `, ` 900-appendices.md#Provider ` | ` support ` | Appendix A: ProvideStatement, Provider; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang.go:Parser.vibelangProviders ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 provider parsing and support |
| ` parser/vibelang.go:Parser.parseVibeLangCatchClauses ` | ` admission:typed-catch ` | ` - ` | ` pending ` | VIP-5 forbids Effect try statements and typed catch clauses |
| ` parser/vibelang.go:isTypedCatchClause ` | ` admission:typed-catch ` | ` - ` | ` pending ` | VIP-5 forbids Effect try statements and typed catch clauses |
| ` parser/vibelang.go:clauseAnchor ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | Declaration dispatch and synthesized node support |
| ` parser/vibelang.go:Parser.vibelangCatchChain ` | ` admission:typed-catch ` | ` - ` | ` pending ` | VIP-5 forbids Effect try statements and typed catch clauses |
| ` parser/vibelang.go:Parser.vibelangClauseBody ` | ` admission:typed-catch ` | ` - ` | ` pending ` | VIP-5 forbids Effect try statements and typed catch clauses |
| ` parser/vibelang.go:Parser.vibelangClauseBodyOf ` | ` admission:typed-catch ` | ` - ` | ` pending ` | VIP-5 forbids Effect try statements and typed catch clauses |
| ` parser/vibelang.go:Parser.isStartOfHandleClause ` | ` admission:handlers ` | ` - ` | ` pending ` | Denied by VIP-35; no admission for handler syntax |
| ` parser/vibelang.go:Parser.parseVibeLangHandleStatement ` | ` admission:handlers ` | ` - ` | ` pending ` | Denied by VIP-35; no admission for handler syntax |
| ` parser/vibelang.go:Parser.parseHandleClause ` | ` admission:handlers ` | ` - ` | ` pending ` | Denied by VIP-35; no admission for handler syntax |
| ` parser/vibelang.go:Parser.parseHandleOperation ` | ` admission:handlers ` | ` - ` | ` pending ` | Denied by VIP-35; no admission for handler syntax |
| ` parser/vibelang.go:Parser.vibelangClauseResumes ` | ` admission:handlers ` | ` - ` | ` pending ` | Denied by VIP-35; no admission for handler syntax |
| ` parser/vibelang.go:Parser.parseSchemaDeclaration ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping |
| ` parser/vibelang.go:Parser.parseSchemaDeclaration@jsdoc-field-type ` | ` admission:schema-jsdoc-field-type ` | ` - ` | ` pending ` | VIP-15 requires an ordinary source `Type` in `Field`; JSDoc type prefixes `?`, `??`, `!` and `*` instead become an unsupported schema type with `EK2109` and lose the native syntax rejection |
| ` parser/vibelang.go:Parser.vibelangSchemaMember ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping |
| ` parser/vibelang.go:Parser.vibelangSchemaCall ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping |
| ` parser/vibelang.go:Parser.vibelangCalleeAnchor ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | Declaration dispatch and synthesized node support |
| ` parser/vibelang.go:Parser.vibelangTightCalleeAnchor ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | VIP-82 guarantee 3: a callee anchor on the byte before a missing blank |
| ` parser/vibelang.go:Parser.vibelangSchemaFields ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping |
| ` parser/vibelang.go:Parser.vibelangSchemaFieldsInside ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping: the property list ends inside the body brace |
| ` parser/vibelang.go:Parser.vibelangSchemaProperties ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping |
| ` parser/vibelang.go:Parser.vibelangUnsupportedSchema ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping |
| ` parser/vibelang.go:Parser.vibelangNonFieldSchema ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 and detail 247 retain non-field members for EK1505 |
| ` parser/vibelang.go:Parser.vibelangSchemaOf ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping |
| ` parser/vibelang.go:Parser.vibelangSchemaPropertyName ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping keeps `__proto__` a field name |
| ` parser/vibelang.go:vibelangSchemaLiteral ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping: a union of literals, parentheses only grouping |
| ` parser/vibelang.go:vibelangSchemaUnionMembers ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping: parenthesized unions flatten in source order |
| ` parser/vibelang.go:Parser.vibelangEntityExpression ` | ` admission:declaration-support ` | ` 900-appendices.md#DeclarationStart ` | ` support ` | Declaration dispatch and synthesized node support |
| ` parser/vibelang_block_do.go:Parser.nextTokenIsBlockOrDoBlock ` | ` admission:block-do ` | ` - ` | ` pending ` | Unadopted block do recovery spelling |
| ` parser/vibelang_block_do.go:Parser.rejectVibeLangBlockDo ` | ` admission:block-do ` | ` - ` | ` pending ` | Unadopted block do recovery spelling |
| ` parser/vibelang_blocks.go:Parser.isStartOfVibeLangThrowExpression ` | ` admission:throw-expression ` | ` 900-appendices.md `, ` 003-failures.md ` | ` support ` | VIP-41: TC39 throw expressions (Appendix A ThrowExpression); EK1010 is the invalid-punctuator restriction |
| ` parser/vibelang_blocks.go:Parser.parseVibeLangThrowExpression ` | ` admission:throw-expression ` | ` 900-appendices.md `, ` 003-failures.md ` | ` support ` | VIP-41: TC39 throw expressions (Appendix A ThrowExpression); EK1010 is the invalid-punctuator restriction |
| ` parser/vibelang_blocks.go:Parser.isStartOfVibeLangDoExpression ` | ` admission:do ` | ` 002-running.md ` | ` support ` | VIP-2 pinned do expression and completion support |
| ` parser/vibelang_blocks.go:Parser.nextTokenIsOpenBraceToken ` | ` admission:do ` | ` 002-running.md ` | ` support ` | VIP-2 pinned do expression and completion support |
| ` parser/vibelang_blocks.go:Parser.parseVibeLangDoExpression ` | ` admission:do ` | ` 002-running.md ` | ` support ` | VIP-2 pinned do expression and completion support |
| ` parser/vibelang_blocks.go:Parser.vibelangInvoked ` | ` admission:do ` | ` 002-running.md ` | ` support ` | VIP-2 pinned do expression and completion support |
| ` parser/vibelang_trailing_legacy.go:Parser.isLegacyTrailingBlockStart ` | ` admission:trailing-block ` | ` 900-appendices.md ` | ` recovery ` | Denied by VIP-11; Appendix C private compatibility decoding only for EK1101 diagnosis and preserving migration; ordinary parsing stays TypeScript; not language admission |
| ` parser/vibelang_trailing_legacy.go:isLegacyTrailingBlockHead ` | ` admission:trailing-block ` | ` 900-appendices.md ` | ` recovery ` | Denied by VIP-11; Appendix C private compatibility decoding only for EK1101 diagnosis and preserving migration; ordinary parsing stays TypeScript; not language admission |
| ` parser/vibelang_trailing_legacy.go:Parser.parseLegacyTrailingBlock ` | ` admission:trailing-block ` | ` 900-appendices.md ` | ` recovery ` | Denied by VIP-11; Appendix C private compatibility decoding only for EK1101 diagnosis and preserving migration; ordinary parsing stays TypeScript; not language admission |
| ` parser/vibelang_blocks.go:isVibeLangMaskMarker ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible `, ` 900-appendices.md#Restore `, ` 900-appendices.md#Interruptible ` | ` support ` | VIP-22 internal interruption markers have no completion value; VIP-2 preserves preceding completion |
| ` parser/vibelang_catch.go:Parser.isVibeLangCatchExpression ` | ` admission:catch ` | ` 900-appendices.md#CatchExpression ` | ` admitted ` | VIP-5 literal handler production; value handler recovery audited separately |
| ` parser/vibelang_catch.go:Parser.parseVibeLangCatchRest ` | ` admission:catch ` | ` 900-appendices.md#CatchExpression ` | ` admitted ` | VIP-5 literal handler production; value handler recovery audited separately |
| ` parser/vibelang_catch.go:Parser.parseVibeLangCatchHandler ` | ` admission:catch ` | ` 900-appendices.md#CatchExpression ` | ` admitted ` | VIP-5 literal handler production; value handler recovery audited separately |
| ` parser/vibelang_catch.go:Parser.nextTokenIsEqualsGreaterThanToken ` | ` admission:catch ` | ` 900-appendices.md#CatchExpression ` | ` admitted ` | VIP-5 literal handler production; value handler recovery audited separately |
| ` parser/vibelang_data.go:Parser.scanDataName ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-16/28 declarations and generated constructors |
| ` parser/vibelang_data.go:Parser.parseDataDeclaration ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-16/28 declarations and generated constructors |
| ` parser/vibelang_data.go:Parser.parseDataDeclaration@empty-type-parameters ` | ` admission:data-empty-type-parameters ` | ` - ` | ` pending ` | Appendix A: `DataDeclaration` takes TypeScript's `TypeParameters`, which needs one `TypeParameter`; `data D<> { }` reports no `TS1098` where a class, error or service does |
| ` parser/vibelang_data.go:Parser.parseDataVariant ` | ` admission:data ` | ` 900-appendices.md#Variant ` | ` support ` | Appendix A: Variant; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_data.go:Parser.parseVibeLangFields ` | ` admission:schema-data-fields ` | ` 900-appendices.md#SchemaDeclaration `, ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-15 and VIP-16/28 shared field parsing; `schema` and `data` field separators keep their declaration-specific diagnostics |
| ` parser/vibelang_data.go:schemaFieldSeparatorDiagnostic ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` recovery ` | VIP-15: `EK1504` reports a missing schema field separator |
| ` parser/vibelang_data.go:Parser.dataDefinition ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-16/28 declarations and generated constructors |
| ` parser/vibelang_data.go:Parser.dataReference ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-16/28 declarations and generated constructors |
| ` parser/vibelang_data.go:Parser.dataType ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-16/28 declarations and generated constructors |
| ` parser/vibelang_data.go:Parser.dataGenericConstructors ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-16/28 declarations and generated constructors |
| ` parser/vibelang_data.go:Parser.dataModifiers ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-16/28 declarations and generated constructors |
| ` parser/vibelang_data.go:DataDefinitionName ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-16/28 declarations and generated constructors |
| ` parser/vibelang_data.go:IsDataDeclaration ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-16/28 declarations and generated constructors |
| ` parser/vibelang_data.go:DataVariants ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-16/28 declarations and generated constructors |
| ` parser/vibelang_data.go:IsDataConstructors ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-16/28 declarations and generated constructors |
| ` parser/vibelang_effect.go:Parser.isVibeLangEffectWord ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction ` | ` support ` | VIP-1 function-kind parsing and recovery |
| ` parser/vibelang_machine.go:Parser.isVibeLangMachineEffectWord ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction ` | ` support ` | VIP-82 contextual machine-mode ef keyword |
| ` parser/vibelang_machine.go:Parser.scanStartOfMachineEffectDeclaration ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction `, ` 900-appendices.md#Producer ` | ` support ` | VIP-82 machine-mode ef/ef* declaration lookahead |
| ` parser/vibelang_machine.go:Parser.scanBalancedFunctionHeadHasBodyOrReturn ` | ` admission:effect ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-82 ef* producer head disambiguation from multiplication |
| ` parser/vibelang_machine.go:Parser.parseMachineEffectDeclaration ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction `, ` 900-appendices.md#Producer ` | ` admitted ` | VIP-82 machine-mode ef/ef* function and producer declarations |
| ` parser/vibelang_machine.go:MachineEffectHead ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction ` | ` support ` | VIP-82 machine-mode head shape the ef/ef* lookahead and converter share |
| ` parser/vibelang_machine.go:hasLineBreak ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction ` | ` support ` | VIP-82 same-line test for ef and callee anchors |
| ` parser/vibelang_machine.go:isExpressionOperatorName ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction ` | ` support ` | VIP-82 ef followed by as, satisfies or is continues an expression |
| ` parser/vibelang_machine.go:onlyExportOrDeclareBefore ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction ` | ` support ` | VIP-82 ef starts a declaration only after export or declare |
| ` parser/vibelang_machine.go:vibeLangNodeAt ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction ` | ` support ` | VIP-82 innermost written node at a position, leaving out synthesized nodes |
| ` parser/vibelang_effect.go:Parser.scanStartOfShorthandFunction ` | ` admission:effect ` | ` 900-appendices.md#EffectShorthand ` | ` recovery ` | VIP-1: shorthand recognition only for its specified rejection |
| ` parser/vibelang_effect.go:Parser.scanStartOfEffectDeclaration ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction `, ` 900-appendices.md#Producer `, ` 900-appendices.md#EffectShorthand ` | ` support ` | Appendix A: EffectFunction, Producer, EffectShorthand; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_effect.go:Parser.isStartOfAsyncShorthand ` | ` admission:async-shorthand ` | ` 900-appendices.md#EffectShorthand ` | ` recovery ` | VIP-1: explicitly specified recovery for EK0101; not language admission |
| ` parser/vibelang_effect.go:Parser.parseEffectDeclaration ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction `, ` 900-appendices.md#Producer `, ` 900-appendices.md#EffectShorthand ` | ` support ` | Appendix A: EffectFunction, Producer, EffectShorthand; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_effect.go:Parser.parseShorthandFunctionDeclaration ` | ` admission:async-shorthand ` | ` 900-appendices.md#EffectShorthand ` | ` recovery ` | VIP-1: explicitly specified recovery for EK0101; not language admission |
| ` parser/vibelang_effect.go:Parser.markEffect ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction ` | ` support ` | VIP-1 function-kind parsing and recovery |
| ` parser/vibelang_effect.go:Parser.tryParseVibeLangEffectArrow ` | ` admission:effect ` | ` 900-appendices.md#EffectArrow ` | ` support ` | Appendix A: EffectArrow; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_effect.go:Parser.tryParseVibeLangBareEffectArrow ` | ` admission:effect ` | ` 900-appendices.md#EffectArrow ` | ` recovery ` | VIP-1/detail247: bare typed or generic Effect arrow heads are recovered only to report EK0109; not language admission |
| ` parser/vibelang_effect.go:Parser.isStartOfVibeLangEffectExpression ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction `, ` 900-appendices.md#EffectBlock ` | ` support ` | Appendix A: EffectFunction, EffectBlock; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_effect.go:Parser.parseVibeLangEffectExpression ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction `, ` 900-appendices.md#EffectBlock ` | ` support ` | Appendix A: EffectFunction, EffectBlock; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_effect.go:Parser.isStartOfVibeLangEffectTypeMember ` | ` admission:effect ` | ` 001-functions.md ` | ` recovery ` | VIP-1 EK0108: recover recognized forbidden type-member modifiers for rejection and preserving removal; does not admit Effect type members |
| ` parser/vibelang_effect.go:Parser.isStartOfVibeLangEffectMember ` | ` admission:effect ` | ` 900-appendices.md#EffectMethod `, ` 900-appendices.md#ProducerMethod `, ` 900-appendices.md#EffectAccessor ` | ` support ` | Appendix A: EffectMethod, ProducerMethod, EffectAccessor; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_effect.go:Parser.parseVibeLangEffectMember ` | ` admission:effect ` | ` 900-appendices.md#EffectMethod `, ` 900-appendices.md#ProducerMethod `, ` 900-appendices.md#EffectAccessor ` | ` support ` | Appendix A: EffectMethod, ProducerMethod, EffectAccessor; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_effect.go:Parser.vibelangEffectMember ` | ` admission:effect ` | ` 900-appendices.md#EffectMethod `, ` 900-appendices.md#ProducerMethod ` | ` support ` | Appendix A: EffectMethod, ProducerMethod; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_errors.go:Parser.isStartOfVibeLangSchemaError ` | ` admission:error ` | ` 900-appendices.md#SchemaErrorDeclaration ` | ` support ` | Appendix A: SchemaErrorDeclaration; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_errors.go:Parser.parseErrorDeclaration ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration `, ` 900-appendices.md#SchemaErrorDeclaration ` | ` support ` | Appendix A: ErrorDeclaration, SchemaErrorDeclaration; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_errors.go:Parser.parseErrorDeclaration@abstract-error ` | ` admission:abstract-error ` | ` - ` | ` pending ` | Appendix A: ErrorStart is `error` [no LineTerminator here] BindingIdentifier and admits no modifier; an abstract error root compiles with only an interim legacy-form warning |
| ` parser/vibelang_errors.go:Parser.parseErrorDeclaration@jsdoc-schema-field-type ` | ` admission:schema-jsdoc-field-type ` | ` - ` | ` pending ` | VIP-29 maps schema-error fields through VIP-15; recovered JSDoc type prefixes leave only `EK2109` after mapping instead of a native syntax rejection |
| ` parser/vibelang_errors.go:Parser.parseVibeLangErrorHeritage ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.isVibeLangFieldComma ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.parseVibeLangFieldComma ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.parseVibeLangErrorElement ` | ` admission:error ` | ` 900-appendices.md#ErrorBody ` | ` support ` | Appendix A: ErrorBody; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_errors.go:isVibeLangErrorField ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:isVibeLangTagField ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.vibelangErrorFieldSignatures ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.vibelangMoveJSDoc ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.vibelangErrorFields ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:slicesSortByPos ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.vibelangErrorTag ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.vibelangErrorHeritage ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.vibelangErrorRoot ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.vibelangErrorSelf ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.vibelangSchemaErrorFields ` | ` admission:error ` | ` 900-appendices.md#SchemaErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.vibelangSchemaErrorRoot ` | ` admission:error ` | ` 900-appendices.md#SchemaErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.vibelangSchemaErrorSubclass ` | ` admission:error ` | ` 900-appendices.md#SchemaErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.vibelangErrorRegistration ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-7/13/29 own error tag matchers and schema-family registration |
| ` parser/vibelang_errors.go:Parser.vibelangErrorSubclass ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.vibelangDeclareField ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.vibelangErrorConstructor ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_errors.go:Parser.vibelangSynthesizedEntityName ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration ` | ` support ` | VIP-13/29 error declarations, members and recovery |
| ` parser/vibelang_fibers.go:Parser.tokenRange ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17/19 fork and concurrent-loop helpers; legacy paths below |
| ` parser/vibelang_fibers.go:Parser.isStartOfVibeLangFork ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17/19 fork and concurrent-loop helpers; legacy paths below |
| ` parser/vibelang_fibers.go:Parser.parseVibeLangFork ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17/19 fork and concurrent-loop helpers; legacy paths below |
| ` parser/vibelang_fibers.go:Parser.parseVibeLangForkOwner ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17 named owners fork.in, fork.scoped and fork.detached, with EK1705 for another name |
| ` vibelang/fork_owners.go:checkForkOwner ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17 reports EK1703 and EK1706 for named fork owners |
| ` vibelang/fork_owners.go:forkOwnerRejected ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17 lets EK1703 and EK1706 own a generated call's argument error |
| ` vibelang/fork_owners.go:forkScopeRejected ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17 fork.in scope assignability, EK1706 |
| ` vibelang/fork_owners.go:init ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17 registers EK1705 and EK1706 |
| ` vibelang/fork_owners.go:isForkOwner ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17 recognizes fork.in, fork.scoped and fork.detached calls |
| ` vibelang/fork_owners.go:lowering.forkOwnerCall ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17 writes Effect.forkIn, forkScoped or forkDetach, with the scope first |
| ` parser/vibelang_fibers.go:Parser.forkBraceIsObjectOperand ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17 brace after fork in Effect code is an object UnaryExpression, as after await |
| ` parser/vibelang_fibers.go:Parser.isStartOfVibeLangJoin ` | ` admission:join ` | ` 900-appendices.md#JoinExpression ` | ` support ` | VIP-17 single Fiber operand; aggregate meaning not admitted |
| ` parser/vibelang_fibers.go:Parser.parseVibeLangJoin ` | ` admission:join ` | ` 900-appendices.md#JoinExpression ` | ` support ` | VIP-17 single Fiber operand; aggregate meaning not admitted |
| ` parser/vibelang_fibers.go:Parser.vibelangProgramArrow ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17/19 fork and concurrent-loop helpers; legacy paths below |
| ` parser/vibelang_fibers.go:Parser.inNativeAwaitContext ` | ` admission:native-await-context ` | ` 001-functions.md `, ` 007-tooling.md ` | ` support ` | VIP-26 native await grammar keeps TS1308 in synchronous namespace bodies without inheriting module suspension permission |
| ` parser/vibelang_fibers.go:Parser.isVibeLangAwait ` | ` admission:legacy-await ` | ` - ` | ` pending ` | VIP-5/18 replace implicit await and await operations |
| ` parser/vibelang_fibers.go:Parser.nextTokenStartsAwaitOperand ` | ` admission:legacy-await ` | ` - ` | ` pending ` | VIP-5/18 replace implicit await and await operations |
| ` parser/vibelang_fibers.go:Parser.parseVibeLangAwait ` | ` admission:legacy-await ` | ` - ` | ` pending ` | VIP-5/18 replace implicit await and await operations |
| ` parser/vibelang_fibers.go:Parser.isVibeLangAwaitOperation ` | ` admission:legacy-await ` | ` - ` | ` pending ` | VIP-5/18 replace implicit await and await operations |
| ` parser/vibelang_fibers.go:Parser.nextTokensStartAwaitOperation ` | ` admission:legacy-await ` | ` - ` | ` pending ` | VIP-5/18 replace implicit await and await operations |
| ` parser/vibelang_fibers.go:Parser.parseVibeLangAwaitOperation ` | ` admission:legacy-await ` | ` - ` | ` pending ` | VIP-5/18 replace implicit await and await operations |
| ` parser/vibelang_fibers.go:Parser.isStartOfVibeLangSelect ` | ` admission:select ` | ` - ` | ` pending ` | No accepted VIP adopts select syntax |
| ` parser/vibelang_fibers.go:Parser.nextTokenIsOpenBraceOnSameLine ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17/19 fork and concurrent-loop helpers; legacy paths below |
| ` parser/vibelang_fibers.go:Parser.parseVibeLangSelect ` | ` admission:select ` | ` - ` | ` pending ` | No accepted VIP adopts select syntax |
| ` parser/vibelang_fibers.go:Parser.labelSelectBreaks ` | ` admission:select ` | ` - ` | ` pending ` | No accepted VIP adopts select syntax |
| ` parser/vibelang_fibers.go:Parser.jumpKeywordRange ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17/19 fork and concurrent-loop helpers; legacy paths below |
| ` parser/vibelang_fibers.go:isFunctionOrClassBoundary ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17/19 fork and concurrent-loop helpers; legacy paths below |
| ` parser/vibelang_fibers.go:Parser.isVibeLangConcurrentFor ` | ` admission:for-concurrent ` | ` 900-appendices.md#ForConcurrent ` | ` support ` | VIP-19 concurrent loop |
| ` parser/vibelang_fibers.go:Parser.nextTokenStartsConcurrentDeclaration ` | ` admission:for-concurrent ` | ` 900-appendices.md#ForConcurrent ` | ` support ` | VIP-19 declaration and assignment head recovery distinguishes the head from a limit; invalid heads receive EK1906 |
| ` parser/vibelang_fibers.go:Parser.parseVibeLangConcurrentFor ` | ` admission:for-concurrent ` | ` 900-appendices.md#ForConcurrent ` | ` support ` | VIP-19 concurrent loop |
| ` parser/vibelang_concurrent_returns.go:Parser.doConcurrentItemJump ` | ` admission:for-concurrent ` | ` 900-appendices.md#ForConcurrent `, ` 002-running.md ` | ` recovery ` | VIP-19: forbidden jumps in concurrent item work retain EK1903, EK1904 or EK1905, including in computed names and decorators; admits no syntax |
| ` parser/vibelang_fibers.go:Parser.rewriteConcurrentJumps ` | ` admission:for-concurrent ` | ` 900-appendices.md#ForConcurrent ` | ` support ` | VIP-19 concurrent loop |
| ` parser/vibelang_match.go:Parser.isStartOfVibeLangMatch ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 900-appendices.md#AsyncMatchExpression ` | ` support ` | Appendix A: MatchExpression, AsyncMatchExpression; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_match.go:Parser.scanStartOfVibeLangMatch ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 900-appendices.md#AsyncMatchExpression ` | ` support ` | Appendix A: MatchExpression, AsyncMatchExpression; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_match.go:Parser.lookAheadToVibeLangMatch ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 900-appendices.md#AsyncMatchExpression ` | ` support ` | Appendix A: MatchExpression, AsyncMatchExpression; keeps the lookahead's verdict for each match word and context, so nested match( forms scan once; introduces no syntax |
| ` parser/vibelang_match.go:Parser.nextMatchWord ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7: match, when, and, or and not are spelled literally; an escaped spelling reports TS1260; introduces no syntax |
| ` parser/vibelang_match.go:Parser.isMatchWord ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.parseVibeLangMatch ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 900-appendices.md#AsyncMatchExpression ` | ` support ` | Appendix A: MatchExpression, AsyncMatchExpression; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_match.go:Parser.parseMatchArmBody ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | Appendix A: ArmBody is Expression[+In] or throw Expression; a comma before the next arm stays the EK0701 separator |
| ` parser/vibelang_match.go:Parser.nextTokenStartsMatchArm ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | Appendix A: tells the comma operator in an ArmBody from a comma written for the arm separator; introduces no syntax |
| ` parser/vibelang_match.go:Parser.skipToMatchArm ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` recovery ` | VIP-7: after a token that starts no arm, recovery resumes at the next separator or arm so EK0707 reports once |
| ` parser/vibelang_match.go:Parser.combinatorWord ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.parseMatchPattern ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.parseMatchUnaryPattern ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.nextTokenStartsPattern ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.tokenStartsPattern ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.parseMatchPrimaryPattern ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.parseMatchValueExpression ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.isMatchMetaProperty ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: a pattern member expression may start with import.meta or new.target |
| ` parser/vibelang_match.go:Parser.parseMatchMetaProperty ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: parse the MetaProperty that starts a pattern member expression |
| ` parser/vibelang_match.go:Parser.parseMatchListPattern ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.nextTokenEndsPatternKey ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned MatchProperty: let, const and var are property keys when the next token ends a key |
| ` parser/vibelang_match.go:invalidRest ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned early error: a rest pattern is not a bare member expression (EK0707); introduces no syntax |
| ` parser/vibelang_match.go:Parser.parseMatchListPattern@pattern-rest-ellipsis ` | ` admission:pattern-rest-ellipsis ` | ` - ` | ` pending ` | VIP-7 pinned `MatchRestElement` admits one ellipsis and an optional `MatchPattern`; a repeated ellipsis with a binding in a `var` loop condition reports only checker errors |
| ` parser/vibelang_match.go:Parser.parseVibeLangIs@unhomed-pattern-grammar ` | ` admission:unhomed-pattern-grammar ` | ` - ` | ` pending ` | VIP-7 pinned `MatchList` puts its rest element last and a `MatchProperty` colon takes a `MatchPattern`; a binding `is` pattern with no lexical home reports only its placement error, which covers the `EK0707` of a missing pattern or of an element after the rest |
| ` parser/vibelang_match.go:Parser.parseVibeLangIs@unhomed-pattern-subject ` | ` admission:unhomed-pattern-subject ` | ` - ` | ` pending ` | VIP-7 and VIP-17: a binding `is` pattern with no lexical home discards an outside-Effect `fork` or `join` subject before its context rejection; independent deferred pattern syntax errors retain their diagnostics |
| ` parser/vibelang_match.go:Parser.parseMatchObjectPattern ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.isVibeLangIs ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:VibeLangIsRecoveryBindingDeclaration ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 004-match.md ` | ` recovery ` | VIP-7: identifies a rejected duplicate is binding so the binder gives it a recovery symbol; introduces no syntax (6a741ef0) |
| ` parser/vibelang_match.go:VibeLangIsInitializerDeclaration ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 004-match.md ` | ` recovery ` | VIP-7: maps a generated is-pattern assignment to its recovery declaration; source references keep ordinary lexical resolution; introduces no syntax (6a741ef0) |
| ` parser/vibelang_match.go:Parser.parseVibeLangIs ` | ` admission:is ` | ` 004-match.md ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:patternHasBindings ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.mIdent ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.mTemp ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.freshenVibeLangTemps ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 900-appendices.md#DataDeclaration `, ` 006-data.md ` | ` support ` | VIP-7 matcher temporary hygiene and VIP-28 generic-data helper names follow lexical identifier roles |
| ` parser/vibelang_match.go:Parser.mToken ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.mString ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.mBinary ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:nodesSpan ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.mParens ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.mCall ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.mProperty ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.mElement ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.mNumber ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.mKeyword ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.mBlock ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.mConst ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.patternErrorCall ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.cloneIdentExpression ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.subjectPath ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.propertyPath ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:isLiteralKey ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.patternKeyType ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 preserves the source computed key type while capturing its runtime property key once |
| ` parser/vibelang_match.go:Parser.capturePatternKey ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 evaluates and converts each computed key once before presence, value and rest operations |
| ` parser/vibelang_match.go:Parser.propertyKeyTest ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:BuiltinMatcherNamed ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:dottedName ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.matcherTest ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.compilePattern ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:IsSignedNumberZero ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.enterSubject ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:isPropertyChain ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:subjectReads ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.compileList ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.inlinePattern ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.inlineNotPattern ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7 negated patterns keep binding declarations in the outer home and initialize them conditionally |
| ` parser/vibelang_match.go:Parser.joinTests ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:testsSpan ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.emitSteps ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.isExpression ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.matchStatements ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.matchFunctionCall ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.matchReturnStatement ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.matchReturnStatementAt ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.matchStatement ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:conjuncts ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.conditionSteps ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:endsInJump ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.restructureVibeLangWhile ` | ` admission:is-binding-tdz ` | ` 004-match.md ` | ` support ` | VIP-7: give `while` conditions fresh loop-head binding cells, including bindings below the condition's `&&` chain |
| ` parser/vibelang_match.go:Parser.keywordRangeAt ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 pinned matcher parsing and lowering helpers |
| ` parser/vibelang_match.go:Parser.mPatternRead ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 marks property and positional reads for match binding type inference |
| ` parser/vibelang_match.go:Parser.hoistVibeLangIs ` | ` admission:is ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004 binding homes for `is`; synthesized `let` hoisting supports explicit source homes |
| ` parser/vibelang_match.go:Parser.hoistDeclaration ` | ` admission:is ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004 binding homes for `is`; synthesized `let` hoisting supports explicit source homes |
| ` parser/vibelang_match.go:Parser.hoistStatementIs ` | ` admission:is ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004 binding homes for `is`; synthesized `let` hoisting supports explicit source homes |
| ` parser/vibelang_match.go:Parser.hoistConciseBody ` | ` admission:is ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004 binding homes for `is`; synthesized `let` hoisting supports explicit source homes |
| ` parser/vibelang_match.go:Parser.hoistInitializerBody ` | ` admission:is ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004 binding homes for `is`; synthesized `let` hoisting supports explicit source homes |
| ` parser/vibelang_match.go:Parser.hoistForHead ` | ` admission:is ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004 binding homes for `is`; synthesized `let` hoisting supports explicit source homes |
| ` parser/vibelang_match.go:Parser.recordForEachIsHome ` | ` admission:is ` | ` 004-match.md ` | ` support ` | VIP-7: records separate RHS and destructuring-default binding homes for for-in/of heads |
| ` parser/vibelang_match.go:hoistedDeclarator ` | ` admission:is ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004 binding homes for `is`; synthesized `let` hoisting supports explicit source homes |
| ` parser/vibelang_match.go:Parser.mLetList ` | ` admission:is ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004 binding homes for `is`; synthesized `let` hoisting supports explicit source homes |
| ` parser/vibelang_match.go:Parser.takeHoists ` | ` admission:is ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004 binding homes for `is`; synthesized `let` hoisting supports explicit source homes |
| ` parser/vibelang_match.go:Parser.parseEmbeddedStatement ` | ` admission:is ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004 binding homes for `is`; synthesized `let` hoisting supports explicit source homes |
| ` parser/vibelang_modules.go:Parser.isStartOfVibeLangModuleDeclaration ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a top-level module declaration whose body is TypeScript, and identifier module specifiers |
| ` parser/vibelang_modules.go:Parser.parseVibeLangModuleDeclaration ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a top-level module declaration whose body is TypeScript, and identifier module specifiers |
| ` parser/vibelang_modules.go:Parser.skipTypeScriptModuleBody ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a top-level module declaration whose body is TypeScript, and identifier module specifiers |
| ` parser/vibelang_modules.go:Parser.parseVibeLangModuleReference ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a top-level module declaration whose body is TypeScript, and identifier module specifiers |
| ` parser/vibelang_modules.go:Parser.parseVibeLangModuleReference@require-identifier ` | ` admission:module-require-identifier ` | ` - ` | ` pending ` | VIP-40 admits identifier specifiers in static import declarations; the inherited TypeScript `ExternalModuleReference` requires a `StringLiteral`, but this shared path also accepts `require(identifier)` |
| ` parser/vibelang_modules.go:Parser.parseVibeLangModuleDeclaration@redeclared-body ` | ` admission:module-redeclared-body ` | ` - ` | ` pending ` | VIP-40 and Appendix A: a module that redeclares a name of its file reports EK4005 and its body is never compiled, so the body loses its native grammar errors (a doubled modifier, TS1030) |
| ` parser/vibelang_modules.go:Parser.vibelangModuleReference ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a top-level module declaration whose body is TypeScript, and identifier module specifiers |
| ` parser/vibelang_modules.go:Parser.isVibeLangModuleImport ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a top-level module declaration whose body is TypeScript, and identifier module specifiers |
| ` parser/vibelang_modules.go:Parser.nextTokenIsVibeLangModuleSpecifier ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a default import named defer or source from an identifier module specifier is an ordinary import; the phase reading needs its own from after the binding |
| ` parser/vibelang_modules.go:Parser.isVibeLangPhaseWordModuleImport ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: import defer; with an explicit statement end imports the module declaration named defer for its effects; a bare line break keeps the phase reading |
| ` parser/vibelang_modules.go:Parser.parseVibeLangModuleImport ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a top-level module declaration whose body is TypeScript, and identifier module specifiers |
| ` parser/vibelang_modules.go:moduleDeclarationFileNamePart ` | ` admission:inline-module ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: injective portable encoding preserves exact module names, including case and Unicode distinctions |
| ` parser/vibelang_modules.go:ModuleDeclarationFileSuffix ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a top-level module declaration whose body is TypeScript, and identifier module specifiers |
| ` parser/vibelang_modules.go:ModuleDeclarationSpecifier ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a top-level module declaration whose body is TypeScript, and identifier module specifiers |
| ` parser/vibelang_modules.go:IsVibeLangModuleDeclaration ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a top-level module declaration whose body is TypeScript, and identifier module specifiers |
| ` parser/vibelang_modules.go:IsVibeLangModuleReference ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a top-level module declaration whose body is TypeScript, and identifier module specifiers |
| ` parser/vibelang_modules.go:ModuleDeclarationBody ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a top-level module declaration whose body is TypeScript, and identifier module specifiers |
| ` parser/vibelang_modules.go:Parser.attachVibeLangModules ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a top-level module declaration whose body is TypeScript, and identifier module specifiers |
| ` parser/vibelang_modules.go:parseModuleBody ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a top-level module declaration whose body is TypeScript, and identifier module specifiers |
| ` parser/vibelang_modules.go:blankOutside ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a top-level module declaration whose body is TypeScript, and identifier module specifiers |
| ` parser/vibelang_pipes.go:Parser.isPipeOperator ` | ` admission:pipe ` | ` 900-appendices.md#PipeExpression ` | ` support ` | VIP-23 pinned Hack pipe and topic |
| ` parser/vibelang_pipes.go:Parser.parsePipeRest ` | ` admission:pipe ` | ` 900-appendices.md#PipeExpression ` | ` support ` | VIP-23 pinned Hack pipe and topic |
| ` parser/vibelang_pipes.go:isFunctionLiteral ` | ` admission:pipe ` | ` 900-appendices.md#PipeExpression ` | ` support ` | VIP-23 pinned Hack pipe and topic |
| ` parser/vibelang_pipes.go:runsCall ` | ` admission:pipe ` | ` 900-appendices.md#PipeExpression ` | ` support ` | VIP-23 pinned Hack pipe and topic |
| ` parser/vibelang_pipes.go:Parser.parseTopicReference ` | ` admission:pipe ` | ` 900-appendices.md#PipeExpression ` | ` support ` | VIP-23 pinned Hack pipe and topic |
| ` parser/vibelang_pipes.go:curriedPipeStage ` | ` admission:pipe ` | ` 900-appendices.md#PipeExpression ` | ` support ` | VIP-23 pinned Hack pipe and topic |
| ` parser/vibelang_pipes.go:Parser.parsePipeBodyBinaryOrArrow ` | ` admission:pipe ` | ` 900-appendices.md#PipeBody ` | ` recovery ` | VIP-23/details246-247: recover a whole bare arrow and report EK2301; parentheses and nested arrows keep their existing admission |
| ` parser/vibelang_pipes.go:Parser.rejectPipeConditional ` | ` admission:pipe ` | ` 900-appendices.md#PipeBody ` | ` recovery ` | EK2301: a conditional after a pipe body has no valid reading; not language admission |
| ` parser/vibelang_producer_returns.go:Parser.doProducerValuedReturn ` | ` admission:producer ` | ` 900-appendices.md#Producer `, ` 002-running.md ` | ` recovery ` | VIP-21: a valued return in a producer retains `EK2128` in definition-time expressions; admits no syntax |
| ` parser/vibelang_primitives.go:isVibeLangMaskWord ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible `, ` 900-appendices.md#Restore `, ` 900-appendices.md#Interruptible ` | ` support ` | Appendix A: Uninterruptible, Restore, Interruptible; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_primitives.go:Parser.isStartOfVibeLangMaskBlock ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible `, ` 900-appendices.md#Restore `, ` 900-appendices.md#Interruptible ` | ` support ` | Appendix A: Uninterruptible, Restore, Interruptible; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_primitives.go:Parser.parseVibeLangMaskBlock ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible `, ` 900-appendices.md#Restore `, ` 900-appendices.md#Interruptible ` | ` support ` | Appendix A: Uninterruptible, Restore, Interruptible; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_primitives.go:Parser.parseVibeLangFinallyBlock ` | ` admission:finally-exit ` | ` - ` | ` pending ` | VIP-5 forbids Effect try/finally syntax |
| ` parser/vibelang_primitives.go:isCauseCatchClause ` | ` admission:finally-exit ` | ` - ` | ` pending ` | VIP-5 forbids Effect try/finally syntax |
| ` parser/vibelang_schema_alias.go:Parser.scanSchemaAliasStart ` | ` admission:schema-alias ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 aliases and companions |
| ` parser/vibelang_schema_alias.go:Parser.parseSchemaAliasDeclaration ` | ` admission:schema-alias ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 aliases and companions |
| ` parser/vibelang_schema_alias.go:Parser.vibelangSchemaType ` | ` admission:schema-alias ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 aliases and companions |
| ` parser/vibelang_schema_alias.go:Parser.vibelangCompanionLoc ` | ` admission:schema-alias ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 aliases and companions |
| ` parser/vibelang_schema_alias.go:IsSchemaAliasDeclaration ` | ` admission:schema-alias ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 aliases and companions |
| ` parser/vibelang_schema_tuple.go:Parser.vibelangSchemaTuple ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping of literal variadic tuple types |
| ` parser/vibelang_schema_tuple.go:Parser.vibelangSchemaTupleGrammar ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping of literal variadic tuple types |
| ` parser/vibelang_schema_tuple.go:Parser.vibelangSchemaTuplePositions ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping of literal variadic tuple types |
| ` parser/vibelang_schema_tuple.go:schemaTupleElement ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping of literal variadic tuple types |
| ` parser/vibelang_schema_tuple.go:schemaLiteralRestTuple ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping of literal variadic tuple types |
| ` parser/vibelang_schema_tuple.go:schemaTupleHasArrayRest ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping of literal variadic tuple types |
| ` parser/vibelang_schema_tuple.go:Parser.schemaTupleUnion ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping of literal variadic tuple types |
| ` parser/vibelang_schema_tuple.go:Parser.schemaTupleUndefined ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping of literal variadic tuple types |
| ` parser/vibelang_schema_tuple.go:vibelangSchemaRestElement ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 schema mapping of literal variadic tuple types |
| ` parser/vibelang_service_heritage.go:Parser.skipVibeLangServiceHeritage ` | ` admission:service-heritage ` | ` 900-appendices.md#ServiceDeclaration ` | ` recovery ` | VIP-9 forbidden heritage diagnostic recovery |
| ` parser/vibelang_service_type.go:Parser.parseServiceShapeDeclaration ` | ` admission:service-shape ` | ` 900-appendices.md#ServiceDeclaration ` | ` admitted ` | VIP-9 accepts a written whole shape with a required body containing only `key` and `defaultValue` members |
| ` parser/vibelang_syntax.go:ParseVibeLangSyntax ` | ` admission:syntax-records ` | ` 007-tooling.md ` | ` support ` | VIP-34 source spans for tooling; records grant no syntax authority |
| ` parser/vibelang_syntax.go:Parser.recordVibeSyntax ` | ` admission:syntax-records ` | ` 007-tooling.md ` | ` support ` | VIP-34 source spans for tooling; records grant no syntax authority |
| ` parser/vibelang_syntax.go:Parser.vibelangSyntaxCount ` | ` admission:syntax-records ` | ` 007-tooling.md ` | ` support ` | VIP-34 source spans for tooling; records grant no syntax authority |
| ` parser/vibelang_syntax.go:Parser.vibelangSyntaxRewind ` | ` admission:syntax-records ` | ` 007-tooling.md ` | ` support ` | VIP-34 source spans for tooling; records grant no syntax authority |
| ` parser/vibelang_syntax.go:Parser.sourceRange ` | ` admission:syntax-records ` | ` 007-tooling.md ` | ` support ` | VIP-34 source spans for tooling; records grant no syntax authority |
| ` parser/vibelang_syntax.go:Parser.blockBraces ` | ` admission:syntax-records ` | ` 007-tooling.md ` | ` support ` | VIP-34 source spans for tooling; records grant no syntax authority |
| ` parser/vibelang_syntax.go:Parser.recordVibeSyntaxBlock ` | ` admission:syntax-records ` | ` 007-tooling.md ` | ` support ` | VIP-34 source spans for tooling; records grant no syntax authority |
| ` parser/vibelang_syntax.go:Parser.recordVibeSyntaxClause ` | ` admission:syntax-records ` | ` 007-tooling.md ` | ` support ` | VIP-34 source spans for tooling; records grant no syntax authority |
| ` parser/vibelang_try.go:Parser.isStartOfVibeLangTry ` | ` admission:try ` | ` 900-appendices.md#TryExpression `, ` 900-appendices.md#TryAll ` | ` support ` | Appendix A: TryExpression, TryAll; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_try.go:Parser.nextTokenStartsTryOperand ` | ` admission:try ` | ` 900-appendices.md#TryExpression ` | ` support ` | VIP-5 try execution and VIP-18 operations |
| ` parser/vibelang_try.go:Parser.parseVibeLangTry ` | ` admission:try ` | ` 900-appendices.md#TryExpression `, ` 900-appendices.md#TryAll ` | ` support ` | Appendix A: TryExpression, TryAll; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` vibelang/try_operations.go:init ` | ` admission:try ` | ` 900-appendices.md#TryAll `, ` 002-running.md ` | ` support ` | VIP-18: registers EK1801 and its file check; introduces no syntax |
| ` vibelang/try_operations.go:tryOperationName ` | ` admission:try ` | ` 900-appendices.md#TryAll `, ` 002-running.md ` | ` support ` | VIP-18 TryAll: names the reparsed try.all, try.race, try.any or try.allSettled call; introduces no syntax |
| ` vibelang/try_operations.go:checkTryOperations ` | ` admission:try ` | ` 900-appendices.md#TryAll `, ` 002-running.md ` | ` support ` | VIP-18 TryAll: EK1801 rejects an operand that is not an array of Effects (Appendix B); introduces no syntax |
| ` vibelang/try_operations.go:coverTryOperationOperand ` | ` admission:try ` | ` 900-appendices.md#TryAll `, ` 002-running.md ` | ` support ` | VIP-18 `TryAll`: covers only the rejected array operand mismatch while preserving independent native errors; introduces no syntax |
| ` vibelang/try_operations.go:tryOperationArrayType ` | ` admission:try ` | ` 900-appendices.md#TryAll `, ` 002-running.md ` | ` support ` | VIP-18 TryAll: EK1801 operand assignability to ReadonlyArray<Effect>; introduces no syntax |
| ` vibelang/try_operations.go:filterRejectedTryOperationArgumentDiagnostics ` | ` admission:try ` | ` 900-appendices.md#TryAll `, ` 002-running.md `, ` 007-tooling.md ` | ` support ` | VIP-18 and VIP-34: `EK1801` replaces only the generated operand mismatch; written native errors remain; introduces no syntax |
| ` vibelang/try_operations.go:tryOperationEffectType ` | ` admission:try ` | ` 900-appendices.md#TryAll `, ` 002-running.md ` | ` support ` | VIP-18 TryAll: EK1801 element assignability to Effect; introduces no syntax |
| ` vibelang/try_operations.go:tryOperationImportPosition ` | ` admission:try ` | ` 900-appendices.md#TryAll `, ` 002-running.md ` | ` support ` | VIP-18: import placement shared by explicit Effect rewrites; introduces no syntax |
| ` vibelang/try_operations.go:lowering.nativeTryAllCall ` | ` admission:try ` | ` 900-appendices.md#TryAll `, ` 002-running.md ` | ` support ` | VIP-18 TryAll: writes Effect.all through the project's Effect instance with unbounded concurrency; introduces no syntax |
| ` vibelang/try_operations.go:trySettledLiteral ` | ` admission:try ` | ` 900-appendices.md#TryAll `, ` 002-running.md ` | ` support ` | VIP-18 TryAll: selects a no-spread array literal operand of try.allSettled for direct lowering (5c1a266c); introduces no syntax |
| ` vibelang/try_operations.go:lowering.visitTrySettledLiteral ` | ` admission:try ` | ` 900-appendices.md#TryAll `, ` 002-running.md ` | ` support ` | VIP-18 TryAll: lowers try.allSettled over a no-spread array literal per element, without a helper array (5c1a266c); introduces no syntax |
| ` vibelang/effect_functions.go:isMarkedEffect ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction `, ` 900-appendices.md#EffectBlock ` | ` support ` | VIP-1/2: a function marked effect or an effect block is an Effect function; introduces no syntax |
| ` vibelang/effect_functions.go:isEffectBlock ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction `, ` 900-appendices.md#EffectBlock ` | ` support ` | VIP-2: recognizes the arrow the parser writes for an effect block; introduces no syntax |
| ` vibelang/effect_functions.go:markedForm ` | ` admission:effect ` | ` 900-appendices.md#EffectFunction `, ` 900-appendices.md#EffectBlock ` | ` support ` | VIP-1/2: the form a marked function or effect block compiles to, catch-left functions included; introduces no syntax |
| ` vibelang/effect_functions.go:isCatchLeftFunction ` | ` admission:catch ` | ` 900-appendices.md#CatchExpression `, ` 002-running.md ` | ` support ` | VIP-5: recognizes the function the parser writes around a catch expression's left side; introduces no syntax |
| ` vibelang/effect_functions.go:isCatchHandlerOf ` | ` admission:catch ` | ` 900-appendices.md#CatchExpression `, ` 002-running.md ` | ` support ` | VIP-5: recognizes a catch expression's handler literal; introduces no syntax |
| ` vibelang/effect_functions.go:holdsTry ` | ` admission:catch ` | ` 900-appendices.md#CatchExpression `, ` 002-running.md ` | ` support ` | VIP-5: a try outside nested functions in a catch's left side; introduces no syntax |
| ` vibelang/effect_functions.go:isCatchLeftBody ` | ` admission:catch ` | ` 900-appendices.md#CatchExpression `, ` 002-running.md ` | ` support ` | VIP-5: the whole left side of a catch expression, through parentheses; introduces no syntax |
| ` vibelang/effect_functions.go:catchLeftHoldsTry ` | ` admission:catch ` | ` 900-appendices.md#CatchExpression `, ` 002-running.md ` | ` support ` | VIP-5 (amended 2026-10-29): a try in a catch's left side runs before the catch, in the enclosing Effect (11cde8f5); introduces no syntax |
| ` vibelang/effect_functions.go:lowering.visitCatchLeftValue ` | ` admission:catch ` | ` 900-appendices.md#CatchExpression `, ` 002-running.md ` | ` support ` | VIP-5: lowers a catch whose left side holds a try to pass the value it gives (11cde8f5); introduces no syntax |
| ` parser/vibelang_try.go:triedChainOperand ` | ` admission:try ` | ` 900-appendices.md#TryExpression ` | ` support ` | VIP-5 try execution and VIP-18 operations |
| ` parser/vibelang_try.go:Parser.isVibeLangTryOperation ` | ` admission:try ` | ` 900-appendices.md#TryAll ` | ` support ` | Appendix A: TryAll; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_try.go:Parser.parseVibeLangTryOperation ` | ` admission:try ` | ` 900-appendices.md#TryAll ` | ` support ` | Appendix A: TryAll; inherited TypeScript helpers and diagnostic recovery retain their stated boundaries |
| ` parser/vibelang_try.go:isVibeLangTry ` | ` admission:try ` | ` 900-appendices.md#TryExpression ` | ` support ` | VIP-5: try (try e) runs both layers; the inner try stays the operand |
| ` parser/vibelang_try.go:holdsVibeLangTry ` | ` admission:try ` | ` 900-appendices.md#TryExpression ` | ` support ` | VIP-5: try (try (e)) runs both layers; parentheses around the inner try keep it the operand |
| ` parser/vibelang_try.go:isVibeLangFormCall ` | ` admission:try ` | ` 900-appendices.md#TryExpression ` | ` support ` | VIP-5: try do { e }, try match and try try.race [a, b] run the value the form gives; the form stays the operand |
| ` parser/vibelang_retired_controls.go:Parser.retiredControlForm ` | ` admission:retired-control-forms ` | ` 000-intro.md ` | ` recovery ` | First-release handler retirement reports `EK3501`/`EK4607`; recovery retains diagnostics and existing lowering, never admission of forms denied by VIP-35. |
| ` vibelang/catches.go:init ` | ` admission:catch-tests ` | ` 003-failures.md ` | ` support ` | Failure test support; legacy typed catch syntax audited separately |
| ` vibelang/catches.go:isFailureTest ` | ` admission:catch-tests ` | ` 003-failures.md ` | ` support ` | Failure test support; legacy typed catch syntax audited separately |
| ` vibelang/catches.go:failureTags ` | ` admission:catch-tests ` | ` 003-failures.md ` | ` support ` | Failure test support; legacy typed catch syntax audited separately |
| ` vibelang/catches.go:lowering.visitFailureTest ` | ` admission:catch-tests ` | ` 003-failures.md ` | ` support ` | Failure test support; legacy typed catch syntax audited separately |
| ` vibelang/catches.go:checkCatchClauses ` | ` admission:catch-tests ` | ` 003-failures.md ` | ` support ` | Failure test support; legacy typed catch syntax audited separately |
| ` vibelang/chains_lower.go:optionalLink ` | ` admission:implicit-running ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/chains_lower.go:lowering.guardedLink ` | ` admission:implicit-running ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/chains_lower.go:writesQuestionDot ` | ` admission:implicit-running ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/chains_lower.go:lowering.mayYield ` | ` admission:implicit-running ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/chains_lower.go:lowering.visitGuardedChain ` | ` admission:implicit-running ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/chains_lower.go:lowering.visitGuardedLink ` | ` admission:implicit-running ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/chains_lower.go:lowering.invokeGuarded ` | ` admission:implicit-running ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/chains_lower.go:lowering.boundThunk ` | ` admission:implicit-running ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/data_lower.go:newDataPlan ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-16/28 constructors |
| ` vibelang/data_lower.go:dataPlan.planVariantTest ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-16/28 constructors |
| ` vibelang/data_lower.go:dataPlan.withoutUnusedIs ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-16/28 constructors |
| ` vibelang/data_lower.go:lowering.visitVariantTest ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-16/28 constructors |
| ` vibelang/datamethods.go:init ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:methodStateOf ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:homeModule ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:effectModuleOfFile ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:moduleMethod ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:methodProperty ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:takesSelfFirst ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:TakesSelfFirst ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:dataFunctionOf ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:effectModuleNamespace ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:methodCallOf ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:methodModuleOf ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:checkModuleMethods ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:namesPreludeModule ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:moduleMethodQuickInfo ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:moduleMethodCompletions ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:lowering.moduleNamespace ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/datamethods.go:lowering.visitModuleMethodCall ` | ` admission:extension-methods ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/direct.go:lowering.directEffect ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/direct.go:lowering.directResult ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/direct.go:lowering.namedThunk ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/direct.go:lowering.tailCompletion ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2/5: a tail return keeps its condition and comma evaluation in the source scope and records whether it needs native yield* delegation; admits no form |
| ` vibelang/direct.go:lowering.delegatedTail ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2/5: a tail return delegates to the thunk captured outside the generator, keeping this, arguments, super and new.target in the source callable; admits no form |
| ` parser/vibelang_schema_written_type.go:vibelangSchemaTypeQuery ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration `, ` 006-data.md ` | ` support ` | VIP-15/27 foldkit-9 amendment: one written alias type T = typeof T.Type replaces the synthesized schema type; the parser admits no new form |
| ` parser/vibelang_schema_written_type.go:Parser.vibelangSynthesizedSchemaType ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration `, ` 006-data.md ` | ` support ` | VIP-15/27 foldkit-9 amendment: one written alias type T = typeof T.Type replaces the synthesized schema type; the parser admits no new form |
| ` parser/vibelang_schema_written_type.go:Parser.vibelangWrittenSchemaTypes ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration `, ` 006-data.md ` | ` support ` | VIP-15/27 foldkit-9 amendment: one written alias type T = typeof T.Type replaces the synthesized schema type; the parser admits no new form |
| ` parser/vibelang_schema_written_type.go:Parser.vibelangWrittenSchemaSwitchTypes ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration `, ` 006-data.md ` | ` support ` | VIP-15/27 foldkit-9 amendment: one written alias type T = typeof T.Type replaces the synthesized schema type; the parser admits no new form |
| ` vibelang/direct.go:hasSimpleParameters ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/frames_lower.go:findFrameReferences ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/frames_lower.go:bindsFrame ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/frames_lower.go:frameBindings ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/frames_lower.go:isNewTarget ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/frames_lower.go:opensFrame ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/frames_lower.go:isSuperProperty ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/frames_lower.go:frameBody ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/frames_lower.go:lowering.forwarding ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/frames_lower.go:lowering.hoistFrameReferences ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/frames_lower.go:isSuperAssignment ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/frames_lower.go:isAssignmentTarget ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/frames_lower.go:lowering.superKey ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/frames_lower.go:lowering.declareFrameBindings ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/frames_lower.go:refersToOwnName ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/frames_lower.go:lowering.nameFreeGenerator ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/frames_lower.go:lowering.selfBoundFunction ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: explicit Effect callable bindings and direct-return optimization; implicit kind/by-name conversions removed by VIP-1 flip |
| ` vibelang/generated.go:lowering.generated ` | ` admission:source-map-support ` | ` 007-tooling.md ` | ` support ` | VIP-34: generated function source-map support; grants no implicit function-literal conversion |
| ` vibelang/generated.go:lowering.generatedFunctions ` | ` admission:source-map-support ` | ` 007-tooling.md ` | ` support ` | VIP-34: generated function source-map support; grants no implicit function-literal conversion |
| ` vibelang/generated.go:lowering.generatedThunk ` | ` admission:source-map-support ` | ` 007-tooling.md ` | ` support ` | VIP-34: generated function source-map support; grants no implicit function-literal conversion |
| ` vibelang/generated.go:isProgramArrow ` | ` admission:source-map-support ` | ` 007-tooling.md ` | ` support ` | VIP-34: generated function source-map support; grants no implicit function-literal conversion |
| ` vibelang/generated.go:programArrowRole ` | ` admission:source-map-support ` | ` 007-tooling.md ` | ` support ` | VIP-34: generated function source-map support; grants no implicit function-literal conversion |
| ` vibelang/generated.go:lowering.markProgramArrows ` | ` admission:source-map-support ` | ` 007-tooling.md ` | ` support ` | VIP-34: generated function source-map support; grants no implicit function-literal conversion |
| ` vibelang/handlers.go:runtimeExport ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handlers.go:handleCallOfClause ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handlers.go:resumeKind ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handlers.go:newHandlerPlan ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handlers.go:handlerPlan.planClause ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handlers.go:handlerPlan.planResume ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handlers.go:plan.resumesInTail ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handlers.go:handlerPlan.tailResumeOf ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handlers.go:handlerPlan.isTailResumeBody ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handlers.go:lowering.visitTailResumeReturn ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handlers.go:lowering.tailResumeCall ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handlers.go:init ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handlers.go:checkResumeWith ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handlers.go:checkResumeWithProgram ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handlers.go:operationOfClause ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:init ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:isHandleStatement ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:isClauseBinding ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:catches ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:isClauseOperation ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:isClauseCallee ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:isClauseContinuation ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:handleClauseOfBlock ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:handleClauses ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:controlGroups ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:entityText ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:analyzer.handleFlow ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:withoutRequirement ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:hasVibeLangStatement ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:hasHandleStatement ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:checkHandleStatements ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:checkHandleClauses ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:isControlDeclaration ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:lowering.isClauseResume ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:lowering.visitHandleStatement ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:lowering.clauseStatements ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:lowering.clauseFunction ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:lowering.pendingOf ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:lowering.visitClauseResume ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/handles.go:lowering.visitClauseResumeReturn ` | ` admission:handlers ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:hatchOf ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:shadowed ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:isHatchArgument ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:isWrappedCode ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:forEachHatchVibeLang ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:inHatch ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:init ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:takesFewerInputs ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:hatchIsland ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:outsideReferences ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:outsideNames ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:wrappedCall ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:boundaryCall ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:inputConsts ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:boundaryInputs ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:analyzer.runsVibeLang ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:receiverParameterName ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:argumentParameterName ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:isHatchValueReference ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:declaredOutside ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:isTaggedErrorClass ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:hasProperty ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:hatchFormOf ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:takesSignal ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:bindsExactly ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:hatchPromiseOf ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:promisenessOf ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:joinPromiseness ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:lowering.visitHatchCall ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:hatchQuickInfo ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:lowering.adapterHatchCall ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:hatchInputs ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:hatchInputEdits ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:parenthesized ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hatches.go:edit ` | ` admission:hatches ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/hygiene.go:freshNames.freshName ` | ` admission:hygiene ` | ` 007-tooling.md ` | ` support ` | VIP-34 generated name hygiene |
| ` vibelang/hygiene.go:freshNames.spelled ` | ` admission:hygiene ` | ` 007-tooling.md ` | ` support ` | VIP-34 generated name hygiene |
| ` vibelang/hygiene.go:lowering.reachIntrinsics ` | ` admission:hygiene ` | ` 007-tooling.md ` | ` support ` | VIP-34 generated name hygiene |
| ` vibelang/hygiene.go:lowering.intrinsicReference ` | ` admission:hygiene ` | ` 007-tooling.md ` | ` support ` | VIP-34 generated name hygiene |
| ` vibelang/hygiene.go:lowering.freshName ` | ` admission:hygiene ` | ` 007-tooling.md ` | ` support ` | VIP-34 generated name hygiene |
| ` vibelang/hygiene.go:lowering.directName ` | ` admission:hygiene ` | ` 007-tooling.md ` | ` support ` | VIP-34 generated name hygiene |
| ` vibelang/hygiene.go:variantExportName ` | ` admission:hygiene ` | ` 007-tooling.md ` | ` support ` | VIP-34 generated name hygiene |
| ` vibelang/hygiene.go:moduleExportNames ` | ` admission:hygiene ` | ` 007-tooling.md ` | ` support ` | VIP-34 generated name hygiene |
| ` vibelang/imports.go:lowering.visitImportOrExport ` | ` admission:imports ` | ` 007-tooling.md ` | ` support ` | VIP-34 emitted module specifiers |
| ` vibelang/imports.go:lowering.outputSpecifier ` | ` admission:imports ` | ` 007-tooling.md ` | ` support ` | VIP-34 emitted module specifiers |
| ` vibelang/imports.go:outputSpecifierText ` | ` admission:imports ` | ` 007-tooling.md ` | ` support ` | VIP-34 emitted module specifiers |
| ` vibelang/imports.go:outputSpecifierTextWithJSX ` | ` admission:imports ` | ` 007-tooling.md ` | ` support ` | VIP-34 emitted module specifiers |
| ` vibelang/imports.go:outputSpecifierTextForFormat ` | ` admission:imports ` | ` 007-tooling.md ` | ` support ` | VIP-34 emitted module specifiers |
| ` vibelang/lower.go:newLowering ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower.go:lowering.visit ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower.go:lowering.visitSource ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower.go:lowering.visitNode ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower.go:lowering.visitCatchLeftValue ` | ` admission:catch ` | ` 900-appendices.md#CatchExpression `, ` 002-running.md ` | ` support ` | VIP-5 (amended 2026-10-29): a try in a catch's left side runs before the catch, which receives the value the left side gives |
| ` vibelang/lower.go:lowering.visitSourceFile ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower_calls.go:lowering.namespaceImport ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower_calls.go:lowering.fileName ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower_calls.go:lowering.effectName ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower_calls.go:lowering.visitThrowStatement ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower_calls.go:lowering.runtimeMember ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower_calls.go:lowering.succeedByName ` | ` admission:implicit-running ` | ` - ` | ` pending ` | VIP-1/5 require explicit effect kind and execution; implicit conversion is legacy |
| ` vibelang/lower_calls.go:lowering.runtimeCall ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower_calls.go:lowering.visitRunningCall ` | ` admission:implicit-running ` | ` - ` | ` pending ` | VIP-1/5 require explicit effect kind and execution; implicit conversion is legacy |
| ` vibelang/lower_functions.go:lowering.lowerFunction ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower_functions.go:lowering.lowerProgram ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/frames_lower.go:lowering.lexicalReceiver ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1/2: capture lexical `this` without reading it until execution reaches the body read |
| ` vibelang/lower_functions.go:lowering.generatorOf ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower_functions.go:lowering.generatorFrom ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower_functions.go:lowering.loweredBody ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower_functions.go:lowering.directFunction ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower_functions.go:lowering.wrapGenerator ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower_functions.go:functionName ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower_functions.go:lowering.visitEffectFunctionDeclaration ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/lower_functions.go:lowering.effectFunctionDeclaration ` | ` admission:function-lowering ` | ` 001-functions.md ` | ` support ` | Function lowering machinery; legacy implicit conversions below |
| ` vibelang/match_builtins.go:init ` | ` admission:match-builtins ` | ` 004-match.md ` | ` support ` | VIP-7 fixed built-in matchers |
| ` vibelang/match_builtins.go:checkBuiltinPatterns ` | ` admission:match-builtins ` | ` 004-match.md ` | ` support ` | VIP-7 fixed built-in matchers |
| ` vibelang/match_builtins.go:builtinMatcherOf ` | ` admission:match-builtins ` | ` 004-match.md ` | ` support ` | VIP-7 fixed built-in matchers |
| ` vibelang/match_builtins.go:effectModuleNamed ` | ` admission:match-builtins ` | ` 004-match.md ` | ` support ` | VIP-7 fixed built-in matchers |
| ` vibelang/match_builtins.go:isBuiltinPatternTest ` | ` admission:match-builtins ` | ` 004-match.md ` | ` support ` | VIP-7 fixed built-in matchers |
| ` vibelang/match_builtins.go:builtinVariantProperty ` | ` admission:match-builtins ` | ` 004-match.md ` | ` support ` | VIP-7 fixed built-in matchers |
| ` vibelang/match_builtins.go:narrowBuiltinPattern ` | ` admission:match-builtins ` | ` 004-match.md ` | ` support ` | VIP-7 fixed built-in matchers |
| ` vibelang/match_builtins.go:lowering.visitBuiltinTest ` | ` admission:match-builtins ` | ` 004-match.md ` | ` support ` | VIP-7 fixed built-in matchers |
| ` vibelang/match_builtins.go:builtinExtractionType ` | ` admission:match-builtins ` | ` 004-match.md ` | ` support ` | VIP-7 fixed built-in matchers |
| ` vibelang/match_builtins.go:narrowBuiltinExtraction ` | ` admission:match-builtins ` | ` 004-match.md ` | ` support ` | VIP-7 fixed built-in matchers |
| ` vibelang/match_builtins.go:builtinGuardType ` | ` admission:match-builtins ` | ` 004-match.md ` | ` support ` | VIP-7 fixed built-in matchers |
| ` vibelang/match_builtins.go:builtinGuardPredicate ` | ` admission:match-builtins ` | ` 004-match.md ` | ` support ` | VIP-7 fixed guard predicates use their TypeScript constraints |
| ` vibelang/match_lower.go:newExhaustivePlan ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 runtime matcher tests |
| ` vibelang/match_lower.go:exhaustivePlan.planExhaustiveMatch ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 runtime matcher tests |
| ` vibelang/match_lower.go:exhaustivePlan.withoutUnusedNoMatch ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 runtime matcher tests |
| ` vibelang/match_lower.go:lowering.visitCheckedArm ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 runtime matcher tests |
| ` vibelang/match_cache_lower.go:lowering.visitMatchCacheBlock ` | ` admission:match ` | ` 004-match.md `, ` 008-runtime.md ` | ` support ` | VIP-7/31: native FinishMatch cleanup runs on JavaScript completions without resuming failed Effect generators |
| ` vibelang/match_cache_lower.go:lowering.visitMatchCacheCondition ` | ` admission:match ` | ` 004-match.md `, ` 008-runtime.md ` | ` support ` | VIP-7/31: native FinishMatch cleanup runs on JavaScript completions without resuming failed Effect generators |
| ` vibelang/methods.go:analyzer.expectsEffect ` | ` admission:effect-method ` | ` 900-appendices.md#EffectMethod ` | ` support ` | VIP-1 method lowering; legacy unmodified methods audited as function-kind |
| ` vibelang/methods.go:lowering.lowerMethod ` | ` admission:effect-method ` | ` 900-appendices.md#EffectMethod ` | ` support ` | VIP-1 method lowering; legacy unmodified methods audited as function-kind |
| ` vibelang/methods.go:lowering.methodName ` | ` admission:effect-method ` | ` 900-appendices.md#EffectMethod `, ` 002-running.md ` | ` support ` | VIP-1 method lowering; a computed method name runs where its class is defined (chapter 2) |
| ` vibelang/methods.go:lowering.methodModifiers ` | ` admission:effect-method ` | ` 900-appendices.md#EffectMethod `, ` 002-running.md ` | ` support ` | VIP-1 method lowering; decorators run where their class is defined, preserving the enclosing Effect context |
| ` vibelang/methods.go:lowering.perRunMethod ` | ` admission:effect-method ` | ` 900-appendices.md#EffectMethod ` | ` support ` | VIP-1 method lowering; legacy unmodified methods audited as function-kind |
| ` vibelang/methods.go:usesThis ` | ` admission:effect-method ` | ` 900-appendices.md#EffectMethod ` | ` support ` | VIP-1 method lowering; legacy unmodified methods audited as function-kind |
| ` vibelang/names.go:lowering.generatorExpression ` | ` admission:names ` | ` 001-functions.md ` | ` support ` | VIP-1 function name preservation |
| ` vibelang/names.go:refersTo ` | ` admission:names ` | ` 001-functions.md ` | ` support ` | VIP-1 function name preservation |
| ` vibelang/names.go:refersToName ` | ` admission:names ` | ` 001-functions.md ` | ` support ` | VIP-1 function name preservation |
| ` vibelang/names.go:parameterRefersTo ` | ` admission:names ` | ` 001-functions.md ` | ` support ` | VIP-1 function name preservation |
| ` vibelang/names.go:sourceName ` | ` admission:names ` | ` 001-functions.md ` | ` support ` | VIP-1 function name preservation |
| ` vibelang/names.go:lowering.captureValue ` | ` admission:names ` | ` 001-functions.md ` | ` support ` | RC-33: preserve source NamedEvaluation for emitter-generated value captures before class static initialization |
| ` vibelang/order.go:stableValue ` | ` admission:evaluation-order ` | ` 002-running.md ` | ` support ` | VIP-19 concurrent loop and evaluation order |
| ` vibelang/order.go:stableSymbol ` | ` admission:evaluation-order ` | ` 002-running.md ` | ` support ` | VIP-19 concurrent loop and evaluation order |
| ` vibelang/order.go:isNamespaceValue ` | ` admission:evaluation-order ` | ` 002-running.md ` | ` support ` | VIP-19 concurrent loop and evaluation order |
| ` vibelang/order.go:plan.noteStable ` | ` admission:evaluation-order ` | ` 002-running.md ` | ` support ` | VIP-19 concurrent loop and evaluation order |
| ` vibelang/order.go:lowering.inOrder ` | ` admission:evaluation-order ` | ` 002-running.md ` | ` support ` | VIP-19 concurrent loop and evaluation order |
| ` vibelang/order.go:lowering.concurrentForCall ` | ` admission:evaluation-order ` | ` 002-running.md ` | ` support ` | VIP-19 concurrent loop and evaluation order |
| ` vibelang/pipes_lower.go:plan.planPipe ` | ` admission:pipe ` | ` 900-appendices.md#PipeExpression ` | ` support ` | VIP-23 single evaluation and topic substitution |
| ` vibelang/pipes_lower.go:topicFirst ` | ` admission:pipe ` | ` 900-appendices.md#PipeExpression ` | ` support ` | VIP-23 single evaluation and topic substitution |
| ` vibelang/pipes_lower.go:evaluatedBefore ` | ` admission:pipe ` | ` 900-appendices.md#PipeExpression ` | ` support ` | VIP-23 single evaluation and topic substitution |
| ` vibelang/pipes_lower.go:evaluatedSometimes ` | ` admission:pipe ` | ` 900-appendices.md#PipeExpression ` | ` support ` | VIP-23 single evaluation and topic substitution |
| ` vibelang/pipes_lower.go:topicClosure ` | ` admission:pipe ` | ` 900-appendices.md#PipeExpression ` | ` support ` | VIP-23 single evaluation and topic substitution |
| ` vibelang/pipes_lower.go:lowering.visitPipe ` | ` admission:pipe ` | ` 900-appendices.md#PipeExpression ` | ` support ` | VIP-23 single evaluation and topic substitution |
| ` vibelang/pipes_lower.go:lowering.visitTopic ` | ` admission:pipe ` | ` 900-appendices.md#PipeExpression ` | ` support ` | VIP-23 single evaluation and topic substitution |
| ` vibelang/pipes_lower.go:lowering.visitTopicClosure ` | ` admission:pipe ` | ` 900-appendices.md#PipeExpression ` | ` support ` | VIP-23 single evaluation and topic substitution |
| ` vibelang/primitives.go:init ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:maskWord ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:maskMarkerWord ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:isRemovedPrimitiveMarker ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:isExitMarkerCall ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:exitBinding ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:exitBindingOf ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:isCauseCatch ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:isCauseVariable ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:hasPrimitiveStatement ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:primitivesOf ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:causeInterface ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:causeVariableType ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:exitCallType ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:enclosingTryOfFinally ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:checkPrimitives ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:isUninterruptibleProgram ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:primitiveQuickInfo ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/primitives.go:lowering.visitMaskBlock ` | ` admission:interruption ` | ` 900-appendices.md#Uninterruptible ` | ` support ` | VIP-22 interruption lowering |
| ` vibelang/producers.go:isProducer ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:producersOf ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:streamInterface ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:producerType ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:streamChannel ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:iteratedElementType ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:isStreamLoop ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:forEachStreamLoop ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:analyzer.hasStreamLoop ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:analyzer.addStreamLoop ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:newProducerPlan ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:producerPlan.planProducer ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:isClosingLoop ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:bodyPauses ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:lowering.visitProducer ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:bindingMayThrow ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:lowering.producerBindingBoundary ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:lowering.visitYield ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:lowering.visitStreamLoop ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:lowering.closingLoopLabel ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:lowering.runForOf ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:lowering.loopBodyStatements ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 producer and yield lowering |
| ` vibelang/producers.go:lowering.runForTry ` | ` admission:for-try ` | ` 900-appendices.md#ForTry ` | ` support ` | VIP-20 consumes a Stream with runForEachWhile |
| ` vibelang/producers.go:lowering.javaScriptIterable ` | ` admission:native-for-of ` | ` 900-appendices.md ` | ` support ` | Appendix A inherits TypeScript for...of; preserve native IteratorClose and next argument counts even for Stream-branded iterables |
| ` vibelang/provide.go:init ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:isProvideBlock ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:isProvideLayer ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:provideLayer ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:hasProvideBlock ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:analyzer.provideFlow ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:emptyProvider ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:combineProviders ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:providerExpression ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:providerChannelsOf ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:providerType ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:providerTuple ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:providerSpread ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:contextServices ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:layerChannels ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:lowering.visitProvideBlock ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:checkProvideBlocks ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:checkProvideProviders ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:mayCallProvide ` | ` admission:provide ` | ` 000-intro.md `, ` 900-appendices.md#ProvideStatement ` | ` support ` | Canonical callee screening preserves native call return inference before resolving provider overloads |
| ` vibelang/provide.go:effectProvideArguments ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:providedCallType ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:providerCall ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/provide.go:providerQuickInfo ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement ` | ` support ` | VIP-12 providers |
| ` vibelang/regions.go:region.add ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:frame.lands ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:isJumpTarget ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:lowering.visitJumpTarget ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:lowering.visitJump ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:lowering.jumpTo ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:lowering.leave ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:lowering.transfer ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:jumpKind ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:lowering.visitTryStatement ` | ` admission:effect-try ` | ` - ` | ` pending ` | VIP-5 forbids Effect try statements; native TypeScript try remains valid |
| ` vibelang/regions.go:lowering.regionStatements ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:lowering.regionFunction ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:lowering.visitInFrame ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:lowering.runRegion ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:lowering.dispatch ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:lowering.runNow ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:canCompleteNormally ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:varList ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:lowering.visitVar ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:lowering.hoist ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:lowering.visitPlainThrowStatement ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:lowering.isNativeCatch ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:lowering.visitPlainCatchClause ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:init ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:checkFinallyJumps ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/regions.go:forEachJumpLeaving ` | ` admission:regions ` | ` 002-running.md ` | ` support ` | Control completion support; legacy Effect try paths below |
| ` vibelang/scopes_lower.go:newScopePlan ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:scopePlan.planScopes ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:scopePlan.planAcquisitionReference ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:isAcquisitionName ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:scopePlan.renamedAcquisitions ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:lowering.visitAcquisitionReference ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:scopePlan.planUsingDeclarations ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:lowering.usingCall ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:scopePlan.scoped ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:lowering.visitScoped ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:lowering.scopeName ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:lowering.scopeRegion ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:statementsOf ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:lowering.visitScopeBlock ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:lowering.visitScopeLoopBody ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:lowering.scopeBody ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:lowering.visitUsing ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:lowering.acquisition ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:lowering.initializerProgram ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:lowering.succeed ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:lowering.visitFork ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:lowering.visitUsingForOf ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:lowering.usingIteration ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/scopes_lower.go:lowering.visitUsingFor ` | ` admission:resource-scope ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/services_lower.go:newServicePlan ` | ` admission:services ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-9 service class lowering; legacy lookup/call paths below |
| ` vibelang/services_lower.go:servicePlan.planServiceCall ` | ` admission:services ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-9 service class lowering; legacy lookup/call paths below |
| ` vibelang/services_lower.go:servicePlan.planModuleKey ` | ` admission:services ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-9 service class lowering; legacy lookup/call paths below |
| ` vibelang/services_lower.go:lowering.moduleKey ` | ` admission:implicit-service-call ` | ` - ` | ` pending ` | Denied VIP-10 and VIP-5; no implicit service/config execution |
| ` vibelang/services_lower.go:servicePlan.hasKey ` | ` admission:services ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-9 service class lowering; legacy lookup/call paths below |
| ` vibelang/services_lower.go:servicePlan.planServiceNode ` | ` admission:services ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-9 service class lowering; legacy lookup/call paths below |
| ` vibelang/services_lower.go:servicePlan.looksUp ` | ` admission:services ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-9 service class lowering; legacy lookup/call paths below |
| ` vibelang/services_lower.go:analyzer.addServiceLookup ` | ` admission:services ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-9 service class lowering; legacy lookup/call paths below |
| ` vibelang/services_lower.go:lowering.visitServiceLookup ` | ` admission:implicit-service-call ` | ` - ` | ` pending ` | Denied VIP-10 and VIP-5; no implicit service/config execution |
| ` vibelang/services_lower.go:lowering.visitModuleAlias ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` support ` | VIP-40: a top-level module declaration whose body is TypeScript, and identifier module specifiers |
| ` vibelang/services_lower.go:lowering.visitServiceClass ` | ` admission:services ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-9 service class lowering; legacy lookup/call paths below |
| ` vibelang/services_lower.go:operationArity ` | ` admission:services ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-9 service class lowering; legacy lookup/call paths below |
| ` vibelang/trust_lower.go:newTrustedPlan ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/trust_lower.go:plan.planTrustedCalls ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/trust_lower.go:plan.unshadowedClass ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/trust_lower.go:analyzer.expectedFailures ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/trust_lower.go:analyzer.addFailures ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/trust_lower.go:analyzer.hasEscapingFailure ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/trust_lower.go:analyzer.forEachFailingCall ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/trust_lower.go:lowering.classReference ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/trust_lower.go:lowering.classAlias ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/trust_lower.go:lowering.namedImportDeclarations ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/trust_lower.go:lowering.visitTrustedCall ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/trust_lower.go:lowering.visitTrustedPlainCall ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/trust_lower.go:lowering.classArray ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/trust_lower.go:lowering.trustedThunk ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/trust_lower.go:lowering.arrow ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/trust_lower.go:containsYield ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/try.go:init ` | ` admission:legacy-try ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/try.go:isTryCall ` | ` admission:legacy-try ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/try.go:tryOperand ` | ` admission:legacy-try ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/try.go:checkTries ` | ` admission:legacy-try ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/try.go:checkTry ` | ` admission:legacy-try ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/try.go:tryKeyword ` | ` admission:legacy-try ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/try.go:triedText ` | ` admission:legacy-try ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/try.go:checkTriedCall ` | ` admission:legacy-try ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/try.go:retiredTryArguments ` | ` admission:legacy-try ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/try.go:retiredTryRewrite ` | ` admission:legacy-try ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/try.go:retiredTryMapper ` | ` admission:legacy-try ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/try.go:hatchRan ` | ` admission:legacy-try ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/try.go:isStableInput ` | ` admission:legacy-try ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/try.go:runsWhereItStands ` | ` admission:legacy-try ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/try.go:lowering.visitTry ` | ` admission:legacy-try ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:init ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:wireArgument.text ` | ` admission:wire ` | ` - ` | ` pending ` | Denied VIP-24: legacy wire provider rendering |
| ` vibelang/wire.go:isWireCall ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:isRuntimeExport ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:runtimeExportOf ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:packageNameOf ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:layerParts ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:unionMembers ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:wireArguments ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:fixedTupleElements ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:graphOfWire ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:findCycle ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:consumersFirst ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:checkWires ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:checkWire ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:neededFrom ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:servicePlan.planWire ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:lowering.visitWireCall ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:lowering.visitWireArguments ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:checkRunners ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:mainImported ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:bindsMain ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:checkTest ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:checkProgram ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:noteEntryLayers ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:runnerRequirements ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:services.wireNeeders ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` vibelang/wire.go:providedBy ` | ` admission:wire ` | ` - ` | ` pending ` | Legacy lowering has no accepted authority; census does not authorize its removal |
| ` parser/vibelang_catch.go:Parser.parseVibeLangCatchRest@catch-value ` | ` admission:catch-value ` | ` 900-appendices.md#CatchHandler `, ` 002-running.md ` | ` recovery ` | VIP-5: a value handler is parsed only to report EK0509 (4488a715) |
| ` parser/vibelang_effect.go:Parser.parseShorthandFunctionDeclaration@effect-shorthand ` | ` admission:effect-shorthand ` | ` 900-appendices.md#EffectShorthand ` | ` recovery ` | VIP-1: explicitly specified recovery for EK0101; not language admission |
| ` parser/vibelang.go:Parser.parseServiceDeclaration@control-declaration ` | ` admission:control-declaration ` | ` - ` | ` pending ` | Denied by VIP-35; does not admit control declarations |
| ` parser/vibelang_fibers.go:Parser.parseVibeLangJoin@join-aggregate ` | ` admission:join-aggregate ` | ` - ` | ` pending ` | VIP-17 admits grammar operand but not aggregate Fiber join semantics |
| ` parser/vibelang_fibers.go:Parser.nextTokenStartsLegacyForkOperand ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` recovery ` | VIP-1/17: outside source Effect context, legacy fork operands are recognized only for their diagnostics and migration |
| ` parser/vibelang_fibers.go:Parser.legacyForkOwnerHasOperand ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` recovery ` | VIP-1/17: outside source Effect context, a named owner with an operand recovers for EK1701; a valid member access keeps its reading |
| ` parser/vibelang_fibers.go:Parser.nextTokenStartsLegacyJoinOperand ` | ` admission:join ` | ` 900-appendices.md#JoinExpression ` | ` recovery ` | VIP-1/17: outside source Effect context, legacy join operands are recognized only for their diagnostics and migration |
| ` parser/vibelang_fiber_context.go:Parser.setVibeLangFiberContext ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression `, ` 900-appendices.md#JoinExpression ` | ` support ` | Appendix A source Effect parameter for the reserved fork and join operators (VIP-1/17) |
| ` parser/vibelang_fiber_context.go:Parser.parseVibeLangOrdinaryInitializer ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression `, ` 900-appendices.md#JoinExpression ` | ` support ` | Appendix A source Effect parameter for the reserved fork and join operators (VIP-1/17) |
| ` parser/vibelang_execution_power.go:Parser.reportVibeLangExecutionPower ` | ` admission:execution-power ` | ` 900-appendices.md#TryExpression `, ` 900-appendices.md#ForkExpression `, ` 900-appendices.md#JoinExpression ` | ` recovery ` | EK0510: an unparenthesized try, fork or join left of ** is rejected; not language admission |
| ` vibelang/services_lower.go:lowering.visitServiceLookup@service-call ` | ` admission:service-call ` | ` - ` | ` pending ` | Denied VIP-10 implicit service member lookup |
| ` parser/vibelang_provide_newline.go:Parser.checkVibeLangProviderLineBreaks ` | ` admission:provide ` | ` 900-appendices.md#ProvideStatement `, ` 900-appendices.md#Provider ` | ` recovery ` | VIP-12: reports line breaks between provider list commas; not language admission |
| ` parser/vibelang_do.go:GetDoNarrowingOrigin ` | ` admission:do ` | ` 000-intro.md `, ` 002-running.md ` | ` support ` | VIP-2 / RC-38: retain the original short-circuit guard for TypeScript flow analysis without admitting additional syntax |
| ` parser/vibelang_do.go:Parser.checkDoBoundary ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` recovery ` | VIP-2: pinned TC39 do-expression static checks |
| ` parser/vibelang_do.go:Parser.checkDoEnds ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` recovery ` | VIP-2: pinned TC39 do-expression static checks |
| ` parser/vibelang_do.go:Parser.checkDoLoopHead ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` recovery ` | VIP-2: pinned TC39 do-expression static checks |
| ` parser/vibelang_do.go:Parser.checkDoParameterVar ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` recovery ` | VIP-2: pinned TC39 do-expression static checks |
| ` parser/vibelang_do.go:Parser.doError ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` recovery ` | VIP-2: pinned TC39 do-expression static checks |
| ` parser/vibelang_do.go:Parser.doForTryItemJump ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` recovery ` | VIP-20: class definition expressions in head binding initialization and the body retain `EK2002` and `EK2003`; admits no syntax |
| ` parser/vibelang_do.go:Parser.doSite ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:Parser.mapperCompletion ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:Parser.mapperCompletionOf ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:Parser.parseVibeLangDos ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:Parser.prepareDoMatches ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:Parser.recordVibeLangDo ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:Parser.transparentFunctionOf ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:compoundOperator ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.assign ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.binary ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.callee ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.complete ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.completeList ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.completeSlot ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.conditional ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.declarations ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.expr ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.letStatement ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.lift ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.lowerIn ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.ordered ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.pipe ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2 and VIP-23: a lifted do expression in a pipe body reads the topic from the left side, evaluated once first; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.properties ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.ref ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.reset ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.shortCircuit ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.slot ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.spill ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.statement ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.statements ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.temp ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.undefined ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.variableStatement ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:endsBadly ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:endsBadlyStatement ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:forEachDoStatement ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:hasLabel ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:isAwaitLiteralOperation ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:isBreakList ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:isBreakStatement ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:isEmptyList ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:isEmptyStatement ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:isIntrinsicCall ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:isLoopChain ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:isPureRead ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:isSynthesizedArrow ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:IsVibeLangSynthesizedCall ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: a generated call takes the context of the position its form stands in |
| ` parser/vibelang_do.go:isTryOperation ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:isVibeLangCompletionMarker ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2/VIP-12: synthetic provider and interruption markers have empty source completion; introduces no additional syntax |
| ` parser/vibelang_do.go:jumpTargetWithin ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:keywordOf ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:VibeLangDoHeadBinding ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: maps a do lowering's generated loop-head cell back to its source ForDeclaration binding for checking; introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.loopHead ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: evaluates a do in a lexical for-in/of head in TC39 TDZ order (ForIn/OfHeadEvaluation); introduces no additional syntax |
| ` parser/vibelang_do.go:doLowering.forEachIsHome ` | ` admission:is ` | ` 004-match.md ` | ` support ` | VIP-7: copies head cells into fresh item homes before source destructuring defaults without adding a callable boundary |
| ` parser/vibelang_do.go:setExpression ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:setStatement ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:setsCompletion ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:withoutEmpty ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_effect.go:Parser.isStartOfVibeLangEffectBlock ` | ` admission:effect-block ` | ` 900-appendices.md#EffectBlock ` | ` admitted ` | VIP-2: expression-position effect block; separated from the VIP-1 function entry point |
| ` parser/vibelang_effect.go:Parser.parseVibeLangEffectBlock ` | ` admission:effect-block ` | ` 900-appendices.md#EffectBlock ` | ` admitted ` | VIP-2: expression-position effect block; separated from the VIP-1 function entry point |
| ` parser/vibelang_fibers.go:Parser.parseVibeLangFork@outside-effect ` | ` admission:fork-outside-effect ` | ` - ` | ` pending ` | VIP-1/17 requires Effect context; an unreachable legacy fork prefix currently reports only name/discard diagnostics |
| ` parser/vibelang_fibers.go:Parser.parseVibeLangJoin@outside-effect ` | ` admission:join-outside-effect ` | ` - ` | ` pending ` | VIP-1/17 requires Effect context; a legacy join prefix in plain code currently reports only name and EK1704 operand diagnostics |
| ` parser/vibelang_fiber_context.go:Parser.isReservedFiberName@fiber-primary-reference ` | ` admission:fiber-primary-reference ` | ` 900-appendices.md `, ` 002-running.md ` | ` recovery ` | VIP-17: reserved fork and join IdentifierReferences in new callees and heritage clauses report EK1702; ordinary member names and non-Effect code retain their meaning |
| ` parser/vibelang_fiber_context.go:Parser.isReservedFiberName@fiber-pattern-reference ` | ` admission:fiber-pattern-reference ` | ` 900-appendices.md `, ` 002-running.md ` | ` recovery ` | VIP-17: reserved `fork` and `join` pattern references, including signed and relational operands, report `EK1702`; property names and ordinary callable bodies retain their own contexts |
| ` parser/vibelang_fibers.go:Parser.isStartOfVibeLangJoin@fiber-binding ` | ` admission:fiber-binding ` | ` - ` | ` pending ` | VIP-17 (amended) reserves fork and join in Effect callable parameters (EK1702); parameter bindings are not checked |
| ` parser/vibelang_fiber_context.go:Parser.isReservedFiberName@fiber-type-name ` | ` admission:fiber-type-name ` | ` 900-appendices.md ` | ` support ` | VIP-17: reserve `fork` and `join` at type alias, interface, enum and declaration type-parameter names in the source Effect context |
| ` parser/vibelang_data.go:Parser.parseDataFields ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` support ` | VIP-16 data members; a missing member separator recovers as `EK1605` |
| ` parser/vibelang_data.go:dataMemberSeparatorDiagnostic ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration ` | ` recovery ` | VIP-16: `EK1605` reports a missing data member separator |
| ` parser/vibelang_match.go:Parser.markUncovered ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 / Chapter 004 Coverage: `and` and `not` arms cover nothing (`EK4701`); flags their tests for the checker |
| ` parser/vibelang_match.go:bindsBesideOneTest ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 / Chapter 004 Coverage: recognize binding-only operands without granting `and` exhaustive coverage |
| ` parser/vibelang_match.go:onlyBinds ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 / Chapter 004 Coverage: recognize patterns that only bind and test key presence |
| ` parser/vibelang_match_cache.go:Parser.matchCacheCall ` | ` admission:match ` | ` 004-match.md `, ` 008-runtime.md ` | ` support ` | VIP-7/31: private per-evaluation iterator caches and native completion cleanup preserve Effect abandonment |
| ` parser/vibelang_match_cache.go:Parser.matchCacheStatements ` | ` admission:match ` | ` 004-match.md `, ` 008-runtime.md ` | ` support ` | VIP-7/31: private per-evaluation iterator caches and native completion cleanup preserve Effect abandonment |
| ` parser/vibelang_match_cache.go:Parser.newMatchCacheName ` | ` admission:match ` | ` 004-match.md `, ` 008-runtime.md ` | ` support ` | VIP-7/31: private per-evaluation iterator caches and native completion cleanup preserve Effect abandonment |
| ` parser/vibelang_match_cache.go:VibeLangMatchCacheBindings ` | ` admission:match ` | ` 004-match.md `, ` 008-runtime.md ` | ` support ` | VIP-7/31: private per-evaluation iterator caches and native completion cleanup preserve Effect abandonment |
| ` parser/vibelang_match_cache.go:VibeLangMatchCacheCondition ` | ` admission:match ` | ` 004-match.md `, ` 008-runtime.md ` | ` support ` | VIP-7/31: private per-evaluation iterator caches and native completion cleanup preserve Effect abandonment |
| ` parser/vibelang_match_cache.go:VibeLangMatchCacheDeclaration ` | ` admission:match ` | ` 004-match.md `, ` 008-runtime.md ` | ` support ` | VIP-7/31: private per-evaluation iterator caches and native completion cleanup preserve Effect abandonment |
| ` parser/vibelang_match_cache.go:VibeLangMatchCacheFinish ` | ` admission:match ` | ` 004-match.md `, ` 008-runtime.md ` | ` support ` | VIP-7/31: private per-evaluation iterator caches and native completion cleanup preserve Effect abandonment |
| ` parser/vibelang_match_cache.go:patternUsesIterator ` | ` admission:match ` | ` 004-match.md `, ` 008-runtime.md ` | ` support ` | VIP-7/31: private per-evaluation iterator caches and native completion cleanup preserve Effect abandonment |
| ` vibelang/lower_functions.go:bodyStatements ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-1: callable body helper relocated from retired plain-function lowering |
| ` vibelang/trust_lower.go:inCatchingTry ` | ` admission:trusted ` | ` - ` | ` pending ` | Legacy trusted-exception hatch catch-context helper; no accepted VIP grants the trusted API |
| ` parser/vibelang_do.go:Parser.completionSite ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: completion temporary retains the contextual type of the source do-expression site |
| ` parser/vibelang_do.go:anonymousDoValue ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: identify anonymous source values so a do temporary does not infer a new native name |
| ` parser/vibelang_do.go:doLowering.finish ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: finish an earlier operand or spread before the following do expression runs |
| ` parser/vibelang_do.go:doLowering.method ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: preserve a member callee and its receiver before a later do expression |
| ` parser/vibelang_do.go:Parser.jsxDoNeedsStatements ` | ` admission:do ` | ` 002-running.md ` | ` support ` | VIP-2 and VIP-39: outward completions require statement lowering in JSX attributes |
| ` parser/vibelang_do.go:doLowering.jsxAttributes ` | ` admission:do ` | ` 002-running.md ` | ` support ` | VIP-39: evaluate the component and preceding attributes before a lifted do |
| ` parser/vibelang_do.go:doLowering.orderedWith ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: finish do-bearing operands in native source evaluation order |
| ` parser/vibelang_do.go:doLowering.propertyKey ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: finish a computed property key and its native conversion before later do work |
| ` parser/vibelang_do.go:doLowering.stringify ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: preserve native template substitution conversion before a later do expression |
| ` parser/vibelang_do.go:doLowering.template ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: lower template substitutions in source order without adding an execution boundary |
| ` parser/vibelang_do.go:Parser.valueOnly ` | ` admission:names ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | RC-33: suppress private capture names before anonymous function or class creation |
| ` parser/vibelang_do.go:doLowering.valueOnly ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: preserve value-only completion and source anonymous names across do temporaries |
| ` parser/vibelang_do.go:isMemberCallee ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: recognize native member callees for receiver-preserving do lowering |
| ` parser/vibelang_fibers.go:Parser.parseVibeLangFork@block ` | ` admission:fork-block ` | ` - ` | ` pending ` | VIP-17 requires a UnaryExpression operand; legacy bare brace bodies are wrapped in program arrows without adopted bare-block authority |
| ` vibelang/producers.go:producerAnnotation ` | ` admission:producer ` | ` 900-appendices.md#Producer `, ` 900-appendices.md#ReturnType `, ` 002-running.md ` | ` support ` | VIP-21: check a written Stream return annotation against the producer generator channels without changing its public Stream signature |
| ` parser/vibelang.go:Parser.isStartOfVibeLangSlot ` | ` admission:effect-type ` | ` 900-appendices.md#EffectOperand ` | ` support ` | VIP-3 and detail211: slot starts exclude parser-only JSDoc forms and preserve optional tuple syntax |
| ` parser/vibelang.go:Parser.nextIsDanglingVibeLangBang ` | ` admission:effect-type ` | ` 900-appendices.md#EffectType `, ` 001-functions.md ` | ` recovery ` | VIP-3: a lone trailing bang or a slot starting on another line is native postfix-type syntax rejected with TS17019 |
| ` parser/vibelang.go:Parser.parseSchemaDeclaration@schema-type-parameters ` | ` admission:schema-type-parameters ` | ` 006-data.md `, ` 900-appendices.md#SchemaDeclaration ` | ` recovery ` | VIP-15: forbidden schema type parameters recover the header and report EK1502 before the body or alias |
| ` parser/vibelang_fibers.go:Parser.isVibeLangConcurrentFor@for-concurrent-line-break ` | ` admission:for-concurrent-line-break ` | ` - ` | ` pending ` | Appendix A: `concurrent` is a keyword only before `(` on the same line; a line break after `concurrent` still compiles as the loop |
| ` parser/vibelang_default_error_export.go:Parser.isVibeLangDefaultNamedExport ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration `, ` 900-appendices.md#ServiceDeclaration `, ` 003-failures.md `, ` 005-services.md `, ` 900-appendices.md#SchemaDeclaration `, ` 900-appendices.md#DataDeclaration `, ` 006-data.md ` | ` recovery ` | VIP-13/9/15/16 and native ExportDeclaration: recover default named custom declarations with EK1305/EK0905/EK1501/EK1603 |
| ` parser/vibelang_default_error_export.go:Parser.parseVibeLangDefaultErrorExport ` | ` admission:error ` | ` 900-appendices.md#ErrorDeclaration `, ` 900-appendices.md#ServiceDeclaration `, ` 003-failures.md `, ` 005-services.md `, ` 900-appendices.md#SchemaDeclaration `, ` 900-appendices.md#DataDeclaration `, ` 006-data.md ` | ` recovery ` | VIP-13/9/15/16 and native ExportDeclaration: recover default named custom declarations with EK1305/EK0905/EK1501/EK1603 |
| ` parser/vibelang_data.go:dataPayloadTypeScript ` | ` admission:data ` | ` 900-appendices.md#DataDeclaration `, ` 006-data.md ` | ` support ` | VIP-16: TaggedEnum owns variant-field readonlyness; nested payload types preserve written TypeScript mutability |
| ` parser/vibelang_schema_generic.go:Parser.attachVibeLangSchemaGenericScopes ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration `, ` 006-data.md ` | ` support ` | VIP-15: mapped Array/ReadonlyArray/Record/Readonly references preserve resolved library bindings, codec flags and ordinary shadowing |
| ` parser/vibelang_schema_generic.go:Parser.vibelangArraySchemaReference ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration `, ` 006-data.md ` | ` support ` | VIP-15: mapped Array/ReadonlyArray/Record/Readonly references preserve resolved library bindings, codec flags and ordinary shadowing |
| ` parser/vibelang_schema_generic.go:Parser.vibelangLibrarySchemaReference ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration `, ` 006-data.md ` | ` support ` | VIP-44: library Date, URL, RegExp and Uint8Array keep their written name until the checker selects their Schema |
| ` parser/vibelang_schema_generic.go:Parser.vibelangReadonlyRecordReference ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration `, ` 006-data.md ` | ` support ` | VIP-15: mapped Array/ReadonlyArray/Record/Readonly references preserve resolved library bindings, codec flags and ordinary shadowing |
| ` parser/vibelang_schema_generic.go:Parser.vibelangRecordSchemaReference ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration `, ` 006-data.md ` | ` support ` | VIP-15: mapped Array/ReadonlyArray/Record/Readonly references preserve resolved library bindings, codec flags and ordinary shadowing |
| ` parser/vibelang_schema_generic.go:Parser.vibelangSchemaGenericName ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration `, ` 006-data.md ` | ` support ` | VIP-15: mapped Array/ReadonlyArray/Record/Readonly references preserve resolved library bindings, codec flags and ordinary shadowing |
| ` parser/vibelang_syntax.go:vibeLangScriptKind ` | ` admission:syntax-records ` | ` 900-appendices.md ` | ` support ` | VIP-39: a .vibex file reads the same VibeLang productions with TypeScript JSX; the script-kind choice admits no form |
| ` parser/vibelang_errors.go:vibelangErrorPayloadSeparators ` | ` admission:error ` | ` 900-appendices.md#Separator `, ` 900-appendices.md#Field `, ` 003-failures.md ` | ` support ` | VIP-13: a comma after a payload Field is the Separator production; the parser marks it for the projected class without admitting class punctuation |
| ` parser/vibelang_modules.go:Parser.isStartOfVibeLangModuleExpression ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` recovery ` | VIP-40: EK4002 and EK4003 in an expression only where module cannot be the identifier operand of as, satisfies, is or of |
| ` parser/vibelang_modules.go:Parser.rejectVibeLangModule ` | ` admission:module-declaration ` | ` 900-appendices.md#ModuleDeclaration ` | ` recovery ` | VIP-40: EK4001-EK4003 reject a module declaration below the top level, an exported one and a nameless module expression |
| ` parser/vibelang_effect.go:Parser.tryParseVibeLangRestrictedEffectMember ` | ` admission:effect-restricted-members ` | ` 001-functions.md ` | ` recovery ` | VIP-1: recover forbidden effect accessor/constructor prefixes as native nodes solely to report EK0104 |
| ` vibelang/services_lower.go:serviceHead ` | ` admission:services ` | ` 900-appendices.md#CatchExpression `, ` 005-services.md ` | ` support ` | VIP-5 and VIP-9: a plain catch head that looks a service up suspends the lookup; the lowering admits no form |
| ` vibelang/services_lower.go:lowering.visitServiceHead ` | ` admission:services ` | ` 900-appendices.md#CatchExpression `, ` 005-services.md ` | ` support ` | VIP-5 and VIP-9: a plain catch head that looks a service up suspends the lookup; the lowering admits no form |
| ` parser/vibelang_fiber_context.go:Parser.isReservedFiberName ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression `, ` 900-appendices.md#JoinExpression ` | ` support ` | VIP-17 (amended): EK1702 rejects fork and join as bindings under [+Effect] |
| ` parser/vibelang_fiber_context.go:Parser.rejectReservedFiberName ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression `, ` 900-appendices.md#JoinExpression ` | ` support ` | VIP-17 (amended): EK1702 rejects fork and join as bindings under [+Effect] |
| ` parser/vibelang_fiber_context.go:Parser.nextTokenIsEqualsGreaterThan ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression `, ` 900-appendices.md#JoinExpression ` | ` support ` | VIP-17 (amended): EK1702 rejects fork and join as bindings under [+Effect] |
| ` parser/vibelang_fiber_context.go:Parser.nextTokenIsColonToken ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression `, ` 900-appendices.md#JoinExpression ` | ` support ` | VIP-17 (amended): EK1702 rejects fork and join as bindings under [+Effect] |
| ` parser/vibelang.go:Parser.parseSchemaDeclaration@schema-no-body ` | ` admission:schema-no-body ` | ` 900-appendices.md#SchemaDeclaration `, ` 006-data.md ` | ` recovery ` | A schema header without a field body or alias reports `EK1503`; the saved witness remains a rejection control |
| ` parser/vibelang_primitives.go:Parser.isStartOfVibeLangMaskBlock@interruption-outside-effect ` | ` admission:interruption-outside-effect ` | ` 900-appendices.md#Uninterruptible `, ` 900-appendices.md#Restore `, ` 900-appendices.md#Interruptible `, ` 002-running.md ` | ` recovery ` | VIP-22/EK2201: recognizes outside-Effect interruption blocks only to reject their placement; no admitted syntax |
| ` vibelang/frames_lower.go:lowering.bindSuperMethod ` | ` admission:effect-function-support ` | ` 001-functions.md ` | ` support ` | VIP-1 Bindings: preserves the receiver of a super method or tag without reading its own call property; no new syntax |
| ` parser/vibelang_match.go:Parser.inlineBinding ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: a name bound inside or and not patterns shares one cell |
| ` parser/vibelang_match_repeated.go:bindingKey ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004: the pinned duplicate-initialization rule inside one top-level pattern; a binding pattern's cell is its name and keyword |
| ` parser/vibelang_match_repeated.go:conflictingBindings ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004: the pinned duplicate-initialization rule inside one top-level pattern; names two binding patterns can both initialize, outside one or's alternatives |
| ` parser/vibelang_match_repeated.go:bindsKey ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004: the pinned duplicate-initialization rule inside one top-level pattern; an or saves the flags of the checked names it binds |
| ` parser/vibelang_match_repeated.go:Parser.startCheckedBindings ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004: the pinned duplicate-initialization rule inside one top-level pattern; a checked name's flag is cleared when its top-level pattern starts |
| ` parser/vibelang_match_repeated.go:Parser.checkedBinding ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004: the pinned duplicate-initialization rule inside one top-level pattern; a second binding that runs throws ReferenceError through $duplicateBinding |
| ` parser/vibelang_match_repeated.go:Parser.checkedOrFlags ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004: the pinned duplicate-initialization rule inside one top-level pattern; an or saves the flags of the checked names it binds |
| ` parser/vibelang_match_repeated.go:Parser.compileCheckedOr ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004: the pinned duplicate-initialization rule inside one top-level pattern; only a later alternative of the or whose failed alternative bound a name may replace it |
| ` parser/vibelang_match_repeated.go:Parser.numberTemp ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7 / Chapter 004: the pinned duplicate-initialization rule inside one top-level pattern; the flags are typed number |
| ` parser/vibelang_schema_type_parameters.go:Parser.parseVibeLangSchemaTypeParameters ` | ` admission:schema-type-parameters ` | ` 006-data.md `, ` 900-appendices.md#SchemaDeclaration ` | ` recovery ` | VIP-15: consume a forbidden generic schema header and anchor its preserving empty-body repair |
| ` vibelang/producers.go:isProducer@interruption-in-generator ` | ` admission:interruption-in-generator ` | ` - ` | ` pending ` | VIP-1/21/22 require an effect marker: the legacy unannotated native-generator producer predicate admits interruption blocks in a plain callable |
| ` vibelang/producers.go:isProducer@fiber-in-generator ` | ` admission:fiber-in-generator ` | ` 900-appendices.md#ForkExpression `, ` 900-appendices.md#JoinExpression ` | ` recovery ` | VIP-17: native plain-generator `fork` and `join` retain syntax rejection; the original operand-type-only witness remains a regression control |
| ` parser/vibelang.go:Parser.parseServiceDeclaration@service-class ` | ` admission:service-class ` | ` 005-services.md `, ` 900-appendices.md ` | ` recovery ` | VIP-9 has no class token in ServiceStart; EK0909 rejects the retired spelling and retains its preserving migration |
| ` parser/vibelang.go:Parser.parseVibeLangProvideStatement@provider-expression ` | ` admission:provider-expression ` | ` - ` | ` pending ` | Appendix A: Provider = LeftHandSideExpression "=" AssignmentExpression \| ConditionalExpression; `provide K => 1 { }` has no derivation and reports only old EK3207 |
| ` parser/vibelang_errors.go:Parser.isVibeLangNoSeparator ` | ` admission:error ` | ` 900-appendices.md#ErrorBody `, ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-13/29/9: recover a missing member Separator for EK1306/EK0908; native class parsing stays separate |
| ` parser/vibelang_errors.go:Parser.parseVibeLangNoSeparator ` | ` admission:error ` | ` 900-appendices.md#ErrorBody `, ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-13/29/9: recover a missing member Separator for EK1306/EK0908; native class parsing stays separate |
| ` parser/vibelang_effect_channels.go:Parser.checkVibeLangEffectChannels ` | ` admission:effect-type ` | ` 900-appendices.md#EffectOperand ` | ` support ` | VIP-3 EK0301 syntax validation also under --noCheck; does not admit bare compound slots |
| ` parser/vibelang_effect_channels.go:Parser.parseVibeLangConditionalCheck ` | ` admission:effect-type ` | ` 900-appendices.md#EffectOperand ` | ` recovery ` | VIP-3 EK0301 recovers the conditional check only to diagnose and preserve its grouping |
| ` parser/vibelang_effect_channels.go:VibeLangEffectChannelParts ` | ` admission:effect-type ` | ` 900-appendices.md#EffectOperand ` | ` support ` | VIP-3 EK0301 identifies written Effect operands needing parentheses for diagnostics and the preserving fix |
| ` parser/vibelang.go:Parser.isVibeLangServiceCallSignature ` | ` admission:service ` | ` 900-appendices.md#ServiceDeclaration ` | ` recovery ` | VIP-9 recovers a forbidden call signature for EK0902; it is not an admitted service member |
| ` parser/vibelang_service_syntax.go:Parser.vibelangServiceError ` | ` admission:service ` | ` 900-appendices.md#ServiceDeclaration `, ` 005-services.md ` | ` support ` | VIP-9: shared EK0906/EK0907/EK0908 parser diagnostic writer; it admits no declaration form |
| ` parser/vibelang_service_syntax.go:Parser.isVibeLangAmbientService ` | ` admission:service ` | ` 900-appendices.md#ServiceDeclaration `, ` 005-services.md ` | ` support ` | VIP-9: explicit or inherited native ambient context rejects a custom service with EK0907; ordinary ambient TypeScript stays native |
| ` parser/vibelang_service_syntax.go:Parser.vibelangServiceModifiers ` | ` admission:service ` | ` 900-appendices.md#ServiceStart `, ` 005-services.md ` | ` support ` | VIP-9: ServiceStart has no modifier slot; a written abstract reports TS1042 at its token instead of TS1030 against the synthesized class modifier |
| ` parser/vibelang_do.go:Parser.loopHeadOf ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: pinned TC39 do-expression lowering and completion support; introduces no additional syntax |
| ` parser/vibelang_do.go:Parser.isDoArrow ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2 / RC-32: identify transparent do arrows for source early errors; introduces no additional syntax |
| ` parser/vibelang_do.go:forEachDoStatementThrough ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2 / RC-32: traverse nested do blocks for early errors while stopping at source functions and classes |
| ` parser/vibelang_do.go:Parser.doOfArrow ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2 / RC-32: distinguish source do owners from transparent native match wrappers for early errors |
| ` vibelang/try.go:assignsOrCaptures ` | ` admission:legacy-try ` | ` 007-tooling.md ` | ` support ` | Codemod preserves an assigned or captured parameter cell, including a same-name input |
| ` vibelang/try.go:evaluatedThunk ` | ` admission:legacy-try ` | ` 007-tooling.md ` | ` support ` | Codemod evaluates every input once in source order before rebinding parameters |
| ` vibelang/try.go:freshName ` | ` admission:legacy-try ` | ` 007-tooling.md ` | ` support ` | Codemod avoids captures when introducing a temporary for an input |
| ` vibelang/try.go:inlinedThunk ` | ` admission:legacy-try ` | ` 007-tooling.md ` | ` support ` | Retired hatch migration preserves the callback body and its parameter bindings |
| ` vibelang/try.go:isPlainValueInput ` | ` admission:legacy-try ` | ` 007-tooling.md ` | ` support ` | Codemod inlines only inputs whose evaluation and binding semantics are preserved |
| ` vibelang/try.go:namespaceServiceKey ` | ` admission:try ` | ` 002-running.md ` | ` support ` | EK0502 advice: try on a module namespace whose same-named export is an Effect, such as FileSystem, names that service key; introduces no syntax |
| ` parser/vibelang_data.go:Parser.parseDataDeclaration@data-separators ` | ` admission:data-separators ` | ` - ` | ` pending ` | Appendix A: DataDeclaration has one Separator between variants and an optional last one; `data D { A; ; B }` and `data D { ; A }` compile |
| ` parser/vibelang_try.go:Parser.isStartOfVibeLangTry@try-in-generator ` | ` admission:try-in-generator ` | ` - ` | ` pending ` | VIP-5 and Appendix B EK0501: `try` outside effect code is an error; in a plain generator it reports only the operand error EK0502 |
| ` parser/vibelang_fibers.go:Parser.parseVibeLangJoin@join-for-head ` | ` admission:join-for-head ` | ` 900-appendices.md#JoinExpression `, ` 002-running.md ` | ` recovery ` | VIP-17: a `join` expression cannot be the for-of assignment target; native `TS2487` is retained beside operand diagnostics |
| ` parser/vibelang.go:Parser.parseServiceDeclaration@service-separators ` | ` admission:service-separators ` | ` 005-services.md `, ` 900-appendices.md ` | ` recovery ` | VIP-9 and Appendix A Separator: one `;`, `,` or line break follows each service member, as in an interface; a separator with no member before it reports TypeScript's `TS1131` |
| ` parser/vibelang_service_separators.go:Parser.isVibeLangServiceSeparator ` | ` admission:service-separators ` | ` 005-services.md `, ` 900-appendices.md ` | ` recovery ` | VIP-9 and Appendix A Separator: one `;`, `,` or line break follows each service member, as in an interface; a separator with no member before it reports TypeScript's `TS1131` |
| ` parser/vibelang_service_separators.go:Parser.parseVibeLangServiceSeparator ` | ` admission:service-separators ` | ` 005-services.md `, ` 900-appendices.md ` | ` recovery ` | VIP-9 and Appendix A Separator: one `;`, `,` or line break follows each service member, as in an interface; a separator with no member before it reports TypeScript's `TS1131` |
| ` parser/vibelang_service_separators.go:Parser.vibelangServiceSeparators ` | ` admission:service-separators ` | ` 005-services.md `, ` 900-appendices.md ` | ` recovery ` | VIP-9 and Appendix A Separator: one `;`, `,` or line break follows each service member, as in an interface; a separator with no member before it reports TypeScript's `TS1131` |
| ` parser/vibelang_match.go:misplacedRest ` | ` admission:match ` | ` 004-match.md ` | ` recovery ` | VIP-7: EK0707, a rest element or property that is not last |
| ` parser/vibelang.go:schemaWrittenReadonly ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 key mutability: a field is readonly only when written readonly |
| ` parser/vibelang_effect.go:Parser.consumeVibeLangEffectWord ` | ` admission:effect ` | ` 001-functions.md ` | ` support ` | VIP-39: consume the literal effect modifier and retain native TS1260 for Unicode escapes; lexical validation, not a new admitted form |
| ` parser/vibelang_blocks.go:Parser.parseVibeLangThrow ` | ` admission:throw-expression ` | ` 900-appendices.md ` | ` support ` | VIP-41 unary operand, invalid-punctuator lookahead and automatic semicolon insertion support |
| ` parser/vibelang_throw_lookahead.go:ThrowLookaheadMessage ` | ` admission:throw-expression ` | ` 900-appendices.md ` | ` support ` | VIP-41 unary operand, invalid-punctuator lookahead and automatic semicolon insertion support |
| ` parser/vibelang_throw_lookahead.go:isThrowExpressionInvalidPunctuator ` | ` admission:throw-expression ` | ` 900-appendices.md ` | ` support ` | VIP-41 unary operand, invalid-punctuator lookahead and automatic semicolon insertion support |
| ` parser/vibelang_throw_lookahead.go:throwInvalidPunctuatorCanFollowASI ` | ` admission:throw-expression ` | ` 900-appendices.md ` | ` support ` | VIP-41 unary operand, invalid-punctuator lookahead and automatic semicolon insertion support |
| ` parser/vibelang_throw_lookahead.go:Parser.checkVibeLangThrowLookahead ` | ` admission:throw-expression ` | ` 900-appendices.md `, ` 003-failures.md ` | ` support ` | VIP-41 rejects every invalid punctuator, including comma separators; an explicit preserving edit groups the whole throw expression. |
| ` parser/vibelang_throw_lookahead.go:Parser.atVibeLangThrowStop ` | ` admission:throw-expression ` | ` 900-appendices.md ` | ` support ` | VIP-41 unary operand, invalid-punctuator lookahead and automatic semicolon insertion support |
| ` parser/vibelang_throw_lookahead.go:Parser.reportVibeLangThrowStop ` | ` admission:throw-expression ` | ` 900-appendices.md ` | ` support ` | VIP-41 unary operand, invalid-punctuator lookahead and automatic semicolon insertion support |
| ` parser/vibelang_match.go:Parser.parseMatchRelationOperand ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: relational patterns of the pinned TC39 snapshot, such as < 0 |
| ` parser/vibelang_match.go:Parser.relationTest ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: relational patterns of the pinned TC39 snapshot, such as < 0 |
| ` parser/vibelang_match.go:isAdmittedRelation ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: relational patterns that test their subject before their operand runs |
| ` parser/vibelang_catch_precedence.go:Parser.reportVibeLangCatchPrecedence ` | ` admission:catch ` | ` 900-appendices.md#CatchExpression `, ` 900-appendices.md#CatchHandler `, ` 002-running.md ` | ` recovery ` | VIP-5/detail 247: Report EK0512 while retaining the legacy tree for a preserving migration |
| ` parser/vibelang_catch_precedence.go:vibeLangCatchMixedHead ` | ` admission:catch ` | ` 900-appendices.md#CatchExpression `, ` 900-appendices.md#CatchHandler `, ` 002-running.md ` | ` recovery ` | VIP-5/detail 247: Reject logical/coalesce operators in an unparenthesized CatchHead; stop at expression boundaries |
| ` parser/vibelang_catch_precedence.go:IsVibeLangCatchHandlerContinuation ` | ` admission:catch ` | ` 900-appendices.md#CatchExpression `, ` 900-appendices.md#CatchHandler `, ` 002-running.md ` | ` recovery ` | VIP-5/detail 247: Recognize forbidden closed-handler continuations for EK0512 and suppress duplicate EK0509 |
| ` parser/vibelang_schema_optional.go:Parser.vibelangOptionalSchema ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration `, ` 006-data.md ` | ` support ` | VIP-15 optional mapping: retain source optional types and explicit undefined unions for the TypeScript-configured compatibility upgrade |
| ` parser/vibelang_schema_optional.go:Parser.vibelangOptionalSchemaType ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration `, ` 006-data.md ` | ` support ` | VIP-15 optional mapping: normalize explicit undefined union arms through the optional wrapper while preserving the underlying codec type |
| ` parser/vibelang_schema_optional.go:schemaTypeAllowsUndefined ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration `, ` 006-data.md ` | ` support ` | VIP-15 optional mapping: retain source optional types and explicit undefined unions for the TypeScript-configured compatibility upgrade |
| ` vibelang/hatches.go:boundaryOperands ` | ` admission:hatches ` | ` - ` | ` pending ` | Extracts operands for legacy hatch boundary wrappers; no accepted hatch syntax authority |
| ` parser/vibelang_effect_slot_relational.go:Parser.nextVibeLangRequirementIsComparison ` | ` admission:effect-type ` | ` 900-appendices.md#EffectType `, ` 001-functions.md ` | ` support ` | VIP-3: distinguishes an ordinary comparison from a requirement slot; no new syntax |
| ` vibelang/effect_parameters_lower.go:lowering.callTimeEffectBody ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 003-failures.md ` | ` support ` | VIP-1: binds parameters once at the call and keeps only the source body inside the generator |
| ` vibelang/effect_parameters_lower.go:lowering.directFunctionBody ` | ` admission:effect-function-support ` | ` 001-functions.md ` | ` support ` | VIP-1: preserves the source callable kind, name, arguments and frame while constructing its body |
| ` vibelang/effect_parameters_lower.go:lowering.effectBindingBoundary ` | ` admission:effect-function-support ` | ` 001-functions.md `, ` 003-failures.md ` | ` support ` | VIP-1/4: call-time binding failures become defects in the returned Effect; no new syntax |
| ` vibelang/effect_parameters_lower.go:lowering.movedDefaultsBody ` | ` admission:do ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-2: run moved parameter defaults at the call, before Effect.gen; no additional syntax |
| ` vibelang/effect_parameters_lower.go:lowering.succeedReturns ` | ` admission:do ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-2: a moved default's return gives an Effect that succeeds with its value; no additional syntax |
| ` parser/vibelang_effect_channels.go:vibeLangFunctionTypeIsMissingArrow ` | ` admission:effect-type ` | ` 900-appendices.md#EffectOperand ` | ` support ` | VIP-3: identify a closed recovered function-type head lacking its outer arrow; ordinary invalid operands keep native syntax diagnostics |
| ` parser/vibelang_do.go:doConcurrentBody ` | ` admission:do ` | ` 900-appendices.md `, ` 002-running.md ` | ` support ` | VIP-2: recover the source ForConcurrent body for the native iteration completion predicates |
| ` parser/vibelang_data.go:Parser.skipDataVariantParameters ` | ` admission:data ` | ` 900-appendices.md#Variant ` | ` recovery ` | VIP-16/detail 247: consume a malformed parenthesized payload for EK1606; retain the declaration boundary |
| ` parser/vibelang_durable.go:Parser.parseDurableDeclaration ` | ` admission:durable ` | ` 900-appendices.md#TaskDeclaration `, ` 900-appendices.md#WorkflowDeclaration ` | ` support ` | VIP-55 task and workflow declarations |
| ` parser/vibelang_durable.go:Parser.durableSignatureWritten ` | ` admission:durable ` | ` 900-appendices.md#TaskDeclaration ` | ` support ` | VIP-55: a task call writes its boundary; EK5501 otherwise |
| ` parser/vibelang_durable.go:Parser.durableCloneParameters ` | ` admission:durable ` | ` 900-appendices.md#TaskDeclaration ` | ` support ` | VIP-55 task boundary signature |
| ` parser/vibelang_durable.go:Parser.durableError ` | ` admission:durable ` | ` 900-appendices.md#TaskDeclaration `, ` 900-appendices.md#WorkflowDeclaration ` | ` support ` | VIP-55: EK5501 for a member other than one effect call and static readonly options |
| ` parser/vibelang_durable.go:durableEffectSlots ` | ` admission:durable ` | ` 900-appendices.md#TaskDeclaration ` | ` support ` | VIP-55: a task call's A!E boundary; its R slot is never written |
| ` parser/vibelang_durable.go:Parser.durableSchemas ` | ` admission:durable ` | ` 900-appendices.md#TaskDeclaration `, ` 900-appendices.md#WorkflowDeclaration ` | ` support ` | VIP-44/55 boundary schemas derived from the call's parameter and return types |
| ` parser/vibelang_durable.go:Parser.durableSchemaProperty ` | ` admission:durable ` | ` 900-appendices.md#TaskDeclaration ` | ` support ` | VIP-44/55 boundary schemas |
| ` parser/vibelang_durable.go:Parser.durableSchemaOf ` | ` admission:durable ` | ` 900-appendices.md#TaskDeclaration ` | ` support ` | VIP-44/55: never and void boundaries map to Schema.Never and Schema.Void |
| ` parser/vibelang_durable.go:Parser.durableSelfHandoffs ` | ` admission:durable ` | ` 900-appendices.md#WorkflowDeclaration ` | ` support ` | VIP-55: return W.to(…) in W's own body, typed by W's parameters |
| ` parser/vibelang_durable.go:Parser.durableReached ` | ` admission:durable ` | ` 900-appendices.md#WorkflowDeclaration ` | ` support ` | VIP-55: the tasks and workflows a workflow body reaches, which W.layer composes |
| ` parser/vibelang_durable.go:Parser.finalizeDurableWorkflows ` | ` admission:durable ` | ` 900-appendices.md#WorkflowDeclaration ` | ` support ` | VIP-55: deferred workflow W.layer composition after full-file parsing |
| ` parser/vibelang_durable.go:addBindingNames ` | ` admission:durable ` | ` 900-appendices.md#WorkflowDeclaration ` | ` support ` | VIP-55: lexical binding tracking for workflow W.layer reachability |
| ` parser/vibelang_durable.go:collectStatementScopeBindings ` | ` admission:durable ` | ` 900-appendices.md#WorkflowDeclaration ` | ` support ` | VIP-55: lexical block scope tracking for workflow W.layer reachability |
| ` parser/vibelang_durable.go:collectVarBindings ` | ` admission:durable ` | ` 900-appendices.md#WorkflowDeclaration ` | ` support ` | VIP-55: hoisted var scope tracking for workflow W.layer reachability |
| ` parser/vibelang_effect_assertion.go:Parser.withVibeLangExpressionASI ` | ` admission:effect-type ` | ` 900-appendices.md#EffectOperand ` | ` support ` | Optional requirement complete-parse priority and the native expression caller’s ASI boundary |
| ` parser/vibelang_effect_assertion.go:Parser.parseVibeLangExpressionAllowInASI ` | ` admission:effect-type ` | ` 900-appendices.md#EffectOperand ` | ` support ` | Optional requirement complete-parse priority and the native expression caller’s ASI boundary |
| ` parser/vibelang_effect_assertion.go:Parser.parseVibeLangExpressionInitializer ` | ` admission:effect-type ` | ` 900-appendices.md#EffectOperand ` | ` support ` | Optional requirement complete-parse priority and the native expression caller’s ASI boundary |
| ` parser/vibelang_effect_assertion.go:Parser.parseVibeLangClassInitializer ` | ` admission:effect-type ` | ` 900-appendices.md#EffectOperand ` | ` support ` | Optional requirement complete-parse priority and the native expression caller’s ASI boundary |
| ` parser/vibelang_effect_assertion.go:Parser.optionalVibeLangRequirementKeyword ` | ` admission:effect-type ` | ` 900-appendices.md#EffectOperand ` | ` support ` | Optional requirement complete-parse priority and the native expression caller’s ASI boundary |
| ` parser/vibelang_effect_assertion.go:Parser.parseVibeLangAssertionType ` | ` admission:effect-type ` | ` 900-appendices.md#EffectOperand ` | ` support ` | Optional requirement complete-parse priority and the native expression caller’s ASI boundary |
| ` parser/vibelang_effect_assertion.go:Parser.vibeLangAssertionRestComplete ` | ` admission:effect-type ` | ` 900-appendices.md#EffectOperand ` | ` support ` | Optional requirement complete-parse priority and the native expression caller’s ASI boundary |
| ` parser/vibelang_catch.go:Parser.parseVibeLangCatchHandlerWorker ` | ` admission:catch-handler-recovery ` | ` 900-appendices.md#CatchHandler `, ` 002-running.md ` | ` support ` | VIP-5: parse the literal handler before reassigning only its missing-arrow diagnostic to EK0509 |
| ` vibelang/match_receiver.go:lowering.visitPatternReceiver ` | ` admission:match-builtins ` | ` 004-match.md ` | ` support ` | VIP-7: retain a member pattern reference receiver while leaving checked pattern calls intact |
| ` parser/vibelang_do_bindings.go:isOmittedBindingElement ` | ` admission:do ` | ` 002-running.md ` | ` support ` | Recognizes an array pattern hole in lowered bindings; no additional syntax |
| ` parser/vibelang_do_bindings.go:Parser.doBindingPattern ` | ` admission:do ` | ` 002-running.md ` | ` support ` | VIP-2: find flat array and object defaults whose jumps must leave the enclosing activation |
| ` parser/vibelang_do_bindings.go:VibeLangDoBindingContext ` | ` admission:do ` | ` 000-intro.md `, ` 002-running.md ` | ` support ` | VIP-2: retain native binding context independently of generated temporaries |
| ` parser/vibelang_do_bindings.go:VibeLangDoBindingNormalContext ` | ` admission:do ` | ` 002-running.md ` | ` support ` | VIP-2: outward paths supply no normal completion value |
| ` parser/vibelang_do_bindings.go:VibeLangDoBindingRead ` | ` admission:do ` | ` 000-intro.md `, ` 002-running.md ` | ` support ` | VIP-2: attach native binding types and tuple bounds to generated reads |
| ` parser/vibelang_do_bindings.go:VibeLangDoBindingReads ` | ` admission:do ` | ` 000-intro.md `, ` 002-running.md ` | ` support ` | VIP-2: retain written default constraints for native assignability checks |
| ` parser/vibelang_do_bindings.go:doLowering.bindingStatement ` | ` admission:do ` | ` 002-running.md ` | ` support ` | VIP-2: guarded defaults preserve native evaluation order and source jumps |
| ` parser/vibelang_do_bindings.go:doLowering.bindingPropertyRead ` | ` admission:do ` | ` 002-running.md ` | ` support ` | VIP-2: read an object element once, typed as the native element |
| ` parser/vibelang_do_bindings.go:doLowering.bindingKey ` | ` admission:do ` | ` 002-running.md ` | ` support ` | VIP-2: copy an object element name for its generated reads |
| ` parser/vibelang_do_bindings.go:doLowering.bindingDefault ` | ` admission:do ` | ` 002-running.md ` | ` support ` | VIP-2: lower a default that runs only for undefined |
| ` parser/vibelang_do_bindings.go:doLowering.finishBindingDefaults ` | ` admission:do ` | ` 002-running.md ` | ` support ` | VIP-2: keep the native pattern types of lowered defaults |
| ` parser/vibelang_do_bindings.go:doLowering.bindingDefaultContextSite ` | ` admission:do ` | ` 000-intro.md `, ` 002-running.md ` | ` support ` | VIP-2: contextual typing reaches the normal default result only |
| ` parser/vibelang_do_bindings.go:doLowering.bindingTypingPattern ` | ` admission:do ` | ` 000-intro.md `, ` 002-running.md ` | ` support ` | VIP-2: source binding context controls literal, tuple and declaration types |
| ` parser/vibelang_do_bindings.go:doLowering.finishArrayBindings ` | ` admission:do ` | ` 002-running.md ` | ` support ` | VIP-2: unfinished iterators close with native jump and throw precedence while lexical cells are retained |
| ` parser/vibelang_do_parameters.go:Parser.moveParameterDefaults ` | ` admission:do ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-2: find the parameter defaults whose do expression returns and move them into the body; no additional syntax |
| ` parser/vibelang_do_parameters.go:Parser.doParameterOf ` | ` admission:do ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-2: locate the parameter whose default holds a do expression; no additional syntax |
| ` parser/vibelang_do_parameters.go:Parser.doReturns ` | ` admission:do ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-2: recognize a return leaving a do expression in a parameter default; no additional syntax |
| ` parser/vibelang_do_parameters.go:movableDefaults ` | ` admission:do ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-2: plain and async functions, arrows and methods with identifier parameters move their defaults; generators, effect functions and patterns keep EK0204 |
| ` parser/vibelang_do_parameters.go:isGeneratorFunction ` | ` admission:do ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-2: a generator keeps its parameter default as a function; no additional syntax |
| ` parser/vibelang_do_parameters.go:Parser.moveDefaults ` | ` admission:do ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-2: moved defaults become one object binding pattern in the body, keeping order, temporal dead zone, length and declaration output |
| ` parser/vibelang_do_parameters.go:Parser.recordMovedParameterDefaults ` | ` admission:do ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-2: give the checker each moved default as lowered; no additional syntax |
| ` parser/vibelang_do_parameters.go:VibeLangMovedParameterDefault ` | ` admission:do ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-2: an untyped parameter takes its moved default's type; no additional syntax |
| ` parser/vibelang_do_parameters.go:doLowering.registerMovedDefaults ` | ` admission:do ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-2: record what each moved default lowers to, so an untyped parameter takes its type; no additional syntax |
| ` parser/vibelang_do_parameters.go:defaultSuspends ` | ` admission:do ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-2: a default that uses try, await or yield keeps its do expression as a function; no additional syntax |
| ` parser/vibelang_do_parameters.go:VibeLangHasMovedDefaults ` | ` admission:do ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-2: tell the effect lowering which bodies begin with moved defaults; no additional syntax |
| ` parser/vibelang_match.go:patternHasCoverageCombinator ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 004-match.md ` | ` support ` | VIP-7 and/not subpatterns cannot establish finite coverage through a containing pattern |
| ` parser/vibelang_effect.go:Parser.scanEffectPrefix ` | ` admission:effect ` | ` 900-appendices.md#EffectModifier ` | ` support ` | VIP-1/VIP-2: recover either mixed prefix order for EK0105 without changing ordinary async names or line breaks |
| ` parser/vibelang_effect.go:Parser.reportEffectAsyncConflict ` | ` admission:effect ` | ` 900-appendices.md#EffectModifier ` | ` support ` | VIP-1/VIP-2: recover either mixed prefix order for EK0105 without changing ordinary async names or line breaks |
| ` parser/vibelang_effect.go:Parser.parseEffectPrefix ` | ` admission:effect ` | ` 900-appendices.md#EffectModifier ` | ` support ` | VIP-1/VIP-2: recover either mixed prefix order for EK0105 without changing ordinary async names or line breaks |
| ` parser/vibelang_effect.go:Parser.reportEffectAsyncModifiers ` | ` admission:effect ` | ` 900-appendices.md#EffectModifier ` | ` support ` | VIP-1/VIP-2: recover either mixed prefix order for EK0105 without changing ordinary async names or line breaks |
| ` parser/vibelang_effect.go:Parser.isStartOfMixedEffectArrow ` | ` admission:effect ` | ` 900-appendices.md#EffectModifier `, ` 001-functions.md ` | ` recovery ` | VIP-1: a complete mixed arrow at a statement start remains an expression and reports EK0105 rather than shorthand-declaration syntax errors |
| ` parser/vibelang_effect.go:Parser.parseEffectAccessor ` | ` admission:effect ` | ` 900-appendices.md#EffectModifier `, ` 001-functions.md ` | ` recovery ` | VIP-1: recover forbidden mixed accessors as native accessor nodes for EK0104 and EK0105 |
| ` parser/vibelang_effect.go:Parser.isStartOfMixedEffectAccessor ` | ` admission:effect ` | ` 900-appendices.md#EffectModifier `, ` 001-functions.md ` | ` recovery ` | VIP-1: mixed accessor lookahead reports EK0104 and EK0105 without changing pure accessor admission |
| ` vibelang/is_binding_tdz.go:plan.planIsBindingTDZ ` | ` admission:is-binding-tdz ` | ` 004-match.md ` | ` support ` | VIP-7: resolve lexical is binding references without changing TypeScript assignment flow |
| ` vibelang/is_binding_tdz.go:lowering.visitIsBindingDeclaration ` | ` admission:is-binding-tdz ` | ` 004-match.md ` | ` support ` | VIP-7: retain an uninitialized scalar until the binding pattern executes |
| ` vibelang/is_binding_tdz.go:lowering.visitIsBindingReference ` | ` admission:is-binding-tdz ` | ` 004-match.md ` | ` support ` | VIP-7: preserve runtime TDZ, source writes and native GetValue/PutValue order |
| ` vibelang/is_binding_tdz.go:lowering.visitIsBindingShorthand ` | ` admission:is-binding-tdz ` | ` 004-match.md ` | ` support ` | VIP-7: preserve runtime TDZ in object shorthand reads and assignment defaults |
| ` vibelang/is_binding_tdz.go:lowering.isBindingSentinel ` | ` admission:is-binding-tdz ` | ` 004-match.md ` | ` support ` | VIP-7: keep TDZ identity private so every source value can initialize a binding |
| ` parser/vibelang_match_members.go:MatchMemberArms ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 per-member and literal-case exhaustiveness projection; no new syntax |
| ` parser/vibelang_match_members.go:memberCoverageArm ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 per-member and literal-case exhaustiveness projection; no new syntax |
| ` parser/vibelang_match_members.go:Parser.recordMatchMemberArms ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 per-member and literal-case exhaustiveness projection; no new syntax |
| ` parser/vibelang_match_members.go:Parser.attachMatchMemberArms ` | ` admission:match ` | ` 900-appendices.md#MatchExpression ` | ` support ` | VIP-7 per-member and literal-case exhaustiveness projection; no new syntax |
| ` vibelang/object_member_context_lower.go:lowering.visitObjectMemberName ` | ` admission:effect ` | ` 001-functions.md ` | ` support ` | VIP-1/001: an object Effect method keeps the enclosing context for its computed name after its body is lowered |
| ` vibelang/object_member_context_lower.go:lowering.visitObjectMemberBoundary ` | ` admission:effect ` | ` 001-functions.md ` | ` support ` | VIP-1/001: object method and accessor computed names evaluate in the enclosing activation; their bodies retain their own context |
| ` parser/vibelang_match.go:Parser.isStartOfVibeLangAsyncMatch ` | ` admission:match ` | ` 900-appendices.md#AsyncMatchExpression `, ` 004-match.md ` | ` support ` | VIP-7: async match creates a native async function boundary; await and source-jump checks preserve that boundary |
| ` parser/vibelang_match.go:Parser.scanStartOfVibeLangAsyncMatch ` | ` admission:match ` | ` 900-appendices.md#AsyncMatchExpression `, ` 004-match.md ` | ` support ` | VIP-7: async match creates a native async function boundary; await and source-jump checks preserve that boundary |
| ` parser/vibelang_match.go:Parser.parseVibeLangAsyncMatch ` | ` admission:match ` | ` 900-appendices.md#AsyncMatchExpression `, ` 004-match.md ` | ` support ` | VIP-7: async match creates a native async function boundary; await and source-jump checks preserve that boundary |
| ` parser/vibelang_match.go:Parser.parseVibeLangMatchWith ` | ` admission:match ` | ` 900-appendices.md#AsyncMatchExpression `, ` 004-match.md ` | ` support ` | VIP-7: async match creates a native async function boundary; await and source-jump checks preserve that boundary |
| ` parser/vibelang_match.go:Parser.checkVibeLangAsyncMatchJumps ` | ` admission:match ` | ` 900-appendices.md#AsyncMatchExpression `, ` 004-match.md ` | ` support ` | VIP-7: async match creates a native async function boundary; await and source-jump checks preserve that boundary |
| ` parser/vibelang_match.go:asyncMatchHasOuterTarget ` | ` admission:match ` | ` 900-appendices.md#AsyncMatchExpression `, ` 004-match.md ` | ` support ` | VIP-7: async match creates a native async function boundary; await and source-jump checks preserve that boundary |
| ` parser/vibelang_match.go:Parser.recordVibeLangSourceReturn ` | ` admission:match ` | ` 900-appendices.md#AsyncMatchExpression `, ` 004-match.md ` | ` support ` | VIP-7: async match creates a native async function boundary; await and source-jump checks preserve that boundary |
| ` parser/vibelang_match.go:VibeLangAsyncMatches ` | ` admission:match ` | ` 900-appendices.md#AsyncMatchExpression `, ` 004-match.md ` | ` support ` | VIP-7: async match creates a native async function boundary; await and source-jump checks preserve that boundary |
| ` parser/vibelang_yield_activation.go:VibeLangYieldOutsideProducer ` | ` admission:producer-yield-activation ` | ` 900-appendices.md#Producer `, ` 002-running.md ` | ` recovery ` | VIP-21: source activations and formal initialization own EK2104; compiler-generated wrappers grant no yield permission |
| ` parser/vibelang_declaration_body.go:Parser.reportVibeLangMissingBody ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration `, ` 006-data.md ` | ` recovery ` | Reports `EK1503` for a schema header without the required field body or alias; recovery adds no form |
| ` parser/vibelang_fibers.go:Parser.rewriteConcurrentLabelContinues ` | ` admission:for-concurrent ` | ` 900-appendices.md#ForConcurrent ` | ` support ` | VIP-19 self-labeled `continue` ends the current item, preserving source callable boundaries |
| ` parser/vibelang.go:Parser.vibelangSchemaFields@schema-async-field ` | ` admission:schema-async-field ` | ` - ` | ` pending ` | VIP-15: an unresolved schema field reference reports `EK2109` and covers the declaration, hiding native `async` modifier rejection |
| ` parser/vibelang.go:Parser.vibelangSchemaFields@schema-static-field ` | ` admission:schema-static-field ` | ` - ` | ` pending ` | VIP-15: an unresolved `static` schema field reports `EK2109` and covers the declaration, hiding the modifier rejection; `Field` admits only `readonly` |
| ` parser/vibelang.go:Parser.vibelangSchemaFields@schema-duplicate-readonly ` | ` admission:schema-duplicate-readonly ` | ` - ` | ` pending ` | VIP-15: a repeated `readonly` on an unresolved schema field reports `EK2109` and covers the declaration, hiding native `TS1030`; `Field` admits one `readonly` |
| ` parser/vibelang.go:Parser.vibelangSchemaFields@schema-readonly-method ` | ` admission:schema-readonly-method ` | ` - ` | ` pending ` | VIP-15: a `readonly` method signature in a schema object-type alias reports `EK2109` and covers native `TS1024`; `Field` is a property |
| ` parser/vibelang.go:Parser.vibelangSchemaFields@schema-type-argument-list ` | ` admission:schema-type-argument-list ` | ` - ` | ` pending ` | VIP-15: a schema `Field` takes a source `Type`; a trailing comma or an empty list in its type arguments compiles, with no diagnostic for a mapped type and only `EK2109` otherwise, which covers native `TS1009` and `TS1099` |
| ` parser/vibelang_do.go:Parser.hasYieldingMatch ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 002-running.md ` | ` support ` | VIP-7 and VIP-2: identify a match whose arm yields into its enclosing source generator |
| ` parser/vibelang_do.go:Parser.matchArmsYield ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 002-running.md ` | ` support ` | VIP-7 preserves the enclosing activation of yielding matches; only live expression calls require lifting |
| ` parser/vibelang_match.go:coveragePattern ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 004-match.md ` | ` support ` | VIP-7: remove irrefutable captures only from coverage analysis while preserving source pattern evaluation |
| ` parser/vibelang_match.go:Parser.mExtractCall ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 900-appendices.md#RegularExpressionPattern `, ` 004-match.md ` | ` support ` | VIP-7: emit the existing extractor call and preserve the global regular-expression literal flag for its extraction type |
| ` parser/vibelang_modules.go:Parser.vibelangModuleReference@keyword ` | ` admission:module-specifier-keyword ` | ` - ` | ` pending ` | VIP-40: a strict reserved word is retained as an identifier module specifier with only module-name diagnostics |
| ` parser/vibelang_match.go:Parser.bindsIs ` | ` admission:is-binding-tdz ` | ` 004-match.md ` | ` support ` | VIP-7: locate condition bindings outside nested callable and class homes |
| ` parser/vibelang_match.go:Parser.restructureVibeLangDo ` | ` admission:is-binding-tdz ` | ` 004-match.md ` | ` support ` | VIP-7: give `do…while` conditions fresh loop-head binding cells |
| ` vibelang/is_binding_tdz.go:lowering.resetIsBindingIteration ` | ` admission:is-binding-tdz ` | ` 004-match.md ` | ` support ` | VIP-7: reset `test` and `update` bindings after native environment copying |
| ` parser/vibelang_fibers.go:Parser.concurrentHeadEnvironment ` | ` admission:for-concurrent ` | ` 002-running.md `, ` 900-appendices.md#ForConcurrent ` | ` support ` | VIP-19: retain uninitialized RHS head cells and evaluate a written limit before their environment; introduces no additional syntax |
| ` parser/vibelang_fibers.go:concurrentHeadCallIndex ` | ` admission:for-concurrent ` | ` 002-running.md `, ` 900-appendices.md#ForConcurrent ` | ` support ` | VIP-19: find the loop call of a RHS head environment after its hoisted is-binding declarations; introduces no additional syntax |
| ` parser/vibelang_fibers.go:VibeLangConcurrentCall ` | ` admission:for-concurrent ` | ` 002-running.md `, ` 900-appendices.md#ForConcurrent ` | ` support ` | VIP-19: recognize a source loop through generated head environments without treating ordinary source blocks as loops |
| ` parser/vibelang_match_cache.go:MatchPropertyCaches ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: retain per-evaluation property observations while preserving native TypeScript checking paths |
| ` parser/vibelang_match_cache.go:Parser.cachePatternRead ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: retain per-evaluation property observations while preserving native TypeScript checking paths |
| ` parser/vibelang_match_cache.go:patternUsesPropertyCache ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: retain per-evaluation property observations while preserving native TypeScript checking paths |
| ` parser/vibelang_match_cache.go:patternUsesCache ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: retain per-evaluation property observations while preserving native TypeScript checking paths |
| ` parser/vibelang_match_cache.go:MatchIsTest ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: retain per-evaluation property observations while preserving native TypeScript checking paths |
| ` vibelang/match_lower.go:lowering.visitCachedPatternRead ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: retain per-evaluation property observations while preserving native TypeScript checking paths |
| ` vibelang/match_lower.go:lowering.visitCachedSubject ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: strip synthetic subject source maps for cached and inline property reads |
| ` vibelang/match_lower.go:lowering.visitInlinePatternRead ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: emit direct or stack-local property observations for flat property-only matches (#692) |
| ` vibelang/match_lower.go:lowering.wrapInlineHas ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: stack-local observable-once property presence cache for repeated flat keys (#692) |
| ` vibelang/match_lower.go:lowering.wrapInlineGet ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: stack-local observable-once property value cache for repeated flat keys (#692) |
| ` vibelang/match_cache_inline.go:newMatchCachePlan ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: plan allocation-free inline property caches for flat property-only matches (#692) |
| ` vibelang/match_cache_inline.go:planInlineMatchCaches ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: identify non-escaping single-subject property-only match caches (#692) |
| ` vibelang/match_cache_inline.go:scanMatchCaches ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: scan file-level $matchCache bindings, references, and property observations (#692) |
| ` vibelang/match_cache_inline.go:cacheScan.inspectNode ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: collect $matchCache declarations, escapes, and property reads (#692) |
| ` vibelang/match_cache_inline.go:buildInlinePropertyCache ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: validate single-subject static-key property reads and count occurrences (#692) |
| ` vibelang/match_cache_inline.go:readWithinDirectBlock ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: ensure inline property reads sit directly within their cache block without loops or closures (#692) |
| ` vibelang/match_cache_inline.go:extractStaticPropertyRead ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: extract static string key and subject from cached property/in nodes (#692) |
| ` vibelang/match_cache_inline.go:staticStringKey ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: accept only static string literal property keys for inline match caches (#692) |
| ` vibelang/match_cache_inline.go:identifierMutatedIn ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: verify match subject temporary is never reassigned within its block (#692) |
| ` vibelang/match_cache_inline.go:isWriteTarget ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: detect assignment and update targets on an identifier (#692) |
| ` vibelang/match_cache_inline.go:matchCachePlan.withoutUnusedMatchCache ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: omit $matchCache runtime import when all file caches are inlined (#692) |
| ` vibelang/match_cache_inline.go:lowering.prepareInlineCacheLocals ` | ` admission:match ` | ` 004-match.md ` | ` support ` | VIP-7: allocate fresh stack-local scalar slots for repeated property keys (#692) |
| ` parser/vibelang_match.go:Parser.parseMatchValueExpression@pattern-member-line-break ` | ` admission:pattern-member-line-break ` | ` - ` | ` pending ` | VIP-7 pinned computed member patterns have no line restriction; splitting an incomplete access into an `is` test and array statement reports only semantic errors |
| ` parser/vibelang_fibers.go:Parser.vibelangValueArrow ` | ` admission:is ` | ` 004-match.md ` | ` support ` | VIP-7: capture head cells with native value readers rather than introducing an Effect program; adds no source syntax |
| ` parser/vibelang_fibers.go:Parser.parenthesesLeadToArrow ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17 recovery: reads an arrow operand after fork or a fork owner; introduces no syntax |
| ` parser/vibelang_fibers.go:Parser.skipParentheses ` | ` admission:fork ` | ` 900-appendices.md#ForkExpression ` | ` support ` | VIP-17 recovery: lookahead past balanced parentheses; introduces no syntax |
| ` parser/vibelang.go:Parser.isVibeLangFile@for-of-async-module ` | ` admission:for-of-async-module ` | ` - ` | ` pending ` | VIP-26 keeps native module syntax; the root `AwaitContext` hides `TS1106` for an ordinary `for (async of xs)` head |
| ` vibelang/error_constructor_lower.go:lowerFieldlessErrorConstructor ` | ` admission:error ` | ` 003-failures.md ` | ` recovery ` | VIP-13 rejects error inheritance; shared generated-constructor lowering preserves legacy payload handling for diagnostics and migration without admitting subclasses |
| ` parser/vibelang_effect.go:Parser.parseVibeLangEffectMember@optional-class-member ` | ` admission:effect-optional-class-member ` | ` 001-functions.md `, ` 002-running.md ` | ` admitted ` | VIP-1 and VIP-21 inherit native `async` class method positions; Appendix A omits the optional marker, tracked as a specification gap |
| ` vibelang/match_builtins.go:narrowConstructorExtraction ` | ` admission:match-builtins ` | ` 004-match.md ` | ` support ` | VIP-7 built-in extractor recognition follows native TypeScript tests |
| ` vibelang/producer_instance.go:lowering.nativeProducerCall ` | ` admission:producer ` | ` 900-appendices.md#Producer ` | ` support ` | VIP-21 emits the native project Stream callback and supplies its internal yield queue; no new syntax |
| ` parser/vibelang.go:Parser.vibelangSchemaProperties@schema-async-method ` | ` admission:schema-async-method ` | ` - ` | ` pending ` | VIP-15: a schema object-type alias reports only `EK2109` for an `async` method signature, covering native `TS1070` |
| ` parser/vibelang.go:Parser.vibelangSchemaProperties@schema-signature-parameter-modifier ` | ` admission:schema-signature-parameter-modifier ` | ` - ` | ` pending ` | VIP-15: a schema object-type alias reports only `EK2109` for a call signature, covering native parameter-modifier rejection |
| ` parser/vibelang.go:Parser.vibelangSchemaProperties@schema-static-method ` | ` admission:schema-static-method ` | ` - ` | ` pending ` | VIP-15: a `static` schema-alias method reports only `EK2109`, covering native `TS1070` |
| ` parser/vibelang.go:Parser.vibelangSchemaProperties@schema-effect-method ` | ` admission:schema-effect-method ` | ` - ` | ` pending ` | VIP-15: a schema object-type alias reports only `EK2109` for an `effect` method signature, covering the `EK0108` rejection of an `effect` type-literal member |
| ` parser/vibelang.go:Parser.vibelangSchemaProperties@schema-signature-reserved-binding ` | ` admission:schema-signature-reserved-binding ` | ` - ` | ` pending ` | VIP-15: a schema-alias signature reports only `EK2109` for a strict-mode reserved parameter binding, covering native `TS1212` |
| ` parser/vibelang_match_key_types.go:MatchKeyTypeSource ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 004-match.md ` | ` support ` | VIP-7 retains the original computed expression type for key captures |
| ` parser/vibelang_match_key_types.go:Parser.recordMatchKeyType ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 004-match.md ` | ` support ` | VIP-7 records computed expressions without introducing a runtime boundary |
| ` parser/vibelang_match_key_types.go:Parser.attachMatchKeyTypes ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 004-match.md ` | ` support ` | VIP-7 attaches key expression metadata to its source file |
| ` parser/vibelang_match_key_types.go:MatchKeyTypeHoisted ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 004-match.md ` | ` support ` | VIP-7 preserves exact key types across inline captures |
| ` parser/vibelang_effect_block_jumps.go:Parser.doEffectBlockJump ` | ` admission:effect-block ` | ` 900-appendices.md#EffectBlock `, ` 002-running.md ` | ` recovery ` | VIP-2 and detail 247: outward block jumps retain `EK0202` in definition-time expressions; admits no syntax |
| ` parser/vibelang_yield_activation.go:vibeLangYieldInsideProducer ` | ` admission:producer-yield-activation ` | ` 900-appendices.md#Producer `, ` 002-running.md ` | ` recovery ` | VIP-2/VIP-21: `yield` in a producer body lowers through transparent `do` callbacks; formal initialization and independent activations retain their source boundaries |
| ` parser/vibelang_do_parameters.go:VibeLangParameterForMovedDefault ` | ` admission:do ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | VIP-2: preserve the source parameter's contextual type when its default moves into the body; no additional syntax |
| ` parser/vibelang_errors.go:Parser.parseErrorDeclaration@declaration-decorators ` | ` admission:declaration-decorators ` | ` 900-appendices.md#DeclarationStart `, ` 003-failures.md ` | ` recovery ` | Appendix A DeclarationStart: `service`, `error`, `schema` and `data` follow TypeScript's `type`, which admits no DecoratorList; a decorator before one reports TypeScript's `TS1206`, as `@dec type T = 1` does, and the declaration parses without it |
| ` parser/vibelang.go:Parser.parseServiceDeclaration@declaration-decorators ` | ` admission:declaration-decorators ` | ` 900-appendices.md#DeclarationStart `, ` 005-services.md ` | ` recovery ` | Appendix A DeclarationStart: `service`, `error`, `schema` and `data` follow TypeScript's `type`, which admits no DecoratorList; a decorator before one reports TypeScript's `TS1206`, as `@dec type T = 1` does, and the declaration parses without it |
| ` parser/vibelang_declaration_decorators.go:Parser.vibelangDeclarationDecorators ` | ` admission:declaration-decorators ` | ` 900-appendices.md#DeclarationStart ` | ` recovery ` | Appendix A DeclarationStart: `service`, `error`, `schema` and `data` follow TypeScript's `type`, which admits no DecoratorList; a decorator before one reports TypeScript's `TS1206`, as `@dec type T = 1` does, and the declaration parses without it |
| ` parser/vibelang_do_parameters.go:VibeLangMovedDefaultsSourceBody ` | ` admission:do ` | ` 001-functions.md `, ` 002-running.md ` | ` support ` | Identify the original function body after moving defaults so native parameter/body declaration checks keep their source scope |
| ` parser/vibelang_effect_misplaced.go:Parser.parseVibeLangModifiers ` | ` admission:effect ` | ` 001-functions.md ` | ` recovery ` | VIP-1 modifier placement: read `effect` before another modifier, repeated, or on a declaration that takes none as TypeScript reads `async`, to report `TS1029`, `TS1030`, `TS1042`, `TS1071` or `TS1184`; diagnostic recovery, not language admission |
| ` parser/vibelang_effect_misplaced.go:Parser.takeMisplacedEffect ` | ` admission:effect ` | ` 001-functions.md ` | ` recovery ` | VIP-1 modifier placement: read `effect` before another modifier, repeated, or on a declaration that takes none as TypeScript reads `async`, to report `TS1029`, `TS1030`, `TS1042`, `TS1071` or `TS1184`; diagnostic recovery, not language admission |
| ` parser/vibelang_effect_misplaced.go:effectFollowsModifier ` | ` admission:effect ` | ` 001-functions.md ` | ` recovery ` | VIP-1 modifier placement: read `effect` before another modifier, repeated, or on a declaration that takes none as TypeScript reads `async`, to report `TS1029`, `TS1030`, `TS1042`, `TS1071` or `TS1184`; diagnostic recovery, not language admission |
| ` parser/vibelang_effect_misplaced.go:checkerRejectsModifier ` | ` admission:effect ` | ` 001-functions.md ` | ` recovery ` | VIP-1 modifier placement: read `effect` before another modifier, repeated, or on a declaration that takes none as TypeScript reads `async`, to report `TS1029`, `TS1030`, `TS1042`, `TS1071` or `TS1184`; diagnostic recovery, not language admission |
| ` parser/vibelang_effect_misplaced.go:Parser.isStartOfMisplacedEffect ` | ` admission:effect ` | ` 001-functions.md ` | ` recovery ` | VIP-1 modifier placement: read `effect` before another modifier, repeated, or on a declaration that takes none as TypeScript reads `async`, to report `TS1029`, `TS1030`, `TS1042`, `TS1071` or `TS1184`; diagnostic recovery, not language admission |
| ` parser/vibelang_effect_misplaced.go:Parser.scanStartOfMisplacedEffectDeclaration ` | ` admission:effect ` | ` 001-functions.md ` | ` recovery ` | VIP-1 modifier placement: read `effect` before another modifier, repeated, or on a declaration that takes none as TypeScript reads `async`, to report `TS1029`, `TS1030`, `TS1042`, `TS1071` or `TS1184`; diagnostic recovery, not language admission |
| ` parser/vibelang_effect_misplaced.go:Parser.scanStartOfMethodMember ` | ` admission:effect ` | ` 001-functions.md ` | ` recovery ` | VIP-1 modifier placement: read `effect` before another modifier, repeated, or on a declaration that takes none as TypeScript reads `async`, to report `TS1029`, `TS1030`, `TS1042`, `TS1071` or `TS1184`; diagnostic recovery, not language admission |
| ` parser/vibelang_effect_misplaced.go:Parser.scanStartOfRestrictedMemberHere ` | ` admission:effect ` | ` 001-functions.md ` | ` recovery ` | VIP-1 modifier placement: read `effect` before another modifier, repeated, or on a declaration that takes none as TypeScript reads `async`, to report `TS1029`, `TS1030`, `TS1042`, `TS1071` or `TS1184`; diagnostic recovery, not language admission |
| ` parser/vibelang_effect.go:Parser.scanStartOfRestrictedMember ` | ` admission:effect-restricted-members ` | ` 001-functions.md ` | ` recovery ` | VIP-1: getter, setter and constructor lookahead shared by the forbidden-prefix recovery for `EK0104`; admits no syntax |
| ` parser/vibelang_effect_misplaced.go:Parser.skipMisplacedEffectParameter ` | ` admission:effect ` | ` 001-functions.md ` | ` recovery ` | VIP-1 modifier placement: read `effect` before a parameter name as TypeScript reads `async`, to report `TS1090`; diagnostic recovery, not language admission |
| ` parser/vibelang_effect.go:Parser.parseVibeLangDeclaredEffectMember ` | ` admission:effect ` | ` 001-functions.md ` | ` recovery ` | VIP-1: retain a written class-member `declare` context while parsing an `effect` method so `EK0108` applies and native ambient recovery is preserved |
| ` parser/vibelang_match_members.go:advisoryCoverageArm ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 004-match.md ` | ` support ` | Literal-discriminant coverage metadata only; preserves executable pattern tests and existing finite-case proofs |
| ` parser/vibelang_match_members.go:presenceCoverageArm ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 004-match.md ` | ` support ` | VIP-7 coverage metadata for a nested object pattern that tests no value; no new syntax and no change to executable pattern tests |
| ` parser/vibelang_match.go:Parser.missingArmSeparator ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 004-match.md ` | ` recovery ` | VIP-7: EK0701 for an arm with no separator stands on the arm's last character, so its recovery statement prints as valid JavaScript |
| ` parser/vibelang_match.go:VibeLangMatchSeparatorRange ` | ` admission:match ` | ` 900-appendices.md#MatchExpression `, ` 004-match.md ` | ` recovery ` | VIP-7: where EK0701 is reported, the mistaken comma or the empty range after an arm with no separator |
| ` parser/vibelang_fiber_context.go:Parser.setVibeLangFiberContext@type-syntax ` | ` admission:fiber-type-name ` | ` 000-intro.md `, ` 900-appendices.md ` | ` support ` | Callable type-parameter lists use the enclosing context; TypeScript clears `Await` and `Yield` in type syntax |
| ` parser/vibelang.go:Parser.parseVibeLangDeclaration@ambient-custom-declaration ` | ` admission:ambient-custom-declaration ` | ` - ` | ` pending ` | Chapters 003 and 006 define static ambient-custom rejection, but Appendix A's `DeclareDeclaration` omits the explicit `declare error`, `declare schema` and `declare data` forms; the parser retains the native modifiers |
| ` parser/vibelang_match.go:Parser.parseMatchPrimaryPattern@pattern-name-object ` | ` admission:pattern-name-object ` | ` - ` | ` pending ` | VIP-7 pinned `MemberExpressionPattern` has a member or extractor call, never a member followed by `ObjectPattern`; the parser consumes the field list after a name and leaves a static error |
| ` parser/vibelang_match.go:Parser.parseMatchValueExpression@pattern-super-element ` | ` admission:pattern-super-element ` | ` - ` | ` pending ` | VIP-7 pinned `PatternMatchingMemberExpression` starts with `super . IdentifierName`, never bare `super`; the parser also consumes `super[key]` and leaves only ordinary checking errors |
| ` parser/vibelang_service_type.go:Parser.vibelangServiceConstructorFieldNames ` | ` admission:service ` | ` 900-appendices.md#Member ` | ` support ` | VIP-9: preserve `constructor` member signatures through class formatting |
| ` parser/vibelang_proofs.go:Parser.scanStartOfTheorem ` | ` admission:theorem ` | ` 900-appendices.md#TheoremDeclaration ` | ` support ` | VIP-43: theorem before identifier on the same line |
| ` parser/vibelang_proofs.go:Parser.parseTheoremDeclaration ` | ` admission:theorem ` | ` 900-appendices.md#TheoremDeclaration ` | ` admitted ` | VIP-43 theorem declaration |
| ` parser/vibelang_proofs.go:Parser.scanStartOfSpecFunction ` | ` admission:spec-function ` | ` 900-appendices.md#SpecFunctionDeclaration ` | ` support ` | VIP-43: spec before function, async function or effect function on the same line |
| ` parser/vibelang_proofs.go:Parser.parseSpecFunctionDeclaration ` | ` admission:spec-function ` | ` 900-appendices.md#SpecFunctionDeclaration ` | ` admitted ` | VIP-43 spec function; async, effect, generator and overload forms parse for EK4302 |
| ` parser/vibelang_proofs.go:Parser.joinModifiers ` | ` admission:spec-function ` | ` 900-appendices.md#SpecFunctionDeclaration ` | ` support ` | VIP-43: modifiers before and after spec form one list for EK4302 |
| ` parser/vibelang_proofs.go:Parser.isStartOfVibeLangProofBlock ` | ` admission:proof-block ` | ` 900-appendices.md#ProofBlock ` | ` support ` | VIP-43: proof before { on the same line where a statement can start |
| ` parser/vibelang_proofs.go:Parser.parseVibeLangProofBlock ` | ` admission:proof-block ` | ` 900-appendices.md#ProofBlock ` | ` admitted ` | VIP-43 proof block; placement is EK4304 |
| ` parser/vibelang_proofs.go:Parser.markProofStatements ` | ` admission:proof-block ` | ` 900-appendices.md#ProofBlock ` | ` support ` | VIP-43 proof statements: syntax decides, in a proof block and its if statements and blocks |
| ` parser/vibelang_proofs.go:Parser.isProofStatementCall ` | ` admission:proof-block ` | ` 900-appendices.md#ProofBlock ` | ` support ` | VIP-43 proof statements: an unparenthesized, unescaped identifier callee without type arguments or optional chaining |
| ` parser/vibelang_schema_service.go:IsSchemaServiceGroup ` | ` admission:schema-service ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 schema service RpcGroup companion check |
| ` parser/vibelang_schema_service.go:IsSchemaServiceTransportError ` | ` admission:schema-service ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 schema service RpcClientError recognition |
| ` parser/vibelang_schema_service.go:Parser.isStartOfVibeLangSchemaService ` | ` admission:schema-service ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 schema service lookahead |
| ` parser/vibelang_schema_service.go:Parser.parseSchemaServiceDeclaration ` | ` admission:schema-service ` | ` 900-appendices.md#ServiceDeclaration ` | ` admitted ` | VIP-57 schema service declaration and RpcGroup companion |
| ` parser/vibelang_schema_service.go:Parser.vibelangRpc ` | ` admission:schema-service ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 schema service Rpc.make synthesis |
| ` parser/vibelang_schema_service.go:Parser.vibelangRpcGroup ` | ` admission:schema-service ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 schema service RpcGroup.make class synthesis |
| ` parser/vibelang_schema_service.go:Parser.vibelangRpcSchema ` | ` admission:schema-service ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 schema service Rpc schema conversion |
| ` parser/vibelang_schema_service.go:Parser.vibelangServiceHead ` | ` admission:schema-service ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 schema service header span |
| ` parser/vibelang_schema_service.go:Parser.vibelangTypeCopy ` | ` admission:schema-service ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 schema service written type clone |
| ` parser/vibelang_schema_service.go:SchemaServiceDeclaresTransportError ` | ` admission:schema-service ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 schema service RpcClientError union check |
| ` parser/vibelang_schema_service.go:SchemaServiceGroupCall ` | ` admission:schema-service ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 schema service RpcGroup.make call extractor |
| ` parser/vibelang_schema_service.go:SchemaServiceParameter ` | ` admission:schema-service ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 schema service parameter eligibility check |
| ` parser/vibelang_schema_service.go:SchemaServiceRequirements ` | ` admission:schema-service ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 schema service return requirement slot reader |
| ` parser/vibelang_schema_service.go:SchemaServiceReturn ` | ` admission:schema-service ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 schema service Effect/Stream return slot reader |
| ` parser/vibelang_schema_service.go:vibelangRpcMemberName ` | ` admission:schema-service ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 schema service member name check |
| ` vibelang/worker_imports.go:checkWorkerImports ` | ` admission:worker-import ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 worker import static checks (EK5702, EK5703) |
| ` vibelang/worker_imports.go:hasWorkerImport ` | ` admission:worker-import ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 worker import presence check |
| ` vibelang/worker_imports.go:init ` | ` admission:worker-import ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 worker import hook registration |
| ` vibelang/worker_imports.go:isSchemaServiceIdentifier ` | ` admission:worker-import ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 schema service identifier recognition for worker exports |
| ` vibelang/worker_imports.go:isWorkerImport ` | ` admission:worker-import ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 with { type: "worker" } import attribute recognition |
| ` vibelang/worker_imports.go:lowering.visitWorkerImport ` | ` admission:worker-import ` | ` 900-appendices.md#ServiceDeclaration ` | ` admitted ` | VIP-57 worker import lowering to runtime.$worker |
| ` vibelang/worker_imports.go:servicePlan.planWorkerImport ` | ` admission:worker-import ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 worker import lowering plan |
| ` vibelang/worker_imports.go:workerBinding ` | ` admission:worker-import ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 worker import default binding check |
| ` vibelang/worker_imports.go:workerBindings ` | ` admission:worker-import ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 worker import binding cache |
| ` vibelang/worker_imports.go:workerHandleInterface ` | ` admission:worker-import ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 Experimental.Rpc.WorkerHandle lookup |
| ` vibelang/worker_imports.go:workerHandleType ` | ` admission:worker-import ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 worker import handle expression type hook |
| ` vibelang/worker_imports.go:workerModuleServices ` | ` admission:worker-import ` | ` 900-appendices.md#ServiceDeclaration ` | ` support ` | VIP-57 worker module default Layer service resolution |
| ` parser/vibelang.go:Parser.vibelangSchemaFieldProperties ` | ` admission:schema ` | ` 900-appendices.md#SchemaDeclaration ` | ` support ` | VIP-15 and VIP-74 shared schema field property mapping |
| ` parser/vibelang_schema_data.go:IsSchemaTaggedUnion ` | ` admission:schema-data ` | ` 900-appendices.md#SchemaDeclaration `, ` 900-appendices.md#DataDeclaration `, ` 006-data.md ` | ` support ` | VIP-74 recognizes Schema.TaggedUnion calls synthesized for schema data declarations |
| ` parser/vibelang_schema_data.go:Parser.isStartOfVibeLangSchemaData ` | ` admission:schema-data ` | ` 900-appendices.md#SchemaDeclaration `, ` 900-appendices.md#DataDeclaration `, ` 006-data.md ` | ` support ` | VIP-74 schema data introducer lookahead |
| ` parser/vibelang_schema_data.go:Parser.parseSchemaDataDeclaration ` | ` admission:schema-data ` | ` 900-appendices.md#SchemaDeclaration `, ` 900-appendices.md#DataDeclaration `, ` 006-data.md ` | ` admitted ` | VIP-74 schema data declaration lowering to Schema.TaggedUnion and companion type alias |
| ` parser/vibelang_schema_data.go:Parser.parseSchemaDataVariant ` | ` admission:schema-data ` | ` 900-appendices.md#SchemaDeclaration `, ` 900-appendices.md#DataDeclaration `, ` 006-data.md ` | ` support ` | VIP-74 schema data variant property parser |
| ` parser/vibelang_schema_data.go:Parser.parseSchemaDataVariantPayload ` | ` admission:schema-data ` | ` 900-appendices.md#SchemaDeclaration `, ` 900-appendices.md#DataDeclaration `, ` 006-data.md ` | ` support ` | VIP-74 schema data variant payload parser and parenthesized payload EK1606 recovery |
| ` parser/vibelang_schema_data.go:Parser.parseSchemaDataVariantSeparator ` | ` admission:schema-data ` | ` 900-appendices.md#SchemaDeclaration `, ` 900-appendices.md#DataDeclaration `, ` 006-data.md ` | ` support ` | VIP-74 schema data variant separator parser |
| ` parser/vibelang_schema_data.go:Parser.parseSchemaDataVariants ` | ` admission:schema-data ` | ` 900-appendices.md#SchemaDeclaration `, ` 900-appendices.md#DataDeclaration `, ` 006-data.md ` | ` support ` | VIP-74 schema data variant block parser |
| ` parser/vibelang_schema_data.go:Parser.skipInvalidSchemaDataVariant ` | ` admission:schema-data ` | ` 900-appendices.md#SchemaDeclaration `, ` 900-appendices.md#DataDeclaration `, ` 006-data.md ` | ` recovery ` | VIP-74 invalid variant name EK1606 recovery |
| ` parser/vibelang_schema_data.go:Parser.vibelangSchemaVariantFields ` | ` admission:schema-data ` | ` 900-appendices.md#SchemaDeclaration `, ` 900-appendices.md#DataDeclaration `, ` 006-data.md ` | ` support ` | VIP-74 schema data variant field-schema object builder |
| ` parser/vibelang_tagged_catch.go:IsVibeLangTaggedCatchHandler ` | ` admission:tagged-catch ` | ` 900-appendices.md#CatchExpression `, ` 900-appendices.md#CatchHandler `, ` 002-running.md ` | ` support ` | VIP-75 recognizes synthesized effect arrow handlers for catch { when ... } |
| ` parser/vibelang_tagged_catch.go:Parser.isStartOfVibeLangTaggedCatch ` | ` admission:tagged-catch ` | ` 900-appendices.md#CatchExpression `, ` 900-appendices.md#CatchHandler `, ` 002-running.md ` | ` support ` | VIP-75 tagged catch block lookahead |
| ` parser/vibelang_tagged_catch.go:Parser.parseTaggedCatchArm ` | ` admission:tagged-catch ` | ` 900-appendices.md#CatchExpression `, ` 900-appendices.md#CatchHandler `, ` 002-running.md ` | ` support ` | VIP-75 tagged catch arm parser with optional final semicolon |
| ` parser/vibelang_tagged_catch.go:Parser.parseTaggedCatchArms ` | ` admission:tagged-catch ` | ` 900-appendices.md#CatchExpression `, ` 900-appendices.md#CatchHandler `, ` 002-running.md ` | ` support ` | VIP-75 tagged catch arm list parser |
| ` parser/vibelang_tagged_catch.go:Parser.parseVibeLangTaggedCatch ` | ` admission:tagged-catch ` | ` 900-appendices.md#CatchExpression `, ` 900-appendices.md#CatchHandler `, ` 002-running.md ` | ` admitted ` | VIP-75 concise tagged catch { when ... } expression lowering to effect match handler with residual rethrow |
| ` parser/vibelang_tagged_catch.go:Parser.scanStartOfVibeLangTaggedCatch ` | ` admission:tagged-catch ` | ` 900-appendices.md#CatchExpression `, ` 900-appendices.md#CatchHandler `, ` 002-running.md ` | ` support ` | VIP-75 tagged catch lookahead distinguishing arm blocks from object literals |
| ` parser/vibelang_tagged_catch.go:Parser.taggedCatchStatements ` | ` admission:tagged-catch ` | ` 900-appendices.md#CatchExpression `, ` 900-appendices.md#CatchHandler `, ` 002-running.md ` | ` support ` | VIP-75 tagged catch match body lowering with implicit residual rethrow |
| ` parser/vibelang_tsrx.go:Parser.reportTsrxError ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.noteVibeLangTsrxImport ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.pushVibeLangTsrxParams ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.pushVibeLangKeepAliveCall ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:isKeepAliveCallee ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:tsrxFirstParamName ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.isStartOfVibeLangTsrx ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.isStartOfVibeLangTsrxCodeBlock ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.scanStartOfVibeLangTsrx ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.scanStartOfVibeLangTsrxCodeBlock ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.scanTsrxBuilderParensFollowedByBrace ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.parseVibeLangTsrxExpression ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.parseVibeLangTsrxFunctionBody ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.parseTsrxExplicitBuilder ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.parseTsrxCodeBlockExpr ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.parseTsrxCodeBlockStatements ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.finalizeTsrxCodeBlock ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.resolveTsrxBuilder ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.reparseForTsrxImport ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.hoistTsrxBuilderExpr ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.enterTsrxRegion ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.cloneTsrxBuilder ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.vibelangTsrxEventModifierName ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.tsrxIIFE ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.atVibeLangTsrxJsxStart ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.isDirectKeepAliveCallback ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.markVibeLangCounters ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.parseKeepAliveArgument ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.parseVibeLangCallArguments ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:Parser.rewindVibeLangCounters ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx.go:tsrxAngleDepth ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_directives.go:Parser.parseTsrxIfExpression ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_directives.go:Parser.parseTsrxForExpression ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_directives.go:Parser.parseTsrxForOptions ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_directives.go:Parser.lowerTsrxFor ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_directives.go:Parser.attachTsrxForKey ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_directives.go:tsrxChainHasMethod ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_directives.go:Parser.parseTsrxSwitchExpression ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_directives.go:Parser.parseTsrxSwitchClause ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_directives.go:Parser.parseTsrxTryExpression ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_directives.go:Parser.parseTsrxTemplateBlock ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_directives.go:Parser.finalizeTsrxTemplateBlock ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_directives.go:Parser.parseTsrxParenExpr ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_directives.go:Parser.isTsrxDirectiveKeyword ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_directives.go:Parser.parseVibeLangTsrxJsxChild ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_directives.go:findTsrxDirectiveInText ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_directives.go:isTsrxDirectiveAt ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.lowerVibeLangTsrxJsx ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.lowerTsrxFragment ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.lowerTsrxElement ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.lowerTsrxIntrinsicElement ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.lowerTsrxMemberPart ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.lowerTsrxComponentElement ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.lowerTsrxIntrinsicAttrs ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.lowerTsrxIntrinsicAttr ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.lowerTsrxNamespacedAttr ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.lowerTsrxEventAttr ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.tsrxEventModifierOptions ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.lowerTsrxPopoverAttr ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.lowerTsrxComponentAttrs ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.tsrxAttrValue ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.tsrxChildExpressions ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.applyTsrxScopeClasses ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:normalizeTsrxJsxText ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:isTsrxIntrinsicTag ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:isTsrxLowercaseMemberTag ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:tsrxTagNameText ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:tsrxAttrNameText ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.tsrxPropertyAccess ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:Parser.tsrxObjectProp ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_builder.go:isValidTsrxIdent ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_style.go:isTsrxRawTag ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_style.go:Parser.parseVibeLangTsrxRawElement ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_style.go:scanTsrxRawClose ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_style.go:Parser.lowerTsrxScriptElement ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_style.go:Parser.lowerTsrxStyleElement ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_style.go:Parser.lowerTsrxSelfClosingStyle ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_style.go:Parser.registerTsrxScopeClasses ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_style.go:Parser.extractTsrxStyleApply ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_style.go:Parser.buildTsrxStyleThemeMap ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_style.go:tsrxStyleHash ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_style.go:tsrxExtractClassSelectors ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_style.go:isTsrxSpace ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang_tsrx_style.go:isTsrxIdentPart ` | ` admission:tsrx-typed-jsx ` | ` - ` | ` pending ` | VIP-76 (accepted 2026-11-30; specification admission pending): TSRX typed JSX parser and @effect/ui builder lowering |
| ` parser/vibelang.go:Parser.vibelangSchemaBaseOf ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:IsSchemaRefinedPipe ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:Parser.parseVibeLangSchemaFieldTypeAnnotation ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:Parser.parseVibeLangSchemaTypeExpr ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:Parser.parseSchemaBrandPrefix ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:Parser.scanSchemaBrandPrefix ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:Parser.parseSchemaWhereSuffix ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:Parser.parseSchemaWhereConstraint ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:Parser.scanSignedNumericStart ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:Parser.parseSchemaRangeConstraint ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:Parser.parseSchemaRangeBound ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:Parser.applyVibeLangSchemaRefinement ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:Parser.lowerSchemaWhereChecks ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:Parser.lowerSchemaBetweenCheck ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:schemaBaseAllowsNumeric ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:schemaBaseAllowsString ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:isVibeLangIntType ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:Parser.reportSchemaBrandWhereError ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` vibelang/schema_brand_where.go:init ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement checker |
| ` vibelang/schema_brand_where.go:checkSchemaBrandWhere ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement checker |
| ` vibelang/schema_brand_where.go:checkSchemaFilterPurity ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement checker |
| ` vibelang/schema_brand_where.go:checkPureWhereFilter ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement checker |
| ` vibelang/schema_brand_where.go:isVibeLangThrowCall ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement checker |
| ` vibelang/schema_brand_where.go:checkSchemaMakeLiteral ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement checker |
| ` vibelang/schema_brand_where.go:resolveSchemaInitializer ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement checker |
| ` vibelang/schema_brand_where.go:validateSchemaConstraints ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement checker |
| ` vibelang/schema_brand_where.go:validateOneSchemaCheck ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement checker |
| ` vibelang/schema_brand_where.go:extractBetweenBounds ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement checker |
| ` vibelang/schema_brand_where.go:extractRegexPattern ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement checker |
| ` vibelang/schema_brand_where.go:isSchemaIntExpr ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement checker |
| ` vibelang/schema_brand_where.go:unwrapParen ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement checker |
| ` vibelang/schema_brand_where.go:staticNumericLiteral ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement checker |
| ` vibelang/schema_brand_where.go:staticStringLiteral ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement checker |
| ` parser/vibelang_schema_brand_where.go:Parser.parseSchemaLeadingDotBound ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): nominal brand and where refinement schema lowering |
| ` parser/vibelang_schema_brand_where.go:Parser.parseVibeLangTypeAliasType ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): diagnose misplaced brand/where on type aliases (EK7701) |
| ` parser/vibelang_schema_brand_where.go:Parser.parseVibeLangNonSchemaFieldTypeAnnotation ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): diagnose misplaced brand/where on non-schema fields (EK7701) |
| ` parser/vibelang_schema_brand_where.go:Parser.parseVibeLangClassFieldTypeAnnotation ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): diagnose misplaced brand/where on class fields (EK7701) |
| ` vibelang/schema_brand_where.go:filterImpureWhereDiagnostics ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): suppress secondary errors covered by EK7705 |
| ` vibelang/schema_brand_where.go:impureWhereFilterSpans ` | ` admission:schema-brand-where ` | ` - ` | ` pending ` | VIP-77 (accepted 2026-11-30; specification admission pending): find refined schema spans covering EK7705 |
| ` parser/vibelang_sql.go:Parser.isStartOfVibeLangSchemaDatabase ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.parseSchemaDatabaseDeclaration ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.parseSchemaDatabaseOptions ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.parseSchemaDatabaseBody ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.parseSchemaDatabaseTable ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.parseSchemaDatabaseRefExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.parseSchemaDatabaseConstraints ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.parseSqlKeyClause ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.parseSqlForeignKeyClause ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.parseSqlIdentifierParenList ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.buildSchemaDatabaseObject ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.buildSqlTablesObject ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.cloneSqlRefExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.buildSqlConstraintsObject ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.buildSqlMetaObject ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.buildSqlRunnerObject ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.buildSqlTagFn ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.buildSqlModeBody ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.vibelangSchemaDatabaseType ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.sqlProp ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.sqlStr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql.go:Parser.reportSchemaDatabaseError ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql_fragments.go:Parser.sqlIdent ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql_fragments.go:Parser.sqlAccess ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql_fragments.go:Parser.sqlArrow ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql_fragments.go:Parser.buildSqlTagTypeParameters ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql_fragments.go:Parser.buildSqlInFn ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql_fragments.go:Parser.buildSqlBoundParams ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql_fragments.go:Parser.sqlBinary ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql_fragments.go:Parser.sqlBooleanAsInteger ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` parser/vibelang_sql_fragments.go:Parser.sqlToken ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): schema database declaration parser and lowering |
| ` vibelang/sql_analyze.go:analyzeSqlQuery ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_analyze.go:sqlAnalyzer.addDiag ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_analyze.go:sqlAnalyzer.lookupTable ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_analyze.go:sqlAnalyzer.analyzeSelect ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_analyze.go:sqlAnalyzer.bindJoin ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_analyze.go:sqlAnalyzer.analyzeInsert ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_analyze.go:sqlAnalyzer.resolveInsertColumns ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_analyze.go:sqlAnalyzer.checkInsertValue ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_analyze.go:sqlAnalyzer.analyzeUpdate ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_analyze.go:sqlAnalyzer.analyzeDelete ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_analyze.go:sqlAnalyzer.resolveProjections ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_analyze.go:sqlAnalyzer.expandStar ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_analyze.go:sqlAnalyzer.defaultProjName ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_ast.go:isSqlIdentStart ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_ast.go:isSqlIdentCont ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_ast.go:lexSqlTemplate ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_ast.go:holeRangeAt ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_ast.go:nextChunkText ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_ast.go:holeFusedToIdent ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_ast.go:lexSqlChunk ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_ast.go:skipSqlLineComment ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_ast.go:skipSqlBlockComment ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_ast.go:lexSqlNumber ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_ast.go:lexSqlIdent ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_ast.go:lexSqlQuoted ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_ast.go:lexSqlSymbol ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:init ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:sqlStateOf ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:sqlExpressionType ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:checkSqlQueries ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:reportSqlDiagnostics ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:sqlDiagMessage ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:resolveSqlTemplateTarget ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:sqlTagModeFromName ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:extractSqlDbFromMetaOwner ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:extractSqlDbFromType ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:extractSqlDbFromMeta ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:stringLiteralOf ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:analyzeSqlTaggedTemplate ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:extractSqlTemplateParts ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:clampPos ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:rewriteSqlEffectReturnType ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:buildSqlRowType ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseInsert ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseValueTuples ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseOnConflict ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseUpdate ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseSetList ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseDelete ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseOrExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseAndExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseNotExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseComparisonExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseInExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseAdditiveExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseMultiplicativeExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseUnaryExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parsePostfixExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parsePrimaryExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseIdentOrCallExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseCallExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseCastExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:sqlParser.parseCaseExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_expr_parser.go:isSqlCmpOp ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:sqlAnalyzer.checkConditionExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:sqlAnalyzer.inferExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:sqlAnalyzer.inferUnaryExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:sqlAnalyzer.inferBinaryExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:sqlAnalyzer.inferCallExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:sqlAnalyzer.inferCoalesceExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:sqlAnalyzer.inferCaseExpr ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:sqlAnalyzer.resolveQualifiedCol ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:sqlAnalyzer.resolveUnqualifiedCol ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:sqlAnalyzer.tryResolveUnqualified ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:sqlAnalyzer.checkHoleType ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:sqlAnalyzer.sqlValueCompatible ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:sqlAnalyzer.sqlCastType ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:sqlAnalyzer.widenNullable ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:typeAllowsNull ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:stripNullType ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:findBoundTable ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:findTableColumn ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:tableAliasOf ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_infer.go:sqlColumnName ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:parseSqlTemplate ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.cur ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.peek ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.next ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.isKW ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.matchKW ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.matchPunct ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.matchOp ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.addDiag ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.parseQuery ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.parseCTEs ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.parseSelect ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.parseProjectionList ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.parseProjection ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.parseTableRef ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.parseJoins ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.parseJoinPrefix ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.parseGroupByList ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.parseOrderByList ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:sqlParser.parseIdentOrRejectHole ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_parser.go:isSqlClauseKeyword ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_check.go:rewriteSqlOptionType ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` parser/vibelang_api.go:Parser.scanStartOfVibeLangApi ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api.go:Parser.parseApiDeclaration ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api.go:Parser.parseApiBody ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api.go:Parser.parseApiBaseClause ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api.go:Parser.parseApiGroup ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api.go:Parser.parseApiEndpoint ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api.go:Parser.parseApiInputSpec ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api.go:Parser.assignApiInputSection ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api.go:Parser.parseApiArrow ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api.go:Parser.parseApiOutputSpec ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api.go:Parser.parseApiStatusAnnotation ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api.go:Parser.parseApiSchemaTypeExpr ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_lower.go:Parser.lowerApiExpression ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_lower.go:Parser.lowerApiGroup ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_lower.go:Parser.lowerApiEndpoint ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_lower.go:Parser.lowerApiEndpointOptions ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_lower.go:Parser.lowerApiAutoParams ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_lower.go:Parser.lowerApiSuccess ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_lower.go:Parser.lowerApiErrorEntry ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_lower.go:Parser.lowerApiWithStatus ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_lower.go:Parser.lowerApiSchemaExpr ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_lower.go:Parser.checkApiUnsupportedSchema ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_lower.go:Parser.vibelangApiMember ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_lower.go:Parser.vibelangApiCall ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_lower.go:Parser.vibelangApiMethodCall ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_lower.go:Parser.vibelangApiString ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_lower.go:Parser.vibelangApiProp ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_route.go:newApiGroupTracker ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_route.go:apiGroupTracker.recordEndpoint ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_route.go:apiMethodEndpointName ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_route.go:apiMethodForbidsBody ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_route.go:validateApiBasePath ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_route.go:parseApiRoutePath ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_route.go:isValidApiParamName ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_route.go:deriveApiEndpointName ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_route.go:writeApiCamelWords ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_route.go:extractApiInlinePathKeys ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_route.go:checkApiPathParamsMatch ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_route.go:validateApiStatusCode ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_api_route.go:Parser.reportApiError ` | ` admission:api-declaration ` | ` - ` | ` pending ` | VIP-78 (accepted 2026-11-30; specification admission pending): first-class api declaration parser and HttpApi lowering |
| ` parser/vibelang_defer.go:VibeLangDeferStatements ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers parser hook |
| ` parser/vibelang_defer.go:Parser.recordVibeLangDefer ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers parser hook |
| ` parser/vibelang_defer.go:Parser.attachVibeLangDefers ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers parser hook |
| ` parser/vibelang_defer.go:Parser.isStartOfVibeLangDefer ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers parser hook |
| ` parser/vibelang_defer.go:Parser.scanStartOfVibeLangDefer ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers parser hook |
| ` parser/vibelang_defer.go:Parser.scanDeferExpressionStart ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers parser hook |
| ` parser/vibelang_defer.go:Parser.scanDeferExitBlock ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers parser hook |
| ` parser/vibelang_defer.go:Parser.parseVibeLangDeferStatement ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers parser hook |
| ` parser/vibelang_defer.go:Parser.parseVibeLangDeferBlock ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers parser hook |
| ` parser/vibelang_defer.go:Parser.parseVibeLangDeferExitBlock ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers parser hook |
| ` parser/vibelang_defer.go:Parser.parseVibeLangDeferExpression ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers parser hook |
| ` vibelang/defer.go:init ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers checker and Effect.addFinalizer lowering |
| ` vibelang/defer.go:deferInfoOf ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers checker and Effect.addFinalizer lowering |
| ` vibelang/defer.go:isDeferBlock ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers checker and Effect.addFinalizer lowering |
| ` vibelang/defer.go:deferUserStatements ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers checker and Effect.addFinalizer lowering |
| ` vibelang/defer.go:isDeferExitMarker ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers checker and Effect.addFinalizer lowering |
| ` vibelang/defer.go:deferExitType ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers checker and Effect.addFinalizer lowering |
| ` vibelang/defer.go:analyzer.deferBodyFlow ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers checker and Effect.addFinalizer lowering |
| ` vibelang/defer.go:analyzer.deferFlow ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers checker and Effect.addFinalizer lowering |
| ` vibelang/defer.go:checkDeferStatements ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers checker and Effect.addFinalizer lowering |
| ` vibelang/defer.go:checkOneDeferStatement ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers checker and Effect.addFinalizer lowering |
| ` vibelang/defer.go:checkDeferEscapingControl ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers checker and Effect.addFinalizer lowering |
| ` vibelang/defer.go:deferStmtsContainYield ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers checker and Effect.addFinalizer lowering |
| ` vibelang/defer.go:lowering.visitDeferBlock ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers checker and Effect.addFinalizer lowering |
| ` vibelang/defer.go:lowering.deferFinalizerEffect ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers checker and Effect.addFinalizer lowering |
| ` vibelang/defer.go:lowering.visitMaskOrDeferBlock ` | ` admission:defer-finalizers ` | ` - ` | ` pending ` | VIP-79 (accepted 2026-11-30; specification admission pending): defer scoped finalizers checker and Effect.addFinalizer lowering |
| ` vibelang/sql_check.go:sqlModeResultType ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_decode.go:isSqlColumnOfKind ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_decode.go:lowering.sqlDecodeCall ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_decode.go:lowering.visitSqlDecodedTag ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_decode.go:planSqlDecodes ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` vibelang/sql_decode.go:sqlDecodeOf ` | ` admission:typesafe-sql ` | ` - ` | ` pending ` | VIP-80 (accepted 2026-11-30; specification admission pending): compile-time SQL parser, analyzer, and checker |
| ` parser/vibelang_ffi.go:Parser.scanStartOfVibeLangForeign ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi.go:Parser.isStartOfVibeLangForeign ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi.go:Parser.extractVibeLangReprCDecorator ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi.go:isVibeReprCDecorator ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi.go:Parser.parseVibeLangReprCSchemaDeclaration ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi.go:Parser.parseVibeFfiSchemaBody ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi.go:Parser.parseVibeFfiSchemaFields ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_target.go:VibeFfiMaxScalarAlign ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_target.go:vibeFfiFieldSizeAlign ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_target.go:vibeFfiLayoutFields ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi.go:Parser.buildVibeFfiSchemaConstExpr ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi.go:Parser.buildVibeFfiSchemaTypeAlias ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi.go:Parser.parseVibeLangForeignDeclaration ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi.go:hasVibeExportModifier ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi.go:Parser.parseVibeForeignEntry ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi.go:Parser.parseVibeForeignParams ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi.go:Parser.buildVibeForeignFuncDecl ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi.go:Parser.buildVibeForeignEffectReturn ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:Parser.reportVibeFfiError ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:vibeFfiAlignUp ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:vibeFfiScalarSizeAlign ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:Parser.parseVibeFfiType ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:Parser.parseVibeFfiPtrOrSlice ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:Parser.parseVibeFfiTypeArgText ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:vibeFfiValidSliceElement ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:Parser.parseVibeFfiNominalType ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:Parser.classifyVibeFfiTypeRef ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:Parser.lowerVibeFfiTypeNode ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:Parser.lowerVibeFfiScalarType ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:Parser.lowerVibeFfiSliceType ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:Parser.lowerVibeFfiPtrType ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:Parser.vibeFfiMutBrandType ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:Parser.vibeFfiNumericLit ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:Parser.vibeFfiIsSimpleNominal ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:Parser.classifyVibeFfiSimpleName ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi.go:Parser.parseVibeForeignValueType ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_lower.go:vibeFfiSpec ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_lower.go:Parser.vibeFfiString ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_lower.go:Parser.vibeFfiRuntimeType ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_lower.go:isVibeForeignErrorClass ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_lower.go:Parser.buildVibeForeignBinding ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_lower.go:Parser.buildVibeFfiReprCCall ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:Parser.lowerVibeFfiFieldTypeNode ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_ffi_types.go:vibeFfiSliceArray ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` vibelang/ffi_emit.go:ffiCacheDir ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` vibelang/ffi_emit.go:ffiEmitDiagnostics ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` vibelang/ffi_emit.go:ffiEmitState ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` vibelang/ffi_emit.go:ffiImportSource ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` vibelang/ffi_emit.go:ffiURLPath ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` vibelang/ffi_emit.go:hasFfiImport ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` vibelang/ffi_emit.go:init ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` vibelang/ffi_emit.go:lowering.ffiLibrary ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` vibelang/ffi_emit.go:lowering.ffiLibraryReference ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` vibelang/ffi_emit.go:lowering.ffiSourceBinding ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` vibelang/ffi_emit.go:lowering.visitFfiImport ` | ` admission:native-ffi ` | ` - ` | ` pending ` | VIP-81 (accepted 2026-11-30; specification admission pending): native FFI foreign blocks and @repr("C") schema parser and lowering |
| ` parser/vibelang_brand.go:BrandCallKind ` | ` admission:brand-declarations ` | ` - ` | ` pending ` | VIP-83 (accepted 2026-12-03; specification admission pending): brand declarations, is narrowing, and global brands |
| ` parser/vibelang_brand.go:IsBrandCall ` | ` admission:brand-declarations ` | ` - ` | ` pending ` | VIP-83 (accepted 2026-12-03; specification admission pending): brand declarations, is narrowing, and global brands |
| ` parser/vibelang_brand.go:IsBrandDeclaration ` | ` admission:brand-declarations ` | ` - ` | ` pending ` | VIP-83 (accepted 2026-12-03; specification admission pending): brand declarations, is narrowing, and global brands |
| ` parser/vibelang_brand.go:IsGlobalBrandDeclaration ` | ` admission:brand-declarations ` | ` - ` | ` pending ` | VIP-83 (accepted 2026-12-03; specification admission pending): brand declarations, is narrowing, and global brands |
| ` parser/vibelang_brand.go:Parser.parseBrandDeclaration ` | ` admission:brand-declarations ` | ` - ` | ` pending ` | VIP-83 (accepted 2026-12-03; specification admission pending): brand declarations, is narrowing, and global brands |
| ` parser/vibelang_brand.go:Parser.scanStartOfGlobalBrand ` | ` admission:brand-declarations ` | ` - ` | ` pending ` | VIP-83 (accepted 2026-12-03; specification admission pending): brand declarations, is narrowing, and global brands |
| ` parser/vibelang_brand.go:Parser.vibelangBrandInputType ` | ` admission:brand-declarations ` | ` - ` | ` pending ` | VIP-83 (accepted 2026-12-03; specification admission pending): brand declarations, is narrowing, and global brands |
| ` parser/vibelang_brand.go:findWordInHead ` | ` admission:brand-declarations ` | ` - ` | ` pending ` | VIP-83 (accepted 2026-12-03; specification admission pending): brand declarations, is narrowing, and global brands |
| ` parser/vibelang_brand.go:isIdentByte ` | ` admission:brand-declarations ` | ` - ` | ` pending ` | VIP-83 (accepted 2026-12-03; specification admission pending): brand declarations, is narrowing, and global brands |

</details>

<!-- grammar-admission:end -->

## Appendix B. Diagnostics

The old `EK0708` is retired and will never be reassigned: VIP-7 reports incomplete literal-discriminated matches as error `EK4701`.

The old `EK1001` is retired and will never be reassigned: VIP-26 makes module-level calls ordinary JavaScript that may construct cold Effects; explicit `try` and `catch` outside Effect code retain `EK0501` and `EK0504` in every compiler host.

The old `EK4704` is retired and will never be reassigned: VIP-7 admits computed property-key expressions under the pinned pattern grammar.

The old `EK4707` is retired and will never be reassigned: data-variant class patterns use `EK0702` under VIP-7.

The old `EK2118` is retired and will never be reassigned: VIP-13 rejects an error declaration's inheritance clause with `EK2117` before any generated subclass constructor is checked.

The old `EK4503` is retired and will never be reassigned: native TypeScript property diagnostics replace the denied service shorthand (VIP-10).

The old `EK4843` is retired and will never be reassigned: it was the entry-point warning. Under VIP-26 an exported lexical `main` keeps its ordinary binding, with no entry warning or declaration-changing manual change.

The old `EK4408` is retired and will never be reassigned: VIP-40 owns `EK4001`–`EK4009`, and a duplicate module or a module/value collision is the error `EK4005`.

The old `EK4407` is retired and will never be reassigned: module-name resolution now follows VIP-40.

The old `EK4403` is retired and will never be reassigned: VIP-33 reports host clock and randomness reads as `EK4402` by resolved host origin.

The old `EK4405` is retired and will never be reassigned: hatches are retired, and VIP-6 permits lexical wrapper captures.

The old `EK9210` is retired and will never be reassigned: the first-release continuation retirement reports `EK3501` before provider or operation-contract analysis; VIP-35 remains open.

The old `EK0511` is retired and will never be reassigned: VIP-4 makes a `throw` in a plain `catch` handler the error `EK0401`.

Every diagnostic has an `EK` code and a message that says how to fix it (VIP-34). VibeLang's own rules take one hundred-block per VIP, `EK` then the two-digit VIP number then two digits, so VIP-19's rules are `EK19xx` (VIP-34, amended). Imported lint rules use the growing `EK38` decimal suffix below (VIP-34, amended). A code assigned before that scheme is kept where its rule is unchanged, or only widened or downgraded: `EK0801`, `EK1010`, `EK2109`, `EK2111`, `EK2117`, `EK2126`, `EK3001` to `EK3005`, `EK4402`, `EK4609`, `EK4610`, `EK4701` and `EK4802`. Codes are unique across the table, so a kept code may sit inside another VIP's block. Each rule's chapter links to its definition. A row whose rule starts "warning" or "lint warning" is a warning; a row starting "suggestion" is an editor suggestion; an interim row starting "off by default" is a disabled warning. Other VibeLang rows are errors; the imported table gives each lint rule’s explicit default. Under VIP-30 as amended, `vibe.severities` accepts configurable VibeLang warnings and assigned imported lint codes. It rejects every interim code in the [transitional table](#transitional-compiler-diagnostics): `{ "EK0801": "off" }` is valid, `{ "EK4701": "off" }` is `EK3006`. Reused numbers: `EK2001` to `EK2005`, `EK2102` to `EK2104`, `EK3006`, `EK3007` and `EK3201` previously named different rules in the [old language’s diagnostic table](https://github.com/smithersai/vibelang/blob/main/docs/design/history/src/428-part4-ch28-tooling.md); in this table they mean only the rows below. The old `EK3008` is retired and will never be reassigned: its static service-key rule uses `EK0901`. VibeLang's own syntax errors have codes too, each in its VIP's block (`EK0509`, `EK1906`, `EK2005`, …). TypeScript's own diagnostics keep their `TS` codes. Diagnostic ownership follows the source rule, not the parser helper: new VibeLang productions, placement rules, adopted proposal early errors and explicit reconciliations use their owning VIP's `EK` code. Imported proposal syntax is not ordinary native TypeScript syntax. Independent errors in native embedded expressions and types keep their native diagnostics. Each Effect language-service rule that VIP-38 imports (`effecttsgo/*`) gets one stable `EK38xx` code, listed in a table generated from the pinned effect-tsgo version; the CLI prints the code and the rule name (`EK3801 floatingEffect: …`), a VIP-32 bump regenerates the table, and a code never changes once assigned. Every `EK38xx` code is a lint code that `vibe.severities` may set to any value, `"off"` included (VIP-38, amended). The [Imported lint codes](#imported-lint-codes) table below is generated from that pin.

The rows below that cite VIP-55 belong to the experimental durable declarations of the open proposal [VIP-55](../vips/0055-durable-tasks-workflows.md); they are not part of the language.

The old `EK2101` is retired and will never be reassigned: it rejected a bodyless declaration whose return type was not an Effect, a restriction VIP-9 removed. The old `EK0511` is retired too: VIP-4 makes a `throw` in a plain `catch` handler the error `EK0401`. The old module-declaration codes are retired by [VIP-40](../vips/0040-module-declarations.md#diagnostics); its current rules use `EK4001`–`EK4009`.

Accepted [VIP-43](../vips/0043-theorems.md) numbers the rules in [Appendix F](#details) 4301 to 4319 in its block. The compiler registers `EK4302` to `EK4319`, which have rows below. Interim `EK4301` keeps its number until a coordinated renumber moves it out of the block, and the compiler registers rule 4301 only after that move; until then it reports rule 4301 as `EK4302`.

The additional retained compiler and migration assignments are `EK1011`, `EK2112`, `EK2113`, `EK2120`, `EK2121`, `EK9001`, `EK9002`, `EK9003` and `EK9004`. Their definitions and existing VIP authorities are listed in the table below.

The TypeScript-form lint warnings also retain their existing `EK4830`–`EK4837`, `EK4839`, `EK4841` and `EK4842` assignments. Their triggers and safe repairs are in [TypeScript spellings with VibeLang forms](007-tooling.md#typescript-spellings-with-vibelang-forms). They are configurable warnings, separate from the imported Effect rules and their `EK38xx` codes. Transitional, migration and removal codes keep the assignments their sources give them, outside their VIPs' blocks, until a coordinated renumber: `EK1023` ([rejected trailing blocks](../vips/0011-trailing-blocks-denied.md#amendments)), `EK4607` ([retired `select`](000-intro.md#retired-continuation-forms)) and `EK4853` to `EK4857` (VIP-3 and VIP-9, amended). Obsolete owned-fiber, Option extension-method and magic-entry rules have no rows here.

| Code | Rule | VIP | Chapter |
| --- | --- | --- | --- |
| `EK0101` | `effect f() { }` or `async f() { }` outside a class or object literal Replay [example: main.vibe:3:8](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/cov-ch900a-ek0101.fail/main.vibe). | 1 | [Functions](001-functions.md#effect-functions) |
| `EK0102` | `await`, `for await` or `await using` in effect code, or `await` in directly evaluated formal-parameter initialization of an Effect function, arrow, method or producer | 1, 5 | [Functions](001-functions.md#static-rules) |
| `EK0103` | `await` on an Effect in an `async` function or at the module top level | 1, 5 | [Functions](001-functions.md#static-rules) |
| `EK0104` | `effect` on a getter, setter or constructor | 1 | [Functions](001-functions.md#static-rules) |
| `EK0105` | `effect` and `async` on one function or block | 1 | [Functions](001-functions.md#static-rules) |
| `EK0106` | an `effect` function whose written return type is a union containing an `Effect.Effect` member, a type predicate, or `infer _` (bare non-Effect `T` is shorthand for `T!!`, VIP-1 2026-11-28) | 1 | [Functions](001-functions.md#static-rules) |
| `EK0107` | `eval`, `Function`, `arguments`, `var` or `with` in a `.vibe` file; `globalThis` other than as the object of a statically named member; `.constructor` of a function; a `data:` or `blob:` import specifier; `var` in a pattern binding; a `do` early error uses `EK0201` or `EK0203` instead for the same declaration | 1, 4, 33 | [Functions](001-functions.md#direct-eval) |
| `EK0108` | a recognized `effect` modifier on an `abstract` declaration, in an ambient `declare` context, or on an `interface` or type literal member | 1 | [Functions](001-functions.md#static-rules) |
| `EK0109` | a recognized `effect` arrow head that breaks its required form: a typed or generic bare parameter; parenthesize the parameters | 1 | [Functions](001-functions.md#static-rules) |
| `EK0201` | a `do` block whose last statement violates TC39's `EndsInIterationOrBareIfOrDeclaration` early error; replaces `EK0107` for the same `var`, and reports alongside `EK0203` when both apply | 2 | [Running Effects](002-running.md#do-expressions) |
| `EK0202` | a `break` or `continue` whose target is outside the block of an `effect { … }` expression Replay [example: main.vibe:4:72](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/cov2-002a-block-outward-jump.fail/main.vibe). | 2 | [Running Effects](002-running.md#effect-blocks) |
| `EK0203` | `var` in a `do` expression in a parameter list; replaces `EK0107` for the same declaration, and reports alongside `EK0201` when both apply | 2 | [Running Effects](002-running.md#do-expressions) |
| `EK0205` | a `break` or `continue` in a loop head's `do` that leaves it unlabeled or targets that loop | 2 | [Running Effects](002-running.md#do-expressions) |
| `EK0301` | `!` beside a union, an intersection, a conditional type, or a function or constructor type in a slot, without parentheses: `A \| B!E`, `() => A!E \| B`, `A!() => B` (write `A!(() => B)`) Replay [example: main.vibe:3:10](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/cov-ch900a-ek0301.fail/main.vibe). | 3 | [Functions](001-functions.md#the-aer-type-shorthand) |
| `EK0302` | `A!!B!C`: write `(A!!B)!C` or `A!(B!C)` | 3 | [Appendix A](#notes-on-the-productions) |
| `EK0401` | a `throw`, or a call known to throw outside the `try` block of a `try`/`catch` statement, in synchronous `.vibe` code outside effect code; any thrown type other than `never` in a plain function whose return type is wholly effectful, or in an effectful function's parameter list | 4, 5, 7 | [Failures](003-failures.md#plain-code-never-throws) |
| `EK0402` | a function that may throw where a function type doesn't admit its thrown type | 4, 39 | [Failures](003-failures.md#assignability) |
| `EK0403` | an unwrapped call, `new` expression, tagged template or class evaluation that may throw, in effect code; write an explicit `Effect.try` bridge ([Failures](003-failures.md#plain-code-never-throws)) | 4 | [Failures](003-failures.md#calls-in-effect-code) |
| `EK0404` | an unwrapped Promise-producing call (runtime `import()` included), `new` expression, tagged template or `async match` in effect code | 4, 5 | [Failures](003-failures.md#calls-in-effect-code) |
| `EK0406` | a `@throws` or `@rethrows` tag in `.vibe` or `.vibex` source outside a `module` body, including on a service member or function-type signature; remove the tag | 4, 27 | [Failures](003-failures.md#thrown-types) |
| `EK0407` | the retired resolved `trusted(f, [])` wrapper; use a reviewed `.ts` helper with `@throws {never}` before rejection | 4 | [Migration](007-tooling.md#empty-legacy-trust-wrappers) |
| `EK0501` | `try` outside effect code, the top level included; the same rule applies to `try.all`, `try.race`, `try.any` or `try.allSettled` | 5, 18, 9 | [Running Effects](002-running.md#try) |
| `EK0502` | `try` on a value that is not an Effect (except idempotent `try (e catch h)` when the `catch` result is not a concrete Effect, VIP-5 2026-11-28) | 5 | [Running Effects](002-running.md#try) |
| `EK0503` | a `try` statement in effect code | 5 | [Running Effects](002-running.md#try) |
| `EK0504` | `catch` outside effect code | 5 | [Running Effects](002-running.md#catch) |
| `EK0505` | a compound `try` head (`try a + b catch h`, `-try a catch h`), `try.all` (or another concurrent `try.*` operation), `fork`, or `join` reachable from a `catch` head through unary and binary operator nodes only (direct unparenthesized `try e catch h` is idempotent, VIP-5 2026-11-28) | 5, 17 | [Running Effects](002-running.md#catch) |
| `EK0506` | `e catch h` where `e` is not an Effect | 5, 17 | [Running Effects](002-running.md#catch) |
| `EK0507` | a plain handler whose result is a Promise or thenable | 5 | [Running Effects](002-running.md#catch) |
| `EK0508` | lint warning: a plain handler whose result is an Effect; use `catch effect` | 5, 38 | [Running Effects](002-running.md#catch) |
| `EK0509` | a `catch` handler that is not a plain or `effect` arrow or function expression: `a catch b`, `a catch effect { }`, `a catch async (e) => b`, `a catch function* (e) { }`; a parameter list followed directly by a block, as in `try x catch (e) { }`, gets `EK0509` without adding `EK0505` for the same malformed handler Replay [example: main.vibe:9:64](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/catch-value-source-diagnostics.fail/main.vibe). | 5 | [Running Effects](002-running.md#catch) |
| `EK0510` | an unparenthesized `try`, `try.all`, `try.race`, `try.any`, `try.allSettled`, `fork`, `fork.in(s)`, `fork.scoped`, `fork.detached` or `join` expression on the left of `**`, as ECMAScript rejects `await a ** b`; parenthesize it: `(try a) ** b` Replay [example: main.vibe:7:42](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/execution-power.fail/main.vibe). | 5, 17, 18 | [Running Effects](002-running.md#static-rules) |
| `EK0512` | `catch` mixed with `??`, `\|\|` or `&&` without parentheses (parenthesize the mixed operands), or a member access or call after any closed handler (a parenthesized handler, a function-expression handler or a block-bodied arrow handler); parenthesize the whole catch expression | 5 | [Running Effects](002-running.md#catch) |
| `EK0701` | a missing `;` after a `match` arm, the last one included Replay [example: main.vibe:5:26](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/data-declarations-match-separator.fail/main.vibe). | 7 | [Pattern matching](004-match.md#syntax-and-meaning) |
| `EK0702` | a class pattern that [Class patterns](004-match.md#class-patterns) rejects: it names a `data` declaration or variant, a `schema` or a directly built `Context.Reference`, or its callee has no usable signature or return type (a `service` is `EK3004`) | 7 | [Pattern matching](004-match.md#class-patterns) |
| `EK0703` | lint warning: an extractor whose argument count can never match its pattern's list, `when NotFound():` Replay [example: main.vibe:9:57](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/match-extractor-arity/main.vibe). | 7, 38 | [Pattern matching](004-match.md#class-patterns) |
| `EK0704` | an extractor `when C(…)`, `C()` included, on an ordinary class without its own `Symbol.customMatcher` (an inherited one does not count); write `when C:` or `when C and { x: let x }:` (VIP-7, amended) Replay [example: main.vibe:4:60](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/cov-ch900a-ek0704.fail/main.vibe). | 7 | [Pattern matching](004-match.md#class-patterns) |
| `EK0705` | an `is` lexical binding in an unbraced statement body (matching `TS1156`; add braces), or one that would need formal-parameter or catch-parameter initialization as its home; use an explicit local block preserving the intended result and call phase; also a binding in an `enum` member initializer, which has no lexical home | 7 | [Pattern matching](004-match.md#is-bindings-in-parameter-initialization) |
| `EK0706` | a `return`, `break` or `continue` that leaves an `async match`; a nested function keeps its own `return` | 7 | [Pattern matching](004-match.md#async-match-jumps) |
| `EK0707` | invalid `match`/`is` grammar or a pattern-specific early error without a more specific assigned diagnostic; includes an interpolated primitive template pattern | 7 | [Pattern matching](004-match.md#syntax-and-meaning) |
| `EK0801` | warning: `using` in effect code; use `acquireDisposable` inside `scoped` | 34 | [Runtime](008-runtime.md) |
| `EK0901` | a `static key` without `readonly`, or whose initializer is not a string literal | 9 | [Services](005-services.md#static-rules) |
| `EK0902` | a service member that is not a `PropertySignature`, `MethodSignature`, `KeyMember` or `DefaultMember` | 9 | [Services](005-services.md#static-rules) |
| `EK0903` | a service with no derived key and no `static readonly key` | 9 | [Services](005-services.md#static-rules) |
| `EK0904` | an `extends` or `implements` clause on a service: `service S extends Base { }` Replay [example: main.vibe:8:25](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/ek0904-service-heritage.fail/main.vibe). | 9 | [Services](005-services.md#static-rules) |
| `EK0905` | `export default service S { }`; write `export { S as default }` Replay [example: commented.vibe:1:34](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/service-default-export.fail/commented.vibe). | 9 | [Services](005-services.md#static-rules) |
| `EK0906` | a recognized service declaration missing its required body | 9 | [Services](005-services.md#static-rules) |
| `EK0907` | a custom `service` declaration in a native ambient source context, explicit or inherited; includes `declare service`, ahead of the same missing-body recovery | 9 | [Services](005-services.md#static-rules) |
| `EK0908` | two `service` members with no separator between them, such as `a: number b: string` on one line; write `;` or a line break between them (insert `;`) Replay [example: main.vibe:4:74](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/cov2-900b-cite-service-member-separator.fail/main.vibe). | 9 | [Services](005-services.md#static-rules) |
| `EK0909` | retired `service class Name { … }`; remove `class` while preserving the service key and contract. Example: `service class Users { get(): string }` Replay [example: main.vibe:2:1](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/retired-service-class.fail/main.vibe). | 9 | [Services](005-services.md#syntax) |
| `EK1010` | a forbidden punctuator follows a throw expression; parenthesize the operand or the whole throw | 41 | [Failures](003-failures.md#throw-expressions) |
| `EK1101` | a trailing block: a `{` on the same line after a name, a property access or a call, `f(x) { … }` or `f { … }`, outside a heritage clause and a `provide` block's providers, where no TypeScript or VibeLang production admits the `{` (so `effect { … }`, `match (x) { … }`, `namespace A.B { … }` and declaration heads such as `service S { … }` are not trailing blocks); write pass the block as the call's last argument, `f(x, effect { … })` where it ran as a program, `f(x, effect () => { … })` where it ran as an Effect function, `f(x, () => { … })` otherwise Replay [example: main.vibe:9:45](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/trailing-block-denied.fail/main.vibe). | 11 | [Configuration and tooling](007-tooling.md#compiler-and-tooling-requirements) |
| `EK1201` | `provide` outside effect code | 12 | [Services](005-services.md#provide-blocks) |
| `EK1202` | a line break immediately before or after a top-level provider-separating `,` | 12 | [Services](005-services.md#provide-blocks) |
| `EK1301` | a constructor in an `error` or `schema error` body | 13 | [Failures](003-failures.md#error-declarations) |
| `EK1302` | a user-written `static` member or setter in an `error` or `schema error` body | 13 | [Failures](003-failures.md#error-declarations) |
| `EK1303` | type parameters on an `error` or `schema error` declaration | 13 | [Failures](003-failures.md#error-declarations) |
| `EK1304` | any other `RejectedElement` in an `error` or `schema error` body; an `implements` clause | 13 | [Failures](003-failures.md#error-declarations) |
| `EK1305` | `export default error E` or `export default schema error E`; write `export { E as default }` Replay [example: bodyless.vibe:1:16](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/error-default-export.fail/bodyless.vibe). | 13 | [Failures](003-failures.md#error-declarations) |
| `EK1306` | two `error` or `schema error` body members with no separator between them; write `;` or a line break between them (insert `;`) Replay [example: main.vibe:4:21](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/missing-body-separator.fail/main.vibe). | 13 | [Appendix A](#separator) |
| `EK1307` | a recognized custom `error` or `schema error` declaration in an ambient source context, whether its own `declare` or an enclosing ambient namespace, module, global region or declaration file; write a native ambient class, or move the declaration to runtime code | 13 | [Failures](003-failures.md#error-declarations) |
| `EK1401` | a namespace name that two subpaths export, or a subpath and the root | 14, 62 | [Services](005-services.md#the-platform-standard-library) |
| `EK1402` | retirement-target error, after the migration gate in chapter 007: retired Effect data receiver-method extension, such as `Option.some(1).map(f)`; use `Option.map(Option.some(1), f)` | 14 | [Migration](007-tooling.md#legacy-data-receiver-methods) |
| `EK1501` | `export default schema S …`; write `export { S as default }` Replay [example: main.vibe:2:16](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/cov-ch900a-ek1501.fail/main.vibe). | 15 | [Data](006-data.md#schema-declarations) |
| `EK1502` | type parameters on a `schema` declaration; use an ordinary generic TypeScript factory | 15 | [Data](006-data.md#schema-declarations) |
| `EK1503` | a recognized ordinary schema declaration missing its required body or admitted alias form | 15 | [Data](006-data.md#schema-declarations) |
| `EK1504` | two `schema` fields with no separator between them; write `;` or a line break between them (insert `;`) | 15 | [Data](006-data.md#schema-declarations) |
| `EK1505` | a member of a `schema` body that is not a `Field` | 15 | [Data](006-data.md#schema-declarations) |
| `EK1506` | a `schema` declaration in an ambient source context, explicit or inherited | 15 | [Data](006-data.md#schema-declarations) |
| `EK1601` | a `data` variant field named `_tag` | 16 | [Data](006-data.md#data-declarations) |
| `EK1603` | `export default data D { … }`; write `export { D as default }` Replay [example: main.vibe:2:16](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/cov-ch900a-ek1603.fail/main.vibe). | 16 | [Data](006-data.md#data-declarations) |
| `EK1602` | a `data` variant named `$is` or `$match`; rename it and its resolved references | 16, 28 | [Data](006-data.md#data-declarations) |
| `EK1604` | a recognized data declaration missing its required variant body | 16 | [Data](006-data.md#data-declarations) |
| `EK1605` | two variants of a `data` declaration, or two fields of a variant, with no separator between them; write `;` or a line break between them (insert `;`) Replay [example: main.vibe:2:18](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/data-member-separators.fail/main.vibe). | 16 | [Data](006-data.md#data-declarations) |
| `EK1606` | a malformed `data` variant or a payload member that is not a `Field` | 16 | [Data](006-data.md#data-declarations) |
| `EK1607` | a `data` declaration in an ambient source context, explicit or inherited | 16 | [Data](006-data.md#data-declarations) |
| `EK1701` | `fork` or `join` outside effect code | 17 | [Running Effects](002-running.md#fork-and-join) |
| `EK1702` | `fork` or `join` as an `effect` function or producer expression's own name, or as a variable, parameter or label name in effect code, in the parameters of an `effect` function, arrow, method or producer, or in a plain or `async` arrow head inheriting that reservation, including one in an Effect callable's parameters; the arrow body has its own context; or a reserved `fork` or `join` as a shorthand property, `{ join }` | 17 | [Running Effects](002-running.md#fork-and-join) |
| `EK1703` | a `fork`, `fork.in(s)`, `fork.scoped` or `fork.detached` operand that fails the operand test of `try` Replay [example: main.vibe:2:45](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/cov-ch900a-ek1703.fail/main.vibe). | 5, 17 | [Running Effects](002-running.md#fork-and-join) |
| `EK1704` | a `join` operand not assignable to `Fiber.Fiber<any, any>` | 17 | [Running Effects](002-running.md#fork-and-join) |
| `EK1705` | a `fork.` owner other than `in(s)`, `scoped` or `detached`: `fork.other e` | 17 | [Running Effects](002-running.md#fork-and-join) |
| `EK1706` | a `fork.in(s)` scope operand not assignable to `Scope.Scope` | 17 | [Running Effects](002-running.md#fork-and-join) |
| `EK1707` | a bare `fork { … }` block; write `fork effect { … }` (enforcement held pending migration completion, per Chapter 7) | 2, 17 | [Migration](007-tooling.md#legacy-fork-try-statement-and-wire-migration) |
| `EK1801` | an operand that is not an array of Effects, using assignability to `ReadonlyArray<Effect.Effect<any, any, any>>`, for `try.all`, `try.race`, `try.any` or `try.allSettled` | 18 | [Running Effects](002-running.md#running-effects-concurrently) |
| `EK1802` | a retired `await.all`, `await.race`, `await.any` or `await.allSettled`; write the `try` operation that replaces it | 18 | [Running Effects](002-running.md#running-effects-concurrently) |
| `EK1803` | a name after `try.` other than `all`, `race`, `any` or `allSettled`: `try.map x` | 18 | [Running Effects](002-running.md#running-effects-concurrently) |
| `EK1901` | a `for concurrent` operand not assignable to `Iterable<unknown>` | 19 | [Running Effects](002-running.md#for-concurrent) |
| `EK1902` | `for concurrent` outside effect code | 19 | [Running Effects](002-running.md#for-concurrent) |
| `EK1903` | `break` leaving head binding initialization or the body of `for concurrent` | 19 | [Running Effects](002-running.md#for-concurrent) |
| `EK1904` | `return` in head binding initialization or the body of `for concurrent` | 19 | [Running Effects](002-running.md#for-concurrent) |
| `EK1905` | a labeled `continue` naming a statement that encloses the `for concurrent` | 19 | [Running Effects](002-running.md#for-concurrent) |
| `EK1906` | a `var`, `using`, `await using` or assignment head in `for concurrent`: any head other than a `const` or `let` declaration | 19 | [Running Effects](002-running.md#for-concurrent) |
| `EK1907` | a `for concurrent` limit not assignable to `Types.Concurrency` (`number \| "unbounded"`) | 19 | [Running Effects](002-running.md#for-concurrent) |
| `EK2001` | `for try` outside effect code | 20 | [Running Effects](002-running.md#for-try) |
| `EK2002` | `return` in head binding initialization or the body of `for try` | 20 | [Running Effects](002-running.md#for-try) |
| `EK2003` | a labeled `break` or `continue` from `for try` head binding initialization or the body to a statement that encloses the `for try`; one naming the `for try` itself is its unlabeled `break` or `continue` | 20 | [Running Effects](002-running.md#for-try) |
| `EK2004` | a `for try` operand not assignable to `Stream.Stream<any, any, any>` | 20 | [Running Effects](002-running.md#for-try) |
| `EK2005` | a `var`, `using`, `await using` or assignment head in `for try`: any head other than a `const` or `let` declaration | 20 | [Running Effects](002-running.md#for-try) |
| `EK2102` | a producer whose written return type is incompatible with its Stream result, under TypeScript's ordinary return checking | 21 | [Running Effects](002-running.md#producers) |
| `EK2103` | `yield*` in a producer | 21 | [Running Effects](002-running.md#producers) |
| `EK2104` | `yield` in nonproducer effect code (an `effect` function, arrow or block), whether or not an outer producer exists, or in directly evaluated formal-parameter initialization of an Effect callable or producer | 21 | [Running Effects](002-running.md#producers) |
| `EK2109` | a `schema` field type outside the mapping (including a shadowing type without a suitable Schema value), or conflicting/unprovable referenced-schema decoded-key flags at a required or effectively readonly position | 15, 44, 55, 57 | [Data](006-data.md#schema-declarations) |
| `EK2111` | `restore` outside an `uninterruptible` block | 22 | [Running Effects](002-running.md#interruption-blocks) |
| `EK2117` | an `extends` clause or a `_tag` member in an `error` or `schema error` body, or a computed `schema error` key whose runtime domain cannot be proved to exclude `"_tag"` | 13 | [Failures](003-failures.md#error-declarations) |
| `EK2126` | a constraint on a generic `data` type parameter | 28 | [Data](006-data.md#generic-unions) |
| `EK2128` | `return value` in a producer: a Stream has no return value; write a bare `return` to end the stream | 21 | [Running Effects](002-running.md#producers) |
| `EK2201` | an interruption block outside effect code | 22 | [Running Effects](002-running.md#interruption-blocks) |
| `EK2202` | `restore` that captures an outer mask across an independent `effect` function, arrow, method, producer or block, or `restore` in any `for concurrent` head binding initialization or body | 22 | [Running Effects](002-running.md#interruption-blocks) |
| `EK2301` | adopted pipe grammar and early errors without a more specific code, including a missing topic and a whole bare plain, `async` or `effect` arrow as a pipe body; parenthesize the arrow, `x \|> (() => %)`. For an unparenthesized conditional at either end of a pipe, `x \|> f(%) ? a : b`: the pinned proposal's conditional-body error and a pipe as a conditional's test; write `(x \|> f(%)) ? a : b` to test the result or `x \|> (f(%) ? a : b)` to pipe into the conditional Replay [example: main.vibe:8:27](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/cov-ch002b-running-pipe-missing-topic-absent.fail/main.vibe). | 23 | [Running Effects](002-running.md#the-pipe-operator) |
| `EK2401` | the retired resolved `wire` intrinsic; compose Layers explicitly | 24 | [Migration](007-tooling.md#legacy-fork-try-statement-and-wire-migration) |
| `EK2601` | a retired `vibelang/platform/node`, `vibelang/platform/bun` or `vibelang/platform/browser` entry marker; preserve startup with an explicit runner | 26 | [Migration](007-tooling.md#legacy-entry-dispatch-migration) |
| `EK2801` | a `data` declaration with more than 4 type parameters | 28 | [Data](006-data.md#generic-unions) |
| `EK2803` | a default on a generic `data` type parameter | 28 | [Data](006-data.md#generic-unions) |
| `EK3001` | two services with the same key | 9 | [Services](005-services.md#static-rules) |
| `EK3002` | a class extends a service | 9 | [Services](005-services.md#static-rules) |
| `EK3003` | `new` on a service | 9 | [Services](005-services.md#static-rules) |
| `EK3004` | `instanceof` a service, or a class pattern naming any `service` declaration, with or without `defaultValue` | 7, 9 | [Services](005-services.md#static-rules) |
| `EK3005` | a generic service, or a service whose resolved member contracts capture an outer type parameter | 9 | [Services](005-services.md#static-rules) |
| `EK3006` | an error code, any interim code in the transitional table (including warnings) or an unknown code in `vibe.severities`, or a severity entry whose value is not one of the four strings, whatever its JSON type | 30 | [Configuration and tooling](007-tooling.md) |
| `EK3007` | an unknown `vibe` key, or a `vibe` value of the wrong type other than a `severities` entry (`EK3006`), including a `severities` value that is not an object | 30 | [Configuration and tooling](007-tooling.md#config-files) |
| `EK3009` | warning: root `vibelang.diagnostics` or `compilerOptions.vibelang.diagnostics` in any supported config or extended config needs migration; supported legacy settings still apply, and modern entries win | 30 | [Legacy severity maps](007-tooling.md#legacy-severity-maps) |
| `EK3010` | warning: retired `trustedPackages` is ignored in `vibe` and supported legacy sections; remove the key and use the ordinary foreign-callable contract | 4, 30 | [Configuration](007-tooling.md#config-files) |
| `EK3011` | warning: retired root `vibelang.declarationImportStyle` or `compilerOptions.vibelang.declarationImportStyle` is ignored for every value, including invalid values; remove the setting | 30 | [Configuration](007-tooling.md#config-files) |
| `EK3012` | warning: an assigned `EK38xx` severity key without a resolved `@effect/language-service` plugin entry needs the preserving config migration; write the explicit plugin entry while retaining inherited plugins and authored settings | 30, 38 | [Imported lint activation migration](007-tooling.md#effects-type-aware-lint) |
| `EK3013` | a `.vibe` file's first use of experimental code built from an open proposal, a `task` or `workflow` declaration or a gated `Experimental` module, in a project whose `vibe.experimental` does not list `"builtins"` | 30 | [Configuration](007-tooling.md#config-files) |
| `EK3014` | a machine-only spelling (`ef`, `ef*`, `unint`, `intr`) under `vibe.syntax: "human"`, or a human-only long spelling that has a machine spelling (`effect function`, `effect function*`, `effect` method, `uninterruptible`, `interruptible`) under `vibe.syntax: "machine"` | 82 | [Configuration](007-tooling.md#config-files) |
| `EK3201` | a resolved `effect` version other than the pin | 32 | [Configuration and tooling](007-tooling.md#the-effect-version) |
| `EK4001` | a module declaration below the file's top level | 40 | [Modules](001-functions.md#module-declarations) |
| `EK4002` | an exported module declaration | 40 | [Modules](001-functions.md#module-declarations) |
| `EK4003` | a module expression | 40 | [Modules](001-functions.md#module-declarations) |
| `EK4004` | a module's name used as a value | 40 | [Modules](001-functions.md#module-declarations) |
| `EK4005` | a module's name redeclares a binding of the file | 40 | [Modules](001-functions.md#module-declarations) |
| `EK4006` | an identifier specifier naming no module declaration of the file, or carrying import attributes | 40 | [Modules](001-functions.md#module-declarations) |
| `EK4007` | an identifier specifier inside a module body | 40 | [Modules](001-functions.md#module-declarations) |
| `EK4008` | `export =` or `import x = require()` in a module body Replay [example: main.vibe:4:3](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/cov2-900b-cite-ek4008-module-cjs.fail/main.vibe). | 40 | [Modules](001-functions.md#module-declarations) |
| `EK4009` | `import.meta` in a module body | 40 | [Modules](001-functions.md#module-declarations) |
| `EK4302` | a modifier or overload on a spec function: `export`, `export default`, `declare`, `async`, `effect`, `*`, or an overload signature | 43 | [Theorems and proofs](#compiler-and-language-server) |
| `EK4303` | A theorem parameter without a type annotation, an optional, rest, defaulted, destructured or `this` parameter, or a theorem return type | 43 | [Theorems and proofs](#compiler-and-language-server) |
| `EK4304` | a `proof { }` block outside a checked function, inside another proof context, or as the whole body of an `if`, `else`, loop or labeled statement | 43 | [Theorems and proofs](#compiler-and-language-server) |
| `EK4305` | a statement in a proof block other than a proof statement, a `const`, an `if` or a block, or a `const` that no later statement of its block uses | 43 | [Theorems and proofs](#compiler-and-language-server) |
| `EK4306` | in a proof block, `assume` or `ensures` other than as a direct statement of a function's leading proof block, `decreases` other than as a direct statement of a function's or loop's leading proof block, or `invariant` other than as a direct statement of a loop's leading proof block | 43 | [Theorems and proofs](#compiler-and-language-server) |
| `EK4307` | a second argument to `assert`, or any other reference to `by` in a proof context | 43 | [Theorems and proofs](#compiler-and-language-server) |
| `EK4308` | A call to a procedure, an impure trusted function included, in a verification expression anywhere except the initializer of a `const` that is a direct statement of a theorem body: in a hypothesis, an assertion, a contract, an invariant, a measure, an `if` condition, or a `const` in a proof block or nested in a theorem's `if` or block | 43 | [Theorems and proofs](#compiler-and-language-server) |
| `EK4309` | `ensures` in a function without a written return type, with a `void` or `undefined` return type, or whose argument is not an arrow with one untyped identifier parameter and an expression body | 43 | [Theorems and proofs](#compiler-and-language-server) |
| `EK4310` | a reference to a spec function outside a proof context or a spec function | 43 | [Theorems and proofs](#compiler-and-language-server) |
| `EK4311` | An expression in a verification position outside the verification expression forms, the [number rule](#numbers) included | 43 | [Theorems and proofs](#compiler-and-language-server) |
| `EK4312` | `==` or `!=` in verified code, or a comparison of a value whose type is not primitive: an operand of `===` or `!==`, an array element type for `includes`, `indexOf` or `lastIndexOf`, a `Set` element type or a `Map` key type | 43 | [Theorems and proofs](#compiler-and-language-server) |
| `EK4313` | verified code outside VibeLang's layer of the verified subset: a VibeLang form, a class or `new`, mutation, a numeric form outside the number rule, a cast, `null`, a call of a non-callable target, an excluded reached type such as a function type, a reached variable other than a primitive `.vibe` constant, or a mutable collection type in a trusted function's signature | 43 | [Theorems and proofs](#compiler-and-language-server) |
| `EK4314` | a spec function that is not transparent: a loop, a `let`, an assignment, a proof block with an `assert`, or a call to a procedure | 43 | [Theorems and proofs](#compiler-and-language-server) |
| `EK4315` | `vibelang prove`: an obligation Dafny could not prove, such as a postcondition, an invariant, termination or an index in range | 43 | [Theorems and proofs](#vibelang-prove) |
| `EK4316` | `vibelang prove`: `lemmascript` is not installed or is not the pinned 0.6.6, `dafny` does not run from `PATH` or is not the pinned 4.11.0, the proof directory holds a program file or files `vibelang prove` did not write, or a module with a root is outside the selected config's directory | 43 | [Theorems and proofs](#vibelang-prove) |
| `EK4317` | `vibelang prove`: LemmaScript rejected the lowering file, or Dafny reported a resolution or type error in its output | 43 | [Theorems and proofs](#vibelang-prove) |
| `EK4318` | `vibelang prove`: the hand-written `P.dfy` changes a generated line or its merge with the new generation conflicts | 43 | [Theorems and proofs](#vibelang-prove) |
| `EK4319` | `vibelang prove --strict`: a call in verified code to a function from a TypeScript or JavaScript file | 43 | [Theorems and proofs](#vibelang-prove) |
| `EK3410` | retired `mutable` marker on an ordinary type member or plain-error payload; remove redundant markers or preserve payloads in a compatibility class; enforce after preserving migration | 34 | [Migration](007-tooling.md#ordinary-mutable-marker-migration) |
| `EK3501` | retired continuation forms: `control`/`handle` syntax or resolved continuation-runtime `Control`, `resume`, `resumeWith`, `abandon` or `handle`; repair manually | 35 (open; removal only) | [Retirement](000-intro.md#retired-continuation-forms) |
| `EK4402` | interim warning inside formerly accepted boundary callbacks; error otherwise: a value import of a Node builtin, with or without `node:` (`node:fs`, `fs`), a string-literal `import(…)` of one, or a statically named value that [reaches the platform](005-services.md#reaches-the-platform): a global declared by `lib.dom`, `lib.webworker`, `lib.scripthost` or `@types/node` and not by `lib.es*` or `lib.decorators*`, minus the allowlist, or a banned member of an allowlisted global, in a `.vibe` file Replay [example: main.vibe:4:74](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/cov-ch002b-running-import-forbidden-builtin.fail/main.vibe). Category variants: `error`, `warning`. A legacy hatch callback warns while the preserving platform migration remains incomplete; other platform uses keep their errors. `EK4402` is an error code that sometimes prints as a warning, so `vibe.severities` can't configure it (`EK3006`). | 33 | [Services](005-services.md#the-platform-standard-library) |
| `EK4607` | retired `select` block | 18 (removal only) | [Retirement](000-intro.md#retired-continuation-forms) |
| `EK4609` | lint warning: `await` on a `Fiber` in an `async` function; to obtain its result in that context, use `await runPromise(Fiber.join(fiber))` Replay [example: main.vibe:2:70](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/await-handle-async-warnings/main.vibe). | 5 | [Running Effects](002-running.md#await) |
| `EK4610` | lint warning: `await` on a `Deferred` in an `async` function; to obtain its result in that context, use `await runPromise(Deferred.await(deferred))` Replay [example: main.vibe:3:79](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/await-handle-async-warnings/main.vibe). | 5 | [Running Effects](002-running.md#await) |
| `EK4701` | a `match` with no `default` whose subject passes the exhaustiveness check and misses a case; a guarded arm covers nothing | 7 | [Pattern matching](004-match.md#exhaustiveness) |
| `EK4802` | warning (advisory; may be ignored or configured to `"off"`): a plain call in effect code that is not the direct operand of `try` infers an Effect for its own type parameter at an argument outside a declared Effect position; [VIP-1’s dated amendment](../vips/0001-effect-and-async-functions.md#amendment-inferred-effect-arguments-2026-11-03) defines the inferred-argument positions, opt-outs and repairs. | 1, 5 | [Configuration and tooling](007-tooling.md#effects-type-aware-lint) |
| `EK4830` | lint warning: A class written with `Data.TaggedError("Name")` Replay [example: main.vibe:9:7](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/ek2004-dead-catch.fail/main.vibe). | 13, 34 | [Configuration and tooling](007-tooling.md#typescript-spellings-with-vibelang-forms) |
| `EK4831` | lint warning: A class written with `Context.Service` | 9, 34 | [Configuration and tooling](007-tooling.md#typescript-spellings-with-vibelang-forms) |
| `EK4832` | lint warning: A `const` holding `Schema.Struct({ … })` | 15, 34 | [Configuration and tooling](007-tooling.md#typescript-spellings-with-vibelang-forms) |
| `EK4833` | lint warning: A written `Effect.Effect<A, E, R>` type | 3, 34 | [Configuration and tooling](007-tooling.md#typescript-spellings-with-vibelang-forms) |
| `EK4834` | lint warning: `Effect.succeed(v)` or `Effect.fail(e)` as the direct operand of bare `try` in effect code Replay [example: main.vibe:13:5](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/ek2004-dead-catch.fail/main.vibe). | 4, 34 | [Configuration and tooling](007-tooling.md#typescript-spellings-with-vibelang-forms) |
| `EK4835` | lint warning: `Effect.catch`, `Effect.catchTag`, or `Effect.catchTags` as the direct operand of bare `try` in effect code | 5, 34 | [Configuration and tooling](007-tooling.md#typescript-spellings-with-vibelang-forms) |
| `EK4836` | lint warning: `Effect.provide` or `Effect.provideService` as the direct operand of bare `try` in effect code | 12, 34 | [Configuration and tooling](007-tooling.md#typescript-spellings-with-vibelang-forms) |
| `EK4837` | lint warning: A class written with `Schema.TaggedError`, except one with spread fields or a user-written static `_tag` | 29, 34 | [Configuration and tooling](007-tooling.md#typescript-spellings-with-vibelang-forms) |
| `EK4839` | lint warning: An Effect `Match` chain with a supported finisher, or a direct `Option.match(value, handlers)` call Replay [example: main.vibe:8:10](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/tsforms-match/main.vibe). | 7, 34 | [Configuration and tooling](007-tooling.md#typescript-spellings-with-vibelang-forms) |
| `EK4841` | lint warning: A schema `const` immediately followed by its matching `typeof Name.Type` alias | 15, 34 | [Configuration and tooling](007-tooling.md#typescript-spellings-with-vibelang-forms) |
| `EK4842` | lint warning: An Effect module imported under a conflicting JavaScript global name | 14, 34 | [Configuration and tooling](007-tooling.md#typescript-spellings-with-vibelang-forms) |
| `EK5501` | a `task` or `workflow` body that is not one non-static `effect call` method and `static readonly` members with initializers, or a task `call` without a type on every parameter and a return type | 55 | [Services](005-services.md#durable-static-rules) |
| `EK5502` | a task called outside a workflow's `effect call` | 55 | [Services](005-services.md#durable-static-rules) |
| `EK5503` | two task or workflow declarations of one package with one tag: one written `static readonly key`, or one derived `<package>#<Name>` | 55 | [Services](005-services.md#durable-static-rules) |
| `EK5504` | in a workflow's `effect call`, a `try` whose operand is not a call of a task or a workflow, `W.child(…)`, a durable wait (`Experimental.Durable.sleep`, `until`, a signal's `wait()`, `Experimental.Human`), or `try.all`, `try.race` or `try.any` over such calls; fiber waits (`sleep`, `timeout`) name `Experimental.Durable.sleep` or `try.race` with it | 55, 56 | [Services](005-services.md#durable-static-rules) |
| `EK5505` | a workflow's `effect call` that reads the clock, randomness, or a module-level `let` or `var` of its file | 55 | [Services](005-services.md#durable-static-rules) |
| `EK5506` | a loop statement, or an assignment, `++` or `--` to a variable, in a workflow's own `effect call` | 55 | [Services](005-services.md#durable-static-rules) |
| `EK5507` | a workflow whose `try W(…)` steps reach the workflow again | 55 | [Services](005-services.md#durable-static-rules) |
| `EK5508` | `W.to(…)`, a workflow's handoff to its next round, anywhere but as a `return` operand | 55 | [Services](005-services.md#durable-static-rules) |
| `EK5509` | warning: a written `retryPolicy` object literal with neither `maxAttempts` nor `expirationMs`, no spread and no computed property name | 55 | [Services](005-services.md#durable-static-rules) |
| `EK5601` | a durable wait (`Experimental.Durable.sleep`, `Experimental.Durable.until`, a signal's `wait()`, or `Experimental.Human.{confirm,ask,select,json}`) called in Effect code outside a workflow body | 56 | [Services](005-services.md#durable-static-rules) |
| `EK5701` | a member of a `schema service` is a property, accessor, overload, generic method, or does not return an `Effect` or `Stream` | 57 | [Services](005-services.md#typed-services-across-worker-and-remote-boundaries-vip-57) |
| `EK5702` | a module imported `with { type: "worker" }` has no default-export `Layer`, or provides a service that is not an exported `schema service` | 57 | [Services](005-services.md#typed-services-across-worker-and-remote-boundaries-vip-57) |
| `EK5703` | a worker import uses named or namespace bindings instead of a default binding | 57 | [Services](005-services.md#typed-services-across-worker-and-remote-boundaries-vip-57) |
| `EK5801` | warning: a task whose body requires `HttpClient` or `ChildProcessSpawner` declares no `static readonly tier`, so it defaults to `"sealed"` | 58 | [Services](005-services.md#durable-static-rules) |
| `EK7704` | a constant literal passed to a refined schema's `.make(…)` that provably violates one of its `where` refinements | 77 | [VIP-77](../vips/0077-schema-brand-where.md) |
| `EK7705` | a `where` refinement predicate that uses `try`, `await` or `throw`; a refinement is pure | 77 | [VIP-77](../vips/0077-schema-brand-where.md) |
| `EK7806` | an `api` endpoint's path, query, headers, body, success or error position names something that is not a schema declaration or schema constant | 78 | [VIP-78](../vips/0078-api-declarations.md) |
| `EK7901` | `defer` outside `effect` code, including a class field initializer or static block | 79 | [VIP-79](../vips/0079-defer-finalizers.md) |
| `EK7902` | `return`, `break`, `continue` or an outer `yield` that would leave a `defer` finalizer body | 79 | [VIP-79](../vips/0079-defer-finalizers.md) |
| `EK7903` | a `defer` finalizer body that can fail with a typed error; handle it with `catch`, `ignore` or `orDie` | 79 | [VIP-79](../vips/0079-defer-finalizers.md) |
| `EK8001` | malformed SQL inside a checked `sql` template of a `schema database`; the diagnostic points inside the template | 80 | [VIP-80](../vips/0080-typesafe-sql.md) |
| `EK8002` | a checked `sql` template names a table that is neither declared in its `schema database` nor a CTE of the query | 80 | [VIP-80](../vips/0080-typesafe-sql.md) |
| `EK8003` | a checked `sql` template names a column its table does not have | 80 | [VIP-80](../vips/0080-typesafe-sql.md) |
| `EK8004` | an unqualified column in a checked `sql` template that more than one joined table has, or two result columns with one name | 80 | [VIP-80](../vips/0080-typesafe-sql.md) |
| `EK8005` | a `${…}` hole of a checked `sql` template where SQL takes a name or keyword, not a value, or whose type is not one SQL value; a dynamic `IN` list is `Db.sql.in(values)` | 80 | [VIP-80](../vips/0080-typesafe-sql.md) |
| `EK8006` | a `${…}` hole of a checked `sql` template whose type is not assignable to the column or operand it is bound to, or an `IN` subquery whose column is not comparable to the left operand | 80 | [VIP-80](../vips/0080-typesafe-sql.md) |
| `EK8007` | an `INSERT` in a checked `sql` template whose values do not match its columns in number or type, or that omits a column that is neither optional nor nullable | 80 | [VIP-80](../vips/0080-typesafe-sql.md) |
| `EK8008` | a checked `sql` template uses a feature its `schema database` dialect lacks, such as `ILIKE` under `"sqlite"` | 80 | [VIP-80](../vips/0080-typesafe-sql.md) |
| `EK8101` | a type that Vibe ABI v1 cannot pass in a `foreign` signature or a `@repr("C") schema` field, including a `@repr("C") schema` by value in a signature and an error after `!` that is not one class | 81 | [VIP-81](../vips/0081-native-ffi.md) |
| `EK8102` | a `@repr("C") schema` field that is recursive or dynamically sized without `ptr<T>` or `slice<T>` | 81 | [VIP-81](../vips/0081-native-ffi.md) |
| `EK8103` | an `import … with { type: "ffi" }` call whose arguments do not match the signature extracted from the native source, or a name the source does not export | 81 | [VIP-81](../vips/0081-native-ffi.md) |
| `EK8104` | a `pure fn` of a `foreign` block declares an error with `!`; only an `effect fn` has an error channel | 81 | [VIP-81](../vips/0081-native-ffi.md) |
| `EK8105` | an immutable buffer such as `Readonly<Uint8Array>` passed to a `mut slice<T>` or `mut ptr<T>` parameter | 81 | [VIP-81](../vips/0081-native-ffi.md) |
| `EK8301` | `x is Name` on a nominal `brand` declaration, which has no runtime predicate; construct it explicitly with `Name(x)` | 83 | [VIP-83](../vips/0083-brand-declarations.md) |
| `EK8302` | `export default brand Name = …`; `brand` declarations use named exports | 83 | [VIP-83](../vips/0083-brand-declarations.md) |
| `EK8303` | an incomplete or generic `brand` declaration; write `brand Name = Base`, `brand Name = Base where (x) => …`, or `brand Name = A & B` without type parameters | 83 | [VIP-83](../vips/0083-brand-declarations.md) |
| `EK8304` | a `brand` `where` predicate that uses `try`, `await`, or `throw`; refinement predicates must be synchronous and pure | 83 | [VIP-83](../vips/0083-brand-declarations.md) |
| `EK8305` | two `global brand` declarations in one program claiming the same bare name | 83 | [VIP-83](../vips/0083-brand-declarations.md) |
| `EK8306` | a composed `brand Name = A & B` whose operands are not brands over a common base type | 83 | [VIP-83](../vips/0083-brand-declarations.md) |
| `EK1011` | compiler dependency error: an Effect construct cannot resolve the installed Effect type; install the pinned peer before compiling. Example: `effect function f() { return 1 }` with no resolvable Effect package | 6, 32, 34 | [Tooling](007-tooling.md#the-effect-version) |
| `EK2112` | warning: a legacy catch clause tests its failure's type; the preserving migration removes the annotation and tests the value with `match` or `is`. Example: `catch (e: NotFound) { recover(e) }` in legacy effect code Replay [example: main.vibe:7:15; also EK2105](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/decl-catch-untagged.fail/main.vibe). | 5, 34 | [Running Effects](002-running.md#catch) |
| `EK2113` | warning: a legacy Cause-typed catch clause; migrate to matching `exit(program)` with `Exit.Success` and `Exit.Failure`. Example: `catch (cause: Cause.Cause<E>) { recover(cause) }` in legacy effect code Replay [example: main.vibe:13:19](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/primitives.fail/main.vibe). | 5, 34 | [Running Effects](002-running.md#catch) |
| `EK2120` | warning: the legacy `control class` declaration spelling in editor semantic diagnostics; its editor repair removes `class`. Example: `control class Approval { }` [editor example: control-class-warning]. Ordinary compilation rejects the header with `EK3501` before semantic checking. | 9, 35, 34 | [Tooling](007-tooling.md#vibelang-warnings) |
| `EK2121` | error: a retired layer declaration; migrate to an equivalent `Layer.effect` or `Layer.succeed` call, retaining construction timing and requirements. Example: `layer UsersLive: Users { get() { return "Ada" } }` Replay [example: main.vibe:8:8](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/decl-layer-order.fail/main.vibe). | 12, 34 | [Tooling](007-tooling.md#retired-layer-declarations) |
| `EK9001` | compiler projection error: a source form cannot be represented safely by the stock-TypeScript mapper; use the diagnosed explicit annotation or helper, or the native compiler. Example: mapper: `Effect.all(...groups)` with an overload the mapper cannot select | 34 | [Tooling](007-tooling.md#compiler-and-tooling-requirements) |
| `EK9002` | compiler projection error: the mapper's executable rendering does not parse as TypeScript; report the source and use the native compiler. Example: mapper: a rendered executable with an unclosed expression | 34 | [Tooling](007-tooling.md#compiler-and-tooling-requirements) |
| `EK9003` | mapper configuration error: its options must be an empty object; remove unsupported mapper options. Example: mapper options: `{ "unsupported": true }` | 30, 34 | [Tooling](007-tooling.md#compiler-and-tooling-requirements) |
| `EK9004` | mapper dependency version error: the resolved Effect or platform package differs from the version pinned by the mapper's forms table; align the package and table versions. Example: mapper project resolves `effect@4.0.3` while its forms table pins `effect@4.1.1` | 32, 34 | [Tooling](007-tooling.md#the-effect-version) |

Trailing blocks are rejected by [VIP-11](../vips/0011-trailing-blocks-denied.md#amendments); their preserving repair and native-parser recovery follow VIP-34. Classification requires proven legacy lowering, never the callee's parameter type alone. Versioned dual compatibility retains its native call error (`TS2345` for an incompatible argument, `TS2554` for a wrong argument count or `TS2769` when no overload matches), or transitional `EK1023` when appending the block type-checks with changed meaning, without duplicate `EK1101`.

### Transitional compiler diagnostics

The legacy bare prelude `Scope` type and same-named module-export shorthand have no diagnostic while the transitional compiler accepts them. Their [migration](007-tooling.md#legacy-prelude-shorthand) writes `Scope.Scope`, `Option.Option<A>` and `FileSystem.FileSystem.of(impl)`. Coordinated removal follows zero remaining migration-repository uses; afterwards the equivalent namespace imports report native `TS2709` for namespace-as-type uses and `TS2339` for absent namespace members. This compatibility allocates no `EK` code.

A transitional compiler may still print compatibility diagnostics from the old language. The following inventory covers interim codes across all number ranges in its [registry](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelang/diagnostics.go), separately from the normative rules above: an interim code does not establish a language rule or reserve a new VIP block. Their retirement follows the named VIPs; a compiler renumbering must update this inventory with the registry.

| Emitted code | Rule | Retirement VIP | Replacement |
| --- | --- | --- | --- |
| interim `EK1308` | warning: an abstract error root is a legacy declaration form. Example: `abstract error Root`; use the preserving fix to retain its Effect TypeScript class. [Executable migration example](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/decl-error-abstract-fix/run.mjs). | 13, 29 | An Effect TypeScript class. |
| interim `EK9201` | error: an expected failure escapes the written error contract | 1, 3 | Ordinary checked Effect return types and assignability |
| interim `EK9202` | error: a requirement escapes the written requirement contract | 1, 3 | Ordinary checked Effect return types and assignability |
| interim `EK9203` | error: a plain return annotation is on a function or native generator whose body runs an Effect or can fail; [mapper example: plain-contract](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangmapper/diagnostic_appendix_hosts_test.go) | 1, 4 | Keywords decide function kind; ordinary JavaScript throws follow the accepted thrown-type rules |
| interim `EK9204` | warning: an old Effect `try`/`catch` statement has no expected errors, or the head of a `catch` expression cannot fail, reported at its `catch` keyword Replay [example: main.vibe:25:28](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/catch-expression.fail/main.vibe). | 5 | Statement: Effect code has no `try` statement (`EK0503`); an infallible Effect is still run with `try e`. Expression: `succeed(2) catch (e) => 0` is valid; the warning retires with no successor |
| interim `EK9205` | error: a declaration without a body has a return type that is not an Effect | 1, 9 | Ordinary TypeScript declarations and service members may have non-Effect return types; an omitted service method or property type follows native `noImplicitAny` (`TS7010`/`TS7008`), not this interim rule |
| interim `EK9206` | error: a recursive function has a success type that depends on its own result, or the legacy partial-contract inference cannot break its call cycle | 1, 3 | Ordinary TypeScript inference and its own recursion diagnostics; no VibeLang recursion diagnostic |
| interim `EK9207` | error: a service or control contract member has a body or initializer, or an instance member is placed in a legacy shape-only service body | 9 | Accepted service-member restrictions use `EK0902`; control syntax remains historical, not an accepted construct |
| interim `EK9208` | error: a static service member has the same name as an instance service member | 9 | Accepted service shapes and their restricted static members follow the ordinary `Context.Service` counterpart |
| interim `EK1003` | error: legacy compiler compatibility — `await using` is rejected by the legacy non-async fallback, and `do` after `fork`, `uninterruptible`, `interruptible`, or `restore` is rejected by the parser (guiding `fork do { … }` to `fork effect { … }`). Ordinary async code permits Promise-based iteration/disposal; effect code uses `EK0102`. Replay [example: main.vibe:1:1](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK1003). | 1, 5 | [Rule chapter](002-running.md) |
| interim `EK1015` | error: legacy compiler compatibility — the legacy checker rejects `yield*` in code it classified as an implicit program. Use `try` in effect code; ordinary JavaScript generators retain `yield*`. Replay [example: main.vibe:1:17](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK1015). | 1, 21 | [Rule chapter](002-running.md) |
| interim `EK1017` | error: legacy compiler compatibility — `provide` is used as an expression. Use a `provide` statement and return from its block. Replay [example: main.vibe:1:37](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK1017). | 12 | [Rule chapter](005-services.md) |
| interim `EK2114` | error: legacy compiler compatibility — a catch expression appears inside a legacy hatch body. Hatches are retired; native `.ts` code uses JavaScript try statements. Replay [example: main.vibe:1:42](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK2114). | 5, 6 | [Rule chapter](003-failures.md) |
| interim `EK2127` | error: legacy compiler compatibility — a data type's value is accessed through a nonexistent variant name. Use a declared variant; keep native errors for independent TypeScript member failures. Replay [example: main.vibe:3:23](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK2127). | 16 | [Rule chapter](006-data.md) |
| interim `EK3206` | error: legacy compiler compatibility — legacy platform imports name two different platforms in one file. Use the selected platform services explicitly; namespace imports alone do not start a host. Replay [example: main.vibe:2:8; also EK2601](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK3206). | 14, 33 | [Rule chapter](005-services.md) |
| interim `EK4201` | error: legacy compiler compatibility — a legacy control operation runs under a combinator on another fiber. Handlers remain an open proposal.  The archived-input [emission replay](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/appendix-ek4201-archived-control.fail/main.vibe) reports `EK3501` before the legacy reporter can run. The registry meaning and default remain checked by the [registration host test](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelang/diagnostic_registered_only_hosts_test.go). | 35 | [Rule chapter](003-failures.md) |
| interim `EK4401` | error: legacy compiler compatibility — a listed-failure wrapper names a class that no imported module exports. Export the listed class from an imported module, or use an explicit `Effect.try` boundary. Replay [example: main.vibe:3:10](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4401-unexported-class). | 4 | [Rule chapter](003-failures.md) |
| interim `EK4410` | error: legacy compiler compatibility — a legacy syntax intrinsic such as a hatch or prelude `fork`/`join` is stored or renamed. Hatches are retired; native `fork` and `join` use the accepted syntax and reservation rules. Replay [example: main.vibe:1:26](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4410). | 6, 17 | [Rule chapter](002-running.md) |
| interim `EK4501` | error: legacy compiler compatibility — a legacy data-type extension method is accessed without a direct call. No accepted VIP introduces these extension methods; call the native module function. Replay [example: main.vibe:2:26](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4501). | 6 | [Rule chapter](007-tooling.md) |
| interim `EK4502` | error: legacy compiler compatibility — a legacy automatically run call's success value is used as though it had a `pipe` method. Effect calls return cold Effects; native member access keeps ordinary TypeScript meaning. Replay [example: main.vibe:1:64](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4502). | 1, 23 | [Rule chapter](002-running.md) |
| interim `EK4602` | error: legacy compiler compatibility — the legacy checker rejects awaiting a Promise. Promises may be awaited in async code; use `tryPromise` and `try` in effect code. Replay [example: main.vibe:2:53](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4602). | 1, 5 | [Rule chapter](002-running.md) |
| interim `EK4603` | error: legacy compiler compatibility — the legacy checker rejects awaiting a non-`Fiber` value. Async code retains ordinary JavaScript await semantics. Replay [example: main.vibe:1:57](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4603). | 1, 5 | [Rule chapter](002-running.md) |
| interim `EK4703` | error: legacy compiler compatibility — the legacy lowering cannot supply an `is` binding's lexical home. Accepted binding homes follow the chapter; formal/catch parameter restrictions use `EK0705`. Replay [example: main.vibe:2:22](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4703). | 7 | [Rule chapter](004-match.md) |
| interim `EK4805` | warning: legacy compiler compatibility — a class extends a native global `Error`. Use `error` for a tagged failure; the imported native-error rule has its `EK38…` identity. Replay [example: main.vibe:1:14](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4805). | 13, 38 | [Rule chapter](007-tooling.md) |
| interim `EK4806` | warning: legacy compiler compatibility — a failure-mapping callback returns `unknown` or `any`. Use a typed tagged error; imported catch lint has its `EK38…` identity. Replay [example: main.vibe:1:77](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4806). | 38 | [Rule chapter](007-tooling.md) |
| interim `EK4812` | warning: legacy compiler compatibility — `new Promise` appears in code the legacy checker treats as effect code. Ordinary JavaScript may construct Promises; run a Promise in effect code through `tryPromise`. Replay [example: main.vibe:1:23](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4812). | 1, 5, 38 | [Rule chapter](007-tooling.md) |
| interim `EK4813` | error: legacy compiler compatibility — a resolved Effect API uses a renamed or removed Effect 3 spelling. Use the pinned Effect 4 API; the imported outdated-API rule has its assigned identity. Replay [example: main.vibe:1:31](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4813). | 32, 38 | [Rule chapter](007-tooling.md) |
| interim `EK4816` | off by default (warning when enabled): legacy compiler compatibility — a layer is provided at a site checked by the legacy strict-provision rule. Legacy optional port of imported strict-provision lint; default off. Replay [example: main.vibe:1:38; error](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4816). | 38 | [Rule chapter](007-tooling.md) |
| interim `EK4818` | off by default (warning when enabled): legacy compiler compatibility — `JSON.parse` or `JSON.stringify` is used without a schema. The optional legacy preference defaults off; imported lint has its assigned identity. Replay [example: main.vibe:1:10; warning; also EK0401](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4818). | 38 | [Rule chapter](007-tooling.md) |
| interim `EK4821` | off by default (warning when enabled): legacy compiler compatibility — a `Schema.Struct` has a literal `_tag` field. Optional legacy repair to `Schema.TaggedStruct`; default off. Replay [example: main.vibe:1:23; error](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4821). | 38 | [Rule chapter](007-tooling.md) |
| interim `EK4822` | off by default (warning when enabled): legacy compiler compatibility — a condition is not a boolean. Optional legacy strict-boolean lint; default off. Replay [example: main.vibe:1:7; error; also TS2304](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4822). | 38 | [Rule chapter](007-tooling.md) |
| interim `EK4823` | off by default (warning when enabled): legacy compiler compatibility — an arrow block contains only a returned expression. Optional legacy expression-body repair; default off. Replay [example: main.vibe:1:48; error](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4823). | 38 | [Rule chapter](007-tooling.md) |
| interim `EK4824` | off by default (warning when enabled): legacy compiler compatibility — a pipe has no functions. Optional legacy unnecessary-pipe repair; default off. Replay [example: main.vibe:1:21; error](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4824). | 38 | [Rule chapter](007-tooling.md) |
| interim `EK4825` | off by default (warning when enabled): legacy compiler compatibility — a pipe continues another pipe. Optional legacy pipe-chain repair; default off. Replay [example: main.vibe:1:22; error](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/registry-EK4825). | 38 | [Rule chapter](007-tooling.md) |
| interim `EK1002` | error: legacy compiler compatibility — a generator-based API receives a legacy producer. Native `function*` retains JavaScript generator semantics; an Effect producer is explicitly `effect function*`. Replay [example: main.vibe:7:12](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/effect-gen-computed-method.fail/main.vibe). | 21 | [Rule chapter](002-running.md) |
| interim `EK1005` | error: legacy compiler compatibility — a root runner is called inside code already running on a fiber. Run the Effect with `try` in effect code; explicit runner APIs keep their Effect behavior. Replay [example: main.vibe:44:3](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/ek1005-runners.fail/main.vibe). | 1, 34 | [Rule chapter](002-running.md) |
| interim `EK1012` | warning: legacy compiler compatibility — a legacy automatically run call that never succeeds is stored. Calls return values normally; an Effect is run explicitly with `try`. Replay [example: main.vibe:19:19; error; also EK4834](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/never-stored.fail/main.vibe). | 1, 3 | [Rule chapter](001-functions.md) |
| interim `EK1013` | error: legacy compiler compatibility — a comma remains a class-body separator in an inherited error or control declaration; root error payload fields, data variants, services and schema fields accept the shared separators.  The inherited-error [emission replay](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/appendix-ek1013-inherited-error-comma.fail/main.vibe) reports `EK1013` and `EK2117`. The registry meaning and default remain checked by the [registration host test](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelang/diagnostic_registered_only_hosts_test.go). | 9, 13, 15, 16, 29 | [Rule chapter](900-appendices.md#separator) |
| interim `EK2006` | error: legacy compiler compatibility — a legacy effect `finally` block contains an outward `return`, `break` or `continue`. Effect code rejects `try` statements with `EK0503`; native `finally` keeps JavaScript completion semantics. Replay EK2006 [example: main.vibe:12:5](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/ek2006-finally-jump.fail/main.vibe). | 5 | [Rule chapter](003-failures.md) |
| interim `EK2105` | error: legacy compiler compatibility — a typed legacy `catch` clause names a union member without a literal `_tag`. Use a function-literal catch handler and match its error; Effect catch clauses are retired. Replay [example: main.vibe:7:15; also EK2112](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/decl-catch-untagged.fail/main.vibe). | 5 | [Rule chapter](003-failures.md) |
| interim `EK2106` | error: legacy compiler compatibility — a legacy `catch` clause follows one that catches every failure. Use the accepted catch expression or a native JavaScript catch clause. Replay [example: main.vibe:11:15; also EK2112](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/decl-catch-order.fail/main.vibe). | 5 | [Rule chapter](003-failures.md) |
| interim `EK2107` | error: legacy compiler compatibility — a legacy `handle` clause names a value that is not a control declaration. Handlers remain an open proposal; this is not an accepted handler rule.  The archived-input [emission replay](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/appendix-ek2107-ek2108-archived-control.fail/main.vibe) reports `EK3501` before the legacy reporter can run. The registry meaning and default remain checked by the [registration host test](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelang/diagnostic_registered_only_hosts_test.go). | 35 | [Rule chapter](003-failures.md) |
| interim `EK2108` | error: legacy compiler compatibility — a legacy `handle` statement omits a control operation clause. Handlers remain an open proposal.  The archived-input [emission replay](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/appendix-ek2107-ek2108-archived-control.fail/main.vibe) reports `EK3501` before the legacy reporter can run. The registry meaning and default remain checked by the [registration host test](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelang/diagnostic_registered_only_hosts_test.go). | 35 | [Rule chapter](003-failures.md) |
| interim `EK2110` | error: legacy compiler compatibility — a non-tail legacy `resume` reads a result whose type omits a possible handler result. Handlers remain an open proposal.  The archived-input [emission replay](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/appendix-ek2110-ek2119-archived-control.fail/main.vibe) reports `EK3501` before the legacy reporter can run. The registry meaning and default remain checked by the [registration host test](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelang/diagnostic_registered_only_hosts_test.go). | 35 | [Rule chapter](003-failures.md) |
| interim `EK2119` | error: legacy compiler compatibility — a legacy handler clause returns a value outside a waiting `resume`'s answer type. Handlers remain an open proposal.  The archived-input [emission replay](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/appendix-ek2110-ek2119-archived-control.fail/main.vibe) reports `EK3501` before the legacy reporter can run. The registry meaning and default remain checked by the [registration host test](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelang/diagnostic_registered_only_hosts_test.go). | 35 | [Rule chapter](003-failures.md) |
| interim `EK3101` | error: legacy compiler compatibility — a legacy provider reads a service at call time where its contract admits no requirements. Check explicit service shapes and Effect requirement types; no implicit provider method is introduced. Replay [example: main.vibe:15:12](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/d362-service-default-contract.fail/main.vibe). | 9, 12 | [Rule chapter](005-services.md) |
| interim `EK3202` | error: legacy compiler compatibility — legacy automatic wiring finds two providers for one service. Automatic wiring is denied; compose and provide Layers explicitly. Replay [example: main.vibe:35:42](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/vibelang-wire.fail/main.vibe). | 24 | [Rule chapter](005-services.md) |
| interim `EK3203` | error: legacy compiler compatibility — legacy automatic wiring finds a provider cycle. Automatic wiring is denied; compose Layers explicitly. Replay [example: main.vibe:36:23](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/vibelang-wire.fail/main.vibe). | 24 | [Rule chapter](005-services.md) |
| interim `EK3204` | error: legacy compiler compatibility — a legacy `wire` argument's type does not expose its outputs. Automatic wiring is denied. Replay [example: main.vibe:17:25](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/wire-spread-unlisted.fail/main.vibe). | 24 | [Rule chapter](005-services.md) |
| interim `EK3205` | warning: legacy compiler compatibility — a legacy automatically started `main` needs an unprovided service. An ordinary `main` has no automatic host invocation; run and provide its Effect explicitly. Replay [example: home.vibe:6:24](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/ek3205-layers.fail/home.vibe). | 26 | [Rule chapter](001-functions.md) |
| interim `EK3207` | error: legacy compiler compatibility — a provider is not a `Layer`, `Context`, non-empty layer tuple or `Key = value` binding. Provide a supported operand with its checked Effect types. Replay [example: main.vibe:7:11](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/d362-provide-any.fail/main.vibe). | 12 | [Rule chapter](005-services.md) |
| interim `EK4202` | error: legacy compiler compatibility — a TypeScript callable's legacy requirements contain a control operation. Handlers remain an open proposal.  The archived-input [emission replay](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/appendix-ek4202-archived-control.fail/main.vibe) reports `EK3501` before the legacy reporter can run. The registry meaning and default remain checked by the [registration host test](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelang/diagnostic_registered_only_hosts_test.go). | 35 | [Rule chapter](003-failures.md) |
| interim `EK4301` | error: legacy compiler compatibility — a legacy implicit Effect callback is passed where a synchronous callback is expected. Function keywords determine their kind; use ordinary checked callback and return types. Replay [example: main.vibe:5:3](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/discarded-effect-call.fail/main.vibe). | 1 | [Rule chapter](001-functions.md) |
| interim `EK4406` | warning: legacy compiler compatibility — a legacy trusted or throws declaration tag cannot survive the old emit transition. Current declaration output carries `@throws`; this warning describes the old transition only.  Emission witness pending for `EK4406`: the archived input does not reach this reporter on the current compiler. The registry meaning and default remain checked by the [registration host test](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelang/diagnostic_registered_only_hosts_test.go). | 4, 27, 34 | [Rule chapter](007-tooling.md) |
| interim `EK4604` | error: legacy compiler compatibility — a legacy non-async hatch body contains `await`. Hatches are retired; native async functions retain JavaScript await. Replay [example: main.vibe:12:5](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/await-ops.fail/main.vibe). | 6 | [Rule chapter](002-running.md) |
| interim `EK4616` | error: legacy compiler compatibility — the retired `try(…)` hatch form is used. Wrap native code with `Effect.try` or `tryPromise`, then run its Effect with `try`. Replay [example: main.vibe:9:13](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/ek4616-try-hatch.fail/main.vibe). | 5, 6 | [Rule chapter](003-failures.md) |
| interim `EK4801` | error: legacy compiler compatibility — an Effect value is discarded as a statement. The imported `floatingEffect` rule has its single `EK38…` identity; this is the still-registered legacy port. Replay [example: main.vibe:22:3](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/floating-program-reference.fail/main.vibe). | 38 | [Rule chapter](007-tooling.md) |
| interim `EK4803` | warning: legacy compiler compatibility — multiple versions of an Effect package are loaded. The imported `duplicatePackage` rule uses its assigned `EK38…` identity. Replay [example: main.vibe:4:1; error](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/lsrules-duplicate-package.fail/main.vibe). | 38 | [Rule chapter](007-tooling.md) |
| interim `EK4804` | warning: legacy compiler compatibility — an Effect failure is a global `Error` without a distinguishing tag. Imported global-error failure/catch rules use their assigned `EK38…` identities. Replay [example: main.vibe:12:20](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/lsrules-defaults.fail/main.vibe). | 38 | [Rule chapter](007-tooling.md) |
| interim `EK4807` | warning: legacy compiler compatibility — `Layer.mergeAll` combines layers whose services depend on one another. Compose dependencies explicitly; do not apply the historical `wire` repair. Replay [example: main.vibe:63:54; error](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/lsrules.fail/main.vibe). | 24, 38 | [Rule chapter](007-tooling.md) |
| interim `EK4808` | warning: legacy compiler compatibility — a `provide` block contains only another `provide` block. The imported provision lint keeps its own identity; preserve explicit Layer composition semantics. Replay [example: main.vibe:68:5; error](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/lsrules.fail/main.vibe). | 12, 38 | [Rule chapter](007-tooling.md) |
| interim `EK4809` | warning: legacy compiler compatibility — every service member requires the same service. The imported leaking-requirements lint has its assigned identity. Replay [example: main.vibe:75:9; error](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/lsrules.fail/main.vibe). | 9, 38 | [Rule chapter](007-tooling.md) |
| interim `EK4810` | warning: legacy compiler compatibility — an assertion removes part of an Effect's error or requirement channel. Keep the complete checked channel; imported unsafe-assertion lint has its own identity. Replay [example: main.vibe:82:10; error](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/lsrules.fail/main.vibe). | 38 | [Rule chapter](007-tooling.md) |
| interim `EK4811` | off by default (warning when enabled): legacy compiler compatibility — `any` or `unknown` enters an Effect channel. Legacy optional port of the imported error-context rule; default off. Replay [example: main.vibe:87:9; error](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/lsrules.fail/main.vibe). | 38 | [Rule chapter](007-tooling.md) |
| interim `EK4814` | warning: legacy compiler compatibility — a `Schema` class overrides its constructor. Decoding invokes the override. Move work intended only for explicit construction to a factory function. This interim warning cannot appear in `vibe.severities`. The imported counterpart is `EK3883`. Replay [example: main.vibe:101:3](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/lsrules.fail/main.vibe). | 38 | [Rule chapter](007-tooling.md) |
| interim `EK4815` | warning: legacy compiler compatibility — an Effect value is thrown as an Effect failure. Throw the intended error value or use `try` to execute the Effect; imported lint has its own identity. Replay [example: main.vibe:112:9; error](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/lsrules.fail/main.vibe). | 4, 38 | [Rule chapter](007-tooling.md) |
| interim `EK4817` | off by default (warning when enabled): legacy compiler compatibility — `instanceof` tests a `Schema` class rather than schema membership. Use `Schema.is`; the optional legacy port defaults off. Replay [example: main.vibe:107:10; error](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/lsrules.fail/main.vibe). | 38 | [Rule chapter](007-tooling.md) |
| interim `EK4840` | off by default (warning when enabled): legacy compiler compatibility — an Option pipeline can be converted to legacy extension-method syntax. Keep native Option calls or accepted matching syntax; do not introduce unsupported extension methods. Replay [example: main.vibe:5:54; warning](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/tsforms-option/main.vibe). | 6, 34 | [Rule chapter](007-tooling.md) |
| interim `EK4601` | error: legacy compiler compatibility — `await` before a call returning an Effect in plain code. Example: `function run() { return await Effect.succeed(1) }`. Native async functions retain JavaScript `await`; effect code rejects it with `EK0102`. | 1, 5 | [Running Effects](002-running.md) |
| interim `EK4409` | warning: legacy compiler compatibility — a legacy Effect function returns a call of a value typed `any`. Ordinary return types retain TypeScript's treatment of `any`; use `try` to obtain an Effect's success value. Replay [example: main.vibe:13:10; error; also EK0403](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/any-call-error-recovery.fail/main.vibe). | 1, 3 | [Rule chapter](001-functions.md) |
| interim `EK4838` | error: legacy compiler compatibility — legacy ownership analysis sees a `Fiber` leave its fork region. Fibers may be returned or stored; only the parent/Scope lifetime governs interruption. The historical restriction is not normative. Replay the [stale-warning editor regression](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelang/fork_escape_test.go). | 17 | [Rule chapter](002-running.md) |
| interim `EK2115` | error: legacy compiler compatibility — the stock TypeScript mapper sees an Effect-running call in a legacy factory's call-time body. The accepted language chooses function kind from its keyword; this mapper compatibility check still affects existing projections and is retained until coordinated retirement. The stock-TypeScript projection host reports this compatibility path. Example: `const make = (): Effect.Effect<number> => { Effect.log("building"); return () => 1 }`; [mapper example: factory-call](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangmapper/diagnostic_appendix_hosts_test.go). | 1 | [Rule chapter](001-functions.md) |
| interim `EK4612` | error: legacy compiler compatibility — `join` appears inside a legacy hatch body. Hatches are retired; put `join` in effect code. The stock-TypeScript projection host reports this compatibility path. Example: `function f(fiber: Fiber.Fiber<number>) { return sync(() => join fiber) }`; [mapper example: join-hatch](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangmapper/diagnostic_appendix_hosts_test.go). | 6, 17 | [Rule chapter](002-running.md) |
| interim `EK4819` | retired editor repair identity; no automatic repair is offered and ordinary TypeScript emits no such diagnostic | 34, 38 | [Rule chapter](007-tooling.md) |
| interim `EK4820` | retired editor repair identity; no automatic repair is offered and ordinary TypeScript emits no such diagnostic | 34, 38 | [Rule chapter](007-tooling.md) |
| interim `EK9209` | error: a legacy layer setup statement follows a member. Use an explicit Layer constructor; this is the unchanged setup-order compatibility check. Replay [example: main.vibe:12:3](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/decl-layer-order.fail/main.vibe). | 11 | [Compatibility identity examples](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelang/diagnostic_compatibility_identity_test.go) |
| interim `EK9211` | error: a legacy runner or automatic wiring site lacks a required provider. Provide and run the Effect explicitly. EK3201 belongs only to the Effect version pin. Replay [example: main.vibe:28:21](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/ek3201-runner-services.fail/main.vibe). | 24, 26 | [Compatibility identity examples](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelang/diagnostic_compatibility_identity_test.go) |
| interim `EK9214` | error: a service key is called with arguments in the legacy service lowering. Read the implementation before calling it. EK3007 belongs only to configuration keys and values. Replay [example: main.vibe:13:13](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/vibelang/cases/service-key-call-arguments.fail/main.vibe). | 9, 30 | [Compatibility identity examples](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelang/diagnostic_compatibility_identity_test.go) |
| interim `EK9005` | error: the stock-TypeScript projection cannot choose a lowering from written types. Its fatal refusal keeps the former mapper behavior; native editor advice retains EK9100. [mapper example: form-choice](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangmapper/diagnostic_appendix_hosts_test.go). | 34 | Add the requested annotation or compile with the native compiler. |
| interim `EK9006` | error: the stock-TypeScript projection cannot prove a data-method receiver or access form. Native editor annotation suggestions retain EK9101. [mapper example: data-method](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/vibelangmapper/diagnostic_appendix_hosts_test.go). | 34 | Add the requested receiver type or call the module function explicitly. |
| interim `EK9007` | error: the stock-TypeScript mapper encounters an effect `try` outside effect code. Move it into an effect function or block. | 5 | [Running Effects](002-running.md) |
| interim `EK9100` | warning: the native editor reports a callable that needs an explicit annotation for its inferred lowering. It is absent from ordinary compiler diagnostics. Example: an inferred callable whose projection needs an explicit Effect return type; [editor form example](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/ls/inferred_form_session_test.go). | 34 | Write the annotation explicitly; the fatal projection identity is EK9005. |
| interim `EK9101` | suggestion: the native editor reports the checker’s receiver type for a data-method access. Example: an inferred receiver at `todos.map()`; [editor receiver example](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/ls/inferred_receiver_session_test.go). | 34 | Write the receiver annotation explicitly; the fatal projection identity is EK9006. |

For example, `effect function bad(): number!! { throw new Bad() }`, with `error Bad`, fails ordinary Effect return-type checking: its error type is `Bad`, rather than `never`. `effect function run() { return try succeed(1) }` is valid and gives `Success(1)`. Removing the old statement warning never permits skipping an infallible Effect.


The compiler also prints `EK0204`, a compiler gap rather than a language rule. Where it still compiles a `do` to a function (a parameter default, a declaration in a for-loop initializer, a `for` loop's test and update, a class member, a `case` test, an optional chain, and the `catch` expressions, `throw` expressions and `fork` it writes as functions), it rejects a `return`, `var`, jump, `await` or `yield` that would leave the `do`. The admitted completions keep the meaning [Running Effects](002-running.md#parameter-defaults) gives; ordinary placement and early-error rules still apply. The compiler moves supported identifier defaults for plain, async and effect callables. For example, `function f(x = do { return null }) {}` returns `null` from `f`, and `effect function f(x = do { return null }) {}` returns an Effect that succeeds with `null`. Native generators and unsupported parameter patterns can still report `EK0204`. The code retires when the compiler lowers those positions.

| Code | Rule | VIP | Chapter |
| --- | --- | --- | --- |
| `EK0204` | compiler gap, not a language rule: a `return`, `var`, jump, `await` or `yield` that would leave a `do` the compiler still compiles to a function; admitted completions keep VIP-2’s meaning | 2 | [Running Effects](002-running.md#do-expressions) |

The existing migration diagnostics retain their emitted codes until the compiler and documentation move together. They select repairs; they do not change the omitted-slot or service rules. A release number in a row names a past release whose behaviour the diagnostic reports: the 0.0.10 release, for example, read a block after an Effect dual as the dual's program by look-ahead.

| Code | Rule | VIP | Chapter |
| --- | --- | --- | --- |
| `EK1023` | transitional error: a block after an Effect dual that `0.0.10` ran as the dual's program, where appending it as the last argument type-checks with changed meaning; the versioned dual migration reports it instead of a duplicate `EK1101` and keeps the original argument position | 11, 34 | [Configuration and tooling](007-tooling.md#compiler-and-tooling-requirements) |
| `EK4853` | warning: migration of an omitted requirement slot: write the previously inferred requirements explicitly, or omit the whole return annotation to infer the contract | 3 | [Configuration and tooling](007-tooling.md#compiler-and-tooling-requirements) |
| `EK4854` | warning: migration of the retired abstract-class service spelling to a `service` declaration, retaining its contract and key | 9 | [Configuration and tooling](007-tooling.md#compiler-and-tooling-requirements) |
| `EK4855` | warning: preserving migration of a service's cached `static readonly default` to an equivalent native `Context.Service` class; retain its key, eager initialization, cached identity, field and type reads, mutable shape members and missing-provider failure, or refuse | 9 | [Configuration and tooling](007-tooling.md#compiler-and-tooling-requirements) |
| `EK4856` | warning: a type use resolves to the retired global `Effect<A, E, R>` alias; write `A!E!R` or `Effect.Effect<A, E, R>`; local and imported types are unchanged | 3, 14, 34 | [Configuration and tooling](007-tooling.md#compiler-and-tooling-requirements) |
| `EK4857` | error: an immediate written `infer` channel in the [legacy return-slot set](001-functions.md#legacy-written-infer-return-slots); replaces `TS1338` for the same occurrence while the migration exists, preserving independent native errors; write the inferred channel type, or, only on an explicitly `effect`-marked callable with every channel `infer`, omit the annotation if preservation is proved | 3 | [Effect types](001-functions.md#the-aer-type-shorthand) |

An abstract class retains ordinary TypeScript class semantics until explicitly migrated. A legacy cached service default retains the native service and static field semantics described above; adoption of a Reference factory is an explicit semantic change.

### Imported lint codes

The normative [`lint-codes.json`](https://github.com/smithersai/vibelang/blob/main/docs/design/inventory/lint-codes.json) and this table are generated by `node docs/tools/lint-codes.mjs --write` from the vendored [`UPSTREAM`](https://github.com/smithersai/vibelang/blob/1ac0a8445f6577b0d679a575c30fc0e1915e9347/typescript/tsc/internal/effecttsgo/UPSTREAM) pin (VIP-38). [Tooling](007-tooling.md) defines severity precedence and the append-only `EK38` allocation. The decimal suffix grows past two digits when necessary; removed rule names keep their reserved codes. Codes compare as whole strings, so `EK3810` and `EK38100` are distinct; no `EK39xx` block is reserved, because that block belongs to VIP-39.

<!-- lint-codes:start: generated by docs/tools/lint-codes.mjs; do not edit -->

Imported rules from `@effect/tsgo@0.57.0` (commit `999942fa41462eb46dfcb2d718e7671db8e14156`).

| Code | Rule | VIP | Chapter | Default severity |
| --- | --- | --- | --- | --- |
| `EK3802` | `effecttsgo/abortControllerInEffect` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3803` | `effecttsgo/acquireReleaseDisposable` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3804` | `effecttsgo/allOfMapToForEach` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3805` | `effecttsgo/anyUnknownInErrorContext` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3806` | `effecttsgo/apiStabilityLeak` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3807` | `effecttsgo/asyncFunction` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3808` | `effecttsgo/catchAllTagDispatchToCatchTag` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3809` | `effecttsgo/catchAllToMapError` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3810` | `effecttsgo/catchChainToFirstSuccessOf` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3811` | `effecttsgo/catchConditionalRefailToCatchIf` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3812` | `effecttsgo/catchDieToOrDie` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3813` | `effecttsgo/catchIfTagToCatchTag` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3814` | `effecttsgo/catchRefailToTapError` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3815` | `effecttsgo/catchTagToCatchReason` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3816` | `effecttsgo/catchToIgnore` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3817` | `effecttsgo/catchToOrElseSucceed` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3818` | `effecttsgo/catchUnfailableEffect` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3819` | `effecttsgo/classSelfMismatch` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3820` | `effecttsgo/cryptoRandomUUID` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3821` | `effecttsgo/cryptoRandomUUIDInEffect` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3822` | `effecttsgo/deterministicKeys` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3823` | `effecttsgo/duplicatePackage` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3824` | `effecttsgo/effectDoNotation` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3825` | `effecttsgo/effectFnIife` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3826` | `effecttsgo/effectFnImplicitAny` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3827` | `effecttsgo/effectFnOpportunity` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3828` | `effecttsgo/effectGenUsesAdapter` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3829` | `effecttsgo/effectInFailure` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3830` | `effecttsgo/effectInVoidSuccess` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3831` | `effecttsgo/effectMapFlatten` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3832` | `effecttsgo/effectMapVoid` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3833` | `effecttsgo/effectSleepZeroToYieldNow` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3834` | `effecttsgo/effectSucceedWithVoid` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3835` | `effecttsgo/errorPayloadShadowsName` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3836` | `effecttsgo/experimentalApiUsage` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3837` | `effecttsgo/extendsNativeError` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3838` | `effecttsgo/flatMapConditionalToFilterOrFail` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3839` | `effecttsgo/flatMapIgnoredParamToAndThen` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3840` | `effecttsgo/flatMapToMap` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3841` | `effecttsgo/flatMapToTap` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3801` | `effecttsgo/floatingEffect` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3842` | `effecttsgo/floatingEffectInVitest` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3843` | `effecttsgo/genericEffectServices` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3844` | `effecttsgo/globalConsole` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3845` | `effecttsgo/globalConsoleInEffect` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3846` | `effecttsgo/globalDate` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3847` | `effecttsgo/globalDateInEffect` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3848` | `effecttsgo/globalErrorInEffectCatch` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3849` | `effecttsgo/globalErrorInEffectFailure` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3850` | `effecttsgo/globalFetch` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3851` | `effecttsgo/globalFetchInEffect` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3852` | `effecttsgo/globalRandom` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3853` | `effecttsgo/globalRandomInEffect` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3854` | `effecttsgo/globalTimers` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3855` | `effecttsgo/globalTimersInEffect` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3856` | `effecttsgo/instanceOfSchema` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3857` | `effecttsgo/layerMergeAllWithDependencies` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3858` | `effecttsgo/lazyEffect` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3859` | `effecttsgo/lazyPromiseInEffectSync` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3860` | `effecttsgo/leakingRequirements` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3861` | `effecttsgo/mapSomeToAsSome` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3862` | `effecttsgo/matchEffectToMapBoth` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3863` | `effecttsgo/matchEffectToMatch` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3864` | `effecttsgo/missedPipeableOpportunity` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3865` | `effecttsgo/missingEffectContext` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3866` | `effecttsgo/missingEffectError` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3867` | `effecttsgo/missingEffectServiceDependency` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3868` | `effecttsgo/missingLayerContext` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3869` | `effecttsgo/missingPipeableSignature` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3870` | `effecttsgo/missingReturnYieldStar` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3871` | `effecttsgo/missingStarInYieldEffectGen` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3872` | `effecttsgo/multipleCatchTag` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3873` | `effecttsgo/multipleEffectProvide` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3874` | `effecttsgo/nestedEffectGenYield` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3875` | `effecttsgo/newPromise` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3876` | `effecttsgo/newSchemaClass` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3877` | `effecttsgo/nodeBuiltinImport` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3878` | `effecttsgo/nonObjectEffectServiceType` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3879` | `effecttsgo/obsoleteMatchImport` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3880` | `effecttsgo/obsoleteSchemaImport` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3881` | `effecttsgo/optionMatchToFromOption` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3882` | `effecttsgo/outdatedApi` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3883` | `effecttsgo/overriddenSchemaConstructor` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK3884` | `effecttsgo/preferBarrelImport` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3885` | `effecttsgo/preferEffectArray` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3886` | `effecttsgo/preferEffectRecord` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3887` | `effecttsgo/preferEffectString` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3888` | `effecttsgo/preferNamespaceImport` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3889` | `effecttsgo/preferSchemaOverJson` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3890` | `effecttsgo/preferSchemaTaggedError` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3891` | `effecttsgo/preferSchemaTypeProperty` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3892` | `effecttsgo/preferSucceedSomeOrNone` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3893` | `effecttsgo/preferTypedSchemaDecoder` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3894` | `effecttsgo/preferUnsafeConstructor` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3895` | `effecttsgo/processEnv` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3896` | `effecttsgo/processEnvInEffect` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK3897` | `effecttsgo/promiseInEffectSuccess` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK3898` | `effecttsgo/provideLayerSucceedToProvideService` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK3899` | `effecttsgo/raceFirstWithSleepToTimeout` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38100` | `effecttsgo/redundantMapError` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38101` | `effecttsgo/redundantOrDie` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38102` | `effecttsgo/redundantSchemaTagIdentifier` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38103` | `effecttsgo/returnEffectInGen` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38104` | `effecttsgo/runEffectInsideEffect` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38105` | `effecttsgo/runOfExitToRunExit` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38106` | `effecttsgo/schemaClassMissingBrand` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38107` | `effecttsgo/schemaClassObjectLiteral` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK38108` | `effecttsgo/schemaLiteralNonFinite` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK38109` | `effecttsgo/schemaNumber` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38110` | `effecttsgo/schemaOpaqueInstanceMember` | 38 | [Tooling](007-tooling.md) | `error` |
| `EK38111` | `effecttsgo/schemaStructWithTag` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38112` | `effecttsgo/schemaSync` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK38113` | `effecttsgo/schemaSyncInEffect` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38114` | `effecttsgo/schemaUnionOfLiterals` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK38115` | `effecttsgo/scopeInLayerEffect` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK38116` | `effecttsgo/serviceNotAsClass` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK38117` | `effecttsgo/strictBooleanExpressions` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK38118` | `effecttsgo/strictEffectProvide` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK38119` | `effecttsgo/syncToSucceed` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38120` | `effecttsgo/timeoutCatchTagToTimeoutOrElse` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38121` | `effecttsgo/tryCatchInEffectGen` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38122` | `effecttsgo/unknownInEffectCatch` | 38 | [Tooling](007-tooling.md) | `warning` |
| `EK38123` | `effecttsgo/unnecessaryArrowBlock` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK38124` | `effecttsgo/unnecessaryEffectGen` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38125` | `effecttsgo/unnecessaryFailYieldableError` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38126` | `effecttsgo/unnecessaryPipe` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38127` | `effecttsgo/unnecessaryPipeChain` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38128` | `effecttsgo/unnecessaryTypeofType` | 38 | [Tooling](007-tooling.md) | `suggestion` |
| `EK38129` | `effecttsgo/unsafeEffectTypeAssertion` | 38 | [Tooling](007-tooling.md) | `off` |
| `EK38130` | `effecttsgo/unstableApiUsage` | 38 | [Tooling](007-tooling.md) | `warning` |

<!-- lint-codes:end -->

The old lint warning `EK4843` is retired; its entry-point warning is retired and will never be reassigned. Under VIP-26 an exported lexical `main` keeps its ordinary binding, with no entry warning or declaration-changing manual change.

## Appendix C. Denied and open VIPs

### Denied VIPs

A denied VIP is not part of the language. Each records what was proposed and why it was denied.

| VIP | Denied | Instead |
| --- | --- | --- |
| [8](../vips/0008-using-denied.md) | special syntax for Effect resources (`using` with Effect meaning, a `scoped` keyword) | `using` is TypeScript's; Effect resources use `scoped(effect { … })` |
| [10](../vips/0010-service-call-shorthand-denied.md) | the `Users.find(id)` shorthand | `try (try Users).find(id)` |
| [11](../vips/0011-trailing-blocks-denied.md) | trailing blocks, `f(x) { … }` | `f(x, () => { … })`, `f(x, effect () => { … })` or `f(x, effect { … })`, as the proven legacy lowering chooses; refuse an unproved choice (VIP-11) |
| [24](../vips/0024-wire-denied.md) | `wire`, automatic layer composition | Effect's `Layer.provide` and `Layer.provideMerge` |

[VIP-25](../vips/0025-inline-modules-denied.md) is superseded by accepted [VIP-40](../vips/0040-module-declarations.md): named top-level `module` declarations are TypeScript escapes. Its denial is historical.

### Open VIPs

Listed for a future decision; not part of the language.

| VIP | Title |
| --- | --- |
| [35](../vips/0035-handlers-open.md) | Effect handlers (`control`, `handle`, `resume`, `abandon`) |
| [36](../vips/0036-manifest-open.md) | The declaration manifest |
| [37](../vips/0037-effectify-the-universe-open.md) | Effectify the universe |
| [42](../vips/0042-vibelang-in-ts-files-open.md) | VibeLang in `.ts` files |

VIPs 55 to 72, the built-in set, were accepted optimistically on 2026-11-09 and are open again since 2026-11-11; the [VIPs index](../vips/README.md#open) lists them. What is built from them is experimental, and each one's Status line says what exists and how to opt in.

Accepted [VIP-55](../vips/0055-durable-tasks-workflows.md) defines durable tasks and workflows. [VIP-57](../vips/0057-workers-remote.md) defines typed workers. See the [VIP index](../vips/README.md) for the status of other proposals.

## Appendix D. Flipping pending examples

A VibeLang example the compiler does not yet pass starts with `// compiler-gap: pending VIP-N`, and every Effect TypeScript example that names functions it doesn't declare starts with `// fragment`. The snippet checker reports a `compiler-gap` block as a known gap, not a failure.

[Documentation check isolation and retained compiler logs](https://github.com/smithersai/vibelang/blob/main/CONTRIBUTING.md#test-your-change).

To check the specification's examples:

```sh
bun docs/tools/check-snippets.ts --root docs/design/src
```

When the compiler implements VIP-N:

1. Run the command above. A block whose marker is stale fails with "Stale compiler-gap marker; remove it": the compiler reports no code beyond the block's `// expect-error:` header, apart from names the block doesn't declare. The checker reads expected codes only from that header, not from trailing comments, so a stale result alone proves nothing about the codes a block's comments promise: `effect function u(): (number!!) | (string!!) { return 1 }   // EK0106` reports stale while the compiler prints no diagnostic for it.
2. Write every code the block's comments promise in an `// expect-error:` header, such as `// expect-error: EK0103, EK0106`, a syntax error's code included, and rerun. Delete the block's `// compiler-gap: pending VIP-N` line only if it still passes. If the block only names functions it doesn't declare (`fetchUser`), declare them in the block or a page fixture, or mark it `// fragment`.
3. The snippet step of the merge queue's gate runs the command above on every change, so a stale marker fails the gate, and so does a marker on a block marked as a fragment, which is never checked.
4. To make an Effect TypeScript example checked, replace `// fragment` with the declarations it needs; the checker compiles ```` ```ts effect ```` blocks as comparisons.

## Appendix E. Shipped `@throws` and `@rethrows` annotations

These are the annotations [Thrown types](003-failures.md#thrown-types) refers to. VibeLang ships the intrinsic global annotations and the thunk annotations of VIP-4's two wrappers. An npm signature uses the library rows below only when it carries the annotation; the inventory does not supply package trust. Every other callback parameter of any function, Effect's and the globals' alike, `LazyArg` included, is a function type with no `@throws`, so it admits only non-throwing functions: `sync(() => parse(s))` is an error; use `Effect.try`.

| Function | Annotation |
| --- | --- |
| `JSON.parse` | `@throws {SyntaxError}` |
| `TextDecoder.prototype.decode` | `@throws {TypeError}`, except `@throws {never}` when the receiver is `new TextDecoder(…)`, or a `const` whose initializer is one, and its options argument is absent or an object literal with no spread and no computed key other than a string or number literal, whose `fatal` property, if any, is written `fatal: false`. The Encoding standard throws `TypeError` from `decode` only when the decoder's error mode is fatal, which `fatal: true` sets; any other decoder replaces malformed input with U+FFFD |
| `Math.max`, `Date.now`, `Option.some` | `@throws {never}` |
| `Schema.decodeUnknownSync`, `Schema.decodeSync` | `@throws {never}`: they only build a decoder |
| the constructors of `Data.TaggedError` and `Data.taggedEnum` variants: `new NotFound({ id })`, `Delivery.Sent({ … })` | `@throws {never}` |
| the constructor of `Schema.TaggedError`: `new Invalid({ … })` for a `schema error` | `@throws {never}`, as for `error` and `data`: a bad field at construction throws a plain `Error`, a defect: `effect { throw new Invalid({ name: "" }) }` dies |
| the decoder that `Schema.decodeUnknownSync(schema)` or `Schema.decodeSync(schema)` returns | `@throws {SchemaError}` |
| the thunk of `Effect.try` and `tryPromise`, in either form: the function argument, or the `try` property of the options argument | `@throws {unknown}`: the wrapper makes a throw a failure. The options form's `catch` callback has no `@throws`. `promise`'s thunk has no `@throws`, so it admits only a thunk that throws `never` |
| `Array.prototype.map`, `.forEach`, `.filter`, `.find`, `.some`, `.every`, `.sort` | `@throws {never} @rethrows callbackfn` (`sort`: `@rethrows compareFn`) |
| `Array.prototype.reduce` | without `initialValue`: `@throws {TypeError} @rethrows callbackfn` (`[].reduce(f)` throws); with `initialValue`: `@throws {never} @rethrows callbackfn` |
| `Array.from` | `@throws {never} @rethrows mapfn` |
| the data-last overload of every dual export of effect 4.1.1: `map(f)`, `retry(p)`, `catchTag(t, h)` | `@throws {never}`: it only builds a function |
| `new Promise(executor)` | `@throws {never}`, no `@rethrows`: a throw in the executor rejects the Promise, as in JavaScript; it never throws at the construction site |
| the `executor` parameter's call signature | `@throws {unknown}`: it admits a throwing executor, whose throw becomes the rejection, not part of the constructor's thrown type |

In a `.ts` file, `setTimeout` does not rethrow, because it stores the callback; in a `.vibe` file it is a banned platform global ([Services](005-services.md#the-platform-standard-library)). The array annotations attach to every `lib.d.ts` call signature of the named method, on `Array<T>` and `ReadonlyArray<T>` alike; a tuple uses `Array<T>`'s. An Effect function's data-first overload returns an Effect and is effectful; its data-last overload returns a function and is non-effectful. When that signature carries `@throws {never}`, `fetchUser(id).pipe(Effect.map(toDto), Effect.retry(policy))` passes the thrown-type rule; inferred-argument `EK4802` warnings still apply. Their callbacks have no `@throws`. A library declares the same tags in its own declarations:

```ts
/** @throws {never} @rethrows f */
export declare function each<T>(xs: readonly T[], f: (x: T) => void): void
```

`Schema.decodeUnknownSync(User)` and `Schema.decodeSync(User)` only build decoders and throw nothing; calling either decoder throws `SchemaError` on invalid input.

Reachability quantifies over the selected signature's receiver and parameter types; a safe literal or local range check does not change that signature's thrown type. Thus `toFixed(2)` and `repeat(81)` retain `RangeError` and use `Effect.try`, while `padStart` and `padEnd` have own thrown type `never`: their `ToLength` conversion clamps nonpositive counts, with resource limits still implicit.

Every remaining global is annotated by a generator; the same generator records proposed annotations for effect 4.1.1 non-Effect exports, without granting those library signatures an implicit contract: `@throws {never}` only when its source has no `throw` reachable from well-typed input, a named class when one is known (`SchemaError`), otherwise `@throws {unknown}`. The normative [`throws.json`](https://github.com/smithersai/vibelang/blob/main/docs/design/inventory/throws.json) is generated by `node docs/tools/throws-inventory.mjs --write`. It records the bundled TypeScript lib version and every input file's hash, the exact Effect package version and hashes of its declarations and shipped `dist` sources. Every entry is keyed by `module`, `declaration`, `kind` and `signature`, with `ownThrows`, `rethrows`, `callbacks` and `returns` contracts; non-callable values have `ownThrows: null`. Native argument-validation contracts follow [Implicit and tracked built-in throws](003-failures.md#implicit-throws); source analysis follows imported helpers and constructors, separates returned function bodies and treats incomplete proofs as `unknown`. Function-type callbacks admit `never` by default, while the explicit wrapper thunks, Promise executor and rethrowing parameters carry their admitted thrown type. Native proofs use finite sets of known methods; unmodeled APIs remain `unknown`. Iterable protocol hooks are implicit for `Array.from(it)`, `new Map(it)` and `new Set(it)`. Numeric `dual` arities distinguish a data-last factory, whose own thrown type is `never`, from a full invocation of its body; the returned callable keeps that body's contract. Dynamic arity predicates need a separate proof and stay conservative. `Effect.catchTag`'s data-last factory has thrown type `never`; its shipped selector only tests `isEffect`. The JavaScript `dist` files erase parameter types, so scalar-call proofs require known safe arguments or an intrinsic that accepts every value. Unresolved iterator protocols, disposal, tagged-template calls and computed method keys remain `unknown` rather than a guessed `never`. A TypeScript or Effect bump regenerates this artifact; `node --test docs/tools/throws-inventory.test.mjs` rejects stale output. An npm signature follows the single external-callable rule in chapter 003: its written annotation, or `unknown` without one, subject to the ordinary effectful-return rule. Source-analysis inventory entries do not override that rule. `@throws` and `@rethrows` attach to a call signature, as TypeScript attaches JSDoc to each overload, so a returned function's contract sits on its own signature:

```ts
import type { Schema } from "effect"

export declare function decodeUnknownSync<T>(s: Schema.Decoder<T>): {
  /** @throws {Schema.SchemaError} */ (input: unknown): T
}
```

## Appendix F. Theorems and proofs (VIP-43)

**Outside the supported alpha.** VIP-43 remains outside the alpha's core supported set.

Source: [VIP-43](../vips/0043-theorems.md), accepted 2026-11-07. The rules below are part of the language. The compiler implements theorems, spec functions and proof blocks, and reports `EK4302` to `EK4311` and `EK4314` for them; it reports rule 4301 as `EK4302` until the interim `EK4301` is renumbered ([Details](#details)). `vibelang prove` reports rules 4312 and 4313 in step 1, proves the roots, runs the audit of [Steps](#steps), step 6, and reports `EK4315` to `EK4319`. The compiler and the language server do not report rules 4312 and 4313 yet: a function with a proof block compiled before those rules had a check, and the ordinary compile keeps accepting such code until the two rules are turned on there. It writes to the proof directory that `vibe.proofDir` names ([Configuration](#configuration)). One part is not implemented yet: the [TypeScript projection](#typescript-projection) erases proof forms instead of rewriting them.

A theorem states a fact about plain functions for every input in the [model](#the-trust-boundary). `vibelang prove` proves it by lowering the source to [LemmaScript](https://github.com/midspiral/LemmaScript)'s annotated TypeScript and running LemmaScript's `lsc` with the Dafny verifier. All proof syntax erases: compiled JavaScript and declarations are the same as for the program without it.

```text
export function clamp(x: number, lo: number, hi: number): number {
  if (x < lo) return lo
  if (x > hi) return hi
  return x
}

theorem clampInRange(x: number, lo: number, hi: number) {
  assume(lo <= hi)
  const result = clamp(x, lo, hi)
  assert(lo <= result && result <= hi)
}
```

```text
$ vibelang prove
proved  clampInRange  src/clamp.vibe:7
1 proved, 0 not proved, 0 trusted.
Model: number is an unbounded integer: NaN, infinities, -0, fractions and the 2^53 limit are outside these proofs.
Verified by LemmaScript 0.6.6 (MIT, Midspiral, https://github.com/midspiral/LemmaScript) with Dafny 4.11.0.
```

Proofs are about integers. LemmaScript has an integer model of `number` and no floating-point model, so `vibelang prove` proves facts in that model and prints the `Model:` line on every run; the [trust boundary](#the-trust-boundary) lists what the model leaves out. Restricting theorems to `bigint` would reject most code that uses `number`.

### Forms

| Form | Means | Section |
| --- | --- | --- |
| `theorem name(params) { … }` | A fact that holds for every value of `params` in the [model](#the-trust-boundary) of their types | [Theorems](#theorems) |
| `spec function f(…) { … }` | A checked function that only proofs call; erased | [Spec functions](#spec-functions) |
| `proof { … }` | Proof statements at that point of a plain function; erased | [Proof blocks](#proof-blocks) |
| `assume(P)` | A hypothesis of a theorem, or a precondition of a function | [Proof statements](#proof-statements) |
| `assert(Q)` | A fact to prove at that point | [Proof statements](#proof-statements) |
| `ensures((r) => Q)` | A postcondition: `Q` holds for every value `r` the function returns | [Proof blocks](#proof-blocks) |
| `invariant(P)` | A loop invariant | [Proof blocks](#proof-blocks) |
| `decreases(E)` | A termination measure for a loop or a recursive function | [Proof blocks](#proof-blocks) |
| `declare function f(…): R` | A pure trusted function: proofs never check it and assume only that equal arguments give equal results | [Trusted functions](#trusted-functions) |

The numbers in parentheses below, such as (4304), are the rules in [Details](#details). The VibeLang examples use `text` blocks.

### Syntax

Three contextual keywords start the new forms. Each is a keyword only before the tokens listed, on the same line, and an identifier everywhere else. The productions are [TheoremDeclaration](#theoremdeclaration), [SpecFunctionDeclaration](#specfunctiondeclaration) and [ProofBlock](#proofblock).

| Word | Keyword when followed by | Where |
| --- | --- | --- |
| `theorem` | a `BindingIdentifier` other than `as`, `satisfies` or `is`, then `(` or `<` | where a TypeScript declaration can start: a `StatementListItem`, or after `export`, `export default`, `declare` or `effect` |
| `spec` | `function`, `async function` or `effect function` | the same |
| `proof` | `{` | where a `Statement` can start |

The excluded names keep `theorem as T`, `theorem satisfies T` and the VIP-7 test `theorem is P` as expressions, as for [EffectShorthand](#effectshorthand). A keyword is written without Unicode escapes: an escaped spelling before these tokens is TypeScript's `TS1260`, as for `effect`. Every form these rules recognize is invalid TypeScript today, so no existing program changes meaning. A line break after the word keeps the TypeScript reading:

```text
theorem t(x: number) { }      a theorem
theorem as T                  a type assertion: `as` is excluded
theorem                       an expression statement, then the call t(x)
t(x)
spec function f() { }         a spec function
proof { assert(ok) }          a proof block
proof                         an expression statement, then a block
{ }
proof: { }                    a labeled block
```

A recognized form in the wrong place is a placement error, not a parse error: `export theorem t() { }` is rule 4302, a `theorem` inside a function body is rule 4301, and `if (c) proof { }` is rule 4304.

#### Names and placement

`theorem` and `spec function` declarations are statements of a module's top level in a `.vibe` or `.vibex` file (4301). They can't be exported (4302), so no other module or package depends on one; a theorem can still sit in any module that imports the functions it states facts about. A predicate that several modules' theorems need is an exported plain function, which every proof can call.

`theorem T` and `spec function f` declare `T` and `f` in the module's value scope, as a function declaration does: a duplicate is TypeScript's duplicate-declaration error (`TS2393` or `TS2300`), and they shadow and are shadowed as functions are. Every reference to a theorem is rule 4310: in an expression, in a type query such as `typeof T`, or in an export specifier. `noUnusedLocals` never reports a theorem, and reports a spec function that nothing references, as it reports a function. `noUnusedParameters` reports a theorem parameter that nothing names (`TS6133`), as for a function.

#### Proof contexts

A theorem body and a proof block are proof contexts. A proof context runs nothing.

#### Proof statements

In a proof context, an expression statement whose expression is a call with an unparenthesized identifier callee spelled `assume`, `assert`, `ensures`, `invariant` or `decreases`, with no type arguments and no optional chaining, is a proof statement. Syntax decides: the statement is a proof statement whatever binding of that name is in scope. A Unicode escape in the name, a member callee such as `console.assert(x)`, or a call inside a larger expression is an ordinary call. Outside proof contexts the five names are ordinary names, so a project's own `assert` keeps working.

| Statement | Argument | Checked as |
| --- | --- | --- |
| `assume(P)` | one verification expression | `P` must be assignable to `boolean` |
| `assert(Q)` | one verification expression | `Q` must be assignable to `boolean` |
| `ensures((r) => Q)` | one arrow with one identifier parameter and an expression body | `r` has the function's written return type; `Q` must be assignable to `boolean` |
| `invariant(P)` | one verification expression | `P` must be assignable to `boolean` |
| `decreases(E)` | one verification expression | `E` must be assignable to `number \| bigint` |

The type errors are TypeScript's: a non-boolean argument is `TS2345`, a missing or extra argument `TS2554`, as for a call to a function with these parameter types. This version has no proof tactics. In a proof context `by` is reserved: a second argument to `assert`, such as `by.induction(xs)`, and any other reference to `by` are rule 4307.

### Theorems

```text
function sum(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs[0] + sum(xs.slice(1))
}

theorem sumNonNegative(xs: readonly number[]) {
  assume(xs.every((x) => x >= 0))
  assert(sum(xs) >= 0)
}
```

#### Header

A theorem's parameters are its universally quantified variables. Each parameter is a plain identifier with a type annotation. A missing annotation, an optional (`x?`), rest, defaulted or destructured parameter, a `this` parameter, and a return type annotation are rule 4303. Type parameters are allowed: `theorem reverseKeepsLength<T>(xs: readonly T[]) { … }`. A theorem has no overloads (4302).

#### Body

A theorem body holds, in order:

1. Zero or more `assume(P)` statements: the hypotheses.
2. One or more of these statements, at least one of them an `assert`:
   - `assert(Q)`;
   - `const x = E` or `const x: T = E`, one identifier and an initializer, used by a later statement;
   - `if (C) S` and `if (C) S else S`, where each `S` is one of these statements or a block of them.

Any other statement is rule 4305: `let`, a loop, `return`, `throw`, a nested function, an `assume` after the first other statement, or an expression statement other than a proof statement. A theorem with no `assert`, and a `const` that no later statement uses, are rule 4305 too: the lemma form drops an unused constant, and with it the preconditions of the calls in its initializer. A proof block there is rule 4304. `ensures`, `invariant` and `decreases` in a theorem are rule 4306. Every `E` and `C` is a [verification expression](#verification-expressions).

#### Meaning

For a theorem with parameters `x1 … xn`, hypotheses `H1 … Hm` and an `assert(Q)` under the `if` conditions `C1 … Ck`, the theorem states: for every `x1 … xn` in the model of their types, if `H1 … Hm` hold, then `C1 … Ck` imply `Q`. The condition of an `else` branch is the negation of its `if` condition. Each `const` stands for its initializer, after its own earlier constants are replaced. The theorem holds when every `assert` in it holds. When no input satisfies the hypotheses, every assertion holds and the theorem says nothing; `vibelang prove` does not detect contradictory hypotheses.

So `searchFinds` below states that every non-negative index `linearSearch` returns holds `target`:

```text
theorem searchFinds(xs: readonly number[], target: number) {
  const index = linearSearch(xs, target)
  if (index >= 0) assert(xs[index] === target)
}
```

A theorem body never runs. What a proof knows about each call in it depends on the callee's [kind](#transparent-functions-and-procedures).

### Spec functions

```text
spec function isSortedFrom(xs: readonly number[], i: number): boolean {
  proof {
    assume(0 <= i)
    decreases(xs.length - i)
  }
  return i + 1 >= xs.length || (xs[i] <= xs[i + 1] && isSortedFrom(xs, i + 1))
}
```

```text
theorem sortedSuffix(xs: readonly number[], i: number) {
  assume(0 <= i)
  assume(isSortedFrom(xs, i))
  assert(isSortedFrom(xs, i + 1))
}
```

A spec function is a [checked function](#proof-blocks) marked `spec`: only proofs call it, and it erases. Its body is [verified code](#the-verified-subset), not a proof context, and its contract is its leading proof block, as for any checked function. A spec function must be [transparent](#transparent-functions-and-procedures) (4314).

A spec function is referenced only from proof contexts and from other spec functions (4310). Its type parameters, parameters and return type follow plain functions.

### Proof blocks

A proof block holds proof statements at one point of a plain function. It is allowed only in the body of a checked function: a named `function` declaration or spec function at the top level of a `.vibe` or `.vibex` module that is not `effect`, `async` or a generator and has no overloads, at any depth of its blocks, loops and `switch` case clauses but not inside a nested function, arrow, class or object literal. Like a `let` declaration, a proof block is a statement of a block's statement list, never the whole body of an `if`, `else`, loop or labeled statement. A proof block anywhere else, including the module top level and another proof context, is rule 4304.

A proof block holds the theorem body statements: proof statements, `const`, `if` and blocks. Each `const` in a proof block is visible only in that block. What each proof statement may do depends on where the block is:

| Block | Allowed proof statements | Meaning |
| --- | --- | --- |
| The first statement of the function body, after any directive prologue: the function's leading proof block | `assume`, `ensures`, `decreases`, `assert` | `assume(P)`: a precondition. `ensures((r) => Q)`: a postcondition. `decreases(E)`: the recursion measure. `assert`: a fact at the start of the body |
| The first statement of the body block of a `while`, `for` or `for … of` loop: the loop's leading proof block | `invariant`, `decreases`, `assert` | `invariant(P)`: holds before every iteration and after the last. `decreases(E)`: the loop measure. A `do … while` loop has no leading proof block and is outside the subset (4313) |
| Any other proof block | `assert` | A fact at that point |

A proof statement elsewhere is rule 4306. `assume`, `ensures`, `invariant` and `decreases` are direct statements of their block, not inside its `if` statements (4306). `ensures` needs a written return type other than `void` and `undefined`, and its argument is an arrow with one identifier parameter, no type annotation and an expression body (4309).

```text
export function linearSearch(xs: readonly number[], target: number): number {
  proof {
    ensures((r) => r < xs.length)
    ensures((r) => r < 0 || xs[r] === target)
  }
  let i = 0
  while (i < xs.length) {
    proof {
      invariant(0 <= i && i <= xs.length)
      invariant(!xs.slice(0, i).includes(target))
      decreases(xs.length - i)
    }
    if (xs[i] === target) return i
    i += 1
  }
  return -1
}
```

The `every` form of the second invariant, `xs.slice(0, i).every((x) => x !== target)`, is accepted and means the same in the model, but Dafny 4.11.0 does not prove that the loop maintains it, with or without LemmaScript's `safe-slice`; it does prove the `includes` form above.

Inside a contract expression, a parameter denotes its value on entry to the function, and in `ensures` the arrow's parameter denotes the returned value. Anywhere else in a proof block, a name denotes its value when control reaches the block.

At run time a proof block is absent: a function compiles to the JavaScript it has without its proof blocks. No call checks a precondition at run time; a proof checks it only at calls from verified code.

### Verification expressions

The arguments of proof statements, and the initializers and conditions of `const` and `if` statements in proof contexts, are verification expressions. A verification expression is one of these forms (4311):

- an identifier; a numeric literal that the [number rule](#numbers) allows; a bigint or string literal; `true`, `false` or `undefined`;
- an array literal without spread or holes; an object literal whose properties are `name: E` or shorthand `name`;
- `(E)`, `E.name`, `E[E]`, and a call `F(E, …)` without spread, where `F` is an identifier or member expression;
- `!E`, `-E`, and `E op E` for `op` one of `*`, `+`, `-`, `<`, `<=`, `>`, `>=`, `===`, `!==`, `&&`, `||`;
- `Math.floor(A / B)`, the only place `/` appears;
- `E ? E : E`;
- `R.every(cb)` and `R.some(cb)`, where `R` has an array type and `cb` is an arrow `(x) => E` or `(x, i) => E` with identifier parameters and an expression body.

Every other form is rule 4311, including `==` and `!=`, `%`, `/` outside `Math.floor`, `null`, `??`, `?.`, template literals, `typeof`, `in`, `instanceof`, `as`, `satisfies`, the non-null `!`, bitwise and shift operators, `**`, assignment, `new`, `this`, any other arrow or function expression, and every VibeLang expression form.

Verified code compares only primitive values (4312). The primitive types are `number`, `bigint`, `string`, `boolean` and `undefined`, their literal types and unions of them; a type parameter is not primitive. `===` and `!==` take primitive operands. `includes`, `indexOf` and `lastIndexOf` are called only on arrays whose element type is primitive. Every `Set` element type and `Map` key type that verified code names is primitive. A method named in brackets is the same call: `rows["includes"](row)` is `rows.includes(row)`. `Set`, `Map`, `ReadonlySet` and `ReadonlyMap` are the standard library's types; a type a program declares under one of those names is an ordinary type and compares no key. A qualified name is the same type, so `globalThis.ReadonlyMap<K, V>` has a primitive `K`; and a `declare global` block that adds a member to `Map`, `Set` or `Math` leaves it the standard library's. `==` and `!=` are rule 4312 anywhere in [verified code](#the-verified-subset). JavaScript compares objects and arrays by identity and the prover compares them as values, so without this rule `[[]].includes([])` would prove `true`.

`R.every((x, i) => E)` means `E` holds for every element `x` of `R` at index `i`; `R.some` means it holds for at least one. These are the only quantifiers. A theorem's parameters quantify over all values in the model.

#### Numbers

Verified code and verification expressions share one number rule. A numeric literal is an integer whose magnitude is at most `Number.MAX_SAFE_INTEGER`. `/` appears only as the whole argument of `Math.floor`, which LemmaScript lowers to JavaScript's floor division. `Math.floor` is the standard library's function: a module imported as `Math`, or any other binding of that name, has no such exception. `%`, `**` and the bitwise and shift operators `&`, `|`, `^`, `~`, `<<`, `>>` and `>>>` are outside the subset. Any other numeric form is rule 4311 in a verification expression and rule 4313 in code. Each excluded form lets a false claim prove through `lemmascript` 0.6.6 and Dafny 4.11.0:

| Claim | Why it proves | JavaScript |
| --- | --- | --- |
| `0.1 + 0.2 === 0.3` | Literals are exact reals | `false` |
| `1 / 10 + 2 / 10 === 3 / 10` | `/` is exact real division | `false` |
| `9007199254740992 + 1 !== 9007199254740992` | Integers are unbounded | `false` |
| `(xs.length - 3) % 2 === 1`, for an empty `xs` | LemmaScript types `xs.length - 3` as non-negative and keeps Dafny's Euclidean `%` | `-3 % 2` is `-1` |
| `toInt32(2147483648) === 2147483648`, where `toInt32(x)` returns `x \| 0` | No 32-bit wrapping | `2147483648 \| 0` is `-2147483648` |

LemmaScript lowers `%` to JavaScript's remainder only when it types the dividend as a signed integer, so a `%` can't be admitted by its operands' TypeScript types.

### Transparent functions and procedures

A function that a proof reaches is one of three kinds, which decide what a proof knows about a call to it.

| Kind | Which functions | A proof knows about a call |
| --- | --- | --- |
| Transparent | A checked function whose body has no loop, no `let` declaration, no assignment, `++` or `--`, and no proof block containing `assert`, and that calls only transparent functions, pure trusted functions and standard-library methods. Recursion is allowed: the transparent functions are the largest set of checked functions with this property | Its body, and its `assume` contract as a requirement |
| Procedure | Any other checked function, and an impure [trusted function](#trusted-functions) | Its `assume` contract as a requirement, and its `ensures` contract; never its body. An impure trusted function has neither contract |
| Pure trusted | A `declare function` | Only that equal arguments give equal results |

In a verification expression, a call to a procedure appears only in the initializer of a `const` that is a direct statement of a theorem body (4308). `linearSearch` has a loop, so it is a procedure, and `searchFinds` is provable only because `linearSearch` states `ensures((r) => r < xs.length)` and `ensures((r) => r < 0 || xs[r] === target)`. Without them `vibelang prove` reports `searchFinds` not proved. A transparent function's `ensures` is proved but is not a fact for its callers, which see its body instead. This follows Dafny, which unfolds functions and keeps methods opaque, and LemmaScript, which emits a Dafny function for a transparent function and a method for a procedure ([LemmaScript SPEC §5](https://github.com/midspiral/LemmaScript/blob/main/SPEC.md#5-pure-function-detection)). `vibelang prove` checks the two classifications agree ([Steps](#steps), step 6).

### Trusted functions

A trusted function is a call target that proofs never check:

- a pure trusted function: a `declare function` with one signature, in a `.vibe` or `.vibex` module;
- an impure trusted function: a function declaration with one signature, not `async` and not a generator, in a `.ts`, `.tsx`, `.js`, `.jsx` or declaration file, or in a [`module` body](001-functions.md#module-declarations), and reached through an import.

Every array, `Map` and `Set` type in a trusted function's signature, at any depth, is readonly: `readonly T[]`, `ReadonlyArray<T>`, `ReadonlyMap<K, V>` or `ReadonlySet<T>` (4313). TypeScript then rejects a `.ts` implementation that mutates its arguments without a cast (`TS2339`, `TS2542`). A type alias or interface that the signature names is read through, at any depth: with `type Items = number[]`, a parameter of type `Items` or `readonly Items[]` is rule 4313, reported at the name in the signature. An interface's `extends` clauses are read too: `interface Box extends Base {}` holds every member of `Base`, and `interface Items extends Array<number> {}` is a mutable array.

```text
declare function matchesPattern(text: string, pattern: string): boolean

theorem patternIsDeterministic(text: string, pattern: string) {
  assert(matchesPattern(text, pattern) === matchesPattern(text, pattern))
}
```

A proof assumes every trusted function is total and free of side effects, and a pure one also deterministic. The lowering marks a `declare function` `//@ pure` and sets LemmaScript's `extern-default` to `impure` ([LemmaScript SPEC §2.9](https://github.com/midspiral/LemmaScript/blob/main/SPEC.md#29-cross-file-calls)), so an imported `rnd()` that returns `Math.random()` can't prove `rnd() === rnd()`: Dafny models each impure call as a fresh value. A `declare function` is the explicit claim that a function is deterministic. An imported function is trusted by default, as LemmaScript trusts a call into another file; `vibelang prove` lists each trusted function it reaches, on its own line and in the summary line, and `vibelang prove --strict` refuses an imported one (4319). VibeLang's ordinary throw checks still apply to calls of trusted functions in theorems and checked functions ([Failures](003-failures.md#plain-code-never-throws)).

### The verified subset

The roots of a project are its theorems, its spec functions and its checked functions that contain a proof block. Verified code is every root, every proof context, and the bodies of the checked functions and spec functions that a root reaches. A root reaches each function its body, contract or verification expressions call, and, from each reached function, each function that function's body or contract calls, transitively. It reaches each type and module-level `const` that reached code names.

The subset has two layers. VibeLang checks the first, rules 4312 and 4313, in step 1 of `vibelang prove` ([Steps](#steps)); the compiler and the language server do not report those two rules yet, so the ordinary compile of verified code is unchanged. LemmaScript checks the second when `vibelang prove` runs.

**VibeLang's layer (4313).** Verified code contains none of:

- VibeLang's expression and statement forms: `try` and `catch` expressions, `effect` blocks, `fork`, `join`, `try.all` and its siblings, `for concurrent`, `for try`, interruption blocks, `provide`, `match`, `do` expressions, the pipe operator and throw expressions;
- classes, `this`, `super`, `new`, `async` functions, `await`, generators, `yield`, `using`, `try` statements, labeled statements, `do … while` loops and JSX;
- mutation: an assignment, compound assignment, `++`, `--` or `delete` whose target is an element access or a property access, and a call of a standard-library method that changes its receiver: `push`, `pop`, `shift`, `unshift`, `splice`, `sort`, `reverse`, `fill` and `copyWithin` on an array, and `set`, `add`, `delete` and `clear` on a `Map` or `Set`. The target is the whole left operand, a leaf of a destructuring assignment pattern (`[xs[0]] = ys`) or the variable of a `for … of` or `for … in` loop, and the method may be named in brackets (`xs["push"](1)`). A bracket key whose type is a union of string literals names each of them: `xs[first ? "pop" : "shift"]()` is a call of `pop` and of `shift`. Write `xs.with(i, v)`, a spread or `concat` instead;
- a numeric form outside the [number rule](#numbers);
- a type assertion (`as`, `<T>E`), `satisfies` and the non-null `!`;
- `null`, and a reached type that contains `null`. Write `undefined`;
- a call whose callee is not a reached checked function, spec function or trusted function, or a method or function of TypeScript's standard library declarations (`xs.slice`, `s.includes`, `Math.max`, …). An `effect` function, an `async` function, a method of a class or object literal, a service member, an arrow bound to a `const`, a function-typed parameter, and Effect's globals are not callable;
- a reached type that is, or contains, an Effect type (`A!E!R` included), a class, an `enum`, a `service`, `error`, `schema` or `data` declaration's type, a function type, `any` or `unknown`. An arrow passed to a standard-library method, such as `xs.map((x) => x + 1)`, is not a reached type;
- a reached variable other than a parameter or local of verified code, unless it is a module-level `const` of a `.vibe` or `.vibex` module whose type is primitive and whose initializer is a verification expression over literals and other such constants. A name in the initializer that is not such a constant, as `current` in `const limit = current` after `let current = 1`, makes the constant rule 4313;
- a reached function declaration without a name, such as an anonymous `export default function`.

Rule 4313 reports at the construct, with the root and the chain of calls that reach it as related information. A construct of another module is reported in the module that declares the root, at the reference there that reaches it, with the construct as related information: a module that declares no root is checked as ordinary code. Mutation is excluded because LemmaScript models an array as a Dafny sequence value: `ys = xs; ys[0] = 2` updates a local copy in the proof and the shared array in JavaScript. A reached module-level array or object would be copied into the lowering file as a constant, though unverified code can change it at run time. VibeLang's `data`, `error` and `schema` types and `match` are outside this version's subset: a `data` value comes from Effect's `Data.taggedEnum` constructors, `error` and `schema` values are Effect classes, and `match` runs the [matcher protocol](004-match.md), none of which LemmaScript models. A TypeScript union of object types with a `_tag` field, tested with `switch`, is the alternative; LemmaScript lowers it to a Dafny datatype and `match`.

**LemmaScript's layer (4317).** The pinned `lemmascript` 0.6.6 decides the rest: which TypeScript statements and expressions, standard-library methods and types it models, as its [SUBSET.md](https://github.com/midspiral/LemmaScript/blob/main/SUBSET.md) and [SPEC.md](https://github.com/midspiral/LemmaScript/blob/main/SPEC.md) describe. `vibelang prove` reports its rejection, or a Dafny resolution error in its output, as rule 4317 at the reached declaration. For example, `xs.every((x, i) => …)` in code produces Dafny that fails to resolve, while the same call in a verification expression is VibeLang's quantifier and is accepted. An inline object type such as `(o: { a: number })` doesn't lower either: name it with `type` or `interface`.

### Erasure

| Output | Rule |
| --- | --- |
| JavaScript | The emitted JavaScript is the compiler's output for the program with every theorem, spec function and proof block removed, import elision included. A function with proof blocks emits the JavaScript it has without them. |
| Declarations (`.d.ts`, `.d.vibe.ts`) | Theorems and spec functions emit nothing. A checked function's declaration is the same as without its proof blocks. |
| Source maps | No generated position maps to a theorem, a spec function or a proof block. |
| Diagnostics | A theorem and a spec function are checked as plain function bodies, with return type `void` for a theorem. All ordinary plain-code rules apply, including [throw checking](003-failures.md#plain-code-never-throws). |

#### TypeScript projection

The [stock-TypeScript mapper](007-tooling.md#compiler-and-tooling-requirements) and the lint projection rewrite proof forms so that stock TypeScript checks the same types and emits the same declarations:

| Source | Projection |
| --- | --- |
| `theorem T<P>(params) { … }` | `function T<P>(params): void { … }` followed by the statement `void T;` |
| `spec function f(…) { … }` | `function f(…) { … }` |
| `proof { … }` | `{ … }` |
| `assume(P)`, `assert(Q)`, `invariant(P)`, `decreases(E)` | a call of an ambient function the projection declares with that statement's parameter type, under a name no source identifier spells |
| `ensures((r) => Q)` | the same, with the arrow parameter typed by the function's written return type |

Stock TypeScript 5.9.3 checks this projection under `--strict --noUnusedLocals --noUnusedParameters` with no diagnostic beyond the source's own, and its declaration output omits the theorem and the spec function, which are not exported. A theorem projects to a function declaration so that stock TypeScript reports a duplicate name as the compiler does (`TS2393`, `TS2300`); `void T;` keeps `noUnusedLocals` quiet. The projection can't report rule 4310: in it, `typeof T` resolves to the function.

### The lowering

`vibelang prove` writes one lowering file for each module that declares a root, then runs LemmaScript on it. The lowering is a function of the program; two runs on the same program write the same bytes.

#### Files

The proof directory is `vibe.proofDir`, resolved as [Configuration](#configuration) says, and by default `proofs` in the selected config's directory. A module that declares a root is inside the selected config's directory (4316). For a module at path `P` relative to that directory, such as `src/clamp.vibe`:

| File | Written by | Contents |
| --- | --- | --- |
| `<proofDir>/lemmascript.json` | `vibelang prove`, every run | `{ "string-semantics": "javascript-utf16", "dafny-library": "local", "safe-slice": true, "extern-default": "impure" }` |
| `<proofDir>/tsconfig.json` | `vibelang prove`, every run | The line `// Generated by vibelang prove. Do not edit.`, then `{ "compilerOptions": { "strict": true, "target": T, "lib": L, "module": "ESNext", "noUncheckedIndexedAccess": N, "skipLibCheck": true }, "include": ["**/*.ts"] }`, where `T`, `L` and `N` are the project's effective `target`, `lib` and `noUncheckedIndexedAccess`, and `"lib"` is left out when the project sets none |
| `<proofDir>/P.ts`, such as `proofs/src/clamp.vibe.ts` | `vibelang prove`, every run | The lowering file |
| `<proofDir>/P.dfy.gen` | LemmaScript | Generated Dafny |
| `<proofDir>/P.dfy` | LemmaScript seeds it; then the user | Dafny with [hand-written proof additions](#hand-written-proofs) |
| `<proofDir>/.lemmascript/` | LemmaScript | Its run log, which ignores itself in version control |

The LemmaScript options select its JavaScript-faithful models: UTF-16 code units for strings, `slice(lo, hi)` normalizing negative bounds and clamping as JavaScript does, and no determinism assumed for an extern function that is not marked pure ([LemmaScript SPEC §7.6](https://github.com/midspiral/LemmaScript/blob/main/SPEC.md#76-project-configuration-lemmascriptjson)). The proof directory's `target` and `lib` are the project's, so `xs.with(i, v)` type-checks there as it does in the program. Commit `P.dfy` and `P.dfy.gen`: `P.dfy.gen` is the merge base for the next run.

The proof directory is an ordinary directory to the compiler: the project's `include` and `exclude` decide whether its files are program files, as for any directory. Before it writes anything, `vibelang prove` checks that no file of the program is in the proof directory, and that the directory is absent, is empty, or has a `tsconfig.json` whose first line is the generated line above. Otherwise it reports rule 4316 and writes nothing: exclude the directory in the config, or choose another `vibe.proofDir`.

#### The lowering file

The file starts with the line `// Generated by vibelang prove from P. Do not edit.` It then holds, ordered by module path and then source position, a copy of every declaration that a root of the module reaches, and the module's roots:

- A reached type or module-level `const`: its declaration, with `export`.
- A trusted function: `//@ extern`, then `//@ pure` for a `declare function`, then `declare function f(params): R` with its declared signature.
- A checked or spec function: `// <path>:<line>`, then the declaration as `export function`, with `spec` removed, `//@ verify` as the first line of its body and its proof blocks replaced as below.
- A theorem: `// <path>:<line>`, then the generated function described under [Theorem lowering](#theorem-lowering).

Every copied declaration, type and constant included, is printed without its comments. The file holds no comment but its first line, the `// <path>:<line>` lines and the `//@` lines the lowering writes, so no source comment such as `//@ type nat` on an interface field reaches LemmaScript.

Each reference prints the lowering-file name of the declaration it resolves to. An import alias (`import { f as g }`), a namespace qualifier (`M.f`), a default import and a re-export resolve to the copied declaration, which the reference then names directly. If two copied declarations from different modules share a name, each one not from the lowered module is renamed to the first of `name_mN`, `name_mN_2`, `name_mN_3`, … that no identifier in the file spells, where `N` is the 1-based position of its module among the copied modules other than the lowered one, in path order. A copied declaration that a reference reaches through another spelling (an import alias, a namespace qualifier or a default import under another name) is renamed the same way when a parameter, a local or another binding that is not a copied declaration spells its name, so that the binding cannot capture the reference: `theorem t(limit: number) { assert(cap === limit) }`, with `cap` an alias of the imported constant `limit`, lowers to `limit_m1 === limit`. A declaration of the lowered module renamed this way takes `N` = 0. Renaming changes exactly the references that resolve to the renamed declaration.

Proof blocks become `//@` comments at their place, one line per proof statement:

| Proof statement | Comment |
| --- | --- |
| `assume(P)` in a leading proof block | `//@ requires P'` |
| `ensures((r) => Q)` | `//@ ensures Q'`, with `\result` for `r` |
| `decreases(E)` | `//@ decreases E'` |
| `invariant(P)` | `//@ invariant P'` |
| `assert(Q)` under `if` conditions and constants of its block | `//@ assert F'`, where `F` is `Q` under those conditions and constants, as in a [theorem's meaning](#meaning) |

A leading proof block's `requires`, `ensures` and `decreases` lines follow `//@ verify`, before the function's first statement. A loop's leading proof block becomes the first lines of the loop body. When nothing follows a proof block's comments in their block, the lowering adds the empty block `{}` after them, because LemmaScript 0.6.6 drops a `//@ assert` that no statement follows, without an error.

`P'` is the printed form of the expression. Printing:

- Each unary, binary and conditional operator application is printed inside one pair of parentheses; identifiers, literals, member accesses, element accesses and calls are printed as written. Implication, which the lowering introduces, is `(A ==> B)`.
- A formula whose outermost operator is `&&` becomes one line per conjunct, left to right, each conjunct split again the same way.
- `R.every((x, i) => E)` is `forall(k: nat, ((k < R.length) ==> E''))` and `R.some((x, i) => E)` is `exists(k: nat, ((k < R.length) && E''))`, where `R` is parenthesized unless it is an identifier, member access, element access or call, `E''` is `E` with `R[k]` for `x` and `k` for `i`, and `k` is the first of `k0`, `k1`, … that no identifier in the enclosing declaration spells, that no enclosing quantifier uses and that is the lowering-file name of no copied declaration: a reference may reach a copied constant `k0` through an alias, so the declaration need not spell `k0` for an index of that name to capture it.
- Substitution is capture-free. Before it replaces any constant, parameter or `\result`, the lowering renames each `every` and `some` callback parameter to the first of `b0`, `b1`, … that no identifier in the enclosing declaration spells, so a name a substituted initializer brings in keeps its meaning. In `const x = y` then `xs.every((y) => x === y)`, the callback's `y` becomes `b0`, and the assertion prints `forall(k0: nat, ((k0 < xs.length) ==> (y === xs[k0])))`.

#### Theorem lowering

A theorem `T` becomes `export function T<P>(params): boolean` whose body starts with `//@ verify` and ends with `return true`. Its hypotheses become `//@ requires` lines. The rest takes one of two forms:

- **Lemma form**, when no hypothesis, constant or assertion calls a procedure: each assertion becomes `//@ ensures F'` lines, with every constant replaced. LemmaScript lowers the function to a Dafny function and a lemma `T_ensures`, to which Dafny applies its automatic induction.
- **Method form**, otherwise: each `const` that is a direct statement of the theorem body stays a statement, in place. Each assertion becomes `//@ assert F'` lines at the position of the direct body statement that holds it, with the constants of nested blocks replaced. A procedure call appears only in the initializer of such a `const` (4308), because Dafny allows no method call inside a specification. LemmaScript lowers the function to a Dafny method, which gets no automatic induction.

`clampInRange` and `sumNonNegative` take the lemma form, `searchFinds` the method form:

```text
// Generated by vibelang prove from src/clamp.vibe. Do not edit.
// src/clamp.vibe:1
export function clamp(x: number, lo: number, hi: number): number {
  //@ verify
  if (x < lo) return lo
  if (x > hi) return hi
  return x
}
// src/clamp.vibe:7
export function clampInRange(x: number, lo: number, hi: number): boolean {
  //@ verify
  //@ requires (lo <= hi)
  //@ ensures (lo <= clamp(x, lo, hi))
  //@ ensures (clamp(x, lo, hi) <= hi)
  return true
}
```

```text
// Generated by vibelang prove from src/sum.vibe. Do not edit.
// src/sum.vibe:1
export function sum(xs: readonly number[]): number {
  //@ verify
  return xs.length === 0 ? 0 : xs[0] + sum(xs.slice(1))
}
// src/sum.vibe:5
export function sumNonNegative(xs: readonly number[]): boolean {
  //@ verify
  //@ requires forall(k0: nat, ((k0 < xs.length) ==> (xs[k0] >= 0)))
  //@ ensures (sum(xs) >= 0)
  return true
}
```

```text
// Generated by vibelang prove from src/search.vibe. Do not edit.
// src/search.vibe:1
export function linearSearch(xs: readonly number[], target: number): number {
  //@ verify
  //@ ensures (\result < xs.length)
  //@ ensures ((\result < 0) || (xs[\result] === target))
  let i = 0
  while (i < xs.length) {
    //@ invariant (0 <= i)
    //@ invariant (i <= xs.length)
    //@ invariant (!xs.slice(0, i).includes(target))
    //@ decreases (xs.length - i)
    if (xs[i] === target) return i
    i += 1
  }
  return -1
}
// src/search.vibe:19
export function searchFinds(xs: readonly number[], target: number): boolean {
  //@ verify
  const index = linearSearch(xs, target)
  //@ assert ((index >= 0) ==> (xs[index] === target))
  return true
}
```

Through `lemmascript` 0.6.6, Dafny 4.11.0 reports `1 verified, 0 errors`, `4 verified, 0 errors` and `5 verified, 0 errors` for these three files. Marking every reached function `//@ verify` is required: LemmaScript verifies only marked functions once any function in a file is marked, and an unmarked callee is an unresolved identifier in its Dafny output.

### The proof command

```sh
vibelang prove [-p <project>] [--strict]
```

`vibelang prove` proves every root of the project. `-p` selects the project as for the compiler ([Config files](007-tooling.md#config-files)); without it, the project is discovered from the current directory. `--strict` refuses implicit trust: a call in verified code to a function from another file, an impure trusted function by default, is rule 4319. A `declare function` stays trusted under `--strict`, because it states its trust in the module itself. The command takes no file arguments.

#### Configuration

| Key | Meaning |
| --- | --- |
| `vibe.proofDir` | String; default `"proofs"`. The proof directory. A relative path uses the declaring config's directory; a leading `${configDir}` uses the selected config's directory. A wrong type or an empty string is `EK3007`. |

#### Steps

1. Check the program as the compiler does, check rules 4312 and 4313 for its [verified code](#the-verified-subset), and with `--strict` check rule 4319 too. If it has an error diagnostic, print the diagnostics and exit with status 1.
2. If the project has no root, print `Nothing to prove.` and exit with status 0. Nothing else is needed: no toolchain, no proof directory.
3. Resolve `lemmascript/package.json` from the project directory with Node's module resolution. If it is absent, or its `version` is not the pinned `0.6.6`, report rule 4316 and exit with status 1. Run `dafny --version` from `PATH`; if it fails or reports a release other than the pinned `4.11.0`, report rule 4316 and exit with status 1. The verdict depends on the prover as much as on LemmaScript, so both are pinned.
4. Check the proof directory ([Files](#files)); if it fails, report rule 4316 and exit with status 1. Write the proof directory's files.
5. For each module with a root, in path order, with the proof directory as the working directory and `LSC_RUN_LOG=true` in the environment: run `lsc info --typed P.ts` for Dafny's names, then `lsc regen --backend=dafny P.ts`, then `dafny audit` on `P.dfy` and on a copy of `P.dfy.gen` whose name ends in `.dfy`, since Dafny reads no other extension. `lsc` means `node` running the file that the resolved package's `bin.lsc` names. Modules may run concurrently; output follows path order.
6. Audit the module. Each check that fails is reported at the declaration:
   - **Obligations (4317).** For each function of the lowering file, the Dafny member of `P.dfy.gen` that `lsc info --typed` names for it and that member's `_ensures` lemma together hold exactly as many `assert` statements and `ensures` clauses as the `//@ assert` and `//@ ensures` lines the lowering wrote for the function. A lost assertion or postcondition would let a false proof pass. LemmaScript 0.6.6 splits only a top-level `&&`, which the lowering has already split, so the count is exact for the pinned release.
   - **Classification (4317).** In `P.dfy.gen`, the member for each transparent function is a Dafny `function` and the member for each procedure a `method`. The member's kind is the check: `lsc info --typed` reports `isPure` `true` for `function bump(x: number): number { x += 1; return x }`, which LemmaScript emits as a `method`.
   - **Assumptions (4318).** `dafny audit` reports nothing for `P.dfy` that it does not report for `P.dfy.gen`, compared by member and message. A hand-written `{:axiom}`, `assume`, `{:verify false}`, `{:only}` or `{:extern}` addition fails this check.
7. Classify each module by the audit and by the last record in `.lemmascript/runs.jsonl` whose `file` is `P.ts` and whose `cmd` is `regen`, and report.

| Run result | Meaning | Reported |
| --- | --- | --- |
| No record, or `lsc info --typed` exits with status 1 | LemmaScript rejected the lowering file | Rule 4317 at the module, with `lsc`'s message |
| `stage` `"resolve"` | Dafny rejected the generated program | Rule 4317 at the mapped declaration |
| The audit finds a difference | LemmaScript's output lost an obligation or classified a function differently, or `P.dfy` adds an assumption | Rule 4317 or 4318 at the declaration, whatever the record says |
| `stage` `"conflict"` or `"diff"` | The hand-written `P.dfy` conflicts with the new generation | Rule 4318 at the module |
| `stage` `"verify"` | One or more obligations failed | Rule 4315 for each Dafny error, at its [mapped location](#source-locations) |
| `stage` `"ok"` | Every member verified | Nothing |

A root is proved when its module's audit finds no difference and its module's record has `stage` `"ok"` and `partial` `false`. Otherwise every root of the module is not proved. Dafny checks each member assuming the contracts of the others, so a member that verifies can rest on a failed one, generated or hand-written: with a failing hand-written lemma `Helper` that `R_ensures` calls, the record lists `R_ensures` as passed and `Helper` as failed. Roots that should succeed or fail independently go in different modules.

#### Output

Diagnostics print first, in the compiler's diagnostic format. Then come one line per root in module path and source order, and one line per trusted function reached. A root's status is `proved` or `failed`; `failed` means not proved, and the diagnostics name each obligation that failed. For the examples above with `linearSearch`'s `ensures` removed, and the theorem `patternIsDeterministic` in `src/match.vibe` below its `declare function matchesPattern`:

```text
proved  clampInRange            src/clamp.vibe:7
proved  patternIsDeterministic  src/match.vibe:3
failed  linearSearch            src/search.vibe:1
failed  searchFinds             src/search.vibe:19
trusted matchesPattern          src/match.vibe:1
2 proved, 2 not proved, 1 trusted: matchesPattern.
Model: number is an unbounded integer: NaN, infinities, -0, fractions and the 2^53 limit are outside these proofs.
Verified by LemmaScript 0.6.6 (MIT, Midspiral, https://github.com/midspiral/LemmaScript) with Dafny 4.11.0.
```

`linearSearch`'s own members verify, but it shares a module with the failed `searchFinds`, so it is not proved.

The status word is padded to eight characters and the name to the longest listed name plus two. The summary line is `<p> proved, <f> not proved, <t> trusted.`, and when `<t>` is not `0` it names each trusted function, in the order of the `trusted` lines: `<t> trusted: f, g.` The last line names the LemmaScript release from its `package.json` and the Dafny release `dafny --version` printed, credits the project, and appears on every run that reaches step 5. Steps 1 to 4 print no summary.

#### Exit status

| Status | When |
| --- | --- |
| `0` | Every root is proved and no error was reported, or the project has no root |
| `1` | Any other outcome |

A missing toolchain, a failed proof and a rejected lowering all exit with status 1; the diagnostic code tells them apart.

#### Source locations

LemmaScript reports Dafny locations in `P.dfy` and maps nothing back to TypeScript ([LemmaScript SPEC §9](https://github.com/midspiral/LemmaScript/blob/main/SPEC.md#9-not-yet-supported)). `vibelang prove` maps each Dafny error line `P.dfy(L,C): Error: M`, and each `Related location` line that follows it, as follows:

1. The member is the nearest line at or above `L` in `P.dfy` that starts, at column 1, with `function`, `predicate`, `method` or `lemma`, each optionally after `ghost`, `opaque` or `static`; its name is the next identifier after any attributes such as `{:axiom}`.
2. The declaration is the source declaration whose Dafny name, from `lsc info --typed`, is the member's name, or whose postcondition lemma has it: the name `lsc info --typed` gives for `f_ensures`, or else the Dafny name with a trailing `_ensures`. A member that matches none, such as one of LemmaScript's helpers, maps to the module's first root; so does a location in a file other than `P.dfy`, or on a line `P.dfy` does not have. A path Dafny prints is `P.dfy` when it is that file's bare name, its path relative to the proof directory, or its absolute path; a file of the same name in another directory is another file.
3. If line `L`, after indentation, starts with `requires`, `ensures`, `invariant`, `decreases` or `assert`, and the member has as many lines starting with that word as the lowering emitted lines of that kind for the declaration, the `n`-th such line maps to the source of the `n`-th emitted line: the conjunct, proof statement or assertion it came from. An `ensures` line of a theorem's `_ensures` lemma maps to the theorem's assertion.
4. Otherwise the error maps to the declaration's name, unless a `Related location` line that follows it maps, by steps 1 to 3, to a clause of the same declaration; the error then maps to that clause. Dafny reports a failed postcondition at the return path and names the `ensures` line this way. A related line of another declaration, such as the `requires` of a callee whose precondition failed at a call, moves nothing.

The diagnostic's message is rule 4315's message followed by Dafny's message `M`; it carries the `P.dfy` location, and each related location with Dafny's text for it, as related information. When a failed theorem calls a procedure that has no `ensures`, the message adds: "`f` is a procedure, so proofs see only its `ensures`".

#### Hand-written proofs

When automation fails, a proof continues in `P.dfy`, by LemmaScript's rules: additions only, such as helper lemmas, `assert` statements and lemma calls inside a generated lemma's body ([LemmaScript SPEC_DAFNY §3](https://github.com/midspiral/LemmaScript/blob/main/SPEC_DAFNY.md#3-regeneration-workflow)). `lsc regen` merges those additions into each new generation. A change to a generated line, or a merge conflict, is rule 4318; LemmaScript saves the conflicting merge as `P.dfy.merged`. An addition proves; it never assumes. Every assumption `dafny audit` finds in `P.dfy` and not in `P.dfy.gen` is rule 4318 (step 6), so no hand-written Dafny is trusted.

### The trust boundary

`proved` means: Dafny verified every member of the Dafny program that LemmaScript generated from the lowering file, together with the additions in `P.dfy`, under LemmaScript's helper definitions and axioms, and `dafny audit` found no assumption in the additions. Everything else is trusted:

1. **VibeLang's lowering.** That the lowering file states each theorem's meaning and copies each reached declaration faithfully. The lowering is not itself verified.
2. **LemmaScript's translation** from TypeScript to Dafny, at the pinned release. The audit in step 6 checks only that no assertion or postcondition is lost and that functions are classified as VibeLang classifies them.
3. **The model.** `number` is an unbounded integer: no `NaN`, no infinities, no `-0` and no 2^53 precision limit. The [number rule](#numbers) keeps fractions, `%` and bitwise operators out of verified code, so these are the model's only differences from JavaScript numbers. For `clamp(NaN, 0, 1)` JavaScript returns `NaN`, outside `clampInRange`'s proof. Strings are UTF-16 code units. Arrays are sequence values and `Map` and `Set` mathematical maps and sets; verified code never mutates them (4313) and compares only primitives (4312), so for verified code a value and its identity can't differ. Standard-library methods mean what LemmaScript's helpers define; some, such as `split`, are axioms.
4. **Parameters range over the model.** A theorem says nothing about values outside it: fractional and non-finite numbers, sparse arrays, objects with getters, proxies, or extra properties. Intermediate results are unbounded as well, so a theorem can be false at run time even for safe-integer inputs: `x + 2 > x + 1` is proved for every `x` from `0` to `2^53 - 1`, and is false in JavaScript at `2^53 - 1`.
5. **Trusted functions** are total and free of side effects, mutating no argument; a pure trusted function is also deterministic.
6. **Preconditions at run time.** Every call from code that no root reaches, and every call at run time, is trusted to satisfy the callee's `assume` contract.
7. **Termination and the stack.** Dafny proves that reached functions terminate. The JavaScript call-stack limit is not modeled: a proved recursive function can still overflow the stack.
8. **Dafny 4.11.0, its bundled Z3 solver, and `dafny audit`'s list of assumptions.**

Code that no root reaches is not verified.

### Interactions

| Feature | Rule |
| --- | --- |
| `effect` functions, `effect` blocks, producers | Not verified code. A theorem or verified function can't call an `effect` function (4313); a proof block inside one is 4304; `effect` on a theorem or spec function is 4302. |
| `async` functions, `await`, generators | The same as `effect` functions. |
| Services, `provide`, layers | Outside the subset: their values are Effects (4313). |
| `do` expressions | Outside the subset (4313). |
| `match` | Outside the subset (4313). Write `if` or `switch`; LemmaScript lowers `switch` on a discriminant. |
| `throw`, `try` statements | Plain code never throws ([Failures](003-failures.md#plain-code-never-throws)). A `try` statement in verified code is 4313. |
| Classes, methods, `this`, `new` | Outside the subset (4313). A proof block in a method is 4304. |
| Arrows and function expressions | Not checked functions: a proof block inside one is 4304, and calling one bound to a `const` from verified code is 4313. An arrow is allowed as an `every` or `some` callback in a verification expression and as an argument of a standard-library method in verified code. A function-typed parameter, property or element is 4313. |
| Generics | Allowed on theorems, spec functions and checked functions. `===` on a type parameter is 4312. |
| Overloads | An overloaded function is not a checked or trusted function (4313). A theorem or spec function with overloads is 4302. |
| `using` | Outside the subset (4313). |
| Modules and imports | A theorem may sit beside its functions or in another module that imports them. Reached `.vibe` and `.vibex` declarations are copied into the lowering file; TypeScript and JavaScript functions are impure trusted functions, and their other values are 4313. Theorems and spec functions are never exported (4302). |
| `module` bodies (VIP-40) | TypeScript: `theorem` there is TypeScript's syntax error, and its functions are impure trusted functions. |
| `.vibex` | As `.vibe`. JSX in verified code is 4313. |
| `// @vibe` in `.ts` files (open [VIP-42](../vips/0042-vibelang-in-ts-files-open.md)) | If both are accepted, a file with the directive is a `.vibe` file and this appendix applies. Stock tools reading it see VibeLang syntax, as VIP-42's table says. |
| Declaration emit and sidecars | See [Erasure](#erasure): no output for proof forms. |
| The TypeScript shim | See [TypeScript projection](#typescript-projection). |
| Language server | Reports every rule this appendix checks in the compiler, 4301 to 4314, and treats theorem and spec function names as function names for hover, definition, references and rename. It runs no prover: 4315 to 4319 come only from `vibelang prove`. |
| Formatter | Formats `theorem` and `spec function` as function declarations and `proof` as a block, keeping each keyword on its line and preserving proof statements, `//@` text and comments ([Formatting](007-tooling.md#formatting-and-existing-tools)). |
| `vibelang lint` and repository linters | Read the [TypeScript projection](#typescript-projection). Effect's imported rules find no Effects in proof forms. |
| Bundler plugins | Compile as the compiler does, so proof forms erase. They never run proofs. |
| `vibe.severities` | Every rule here is an error and can't be configured. |
| `vibe.effectGlobals`, `vibe.effectModules` | Independent: the proof statement names are syntax in proof contexts, not globals. |

### Where this appendix departs from VIP-43's text

Each departure follows a `lemmascript` 0.6.6 and Dafny 4.11.0 run of the VIP's own lowering.

| VIP-43 says | This appendix | Why |
| --- | --- | --- |
| Nothing on export | Theorems and spec functions are module-local (4302) | No import, projection or declaration rule is needed |
| Verified code excludes mutation, identity comparison of objects and arrays, `null`, `%`, fractions, bitwise operators, casts and function-typed values | Also excludes a reached variable other than a primitive `const` of a `.vibe` or `.vibex` module (4313) | A module `let` or a non-primitive constant is copied into the lowering as a literal, though its value can change at run time, so a proof about it need not hold |

### How this appendix settles VIP-43's open questions

| Question | Decision |
| --- | --- |
| 1. How `by` lowers | It doesn't yet: `by` is reserved in proof contexts, and a second `assert` argument is rule 4307. Dafny's automatic induction proves the VIP's `sumNonNegative` with no tactic, and hand-written steps go in `P.dfy`. |
| 2. Where theorems live | In any module, beside their functions or in a module that imports them. No `.proof.vibe` file kind. |
| 3. Source locations | [Source locations](#source-locations): by Dafny member and clause count, falling back to the declaration. |
| 4. The trust boundary | [The trust boundary](#the-trust-boundary). |
| 5. The default backend | Dafny is the only backend in this version. LemmaScript's Lean backend needs a hand-written proof file for every function and annotations VibeLang has no syntax for. |
| 6. The command and codes | `vibelang prove`; the rules in [Details](#details), in VIP-43's block. |

### Details

VIP-34 gives VIP-43 the block `EK43xx`, and its rules are numbered from 4301. Each prints as `EK` followed by its number, and Appendix B lists it. `EK4301` still names an interim rule in [Appendix B](#appendix-b-diagnostics); a coordinated renumber moves it out of the block before the compiler registers rule 4301, and until then the compiler reports rule 4301 as `EK4302`. Every rule is an error. No rule has a run-time meaning of its own: every proof form erases ([Erasure](#erasure)), so a rule only accepts or rejects a program, or a proof.

#### Compiler and language server

| Reserved code | Trigger | Fix |
| --- | --- | --- |
| `4301` | A `theorem` or `spec function` that is not a statement of a module's top level: in a block, a function body, a namespace or a `declare` context | Move it to the module's top level |
| `EK4302` | A modifier or overload on a theorem or spec function: `export`, `export default`, `declare`, `async`, `effect`, `*`, or an overload signature | Remove it; theorems and spec functions are module-local |
| `EK4303` | A theorem parameter without a type annotation, an optional, rest, defaulted, destructured or `this` parameter, or a theorem return type | Give each parameter a plain name and a type |
| `EK4304` | A `proof { }` block outside a checked function, inside another proof context, or as the whole body of an `if`, `else`, loop or labeled statement | Move the facts into a theorem, into a module-level plain function, or into a braced block |
| `EK4305` | A statement in a theorem body or proof block outside the allowed forms: `let`, a loop, `return`, `throw`, a nested function, an expression statement other than a proof statement, or `assume` after another statement; a `const` that no later statement uses; a theorem with no `assert` | Use `const`, `if` and proof statements, and state at least one assertion |
| `EK4306` | A proof statement outside its allowed place: `ensures`, `invariant` or `decreases` in a theorem; in a proof block, `assume` or `ensures` other than as a direct statement of a function's leading proof block, `decreases` other than as a direct statement of a function's or loop's leading proof block, and `invariant` other than as a direct statement of a loop's leading proof block | Move it to the leading proof block of the function or loop it describes |
| `EK4307` | A second argument to `assert`, or any other reference to `by` in a proof context | Remove it; write proof steps in the proof file |
| `EK4308` | A call to a procedure, an impure trusted function included, in a verification expression anywhere except the initializer of a `const` that is a direct statement of a theorem body: in a hypothesis, an assertion, a contract, an invariant, a measure, an `if` condition, or a `const` in a proof block or nested in a theorem's `if` or block | Move the call into a `const` at the theorem body's top level |
| `EK4309` | `ensures` in a function without a written return type, with a `void` or `undefined` return type, or whose argument is not an arrow with one untyped identifier parameter and an expression body | Write the return type and `ensures((r) => …)` |
| `EK4310` | A reference to a theorem, in an expression, a type query or an export specifier, or a reference to a spec function outside a proof context or a spec function | Call a plain function, or move the use into a proof |
| `EK4311` | An expression in a verification position outside the verification expression forms, the [number rule](#numbers) included | Rewrite it with the listed forms, or move the computation into a spec function |
| `EK4312` | `==` or `!=` in verified code, or a comparison of a value whose type is not primitive: an operand of `===` or `!==`, an array element type for `includes`, `indexOf` or `lastIndexOf`, a `Set` element type or a `Map` key type | Compare primitive values, or write a spec function that compares the parts |
| `EK4313` | Verified code outside VibeLang's layer of the verified subset: a VibeLang form, a class or `new`, mutation, a numeric form outside the number rule, a cast, `null`, a call of a non-callable target, an excluded reached type such as a function type, a reached variable other than a primitive `.vibe` constant, or a mutable collection type in a trusted function's signature | Keep reached code to plain TypeScript in the subset, write `with` or a spread instead of mutating, or make the callee trusted |
| `EK4314` | A spec function that is not transparent: a loop, a `let`, an assignment, an `assert`, or a call to a procedure | Write it with expressions and recursion |

#### `vibelang prove`

| Reserved code | Trigger | Fix |
| --- | --- | --- |
| `EK4315` | An obligation Dafny could not prove: an assertion, postcondition, precondition at a call, invariant on entry or maintenance, termination, a well-formedness condition such as an index in range, or a verifier time-out | Strengthen the hypotheses, state a missing `ensures` or invariant, or add proof steps to `P.dfy` |
| `EK4316` | The proof environment is unusable: `lemmascript` is not installed or is not the pinned 0.6.6; `dafny` does not run from `PATH` or is not the pinned 4.11.0; the proof directory holds a program file, or files `vibelang prove` did not write; or a module with a root is outside the selected config's directory | Install `lemmascript@0.6.6` as a development dependency and Dafny 4.11.0; exclude the proof directory in the config, or choose another `vibe.proofDir` |
| `EK4317` | LemmaScript rejected the lowering file, Dafny reported a resolution or type error in its output, or the audit found an assertion or postcondition missing from its output, or a Dafny `function` for a procedure or a `method` for a transparent function | Keep reached code inside LemmaScript's subset; a lost obligation or a different classification is a LemmaScript defect to report upstream |
| `EK4318` | `P.dfy` changes a generated line, its merge with the new generation conflicts, or it adds an assumption that `dafny audit` reports | Restore the generated lines, resolve the merge from `P.dfy.merged`, or prove the assumed fact |
| `EK4319` | With `--strict`, a call in verified code to a function from another file, which would otherwise be an impure trusted function | Prove the function in a `.vibe` module, or write a `declare function` and accept the trust explicitly |
