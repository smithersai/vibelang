package rtlib

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// ZeroValue returns the expression a function of result type ty returns after
// it recorded a failure. No caller reads it: the error slot is checked first.
func ZeroValue(ty string) string {
	switch strings.TrimSpace(ty) {
	case "number", "int32":
		return "0"
	case "string":
		return `""`
	case "boolean":
		return "false"
	case "void":
		return "undefined"
	case "":
		return "undefined as never"
	default:
		return fmt.Sprintf("null as unknown as %s", ty)
	}
}

// FieldsType renders fields as a readonly TypeScript object type.
func FieldsType(fields []vibelangaot.FieldDecl) string {
	parts := make([]string, 0, len(fields))
	for _, f := range fields {
		parts = append(parts, fmt.Sprintf("readonly %s: %s", f.Name, orUnknown(f.TypeText)))
	}
	return "{ " + strings.Join(parts, "; ") + " }"
}

func orUnknown(ty string) string {
	if ty == "" {
		return "unknown"
	}
	return ty
}

// TaggedClass returns one monomorphic tagged record class, shared by `error`
// declarations and `data` variants. extra is an additional member line.
func TaggedClass(cls, tag, extra string, fields []vibelangaot.FieldDecl) string {
	var b strings.Builder
	fmt.Fprintf(&b, "class %s {\n  readonly _tag = %q as const;\n", cls, tag)
	if extra != "" {
		b.WriteString(extra + "\n")
	}
	for _, f := range fields {
		fmt.Fprintf(&b, "  readonly %s: %s;\n", f.Name, orUnknown(f.TypeText))
	}
	if len(fields) == 0 {
		b.WriteString("  constructor() {}\n")
	} else {
		fmt.Fprintf(&b, "  constructor(args: %s) {\n", FieldsType(fields))
		for _, f := range fields {
			fmt.Fprintf(&b, "    this.%s = args.%s;\n", f.Name, f.Name)
		}
		b.WriteString("  }\n")
	}
	return b.String() + "}\n\n"
}

// ErrorClasses returns the error tag constants, one class per `error`
// declaration and the $AnyError union. $Defect also stands for "no error":
// one class keeps the error slot monomorphic in a program without errors.
func ErrorClasses(errors []*vibelangaot.ErrorDecl) string {
	var b strings.Builder
	b.WriteString("const $ERR_NONE = 0 as const;\n")
	union := []string{"$Defect"}
	for _, ed := range errors {
		fmt.Fprintf(&b, "const $ERR_%s = %d as const;\n", ed.Name, ed.TagID)
		union = append(union, ed.Name)
	}
	b.WriteString("\n")
	for _, ed := range errors {
		b.WriteString(TaggedClass(ed.Name, ed.Name, fmt.Sprintf("  readonly $tag = %d as const;", ed.TagID), ed.Fields))
	}
	return b.String() + fmt.Sprintf("type $AnyError = %s;\n\n", strings.Join(union, " | "))
}

// EffectRT returns the $EffectRT class: the error slot with one unboxed
// register per error field, so a typed throw allocates nothing, and box and
// unbox, which convert between the registers and an error object. members
// are extra member lines, such as FiberMembers.
func EffectRT(errors []*vibelangaot.ErrorDecl, members string) string {
	var fields, box, unbox []string
	for _, ed := range errors {
		var args, stores []string
		for _, f := range ed.Fields {
			ty := orUnknown(f.TypeText)
			fields = append(fields, fmt.Sprintf("  err_%s_%s: %s = %s;\n", ed.Name, f.Name, ty, ZeroValue(ty)))
			args = append(args, fmt.Sprintf("%s: this.err_%s_%s", f.Name, ed.Name, f.Name))
			stores = append(stores, fmt.Sprintf("this.err_%s_%s = err.%s;", ed.Name, f.Name, f.Name))
		}
		arg := ""
		if len(args) > 0 {
			arg = "{ " + strings.Join(args, ", ") + " }"
		}
		box = append(box, fmt.Sprintf("    if (this.errTag === %d) return new %s(%s);\n", ed.TagID, ed.Name, arg))
		if len(stores) > 0 {
			unbox = append(unbox, fmt.Sprintf("    if (err instanceof %s) { %s return; }\n", ed.Name, strings.Join(stores, " ")))
		}
	}
	return "class $EffectRT {\n  failed: int32 = 0;\n  errTag: int32 = 0;\n  errObj: $AnyError = $NO_ERROR;\n" + strings.Join(fields, "") + Methods + members +
		"  box(): $AnyError {\n" + strings.Join(box, "") + "    return this.errObj;\n  }\n  unbox(err: $AnyError): void {\n" + strings.Join(unbox, "") + "  }\n}\n"
}

// DataAndSchemas returns the monomorphic variant classes and constructors of
// `data` declarations and the validators of `schema` declarations.
func DataAndSchemas(prog *vibelangaot.Program) string {
	var b strings.Builder
	for _, d := range prog.DataDecls {
		var names, ctors []string
		for _, v := range d.Variants {
			cls := d.Name + "_" + v.Name
			b.WriteString(TaggedClass(cls, v.Name, "", v.Fields))
			names = append(names, cls)
			param, arg := "", ""
			if len(v.Fields) > 0 {
				param, arg = "args: "+FieldsType(v.Fields), "args"
			}
			ctors = append(ctors, fmt.Sprintf("%s: (%s): %s => new %s(%s)", v.Name, param, d.Name, cls, arg))
		}
		fmt.Fprintf(&b, "type %s = %s;\nconst %s = { %s };\n", d.Name, strings.Join(append(names, "never"), " | "), d.Name, strings.Join(ctors, ", "))
	}
	for _, s := range prog.SchemaDecls {
		ty, test := "unknown", schemaTest(prog, "u", s.AliasText)
		if s.AliasText == "" {
			checks := []string{`typeof u === "object"`, "u !== null"}
			for _, f := range s.Fields {
				field := schemaTest(prog, fmt.Sprintf("(u as { %s?: unknown }).%s", f.Name, f.Name), f.TypeText)
				if f.Optional {
					field = fmt.Sprintf("((u as { %s?: unknown }).%s === undefined || %s)", f.Name, f.Name, field)
				}
				checks = append(checks, field)
			}
			ty, test = strings.ReplaceAll(FieldsType(s.Fields), "readonly ", ""), strings.Join(checks, " && ")
		} else if !strings.Contains(test, "$noValidator(") {
			ty = s.AliasText
		}
		fmt.Fprintf(&b, "type %s = %s;\nconst %s = { is: (u: unknown): u is %s => %s };\n", s.Name, ty, s.Name, s.Name, test)
	}
	return b.String() + "\n"
}

var literalType = regexp.MustCompile(`^("[^"]*"|'[^']*'|-?\d+(\.\d+)?|true|false|null|undefined)$`)

// schemaTest returns the predicate that value v has TypeScript type ty: a
// primitive, a declared schema, an array of those, or a union of literals. A
// type with no compiled validator yields a predicate that throws, so a
// validator never accepts a value it did not check.
func schemaTest(prog *vibelangaot.Program, v, ty string) string {
	ty = strings.TrimSpace(ty)
	switch {
	case ty == "number" || ty == "int32" || ty == "float64":
		return fmt.Sprintf("typeof %s === \"number\"", v)
	case ty == "string" || ty == "boolean":
		return fmt.Sprintf("typeof %s === %q", v, ty)
	case ty == "unknown" || ty == "":
		return fmt.Sprintf("%s !== undefined", v)
	case prog.SchemaByName[ty] != nil:
		return fmt.Sprintf("%s.is(%s)", ty, v)
	case strings.HasSuffix(ty, "[]") && !strings.ContainsAny(ty, "|&"):
		return fmt.Sprintf("(Array.isArray(%s) && %s.every((x: unknown) => %s))", v, v, schemaTest(prog, "x", strings.TrimSuffix(ty, "[]")))
	}
	var tests []string
	for _, part := range strings.Split(ty, "|") {
		if part = strings.TrimSpace(part); !literalType.MatchString(part) {
			return fmt.Sprintf("$noValidator(%q)", ty)
		}
		tests = append(tests, fmt.Sprintf("%s === %s", v, part))
	}
	return "(" + strings.Join(tests, " || ") + ")"
}

// WireNames maps a wire field type to the TypeScript type it carries.
var WireNames = map[vibelangaot.WireFieldType]string{vibelangaot.WireInt32: "int32", vibelangaot.WireBool: "boolean", vibelangaot.WireFloat64: "number"}

// WireIO returns the expressions that read a ty value at SAB byte offset at
// and write v there. The $f64 and $i32 views are fully typed by `bun
// compile`; DataView calls are looked up by name.
func WireIO(ty, at, v string) (get, put string) {
	f64, i32 := fmt.Sprintf("$f64[(%s) >> 3]", at), fmt.Sprintf("$i32[(%s) >> 2]", at)
	switch ty {
	case "void":
		return "undefined", v
	case "boolean":
		return i32 + "! !== 0", fmt.Sprintf("%s = %s ? 1 : 0", i32, v)
	case "int32":
		return i32 + "!", fmt.Sprintf("%s = %s", i32, v)
	case "number", "float64":
		return f64 + "!", fmt.Sprintf("%s = %s", f64, v)
	}
	return fmt.Sprintf("$dec_%s(%s)", ty, at), fmt.Sprintf("$enc_%s(%s, %s)", ty, at, v)
}

// StructCodec returns the $enc/$dec pair of struct type ty, which moves it by
// field offset with no serialization.
func StructCodec(ty string, variants []vibelangaot.WireLayout) string {
	enc, dec := "", ""
	for i, l := range variants {
		var puts, gets []string
		for _, f := range l.Fields {
			get, put := WireIO(WireNames[f.Type], fmt.Sprintf("at + %d", f.Offset), "v."+f.Name)
			puts, gets = append(puts, put+";"), append(gets, f.Name+": "+get)
		}
		value := "{ " + strings.Join(gets, ", ") + " }"
		if l.TypeName == "" {
			enc += fmt.Sprintf("  %s\n", strings.Join(puts, " "))
		} else {
			enc += fmt.Sprintf("  if (v instanceof %s) { $i32[at >> 2] = %d; %s return; }\n", l.TypeName, l.TagID, strings.Join(puts, " "))
			if value = fmt.Sprintf("new %s(%s)", l.TypeName, value); len(gets) == 0 {
				value = fmt.Sprintf("new %s()", l.TypeName)
			}
		}
		if i < len(variants)-1 {
			dec += fmt.Sprintf("  if ($i32[at >> 2] === %d) return %s;\n", l.TagID, value)
		} else {
			dec += fmt.Sprintf("  return %s;\n", value)
		}
	}
	return fmt.Sprintf("function $enc_%s(at: number, v: %s): void {\n%s}\nfunction $dec_%s(at: number): %s {\n%s}\n", ty, ty, enc, ty, ty, dec)
}
