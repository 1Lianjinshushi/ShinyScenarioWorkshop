import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from test_userscript_delivery import SERVER

START = SERVER.maybe_start_monitor_enrichment


NOW = "2026-11-18T13:00:00+00:00"
OLD = "2026-11-10T04:00:00+00:00"
CARD = dict(cardType='S_SSR', cardUuid='new-card', enzaId='2040120990',
            idolId=12, cardName='【新卡】', releaseDate='2026-11-18')
IDS = ['301209901', '301209902']
DETAIL = {**CARD, 'cardSupportEvents': [
    dict(eventId=int(event), eventName='第' + event[-1] + '话', enzaId=CARD['enzaId']) for event in IDS]}


class MonitorCatalogDiscoveryTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(folder)
        self.enterContext(patch.multiple(SERVER, ASSET_ROOT=root / 'assets', MONITOR_STATE=root / 'state.json',
            METADATA_ROOT=root, LIBRARY_GROUP_METADATA_CACHE=root / 'groups.json',
            CARD_IDENTITY_CACHE=root / 'ids.json', SCENARIO_METADATA_CACHE=root / 'titles.json',
            MONITOR_ENRICHMENT_RUNNING=False))
        self.clock = self.enterContext(patch.object(SERVER, 'utc_now', return_value=NOW))
        self.enterContext(patch.object(SERVER, 'maybe_start_monitor_enrichment'))

    @staticmethod
    def scan(recent, details):
        def public(url, **kwargs):
            if url.endswith('/info/recentUpdate'):
                return recent
            detail = details[url.split('cardId=')[1]]
            if isinstance(detail, Exception):
                raise detail
            return detail
        with patch.object(SERVER, 'request_public_json', side_effect=public) as requests:
            SERVER.monitor_datasite_enrichment_worker()
            return requests.call_count

    def test_confirm_only_exact_observation_and_preserve_history(self):
        self.clock.return_value = OLD
        old = dict(eventType='produce_events', eventId='301209801', cardType='Support')
        SERVER.observe_game_updates(dict(entries=[old]))
        old_key = 'produce_events/' + old['eventId']
        previous = SERVER.read_monitor_state()['entries'][old_key].copy()
        self.clock.return_value = NOW
        self.assertEqual(self.scan([CARD, CARD], {'new-card': DETAIL}), 2)
        state = SERVER.read_monitor_state()
        k1, k2 = ['produce_events/' + event for event in IDS]
        self.assertEqual(state['enrichmentStatus']['newCandidates'], 2)
        self.assertEqual(state['entries'][old_key], previous)
        self.assertEqual(state['lastFullObservationAt'], OLD)
        first = state['entries'][k1]
        self.assertIs(first['officialScenarioConfirmed'], False)
        self.assertEqual(first['updateKind'], 'catalog-candidate')
        self.assertEqual(first['scenarioStatus'], 'unconfirmed')
        self.assertFalse(first.get('path'))
        self.assertEqual(first['cardId'], CARD['enzaId'])
        self.assertEqual(first['storyTitle'], '第1话')
        self.assertEqual(SERVER.known_scenario_types(IDS[0]), [])
        SERVER.acknowledge_game_updates()
        self.scan([CARD], {'new-card': DETAIL})
        state = SERVER.read_monitor_state()
        self.assertEqual(state['enrichmentStatus']['newCandidates'], 0)
        self.assertFalse(state['entries'][k1]['unread'])
        self.assertEqual(state['resourceRequests'], {})
        official = dict(eventType='produce_events', eventId=IDS[0], cardType='Support')
        SERVER.observe_game_updates(dict(entries=[], metadataOnly=True, metadata=[
            {**official, 'metadataSource': 'official-game-api', 'cardName': '官方卡名', 'storyTitle': '官方标题'}]))
        state = SERVER.read_monitor_state()
        self.assertEqual(state['lastFullObservationAt'], OLD)
        self.assertIs(state['entries'][k1]['officialScenarioConfirmed'], False)
        self.assertFalse(state['resourceRequests'])
        self.clock.return_value = '2026-11-19T11:00:00+00:00'
        receipt = SERVER.observe_game_updates(dict(entries=[official]))
        self.assertEqual(receipt['newKeys'], [k1])
        state = SERVER.read_monitor_state()
        promoted = state['entries'][k1]
        self.assertTrue(promoted['officialScenarioConfirmed'])
        self.assertEqual(promoted['firstSeenAt'], NOW)
        self.assertEqual(promoted['updateDetectedAt'], self.clock.return_value)
        self.assertEqual(promoted['cardName'], '官方卡名')
        self.assertEqual(promoted['storyTitle'], '官方标题')
        self.assertIs(state['entries'][k2]['officialScenarioConfirmed'], False)
        self.assertEqual(state['entries'][k2]['pageImplementationStatus'], 'pending')
        self.assertEqual(SERVER.observe_game_updates(dict(entries=[official]))['newCount'], 0)
        self.scan([CARD], {'new-card': DETAIL})
        self.assertEqual(SERVER.read_monitor_state()['entries'][k1]['storyTitle'], '官方标题')

    def test_partial_failure_bad_identity_old_release_and_limit(self):
        old_card = {**CARD, 'releaseDate': '2020-01-01', 'cardUuid': 'old'}
        bad_card = {**CARD, 'cardUuid': 'bad'}
        err_card = {**CARD, 'cardUuid': 'err'}
        old_detail = {**DETAIL, 'cardUuid': 'old', 'cardSupportEvents': [dict(eventId='301200101')]}
        details = {'old': old_detail, 'bad': {**DETAIL, 'enzaId': '9999999999'}, 'err': OSError('unreachable')}
        with patch.object(SERVER, 'MAX_CATALOG_CARDS', 4):
            calls = self.scan([old_card, CARD, bad_card, err_card, {**CARD, 'cardUuid': 'beyond'}],
                              {**details, 'new-card': DETAIL})
        self.assertEqual(calls, 5)
        state = SERVER.read_monitor_state()
        status = state['enrichmentStatus']
        self.assertEqual(status['state'], 'partial')
        self.assertEqual(status['checkedCards'], 4)
        self.assertEqual(len(status['errors']), 3)
        self.assertNotIn('produce_events/301200101', state['entries'])
        self.assertEqual(len(state['entries']), 2)
        for recent in ([], [err_card], {'wrong': 'shape'}):
            self.scan(recent, details)
            after = SERVER.read_monitor_state()
            self.assertEqual(after['entries'], state['entries'])
            self.assertEqual(after['enrichmentStatus']['state'], 'error')
            self.assertFalse(SERVER.MONITOR_ENRICHMENT_RUNNING)

    def test_produce_after_empty_baseline_and_duplicate_or_unrelated_ids(self):
        prod = dict(cardType='P_SSR', cardUuid='p-card', enzaId='1040020990', idolId=2,
                    releaseDate='2026-11-18', cardName='P')
        detail = {**prod, 'cardIdolEvents': [dict(eventId='200209901'), dict(eventId='200209901'),
            dict(eventId='300209902'), dict(eventId='200309903'), dict(eventId='200209904', enzaId='wrong')]}
        self.scan([prod], {'p-card': detail})
        state = SERVER.read_monitor_state()
        self.assertFalse(state['initialized'])
        self.assertEqual(state['enrichmentStatus']['updatedStories'], 1)
        self.assertEqual(set(state['entries']), {'produce_events/200209901'})
        self.assertEqual(state['entries']['produce_events/200209901']['storyTitleStatus'], 'pending')

    def test_manual_check_is_local_single_flight_and_does_not_wait_for_detail_fetch(self):
        handler = SimpleNamespace(path='/api/game-update-catalog-check', server=SimpleNamespace(server_port=8910),
                                  headers={'Host': '127.0.0.1:8910'}, _send_json=Mock())
        with patch.object(SERVER, 'MONITOR_ROOT', SERVER.MONITOR_STATE.parent), \
                patch.object(SERVER, 'maybe_start_monitor_enrichment', START), \
                patch.object(SERVER, 'Thread') as thread, \
                patch.object(SERVER, 'read_monitor_state', side_effect=AssertionError('should not block')):
            handler.headers['Origin'] = 'https://unrelated.example'
            SERVER.ViewerRequestHandler.do_POST(handler)
            self.assertEqual(handler._send_json.call_args.kwargs['status'], 403)
            thread.assert_not_called()
            handler.headers['Origin'] = 'http://127.0.0.1:8910'
            SERVER.ViewerRequestHandler.do_POST(handler)
            handler._send_json.assert_called_with(dict(started=True, running=True))
            SERVER.ViewerRequestHandler.do_POST(handler)
            handler._send_json.assert_called_with(dict(started=False, running=True))
            thread.return_value.start.assert_called_once()


if __name__ == '__main__':
    unittest.main()
