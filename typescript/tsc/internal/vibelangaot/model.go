// Package vibelangaot implements Effect-aware Ahead-of-Time (AOT) compilation
// for VibeLang (.vibe) programs.
//
// Rather than lowering .vibe syntax to Effect 4's megamorphic FiberImpl.runLoop
// and dynamic string-keyed Context maps (which defeat Bun AOT's static layout,
// devirtualization, escape analysis, and --trim passes), vibelangaot performs
// whole-program static Effect analysis and lowers directly to either:
//   - TargetBun: 100%-typed monomorphic TypeScript with zero `effect` runtime
//     imports, direct-style error channels, static evidence structs, zero-alloc
//     scoped try/finally, and a compiled SharedArrayBuffer+Atomics Worker pool
//     for multi-core parallel Effects, compiled via `bun compile`.
//   - TargetNative: typed C23 compiled via clang -O3 with an embedded M:N
//     work-stealing pthread Effect runtime for Go-like startup, memory, and
//     shared-memory multi-core fiber execution.
package vibelangaot

import "github.com/microsoft/TypeScript/tsc/internal/ast"

// Target selects the output backend for AOT compilation.
type Target string

const (
	// TargetBun emits Bun-AOT-optimal TypeScript (plus optional Worker file)
	// and compiles it with `bun compile`.
	TargetBun Target = "bun"
	// TargetNative emits typed C23 linked with the native M:N work-stealing
	// Effect runtime and compiles it with clang.
	TargetNative Target = "native"
)

// EffectTier classifies the statically proven runtime requirements of an
// effect function or effect block.
type EffectTier uint8

const (
	// TierPure cannot fail, suspend, or require Effect fiber machinery.
	// Compiles to a plain direct function.
	TierPure EffectTier = iota
	// TierSyncFail may fail with typed errors but never suspends.
	// Compiles to a direct-style function using the zero-alloc $EffectRT slot.
	TierSyncFail
	// TierAsync may suspend, fork fibers, race, or run concurrent tasks.
	// Compiles to a direct typed coroutine with structured cancellation.
	TierAsync
)

// String returns a human-readable name for the effect tier.
func (t EffectTier) String() string {
	switch t {
	case TierPure:
		return "pure-direct"
	case TierSyncFail:
		return "sync-error-channel"
	case TierAsync:
		return "async-coroutine"
	default:
		return "unknown"
	}
}

// FieldDecl describes a named, typed field of an error, data variant, interface,
// or class struct.
type FieldDecl struct {
	Name     string
	TypeText string
	Readonly bool
	Optional bool
}

// ErrorDecl represents a VibeLang `error Name { fields... }` declaration.
type ErrorDecl struct {
	Name   string
	TagID  int
	Fields []FieldDecl
	Node   *ast.Node
}

// MethodSig describes a method on a `service` declaration.
type MethodSig struct {
	Name       string
	Params     []ParamDecl
	ReturnText string
	SuccessTy  string
	ErrorTy    string
	CanFail    bool
	CanSuspend bool
	flow       EffectFn
}

// ParamDecl describes a function or method parameter.
type ParamDecl struct {
	Name     string
	TypeText string
	Optional bool
	Rest     bool
	Default  *ast.Node
}

// ServiceDecl represents a VibeLang `service Name { methods... }` declaration.
type ServiceDecl struct {
	Name    string
	Key     string
	Methods []MethodSig
	Node    *ast.Node
}

// DataVariant represents one variant of a VibeLang `data Name { ... }` union.
type DataVariant struct {
	Name   string
	TagID  int
	Fields []FieldDecl
}

// DataDecl represents a VibeLang `data Name { ... }` tagged union declaration.
type DataDecl struct {
	Name     string
	Variants []DataVariant
	Node     *ast.Node
}

// EffectFn represents an analyzed `effect function` or module-level effect binding.
type EffectFn struct {
	Name             string
	Node             *ast.Node // FunctionDeclaration, ArrowFunction, or FunctionExpression
	Params           []ParamDecl
	SuccessTy        string
	ErrorTy          string
	Tier             EffectTier
	CanFail          bool
	UsesRT           bool // true if function itself fails OR catches a failing callee
	CanSuspend       bool
	UsesScope        bool
	NeedsEnv         bool
	RequiredServices []string
	Callees          []string
	Exported         bool
	EscapesAsValue   bool
	calls            map[*EffectFn]bool // true for a call outside a catch
}

// PlainFn represents a non-effect helper function in the source module.
type PlainFn struct {
	Name       string
	Node       *ast.Node
	Params     []ParamDecl
	ReturnType string
	Exported   bool
	PureCPU    bool // eligible to be cloned into multi-core worker modules
}

// ServiceImpl binds a service name to a concrete implementation expression.
type ServiceImpl struct {
	ServiceName string
	ImplExpr    *ast.Node // object literal of methods/values
	LayerName   string    // optional const variable holding Layer.succeed(...)
}

// ParallelKernel represents a statically proven Sendable CPU-parallel workload
// discovered inside `for concurrent` or `try.all` that can execute across
// multiple OS threads.
type ParallelKernel struct {
	ID          int
	Name        string
	CalleeName  string // name of the effect or plain function executed per task
	CallNode    *ast.Node
	ArgNames    []string
	IsInt32     bool
	Sendability SendabilityResult
}

// Program holds the complete whole-program Effect-aware AOT representation.
type Program struct {
	EntryFile        *ast.SourceFile
	SourceFiles      []*ast.SourceFile
	Errors           []*ErrorDecl
	ErrorByName      map[string]*ErrorDecl
	Services         []*ServiceDecl
	ServiceByName    map[string]*ServiceDecl
	ServiceImpls     map[string]*ServiceImpl
	LayerAliases     map[string][]string // Layer const name -> service names provided
	DataDecls        []*DataDecl
	DataByName       map[string]*DataDecl
	SchemaDecls      []*SchemaDecl
	SchemaByName     map[string]*SchemaDecl
	EffectFns        []*EffectFn
	EffectFnByName   map[string]*EffectFn
	EffectFnByNode   map[*ast.Node]*EffectFn
	PlainFns         []*PlainFn
	PlainFnByName    map[string]*PlainFn
	ParallelKernels  []*ParallelKernel
	KernelByCallNode map[*ast.Node]*ParallelKernel
	ColdEscapes      []ColdEscapeSite
	ScopeSpecs       []ScopeFrameSpec
	MaskSpecs        []MaskRegionSpec
	TopLevelStmts    []*ast.Node
	UsesAsync        bool
	UsesScopes       bool
	UsesConcurrency  bool
	UsesParallelPool bool
	UsesEffectBridge bool
}

// Stats summarizes the static optimizations achieved by Effect-aware AOT analysis.
type Stats struct {
	TotalEffectFns      int
	PureDirectFns       int
	SyncErrorChannelFns int
	AsyncCoroutineFns   int
	ServicesMonomorphed int
	ErrorsTagged        int
	ParallelKernels     int
	ScopedZeroAlloc     int
}

// ComputeStats tallies optimization metrics for reporting.
func (p *Program) ComputeStats() Stats {
	s := Stats{
		TotalEffectFns:      len(p.EffectFns),
		ServicesMonomorphed: len(p.ServiceImpls),
		ErrorsTagged:        len(p.Errors),
		ParallelKernels:     len(p.ParallelKernels),
	}
	for _, fn := range p.EffectFns {
		switch fn.Tier {
		case TierPure:
			s.PureDirectFns++
		case TierSyncFail:
			s.SyncErrorChannelFns++
		case TierAsync:
			s.AsyncCoroutineFns++
		}
		if fn.UsesScope {
			s.ScopedZeroAlloc++
		}
	}
	return s
}
