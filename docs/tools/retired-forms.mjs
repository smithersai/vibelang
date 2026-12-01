// The retired VibeLang forms the user guide must not teach as current.
//
// Each entry names the retirement diagnostic the compiler reports for a form,
// the spelling that identifies the form in a page's inline code, and a
// program that writes it. check-retired-forms.ts compiles every program and
// fails unless the compiler reports the entry's code, so the registry cannot
// claim a form the compiler still accepts. docs-freshness.mjs (`retired-forms`)
// fails when a page outside the historical pages shows a spelling in inline
// code without naming its code in the same paragraph or table row, and when a
// retirement diagnostic has neither an entry nor a reason in `notForms`.

/** @typedef {{ code: string, form: string, spelling: string, program: string }} RetiredForm */

/** @type {RetiredForm[]} */
export const retiredForms = [
  {
    code: "EK0909",
    form: "service class",
    spelling: "\\bservice\\s+class\\b",
    program: "export service class Counter { static readonly key = \"example/Counter\"; value: number }\n"
  },
  {
    code: "EK2121",
    form: "layer Live: Service { … }",
    spelling: "\\blayer\\s+[A-Z]\\w*\\s*:",
    program: "service Counter { static readonly key = \"example/Counter\"; value: number }\nexport layer Live: Counter { readonly value = 1 }\n"
  },
  {
    code: "EK4616",
    form: "try(…)",
    spelling: "(?<![\\w.$])try\\(",
    program: "export effect function main(text: string) { return try(() => JSON.parse(text)) }\n"
  },
  {
    code: "EK0407",
    form: "trusted(f, [])",
    spelling: "\\btrusted\\([^()]*,\\s*\\[\\s*\\]\\s*\\)",
    program: "import { trusted } from \"vibelang-runtime\"\nfunction f(x: number) { return x + 1 }\nconst g = trusted(f, [])\nexport effect function main() { return g(1) }\n"
  },
  {
    code: "EK2601",
    form: "import \"vibelang/platform/node\"",
    spelling: "\\bimport\\s+[\"']vibelang/platform/(?:node|bun|browser)[\"']",
    program: "import \"vibelang/platform/bun\"\n\nexport effect function main(name: string) {\n  return name.length\n}\n"
  },
  {
    code: "EK2112",
    form: "catch (e: T)",
    spelling: "\\bcatch\\s*\\(\\s*\\w+\\s*:\\s*[^)]+\\)",
    program: "import { Effect } from \"effect\"\nexport effect function run() { try { return try Effect.fail(\"x\") } catch (e: string) { return 1 } }\n"
  },
  {
    code: "EK4854",
    form: "abstract class Service { static readonly key … }",
    spelling: "\\babstract\\s+class\\s+\\w+\\s*\\{\\s*static\\s+readonly\\s+key\\b",
    program: "export abstract class Users { static readonly key = \"witness/Users\"; abstract readonly value: number }\n"
  },
  {
    code: "EK1308",
    form: "abstract error",
    spelling: "\\babstract\\s+(?:schema\\s+)?error\\b",
    program: "export abstract error Busy { code: string }\n"
  },
  {
    code: "EK3501",
    form: "control class",
    spelling: "\\bcontrol\\s+class\\b",
    program: "export control class Ask { static readonly key = \"example/Ask\" }\n"
  }
]

/**
 * Retirement diagnostics with no entry, each with the reason no inline
 * spelling identifies a retired form. A diagnostic is a retirement diagnostic
 * when its message says retired, legacy or no longer, or the retired-forms
 * migration page names it.
 */
export const notForms = {
  EK0102: "JavaScript await in effect code; await stays current in async functions and .ts files",
  EK0107: "JavaScript eval, Function, arguments, var and with; current in .ts files",
  EK0502: "try on a value that is not an Effect; the spelling is a current try, only the operand's type decides",
  EK0503: "a JavaScript try statement; current in .ts files, and fenced VibeLang examples are compiled",
  EK0508: "an advisory on a plain catch handler whose result may be an Effect; the spelling is current",
  EK0902: "a service member that is not a contract; the spelling is an ordinary class member",
  EK1023: "a block after an Effect dual; the same spelling is current when it type-checks as a program argument",
  EK1101: "a trailing block; the spelling is a call followed by a block, which only the callee's type marks as legacy",
  EK1707: "a bare fork { … } block; Appendix B holds its enforcement pending migration, so the compiler still accepts it",
  EK2113: "a catch clause that catches a whole Cause; the spelling is a current catch clause, only its type is legacy",
  EK2401: "the resolved wire intrinsic; a local function named wire keeps its TypeScript meaning",
  EK3410: "a mutable marker; the compiler declares EK3410 but a check run does not report it (export error Moved { mutable x: number } compiles clean), so no spelling is enforced yet",
  EK4855: "a legacy static default; the spelling is a current static member, only its use is legacy",
}
