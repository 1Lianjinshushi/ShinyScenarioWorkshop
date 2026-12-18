"""Durable per-file discovery; no game requests, real cache or running workshop."""
from contextlib import ExitStack
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from test_userscript_delivery import SERVER


def resource(card_id, *, still=True, movie=False):
    is_p = card_id.startswith("1")
    folder = "idols" if is_p else "support_idols"
    row = dict(cardType="Produce" if is_p else "Support", cardId=card_id,
               implementationSource="official-game-asset-map",
               staticCardStatus="missing", dynamicCardStatus="missing" if is_p else "not-applicable")
    if still:
        row.update(staticCardStatus="listed", staticCardPath=f"images/content/{folder}/card/{card_id}.jpg")
    if movie:
        row.update(dynamicCardStatus="listed", dynamicCardPath=f"movies/idols/card/{card_id}.mp4")
    return row


class CardArtReceiptTests(unittest.TestCase):
    def setUp(self):
        ctx = ExitStack()
        self.addCleanup(ctx.close)
        root = Path(ctx.enter_context(tempfile.TemporaryDirectory()))
        for key, path in {"MONITOR_STATE":"monitor/state.json", "ASSET_ROOT":"assets", "METADATA_ROOT":"metadata",
                          "SCENARIO_METADATA_CACHE":"metadata/titles.json", "LIBRARY_GROUP_METADATA_CACHE":"metadata/groups.json",
                          "CARD_IDENTITY_CACHE":"metadata/identities.json"}.items():
            ctx.enter_context(patch.object(SERVER, key, root / path))
        ctx.enter_context(patch.object(SERVER, "maybe_start_monitor_enrichment"))
        self.p = "1040030150"
        self.s = "2040280100"
        self.still = "support-still/" + self.s
        self.movie = "produce-movie/" + self.p

    def submit(self, rows, seq, **opts):
        payload = dict(entries=[], resources=rows, metadata=[], compactResponse=True, inventoryReceiptId=f"{seq:032x}")
        return SERVER.observe_game_updates({**payload, **opts})

    def test_quiet_baseline_late_movie_and_idempotent_receipts(self):
        baseline = [resource(self.p)]
        delta = [resource(self.p, movie=True), resource(self.s)]
        self.assertEqual(self.submit(baseline, 1)["newCardResourceKeys"], [])
        reply = self.submit(delta, 2)
        self.assertEqual(reply["newCardResourceKeys"], [self.movie, self.still])
        self.assertEqual(reply["inventoryReceiptId"], f"{2:032x}")
        latest = SERVER.monitor_public_state(SERVER.read_monitor_state())["lastCardResourceDiscovery"]
        self.assertEqual(latest["keys"], [self.movie, self.still])
        self.assertTrue(latest["observedAt"])
        self.assertEqual(self.submit(baseline, 3)["newCardResourceKeys"], [])
        self.assertEqual(self.submit(delta[::-1], 4)["newCardResourceKeys"], [])
        self.assertEqual(self.submit(delta[::-1], 2)["newCardResourceKeys"], reply["newCardResourceKeys"])
        self.assertEqual(SERVER.monitor_public_state(SERVER.read_monitor_state())["lastCardResourceDiscovery"], latest)
        with self.assertRaisesRegex(ValueError, "different resource inventory"):
            self.submit(baseline, 2)
        public = SERVER.monitor_public_state(SERVER.read_monitor_state())
        self.assertNotIn("cardResourceReceiptCache", public)
        self.assertNotIn("cardResourceHistoryKeys", public)
        next_key = "support-still/2040280110"
        self.assertEqual(self.submit([resource("2040280110")], 5)["newCardResourceKeys"], [next_key])
        self.submit(delta, 2)
        self.assertEqual(SERVER.monitor_public_state(SERVER.read_monitor_state())["lastCardResourceDiscovery"]["keys"], [next_key])

    def test_migration_distinguishes_expected_from_seen_and_saved(self):
        state = SERVER.empty_monitor_state()
        state["initialized"] = True
        p = resource(self.p)
        p.update(lastSeenAt="2026-10-30", staticCardStatus="available", dynamicCardPath=f"movies/idols/card/{self.p}.mp4",
                 dynamicCardStatus="available", dynamicCardSource="local-import")
        s = resource(self.s)
        s.update(implementationSource="known-card-id-probe", staticCardStatus="pending", lastSeenAt="2026-10-30")
        state["cardResources"].update({f"Produce/{self.p}":p, f"Support/{self.s}":s})
        SERVER.write_monitor_state(state)
        self.assertEqual(self.submit([resource(self.p), resource(self.s)], 7)["newCardResourceKeys"], [self.still])
        self.assertEqual(self.submit([resource(self.p, movie=True)], 8)["newCardResourceKeys"], [self.movie])
        stored = SERVER.read_monitor_state()
        self.assertNotEqual(stored["cardResources"][f"Support/{self.s}"].get("staticCardVerification"), "verified")

    def test_metadata_and_empty_inventory_cannot_establish_or_consume_baseline(self):
        self.submit([resource(self.p)], 10, metadataOnly=True)
        self.submit([], 11)
        self.assertFalse(SERVER.read_monitor_state()["initialized"])
        self.assertFalse(SERVER.read_monitor_state()["cardResources"])
        self.assertEqual(self.submit([resource(self.s)], 12)["newCardResourceKeys"], [])
        false_candidate = resource(self.p, movie=True)
        false_candidate["dynamicCardPath"] = "movies/idols/card/1040150140.mp4"
        self.assertEqual(self.submit([false_candidate], 13)["newCardResourceKeys"], ["produce-still/" + self.p])
        self.assertEqual(self.submit([resource(self.p, movie=True)], 14)["newCardResourceKeys"], [self.movie])

    def test_bounded_replay_expiry_retains_historical_baseline(self):
        self.submit([resource(self.p)], 1)
        self.assertEqual(self.submit([resource(self.s)], 2)["newCardResourceKeys"], [self.still])
        for seq in range(3, 20):
            self.submit([resource(self.p)], seq)
        self.assertLessEqual(len(SERVER.read_monitor_state()["cardResourceReceiptCache"]), 16)
        self.assertEqual(self.submit([resource(self.s)], 2)["newCardResourceKeys"], [])

    def test_ack_replay_does_not_undo_intervening_scan_or_trigger_work(self):
        rows = lambda n: [dict(eventType="produce_events", eventId=f"30280100{n}", cardType="Support")]
        self.submit([resource(self.p)], 1, entries=rows(1), assetVersion="100")
        result = self.submit([resource(self.p), resource(self.s)], 2, entries=rows(2), assetVersion="101")
        self.submit([resource(self.p, movie=True)], 3, entries=rows(3), assetVersion="102")
        before = SERVER.MONITOR_STATE.read_bytes()
        with patch.object(SERVER, "write_monitor_state") as write, patch.object(SERVER, "maybe_start_monitor_enrichment") as enrich:
            replay = self.submit([resource(self.p), resource(self.s)], 2, entries=rows(2), assetVersion="101")
            self.assertEqual(replay["newKeys"], result["newKeys"])
            self.assertEqual(replay["newCardResourceKeys"], result["newCardResourceKeys"])
            write.assert_not_called()
            enrich.assert_not_called()
        self.assertEqual(before, SERVER.MONITOR_STATE.read_bytes())
        self.assertEqual(SERVER.read_monitor_state()["assetVersion"], "102")

    def test_failed_metadata_commit_can_be_retried_without_losing_delta(self):
        self.submit([resource(self.p)], 1)
        params = dict(metadata=[dict(eventType="produce_events", eventId="302801001")])
        with patch.object(SERVER, "save_observed_official_titles", side_effect=OSError("fixture failure")):
            with self.assertRaisesRegex(OSError, "fixture failure"):
                self.submit([resource(self.s)], 2, **params)
        self.assertEqual(self.submit([resource(self.s)], 2, **params)["newCardResourceKeys"], [self.still])

    def test_newly_listed_preknown_card_gets_a_slot_before_older_backlog(self):
        state = SERVER.empty_monitor_state()
        keys = []
        for n in range(24):
            r = resource(f"2040281{n:02d}0")
            key = "Support/" + r["cardId"]
            state["cardResources"][key] = {**r, "firstSeenAt":"2026-11-20"}
            keys.append(key)
        new_key = "Support/" + self.s
        state["cardResources"][new_key] = {**resource(self.s), "firstSeenAt":"2026-10-10"}
        count = SERVER.enqueue_recent_monitor_stills(state, keys, SERVER.utc_now(), listed_now={new_key})
        self.assertEqual(count, 20)
        self.assertEqual(next(iter(state["resourceRequests"])), self.still)
