package vibelang

import (
	"debug/elf"
	"debug/macho"
	"strings"
)

// VIP-81: the symbols a built library exports. The signatures of a native
// source import are read from the source's text, where a declaration
// (`int add(int a, int b);`) looks like a function; the library says which
// of them the source defines.

// ffiLibraryExports reads the names a shared library defines for dynamic
// lookup. ok is false when the library is in a format this cannot read
// (a Windows DLL): the names are then unverified, not absent.
func ffiLibraryExports(path string) (names map[string]bool, ok bool) {
	if file, err := elf.Open(path); err == nil {
		defer file.Close()
		symbols, err := file.DynamicSymbols()
		if err != nil {
			return nil, false
		}
		names = make(map[string]bool, len(symbols))
		for _, symbol := range symbols {
			if symbol.Section != elf.SHN_UNDEF {
				names[symbol.Name] = true
			}
		}
		return names, true
	}
	if file, err := macho.Open(path); err == nil {
		defer file.Close()
		if file.Symtab == nil {
			return nil, false
		}
		names = make(map[string]bool, len(file.Symtab.Syms))
		for _, symbol := range file.Symtab.Syms {
			// N_EXT (0x01) with a section: an external symbol defined here.
			if symbol.Type&0x01 != 0 && symbol.Sect != 0 {
				names[strings.TrimPrefix(symbol.Name, "_")] = true
			}
		}
		return names, true
	}
	return nil, false
}
