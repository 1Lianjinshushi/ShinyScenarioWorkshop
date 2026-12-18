"""Replay two real public resource rows from the r22 release, never the live monitor."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from test_userscript_delivery import ROOT, SERVER


BASELINE = ROOT.parent / 'release/ShinyScenarioViewer-Portable-20261119-r22/monitor/game-update-state.json'


@unittest.skipUnless(BASELINE.is_file(), 'optional r22 release baseline not installed')
class ReleasedBaselineReplay(unittest.TestCase):
    def test_old_pair_then_haruki_then_retry_and_restart(self):
        source = json.loads(BASELINE.read_text(encoding='utf-8-sig'))
        old = [source['cardResources']['Produce/' + k] for k in ('1040030150', '1040150140')]
        new = dict(cardType='Support', cardId='2040280100', staticCardStatus='listed',
                   staticCardPath='images/content/support_idols/card/2040280100.jpg',
                   implementationSource='official-game-asset-map')
        state = dict(version=source['version'], initialized=True, entries={}, metadata={},
                     cardResources={r['key']: r for r in old}, resourceRequests={})
        history_key = 'support-still/2040280100'
        def payload(resources, rid, version):
            return dict(entries=[dict(eventType='special_communications', eventId='101')],
                        resources=resources, assetVersion=version, metadata=[], compactResponse=True, inventoryReceiptId=rid)
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            with patch.multiple(SERVER, MONITOR_STATE=root/'state.json', ASSET_ROOT=root/'assets',
                                METADATA_ROOT=root/'metadata'), \
                    patch.object(SERVER, 'read_library_group_metadata', return_value={}), \
                    patch.object(SERVER, 'maybe_start_monitor_enrichment'):
                SERVER.write_monitor_state(state)
                one = SERVER.observe_game_updates(payload([old[0]], '1'*32, '454'))
                two = SERVER.observe_game_updates(payload([*old, new], '2'*32, '455'))
                three = SERVER.observe_game_updates(payload([old[1], new], '3'*32, '456'))
                replay = SERVER.observe_game_updates(payload([*old, new], '2'*32, '455'))
                self.assertEqual(one['newCardResourceKeys'], [])
                self.assertEqual(two['newCardResourceKeys'], [history_key])
                self.assertEqual(replay['newCardResourceKeys'], [history_key])
                self.assertEqual(three['newCardResourceKeys'], [])
                public = SERVER.monitor_public_state(SERVER.read_monitor_state())
                self.assertEqual(public['assetVersion'], '456', 'a late retry must not roll back the manifest')
                self.assertEqual(public['lastCardResourceDiscovery']['keys'], [history_key])
                self.assertNotIn('cardResourceReceiptCache', public)
