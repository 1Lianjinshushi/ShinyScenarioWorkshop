import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from test_userscript_delivery import SERVER


class MonitorResourceReconciliationTests(unittest.TestCase):
    def test_official_title_only_receipt_persists_names_without_new_log_or_false_green(self):
        key = 'produce_events/200202301'
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(SERVER, 'MONITOR_STATE', Path(folder) / 'state.json'), \
                patch.object(SERVER, 'ASSET_ROOT', Path(folder) / 'assets'), \
                patch.object(SERVER, 'METADATA_ROOT', Path(folder) / 'metadata'), \
                patch.object(SERVER, 'SCENARIO_METADATA_CACHE', Path(folder) / 'metadata' / 'titles.json'), \
                patch.object(SERVER, 'LIBRARY_GROUP_METADATA_CACHE', Path(folder) / 'metadata' / 'groups.json'), \
                patch.object(SERVER, 'CARD_IDENTITY_CACHE', Path(folder) / 'metadata' / 'identities.json'), \
                patch.object(SERVER, 'maybe_start_monitor_enrichment'):
            state = SERVER.empty_monitor_state()
            state['initialized'] = True
            state['entries'][key] = dict(key=key, eventType='produce_events', eventId='200202301',
                cardType='Produce', firstSeenAt='2026-10-19', updateDetectedAt='2026-10-19',
                updateKind='scenario', unread=False)
            SERVER.write_monitor_state(state)
            row = dict(eventType='produce_events', eventId='200202301', cardType='Produce',
                       cardId='1050020010', cardName='【胸の奥に灯る】風野 灯織',
                       storyTitle='一歩踏み出した先には', metadataSource='official-game-api')
            response = SERVER.observe_game_updates(dict(entries=[], resources=[], metadata=[row],
                metadataOnly=True, compactResponse=True, assetVersion='fixture'))
            self.assertEqual(response['newCount'], 0)
            stored = SERVER.read_monitor_state()['entries'][key]
            self.assertEqual(stored['cardId'], '1050020010')
            self.assertEqual(stored['storyTitle'], row['storyTitle'])
            self.assertEqual(stored['updateDetectedAt'], '2026-10-19')
            self.assertFalse(stored['unread'])
            self.assertNotEqual(stored['pageImplementationStatus'], 'available')
            titles = json.loads(SERVER.SCENARIO_METADATA_CACHE.read_text(encoding='utf-8'))
            self.assertIn(row['storyTitle'], json.dumps(titles, ensure_ascii=False))
            groups = json.loads(SERVER.LIBRARY_GROUP_METADATA_CACHE.read_text(encoding='utf-8'))
            self.assertEqual(groups['cards']['2002023']['cardId'], '1050020010')
            self.assertEqual(groups['cards']['2002023']['source'], 'official-game-api')

    def test_support_ur_is_not_discarded_from_ambiguous_resource_delta(self):
        row = dict(key='produce_events/302601401', eventType='produce_events',
                   eventId='302601401', cardType='Support', characterId='026')
        resources = {
            f'Support/{card_id}': dict(cardType='Support', cardId=card_id, staticCardStatus='listed')
            for card_id in ('2040260120', '2050260010')
        }
        ur = resources['Support/2050260010']
        self.assertEqual(SERVER.monitor_card_resource_character(ur), '026')
        # Two new resources for Luka are ambiguous, not evidence that the SSR
        # belongs to the new story. Previously the UR was silently excluded.
        self.assertEqual(SERVER.correlate_monitor_resource_delta({}, [row], resources, set(resources)), {})
        self.assertEqual(SERVER.correlate_monitor_resource_delta(
            {}, [row], {'Support/2050260010': ur}, {'Support/2050260010'}),
            {'3026014': '2050260010'})

    def test_new_batch_refreshes_names_without_waiting_for_previous_poll(self):
        state = SERVER.empty_monitor_state()
        state['initialized'] = True
        state['lastEnrichmentAt'] = SERVER.utc_now()
        stored = copy.deepcopy(state)

        def save(value):
            nonlocal stored
            stored = copy.deepcopy(value)

        with patch.object(SERVER, 'read_monitor_state', side_effect=lambda: copy.deepcopy(stored)), \
                patch.object(SERVER, 'write_monitor_state', side_effect=save), \
                patch.object(SERVER, 'read_library_group_metadata', return_value={}), \
                patch.object(SERVER, 'maybe_start_monitor_enrichment') as enrich:
            payload = dict(entries=[dict(eventType='produce_events', eventId='302601401',
                cardType='Support', characterId='026')], metadata=[], resources=[], compactResponse=True)
            with patch.object(SERVER, 'utc_now', return_value='2026-10-20T04:04:51+00:00'):
                SERVER.observe_game_updates(payload)
            enrich.assert_called_once_with(force=True)
            enrich.reset_mock()
            with patch.object(SERVER, 'utc_now', return_value='2026-10-20T04:05:51+00:00'):
                SERVER.observe_game_updates(payload)
            enrich.assert_called_once_with(force=False)

    def test_hazuki_identity_cache_and_history_survive_nameless_scan(self):
        key = 'produce_events/309100901'
        state = SERVER.empty_monitor_state()
        state.update(initialized=True)
        state['entries'][key] = dict(key=key, eventType='produce_events', eventId='309100901',
                                    cardType='Support', cardId='2040910100', firstSeenAt='2026-10-08',
                                    updateDetectedAt=SERVER.utc_now(), updateKind='scenario', unread=False)
        resource = dict(key='Support/2040910100', cardType='Support', cardId='2040910100',
                        staticCardStatus='available', staticCardSyncStatus='failed')
        state['cardResources'][resource['key']] = resource
        stored = copy.deepcopy(state)

        def save(value):
            nonlocal stored
            stored = copy.deepcopy(value)

        with tempfile.TemporaryDirectory() as folder, patch.object(SERVER, 'ASSET_ROOT', Path(folder)), \
                patch.object(SERVER, 'read_monitor_state', side_effect=lambda: copy.deepcopy(stored)), \
                patch.object(SERVER, 'write_monitor_state', side_effect=save), \
                patch.object(SERVER, 'read_library_group_metadata', return_value={}), \
                patch.object(SERVER, 'maybe_start_monitor_enrichment'):
            payload = dict(entries=[dict(eventType='produce_events', eventId='309100901', cardType='Support',
                                         staticCardStatus='pending')], metadata=[], resources=[resource], compactResponse=True)
            response = SERVER.observe_game_updates(payload)
            self.assertEqual(response['automaticStaticRequests'], 1)
            self.assertNotIn('items', response)
            requested_at = stored['resourceRequests']['support-still/2040910100']['requestedAt']
            response = SERVER.observe_game_updates(payload)
            self.assertEqual(response['automaticStaticRequests'], 0)
            self.assertEqual(stored['resourceRequests']['support-still/2040910100']['requestedAt'], requested_at)
            asset = Path(folder) / 'images/content/support_idols/card/2040910100.jpg'
            asset.parent.mkdir(parents=True)
            asset.write_bytes(b'\xff\xd8' + bytes(598))
            SERVER.observe_game_updates(payload)
            row = stored['entries'][key]
            self.assertEqual(row['key'], key)
            self.assertEqual(row['cardId'], '2040910100')
            self.assertEqual(row['pageImplementationStatus'], 'available')
            self.assertEqual(row['staticCardSyncStatus'], 'synced')
            self.assertEqual(row['firstSeenAt'], '2026-10-08')
            self.assertFalse(row['unread'])
            self.assertNotIn('storyTitle', row)

    def test_local_html_cannot_claim_cached_resource(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(SERVER, 'ASSET_ROOT', Path(folder)):
            asset = Path(folder) / 'images/content/support_idols/card/2040910100.jpg'
            asset.parent.mkdir(parents=True)
            asset.write_bytes(b'<!DOCTYPE html>' + bytes(600))
            row = SERVER.monitor_local_card_resource(dict(cardType='Support', cardId='2040910100', staticCardSyncStatus='synced'))
            self.assertEqual(row['staticCardSyncStatus'], 'missing')

    def test_baseline_and_old_cards_do_not_enqueue_bulk_media_or_movies(self):
        state = SERVER.empty_monitor_state()
        state['cardResources']['Produce/1040060140'] = dict(cardType='Produce', cardId='1040060140',
                                                           staticCardStatus='available', dynamicCardStatus='available')
        state['entries']['produce_events/200602001'] = dict(cardType='Produce', cardId='1040060140',
                                                           updateDetectedAt='2020-01-01T00:00:00Z')
        with tempfile.TemporaryDirectory() as folder, patch.object(SERVER, 'ASSET_ROOT', Path(folder)):
            self.assertEqual(SERVER.enqueue_recent_monitor_stills(state, [], SERVER.utc_now()), 0)
            self.assertEqual(SERVER.enqueue_recent_monitor_stills(state, ['Produce/1040060140'], SERVER.utc_now()), 1)
        self.assertEqual(list(state['resourceRequests']), ['produce-still/1040060140'])

    def test_known_rinze_id_without_inventory_path_is_queued_but_not_declared_available(self):
        state = SERVER.empty_monitor_state()
        state['entries']['produce_events/301202801'] = dict(cardType='Support', cardId='2040120200',
                                                           updateDetectedAt=SERVER.utc_now())
        state['entries']['produce_events/301202901'] = dict(cardType='Support', updateDetectedAt=SERVER.utc_now())
        with tempfile.TemporaryDirectory() as folder, patch.object(SERVER, 'ASSET_ROOT', Path(folder)):
            self.assertEqual(SERVER.enqueue_recent_monitor_stills(state, [], SERVER.utc_now()), 1)
            request = state['resourceRequests']['support-still/2040120200']
            self.assertEqual(request['path'], 'images/content/support_idols/card/2040120200.jpg')
            self.assertEqual(state['cardResources']['Support/2040120200']['staticCardStatus'], 'pending')
            self.assertEqual(SERVER.enqueue_recent_monitor_stills(state, [], SERVER.utc_now()), 0)

    def test_attempt_records_are_bounded_canonical_and_whitelisted(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(SERVER, 'MONITOR_STATE', Path(folder) / 'state.json'):
            path = Path(folder) / 'official-resource-attempts.json'
            path.write_text(json.dumps({'items': [{'index': i} for i in range(200)]}), encoding='utf-8')
            payload = dict(cardId='2040120200', kind='support-still', phase='download', result='retry',
                           httpStatus=404, attemptedAt='2026-10-18T15:00:00Z', releaseWindow=True,
                           errorCode='html-response', responseKind='html', hashPrefixed=True,
                           url='https://do-not-store.invalid/?token=secret', headers={'Cookie': 'secret'},
                           error={'message': 'secret'}, path='../invalid', source='wrong')
            self.assertTrue(SERVER.record_official_resource_attempt(payload)['recorded'])
            rows = SERVER.official_resource_attempts()['items']
            self.assertEqual(len(rows), 200)
            self.assertEqual(rows[0]['index'], 1)
            row = rows[-1]
            self.assertEqual(row['path'], 'images/content/support_idols/card/2040120200.jpg')
            self.assertEqual(row['source'], 'official-cdn-direct')
            self.assertEqual(row['errorCode'], 'html-response')
            self.assertEqual(row['responseKind'], 'html')
            self.assertTrue(row['hashPrefixed'])
            self.assertNotIn('secret', json.dumps(row))
            for changed in [dict(cardId='../bad'), dict(httpStatus=999), dict(kind='arbitrary'), dict(phase='unknown')]:
                with self.assertRaises(ValueError):
                    SERVER.record_official_resource_attempt({**payload, **changed})

    def test_legacy_false_green_and_old_listener_cannot_bypass_verification_or_release_time(self):
        key, resource_key = 'produce_events/301202801', 'Support/2040120200'
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(SERVER, 'MONITOR_STATE', Path(folder) / 'state.json'), \
                patch.object(SERVER, 'ASSET_ROOT', Path(folder) / 'assets'), \
                patch.object(SERVER, 'METADATA_ROOT', Path(folder) / 'metadata'), \
                patch.object(SERVER, 'read_library_group_metadata', return_value={}), \
                patch.object(SERVER, 'maybe_start_monitor_enrichment'):
            SERVER.METADATA_ROOT.mkdir()
            (SERVER.METADATA_ROOT / 'card-release-schedule.json').write_text(json.dumps({'cards': {
                '2040120200': {'notBefore': '2099-10-18T23:00:00+08:00'}}}), encoding='utf-8')
            state = SERVER.empty_monitor_state()
            state.update(version=6, initialized=True)
            state['entries'][key] = dict(key=key, eventType='produce_events', eventId='301202801',
                cardId='2040120200', cardType='Support', pageImplementationStatus='available',
                staticCardStatus='available', staticCardSyncStatus='failed', firstSeenAt='2026-10-08',
                updateDetectedAt='2026-10-08', updateKind='scenario', unread=False)
            state['cardResources'][resource_key] = dict(cardType='Support', cardId='2040120200',
                staticCardStatus='available', staticCardSyncStatus='failed', firstSeenAt='2099-01-01',
                lastSeenAt='2099-01-02', updatedAt='2099-01-02')
            SERVER.write_monitor_state(state)
            migrated = SERVER.read_monitor_state()
            self.assertEqual(migrated['entries'][key]['pageImplementationStatus'], 'missing')
            self.assertEqual(migrated['entries'][key]['staticCardStatus'], 'listed')
            self.assertEqual(migrated['entries'][key]['firstSeenAt'], '2026-10-08', 'resource discovery date must not overwrite story date')
            payload = dict(entries=[dict(eventType='produce_events', eventId='301202801')], metadata=[], resources=[
                dict(cardType='Support', cardId='2040120200', staticCardStatus='available',
                     staticCardSyncStatus='synced', staticCardVerification='verified')])
            SERVER.observe_game_updates(payload)
            row = SERVER.read_monitor_state()['entries'][key]
            self.assertEqual(row['staticCardVerification'], 'unverified')
            self.assertEqual(row['pageImplementationStatus'], 'missing')
            self.assertEqual(row['key'], key)
            self.assertEqual(row['updateDetectedAt'], '2026-10-08')
            self.assertFalse(row['unread'])
            asset = SERVER.ASSET_ROOT / 'images/content/support_idols/card/2040120200.jpg'
            asset.parent.mkdir(parents=True)
            asset.write_bytes(b'<!DOCTYPE html>' + bytes(600))
            SERVER.request_official_card_resource('support-still', '2040120200')
            self.assertEqual(SERVER.pending_official_card_resource_requests()['count'], 1)
            with self.assertRaises(ValueError):
                SERVER.complete_official_card_resource_request('support-still', '2040120200', 'bad.html')
            asset.write_bytes(b'\xff\xd8' + bytes(598))
            SERVER.complete_official_card_resource_request('support-still', '2040120200', 'assets/' + str(asset.relative_to(SERVER.ASSET_ROOT)).replace('\\', '/'))
            row = SERVER.read_monitor_state()['entries'][key]
            self.assertEqual(row['staticCardVerification'], 'verified')
            self.assertEqual(row['pageImplementationStatus'], 'missing', 'early bytes do not override known release time')
            with patch.object(SERVER.time, 'time', return_value=4102444800):  # 2100, after the fixture release
                self.assertEqual(SERVER.monitor_card_release_fields(row)['pageImplementationStatus'], 'available')
                self.assertEqual(SERVER.monitor_card_release_fields({**row, 'staticCardVerification': 'unverified'})['pageImplementationStatus'], 'pending')

    def test_unscheduled_inventory_is_pending_until_real_file_is_verified(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(SERVER, 'ASSET_ROOT', Path(folder)):
            resource = SERVER.monitor_local_card_resource(dict(cardType='Support', cardId='2040910100',
                staticCardStatus='available', staticCardSyncStatus='synced', pageImplementationStatus='available'))
            self.assertEqual(resource['pageImplementationStatus'], 'pending')
            self.assertEqual(resource['staticCardVerification'], 'unverified')
            asset = Path(folder) / 'images/content/support_idols/card/2040910100.jpg'
            asset.parent.mkdir(parents=True)
            asset.write_bytes(b'\xff\xd8' + bytes(598))
            self.assertEqual(SERVER.monitor_local_card_resource(resource)['pageImplementationStatus'], 'available')


if __name__ == '__main__':
    unittest.main()
