"""Exercise the verifier without installing or executing any plugins."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("composition", Path(__file__).with_name("check-plugin-composition.py"))
composition = importlib.util.module_from_spec(spec)
spec.loader.exec_module(composition)


class CompositionTest(unittest.TestCase):
    def verify(self, runtime, emit_again):
        with tempfile.TemporaryDirectory() as folder:
            scratch = Path(folder)
            archives = {name: scratch / name for name in ["vibelang", "vibelang-effect", "vibelang-proofs"]}
            builds = 0

            def stub(args, app, expect_success=True):
                nonlocal builds
                if args[0] == "npm":
                    return ""
                if args == ["node", "out/app.js"]:
                    return runtime
                if "run" in args:
                    return "passed"
                if not expect_success:
                    return "error TS1001: vibelang-proofs"
                builds += 1
                if builds == 1 or emit_again:
                    (app / "out").mkdir(exist_ok=True)
                    (app / "out/app.js").write_text("// fresh")
                return ""

            with patch.object(composition, "run", stub):
                composition.verify(scratch, ("effect", "proofs"), archives)

    def test_runtime_failure(self):
        with self.assertRaisesRegex(RuntimeError, "Emitted application failed"):
            self.verify("failed", True)

    def test_second_order_requires_fresh_output(self):
        with self.assertRaisesRegex(RuntimeError, "Missing out/app.js.*proofs.*effect"):
            self.verify("passed", False)


if __name__ == "__main__":
    unittest.main()
