// Command vibelang-goldens prints the Go mapper's checking projection of
// each input as one JSON line, for the parity goldens the TypeScript port of
// the mapper must match (scripts/plugin-arch/goldens.mjs).
//
// Standard input holds one JSON request per line:
//
//	{"path": "/abs/file.vibe"}                 project the file's text
//	{"path": "/abs/testdata/fuzz/F/x", "fuzz": true, "name": "/abs/x.vibe"}
//	                                           project a Go fuzz corpus entry's
//	                                           string, as if it were the file name
//
// Each output line is {path, text, extension, segments, diagnostics,
// supplemental} or {path, error}. Positions are UTF-8 byte offsets. A segment
// is [virtualStart, virtualEnd, originalStart, originalEnd, kind, features].
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangmapper"
)

type request struct {
	Path string `json:"path"`
	Fuzz bool   `json:"fuzz"`
	Name string `json:"name"`
}

type diagnostic struct {
	Start   int    `json:"start"`
	Length  int    `json:"length"`
	Code    int32  `json:"code"`
	Message string `json:"message"`
}

type directive struct {
	OriginalStart              int  `json:"originalStart"`
	OriginalLength             int  `json:"originalLength"`
	VirtualStart               int  `json:"virtualStart"`
	VirtualEnd                 int  `json:"virtualEnd"`
	Policy                     int  `json:"policy"`
	UnusedExpectDirectiveIndex *int `json:"unusedExpectDirectiveIndex,omitempty"`
}

type supplemental struct {
	Extension            string      `json:"extension"`
	Text                 string      `json:"text"`
	Segments             [][6]int64  `json:"segments"`
	DiagnosticDirectives []directive `json:"diagnosticDirectives"`
}

type golden struct {
	Path         string         `json:"path"`
	Text         string         `json:"text"`
	Extension    string         `json:"extension"`
	Segments     [][6]int64     `json:"segments"`
	Diagnostics  []diagnostic   `json:"diagnostics"`
	Supplemental []supplemental `json:"supplemental"`
}

func main() {
	in := bufio.NewScanner(os.Stdin)
	in.Buffer(make([]byte, 1<<20), 1<<26)
	out := bufio.NewWriter(os.Stdout)
	defer out.Flush()
	encoder := json.NewEncoder(out)
	encoder.SetEscapeHTML(false)
	for in.Scan() {
		var req request
		if err := json.Unmarshal(in.Bytes(), &req); err != nil {
			fmt.Fprintln(os.Stderr, "vibelang-goldens:", err)
			os.Exit(2)
		}
		result, err := project(req)
		if err != nil {
			_ = encoder.Encode(map[string]string{"path": req.Path, "error": err.Error()})
			continue
		}
		if err := encoder.Encode(result); err != nil {
			fmt.Fprintln(os.Stderr, "vibelang-goldens:", err)
			os.Exit(1)
		}
	}
	if err := in.Err(); err != nil {
		fmt.Fprintln(os.Stderr, "vibelang-goldens:", err)
		os.Exit(1)
	}
}

func project(req request) (*golden, error) {
	data, err := os.ReadFile(req.Path)
	if err != nil {
		return nil, err
	}
	text, name := string(data), req.Path
	if req.Fuzz {
		if text, err = fuzzString(text); err != nil {
			return nil, err
		}
		name = req.Name
	}
	p := vibelangmapper.Project(text, vibelangmapper.FileContextOf(name))
	g := &golden{
		Path:         req.Path,
		Text:         p.Text,
		Extension:    p.Extension,
		Segments:     segments(p.Segments),
		Diagnostics:  []diagnostic{},
		Supplemental: []supplemental{},
	}
	for _, d := range p.Diagnostics {
		g.Diagnostics = append(g.Diagnostics, diagnostic{d.Start, d.Length, d.Code, d.Message})
	}
	for _, s := range p.Supplemental {
		sup := supplemental{Extension: s.Extension, Text: s.Text, Segments: segments(s.Segments), DiagnosticDirectives: []directive{}}
		for _, d := range s.DiagnosticDirectives {
			sup.DiagnosticDirectives = append(sup.DiagnosticDirectives, directive{
				OriginalStart:              d.OriginalStart,
				OriginalLength:             d.OriginalLength,
				VirtualStart:               d.VirtualStart,
				VirtualEnd:                 d.VirtualEnd,
				Policy:                     int(d.Policy),
				UnusedExpectDirectiveIndex: d.UnusedExpectDirectiveIndex,
			})
		}
		g.Supplemental = append(g.Supplemental, sup)
	}
	return g, nil
}

func segments(in []spanmap.Segment) [][6]int64 {
	out := make([][6]int64, 0, len(in))
	for _, s := range in {
		out = append(out, [6]int64{int64(s.VirtualStart), int64(s.VirtualEnd), int64(s.OriginalStart), int64(s.OriginalEnd), int64(s.Kind), int64(s.Features)})
	}
	return out
}

// fuzzString decodes a one-string Go fuzz corpus file ("go test fuzz v1").
func fuzzString(corpus string) (string, error) {
	lines := strings.SplitN(strings.TrimSpace(corpus), "\n", 2)
	if len(lines) != 2 || lines[0] != "go test fuzz v1" {
		return "", errors.New("not a go fuzz corpus file")
	}
	value := strings.TrimSpace(lines[1])
	if !strings.HasPrefix(value, "string(") || !strings.HasSuffix(value, ")") {
		return "", errors.New("fuzz corpus entry is not one string")
	}
	return strconv.Unquote(value[len("string(") : len(value)-1])
}
