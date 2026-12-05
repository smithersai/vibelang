# Branded Types

A branded type attaches a compile-time tag to a primitive value without altering its runtime representation. Use `Brand` when two values share the same underlying type (such as two strings or numbers) but carry distinct domain meaning, constructing brands at the boundary where values enter or are validated.

| API | Purpose | On invalid input |
| --- | --- | --- |
| `Brand.nominal<T>()` | Unchecked constructor for already-trusted values | Never fails |
| `Brand.make<T>(check)` | Validated constructor with a synchronous predicate | Throws `Brand.BrandError` |
| `Brand.all(a, b, ...)` | Combines multiple brand checks on the same base type | Throws `Brand.BrandError` |
| `Ctor.option(x)` | Safe validation returning `Option.Option<T>` | Returns `None` |
| `Ctor.result(x)` | Safe validation returning `Result.Result<T, BrandError>` | Returns `Result.fail` |
| `Ctor.is(x)` | Type guard predicate | Returns `false` |

## Distinguishing identical representations

```vibe
// run: try Console.log(invoiceUrl("inv-3" as InvoiceId), customerUrl("customer-5" as CustomerId))
type InvoiceId = string & Brand.Brand<"InvoiceId">
type CustomerId = string & Brand.Brand<"CustomerId">

function invoiceUrl(id: InvoiceId) {
  return `/invoices/${id}`
}

function customerUrl(id: CustomerId) {
  return `/customers/${id}`
}
```

```output
/invoices/inv-3 /customers/customer-5
```

Plain `string` aliases are interchangeable at compile time, whereas `InvoiceId` and `CustomerId` are incompatible types so `customerUrl` rejects an `InvoiceId`. Branding adds no runtime wrapper or fields and performs no validation on its own.

## Nominal brands

```vibe
// run: try Console.log(try Effect.try(() => JSON.stringify(knownInvoice("inv-3"))))
type InvoiceId = string & Brand.Brand<"InvoiceId">
const InvoiceId = Brand.nominal<InvoiceId>()

function knownInvoice(raw: string) {
  const id = InvoiceId(raw)
  return { id, url: `/invoices/${id}` }
}
```

```output
{"id":"inv-3","url":"/invoices/inv-3"}
```

`Brand.nominal` creates an identity constructor whose return type carries the brand. Because it performs no runtime checks, restrict it to values whose provenance is already known.

## Refined brands and validation

```vibe
// run: try Console.log(try parseAmount(125)); try Console.log(parseAmount(1.5) catch (error) => error._tag)
type WholeCents = number & Brand.Brand<"WholeCents">
const WholeCents = Brand.make<WholeCents>((n) =>
  Number.isSafeInteger(n) || "amount must be a safe integer"
)

error InvalidAmount {
  cause: unknown
}

effect function parseAmount(raw: number) {
  return fromResult(WholeCents.result(raw)) catch effect (cause) => { throw new InvalidAmount({ cause }) }
}
// WholeCents!InvalidAmount
```

```output
125
InvalidAmount
```

`Brand.make` takes a synchronous predicate that returns `true` or a failure message. Calling the constructor directly throws `Brand.BrandError` on invalid input; in effect code, prefer `fromResult(WholeCents.result(raw))` (mapping the error with `catch` when needed) or wrap the call in `Effect.try`.

```vibe
// run: const valid = inspectAmount(125); const invalid = inspectAmount(1.5); try Console.log(Option.isSome(valid.optional), Result.isSuccess(valid.result), valid.valid); try Console.log(Option.isNone(invalid.optional), Result.isFailure(invalid.result), invalid.valid)
function inspectAmount(raw: number) {
  const optional = WholeCents.option(raw)
  const result = WholeCents.result(raw)
  const valid = WholeCents.is(raw)
  return { optional, result, valid }
}
```

```output
true true true
true true false
```

`option`, `result`, and `is` validate without throwing, returning `Option`, `Result` (with `BrandError` on failure), or a type-guard boolean. To surface `BrandError` directly in the error channel `E`, run `try fromResult(WholeCents.result(raw))`; uncaught exceptions remain defects.

## Composing constraints

```vibe
// run: try Console.log(try chargeAmount(125)); for (const input of [-5, 1.5]) { try Console.log(chargeAmount(input) catch (error) => error._tag) }
type WholeCents = number & Brand.Brand<"WholeCents">
const WholeCents = Brand.make<WholeCents>((n) =>
  Number.isSafeInteger(n) || "amount must be a safe integer"
)

type Positive = number & Brand.Brand<"Positive">
const Positive = Brand.make<Positive>((n) => n > 0 || "amount must be positive")

const Charge = Brand.all(WholeCents, Positive)
type Charge = Brand.Brand.FromConstructor<typeof Charge>

error InvalidCharge {
  cause: unknown
}

effect function chargeAmount(raw: number) {
  return fromResult(Charge.result(raw)) catch effect (cause) => { throw new InvalidCharge({ cause }) }
}
// chargeAmount(125) succeeds; -5 and 1.5 fail with InvalidCharge.
```

```output
125
InvalidCharge
InvalidCharge
```

`Brand.all` intersects multiple brand constructors over the same base type, enforcing every check and attaching every constituent brand. Derive the type alias with `Brand.Brand.FromConstructor<typeof Charge>` so the type stays synchronized with its constraints.

## `brand` declarations (VIP-83)

VibeLang also provides first-class `brand` declarations ([VIP-83](https://vibelang.sh/vips/0083-brand-declarations)) that lower directly to Effect 4's `Brand` module and bind both the type and constructor under one name:

```vibe
// run: try Console.log(AccountId("u_42"), try PositiveWhole(7), (5 is PositiveWhole), (-1 is PositiveWhole))
brand AccountId = string
brand PositiveAmount = number where (n) => n > 0 || "must be positive"
brand WholeNumber = number where (n) => Number.isInteger(n) || "must be an integer"
brand PositiveWhole = PositiveAmount & WholeNumber
```

```output
u_42 7 true false
```

- **Nominal brands** (`brand AccountId = string`) are pure and infallible at runtime (`AccountId("u_42")`).
- **Refined brands** (`brand PositiveAmount = number where (n) => n > 0`) return an Effect failing with `Brand.BrandError` when called (`try PositiveAmount(n)`), expose `.is`, `.option`, `.result`, and `.unsafe`, and narrow directly with `x is PositiveAmount` and `match`.
- **Composed brands** (`brand PositiveWhole = PositiveAmount & WholeNumber`) combine brands over a common base type (`EK8306` otherwise).
- **Program-global brands** (`export global brand Hash = Uint8Array where (b) => b.length === 32`) are in scope across every file in the program without an import (`EK8305` on collisions).

The compiler reports `EK8301`–`EK8306` when a nominal brand is narrowed with `is`, a `brand` is default-exported, declared generic or incomplete, uses `try`/`await`/`throw` inside `where`, collides as a `global brand`, or composes unrelated base types.

## Coming from Effect

Branded types retain their standard Effect types and runtime behavior. For typed failures in VibeLang, lift validation with `fromResult(Ctor.result(raw))` or `Effect.try`, then execute with `try` or recover with `catch`.
