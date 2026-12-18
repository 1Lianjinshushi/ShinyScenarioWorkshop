"""Real HTTP -> Python bridge -> Node queue, with synthetic pending jobs only."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from threading import Thread
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, ProxyHandler, build_opener


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('offline_resource_http_viewer', ROOT / 'serve-viewer.py')
viewer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(viewer)
NODE = os.environ.get('SSV_NODE') or shutil.which('node')
JPG = bytes.fromhex('ffd8ffe000100000000000000000000000000000ffc00011080002000203012200021101031101ffda0008010100003f0000ffd9')


def box(kind):
    return (16).to_bytes(4, 'big') + kind.encode('ascii') + bytes(8)


MP4 = box('ftyp') + box('moov') + box('mdat')


class QuietHandler(viewer.ViewerRequestHandler):
    def log_message(self, *_):
        pass


@unittest.skipUnless(NODE, 'Node.js is required for the real local bridge test')
class OfflineTaskResourceHttpTests(unittest.TestCase):
    def test_real_http_import_recheck_and_security(self):
        with tempfile.TemporaryDirectory(prefix='ssv-resource-http-') as tmp:
            root = Path(tmp).resolve()
            runtime = root / 'experiments/offline-export'
            runtime.mkdir(parents=True)
            # Copy only this small code graph, never a production endpoint,
            # queue snapshot, credentials, model assets, or shared caches.
            for source in (ROOT / 'experiments/offline-export').glob('*.cjs'):
                shutil.copyfile(source, runtime / source.name)
            (root / 'scripts').mkdir()
            shutil.copyfile(ROOT / 'scripts/GameUpdateMonitorCore.js', root / 'scripts/GameUpdateMonitorCore.js')
            shutil.copyfile(ROOT / 'scripts/ScenarioStoryMetadata.js', root / 'scripts/ScenarioStoryMetadata.js')
            job_id, event_id = '1' * 32, '302102601'
            job_dir = root / 'exports/offline-jobs' / job_id
            job_dir.mkdir(parents=True)
            job = {'id': job_id, 'eventId': event_id, 'eventType': 'produce_events',
                   'language': 'ja', 'mode': 'offline', 'state': 'pending', 'stage': 'pending',
                   'createdAt': '2026-10-26T00:00:00.000Z', 'updatedAt': '2026-10-26T00:00:00.000Z'}
            (job_dir / 'job.json').write_text(json.dumps(job), 'utf-8')
            scenario = json.dumps([{'id': '1', 'stillType': 'support_idols', 'stillId': '2040210180'},
                                   {'id': '2', 'movie': '1040020010'}])
            (job_dir / (event_id + '.json')).write_text(scenario, 'utf-8')
            endpoint_file = root / 'exports/.offline-service.json'
            self.assertFalse(endpoint_file.exists())
            process = subprocess.Popen([NODE, str(runtime / 'service.cjs')], cwd=root,
                                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                       stderr=subprocess.PIPE,
                                       creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            server = None
            thread = None
            try:
                deadline = time.monotonic() + 6
                while not endpoint_file.exists() and process.poll() is None and time.monotonic() < deadline:
                    time.sleep(0.05)
                detail = process.stderr.read(1000).decode('utf-8', 'replace') if process.poll() is not None else ''
                self.assertTrue(endpoint_file.exists(), 'isolated Node service did not start: ' + detail)
                endpoint = json.loads(endpoint_file.read_text('utf-8'))
                self.assertEqual(endpoint['pid'], process.pid, 'must own the new temporary-root service')
                server = viewer.WorkshopHTTPServer(('127.0.0.1', 0), QuietHandler)
                server.workspace_identity = viewer.workspace_id(root)
                port = server.server_address[1]
                origin = f'http://127.0.0.1:{port}'
                opener = build_opener(ProxyHandler({}))

                def request(route, payload=None, *, raw=None, headers=None):
                    all_headers = {'Content-Type': 'application/octet-stream' if raw is not None else 'application/json',
                                   'X-SSV-Offline': '1', 'Origin': origin}
                    all_headers.update(headers or {})
                    body = raw if raw is not None else json.dumps(payload or {}).encode('utf-8')
                    req = Request(origin + '/api/offline-export/' + route, data=body,
                                  method='POST', headers=all_headers)
                    try:
                        with opener.open(req, timeout=20) as response:
                            return response.status, json.loads(response.read())
                    except HTTPError as error:
                        return error.code, json.loads(error.read())

                with patch.object(viewer, 'PROJECT_ROOT', root), patch.object(viewer, 'PORT', port), \
                        patch.dict(os.environ, {'SSV_NODE': NODE}):
                    thread = Thread(target=server.serve_forever, daemon=True)
                    thread.start()
                    status, result = request('resources', {'id': job_id})
                    self.assertEqual(status, 200, result)
                    self.assertTrue(result['editable'])
                    self.assertEqual([item['status'] for item in result['items']], ['missing', 'missing'])
                    still, movie = [item['path'] for item in result['items']]
                    for relative, content in [(still, JPG), (movie, MP4)]:
                        route = 'resource-import?' + urlencode({'id': job_id, 'path': relative})
                        status, imported = request(route, raw=content)
                        self.assertEqual(status, 200, imported)
                        self.assertEqual(imported['saved'], relative)
                        self.assertEqual((job_dir / 'cache' / relative).read_bytes(), content)
                        self.assertEqual(list((root / 'exports/offline-resource-staging').iterdir()), [])
                    status, result = request('resources', {'id': job_id})
                    self.assertEqual(status, 200, result)
                    self.assertEqual([item['status'] for item in result['items']], ['present', 'present'])
                    self.assertTrue(all(item['source'] == '任务本地导入' for item in result['items']))
                    for headers in [{'Host': f'example.com:{port}'}, {'Origin': 'https://example.com'}, {'X-SSV-Offline': '0'}]:
                        self.assertEqual(request('resources', {'id': job_id}, headers=headers)[0], 403)
                        route = 'resource-import?' + urlencode({'id': job_id, 'path': still})
                        self.assertEqual(request(route, raw=JPG, headers=headers)[0], 403)
                    for relative, content in [('../outside.jpg', JPG), (still, b'<html>error page</html>')]:
                        route = 'resource-import?' + urlencode({'id': job_id, 'path': relative})
                        status, result = request(route, raw=content)
                        self.assertEqual(status, 400, result)
                        self.assertEqual(list((root / 'exports/offline-resource-staging').iterdir()), [])
                    with opener.open(origin + '/api/offline-export/jobs', timeout=20) as response:
                        queue = json.loads(response.read())
                    self.assertEqual(queue['activeWorkers'], 0)
                    self.assertEqual(queue['parkedWorkers'], 0)
                    self.assertEqual([(item['id'], item['state']) for item in queue['jobs']], [(job_id, 'pending')])
                    self.assertEqual((job_dir / (event_id + '.json')).read_text('utf-8'), scenario)
                    self.assertFalse((job_dir / 'worker.log').exists())
                    self.assertFalse((root / 'assets').exists())
                    self.assertEqual((job_dir / 'cache' / still).read_bytes(), JPG, 'failed uploads leave existing data intact')
            finally:
                if server is not None:
                    if thread is not None:
                        server.shutdown()
                        thread.join(timeout=5)
                    server.server_close()
                # Only terminate the Popen handle created above. Never search
                # for or terminate any live workshop/worker by name or port.
                if process.poll() is None:
                    if endpoint_file.exists():
                        self.assertEqual(json.loads(endpoint_file.read_text('utf-8'))['pid'], process.pid)
                    process.terminate()
                    process.wait(timeout=5)
                if process.stderr:
                    process.stderr.close()


if __name__ == '__main__':
    unittest.main()

