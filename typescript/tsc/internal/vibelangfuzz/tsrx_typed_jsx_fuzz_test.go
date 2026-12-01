package vibelangfuzz

import (
	"context"
	"fmt"
	"strings"
	"testing"
)

// Minimal faithful model of @effect/ui's 5-channel type system (Html.Element<Msg, R, E, Node, Tag>,
// VoidElement, OpenTui vocabulary, Component<Msg, R> requirement bubbling, DialogTriggerElement,
// and KeepAlive literal-key enforcement), used for differential type-safety fuzzing between
// the TypeScript builder API and VIP-76 TSRX Typed JSX (.vibex).
const tsrxEffectUiModelDts = `
export interface ServiceA { readonly _service: "A" }
export interface ServiceB { readonly _service: "B" }

export interface VoidElement<out Msg, out R = never, out Tag extends string = string> {
  readonly _msg?: (_: never) => Msg
  readonly _r?: (_: never) => R
  readonly _tag: Tag
  class(name: string): VoidElement<Msg, R, Tag>
  key(k: string): VoidElement<Msg, R, Tag>
  value(v: string): VoidElement<Msg, R, Tag>
  attr(name: string, value: string): VoidElement<Msg, R, Tag>
  on(ev: "click", handler: Msg): VoidElement<Msg, R, Tag>
}

export interface Element<out Msg, out R = never, out Tag extends string = string>
  extends VoidElement<Msg, R, Tag> {
  class(name: string): Element<Msg, R, Tag>
  key(k: string): Element<Msg, R, Tag>
  attr(name: string, value: string): Element<Msg, R, Tag>
  on(ev: "click", handler: Msg): Element<Msg, R, Tag>
  children<const C extends ReadonlyArray<ViewInput<Msg, any>>>(
    ...items: C
  ): Element<Msg, R | ExtractR<C[number]>, Tag>
}

export type ViewInput<Msg, R = never> =
  | VoidElement<Msg, R, any>
  | Element<Msg, R, any>
  | string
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
`

const tsrxConfig = `{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "jsx": "preserve",
    "strict": true,
    "exactOptionalPropertyTypes": true,
    "skipLibCheck": true,
    "declaration": true,
    "outDir": "out",
    "rootDir": "."
  }
}`

type tsrxDiffCase struct {
	name             string
	openTui          bool
	tag              string
	hasChildren      bool
	wrongMsg         bool
	provideR         bool
	triggerWrongTag  bool
	wideKeepAliveKey bool
	controlFlow      string
}

const tsrxDiffHeader = `import {
  type HtmlH, type OpenTuiH,
  makeHtmlComponent, makeOpenTuiComponent,
  mountNoDeps, provideA, ServiceChild, KeepAliveChild, dialogTrigger
} from "./ui.js"
type Msg = "Ok" | "Cancel"
declare const cond: boolean
declare const items: ReadonlyArray<{ readonly id: string; readonly label: string }>
declare const status: "a" | "b"
declare const dynKey: string
`

// renderTsrxDiffPair renders tc as a TypeScript builder program and as the
// TSRX program that must be accepted or rejected with it.
func renderTsrxDiffPair(tc tsrxDiffCase) (tsCode string, vibexCode string) {
	if tc.openTui {
		return renderTsrxOpenTuiPair(tc)
	}
	msgExpr := `"Ok" as const`
	if tc.wrongMsg {
		msgExpr = `123`
	}
	triggerTag := "button"
	if tc.triggerWrongTag {
		triggerTag = "div"
	}
	keepKey := `"profile"`
	if tc.wideKeepAliveKey {
		keepKey = `dynKey`
	}
	tsElem := fmt.Sprintf(`h.%s.on("click", %s)`, tc.tag, msgExpr)
	vbElem := fmt.Sprintf(`<%s on:click={%s} />`, tc.tag, msgExpr)
	if tc.hasChildren {
		tsElem = fmt.Sprintf(`h.%s.on("click", %s).children("go")`, tc.tag, msgExpr)
		vbElem = fmt.Sprintf(`<%s on:click={%s}>go</%s>`, tc.tag, msgExpr, tc.tag)
	}

	tsTrigger := fmt.Sprintf(`dialogTrigger(h.%s.children("Cart"))`, triggerTag)
	vbTrigger := fmt.Sprintf(`{dialogTrigger(<%s>Cart</%s>)}`, triggerTag, triggerTag)

	tsKeep := fmt.Sprintf(`h.keepAlive((s) => KeepAliveChild(s, { key: %s }))`, keepKey)
	vbKeep := fmt.Sprintf(`{h.keepAlive((s) => @{ <KeepAliveChild key={%s} /> })}`, keepKey)

	tsCF, vbCF := renderTsrxControlFlow(tc.controlFlow)
	mount := `mountNoDeps(Comp)`
	if tc.provideR {
		mount = `mountNoDeps(provideA(Comp))`
	}

	tsCode = tsrxDiffHeader + fmt.Sprintf(`
const Comp = makeHtmlComponent((h: HtmlH<Msg>) =>
  h.main.class("page").children(%s, %s, %s, %s)
)
%s
`, tsElem, tsTrigger, tsKeep, tsCF, mount)

	vibexCode = tsrxDiffHeader + fmt.Sprintf(`
const Comp = makeHtmlComponent((h: HtmlH<Msg>) => @(h){
  <main class="page">
    %s
    %s
    %s
    %s
  </main>
})
%s
`, vbElem, vbTrigger, vbKeep, vbCF, mount)

	return tsCode, vibexCode
}

// renderTsrxOpenTuiPair renders the OpenTUI host form of tc.
func renderTsrxOpenTuiPair(tc tsrxDiffCase) (tsCode string, vibexCode string) {
	tsElem := fmt.Sprintf(`h.%s`, tc.tag)
	vbElem := fmt.Sprintf(`<%s />`, tc.tag)
	if tc.hasChildren {
		tsElem = fmt.Sprintf(`h.%s.children("hi")`, tc.tag)
		vbElem = fmt.Sprintf(`<%s>hi</%s>`, tc.tag, tc.tag)
	}
	tsCode = tsrxDiffHeader + fmt.Sprintf(`
const Comp = makeOpenTuiComponent<Msg, any>((h: OpenTuiH<Msg>) => %s)
mountNoDeps(Comp)
`, tsElem)
	vibexCode = tsrxDiffHeader + fmt.Sprintf(`
const Comp = makeOpenTuiComponent<Msg, any>((h: OpenTuiH<Msg>) => @(h){
  %s
})
mountNoDeps(Comp)
`, vbElem)
	return tsCode, vibexCode
}

// renderTsrxControlFlow renders a ServiceChild under the control flow named
// kind, as a builder expression and as the TSRX directive for it.
func renderTsrxControlFlow(kind string) (ts string, vibex string) {
	switch kind {
	case "if":
		return `cond ? ServiceChild(h, { key: "c1" }) : h.p.children("none")`,
			`@if (cond) { <ServiceChild key="c1" /> } @else { <p>none</p> }`
	case "for":
		return `Array.from(items, (it) => ServiceChild(h, { key: it.id }))`,
			`@for (const it of items) { <ServiceChild key={it.id} /> }`
	case "for-empty":
		return `items.length === 0 ? h.p.children("empty") : items.map((it) => ServiceChild(h, { key: it.id }))`,
			`@for (const it of items) { <ServiceChild key={it.id} /> } @empty { <p>empty</p> }`
	case "switch":
		return `(() => { switch (status) { case "a": return ServiceChild(h, { key: "a" }); default: return h.span.children("b"); } })()`,
			`@switch (status) { @case "a": { <ServiceChild key="a" /> } @default: { <span>b</span> } }`
	}
	return `ServiceChild(h, { key: "c1" })`, `<ServiceChild key="c1" />`
}

// TestTsrxTypeSafetyBisimulation verifies across a comprehensive matrix of
// valid and invalid @effect/ui programs that VIP-76 TSRX Typed JSX accepts
// and rejects the exact same programs as the hand-written TypeScript API.
func TestTsrxTypeSafetyBisimulation(t *testing.T) {
	w := NewWorkspace(t)
	cases := []tsrxDiffCase{
		{name: "valid-plain", tag: "button", hasChildren: true, provideR: true, controlFlow: "plain"},
		{name: "valid-if", tag: "button", hasChildren: true, provideR: true, controlFlow: "if"},
		{name: "valid-for", tag: "button", hasChildren: true, provideR: true, controlFlow: "for"},
		{name: "valid-for-empty", tag: "button", hasChildren: true, provideR: true, controlFlow: "for-empty"},
		{name: "valid-switch", tag: "button", hasChildren: true, provideR: true, controlFlow: "switch"},
		{name: "valid-void-input", tag: "input", hasChildren: false, provideR: true, controlFlow: "plain"},
		{name: "valid-opentui-box", openTui: true, tag: "box", hasChildren: true},
		{name: "reject-missing-service-plain", tag: "button", hasChildren: true, provideR: false, controlFlow: "plain"},
		{name: "reject-missing-service-if", tag: "button", hasChildren: true, provideR: false, controlFlow: "if"},
		{name: "reject-missing-service-for", tag: "button", hasChildren: true, provideR: false, controlFlow: "for"},
		{name: "reject-missing-service-switch", tag: "button", hasChildren: true, provideR: false, controlFlow: "switch"},
		{name: "reject-wrong-msg", tag: "button", hasChildren: true, wrongMsg: true, provideR: true, controlFlow: "plain"},
		{name: "reject-wrong-trigger-tag", tag: "button", hasChildren: true, triggerWrongTag: true, provideR: true, controlFlow: "plain"},
		{name: "reject-void-input-children", tag: "input", hasChildren: true, provideR: true, controlFlow: "plain"},
		{name: "reject-wide-keepalive-key", tag: "button", hasChildren: true, wideKeepAliveKey: true, provideR: true, controlFlow: "plain"},
		{name: "reject-html-div-in-opentui", openTui: true, tag: "div", hasChildren: true},
		{name: "reject-opentui-box-in-html", openTui: false, tag: "box", hasChildren: true, provideR: true, controlFlow: "plain"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			assertTsrxMatchesTS(t, w, tc)
		})
	}
}

// FuzzTsrxTypedJsxDifferential fuzzes combinations of hosts, tags, children,
// message types, service requirements, headless triggers, keepAlive keys, and
// TSRX control flow against the TypeScript builder API oracle.
func FuzzTsrxTypedJsxDifferential(f *testing.F) {
	startShortBudget(f)
	for b := byte(0); b < 32; b++ {
		f.Add([]byte{b, b * 3, b * 7})
	}
	w := NewWorkspace(f)
	tags := []string{"button", "div", "input", "box", "text"}
	cfs := []string{"plain", "if", "for", "for-empty", "switch"}
	f.Fuzz(func(t *testing.T, data []byte) {
		if len(data) < 3 {
			return
		}
		tc := tsrxDiffCase{
			openTui:          data[0]&1 != 0,
			tag:              tags[int(data[1])%len(tags)],
			hasChildren:      data[0]&2 != 0,
			wrongMsg:         data[0]&4 != 0,
			provideR:         data[0]&8 != 0,
			triggerWrongTag:  data[0]&16 != 0,
			wideKeepAliveKey: data[0]&32 != 0,
			controlFlow:      cfs[int(data[2])%len(cfs)],
		}
		assertTsrxMatchesTS(t, w, tc)
	})
}

func assertTsrxMatchesTS(t *testing.T, w *Workspace, tc tsrxDiffCase) {
	t.Helper()
	tsCode, vibexCode := renderTsrxDiffPair(tc)
	ctx := context.Background()
	tsRes, err := w.Compile(ctx, Project{
		Config: tsrxConfig,
		Files: map[string]string{
			"ui.d.ts": tsrxEffectUiModelDts,
			"main.ts": tsCode,
		},
	})
	if err != nil {
		t.Fatalf("TS compile error: %v", err)
	}
	vbRes, err := w.Compile(ctx, Project{
		Config: tsrxConfig,
		Files: map[string]string{
			"ui.d.ts":    tsrxEffectUiModelDts,
			"main.vibex": vibexCode,
		},
	})
	if err != nil {
		t.Fatalf("TSRX compile error: %v", err)
	}
	tsFailed := len(tsRes.Diagnostics) > 0
	vbFailed := len(vbRes.Diagnostics) > 0
	if tsFailed != vbFailed {
		t.Fatalf("type-safety divergence for %+v:\nTS failed=%v (%s)\nTSRX failed=%v (%s)\nTS:\n%s\nTSRX:\n%s",
			tc, tsFailed, formatDiags(tsRes.Diagnostics), vbFailed, formatDiags(vbRes.Diagnostics), tsCode, vibexCode)
	}
}

func formatDiags(diags any) string {
	return strings.TrimSpace(fmt.Sprintf("%v", diags))
}
