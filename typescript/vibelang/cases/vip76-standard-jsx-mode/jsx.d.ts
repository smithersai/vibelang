declare namespace JSX {
  interface Element { readonly tag: string }
  interface IntrinsicElements {
    ul: { readonly class?: string }
    li: { readonly key?: number | string }
  }
}
