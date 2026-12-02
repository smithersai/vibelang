# `jsx` plugin

Enables JSX syntax in `.vibex` source files by lowering `.vibex` modules to virtual `.tsx` files through the `tsgo` `contentMappers` pipeline, preserving TypeScript's exact JSX scanning, checking, and emit semantics alongside all VibeLang plugins.

## Surface syntax

```vibex
export function ProfileCard(props: { name: string; role: "admin" | "member" }) {
  return (
    <section class="card">
      <h2>{props.name |> titleCase(%)}</h2>
      {match (props.role) { when "admin": <Badge/>; default: null; }}
    </section>
  )
}
```

## Lowering target

- `.vibex` lowers via `contentMappers` to `.tsx` (`ScriptKindTSX` / `LanguageVariantJSX`).
- Emits `.jsx` under `"jsx": "preserve"` and `.js` otherwise, plus public `.d.ts` and `.d.vibex.ts` compatibility sidecars.

## Specifications

- [`.vibex` (VibeLang with JSX)](vibex.md) — file kind semantics, `<` disambiguation, JSX containers, Effect/throw interaction, emit and resolution rules, and all 39 syntax disambiguation cases.
- [TSRX typed JSX for `@effect/ui`](tsrx-typed-jsx.md) — typed `.vibex` components for `@effect/ui` (from VIP-76).
