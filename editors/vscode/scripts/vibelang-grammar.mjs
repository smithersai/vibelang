// Adds VibeLang's declaration and statement forms to the grammar derived from
// TypeScript's. Scopes reuse TypeScript's names, so themes color an error
// declaration like a class and a catch expression like catch.
//
//   error NotFound { id: string }          schema User { name: string }
//   schema Code = "a" | "b"                (D280, read as a type alias)
//   error Missing extends NotFound { path: string; describe(): string { ... } }
//   schema error FsError { method: string }
//   data Delivery { Waiting; Sent { tracking: string } }   (D307, read as an enum)
//   service Users { find(id: string): User!NotFound }
//   task FetchIssues { effect call(repo: string): Issues!string { ... } }   workflow Triage { ... }   (VIP-55)
//   getUser(id) catch (e) => match (e) { when NotFound: guest; }
//   function find(id: string): User!NotFound!Db { ... }
//   module text { ...TypeScript... }       import { clean } from text
//
// The VIP forms (docs/design/vips/):
//   export effect function load(id) { ... }   effect function* ticks() { ... }   (VIP-39: effect goes where async goes)
//   { effect find(id) { ... } }      effect (x) => ...                  effect { ... }
//   const user = try getUser(id)     try.all [a(), b()]                 x catch effect (e) => ...
//   fork.in(scope) w()   fork.scoped w()   fork.detached w()            for try (const x of s) { ... }
//   load() |> retry(%, policy)
//   schema data Shape { Empty; Circle { radius: number } }   (VIP-74)   x catch { when NotFound: guest }   (VIP-75)
//   schema NoteId = brand string     schema Port = int where 1..65535   (VIP-77)
//   api NotesApi { base "/api"; GET "/notes/:id" as get (path: { id: NoteId }) -> Note ! NotFound @ 404 }   (VIP-78)
//   defer cleanup()                  defer (exit) { ... }               (VIP-79)

const name = "[_$[:alpha:]][_$[:alnum:]]*"
const start = "(?<![_$[:alnum:]])(?:(?<=\\.\\.\\.)|(?<!\\.))(?:(\\bexport)\\s+)?"
// The declaration ends after its body, or at the end of a line that has no body.
const end = "(?<=\\})|(?<=[_$[:alnum:]>])(?=\\s*(?:$|;|//))"

function declaration(words, body, header = "") {
  return {
    name: "meta.class.ts",
    begin: `${start}\\b(${words})\\s+(?!(?:as|satisfies|is|instanceof|in)\\b)(${name})${header}`,
    beginCaptures: {
      1: { name: "keyword.control.export.ts" },
      2: { name: "storage.type.class.ts" },
      3: { name: "entity.name.type.class.ts" },
      4: { name: "entity.name.type.ts" }
    },
    end,
    patterns: [{ include: "#comment" }, { include: "#type-parameters" }, { include: body }]
  }
}

// effect is a modifier wherever TypeScript's grammar takes async (VIP-1):
// function declarations and expressions, methods, object members and arrows.
// The replacements leave rewritten text alone, so applying them again is a no-op.
const asyncForms = [
  [/\(async\)/g, "(async|effect)"],
  [/\(\\basync\)/g, "(\\b(?:async|effect))"],
  [/\(async\\s([+*])\)\?/g, "((?:async|effect)\\s$1)?"],
  [/\|async\|(?!effect\|)/g, "|async|effect|"]
]
function addEffectModifier(rule) {
  if (Array.isArray(rule)) return rule.map(addEffectModifier)
  if (rule === null || typeof rule !== "object") return rule
  return Object.fromEntries(Object.entries(rule).map(([key, value]) => [key,
    typeof value === "string" && ["begin", "end", "match", "while"].includes(key)
      ? asyncForms.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), value)
      : addEffectModifier(value)]))
}

// VIP-80 and VIP-81 (both open):
//   schema database AppDb (dialect: "sqlite") { table notes: Note { primary key (id) } }
//   foreign "c" from "libimage" { pure fn count(hdr: ptr<Header>): u64; effect fn decode(input: slice<u8>): void ! DecodeError }
// A checked sql template and `@repr("C") schema` need no rule of their own:
// they are TypeScript's tagged template and a decorated schema declaration.
function addSqlAndFfiSyntax(repository) {
  const string = { include: "#string" }
  const comment = { include: "#comment" }
  const punctuation = [
    { name: "punctuation.separator.comma.ts", match: "," },
    { name: "meta.brace.round.ts", match: "[()]" }
  ]
  // A table, its keys, and the braces that nest them.
  repository["vibelang-schema-database-body"] = {
    name: "meta.block.ts",
    begin: "\\{",
    beginCaptures: { 0: { name: "punctuation.definition.block.ts" } },
    end: "\\}",
    endCaptures: { 0: { name: "punctuation.definition.block.ts" } },
    patterns: [
      comment,
      { match: `\\b(table)\\s+(${name})`, captures: { 1: { name: "storage.type.ts" }, 2: { name: "entity.name.type.class.ts" } } },
      { match: "\\b(primary|foreign)\\s+(key)\\b", captures: { 1: { name: "storage.modifier.ts" }, 2: { name: "storage.modifier.ts" } } },
      { name: "storage.modifier.ts", match: "\\breferences\\b" },
      { match: `(:)\\s*(${name}(?:\\.${name})*)`, captures: { 1: { name: "keyword.operator.type.annotation.ts" }, 2: { name: "entity.name.type.ts" } } },
      { include: "#vibelang-schema-database-body" },
      ...punctuation
    ]
  }
  repository["vibelang-schema-database"] = {
    name: "meta.class.ts",
    begin: `${start}\\b(schema)\\s+(database)\\s+(${name})`,
    beginCaptures: {
      1: { name: "keyword.control.export.ts" },
      2: { name: "storage.type.class.ts" },
      3: { name: "storage.type.class.ts" },
      4: { name: "entity.name.type.class.ts" }
    },
    end: "(?<=\\})",
    patterns: [
      comment,
      {
        begin: "\\(",
        beginCaptures: { 0: { name: "meta.brace.round.ts" } },
        end: "\\)",
        endCaptures: { 0: { name: "meta.brace.round.ts" } },
        patterns: [comment, string, { match: `(${name})\\s*(:)`, captures: { 1: { name: "variable.parameter.ts" }, 2: { name: "keyword.operator.type.annotation.ts" } } }, ...punctuation]
      },
      { include: "#vibelang-schema-database-body" }
    ]
  }
  // The types of Vibe ABI v1: scalars, ptr<T> and slice<T> with an optional mut, and @repr("C") schemas.
  repository["vibelang-ffi-type"] = {
    patterns: [
      { name: "storage.modifier.ts", match: "\\bmut\\b" },
      { name: "support.type.builtin.ts", match: "\\b(?:ptr|slice)\\b" },
      { name: "support.type.primitive.ts", match: "\\b(?:void|bool|i8|u8|i16|u16|i32|u32|i64|u64|isize|usize|f32|f64|cstring)\\b" },
      { name: "punctuation.definition.typeparameters.begin.ts", match: "<" },
      { name: "punctuation.definition.typeparameters.end.ts", match: ">" },
      { name: "keyword.operator.type.effect.ts", match: "!" },
      { name: "keyword.operator.type.annotation.ts", match: ":" },
      { name: "entity.name.type.ts", match: name }
    ]
  }
  repository["vibelang-foreign-declaration"] = {
    name: "meta.namespace.declaration.ts",
    begin: `${start}\\b(foreign)(?=\\s+["'][^"']*["']\\s+from\\b)`,
    beginCaptures: { 1: { name: "keyword.control.export.ts" }, 2: { name: "storage.type.namespace.ts" } },
    end: "(?<=\\})",
    patterns: [
      comment,
      string,
      { name: "keyword.control.from.ts", match: "\\bfrom\\b" },
      {
        name: "meta.block.ts",
        begin: "\\{",
        beginCaptures: { 0: { name: "punctuation.definition.block.ts" } },
        end: "\\}",
        endCaptures: { 0: { name: "punctuation.definition.block.ts" } },
        patterns: [
          comment,
          {
            match: `\\b(?:(pure)|(effect))\\s+(fn|function)\\s+(${name})`,
            captures: {
              1: { name: "storage.modifier.ts" },
              2: { name: "storage.modifier.async.ts" },
              3: { name: "storage.type.function.ts" },
              4: { name: "entity.name.function.ts" }
            }
          },
          { match: `\\b(fn|function)\\s+(${name})`, captures: { 1: { name: "storage.type.function.ts" }, 2: { name: "entity.name.function.ts" } } },
          {
            name: "meta.parameters.ts",
            begin: "\\(",
            beginCaptures: { 0: { name: "punctuation.definition.parameters.begin.ts" } },
            end: "\\)",
            endCaptures: { 0: { name: "punctuation.definition.parameters.end.ts" } },
            patterns: [
              comment,
              { match: `(${name})\\s*(:)`, captures: { 1: { name: "variable.parameter.ts" }, 2: { name: "keyword.operator.type.annotation.ts" } } },
              { name: "punctuation.separator.parameter.ts", match: "," },
              { include: "#vibelang-ffi-type" }
            ]
          },
          { name: "punctuation.terminator.statement.ts", match: ";" },
          { include: "#vibelang-ffi-type" }
        ]
      }
    ]
  }
}

export function addVibeLangSyntax(grammar) {
  const { repository } = grammar
  // VIP-39 removed the top-level shorthand declaration; handlers and await.* were retired.
  delete repository["vibelang-function-shorthand"]
  delete repository["vibelang-handle-clause"]
  delete repository["vibelang-await-operation"]
  for (const key of Object.keys(repository)) if (!key.startsWith("vibelang-")) repository[key] = addEffectModifier(repository[key])
  // effect { ... } builds an Effect from statements (VIP-2).
  repository["vibelang-effect-block"] = {
    match: "(?<![_$[:alnum:].])(effect)(?=[ \t]*\\{)",
    captures: { 1: { name: "storage.modifier.async.ts" } }
  }
  // try e runs an Effect inside an effect function (VIP-5); try.all [...] and
  // its siblings run several (VIP-18). A try block keeps TypeScript's rule.
  repository["vibelang-try-operation"] = {
    match: "(?<![_$[:alnum:].])(try)\\s*(\\.)\\s*(all|allSettled|race|any)(?![_$[:alnum:]])",
    captures: {
      1: { name: "keyword.control.flow.ts" },
      2: { name: "punctuation.accessor.ts" },
      3: { name: "keyword.control.flow.ts" }
    }
  }
  repository["vibelang-try-expression"] = {
    match: "(?<![_$[:alnum:].])(try)(?=[ \t]+[^\\s{=:;,)\\]}.])",
    captures: { 1: { name: "keyword.control.trycatch.ts" } }
  }
  // fork.in(scope) w(), fork.scoped w(), fork.detached w() (VIP-17).
  repository["vibelang-fork-form"] = {
    match: "(?<![_$[:alnum:].])(fork)(\\.)(in|scoped|detached)(?![_$[:alnum:]])",
    captures: {
      1: { name: "keyword.control.flow.ts" },
      2: { name: "punctuation.accessor.ts" },
      3: { name: "keyword.control.flow.ts" }
    }
  }
  // for try (const x of stream) { ... } consumes a Stream (VIP-20).
  repository["vibelang-for-try"] = {
    match: "(?<![_$[:alnum:]])(for)\\s+(try)(?=\\s*\\()",
    captures: { 1: { name: "keyword.control.loop.ts" }, 2: { name: "keyword.control.loop.ts" } }
  }
  // TC39's Hack pipe and its topic reference (VIP-23): x |> f(%), x |> %.length.
  repository["vibelang-pipe"] = {
    patterns: [
      { match: "\\|>", name: "keyword.operator.pipe.ts" },
      { match: "(?:(?<=[(\\[,])|(?<=[(\\[,] )|(?<=\\|> ))%(?=\\s*[),.\\]\\[]|\\s*\\|>|\\s*$)", name: "variable.language.topic.ts" }
    ]
  }
  // schema Code = "a" | "b" (D280) is TypeScript's type alias with schema for
  // type: its = and type are the alias's, and it ends where the alias does
  // or at a line that starts another VibeLang declaration.
  const alias = JSON.parse(
    JSON.stringify(repository["type-alias-declaration"]).replaceAll("(?:abstract|", "(?:error|service|schema|abstract|")
  )
  repository["vibelang-schema-alias"] = {
    ...alias,
    begin: `${start}\\b(schema)\\s+(${name})(?=\\s*=)\\s*`,
    beginCaptures: {
      1: { name: "keyword.control.export.ts" },
      2: { name: "storage.type.type.ts" },
      3: { name: "entity.name.type.alias.ts" }
    }
  }
  repository["vibelang-type-declaration"] = declaration("schema", "#type-object")
  // error and schema error declare classes (D126, D278, D279): abstract,
  // extends and implements, and a class body, whose fields read as properties.
  repository["vibelang-error-declaration"] = {
    name: "meta.class.ts",
    begin: `${start}(?:(abstract)\\s+)?(?:(schema)\\s+)?\\b(error)\\s+(?!(?:as|satisfies|is|instanceof|in)\\b)(${name})`,
    beginCaptures: {
      1: { name: "keyword.control.export.ts" },
      2: { name: "storage.modifier.ts" },
      3: { name: "storage.type.class.ts" },
      4: { name: "storage.type.class.ts" },
      5: { name: "entity.name.type.class.ts" }
    },
    end,
    patterns: [
      { include: "#comment" },
      { include: "#type-parameters" },
      { include: "#vibelang-error-heritage" },
      { include: "#class-or-interface-body" }
    ]
  }
  // An error's extends and implements end at the line's end too, since an
  // error without fields or members has no body: error Gone extends Http.
  const heritage = repository["class-or-interface-heritage"]
  repository["vibelang-error-heritage"] = {
    ...heritage,
    end: "(?=\\{)|$",
    patterns: heritage.patterns.map((pattern) =>
      pattern.include === "#class-or-interface-heritage" ? { include: "#vibelang-error-heritage" } : pattern
    )
  }
  // data declares a tagged union (D307), colored as TypeScript colors an
  // enum: the variants as its members, and a variant's fields as an object
  // type's properties.
  repository["vibelang-data-declaration"] = {
    name: "meta.enum.declaration.ts",
    // schema data Shape { … } is its serializable twin (VIP-74).
    begin: `${start}(?:\\b(schema)\\s+)?\\b(data)\\s+(${name})(?=\\s*(?:<|\\{|$|//|/\\*))`,
    beginCaptures: {
      1: { name: "keyword.control.export.ts" },
      2: { name: "storage.modifier.ts" },
      3: { name: "storage.type.enum.ts" },
      4: { name: "entity.name.type.enum.ts" }
    },
    end: "(?<=\\})",
    patterns: [
      { include: "#comment" },
      { include: "#type-parameters" },
      {
        begin: "\\{",
        beginCaptures: { 0: { name: "punctuation.definition.block.ts" } },
        end: "\\}",
        endCaptures: { 0: { name: "punctuation.definition.block.ts" } },
        patterns: [
          { include: "#comment" },
          { include: "#type-object" },
          { match: name, name: "variable.other.enummember.ts" },
          { include: "#punctuation-comma" },
          { include: "#punctuation-semicolon" }
        ]
      }
    ]
  }
  // brand and where refine a schema's type (VIP-77): schema NoteId = brand
  // string, age: int where 0..150. brand precedes a type on its line, and
  // where follows one; a where clause runs to the end of its line.
  repository["vibelang-schema-brand"] = {
    match: `(?<=[=:]\\s)\\s*(brand)(?=[ \t]+(?!(?:extends|is|as|satisfies|in|keyof)\\b)["'_$[:alpha:]])`,
    captures: { 1: { name: "storage.modifier.ts" } }
  }
  repository["vibelang-schema-where"] = {
    begin: "(?<=[_$[:alnum:]>\\])}\"'])[ \t]+(where)(?=[ \t]+[-/(\\d_$[:alpha:]])",
    beginCaptures: { 1: { name: "keyword.control.where.ts" } },
    end: "(?=$|;|\\})",
    patterns: [
      { match: "(-?\\d[\\d_]*(?:\\.\\d+)?)(\\.\\.<?)(-?\\d[\\d_]*(?:\\.\\d+)?)", captures: { 1: { name: "constant.numeric.decimal.ts" }, 2: { name: "keyword.operator.range.ts" }, 3: { name: "constant.numeric.decimal.ts" } } },
      { include: "#expression" }
    ]
  }
  // api NotesApi { … } (VIP-78): a base path, endpoints, and groups of
  // endpoints. An endpoint is a method, a path, an optional name, its input
  // sections, and after -> its output types with their statuses.
  const apiMethods = "GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS"
  repository["vibelang-api-endpoint"] = {
    begin: `^\\s*(${apiMethods})\\b`,
    beginCaptures: { 1: { name: "keyword.control.api.ts" } },
    end: `(?=;)|(?=^\\s*(?:(?:${apiMethods}|group|base)\\b|\\}))`,
    patterns: [
      { include: "#comment" },
      { include: "#string" },
      { match: `\\b(as)\\s+(${name})`, captures: { 1: { name: "keyword.control.as.ts" }, 2: { name: "entity.name.function.ts" } } },
      {
        begin: "\\(",
        beginCaptures: { 0: { name: "meta.brace.round.ts" } },
        end: "\\)",
        endCaptures: { 0: { name: "meta.brace.round.ts" } },
        patterns: [
          { include: "#comment" },
          { match: "\\b(path|query|headers|body)(?=\\s*:)", captures: { 1: { name: "variable.parameter.ts" } } },
          { match: ":", name: "keyword.operator.type.annotation.ts" },
          { include: "#punctuation-comma" },
          { include: "#type" }
        ]
      },
      { match: "->", name: "storage.type.function.arrow.ts" },
      { match: "(@)\\s*(\\d+(?:\\.\\d+)?)", captures: { 1: { name: "keyword.operator.status.ts" }, 2: { name: "constant.numeric.decimal.ts" } } },
      { include: "#type" }
    ]
  }
  const apiGroup = {
    begin: `^\\s*(group)\\s+(${name})\\s*(\\{)`,
    beginCaptures: {
      1: { name: "keyword.control.api.ts" },
      2: { name: "entity.name.type.module.ts" },
      3: { name: "punctuation.definition.block.ts" }
    },
    end: "\\}",
    endCaptures: { 0: { name: "punctuation.definition.block.ts" } },
    patterns: [{ include: "#comment" }, { include: "#vibelang-api-endpoint" }, { include: "#punctuation-semicolon" }]
  }
  repository["vibelang-api-declaration"] = {
    name: "meta.class.ts",
    begin: `${start}\\b(api)\\s+(${name})(?=\\s*\\{)`,
    beginCaptures: {
      1: { name: "keyword.control.export.ts" },
      2: { name: "storage.type.class.ts" },
      3: { name: "entity.name.type.class.ts" }
    },
    end: "(?<=\\})",
    patterns: [
      { include: "#comment" },
      {
        begin: "\\{",
        beginCaptures: { 0: { name: "punctuation.definition.block.ts" } },
        end: "\\}",
        endCaptures: { 0: { name: "punctuation.definition.block.ts" } },
        patterns: [
          { include: "#comment" },
          { match: "^\\s*(base)(?=\\s+[\"'])", captures: { 1: { name: "keyword.control.api.ts" } } },
          apiGroup,
          { include: "#vibelang-api-endpoint" },
          { include: "#string" },
          { include: "#punctuation-semicolon" }
        ]
      }
    ]
  }
  // defer registers a finalizer (VIP-79): the keyword at the start of a
  // statement, before an expression on its line or a block. defer(x) stays a call.
  repository["vibelang-defer"] = {
    match: "^\\s*(defer)(?=[ \t]+(?!(?:in|instanceof|as|satisfies)\\b)[_$[:alpha:]({\\[\"'`\\d]|[ \t]*\\{)",
    captures: { 1: { name: "keyword.control.flow.ts" } }
  }
  // service (D128).
  repository["vibelang-member-declaration"] = declaration("service", "#class-or-interface-body")
  // task and workflow (VIP-55): a class-shaped body. task as T, task
  // satisfies T and task is T stay TypeScript.
  repository["vibelang-durable-declaration"] = declaration("task|workflow", "#class-or-interface-body", "(?=\\s*\\{)")
  // The fiber forms (D166, D169, D196, D225): fork operand, join operand, await.all [...] and the other await operations, for concurrent (...).
  repository["vibelang-fork"] = {
    match: "(?<![_$[:alnum:]])(fork)\\s+(?!(?:in|instanceof|as|satisfies)\\b)(?=[_$[:alpha:]{]|this\\b|new\\b|await\\b)",
    captures: { 1: { name: "keyword.control.flow.ts" } }
  }
  // join operand (D225): join a fiber, or an array or object of fibers. join( stays a call.
  repository["vibelang-join"] = {
    match: "(?<![_$[:alnum:].])(join)\\s+(?!(?:in|instanceof|as|satisfies)\\b)(?=[_$[:alpha:]{\\[]|this\\b)",
    captures: { 1: { name: "keyword.control.flow.ts" } }
  }
  // Interruption forms are blocks; the same words remain ordinary identifiers.
  repository["vibelang-interruption"] = {
    match: "(?<![_$[:alnum:].])(uninterruptible|interruptible|restore|unint|intr)(?=[ \t]*\\{)",
    captures: { 1: { name: "keyword.control.flow.ts" } }
  }
  // The machine form (VIP-82): ef name(, ef name<, ef* name( start an effect
  // function, producer or method. ef alone, ef(x) and ef*g.h(x) stay
  // identifiers, as do unint and intr without a block.
  repository["vibelang-machine-effect"] = {
    match: `${start}(?:(\\bdeclare)\\s+)?\\b(ef)(?:(\\*)[ \t]*|[ \t]+)(${name})(?=[ \t]*[(<])`,
    captures: {
      1: { name: "keyword.control.export.ts" },
      2: { name: "storage.modifier.ts" },
      3: { name: "storage.type.function.ts" },
      4: { name: "keyword.generator.asterisk.ts" },
      5: { name: "entity.name.function.ts" }
    }
  }
  // provide Layer { ... } (D130, D172): the keyword at the start of a statement.
  repository["vibelang-provide"] = {
    match: "^\\s*(provide)(?=\\s+[_$[:alpha:]\\[])",
    captures: { 1: { name: "keyword.control.with.ts" } }
  }
  repository["vibelang-for-concurrent"] = {
    match: "(?<![_$[:alnum:]])(for)\\s+(concurrent)(?![_$[:alnum:]])",
    captures: { 1: { name: "keyword.control.loop.ts" }, 2: { name: "keyword.control.loop.ts" } }
  }
  // Pattern matching (D206-D225): match (x) { when P: v; }, x is P, and the
  // and, or, and not combinators before a pattern.
  repository["vibelang-match-when"] = {
    match: "(?:^|(?<=[{;]))\\s*(when)(?=\\s+(?!:))",
    captures: { 1: { name: "keyword.control.switch.ts" } }
  }
  repository["vibelang-match"] = {
    patterns: [
      { match: "(?<![_$[:alnum:].])(match)\\s*(?=\\(.*\\)\\s*\\{)", captures: { 1: { name: "keyword.control.switch.ts" } } },
      { include: "#vibelang-match-when" },
      { match: "(?<=[_$[:alnum:])\\]])\\s+(is)(?=\\s+[^\\s=])", captures: { 1: { name: "keyword.operator.expression.instanceof.ts" } } },
      { match: "(?<=[\\s(])(and|or|not)(?=\\s+(?:let|const|var|not|if|[\\[{(\"'`0-9]|[A-Z]))", captures: { 1: { name: "keyword.operator.expression.instanceof.ts" } } }
    ]
  }
  // A catch expression (D236): x catch fallback, x catch (e) => handler. The
  // keyword follows an expression on the same line; after a try block's },
  // catch keeps TypeScript's scope from the control statements.
  repository["vibelang-catch-expression"] = {
    match: "(?<=[_$[:alnum:])\\]'\"`]\\s)(catch)(?=\\s)",
    captures: { 1: { name: "keyword.control.trycatch.ts" } }
  }
  // A module declaration (D283) at a file's top level. Its body is
  // TypeScript, so VS Code's TypeScript grammar, source.ts, colors it, and
  // decides which brace ends it. declare module x, module a.b and
  // module "x" keep TypeScript's namespace-declaration, as in the parser.
  repository["vibelang-module-declaration"] = {
    name: "meta.namespace.declaration.ts",
    begin: `${start}\\b(module)\\s+(${name})(?=\\s*(?:$|\\{|//|/\\*))`,
    beginCaptures: {
      1: { name: "keyword.control.export.ts" },
      2: { name: "storage.type.namespace.ts" },
      3: { name: "entity.name.type.module.ts" }
    },
    end: repository["namespace-declaration"].end,
    patterns: [
      { include: "#comment" },
      {
        name: "meta.block.ts",
        begin: "\\{",
        beginCaptures: { 0: { name: "punctuation.definition.block.ts" } },
        end: "\\}",
        endCaptures: { 0: { name: "punctuation.definition.block.ts" } },
        patterns: [{ include: "source.ts" }]
      }
    ]
  }
  grammar.patterns = [{ include: "#vibelang-module-declaration" }, ...grammar.patterns.filter((pattern) => pattern.include !== "#vibelang-module-declaration")]
  // An identifier module specifier names a module declaration: from text,
  // and import text, which imports the module for its effects.
  const specifier = `(${name})(?=\\s*(?:$|;|//|/\\*))`
  repository["vibelang-module-specifier"] = {
    match: `(?<=\\bfrom\\s)\\s*${specifier}`,
    captures: { 1: { name: "entity.name.type.module.ts" } }
  }
  const moduleSpecifier = { include: "#vibelang-module-specifier" }
  const importExport = repository["import-export-declaration"]
  importExport.patterns = [moduleSpecifier, ...importExport.patterns.filter((pattern) => pattern.include !== moduleSpecifier.include)]
  repository["vibelang-module-import"] = {
    name: "meta.import.ts",
    match: `(?<![_$[:alnum:]])(?:(?<=\\.\\.\\.)|(?<!\\.))\\b(import)\\s+${specifier}`,
    captures: { 1: { name: "keyword.control.import.ts" }, 2: { name: "entity.name.type.module.ts" } }
  }
  addSqlAndFfiSyntax(repository)
  const vibelangIncludes = ["#vibelang-for-try", "#vibelang-module-import", "#vibelang-error-declaration", "#vibelang-data-declaration", "#vibelang-api-declaration", "#vibelang-defer", "#vibelang-schema-database", "#vibelang-foreign-declaration", "#vibelang-schema-alias", "#vibelang-type-declaration", "#vibelang-member-declaration", "#vibelang-durable-declaration", "#vibelang-provide", "#vibelang-for-concurrent", "#vibelang-interruption", "#vibelang-machine-effect", "#vibelang-fork", "#vibelang-join"]
  const retiredIncludes = ["#vibelang-handle-clause"]
  const statements = repository.statements.patterns.filter((pattern) => !vibelangIncludes.includes(pattern.include) && !retiredIncludes.includes(pattern.include))
  repository.statements.patterns = [...vibelangIncludes.map((include) => ({ include })), ...statements]
  const vibelangExpressions = ["#vibelang-try-operation", "#vibelang-try-expression", "#vibelang-effect-block", "#vibelang-fork-form", "#vibelang-pipe", "#vibelang-fork", "#vibelang-join", "#vibelang-match", "#vibelang-catch-expression"]
  const retiredExpressions = ["#vibelang-await-operation"]
  const expressions = repository.expression.patterns.filter((pattern) => !vibelangExpressions.includes(pattern.include) && !retiredExpressions.includes(pattern.include))
  repository.expression.patterns = [...vibelangExpressions.map((include) => ({ include })), ...expressions]
  // Match expression bodies inside an initializer open TypeScript's object-literal rule;
  // allow inline `when <pattern>` right after `{` while leaving `{ when: 1 }` as a property key.
  const objectLiteral = repository["object-literal"]
  if (objectLiteral && Array.isArray(objectLiteral.patterns)) {
    objectLiteral.patterns = [
      { include: "#vibelang-match-when" },
      ...objectLiteral.patterns.filter((pattern) => pattern.include !== "#vibelang-match-when")
    ]
  }
  // ef name( is a method in a class body and in an object literal too.
  const machineEffect = { include: "#vibelang-machine-effect" }
  for (const key of ["class-or-interface-body", "object-literal"]) {
    const body = repository[key]
    if (body && Array.isArray(body.patterns)) {
      body.patterns = [machineEffect, ...body.patterns.filter((pattern) => pattern.include !== machineEffect.include)]
    }
  }
  // `!` separates the slots of an Effect type: Result!Error!Dependencies.
  const effectSlot = { name: "keyword.operator.type.effect.ts", match: "!" }
  const schemaClauses = [{ include: "#vibelang-schema-brand" }, { include: "#vibelang-schema-where" }]
  repository.type.patterns = [effectSlot, ...schemaClauses, ...repository.type.patterns.filter((pattern) =>
    pattern.name !== effectSlot.name && !schemaClauses.some((clause) => clause.include === pattern.include))]
  return grammar
}
