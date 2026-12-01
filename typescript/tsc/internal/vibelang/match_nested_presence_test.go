package vibelang

import (
	"context"
	"testing"
)

// #689: an object pattern on a property that tests no value, { let x } or
// { x } on required properties of an object type, cannot fail, so its arm
// covers the member its tag names. A literal, a guard, an optional property
// and a property that may be null can each fail, and stay uncounted.
func TestMatchNestedPresencePatternCoverage(t *testing.T) {
	const tagged = `type T={readonly _tag:"A";readonly inner:{readonly x:string}}|{readonly _tag:"B"};`
	for _, tc := range []struct {
		name, source string
		missing      bool
	}{
		{"binding", tagged + `export const f=(t:T)=>match(t){when {_tag:"A",inner:{let x}}:x;when {_tag:"B"}:"b";}`, false},
		{"presence", tagged + `export const f=(t:T)=>match(t){when {_tag:"A",inner:{x}}:"a";when {_tag:"B"}:"b";}`, false},
		{"nested-last", tagged + `export const f=(t:T)=>match(t){when {_tag:"B"}:"b";when {_tag:"A",inner:{let x}}:x;}`, false},
		{"two-levels", `type T={readonly _tag:"A";readonly a:{readonly b:{readonly c:number}}}|{readonly _tag:"B"};export const f=(t:T)=>match(t){when {_tag:"A",a:{b:{let c}}}:c;when {_tag:"B"}:0;}`, false},
		{"union-property", `type T={readonly _tag:"A";readonly inner:{readonly x:string}|{readonly x:number}}|{readonly _tag:"B"};export const f=(t:T)=>match(t){when {_tag:"A",inner:{let x}}:x;when {_tag:"B"}:0;}`, false},
		{"literal", tagged + `export const f=(t:T)=>match(t){when {_tag:"A",inner:{x:"on"}}:1;when {_tag:"B"}:2;}`, true},
		{"missing-key", `type T={readonly _tag:"A";readonly inner:{readonly x:string}|{readonly y:number}}|{readonly _tag:"B"};export const f=(t:T)=>match(t){when {_tag:"A",inner:{x}}:1;when {_tag:"B"}:0;}`, true},
		{"optional-property", `type T={readonly _tag:"A";readonly inner:{readonly x?:string}}|{readonly _tag:"B"};export const f=(t:T)=>match(t){when {_tag:"A",inner:{let x}}:x;when {_tag:"B"}:"b";}`, true},
		{"nullable-property", `type T={readonly _tag:"A";readonly inner:{readonly x:string}|null}|{readonly _tag:"B"};export const f=(t:T)=>match(t){when {_tag:"A",inner:{let x}}:x;when {_tag:"B"}:"b";}`, true},
		{"primitive-property", `type T={readonly _tag:"A";readonly inner:string}|{readonly _tag:"B"};export const f=(t:T)=>match(t){when {_tag:"A",inner:{length}}:1;when {_tag:"B"}:0;}`, true},
		{"length-object", `type T={readonly _tag:"A";readonly inner:{readonly length:number}}|{readonly _tag:"B"};export const f=(t:T)=>match(t){when {_tag:"A",inner:{length}}:1;when {_tag:"B"}:0;}`, true},
		{"empty-object", `type T={readonly _tag:"A";readonly inner:{}}|{readonly _tag:"B"};export const f=(t:T)=>match(t){when {_tag:"A",inner:{}}:1;when {_tag:"B"}:0;}`, true},
		{"method-object", `type T={readonly _tag:"A";readonly inner:{toString():string}}|{readonly _tag:"B"};export const f=(t:T)=>match(t){when {_tag:"A",inner:{toString}}:1;when {_tag:"B"}:0;}`, true},
		{"nested-length-object", `type T={readonly _tag:"A";readonly a:{readonly b:{readonly length:number}}}|{readonly _tag:"B"};export const f=(t:T)=>match(t){when {_tag:"A",a:{b:{length}}}:1;when {_tag:"B"}:0;}`, true},
		{"ten-levels", `type T={readonly _tag:"A";readonly a:{readonly b:{readonly c:{readonly d:{readonly e:{readonly f:{readonly g:{readonly h:{readonly i:{readonly j:{readonly k:number}}}}}}}}}}}|{readonly _tag:"B"};export const f=(t:T)=>match(t){when {_tag:"A",a:{b:{c:{d:{e:{f:{g:{h:{i:{j:{let k}}}}}}}}}}}:k;when {_tag:"B"}:0;}`, false},
		{"nested-literal", `type T={readonly _tag:"A";readonly a:{readonly b:{readonly c:1|2}}}|{readonly _tag:"B"};export const f=(t:T)=>match(t){when {_tag:"A",a:{b:{c:1}}}:1;when {_tag:"B"}:0;}`, true},
		// A discriminant other than _tag reads the same rule (literalArmCovers).
		{"kind-binding", `type T={readonly kind:"A";readonly inner:{readonly x:string}}|{readonly kind:"B"};export const f=(t:T)=>match(t){when {kind:"A",inner:{let x}}:x;when {kind:"B"}:"b";}`, false},
		{"kind-union-property", `type T={readonly kind:"A";readonly inner:{readonly x:string}|{readonly x:number}}|{readonly kind:"B"};export const f=(t:T)=>match(t){when {kind:"A",inner:{let x}}:x;when {kind:"B"}:0;}`, false},
		{"kind-nested-union-property", `type T={readonly kind:"A";readonly a:{readonly inner:{readonly x:string}|{readonly x:number}}}|{readonly kind:"B"};export const f=(t:T)=>match(t){when {kind:"A",a:{inner:{let x}}}:x;when {kind:"B"}:0;}`, false},
		{"kind-union-missing-key", `type T={readonly kind:"A";readonly inner:{readonly x:string}|{readonly y:number}}|{readonly kind:"B"};export const f=(t:T)=>match(t){when {kind:"A",inner:{x}}:1;when {kind:"B"}:0;}`, true},
		{"kind-union-nullable", `type T={readonly kind:"A";readonly inner:{readonly x:string}|{readonly x:number}|null}|{readonly kind:"B"};export const f=(t:T)=>match(t){when {kind:"A",inner:{let x}}:1;when {kind:"B"}:0;}`, true},
		{"kind-union-literal", `type T={readonly kind:"A";readonly inner:{readonly x:string}|{readonly x:number}}|{readonly kind:"B"};export const f=(t:T)=>match(t){when {kind:"A",inner:{x:1}}:1;when {kind:"B"}:0;}`, true},
		{"kind-length-object", `type T={readonly kind:"A";readonly inner:{readonly length:number}}|{readonly kind:"B"};export const f=(t:T)=>match(t){when {kind:"A",inner:{length}}:1;when {kind:"B"}:0;}`, true},
		{"kind-empty-object", `type T={readonly kind:"A";readonly inner:{}}|{readonly kind:"B"};export const f=(t:T)=>match(t){when {kind:"A",inner:{}}:1;when {kind:"B"}:0;}`, true},
		{"kind-method-object", `type T={readonly kind:"A";readonly inner:{toString():string}}|{readonly kind:"B"};export const f=(t:T)=>match(t){when {kind:"A",inner:{toString}}:1;when {kind:"B"}:0;}`, true},
		{"kind-nested-length-object", `type T={readonly kind:"A";readonly a:{readonly b:{readonly length:number}}}|{readonly kind:"B"};export const f=(t:T)=>match(t){when {kind:"A",a:{b:{length}}}:1;when {kind:"B"}:0;}`, true},
		{"kind-union-length-member", `type T={readonly kind:"A";readonly inner:{readonly length:number}|ReadonlyArray<number>}|{readonly kind:"B"};export const f=(t:T)=>match(t){when {kind:"A",inner:{length}}:1;when {kind:"B"}:0;}`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, f, _, _ := editorProgram(t, tc.source)
			missing := false
			for _, d := range p.GetSemanticDiagnostics(context.Background(), f) {
				if d.Code() == EK4701.Code {
					missing = true
				} else {
					t.Errorf("unexpected diagnostic %s", d.String())
				}
			}
			if missing != tc.missing {
				t.Errorf("EK4701=%v, want %v", missing, tc.missing)
			}
		})
	}
}
