import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import zipfile


class BackupVerification(unittest.TestCase):
    def test_restored_documents_and_nested_files(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source.zip"
            restored = Path(directory) / "restored.zip"

            def snapshot(path, secret_file, rows):
                with zipfile.ZipFile(path, "w") as archive:
                    archive.writestr("businesses/documents.jsonl", "\n".join(json.dumps(row) for row in rows))
                    archive.writestr("_components/betterAuth/_storage/synthetic", secret_file)

            rows = [{"name": "synthetic A"}, {"name": "synthetic B"}]
            snapshot(source, "synthetic file", rows)
            snapshot(restored, "synthetic file", list(reversed(rows)))
            command = ["python3", str(Path(__file__).with_name("compare-backups.py")), str(source), str(restored)]
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            snapshot(restored, "different file", rows)
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn("synthetic A", result.stderr)
            snapshot(restored, "synthetic file", rows[:1])
            self.assertNotEqual(subprocess.run(command, capture_output=True).returncode, 0)
