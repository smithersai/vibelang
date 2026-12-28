"""Check reviewed source spans and the exact Z3 response for each obligation."""
import argparse
import hashlib
import json
import re
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SOURCE = "typescript/tsc/internal/vibelangmapper/emit.go"


def source_digest():
    source = (ROOT / SOURCE).read_bytes()
    marker = b"\nfunc originalPosition("
    if source.count(marker) != 1:
        raise ValueError("expected one originalPosition definition")
    start = source.index(marker) + 1
    end = source.index(b"\n}", start) + 2
    return hashlib.sha256(source[start:end]).hexdigest()



# These reviewed VIP models each assert the negation of every numbered theorem.
VIP_CHECKS = {
    "vip76-tsrx-soundness": 7,
    "vip77-schema-brand-where": 7,
    "vip78-api-soundness": 8,
    "vip79-defer-soundness": 7,
    "vip80-sql-soundness": 7,
    "vip81-ffi-abi-soundness": 8,
}


def check_vip_models():
    directory = ROOT / "docs/design/formal"
    if {p.stem for p in directory.glob("*.smt2")} != VIP_CHECKS.keys():
        raise SystemExit("review the changed VIP model inventory")
    for name, count in VIP_CHECKS.items():
        model = directory / (name + ".smt2")
        # Earlier models label each query using SMT-LIB echo commands.
        labels = set(re.findall(r'^\(echo "([^"]+)"\)$', model.read_text(), re.M))
        run = subprocess.run(["z3", "-smt2", model], capture_output=True, text=True,
                             timeout=90, check=True)
        answers = [line for line in run.stdout.splitlines() if line not in labels]
        if run.stderr or answers != ["unsat"] * count:
            raise SystemExit(f"{name}: unexpected response {run.stdout!r} {run.stderr!r}")
        print(f"{name}: {count} obligations passed")

def check_mapper():
    reviewed = json.loads((HERE / "model_pins.json").read_text())
    if reviewed != {SOURCE + "::originalPosition": source_digest()}:
        raise SystemExit("source drift in originalPosition: review the model and pin")
    run = subprocess.run(["z3", "-smt2", HERE / "source_map.smt2"], capture_output=True,
                         text=True, timeout=30, check=True)
    if run.stderr or run.stdout.splitlines() != ["sat", "unsat", "unsat"]:
        raise SystemExit(f"unexpected solver response: {run.stdout!r} {run.stderr!r}")
    print("originalPosition: hypotheses satisfiable, monotonicity and round-trip proved")

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify the VIP models and any maintenance mapper")
    parser.parse_args()
    if (ROOT / "typescript/tsc").is_dir():
        check_mapper()
    else:
        print("originalPosition applies only to the maintenance/0.0.x Go mapper")
    check_vip_models()


if __name__ == "__main__":
    main()
