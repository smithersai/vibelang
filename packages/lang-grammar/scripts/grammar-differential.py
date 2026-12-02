"""Grammar differential, part 1 (design feature 11): the kit parser, lark (Earley) and llguidance must agree.

Runs test/fixtures/grammar/inputs.mjs (the Lark grammar of each profile, its sha256 and the kit's verdict on sampled
programs, syntactic and byte mutants, the fixture's files and hand-written edge cases, for the tweet fixture and the
eth slice), then asks lark 1.3.1 and llguidance 1.3.0 for their verdicts on every input. With --write it writes test/cases/grammar/differential.json, which is
committed and read by test/grammar-differential.test.mjs (part 2, no Python).

  sh packages/lang-grammar/scripts/grammar-venv.sh
  packages/lang-grammar/.cache/venv/bin/python packages/lang-grammar/scripts/grammar-differential.py [--write]

Exit codes: 0 all three agree on every input; 1 a disagreement or an engine refused the grammar; 3 an engine or
node is missing (nothing is written then).
"""
import importlib.metadata
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PACKAGE = os.path.dirname(HERE)
OUT = os.path.join(PACKAGE, "test", "cases", "grammar", "differential.json")
INPUTS = os.path.join(PACKAGE, "test", "fixtures", "grammar", "inputs.mjs")

try:
    import lark
    import llguidance
except ImportError as error:  # D25: a missing engine never yields a passing result.
    sys.stderr.write("grammar-differential: %s; run scripts/grammar-venv.sh first\n" % error)
    sys.exit(3)

# llguidance reads `%llguidance {}` and the `A & ~B` terminal operators; lark 1.3.1 reads neither. The only rewrite
# made for lark: drop the directive and turn `/A/ & ~/(w1|w2)/` into `/(?!(?:w1|w2)(?![A-Za-z0-9_$]))(?:A)/`, the same
# set of identifiers (A only matches identifiers, so "not exactly a reserved word" is "not a reserved word followed
# by a non-identifier character").
AND_NOT = re.compile(r"/((?:[^/\\\n]|\\.)+)/ & ~/\(((?:[^/\\\n]|\\.)+)\)/")
LARK_REWRITE = "drop the %llguidance line; rewrite each `/A/ & ~/(B)/` terminal as `/(?!(?:B)(?![A-Za-z0-9_$]))(?:A)/`"


def for_lark(text):
    text = "\n".join(line for line in text.split("\n") if not line.startswith("%llguidance"))
    return AND_NOT.sub(lambda m: "/(?!(?:%s)(?![A-Za-z0-9_$]))(?:%s)/" % (m.group(2), m.group(1)), text)


def run_profile(profile, tokenizer):
    grammar = llguidance.LLMatcher.grammar_from_lark(profile["grammar"])
    problem = llguidance.LLMatcher.validate_grammar(grammar, tokenizer)
    if problem:
        return None, "llguidance refused the %s grammar: %s" % (profile["label"], problem)
    try:
        parser = lark.Lark(for_lark(profile["grammar"]), parser="earley", lexer="dynamic")
    except Exception as error:  # noqa: BLE001 - reported verbatim
        return None, "lark refused the %s grammar: %s" % (profile["label"], error)
    rows = []
    for item in profile["inputs"]:
        source = item["source"]
        try:
            parser.parse(source)
            lark_verdict, lark_at = "accept", None
        except lark.exceptions.UnexpectedInput as error:
            lark_verdict, lark_at = "reject", getattr(error, "pos_in_stream", None)
        matcher = llguidance.LLMatcher(tokenizer, grammar, log_level=0)
        data = source.encode("utf-8")
        tokens = [tokenizer.tokenize_bytes(bytes([b]))[0] for b in data]
        consumed = matcher.validate_tokens(tokens) if tokens else 0
        if consumed == len(tokens):
            matcher.consume_tokens(tokens)
            ll_verdict, ll_at = ("accept", None) if matcher.is_accepting() else ("reject", len(data))
        else:
            ll_verdict, ll_at = "reject", consumed
        row = {"id": item["id"], "origin": item["origin"], "source": source, "kit": item["kit"], "lark": lark_verdict, "llguidance": ll_verdict}
        if ll_at is not None:
            row["firstRejectedByte"] = ll_at
        if lark_at is not None:
            row["larkRejectedAt"] = lark_at
        if "kitReasons" in item:
            row["kitReasons"] = item["kitReasons"]
        rows.append(row)
    return rows, None


def main(argv):
    write = "--write" in argv
    try:
        made = subprocess.run(["node", INPUTS], cwd=PACKAGE, capture_output=True, text=True, check=False)
    except FileNotFoundError:
        sys.stderr.write("grammar-differential: node is not installed\n")
        return 3
    if made.returncode != 0:
        sys.stderr.write(made.stderr)
        return 3
    data = json.loads(made.stdout)
    tokenizer = llguidance.LLTokenizer("byte")
    versions = {"larkVersion": importlib.metadata.version("lark"), "llguidanceVersion": importlib.metadata.version("llguidance")}
    profiles, failures = [], []
    for profile in data["profiles"]:
        rows, problem = run_profile(profile, tokenizer)
        if problem:
            failures.append(problem)
            continue
        disagreements = [r["id"] for r in rows if not (r["kit"] == r["lark"] == r["llguidance"])]
        failures += ["%s: %s kit=%s lark=%s llguidance=%s" % (profile["label"], r["id"], r["kit"], r["lark"], r["llguidance"]) for r in rows if r["id"] in disagreements]
        manifest = profile["manifest"]
        profiles.append({
            "label": profile["label"], "language": profile["language"], "hash": profile["hash"], "profile": profile["profile"], **({"scope": profile["scope"]} if "scope" in profile else {}), "grammarSha256": profile["grammarSha256"], "grammarBytes": manifest["bytes"], "exact": manifest["exact"],
            "counts": {"inputs": len(rows), "accept": sum(r["kit"] == "accept" for r in rows), "reject": sum(r["kit"] == "reject" for r in rows),
                       "byOrigin": {o: sum(r["origin"].split(" ")[0] == o for r in rows) for o in sorted({r["origin"].split(" ")[0] for r in rows})}},
            "disagreements": disagreements, "inputs": rows,
        })
    for line in failures:
        sys.stderr.write("grammar-differential: %s\n" % line)
    for p in profiles:
        sys.stdout.write("grammar-differential: %s: %d inputs (%d accept, %d reject), %d disagreements, grammar %s\n" % (
            p["label"], p["counts"]["inputs"], p["counts"]["accept"], p["counts"]["reject"], len(p["disagreements"]), p["grammarSha256"][:12]))
    if failures:
        return 1
    if write:
        main_profile = profiles[0]
        out = {
            "//": "Written by packages/lang-grammar/scripts/grammar-differential.py --write. Do not edit; re-run it after a grammar or parser change.",
            "language": data["language"], "hash": data["hash"], "profile": main_profile["profile"], "grammarSha256": main_profile["grammarSha256"],
            "grammarBytes": main_profile["grammarBytes"], "exact": main_profile["exact"], **versions,
            "python": "%d.%d.%d" % sys.version_info[:3], "larkParser": "earley, lexer dynamic", "llguidanceTokenizer": "byte (one token per byte)",
            "larkRewrite": LARK_REWRITE,
            "kitVerdict": "kitVerdict from vibelang-lang-grammar: the kit parser's errors minus what the manifest lists as not enforced, with the profile's limits (host text only blanks and closed comments, no reserved word as a name or reference, references inside the scope when one is given, form:<id> exactly one declaration)",
            "counts": main_profile["counts"], "disagreements": main_profile["disagreements"], "inputs": main_profile["inputs"],
            "profiles": profiles[1:],
        }
        with open(OUT, "w", encoding="utf-8") as handle:
            handle.write(json.dumps(out, indent=1, ensure_ascii=False) + "\n")
        sys.stdout.write("grammar-differential: wrote %s\n" % os.path.relpath(OUT, os.path.dirname(os.path.dirname(PACKAGE))))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
