; inherits: typescript

; VibeLang's tokens. These queries live in queries/vibe/ so that Neovim finds
; them on its runtimepath; it reads the inherits line above and applies these
; patterns after TypeScript's, so they win. tree-sitter.json lists this file
; before TypeScript's and JavaScript's, where the first match wins. The groups
; follow editors/vscode/scripts/vibelang-grammar.mjs: declarations color like
; class, handle and catch like try, fork, join, and await operations like
; await, match and when like switch and case, and is, and, or, and not like
; instanceof.

; Declarations (D126, D128, D133, D221, D223, D307)
[
  "error"
  "service"
  "control"
  "schema"
  "data"
] @keyword.type

; schema database and its tables and keys (VIP-80).
(schema_database_declaration
  "database" @keyword.type)

(table_declaration
  "table" @keyword.type
  name: (identifier) @type)

(primary_key
  ["primary" "key"] @keyword.modifier)

(foreign_key
  ["foreign" "key" "references"] @keyword.modifier
  table: (identifier) @type)

(column_list
  (identifier) @property)

; foreign blocks over Vibe ABI v1 types (VIP-81).
(foreign_declaration
  "foreign" @keyword.type
  "from" @keyword.import)

(foreign_function
  ["fn" "function"] @keyword.function
  name: (identifier) @function)

(foreign_function
  mode: _ @keyword.modifier)

(foreign_parameter
  name: (identifier) @variable.parameter)

(ffi_type
  "mut" @keyword.modifier)

(ffi_type
  (type_identifier) @type.builtin
  (#any-of? @type.builtin "bool" "i8" "u8" "i16" "u16" "i32" "u32" "i64" "u64" "isize" "usize" "f32" "f64" "cstring"))

(ffi_type
  (generic_type
    name: (type_identifier) @type.builtin
    (#any-of? @type.builtin "ptr" "slice")))

; A data declaration's variants (D307), as TypeScript colors enum members.
(data_variant
  name: (property_identifier) @constant)

; brand and where on a schema's type (VIP-77).
(schema_brand
  "brand" @keyword.modifier)

(schema_where
  "where" @keyword)

(schema_range) @number

; api declarations (VIP-78): methods and words as keywords, an endpoint's name
; as a function, and its input sections as parameters.
(api_declaration
  "api" @keyword.type
  name: (identifier) @type)

(api_base
  "base" @keyword)

(api_group
  "group" @keyword
  name: (identifier) @module)

(api_method) @keyword

(api_endpoint
  "as" @keyword
  name: (identifier) @function)

(api_endpoint
  "->" @operator)

(api_input
  section: ["path" "query" "headers" "body"] @variable.parameter)

(api_output
  "@" @operator
  status: (number) @number)

; defer registers a finalizer (VIP-79).
(defer_statement
  "defer" @keyword)

; Module declarations (D283): module as TypeScript colors its module keyword,
; and the name and an identifier module specifier as module names. The body
; is TypeScript's statement_block, colored by the inherited queries.
(module_declaration
  "module" @keyword
  name: (identifier) @module)

(import_statement
  source: (identifier) @module)

(export_statement
  source: (identifier) @module)

; Members are readonly unless written mutable (D134).
"mutable" @keyword.modifier

; Effect types: Result!Error!Dependencies (D127).
(effect_type
  "!" @operator)

; provide Layer { ... } (VIP-12).
(provide_statement
  "provide" @keyword)

; Handlers and catch expressions (D132, D236).
(handle_clause
  "handle" @keyword.exception)

(handle_clause
  operation: (nested_identifier
    property: (property_identifier) @function.method))

(catch_expression
  "catch" @keyword.exception)

; Throw and do expressions (D186, D187), colored as TypeScript colors throw
; and do.
(throw_expression
  "throw" @keyword.exception)

(do_expression
  "do" @keyword.repeat)

(finally_clause
  parameter: (identifier) @variable.parameter)

; The boundary hatch try(...) (D148).
(call_expression
  function: (identifier) @keyword.exception
  (#eq? @keyword.exception "try"))

; Fibers (D166, D169, D196, D225).
[
  "fork"
  "join"
] @keyword.coroutine

(await_expression
  [
    "all"
    "allSettled"
    "race"
    "any"
  ] @keyword.coroutine)

(for_in_statement
  "concurrent" @keyword.repeat)

; Pipes (D154).
"|>" @operator

(topic_reference) @operator

; Pattern matching (D206-D225).
(match_expression
  "match" @keyword.conditional)

(match_arm
  [
    "when"
    "default"
  ] @keyword.conditional)

(is_expression
  "is" @keyword.operator)

(combined_pattern
  operator: _ @keyword.operator)

(not_pattern
  "not" @keyword.operator)

(binding_pattern
  name: (identifier) @variable)

(extractor_pattern
  extractor: (identifier) @type)

(variant_pattern
  variant: (member_expression
    property: (property_identifier) @constant))

(extractor_pattern
  extractor: (member_expression
    property: (property_identifier) @type))

; VIP-1, VIP-2, VIP-5, VIP-18: modern forms, also inside JSX containers.
"effect" @keyword.coroutine
"ef" @keyword.coroutine

(try_expression
  "try" @keyword.exception)

(try_expression
  [
    "all"
    "allSettled"
    "race"
    "any"
  ] @keyword.coroutine)
