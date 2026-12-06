// Command verify-projection checks randomized Effect function projections against
// the helper index chosen independently by the Lean oracle.
package main

import (
	"bufio"
	"fmt"
	"os"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangmapper"
)

func helper(index int) string {
	if index == 0 {
		return "$gen"
	}
	return "$gen_" + strconv.Itoa(index)
}

func main() {
	in := bufio.NewScanner(os.Stdin)
	count := 0
	for in.Scan() {
		var bits string
		var expected int
		if _, err := fmt.Sscan(in.Text(), &bits, &expected); err != nil {
			panic(err)
		}
		var source strings.Builder
		for index, bit := range bits {
			if bit == '1' {
				fmt.Fprintf(&source, "const %s = %d;\n", helper(index), index)
			}
		}
		source.WriteString("export effect function probe(x: number) { return x }")
		result := vibelangmapper.Project(source.String(), vibelangmapper.FileContext{FileName: "/probe.vibe"})
		want := "return " + helper(expected) + "(function* () { return x })"
		if len(result.Diagnostics) != 0 || !strings.Contains(result.Text, want) {
			fmt.Fprintf(os.Stderr, "vector %s expected %q, got %q with %v\n", bits, want, result.Text, result.Diagnostics)
			os.Exit(1)
		}
		count++
	}
	if err := in.Err(); err != nil {
		panic(err)
	}
	if count == 0 {
		panic("empty vector stream")
	}
	fmt.Printf("verified %d Lean/compiler vectors\n", count)
}
