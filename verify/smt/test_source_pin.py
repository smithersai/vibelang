"""Changing the reviewed Go body must stop verification before Z3 starts."""
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from run_smt_suite import HERE, ROOT, SOURCE


class SourcePinTest(unittest.TestCase):
    def test_changed_body_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / SOURCE
            source.parent.mkdir(parents=True)
            original = (ROOT / SOURCE).read_bytes()
            marker = b"func originalPosition("
            start = original.index(b"{", original.index(marker)) + 1
            source.write_bytes(original[:start] + b"\n// simulated drift" + original[start:])
            suite = root / "verify/smt"
            shutil.copytree(HERE, suite)
            run = subprocess.run([sys.executable, suite / "run_smt_suite.py", "--check"],
                                 capture_output=True, text=True)
            self.assertNotEqual(run.returncode, 0)
            self.assertIn("source drift in originalPosition", run.stderr)


if __name__ == "__main__":
    unittest.main()
