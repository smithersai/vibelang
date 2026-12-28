"""Pack and install real plugins from the three checkouts supplied on the command line."""
import argparse
import itertools
import json
import re
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
HELPER = "export function doubleValue(n: number): number { return n * 2 }"
PLAIN = """
const labels = { workflow: "task", proof: "theorem", effect: "service" } as const
class Names { task() { return labels.workflow } }
function service<T>(effect: T): T { return effect }
const literal = `effect function hidden() { proof { assert(false) } }`
if (service(new Names().task()) !== "task" || !literal.includes("proof")) throw Error("TypeScript identifier")
"""
CASES = {
    "effect": (
        "export effect function twice(n: number) { const v = try Effect.succeed(n); return doubleValue(v) }",
        'if (Effect.runSync(twice(21)) !== 42) throw Error("effect result")',
    ),
    "proofs": (
        "theorem increment(x: number) { assume(x >= 0); assert(doubleValue(x) >= x); }",
        "",
    ),
    "smithers": (
        "let calls = 0\nexport task Double { effect call(n: number): number { calls++; return doubleValue(n) } }\n"
        "export workflow Twice { effect call(n: number): number { return try Double(n) } }",
        'if (!Flow.isFlow(Twice) || !Node.isNode(Twice.body({ n: 4 }))) throw Error("Smithers declarations")\n'
        'const run = Twice.execute({ n: 4 }, { executionId: "twice" })\n'
        "const answers = await Effect.runPromise(Effect.all([run, run]).pipe(Effect.provide("
        'Layer.provideMerge(Twice.layer, Durable.memory)))); '
        'if (answers.join() !== "8,8" || calls !== 1) throw Error("Smithers replay")',
    ),
}

def write_json(path, data):
    path.write_text(json.dumps(data), encoding="utf-8")

def run(args, cwd, expect_success=True):
    result = subprocess.run(args, cwd=cwd, text=True, capture_output=True)
    if (result.returncode == 0) != expect_success:
        raise RuntimeError(f"{cwd.name} {args} exited {result.returncode}\n{result.stdout}{result.stderr}")
    return result.stdout.strip()

def expect_output(args, cwd, expected):
    actual = run(args, cwd)
    if actual != expected:
        raise RuntimeError(f"{args} expected {expected!r}, got {actual!r}")

def expect_diagnostic(diagnostics, pattern):
    if not re.search(pattern, diagnostics):
        raise RuntimeError(f"Expected {pattern!r} in diagnostics:\n{diagnostics}")

def check_disabled(cli, app, name):
    # The Smithers example declares its call counter before the first task.
    line = 3 if name == "smithers" else 2
    (app / "app.ts").write_text(HELPER + "\n" + CASES[name][0], encoding="utf-8")
    diagnostics = run([*cli, "--noEmit"], app, expect_success=False)
    expect_diagnostic(diagnostics, rf"app\.ts\({line},\d+\): error TS1\d{{3}}:")

def verify(scratch, selected, archives):
    with tempfile.TemporaryDirectory(dir=scratch, prefix="consumer-") as folder:
        app = Path(folder)
        dependencies = {name: archives[name].as_uri() for name in ["vibelang", *("vibelang-" + n for n in selected)]}
        imports = []
        if {"effect", "smithers"}.intersection(selected):
            dependencies["effect"] = "4.1.1"
            imports.append('import {Effect,Layer} from "effect"')
        if "smithers" in selected:
            dependencies.update({"@smthrs/flow": "1.0.0-rc.23", "@smthrs/plan": "1.0.0-rc.23"})
            imports.extend(['import {Durable} from "vibelang-smithers/runtime"',
                            'import {Flow} from "@smthrs/flow"', 'import {Node} from "@smthrs/plan"'])
        write_json(app / "package.json", {"private": True, "type": "module", "dependencies": dependencies})
        run(["npm", "install", "--no-audit", "--no-fund"], app)
        cli = ["node", "node_modules/vibelang/bin/vibelang"]
        write_json(app / "tsconfig.json", {"compilerOptions": {"target": "ES2022", "module": "NodeNext",
                   "strict": True, "skipLibCheck": True, "noEmitOnError": True, "outDir": "out", "rootDir": "."},
                   "include": ["app.ts"]})
        source = app / "app.ts"
        for name in set(CASES).difference(selected):
            if (app / "node_modules" / ("vibelang-" + name)).exists():
                raise RuntimeError(f"Unexpected installed plugin: {name}")
        for order in itertools.permutations(selected):
            if order:
                write_json(app / "vibe.config.json", {"plugins": ["vibelang-" + n for n in order]})
            source.write_text("\n".join([*imports, HELPER, PLAIN, *(CASES[n][0] for n in order), *(CASES[n][1] for n in order),
                                         'console.log("passed")']), encoding="utf-8")
            # A missing emit must not reuse a previous ordering's successful output.
            (app / "out/app.js").unlink(missing_ok=True)
            run(cli, app)
            if "smithers" in order:
                emitted = (app / "out/app.js").read_text(encoding="utf-8")
                if "Action.make(" not in emitted or "Flow.make(" not in emitted:
                    raise RuntimeError(f"Missing Smithers actions or flows:\n{emitted}")
                if "vibelang-runtime" in emitted or "WorkflowEngine" in emitted:
                    raise RuntimeError(f"Unexpected legacy workflow runtime:\n{emitted}")
            expect_output(["node", "out/app.js"], app, "passed")
            expect_output([*cli, "run", "app.ts"], app, "passed")
            print("PASS", ", ".join(order) or "plain TypeScript", flush=True)
        for name in set(CASES).difference(selected):
            check_disabled(cli, app, name)
        if "proofs" in selected:
            source.write_text("theorem wrong(x: number) { assert(x + 1 === x); }", encoding="utf-8")
            diagnostics = run([*cli, "--noEmit"], app, expect_success=False)
            expect_diagnostic(diagnostics, r"vibelang-proofs PROOF_UNPROVEN")
        if selected == ("proofs",):
            module = app / "add.ts"
            original = "function one(x:number):number {return x + 1}\nexport function two(x:number):number {return one(one(x))}"
            module.write_text(original, encoding="utf-8")
            (app / "barrel.ts").write_text('export {two as twice} from "./add.js"', encoding="utf-8")
            source.write_text('import {twice as helper} from "./barrel.js"\n'
                              'theorem correct(x:number) {assert(helper(x) === x + 2)}\nconsole.log("verified")',
                              encoding="utf-8")
            expect_output([*cli, "run", "app.ts"], app, "verified")
            module.write_text(original.replace("x + 1", "x - 1"), encoding="utf-8")
            diagnostic = run([*cli, "--noEmit"], app, expect_success=False)
            expect_diagnostic(diagnostic, r"vibelang-proofs PROOF_UNPROVEN")
            print("PASS changed helper invalidates a proof through a renamed re-export", flush=True)
        if len(selected) == len(CASES):
            run(["node", str(ROOT / "scripts/plugin-composition-editor.mjs"), str(ROOT), str(app)], app)
            run(["node", str(ROOT / "scripts/plugin-composition-consumer.mjs"), str(app)], app)
            print("PASS unsaved editor changes and stock TypeScript consumer", flush=True)
            write_json(app / "vibe.config.json", {"plugins": []})
            for name in selected:
                check_disabled(cli, app, name)
            print("PASS installed plugins stay inactive until configured", flush=True)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in CASES:
        parser.add_argument("--" + name, type=Path, required=True)
    options = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="vibelang-composition-") as folder:
        scratch = Path(folder)
        archives = {}
        packages = {"vibelang": ROOT / "packages/compiler", **{"vibelang-" + n: p for n, p in vars(options).items()}}
        for name, path in packages.items():
            archive = run(["npm", "pack", "--silent", "--pack-destination", str(scratch)], path.resolve())
            archives[name] = scratch / archive.splitlines()[-1]
        for size in range(len(CASES) + 1):
            for selected in itertools.combinations(CASES, size):
                verify(scratch, selected, archives)

if __name__ == "__main__":
    main()
