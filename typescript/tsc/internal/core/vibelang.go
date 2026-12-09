package core

import (
	"maps"
	"slices"
)

// VibeLangOptions is compilerOptions.vibelang in tsconfig.json, the
// project's VibeLang settings (design decision D34).
type VibeLangOptions struct {
	// VibeOnly distinguishes a modern section from an explicitly empty legacy
	// object, whose replacement semantics must remain intact during migration.
	VibeOnly bool `json:"-"`
	// InvalidSeverities shadows inherited entries during merging, without applying
	// an invalid value or exposing it in the effective serialized configuration.
	InvalidSeverities map[string]bool `json:"-"`
	// Severities is the release configuration, separate from legacy diagnostics.
	Severities map[string]string `json:"severities,omitzero"`
	// EffectGlobals controls the value exports of effect/Effect in .vibe files
	// (VIP-6). Unknown means true.
	EffectGlobals Tristate `json:"effectGlobals,omitzero"`
	EffectModules Tristate `json:"effectModules,omitzero"`
	// SidecarDir is vibe.sidecarDir, the absolute directory that holds the
	// project's declaration sidecars, or "" for x.d.vibe.ts beside x.vibe
	// (VIP-27, decided detail 268). It may still begin with ${configDir}
	// until the selected config's directory substitutes it.
	SidecarDir string `json:"sidecarDir,omitzero"`
	// ProofDir is vibe.proofDir, the absolute directory vibelang prove writes
	// its lowering files to, or "" for proofs in the selected config's
	// directory (VIP-43, Appendix F "Configuration"). It may still begin
	// with ${configDir} until the selected config's directory substitutes it.
	ProofDir string `json:"proofDir,omitzero"`
	// Experimental is vibe.experimental, the experimental features the
	// project opts in to (VIP-30, clarified 2026-11-11). Nil inherits.
	Experimental []string `json:"experimental,omitzero"`
	// SyntaxMode is vibe.syntax (VIP-82): "both" (default), "human", or
	// "machine". Empty inherits from extended configs or defaults to "both".
	SyntaxMode string `json:"syntax,omitzero"`

	// TrustedPackages are package-name globs granted D22 trust (D261).
	TrustedPackages []string `json:"trustedPackages,omitzero"`
	// Diagnostics maps an EK code in VibeLangAdjustableCodes, such as "EK9204",
	// to "error", "warning", or "off".
	Diagnostics map[string]string `json:"diagnostics,omitzero"`
}

// VibeLangAdjustableCodes are the EK codes whose category compilerOptions.vibelang
// and @vibelang-diagnostics comments may change (D34, D241): EK1012, EK9204, EK4406, EK4409, EK9100,
// the rules taken from Effect's language service, EK4801-EK4825, except
// EK4813, which stands in for a TypeScript error, and the TypeScript-style
// forms, EK4830-EK4837. EK4838, an owned fiber that leaves its region, is an
// error no setting lowers (D386).
var VibeLangAdjustableCodes = []string{
	"EK1012", "EK9204", "EK3205", "EK4406", "EK4409", "EK9100",
	"EK4801", "EK4802", "EK4803", "EK4804", "EK4805", "EK4806", "EK4807", "EK4808", "EK4809", "EK4810",
	"EK4811", "EK4812", "EK4814", "EK4815", "EK4816", "EK4817", "EK4818", "EK4819", "EK4820",
	"EK4821", "EK4822", "EK4823", "EK4824", "EK4825",
	"EK4830", "EK4831", "EK4832", "EK4833", "EK4834", "EK4835", "EK4836", "EK4837", "EK4839", "EK4840", "EK4841", "EK4842", "EK4853", "EK4854", "EK4855", "EK4856",
	"EK4901", "EK4903", "EK4904", "EK4905", "EK4906",
}

// VibeExperimentalBuiltins is the vibe.experimental feature that opts in to
// what is built from the open built-in set, VIPs 55 to 73: task and workflow
// declarations and the Experimental.Durable, Human, Eval, Scorer, Memory,
// Fuzz, FuzzSimulation and Test modules.
const VibeExperimentalBuiltins = "builtins"

// VibeExperimentalFeatures are the names vibe.experimental accepts.
var VibeExperimentalFeatures = []string{VibeExperimentalBuiltins}

// VibeSyntaxBoth, VibeSyntaxHuman and VibeSyntaxMachine are the valid
// values of vibe.syntax and the --syntax CLI flag (VIP-82).
const (
	VibeSyntaxBoth    = "both"
	VibeSyntaxHuman   = "human"
	VibeSyntaxMachine = "machine"
)

// VibeSyntaxModes are the names vibe.syntax accepts.
var VibeSyntaxModes = []string{VibeSyntaxBoth, VibeSyntaxHuman, VibeSyntaxMachine}

// Equals reports whether o and other hold the same settings.
func (o *VibeLangOptions) Equals(other *VibeLangOptions) bool {
	if o == nil || other == nil {
		return o == other
	}
	return o.VibeOnly == other.VibeOnly && maps.Equal(o.Severities, other.Severities) && maps.Equal(o.InvalidSeverities, other.InvalidSeverities) && o.EffectGlobals == other.EffectGlobals && o.EffectModules == other.EffectModules && o.SidecarDir == other.SidecarDir && o.ProofDir == other.ProofDir && slices.Equal(o.Experimental, other.Experimental) && o.SyntaxMode == other.SyntaxMode && slices.Equal(o.TrustedPackages, other.TrustedPackages) && maps.Equal(o.Diagnostics, other.Diagnostics)
}

// EffectiveEquals compares only the compile-time VibeLang settings that affect
// checking or emit (ignoring merge bookkeeping such as VibeOnly and
// InvalidSeverities, and treating nil and an all-default struct as equal).
func (o *VibeLangOptions) EffectiveEquals(other *VibeLangOptions) bool {
	var a, b VibeLangOptions
	if o != nil {
		a = *o
	}
	if other != nil {
		b = *other
	}
	return maps.Equal(a.Severities, b.Severities) &&
		a.EffectGlobals == b.EffectGlobals &&
		a.EffectModules == b.EffectModules &&
		a.SidecarDir == b.SidecarDir &&
		slices.Equal(a.Experimental, b.Experimental) &&
		a.SyntaxMode == b.SyntaxMode &&
		slices.Equal(a.TrustedPackages, b.TrustedPackages) &&
		maps.Equal(a.Diagnostics, b.Diagnostics)
}

// VibeSeverityCode implements VIP-30/34/38, details 57 and 77. Legacy
// checker messages outside Appendix B remain available only through the legacy
// configuration. Appendix B categories, not legacy defaults, decide admission.
func VibeSeverityCode(code string) bool {
	if VibeDiagnosticErrorVariants[code] {
		return false
	}
	category := VibeDiagnosticCategories[code]
	if category == "warning" || category == "lint warning" {
		return true
	}
	_, ok := VibeImportedLintCodes[code]
	return ok
}

// MergeVibeSettings merges release keys without changing legacy replacement
// semantics. Clone maps so siblings extending the same base stay independent.
func MergeVibeSettings(base, child *VibeLangOptions) *VibeLangOptions {
	if base == nil {
		return child
	}
	if child == nil {
		return base
	}
	result := *child
	if child.VibeOnly && !base.VibeOnly {
		result.VibeOnly = false
		result.Diagnostics = base.Diagnostics
		result.TrustedPackages = base.TrustedPackages
	}
	result.Severities = maps.Clone(base.Severities)
	if child.Severities != nil {
		if result.Severities == nil {
			result.Severities = map[string]string{}
		}
		maps.Copy(result.Severities, child.Severities)
	}
	result.InvalidSeverities = maps.Clone(base.InvalidSeverities)
	if len(child.InvalidSeverities) != 0 {
		if result.InvalidSeverities == nil {
			result.InvalidSeverities = map[string]bool{}
		}
		maps.Copy(result.InvalidSeverities, child.InvalidSeverities)
		for code := range child.InvalidSeverities {
			delete(result.Severities, code)
		}
	}
	for code := range child.Severities {
		delete(result.InvalidSeverities, code)
	}
	if len(result.InvalidSeverities) == 0 {
		result.InvalidSeverities = nil
	}
	if result.EffectGlobals == TSUnknown {
		result.EffectGlobals = base.EffectGlobals
	}
	if result.EffectModules == TSUnknown {
		result.EffectModules = base.EffectModules
	}
	if result.SidecarDir == "" {
		result.SidecarDir = base.SidecarDir
	}
	if result.ProofDir == "" {
		result.ProofDir = base.ProofDir
	}
	if result.Experimental == nil {
		result.Experimental = base.Experimental
	}
	if result.SyntaxMode == "" {
		result.SyntaxMode = base.SyntaxMode
	}
	return &result
}

// VibeLintPorts bridges the legacy VibeLang ports to the imported code registry
// until the ports are retired. Populated once at startup by the lint adapter.
var VibeLintPorts = map[string][]string{}
