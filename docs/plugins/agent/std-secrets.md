# `Experimental.Secrets`

- **Plugin:** `agent`
- **Feature:** `Experimental.Secrets`
- **Lowered via:** standard library pack
- **Status:** Active
- **Origin:** migrated from VIP-68

## Summary

**One sentence.** Steps hold only opaque placeholders, and `Experimental.Secrets.egress` substitutes the real secret value exclusively on outbound HTTPS requests matching that secret's bound hosts and methods, then scrubs any echo of the value from the response.

**One paragraph.** `Experimental.Secrets` is a pure TypeScript / Effect standard-library pack requiring zero compiler or language changes. While Effect's `Redacted` prevents accidental logging, code holding a `Redacted` still has access to the underlying value. Modeled on `@smthrs/secrets` (`Binding`, `Placeholder`, `Egress`, and `Scrub`), `Experimental.Secrets.egress` decorates Effect's `HttpClient` in place so steps never possess real secret values. A step places a derived placeholder into request headers; the egress layer verifies host, method, port, and HTTPS scheme, audits the decision by secret name before sending, disables redirect following, injects the secret from an injected `Vault`, and streams responses through a multi-encoding scrubber before returning them to the step.

```text
 the step (or a sandbox, or model-written code)        Secrets.egress                     the world
 ───────────────────────────────────────────           ──────────────                     ─────────
 authorization: Bearer <prefix>-secret-3f… ──────────► host api.stripe.com? yes, HTTPS ─► Bearer sk_live_…
                                                       host evil.example?   no         ─✕ refused, recorded
 response body  ◄──── scrubbed: value → placeholder ◄─────────────────────────────────── … sk_live_… …
```

## Specification

```ts
export effect function charges() {
  provide Experimental.Secrets.egress([{ name: "STRIPE_KEY", hosts: ["api.stripe.com"], methods: ["GET", "POST"] }]) {
    const key = try Experimental.Secrets.placeholder("STRIPE_KEY")
    const http = try HttpClient.HttpClient
    return try http.get("https://api.stripe.com/v1/charges", { headers: { authorization: `Bearer ${key}` } })
  }
}
```

`key` is an opaque string of the form `<prefix>-secret-<64 hex chars>` that is safe to log, journal, and hash.

### Module

`Experimental.Secrets` is in scope with no import under [platform standard library](../effect/platform-stdlib.md) conventions (`vibelang-runtime/experimental/Secrets`).

| Call / Service | Meaning | Underlying model |
| --- | --- | --- |
| `Secrets.egress(bindings, { allow? })` | Layer decorating `HttpClient` in place to validate, substitute, audit, and scrub | `Egress.execute`, `Egress.Policy` |
| `Secrets.placeholder(name)` | Derive the placeholder for `name` in the active egress scope; fails if `name` is not bound | `Placeholder.minter(key)`, `derive(scope, name)` |
| `Secrets.forward(request)` | Proxy an intercepted sandbox HTTP request through the egress and return an `HttpServerResponse` | `Egress.forward` |
| `Secrets.Vault` | Service revealing a secret value by name for one request (default reads `Config.Redacted(name)`) | `Egress.Vault` |
| `Secrets.Audit` | Service recording each egress decision (default logs the decision) | `Egress.Audit` |

A binding has the shape `{ name, hosts, methods? }`:
- `name` must match `^[A-Z_][A-Z0-9_]{0,63}$`.
- `hosts` contains 1 to 16 hosts.
- `methods` selects from `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, and `DELETE`.

### Rules

1. **Exact audience matching.** Substitution occurs only when the request's host exactly matches one of the binding's `hosts`, the HTTP method is in `methods`, the port is the scheme's default port, and the scheme is `https:`. Every host must be a lowercase DNS name — no wildcards, IP addresses, or single-label hostnames.
2. **Headers only.** Placeholders appearing in URLs or request bodies are never substituted and reach the remote host verbatim as placeholders.
3. **No automatic redirects.** A `3xx` response is returned to the caller with its `Location` header scrubbed so any follow-up request undergoes full egress verification again.
4. **Multi-encoding streaming echo scrubbing.** Every secret value active in the egress policy is scrubbed from response headers and bodies regardless of which host responded — covering the raw value as well as its percent-encoded, JSON-escaped, and base64 encodings, across chunk boundaries during streaming.
5. **Pre-flight audit by name.** Every egress decision records host, method, outcome, and secret names before transmission. If auditing fails, the request is never sent. Secret values are never recorded in audit entries.
6. **Default-deny egress.** Any host not listed in a binding is refused unless explicitly listed in `allow`.
7. **Strict size and character bounds.** At most `16` placeholders per request and `64 KiB` of headers after substitution. Each secret value must be `8 bytes` to `16 KiB` of text with no control characters (preventing header injection/splitting).
8. **Derived, scope-bound placeholders.** `Placeholder.minter` derives placeholders with HMAC-SHA-256 from a host key, a scope identifier, and the secret name. A different scope produces different placeholders, and stale placeholders from another scope fail with `unknown_placeholder`. Inside a durable run, the scope is the run id so placeholders captured in recorded steps remain valid across restarts. The minting key is read from `Config.Redacted("SECRETS_PLACEHOLDER_KEY")` (at least 32 characters); if absent, the layer generates an ephemeral per-process key.
9. **Injectable vault.** Tests provide a fixture `Secrets.Vault`; production deployments provide a vault backed by their secret manager.

Refusal codes follow a closed list of eight values: `invalid_url`, `port_not_allowed`, `host_not_allowed`, `unknown_placeholder`, `secret_not_allowed`, `insecure_scheme`, `too_many_placeholders`, and `headers_too_large`.

### What it does not stop

- **Abuse of an allowed host.** Any code holding a placeholder can invoke allowed endpoints on that secret's bound hosts. Bind the narrowest set of hosts and HTTP methods possible.
- **Transformed echoes.** A remote server that hashes, reverses, or transforms a secret before echoing it back defeats scrubbing.
- **Secrets required in request bodies.** APIs that accept credentials only inside the request body or URL query string cannot use header-only placeholders.
- **Bypassing the egress layer.** Untrusted processes in a sandbox must have all outbound traffic routed through `Secrets.forward` with direct network access blocked ([`Experimental.Sandbox`](std-sandbox.md)).
- **CLIs requiring ambient environment credentials.** A coding-agent CLI that requires a raw credential in its process environment holds that credential directly and must be isolated accordingly.

### Defense-in-depth placement

| Layer | What it stops |
| --- | --- |
| `Redacted` (Effect) | Accidental printing/logging of a value |
| [Capabilities](../durable/capabilities.md) | Requests to disallowed hosts or actions |
| `Experimental.Secrets.egress` | Untrusted steps or journals ever holding the secret value |
| [`Experimental.Sandbox`](std-sandbox.md) | A process reading another process's memory or host filesystem |

Model API keys are a separate case: [`Experimental.Model`](std-model.md) reads provider keys via `Config` inside the host layer and never hands them to steps, so model calls do not require placeholders.

### Host requirements

Requires `HttpClient` only. The package imports no Node built-ins and runs on Node, Bun, Cloudflare Workers, and browsers. With Effect's Fetch client, the egress enforces `redirect: "manual"`; any custom `HttpClient` must likewise disable automatic redirect following.

## Comparison

Equivalent request in hand-written `@smthrs/secrets` TypeScript:

```ts
import { Egress } from "@smthrs/secrets"
import * as Effect from "effect/Effect"
import { FetchHttpClient, HttpClientRequest } from "effect/http"
import * as Layer from "effect/Layer"
import * as Redacted from "effect/Redacted"

const PLACEHOLDER = "<prefix>-secret-" + "0".repeat(64)

const policy: Egress.Policy = {
  secrets: [{ name: "STRIPE_KEY", placeholder: PLACEHOLDER, hosts: ["api.stripe.com"], methods: ["GET", "POST"] }],
  allow: []
}

const request = HttpClientRequest.get("https://api.stripe.com/v1/charges").pipe(
  HttpClientRequest.setHeader("authorization", `Bearer ${PLACEHOLDER}`)
)

const host = Layer.mergeAll(
  FetchHttpClient.layer,
  Layer.succeed(Egress.Vault, Egress.Vault.of({ reveal: () => Effect.succeed(Redacted.make("sk_live_...")) })),
  Layer.succeed(Egress.Audit, Egress.Audit.of({ record: (entry) => Effect.log("egress", entry.outcome) }))
)

export const charges = Egress.execute(request, policy).pipe(Effect.provide(host))
```

| Program | Tokens (`o200k_base`) | Lines |
| --- | --- | --- |
| `Experimental.Secrets.egress` | 97 | 7 |
| Hand-written `@smthrs/secrets` | 261 | 24 |

## Design principles

- **Zero compiler changes.** Pure Effect layer decorating `HttpClient` in place alongside `Redacted` and `Config`.
- **Safe durable journals.** Task inputs and journals may record placeholders without ever storing secret values.
- **Pluggable custody and auditing.** `Secrets.Vault` and `Secrets.Audit` are independent Effect services.

## Alternatives considered

- **`Redacted` alone.** Protects logs, but any code holding a `Redacted` can unwrap it.
- **Static global placeholders per secret name.** A placeholder leaked from one run would remain valid in every other run; per-scope HMAC derivation limits blast radius.
- **Compiler information-flow `secret` types.** Heavy type-system complexity that breaks at the first raw `.ts` import boundary.
- **Passing secrets via sandbox environment variables.** Exposes raw values directly to the sandboxed process.
- **Folding egress into `Experimental.Capability`.** Capabilities decide whether a request is permitted; egress rewrites headers and scrubs responses — keeping them separate keeps each simple.

## Open questions

1. **Headers-only substitution.** Keeping substitution restricted to HTTP headers avoids leaking credentials into proxy URL logs or arbitrary JSON bodies.
2. **Non-HTTP credentials.** Database passwords and SSH keys have no HTTP request to rewrite and remain outside `Secrets.egress`.
3. **Cache reuse across key rotation.** Binding names and allowed hosts participate in cache keys while secret values never do, allowing cached steps to survive key rotation.

## Related specifications

- [Capabilities](../durable/capabilities.md): policy checks running alongside egress substitution.
- [`Experimental.Sandbox`](std-sandbox.md): routing sandboxed guest traffic through `Secrets.forward`.
- [`Experimental.Model`](std-model.md): host-side `Config` handling for model API keys.
- [`Experimental.Durable`](../durable/std-durable.md): per-run placeholder scoping across restarts.


## Carried over from VIP-68 (main, through 2026-12-08)

Status in VIP-68 as last updated on main:

> **Status:** accepted by Will, 2026-11-23 — **standard library only (no compiler or language changes)**. Will: "58 I accept. I accept every other language proposal but ones that don't require a change to the language and are purely library functions that don't require compiler changes at all should be marked as such". Implemented in the runtime as `Experimental.Secrets` (2026-11-30): `egress`, `placeholder`, `forward`, `Vault`, `Audit` and the closed refusal list, each with behavior tests. Inside a durable run the placeholder scope is the run, and tests show no value reaching a journal or a log. A run resumed on another host needs the same `SECRETS_PLACEHOLDER_KEY` there. The [coverage table](../archived/2026-11-30-stdlib-coverage.md), checked by a test, maps each name this VIP specifies to its export and a test that uses it, as of 2026-11-30.
