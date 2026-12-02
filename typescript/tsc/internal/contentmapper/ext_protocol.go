package contentmapper

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"slices"
	"sync"
	"weak"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/json"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// Opt-in capability names declared in package.json under typescript.contentMapper.capabilities.
const (
	CapabilityCheck = "check"
	CapabilityEmit  = "emit"
)

// Extended content mapper protocol method names.
const (
	MethodCheckFile     = "checkFile"
	MethodQueryType     = "queryType"
	MethodTransformEmit = "transformEmit"
)

// HasCapability reports whether the manifest declares the named opt-in capability.
func (m *Manifest) HasCapability(cap string) bool {
	return m != nil && slices.Contains(m.Capabilities, cap)
}

// CheckDiagnostic describes a compiler or external diagnostic passed to a mapper's checkFile hook.
// Start and Length are in original-source coordinates (using the mapper's negotiated position encoding).
// VirtualStart and VirtualLength carry the corresponding virtual-source span when available.
type CheckDiagnostic struct {
	Index         int    `json:"index"`
	Code          int32  `json:"code"`
	Source        string `json:"source,omitempty"`
	Start         int    `json:"start"`
	Length        int    `json:"length"`
	VirtualStart  int    `json:"virtualStart,omitempty"`
	VirtualLength int    `json:"virtualLength,omitempty"`
	MessageText   string `json:"messageText"`
	Category      string `json:"category"`
}

// TextEdit describes a replacement range in original-source coordinates.
// When FileName is empty, the edit applies to the file being checked.
type TextEdit struct {
	FileName string `json:"fileName,omitempty"`
	Start    int    `json:"start"`
	Length   int    `json:"length"`
	NewText  string `json:"newText"`
}

// DiagnosticFix describes an auto-fix code action attached to a CheckFileDiagnostic.
type DiagnosticFix struct {
	Description string     `json:"description"`
	Edits       []TextEdit `json:"edits"`
}

// CheckFileDiagnostic is a diagnostic returned by checkFile (either new or a replacement),
// supporting optional Category ("error" | "warning" | "suggestion", defaulting to "error")
// and ESLint-style auto-fixes.
type CheckFileDiagnostic struct {
	MessageText string          `json:"messageText"`
	Start       int             `json:"start"`
	Length      int             `json:"length"`
	Code        int32           `json:"code"`
	Category    string          `json:"category,omitempty"`
	Fixes       []DiagnosticFix `json:"fixes,omitempty"`
}

// CheckFileRequest carries the inputs for a host-to-mapper checkFile call.
type CheckFileRequest struct {
	FileName         tspath.RootedFilePath
	OriginalText     string
	Diagnostics      []CheckDiagnostic
	ProjectFileNames []string
}

// CheckFileParams is the wire parameter object for the checkFile request.
type CheckFileParams struct {
	FileName         string            `json:"fileName"`
	ProjectHandle    string            `json:"projectHandle"`
	Diagnostics      []CheckDiagnostic `json:"diagnostics"`
	ProjectFileNames []string          `json:"projectFileNames,omitempty"`
}

// DiagnosticReplacement instructs the host to suppress (Replacement == nil) or rewrite
// (Replacement != nil) the diagnostic at Index from CheckFileParams.Diagnostics.
type DiagnosticReplacement struct {
	Index       int                  `json:"index"`
	Replacement *CheckFileDiagnostic `json:"replacement"`
}

// CheckFileResult is the mapper's response to checkFile.
type CheckFileResult struct {
	Diagnostics        []CheckFileDiagnostic   `json:"diagnostics,omitempty"`
	ReplaceDiagnostics []DiagnosticReplacement `json:"replaceDiagnostics,omitempty"`
	// DiagnosticSource is populated by the host from the mapper's negotiated initialize response.
	DiagnosticSource string `json:"-"`
}

var (
	diagnosticFixesMu sync.RWMutex
	diagnosticFixes   = make(map[weak.Pointer[ast.Diagnostic]][]DiagnosticFix)
)

// SetDiagnosticFixes associates auto-fixes with an external diagnostic.
// Entries are keyed weakly so they are reclaimed automatically when diag is garbage-collected.
func SetDiagnosticFixes(diag *ast.Diagnostic, fixes []DiagnosticFix) {
	if diag == nil || len(fixes) == 0 {
		return
	}
	wp := weak.Make(diag)
	cloned := cloneDiagnosticFixes(fixes)
	diagnosticFixesMu.Lock()
	diagnosticFixes[wp] = cloned
	diagnosticFixesMu.Unlock()
	runtime.AddCleanup(diag, func(key weak.Pointer[ast.Diagnostic]) {
		diagnosticFixesMu.Lock()
		delete(diagnosticFixes, key)
		diagnosticFixesMu.Unlock()
	}, wp)
}

// GetDiagnosticFixes returns a copy of the auto-fixes associated with diag, or nil if none.
func GetDiagnosticFixes(diag *ast.Diagnostic) []DiagnosticFix {
	if diag == nil {
		return nil
	}
	wp := weak.Make(diag)
	diagnosticFixesMu.RLock()
	fixes := diagnosticFixes[wp]
	diagnosticFixesMu.RUnlock()
	if len(fixes) == 0 {
		return nil
	}
	return cloneDiagnosticFixes(fixes)
}

func cloneDiagnosticFixes(fixes []DiagnosticFix) []DiagnosticFix {
	out := make([]DiagnosticFix, len(fixes))
	for i, fix := range fixes {
		out[i] = DiagnosticFix{
			Description: fix.Description,
			Edits:       slices.Clone(fix.Edits),
		}
	}
	return out
}

// QueryTypeKind identifies the type-checker query performed by a reverse queryType request.
type QueryTypeKind string

const (
	QueryTypeKindTypeAtOffset          QueryTypeKind = "typeAtOffset"
	QueryTypeKindSymbolAtOffset        QueryTypeKind = "symbolAtOffset"
	QueryTypeKindCallSignatureAtOffset QueryTypeKind = "callSignatureAtOffset"
	QueryTypeKindIsAssignableTo        QueryTypeKind = "isAssignableTo"
)

// QueryTypeParams is the wire parameter object for a mapper-to-host queryType callback.
// Offset (and TargetOffset when TargetTypeName is empty) are in virtual-source coordinates by
// default, or original-source coordinates when OriginalOffset is true (mapped via SpanMap).
type QueryTypeParams struct {
	FileName       string        `json:"fileName"`
	ProjectHandle  string        `json:"projectHandle"`
	Kind           QueryTypeKind `json:"kind"`
	Offset         int           `json:"offset"`
	OriginalOffset bool          `json:"originalOffset,omitempty"`
	TargetOffset   int           `json:"targetOffset,omitempty"`
	TargetTypeName string        `json:"targetTypeName,omitempty"`
}

// QueryTypeResult is the host's response to a queryType request.
type QueryTypeResult struct {
	Found            bool   `json:"found"`
	TypeString       string `json:"typeString,omitempty"`
	SymbolName       string `json:"symbolName,omitempty"`
	ReturnTypeString string `json:"returnTypeString,omitempty"`
	Assignable       *bool  `json:"assignable,omitempty"`
}

// TypeQueryHandler answers reverse queryType requests from a mapper during an active checkFile call.
type TypeQueryHandler func(ctx context.Context, params QueryTypeParams) (QueryTypeResult, error)

// TransformEmitKind identifies the kind of emitted output passed to transformEmit.
type TransformEmitKind string

const (
	TransformEmitKindJS  TransformEmitKind = "js"
	TransformEmitKindDTS TransformEmitKind = "dts"
)

// TransformEmitRequest carries the inputs for a host-to-mapper transformEmit call.
type TransformEmitRequest struct {
	FileName       tspath.RootedFilePath
	OutputFileName tspath.RootedFilePath
	Kind           TransformEmitKind
	Text           string
	SourceMap      string
}

// TransformEmitParams is the wire parameter object for the transformEmit request.
type TransformEmitParams struct {
	FileName       string            `json:"fileName"`
	ProjectHandle  string            `json:"projectHandle"`
	OutputFileName string            `json:"outputFileName"`
	Kind           TransformEmitKind `json:"kind"`
	Text           string            `json:"text"`
	SourceMap      string            `json:"sourceMap,omitempty"`
}

// TransformEmitResult is the mapper's response to transformEmit. A nil pointer (JSON null)
// instructs the host to keep the emitted output untouched.
type TransformEmitResult struct {
	Text      string `json:"text"`
	SourceMap string `json:"sourceMap,omitempty"`
}

type queryHandlerKey struct {
	projectHandle string
	fileName      string
}

type activeQueryHandler struct {
	fn               TypeQueryHandler
	positionEncoding PositionEncoding
	originalText     string
}

// hostRequestHandler handles incoming JSON-RPC requests initiated by a mapper process.
// It dispatches MethodQueryType to the active CheckFile handler registered for the request's
// (projectHandle, fileName) and rejects all other methods identically to rejectHandler.
type hostRequestHandler struct {
	mu       sync.RWMutex
	handlers map[queryHandlerKey][]*activeQueryHandler
}

func newHostRequestHandler() *hostRequestHandler {
	return &hostRequestHandler{
		handlers: make(map[queryHandlerKey][]*activeQueryHandler),
	}
}

func (h *hostRequestHandler) register(projectHandle, fileName string, entry *activeQueryHandler) func() {
	key := queryHandlerKey{projectHandle: projectHandle, fileName: fileName}
	h.mu.Lock()
	h.handlers[key] = append(h.handlers[key], entry)
	h.mu.Unlock()
	return func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		list := h.handlers[key]
		for i, candidate := range list {
			if candidate == entry {
				list = slices.Delete(list, i, i+1)
				break
			}
		}
		if len(list) == 0 {
			delete(h.handlers, key)
		} else {
			h.handlers[key] = list
		}
	}
}

func (h *hostRequestHandler) lookup(projectHandle, fileName string) *activeQueryHandler {
	h.mu.RLock()
	defer h.mu.RUnlock()
	if list := h.handlers[queryHandlerKey{projectHandle: projectHandle, fileName: fileName}]; len(list) > 0 {
		return list[len(list)-1]
	}
	// Fallback: if the mapper omitted fileName or queried a sibling file within the same active
	// project handle, route to the unique active checkFile handler for that project handle.
	var match *activeQueryHandler
	for key, list := range h.handlers {
		if key.projectHandle == projectHandle && len(list) > 0 {
			if match != nil {
				return nil
			}
			match = list[len(list)-1]
		}
	}
	return match
}

func (h *hostRequestHandler) HandleRequest(ctx context.Context, method string, params json.Value) (any, error) {
	if method != MethodQueryType {
		return nil, fmt.Errorf("content mapper sent an unexpected request: %s", method)
	}
	var p QueryTypeParams
	if err := json.Unmarshal(params, &p); err != nil {
		return nil, fmt.Errorf("invalid queryType params: %w", err)
	}
	entry := h.lookup(p.ProjectHandle, p.FileName)
	if entry == nil || entry.fn == nil {
		return nil, fmt.Errorf("no active checkFile handler for project %q file %q", p.ProjectHandle, p.FileName)
	}
	if p.OriginalOffset && entry.positionEncoding == PositionEncodingUTF16 && entry.originalText != "" {
		origPos, err := newPositionNormalizer(entry.originalText, entry.positionEncoding)
		if err != nil {
			return nil, err
		}
		offset, err := origPos.normalize(p.Offset)
		if err != nil {
			return nil, fmt.Errorf("invalid queryType offset: %w", err)
		}
		p.Offset = offset
		if p.Kind == QueryTypeKindIsAssignableTo && p.TargetTypeName == "" {
			targetOffset, err := origPos.normalize(p.TargetOffset)
			if err != nil {
				return nil, fmt.Errorf("invalid queryType targetOffset: %w", err)
			}
			p.TargetOffset = targetOffset
		}
	}
	return entry.fn(ctx, p)
}

func (h *hostRequestHandler) HandleNotification(ctx context.Context, method string, params json.Value) error {
	return nil
}

// CheckFile invokes the mapper's post-check hook for a mapped source file, routing any reverse
// queryType requests on the same JSON-RPC connection to queryHandler for the duration of the call.
func (p *projectLease) CheckFile(mapper *Mapper, request CheckFileRequest, queryHandler TypeQueryHandler) (CheckFileResult, error) {
	p.host.lifecycleMu.RLock()
	defer p.host.lifecycleMu.RUnlock()
	p.host.mu.Lock()
	entry := p.host.projects[p.entries[mapper]]
	if entry == nil {
		p.host.mu.Unlock()
		return CheckFileResult{}, errors.New("content mapper project is closed")
	}
	if err := p.host.openProjectLocked(p.host.ctx, entry); err != nil {
		p.host.mu.Unlock()
		return CheckFileResult{}, err
	}
	handle := entry.projectHandle
	p.host.mu.Unlock()
	return p.host.checkFile(mapper, request, handle, queryHandler)
}

func (h *host) checkFile(mapper *Mapper, request CheckFileRequest, projectHandle string, queryHandler TypeQueryHandler) (CheckFileResult, error) {
	if projectHandle == "" {
		return CheckFileResult{}, errors.New("content mapper project handle is required")
	}
	conn, positionEncoding, diagnosticSource, err := h.connFor(mapper)
	if err != nil {
		return CheckFileResult{}, err
	}
	if queryHandler != nil && h.queryHandlers != nil {
		unregister := h.queryHandlers.register(projectHandle, request.FileName.AsString(), &activeQueryHandler{
			fn:               queryHandler,
			positionEncoding: positionEncoding,
			originalText:     request.OriginalText,
		})
		defer unregister()
	}

	wireDiagnostics := encodeCheckDiagnostics(request.Diagnostics, request.OriginalText, positionEncoding)
	raw, err := conn.Call(h.ctx, MethodCheckFile, CheckFileParams{
		FileName:         request.FileName.AsString(),
		ProjectHandle:    projectHandle,
		Diagnostics:      wireDiagnostics,
		ProjectFileNames: request.ProjectFileNames,
	})
	if err != nil {
		return CheckFileResult{}, err
	}
	if len(raw) == 0 || string(raw) == "null" {
		return CheckFileResult{DiagnosticSource: diagnosticSource}, nil
	}
	return decodeCheckFileResult(raw, request.FileName.AsString(), request.OriginalText, positionEncoding, diagnosticSource)
}

func encodeCheckDiagnostics(diags []CheckDiagnostic, originalText string, encoding PositionEncoding) []CheckDiagnostic {
	if len(diags) == 0 {
		return []CheckDiagnostic{}
	}
	if encoding != PositionEncodingUTF16 || originalText == "" {
		return diags
	}
	posMap := ast.ComputePositionMap(originalText)
	encoded := make([]CheckDiagnostic, len(diags))
	for i, d := range diags {
		start := posMap.UTF8ToUTF16(min(max(d.Start, 0), len(originalText)))
		end := posMap.UTF8ToUTF16(min(max(d.Start+d.Length, 0), len(originalText)))
		d.Start = start
		d.Length = max(end-start, 0)
		encoded[i] = d
	}
	return encoded
}

func decodeCheckFileResult(raw json.Value, fileName string, originalText string, positionEncoding PositionEncoding, diagnosticSource string) (CheckFileResult, error) {
	var res CheckFileResult
	if err := json.Unmarshal(raw, &res); err != nil {
		return CheckFileResult{}, err
	}
	res.DiagnosticSource = diagnosticSource

	var originalPositions *positionNormalizer
	if originalText != "" || positionEncoding == PositionEncodingUTF16 {
		var err error
		originalPositions, err = newPositionNormalizer(originalText, positionEncoding)
		if err != nil {
			return CheckFileResult{}, err
		}
	}

	normalizeRange := func(startPtr, lengthPtr *int, useOriginalPositions bool, label string) error {
		start, length := *startPtr, *lengthPtr
		if start < 0 || length < 0 || start > int(^uint(0)>>1)-length {
			return fmt.Errorf("invalid content mapper %s range [%d, %d)", label, start, start+length)
		}
		if useOriginalPositions && originalPositions != nil {
			normStart, err := originalPositions.normalize(start)
			if err != nil {
				return fmt.Errorf("invalid content mapper %s start: %w", label, err)
			}
			normEnd, err := originalPositions.normalize(start + length)
			if err != nil {
				return fmt.Errorf("invalid content mapper %s end: %w", label, err)
			}
			*startPtr = normStart
			*lengthPtr = normEnd - normStart
		}
		return nil
	}

	normalizeDiag := func(d *CheckFileDiagnostic) error {
		if err := normalizeRange(&d.Start, &d.Length, true, "diagnostic"); err != nil {
			return err
		}
		for i := range d.Fixes {
			for j := range d.Fixes[i].Edits {
				edit := &d.Fixes[i].Edits[j]
				sameFile := edit.FileName == "" || edit.FileName == fileName
				if err := normalizeRange(&edit.Start, &edit.Length, sameFile, "fix edit"); err != nil {
					return err
				}
			}
		}
		return nil
	}

	for i := range res.Diagnostics {
		if err := normalizeDiag(&res.Diagnostics[i]); err != nil {
			return CheckFileResult{}, err
		}
	}
	for i := range res.ReplaceDiagnostics {
		if res.ReplaceDiagnostics[i].Replacement != nil {
			if err := normalizeDiag(res.ReplaceDiagnostics[i].Replacement); err != nil {
				return CheckFileResult{}, err
			}
		}
	}
	return res, nil
}

// TransformEmit invokes the mapper's post-emit hook for an emitted JS or declaration artifact.
// A nil result indicates the emitted output should be written unchanged.
func (p *projectLease) TransformEmit(mapper *Mapper, request TransformEmitRequest) (*TransformEmitResult, error) {
	p.host.lifecycleMu.RLock()
	defer p.host.lifecycleMu.RUnlock()
	p.host.mu.Lock()
	entry := p.host.projects[p.entries[mapper]]
	if entry == nil {
		p.host.mu.Unlock()
		return nil, errors.New("content mapper project is closed")
	}
	if err := p.host.openProjectLocked(p.host.ctx, entry); err != nil {
		p.host.mu.Unlock()
		return nil, err
	}
	handle := entry.projectHandle
	p.host.mu.Unlock()
	return p.host.transformEmit(mapper, request, handle)
}

func (h *host) transformEmit(mapper *Mapper, request TransformEmitRequest, projectHandle string) (*TransformEmitResult, error) {
	if projectHandle == "" {
		return nil, errors.New("content mapper project handle is required")
	}
	conn, _, _, err := h.connFor(mapper)
	if err != nil {
		return nil, err
	}
	raw, err := conn.Call(h.ctx, MethodTransformEmit, TransformEmitParams{
		FileName:       request.FileName.AsString(),
		ProjectHandle:  projectHandle,
		OutputFileName: request.OutputFileName.AsString(),
		Kind:           request.Kind,
		Text:           request.Text,
		SourceMap:      request.SourceMap,
	})
	if err != nil {
		return nil, err
	}
	if len(raw) == 0 || string(raw) == "null" {
		return nil, nil
	}
	var res TransformEmitResult
	if err := json.Unmarshal(raw, &res); err != nil {
		return nil, err
	}
	return &res, nil
}
