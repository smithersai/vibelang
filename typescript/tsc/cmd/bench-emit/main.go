// Command bench-emit times the first Emit call or one after a warm-up call.
package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangmapper"
)

func main() {
	var src strings.Builder
	for i := range 32 {
		fmt.Fprintf(&src, "export effect function probe%d(x: number) { return x + %d }\n", i, i)
	}
	ctx := vibelangmapper.FileContext{FileName: "/bench.vibe", ModuleKey: "bench"}
	emit := func() (string, string) {
		js, mapping, diagnostics := vibelangmapper.Emit(src.String(), ctx)
		if js == "" || mapping == "" || len(diagnostics) > 0 {
			panic(fmt.Sprintf("incomplete emit: %v", diagnostics))
		}
		return js, mapping
	}
	if len(os.Args) != 2 || (os.Args[1] != "warm" && os.Args[1] != "cold") {
		panic("expected warm or cold")
	}
	var warmJS, warmMap string
	if os.Args[1] == "warm" {
		warmJS, warmMap = emit()
	}
	start := time.Now()
	js, mapping := emit()
	elapsed := time.Since(start)
	if warmJS != "" && (warmJS != js || warmMap != mapping) {
		panic("warm-up and timed outputs differ")
	}
	report := struct {
		Nanoseconds int64     `json:"nanoseconds"`
		Output      [2]string `json:"output"`
	}{elapsed.Nanoseconds(), [2]string{fmt.Sprintf("%x", sha256.Sum256([]byte(js))), fmt.Sprintf("%x", sha256.Sum256([]byte(mapping)))}}
	if err := json.NewEncoder(os.Stdout).Encode(report); err != nil {
		panic(err)
	}
}
