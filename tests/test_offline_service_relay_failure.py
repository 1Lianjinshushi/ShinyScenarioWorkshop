import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

import offline_export_bridge as bridge


class RelayFailureTests(unittest.TestCase):
    def test_timed_out_poll_is_not_a_job_failure_and_post_is_never_replayed(self):
        for verb, route, expected in [('GET', '/jobs', '不代表导出已停止'), ('POST', '/start', '没有自动重复提交')]:
            with self.subTest(verb=verb), patch.dict('os.environ', {'SSV_NODE': 'node'}), patch.object(
                    bridge.subprocess, 'run', side_effect=subprocess.TimeoutExpired('node', 18)) as runner:
                result = bridge.relay(Path('.'), verb, route, {})
                self.assertIn(expected, result['error'])
                self.assertNotIn('jobs', result)
                runner.assert_called_once()

    def test_invalid_response_does_not_publish_arbitrary_stderr(self):
        with patch.dict('os.environ', {'SSV_NODE': 'node'}), patch.object(bridge.subprocess, 'run',
                return_value=subprocess.CompletedProcess([], 1, '', 'untrusted diagnostic details')):
            self.assertNotIn('untrusted', bridge.relay(Path('.'), 'GET', '/jobs')['error'])
