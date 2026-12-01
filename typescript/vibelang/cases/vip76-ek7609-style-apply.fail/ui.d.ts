export interface ServiceA { readonly _service: "A" }

export interface VoidElement<out Msg, out R = never, out Tag extends string = string> {
  readonly _msg?: (_: never) => Msg
  readonly _r?: (_: never) => R
  readonly _tag: Tag
  class(name: string): VoidElement<Msg, R, Tag>
  key(k: string): VoidElement<Msg, R, Tag>
  value(v: string): VoidElement<Msg, R, Tag>
  attr(name: string, value: string): VoidElement<Msg, R, Tag>
  on(ev: "click", handler: Msg): VoidElement<Msg, R, Tag>
  on(ev: "keydown", handler: (e: { readonly key: string }) => Msg | undefined, opts?: { readonly preventDefault?: boolean | "always" }): VoidElement<Msg, R, Tag>
}

export interface Element<out Msg, out R = never, out Tag extends string = string>
  extends VoidElement<Msg, R, Tag> {
  class(name: string): Element<Msg, R, Tag>
  key(k: string): Element<Msg, R, Tag>
  style(s: Readonly<Record<string, string | number | boolean>>): Element<Msg, R, Tag>
  attr(name: string, value: string): Element<Msg, R, Tag>
  on(ev: "click", handler: Msg): Element<Msg, R, Tag>
  on(ev: "keydown", handler: (e: { readonly key: string }) => Msg | undefined, opts?: { readonly preventDefault?: boolean | "always" }): Element<Msg, R, Tag>
  children<const C extends ReadonlyArray<ViewInput<Msg, any>>>(
    ...items: C
  ): Element<Msg, R | ExtractR<C[number]>, Tag>
}

export type ViewInput<Msg, R = never> =
  | VoidElement<Msg, R, any>
  | Element<Msg, R, any>
  | string
  | number
  | null
  | undefined
  | false
  | ReadonlyArray<ViewInput<Msg, R>>

export type ExtractR<T> =
  T extends ReadonlyArray<infer U> ? ExtractR<U>
  : T extends { readonly _r?: (_: never) => infer R } ? R
  : never

export interface HtmlH<Msg> {
  readonly div: Element<Msg, never, "div">
  readonly main: Element<Msg, never, "main">
  readonly button: Element<Msg, never, "button">
  readonly span: Element<Msg, never, "span">
  readonly p: Element<Msg, never, "p">
  readonly ul: Element<Msg, never, "ul">
  readonly li: Element<Msg, never, "li">
  readonly input: VoidElement<Msg, never, "input">
  keepAlive<R>(content: (s: KeepAliveH<Msg>) => ViewInput<Msg, R>): Element<Msg, R, "div">
}

export interface KeepAliveH<Msg> extends HtmlH<Msg> {
  readonly _keepAlive: true
}

export interface OpenTuiH<Msg> {
  readonly box: Element<Msg, never, "box">
  readonly text: Element<Msg, never, "text">
  readonly span: Element<Msg, never, "span">
}

export type LiteralKey<K extends string> = string extends K ? never : K

export declare function makeHtmlComponent<Msg, R>(
  view: (h: HtmlH<Msg>) => ViewInput<Msg, R>
): { readonly _r: R }

export declare function makeOpenTuiComponent<Msg, R>(
  view: (h: OpenTuiH<Msg>) => ViewInput<Msg, R>
): { readonly _r: R }

export declare function mountNoDeps(comp: { readonly _r: never }): void
export declare function provideA<R>(comp: { readonly _r: R }): { readonly _r: Exclude<R, ServiceA> }

export declare function ServiceChild<Msg>(
  h: HtmlH<Msg>,
  opts: { readonly key: string }
): Element<Msg, ServiceA, "div">

export declare function KeepAliveChild<Msg, K extends string>(
  s: KeepAliveH<Msg>,
  opts: { readonly key: LiteralKey<K> }
): Element<Msg, never, "div">

export declare function dialogTrigger<Msg, R>(
  el: Element<Msg, R, "button">
): Element<Msg, R, "button">
