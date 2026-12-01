"""lark and llguidance verdicts on one profile read from stdin (reconcile-1's eth half of the grammar differential).

Input: {"label", "grammar", "inputs": [{"id", "origin", "source", "kit"}]}. Output: the rows of run_profile from
scripts/grammar-differential.py (the same engines, the same lark rewrite, the byte tokenizer), as JSON.
Exit 3 when an engine is missing (D25: nothing is reported as agreeing then), 1 when an engine refuses the grammar.
"""
import importlib.metadata
import importlib.util
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "..", "..", "..", "scripts", "grammar-differential.py")

try:
    import llguidance  # noqa: F401 - imported again by the differential module
except ImportError as error:
    sys.stderr.write("engines: %s; run scripts/grammar-venv.sh first\n" % error)
    sys.exit(3)

spec = importlib.util.spec_from_file_location("grammar_differential", SCRIPT)
differential = importlib.util.module_from_spec(spec)
spec.loader.exec_module(differential)

profile = json.load(sys.stdin)
rows, problem = differential.run_profile(profile, llguidance.LLTokenizer("byte"))
if problem:
    sys.stderr.write("engines: %s\n" % problem)
    sys.exit(1)
json.dump({"larkVersion": importlib.metadata.version("lark"), "llguidanceVersion": importlib.metadata.version("llguidance"), "rows": rows}, sys.stdout)
