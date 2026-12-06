"""Compare the Lean helper selection with real projections of seeded VIP-1 programs."""
import random
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
LEAN = ROOT / "verify/lean"
rng = random.Random(0x56495031)
vectors = ["0", "1", "1" * 64]
for _ in range(2048):
    prefix = "1" * rng.randrange(32)
    vectors.append(prefix + "".join(rng.choices("01", k=rng.randrange(1, 48))))
subprocess.run(["lake", "build"], cwd=LEAN, check=True)
indices = subprocess.check_output([LEAN / ".lake/build/bin/oracle", *vectors], text=True).splitlines()
with TemporaryDirectory() as temp:
    binary = Path(temp) / "projection"
    subprocess.run(["go", "build", "-o", binary, "./cmd/verify-projection"],
                   cwd=ROOT / "typescript/tsc", check=True)
    rows = "".join(f"{bits} {int(index)}\n" for bits, index in zip(vectors, indices, strict=True))
    subprocess.run([binary], input=rows, text=True, check=True)
