"""Exercise the composition harness itself without installing private plugins."""
from contextlib import redirect_stdout
import io
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import patch

verify = runpy.run_path(str(Path(__file__).with_name("check-plugin-composition.py")))["verify"]


class CompositionTest(unittest.TestCase):
    def test_wrong_runtime_output_cannot_pass(self):
        for broken in (["node", "out/app.js"], ["node", "node_modules/vibelang/bin/vibelang", "run", "app.ts"]):
            with self.subTest(broken=broken), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                log = io.StringIO()

                def execute(args, *, cwd, **options):
                    if args[-1] == "--noEmit":
                        return subprocess.CompletedProcess(args, 1, "app.ts(2,1): error TS1434: Unexpected keyword", "")
                    if args == ["node", "node_modules/vibelang/bin/vibelang"]:
                        (cwd / "out").mkdir(exist_ok=True)
                        (cwd / "out/app.js").write_text("console.log('passed')", encoding="utf-8")
                    return subprocess.CompletedProcess(args, 0, "wrong result" if args == broken else "passed", "")

                with patch("subprocess.run", execute), redirect_stdout(log):
                    with self.assertRaisesRegex(RuntimeError, "wrong result"):
                        verify(root, (), {"vibelang": root / "compiler.tgz"})
                self.assertNotIn("PASS", log.getvalue())


if __name__ == "__main__":
    unittest.main()
