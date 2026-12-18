import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('task_resource_bridge', ROOT / 'offline_export_bridge.py')
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


class TaskResourceBridgeTests(unittest.TestCase):
    def test_stages_binary_and_always_removes_it(self):
        with tempfile.TemporaryDirectory(prefix='ssv-resource-bridge-') as tmp:
            root = Path(tmp)
            job_id = 'a' * 32
            seen = []
            def relay(actual_root, method, route, payload):
                self.assertEqual((actual_root, method, route), (root, 'POST', '/resource-import'))
                self.assertEqual(payload['id'], job_id)
                self.assertTrue(payload['stagingId'].startswith(job_id + '-'))
                staged = root / 'exports/offline-resource-staging' / payload['stagingId']
                self.assertEqual(staged.read_bytes(), b'media')
                seen.append(staged)
                return {'saved': payload['path']}
            with patch.object(bridge, 'relay', side_effect=relay):
                result = bridge.import_task_resource(root, job_id, 'assets/test.jpg', b'media')
            self.assertEqual(result, {'saved': 'assets/test.jpg'})
            self.assertFalse(seen[0].exists())
            for outcome in [RuntimeError('relay failure'), {'error': 'job running'}]:
                with patch.object(bridge, 'relay', side_effect=outcome if isinstance(outcome, Exception) else None, return_value=outcome):
                    if isinstance(outcome, Exception):
                        with self.assertRaises(RuntimeError):
                            bridge.import_task_resource(root, job_id, 'assets/test.jpg', b'media')
                    else:
                        self.assertEqual(bridge.import_task_resource(root, job_id, 'assets/test.jpg', b'media'), outcome)
                self.assertEqual(list((root / 'exports/offline-resource-staging').iterdir()), [])

    def test_rejects_invalid_identifiers_before_writing(self):
        with tempfile.TemporaryDirectory(prefix='ssv-resource-bridge-') as tmp:
            root = Path(tmp)
            for job_id, content in [('../other', b'x'), ('A' * 32, b'x'), ('a' * 32, b'')]:
                with self.assertRaises(ValueError):
                    bridge.import_task_resource(root, job_id, 'assets/test.jpg', content)
            self.assertEqual(list(root.iterdir()), [])

    def test_hosts_keep_import_inside_same_origin_export_guard(self):
        # Route reachability contracts for both shipped launchers. Actual queue
        # state/path/media constraints have executable Node tests alongside this.
        py = (ROOT / 'serve-viewer.py').read_text('utf-8-sig')
        ps = (ROOT / 'serve-viewer.ps1').read_text('utf-8-sig')
        py_block = py[py.index("if parsed.path.startswith('/api/offline-export/'):"):]
        ps_block = ps[ps.index("if ($Request.Path.StartsWith('/api/offline-export/'))"):]
        self.assertLess(py_block.index("self.headers.get('X-SSV-Offline')"), py_block.index("if route == '/resource-import'"))
        self.assertLess(ps_block.index("$Request.Headers['X-SSV-Offline']"), ps_block.index("if ($route -eq '/resource-import')"))
        self.assertIn("self._read_body()", py_block[:py_block.index("if route not in")])
        self.assertIn("$Request.Body", ps_block[:ps_block.index("$status = 200")])
        self.assertIn("'/resources'", py_block)
        self.assertIn("'/resources'", ps_block)


if __name__ == '__main__':
    unittest.main()

