package vibelangaot

import (
	"fmt"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// RuntimeABIVersion identifies the frozen $EffectRT / $Fiber / $ThreadPool /
// EffectBridge ABI shared across commits #1-#10.
const RuntimeABIVersion = 1

// SABControlLayout defines the frozen Int32Array header word indices (0..15,
// 64 bytes total) for the SharedArrayBuffer multi-core Worker pool.
const (
	SABWordGeneration     = 0  // monotonic batch counter; -1 signals worker shutdown
	SABWordNextTask       = 1  // atomic work-stealing cursor
	SABWordTotalTasks     = 2  // number of tasks in active batch
	SABWordCancelFlag     = 3  // 1 = structured interruption requested
	SABWordCompletedTasks = 4  // atomic completion counter
	SABWordKernelID       = 5  // dispatched ParallelKernel.ID
	SABWordReadyWorkers   = 6  // worker startup barrier counter
	SABWordErrorFlag      = 7  // 1 = at least one worker recorded a typed failure
	SABWordErrorTag       = 8  // winning error tag when SABWordErrorFlag == 1
	SABWordPayloadBytes   = 9  // byte stride per encoded task payload
	SABHeaderBytes        = 64 // byte length of the shared control header
)

// MaxSyncRecursionDepth bounds synchronous direct-style effect recursion before
// trampolining onto the heap continuation path (Theorem 4).
const MaxSyncRecursionDepth = 256

// SendabilityKind classifies whether an effect body or captured binding can
// safely execute across OS threads in the compiled Worker pool.
type SendabilityKind uint8

const (
	// SendableUnknown means Sendability has not been analyzed yet.
	SendableUnknown SendabilityKind = iota
	// SendablePure means the body has no captures or only immutable primitive/struct values.
	SendablePure
	// SendableValue means all captured/argument values serialize cleanly via WireLayout.
	SendableValue
	// NotSendableMutableCapture means the body mutates or reads a mutable outer binding.
	NotSendableMutableCapture
	// NotSendableService means the body depends on a non-sendable service or host I/O.
	NotSendableService
	// NotSendableForeignEffect means the body delegates to an opaque Effect 4 value.
	NotSendableForeignEffect
)

// String returns a readable Sendability classification label.
func (k SendabilityKind) String() string {
	switch k {
	case SendablePure:
		return "sendable-pure"
	case SendableValue:
		return "sendable-value"
	case NotSendableMutableCapture:
		return "not-sendable:mutable-capture"
	case NotSendableService:
		return "not-sendable:service"
	case NotSendableForeignEffect:
		return "not-sendable:foreign-effect"
	default:
		return "unknown"
	}
}

// IsSendable reports whether the classification permits multi-core Worker execution.
func (k SendabilityKind) IsSendable() bool {
	return k == SendablePure || k == SendableValue
}

// WireFieldType classifies scalar/struct fields packed into SharedArrayBuffer.
type WireFieldType uint8

const (
	WireInt32      WireFieldType = iota + 1 // signed 32-bit integer
	WireFloat64                             // double-precision number
	WireBool                                // Boolean flag
	WireString                              // string reference
	WireStruct                              // embedded struct
	WireInt32Array                          // reference to signed 32-bit integers
)

// WireField describes one field's byte offset in a SAB binary struct layout.
type WireField struct {
	Name   string
	Type   WireFieldType
	Offset int
	Size   int
}

// WireLayout describes the binary layout of a Sendable struct/data payload.
type WireLayout struct {
	TypeName  string
	TagID     int
	ByteSize  int
	Alignment int
	Fields    []WireField
}

// ComputeWireLayout packs fields with natural alignment (4 or 8 bytes) and
// returns the total padded struct size.
func ComputeWireLayout(typeName string, tagID int, fields []FieldDecl) WireLayout {
	layout := WireLayout{TypeName: typeName, TagID: tagID, Alignment: 4}
	offset := 4 // leading int32 discriminant tag
	for _, f := range fields {
		wt, sz, align := wireSpecForTS(f.TypeText)
		if align > layout.Alignment {
			layout.Alignment = align
		}
		if rem := offset % align; rem != 0 {
			offset += align - rem
		}
		layout.Fields = append(layout.Fields, WireField{
			Name:   f.Name,
			Type:   wt,
			Offset: offset,
			Size:   sz,
		})
		offset += sz
	}
	if rem := offset % layout.Alignment; rem != 0 {
		offset += layout.Alignment - rem
	}
	layout.ByteSize = offset
	return layout
}

func wireSpecForTS(tsType string) (WireFieldType, int, int) {
	switch tsType {
	case "int32":
		return WireInt32, 4, 4
	case "boolean":
		return WireBool, 4, 4
	case "string":
		return WireString, 8, 4 // (offset: int32, byteLen: int32) in string arena
	default:
		return WireFloat64, 8, 8
	}
}

// SendabilityResult records the static Sendability verdict for a parallel site.
type SendabilityResult struct {
	Kind      SendabilityKind
	Reason    string
	Symbol    string
	ArgLayout *WireLayout
	RetLayout *WireLayout
}

// ColdEscapeSite records an AST expression where an effect function is invoked
// without `try` (or passed as a value), requiring a cold thunk or EffectBridge.
type ColdEscapeSite struct {
	FnName string
	Node   *ast.Node
	Reason string
}

// ScopeFrameSpec summarizes a `scoped`/`acquireRelease`/`ensuring`/`onExit` site.
type ScopeFrameSpec struct {
	Node            *ast.Node
	InlineTryFinal  bool // true when all releases are statically known and non-escaping
	HasAsyncRelease bool
	ReleaseCount    int
}

// MaskRegionSpec records an `uninterruptible`, `restore`, or `interruptible` block.
type MaskRegionSpec struct {
	Node  *ast.Node
	Kind  string // "uninterruptible" | "restore" | "interruptible"
	Depth int
}

// SchemaDecl represents a VibeLang `schema Name { ... }` or `schema Name = ...` declaration.
type SchemaDecl struct {
	Name       string
	Fields     []FieldDecl
	AliasText  string // non-empty for `schema Code = "a" | "b"`
	Node       *ast.Node
	WireLayout WireLayout
}

// DiffOracleResult is the canonical JSON output contract produced by the
// differential AOT runner and consumed by vibelangfuzz (Commit #8) and E2E
// tests (Commit #9).
type DiffOracleResult struct {
	Kind   string   `json:"kind"` // "effect" | "plain" | "compile-error" | "crash"
	Called []string `json:"called"`
	Events []string `json:"events"`
	Exit   any      `json:"exit"`
	Log    string   `json:"log,omitempty"`
}

// ExplainGateResult is the frozen JSON contract emitted by the performance and
// typed-access CI gate (Commit #10).
type ExplainGateResult struct {
	BinaryBytes       int64   `json:"binaryBytes"`
	TrimmedBytes      int64   `json:"trimmedBytes"`
	FreeAccesses      int     `json:"freeAccesses"`
	TestedAccesses    int     `json:"testedAccesses"`
	ByNameAccesses    int     `json:"byNameAccesses"`
	AppTypedPercent   float64 `json:"appTypedPercent"`
	EffectImportFound bool    `json:"effectImportFound"`
	ColdStartMedianMs float64 `json:"coldStartMedianMs"`
	PeakRSSMB         float64 `json:"peakRssMb"`
}

// Validate checks basic sanity invariants of ExplainGateResult against thresholds.
func (r ExplainGateResult) Validate(minTypedPct float64, forbidEffect bool) error {
	if r.AppTypedPercent < minTypedPct {
		return fmt.Errorf("app typed accesses %.1f%% below floor %.1f%%", r.AppTypedPercent, minTypedPct)
	}
	if forbidEffect && r.EffectImportFound {
		return fmt.Errorf("effect runtime leaked into pure VibeLang AOT binary")
	}
	return nil
}
