package vibelangaot

import (
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

const testVibeProgram = `
interface User {
  readonly id: number
  readonly name: string
  readonly role: string
}

error Unauthorized { token: string }
error NotFound { id: number }

service Users {
  find(id: number): User!NotFound
}

const UsersLive = Layer.succeed(Users, {
  find: (id: number) => id === 999 ? fail(new NotFound({ id })) : succeed({ id, name: "ada", role: "eng" })
})

function fibWork(n: number): number {
  let a = 0
  let b = 1
  for (let i = 0; i < n; i++) {
    const t = (a + b) | 0
    a = b
    b = t
  }
  return a
}

effect function authenticate(token: string): number!Unauthorized {
  if (token !== "Bearer secret") throw new Unauthorized({ token })
  return 1
}

effect function handleRequestInner(token: string, id: number): string!(Unauthorized | NotFound)!Users {
  try authenticate(token)
  const users = try Users
  const user = try users.find(id)
  return user.name
}

effect function handleRequest(token: string, id: number): string!!Users {
  return handleRequestInner(token, id) catch (e) => match (e) {
    when Unauthorized: "401";
    when NotFound: "404";
  }
}

effect function pureChunk(seed: number, work: number): number {
  let sum = 0
  for (let i = 0; i < work; i++) {
    sum = (sum + fibWork(30 + ((seed + i) & 7))) | 0
  }
  return sum
}

effect function runParallel(work: number): number {
  const res = try.all [pureChunk(0, work), pureChunk(1, work), pureChunk(2, work), pureChunk(3, work)]
  return (res[0] + res[1] + res[2] + res[3]) | 0
}

effect function scopedOp(id: number): number {
  return try scoped(effect {
    const r = try acquireRelease(
      sync(() => ({ handle: id, active: true })),
      (x) => sync(() => { x.active = false })
    )
    return r.handle * 2
  })
}
`

func TestAnalyzeWholeProgramEffectTiers(t *testing.T) {
	sf, _ := parser.ParseVibeLangSyntax(ast.SourceFileParseOptions{
		FileName: "/sample.vibe",
		PathKey:  "/sample.vibe",
	}, testVibeProgram)
	prog, err := Analyze(sf, []*ast.SourceFile{sf})
	if err != nil {
		t.Fatalf("Analyze failed: %v", err)
	}
	if len(prog.Errors) != 2 {
		t.Fatalf("expected 2 errors, got %d", len(prog.Errors))
	}
	if _, ok := prog.ServiceImpls["Users"]; !ok {
		t.Fatalf("expected monomorphized Users implementation")
	}
	if got := prog.EffectFnByName["authenticate"].Tier; got != TierSyncFail {
		t.Errorf("authenticate tier = %v, want TierSyncFail", got)
	}
	if fn := prog.EffectFnByName["handleRequest"]; fn.Tier != TierPure || !fn.UsesRT || !fn.NeedsEnv {
		t.Errorf("handleRequest tier=%v usesRT=%v needsEnv=%v", fn.Tier, fn.UsesRT, fn.NeedsEnv)
	}
	if fn := prog.EffectFnByName["scopedOp"]; fn.Tier != TierPure || !fn.UsesScope {
		t.Errorf("scopedOp tier=%v usesScope=%v", fn.Tier, fn.UsesScope)
	}
	if got := prog.EffectFnByName["runParallel"].Tier; got != TierAsync {
		t.Errorf("runParallel tier = %v, want TierAsync", got)
	}
	if len(prog.ParallelKernels) != 1 || prog.ParallelKernels[0].CalleeName != "pureChunk" {
		t.Fatalf("expected 1 parallel kernel for pureChunk, got %+v", prog.ParallelKernels)
	}
	st := prog.ComputeStats()
	if st.ServicesMonomorphed != 1 || st.ErrorsTagged != 2 || st.ParallelKernels != 1 {
		t.Errorf("unexpected stats: %+v", st)
	}
}

func TestAnalyzePropagatesUnannotatedFailureAndSuspension(t *testing.T) {
	p := analyzeSource(t, `
error Boom
effect function top() { return try mid() }
effect function mid() { return try leaf() }
effect function leaf() { throw new Boom() }
effect function recovered() { return top() catch () => 1 }
service Source { read(): number!! }
const SourceLive = Layer.succeed(Source, { read() { return delayed() } })
effect function consumer() {
  const svc = try Source
  return try svc.read()
}
effect function sourceCaller() { return try consumer() }
effect function read() { throw new Boom() }
effect function forceCold() {
  const cold = delayed()
  return try cold
}
effect function delayed() { try sleep(1); return 1 }
`)
	for _, name := range []string{"top", "mid", "leaf"} {
		fn := p.EffectFnByName[name]
		if !fn.CanFail || !fn.UsesRT || fn.Tier != TierSyncFail {
			t.Errorf("%s has incorrect failure flow: %+v", name, fn)
		}
	}
	if fn := p.EffectFnByName["recovered"]; fn.CanFail || !fn.UsesRT {
		t.Errorf("caught failure flow = %+v", fn)
	}
	for _, name := range []string{"consumer", "sourceCaller", "forceCold"} {
		if fn := p.EffectFnByName[name]; !fn.CanSuspend || fn.Tier != TierAsync || fn.CanFail {
			t.Errorf("%s has incorrect suspension flow: %+v", name, fn)
		}
	}
	if sig := FindMethodSig(p.ServiceByName["Source"], "read"); !sig.CanSuspend {
		t.Errorf("service read has incorrect suspension flow: %+v", sig)
	}
}

func TestAnalyzeCalleeIdentity(t *testing.T) {
	file := parseModule("/calls.ts", `obj.succeed(1); Effect.succeed(2); succeed(3);`)
	for i, stmt := range file.Statements.Nodes {
		if got := IsNamedCall(stmt.Expression(), "succeed"); got != (i != 0) {
			t.Errorf("call %d matched succeed = %v", i, got)
		}
	}
	if name := CalleeBaseName(file.Statements.Nodes[0].Expression().Expression()); name != "" {
		t.Errorf("member call exposed a direct function name %q", name)
	}
}
