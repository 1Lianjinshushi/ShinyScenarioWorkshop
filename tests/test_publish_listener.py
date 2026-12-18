"""Offline release guard regression tests. No Git or network access."""
import base64
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch


path = Path(__file__).resolve().parents[1] / "tools/publish_listener.py"
spec = importlib.util.spec_from_file_location("release_listener", path)
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


def sources(v="0.9.12"):
    header = ("// ==UserScript==\n// @name Shiny Colors 剧情更新监听器\n"
              f"// @namespace shiny-scenario-workshop\n// @version {v}\n"
              f"// @updateURL {release.url('main', release.META)}\n"
              f"// @downloadURL {release.url('main', release.USER)}\n// ==/UserScript==\n")
    return {release.USER: (header + f"const SCRIPT_VERSION = '{v}';\n").encode(),
            release.META: header.encode()}


class ReleaseTests(unittest.TestCase):
    def test_rejects_version_metadata_and_endpoint_drift(self):
        for path, before, after in [
            (release.META, b"0.9.12", b"0.9.11"), (release.USER, b"'0.9.12'", b"'0.9.11'"),
            (release.USER, b"/main/", b"/other/"), (release.META, b"// @version", b"// @version 0.9.12\n// @version")
        ]:
            with self.subTest(path=path, before=before):
                pair = sources()
                pair[path] = pair[path].replace(before, after)
                with self.assertRaises(release.ReleaseError):
                    release.checked_version(pair)

    def test_public_check_must_compare_both_full_files(self):
        local = sources()
        for p in release.FILES:
            changed = {**local, p: local[p] + b"// unexpected\n"}
            with patch.object(release, "read_public", return_value=changed) as read:
                with self.assertRaises(release.ReleaseError):
                    release.verify_public(local)
                read.assert_called_once_with("main")

    def test_local_mode_never_contacts_server(self):
        with patch.object(release, "read_public") as read, patch.object(release, "gh") as gh:
            release.main(["--local"])
            read.assert_not_called()
            gh.assert_not_called()

    def test_default_is_read_only_and_published_commit_alone_is_not_success(self):
        for options, publish_expected in [([], False), (["--publish"], True)]:
            with patch.object(release, "publish") as publish, patch.object(
                release, "verify_public", side_effect=release.ReleaseError("public CDN is stale")
            ) as verify:
                with self.assertRaisesRegex(release.ReleaseError, "stale"):
                    release.main(options)
                self.assertEqual(publish.called, publish_expected)
                verify.assert_called_once()

    def test_unchanged_noop_same_version_edits_and_downgrades_refused(self):
        for remote, ok in [(sources(), True), (sources("0.9.13"), False),
                           ({**sources(), release.USER: sources()[release.USER] + b"// different\n"}, False)]:
            with patch.object(release, "read_public", return_value=remote), patch.object(
                release, "gh", return_value={"object": {"sha": "a" * 40}}
            ) as gh:
                if ok:
                    release.publish(sources(), "0.9.12")
                else:
                    with self.assertRaises(release.ReleaseError):
                        release.publish(sources(), "0.9.12")
                self.assertEqual(gh.call_count, 1)  # immutable HEAD read only

    def test_only_two_files_one_commit_expected_head_no_force(self):
        local = sources()
        head = "e" * 40
        for rejected in (False, True):
            response = ({"errors": [{"message": "HEAD changed"}]} if rejected else
                        {"data": {"createCommitOnBranch": {"commit": {"oid": "a" * 40}}}})
            with patch.object(release, "read_public", return_value=sources("0.9.10")) as read, patch.object(
                release, "gh", side_effect=[{"object": {"sha": head}}, response]
            ) as gh:
                if rejected:
                    with self.assertRaises(release.ReleaseError):
                        release.publish(local, "0.9.12")
                else:
                    release.publish(local, "0.9.12")
                read.assert_called_once_with(head)
                self.assertEqual(gh.call_count, 2)
                variables = gh.call_args.kwargs["payload"]["variables"]["input"]
                self.assertEqual(variables["expectedHeadOid"], head)
                self.assertEqual(variables["branch"]["branchName"], "main")
                changes = variables["fileChanges"]
                self.assertEqual(set(changes), {"additions"})
                self.assertEqual({i["path"]: base64.b64decode(i["contents"]) for i in changes["additions"]}, local)


if __name__ == "__main__":
    unittest.main()
