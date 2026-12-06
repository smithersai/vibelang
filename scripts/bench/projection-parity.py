"""Compare first-call and warmed Emit latency in interleaved fresh Go processes."""
import json
import statistics
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
with tempfile.TemporaryDirectory() as temp:
    binary = Path(temp) / "emit-bench"
    subprocess.run(["go", "build", "-o", binary, "./cmd/bench-emit"],
                   cwd=ROOT / "typescript/tsc", check=True)
    samples = {"cold": [], "warm": []}
    baseline = None
    for round_index in range(24):
        modes = list(samples)
        if round_index % 2:
            modes.reverse()
        for mode in modes:
            report = json.loads(subprocess.check_output([binary, mode]))
            digest = report["output"]
            if baseline is None:
                baseline = digest
            if digest != baseline:
                raise SystemExit(f"output mismatch in {mode} round {round_index}")
            samples[mode].append(report["nanoseconds"])
    for mode, values in samples.items():
        quantiles = statistics.quantiles(values, n=100, method="inclusive")
        print(f"{mode} n={len(values)} median_ns={statistics.median(values):.0f} "
              f"p95_ns={quantiles[94]:.0f} p99_ns={quantiles[98]:.0f} "
              f"iqr_ns={quantiles[74] - quantiles[24]:.0f}")
    print("all JavaScript and source-map digests match", baseline)
