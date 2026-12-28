"""Changing the reviewed Go body must stop verification before Z3 starts."""
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from unittest.mock import patch
import run_smt_suite as suite
from run_smt_suite import HERE, SOURCE


class SourcePinTest(unittest.TestCase):
    def test_modular_layout_still_checks_every_vip(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(suite, "ROOT", Path(temp)), \
                patch.object(sys, "argv", ["run_smt_suite.py", "--check"]), \
                patch.object(suite.subprocess, "run") as solve:
            models = Path(temp) / "docs/design/formal"
            models.mkdir(parents=True)
            for name in suite.VIP_CHECKS:
                (models / (name + ".smt2")).touch()
            solve.side_effect = [subprocess.CompletedProcess([], 0, "unsat\n" * count, "")
                                 for count in suite.VIP_CHECKS.values()]
            suite.main()
            self.assertEqual([call.args[0][-1].stem for call in solve.call_args_list], list(suite.VIP_CHECKS))

    def test_changed_body_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / SOURCE
            source.parent.mkdir(parents=True)
            original = b"package mapper\nfunc originalPosition() {\n}\n"
            with patch.object(suite, "ROOT", root):
                source.write_bytes(original)
                digest = suite.source_digest()
            marker = b"func originalPosition("
            start = original.index(b"{", original.index(marker)) + 1
            source.write_bytes(original[:start] + b"\n// simulated drift" + original[start:])
            copied = root / "verify/smt"
            shutil.copytree(HERE, copied)
            (copied / "model_pins.json").write_text(json.dumps({SOURCE + "::originalPosition": digest}))
            run = subprocess.run([sys.executable, copied / "run_smt_suite.py", "--check"],
                                 capture_output=True, text=True)
            self.assertNotEqual(run.returncode, 0)
            self.assertIn("source drift in originalPosition", run.stderr)


if __name__ == "__main__":
    unittest.main()
