import json
from http.client import HTTPConnection
import shutil
import subprocess
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path
from threading import Event, Thread
from unittest.mock import patch

from test_userscript_delivery import SERVER, ROOT


class OfficialCardRequestTests(unittest.TestCase):
    def setUp(self):
        self.context = ExitStack()
        self.addCleanup(self.context.close)
        self.folder = Path(self.context.enter_context(tempfile.TemporaryDirectory()))
        for key, value in {'PROJECT_ROOT': self.folder, 'ASSET_ROOT': self.folder / 'assets',
                           'MONITOR_STATE': self.folder / 'monitor/state.json',
                           'METADATA_ROOT': self.folder / 'metadata'}.items():
            self.context.enter_context(patch.object(SERVER, key, value))
        self.card = '1050020010'
        self.kind = 'produce-movie'
        self.relative = f'movies/idols/card/{self.card}.mp4'
        self.key = f'{self.kind}/{self.card}'
        self.movie = b'\x00\x00\x00\x18ftyp' + bytes(1016)
        state = SERVER.empty_monitor_state()
        state['lastObservedAt'] = SERVER.utc_now()
        state['entries']['produce_events/200202301'] = dict(cardId=self.card, cardType='Produce',
            firstSeenAt='2026-10-20', updateDetectedAt='2026-10-20', unread=False,
            dynamicCardStatus='listed', dynamicCardMirrorStatus='missing')
        state['cardResources'][f'Produce/{self.card}'] = dict(cardId=self.card, cardType='Produce',
            dynamicCardStatus='listed', dynamicCardMirrorStatus='missing')
        SERVER.write_monitor_state(state)

    def test_pending_deduplicates_without_resetting_retry_identity(self):
        with patch.object(SERVER, 'utc_now', return_value='2026-10-20T12:00:00+00:00'):
            first = SERVER.request_official_card_resource(self.kind, self.card)
        with patch.object(SERVER, 'utc_now', return_value='2026-10-20T12:01:00+00:00'):
            second = SERVER.request_official_card_resource(self.kind, self.card)
        self.assertFalse(first['deduplicated'])
        self.assertTrue(second['deduplicated'])
        self.assertEqual(first['requestedAt'], second['requestedAt'])
        public = SERVER.pending_official_card_resource_requests()
        self.assertEqual(public['count'], 1)
        self.assertEqual(public['items'][0]['path'], self.relative)
        self.assertEqual(public['requests'][0]['status'], 'pending')
        self.assertTrue(public['listenerActive'])

    def test_real_http_routes_wire_request_status_import_and_late_response_guard(self):
        server = SERVER.WorkshopHTTPServer(('127.0.0.1', 0), SERVER.ViewerRequestHandler)
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        connection = HTTPConnection('127.0.0.1', server.server_port, timeout=5)

        def send(method, path, body=b'', content_type='application/octet-stream'):
            connection.request(method, path, body=body, headers={'Content-Type': content_type})
            response = connection.getresponse()
            return response.status, json.loads(response.read())

        try:
            with patch.object(SERVER.ViewerRequestHandler, 'log_message'):
                route = f'?kind={self.kind}&id={self.card}'
                status, pending = send('POST', '/api/request-official-card-resource' + route)
                self.assertEqual(status, 200)
                self.assertEqual(pending['status'], 'pending')
                status, public = send('GET', '/api/official-card-resource-requests')
                self.assertEqual(status, 200)
                self.assertEqual(public['requests'][0]['status'], 'pending')
                status, error = send('POST', '/api/import-official-card-resource' + route, b'<html>' + bytes(1024), 'text/html')
                self.assertEqual(status, 400)
                self.assertIn('error', error)
                local = self.movie + b'manual HTTP import'
                status, imported = send('POST', '/api/cache-resource?path=' + self.relative, local)
                self.assertEqual(status, 200)
                self.assertEqual(imported['source'], 'local-import')
                status, late = send('POST', '/api/import-official-card-resource' + route, self.movie, 'video/mp4')
                self.assertEqual(status, 200)
                self.assertTrue(late['retainedLocal'])
                self.assertEqual((SERVER.ASSET_ROOT / self.relative).read_bytes(), local)
                status, public = send('GET', '/api/official-card-resource-requests')
                self.assertEqual(public['count'], 0)
                self.assertEqual(public['requests'][0]['status'], 'ready')
        finally:
            connection.close()
            server.shutdown()
            server.server_close()
            worker.join(timeout=5)

    def test_cached_ready_does_not_invent_active_listener(self):
        state = SERVER.read_monitor_state()
        state['lastObservedAt'] = ''
        SERVER.write_monitor_state(state)
        SERVER.import_official_card_resource(self.kind, self.card, self.movie)
        result = SERVER.request_official_card_resource(self.kind, self.card)
        self.assertEqual(result['status'], 'ready')
        self.assertFalse(result['listenerActive'])
        self.assertEqual(result['saved'], 'assets/' + self.relative)
        self.assertEqual(SERVER.pending_official_card_resource_requests()['requests'][0]['status'], 'ready')

    def test_poll_reconciles_bytes_to_library_without_fake_mirror_or_new_history(self):
        SERVER.request_official_card_resource(self.kind, self.card)
        SERVER.import_official_card_resource(self.kind, self.card, self.movie)
        public = SERVER.pending_official_card_resource_requests()
        self.assertEqual(public['count'], 0)
        self.assertEqual(public['requests'][0]['saved'], 'assets/' + self.relative)
        row = SERVER.read_monitor_state()['entries']['produce_events/200202301']
        self.assertEqual(row['dynamicCardSyncStatus'], 'synced')
        self.assertEqual(row['dynamicCardMirrorStatus'], 'missing')
        self.assertEqual(row['firstSeenAt'], '2026-10-20')
        self.assertEqual(row['updateDetectedAt'], '2026-10-20')
        self.assertFalse(row['unread'])

    def test_official_completion_is_canonical_and_records_distinct_source(self):
        SERVER.import_official_card_resource(self.kind, self.card, self.movie)
        SERVER.complete_official_card_resource_request(self.kind, self.card,
            'https://should-not-escape.invalid/?token=secret', 'official-game-session')
        state = SERVER.read_monitor_state()
        self.assertEqual(state['resourceRequests'][self.key]['saved'], 'assets/' + self.relative)
        row = state['entries']['produce_events/200202301']
        self.assertEqual(row['dynamicCardSource'], 'official-game-session')
        self.assertEqual(row['dynamicCardMirrorStatus'], 'missing')

    def test_retry_status_exposes_only_safe_diagnostics(self):
        SERVER.request_official_card_resource(self.kind, self.card)
        SERVER.record_official_resource_attempt(dict(kind=self.kind, cardId=self.card,
            result='retry', phase='resolve', errorCode='hash-missing', httpStatus=404,
            attemptedAt='2026-10-20T12:00:00Z', nextRetryAt='2026-10-20T12:01:00Z',
            reason='https://do-not-expose.invalid/?token=secret', url='secret', headers={'Cookie': 'secret'}))
        public = SERVER.pending_official_card_resource_requests()
        attempt = public['requests'][0]['lastAttempt']
        self.assertEqual(attempt['errorCode'], 'hash-missing')
        self.assertEqual(attempt['result'], 'retry')
        self.assertIn('等待', attempt['reason'])
        self.assertNotIn('secret', json.dumps(public))
        self.assertEqual(set(attempt), {'phase', 'result', 'errorCode', 'reason',
                                       'attemptedAt', 'nextRetryAt', 'httpStatus'})

    def test_local_import_syncs_but_is_not_reported_as_official_or_mirror(self):
        SERVER.request_official_card_resource(self.kind, self.card)
        result = SERVER.cache_local_resource(self.relative, self.movie)
        self.assertEqual(result['source'], 'local-import')
        row = SERVER.read_monitor_state()['entries']['produce_events/200202301']
        self.assertEqual(row['dynamicCardSource'], 'local-import')
        self.assertEqual(row['dynamicCardSyncStatus'], 'synced')
        self.assertEqual(row['dynamicCardMirrorStatus'], 'missing')
        with self.assertRaisesRegex(ValueError, 'signature'):
            SERVER.cache_local_resource(self.relative, b'<html>' + bytes(1024))
        self.assertEqual((SERVER.ASSET_ROOT / self.relative).read_bytes(), self.movie)

    def test_late_official_import_keeps_local_file_and_explicit_manual_replacement(self):
        SERVER.request_official_card_resource(self.kind, self.card)
        local_movie = self.movie + b'local replacement'
        SERVER.cache_local_resource(self.relative, local_movie)
        result = SERVER.receive_official_card_resource(self.kind, self.card, self.movie, 'video/mp4')
        self.assertTrue(result['retainedLocal'])
        self.assertEqual(result['source'], 'local-import')
        self.assertEqual((SERVER.ASSET_ROOT / self.relative).read_bytes(), local_movie)
        row = SERVER.read_monitor_state()['entries']['produce_events/200202301']
        self.assertEqual(row['dynamicCardSource'], 'local-import')
        # The guard does not disable a later deliberate manual replacement.
        replacement = self.movie + b'newer local version'
        SERVER.cache_local_resource(self.relative, replacement)
        self.assertEqual((SERVER.ASSET_ROOT / self.relative).read_bytes(), replacement)

    def test_official_response_waits_for_local_file_and_state_transaction(self):
        SERVER.request_official_card_resource(self.kind, self.card)
        local_movie = self.movie + b'local'
        written, release, receiving = Event(), Event(), Event()
        original = SERVER.import_official_card_resource

        def intercepted(kind, card, content, content_type=''):
            result = original(kind, card, content, content_type)
            if content == local_movie:
                written.set()
                if not release.wait(5):
                    raise TimeoutError('fixture did not release local commit')
            return result

        def receive():
            receiving.set()
            return SERVER.receive_official_card_resource(self.kind, self.card, self.movie)

        with patch.object(SERVER, 'import_official_card_resource', side_effect=intercepted), \
                ThreadPoolExecutor(max_workers=2) as executor:
            local = executor.submit(SERVER.cache_local_resource, self.relative, local_movie)
            try:
                self.assertTrue(written.wait(5))
                official = executor.submit(receive)
                self.assertTrue(receiving.wait(5))
                self.assertFalse(official.done())
            finally:
                release.set()
            self.assertEqual(local.result(timeout=5)['source'], 'local-import')
            self.assertTrue(official.result(timeout=5)['retainedLocal'])
        self.assertEqual((SERVER.ASSET_ROOT / self.relative).read_bytes(), local_movie)
        self.assertEqual(SERVER.read_monitor_state()['resourceRequests'][self.key]['source'], 'local-import')

    def test_official_receive_still_downloads_when_local_file_is_not_valid(self):
        SERVER.cache_local_resource(self.relative, self.movie)
        (SERVER.ASSET_ROOT / self.relative).write_bytes(b'<html>' + bytes(1024))
        result = SERVER.receive_official_card_resource(self.kind, self.card, self.movie)
        self.assertEqual(result['source'], 'official-game-session')
        self.assertNotIn('retainedLocal', result)
        self.assertEqual((SERVER.ASSET_ROOT / self.relative).read_bytes(), self.movie)

    def test_invalid_kind_id_and_stored_path_cannot_escape_canonical_contract(self):
        for kind, card in [('other', self.card), (self.kind, '../unsafe'), (self.kind, '123'),
                           (self.kind, 'abcdefghij'), (self.kind, '１２３４５６７８９０')]:
            with self.assertRaises(ValueError):
                SERVER.request_official_card_resource(kind, card)
        SERVER.request_official_card_resource(self.kind, self.card)
        state = SERVER.read_monitor_state()
        state['resourceRequests'][self.key]['path'] = 'https://invalid/?token=secret'
        state['resourceRequests']['wrong'] = dict(kind=self.kind, cardId='../bad', path='../bad')
        SERVER.write_monitor_state(state)
        public = SERVER.pending_official_card_resource_requests()
        self.assertEqual(public['count'], 1)
        self.assertEqual(public['items'][0]['path'], self.relative)
        self.assertNotIn('secret', json.dumps(public))

    def test_deleted_ready_file_is_requeued_not_false_success(self):
        SERVER.cache_local_resource(self.relative, self.movie)
        (SERVER.ASSET_ROOT / self.relative).unlink()
        public = SERVER.pending_official_card_resource_requests()
        self.assertEqual(public['count'], 1)
        self.assertEqual(public['requests'][0]['status'], 'pending')
        self.assertEqual(public['requests'][0]['saved'], '')
        row = SERVER.read_monitor_state()['entries']['produce_events/200202301']
        self.assertEqual(row['dynamicCardSyncStatus'], 'missing')
        self.assertNotIn('dynamicCardSaved', row)

    def test_legacy_ready_request_repairs_unsynchronized_library(self):
        SERVER.request_official_card_resource(self.kind, self.card)
        SERVER.import_official_card_resource(self.kind, self.card, self.movie)
        state = SERVER.read_monitor_state()
        state['resourceRequests'][self.key]['status'] = 'ready'
        SERVER.write_monitor_state(state)
        SERVER.pending_official_card_resource_requests()
        self.assertEqual(SERVER.read_monitor_state()['entries']['produce_events/200202301']['dynamicCardSyncStatus'], 'synced')

    @unittest.skipUnless(shutil.which('powershell'), 'PowerShell is required for portable parity')
    def test_portable_powershell_contract_uses_real_functions_in_isolation(self):
        result = subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass',
            '-File', str(ROOT / 'tests/official-card-requests-fixture.ps1'),
            '-Project', str(ROOT), '-FixtureRoot', str(self.folder / 'powershell')],
            capture_output=True, text=True, timeout=45)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('OFFICIAL_REQUEST_CONTRACT_OK', result.stdout)


if __name__ == '__main__':
    unittest.main()
