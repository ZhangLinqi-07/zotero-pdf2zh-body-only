# SPDX-License-Identifier: AGPL-3.0-only
import json
from pathlib import Path
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from flask import Flask

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'payload'))
from utils.dashboard import register_dashboard
from utils.deep_reading import register_reading


class DashboardTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='kinbo-dashboard-')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.app = Flask(__name__)
        self.app.testing = True
        self.chat = SimpleNamespace(folder=self.root, sessions={}, lock=threading.RLock())
        self.dashboard = register_dashboard(self.app, self.chat)
        self.reader = register_reading(self.app, self.root)
        self.client = self.app.test_client()
        self.route = '/api/dashboard/client'
        self.header = {'X-Kinbo-Client': 'zotero'}
        self.payload = {'version': '4.1.7.19pre2', 'engine': 'pdf2zh_next', 'service': 'deepseek',
                        'model': 'deepseek-flash', 'chatMode': 'codex', 'chatModel': 'gpt-6'}

    def test_client_is_ephemeral_metadata_only_and_expires(self):
        with patch('utils.dashboard.time.monotonic', return_value=123.0) as clock:
            self.assertIsNone(self.client.get('/api/dashboard').json['client'])
            data = {**self.payload, 'apiKey': 'synthetic-secret', 'endpoint': 'https://example.test',
                    'title': 'private', 'readingModel': 'sk-fake', 'readingService': 'https://example.test'}
            self.assertEqual(self.client.post(self.route, headers=self.header, json=data).status_code, 200)
            response = self.client.get('/api/dashboard')
            self.assertEqual(response.json['client'], self.payload)
            self.assertEqual(response.headers.get('Cache-Control'), 'no-store')
            self.assertFalse((self.root / 'config').exists())
            self.assertFalse(self.reader.confirmations.pending)
            clock.return_value = 167.99
            self.assertEqual(self.client.get('/api/dashboard').json['client'], self.payload)
            clock.return_value = 168.0
            self.assertIsNone(self.client.get('/api/dashboard').json['client'])

    def test_no_cross_origin_or_remote_presence_and_rejects_bad_payloads(self):
        for kwargs in ({'base_url': 'http://other.invalid'}, {'environ_overrides': {'REMOTE_ADDR': '192.0.2.1'}},
                       {'headers': {'Origin': 'https://other.invalid'}}):
            self.assertEqual(self.client.get('/api/dashboard', **kwargs).status_code, 403)
        self.assertEqual(self.client.post(self.route, json=self.payload).status_code, 403)
        for origin in ['http://localhost', 'null', 'https://other.invalid']:
            response = self.client.post(self.route, headers={**self.header, 'Origin': origin}, json=self.payload)
            self.assertEqual(response.status_code, 403)
        for value in [[], {}, {'version': 42}, {'version': '1.2.3/other'}, {**self.payload, 'text': 'x'*2300}]:
            self.assertEqual(self.client.post(self.route, headers=self.header, json=value).status_code, 400)
        self.assertIsNone(self.dashboard.client)

    def test_history_omits_text_and_never_treats_a_previous_process_as_running(self):
        sid = 'a'*32
        session = {'id': sid, 'title': 'Example', 'pages': ['private text'], 'busy': True,
                   'messages': [{'role': 'user', 'content': 'private question'},
                                {'role': 'assistant', 'content': 'private answer', 'reasoning': 'private reasoning',
                                 'incomplete': True, 'mode': 'codex', 'provider': 'Codex', 'model': 'synthetic',
                                 'sources': [{'url': 'https://private.example'}], 'searchPerformed': True,
                                 'usage': {'completion_tokens': 33, 'debug': 'private diagnostics'},
                                 'createdAt': '2026-11-01T12:00:00+00:00'}]}
        file = self.root / (sid + '.json')
        file.write_text(json.dumps(session), encoding='utf-8')
        old = file.read_bytes()
        (self.root / (('b'*32) + '.json')).write_text('invalid', encoding='utf-8')
        response = self.client.get('/api/dashboard')
        self.assertNotIn('private', response.get_data(as_text=True))
        row, = response.json['chats']
        self.assertEqual(row['state'], 'partial')
        self.assertEqual(row['sources'], 1)
        self.assertEqual(row['usage'], {'completion_tokens': 33})
        self.assertFalse(row['usageComplete'])
        self.assertEqual(file.read_bytes(), old)
        self.assertFalse(self.chat.sessions)
        self.chat.sessions[sid] = session
        self.assertEqual(self.client.get('/api/dashboard').json['chats'][0]['state'], 'running')
        session.update(busy=False)
        session['messages'][-1].update(incomplete=False, finishedAt='2026-11-01T12:00:30+00:00',
                                       usage={'prompt_tokens': 10, 'completion_tokens': 33}, usageComplete=False)
        row, = self.client.get('/api/dashboard').json['chats']
        self.assertEqual(row['state'], 'completed')
        self.assertFalse(row['usageComplete'])
        self.assertTrue(row['finished'])
        self.assertNotIn('private', repr(self.dashboard.cache))

    def test_only_recent_turns_are_returned(self):
        sid = 'f'*32
        session = {'id': sid, 'title': 'Example', 'busy': False,
                   'messages': [{'role': 'assistant', 'createdAt': f'2026-11-01T12:00:{i:02d}Z'}
                                for i in range(60)]}
        (self.root / (sid+'.json')).write_text(json.dumps(session), encoding='utf8')
        rows = self.client.get('/api/dashboard').json['chats']
        self.assertEqual(len(rows), 50)
        self.assertTrue(rows[0]['key'].endswith('-59'))
        self.assertTrue(rows[-1]['key'].endswith('-10'))
        self.assertEqual(rows[0]['model'], '')

    def test_reading_summary_never_includes_report_or_research_text(self):
        key = '4'*32
        self.reader.jobs[key] = {'id': key, 'filename': 'demo.pdf', 'state': 'completed',
                                 'model': 'test', 'backend': 'codex', 'markdown': 'private note',
                                 'zoteroTarget': {'clientID': 'private user'}, 'documentSha256': 'private hash',
                                 'webResearch': {'queries': ['private search'], 'summary': 'private findings',
                                                 'protocol': 'codex', 'sources': [{'url': 'https://private.test'}]}}
        self.reader.update(key)
        summary = self.client.get('/api/reading/jobs?summary=1')
        self.assertNotIn('private', summary.get_data(as_text=True))
        self.assertEqual(summary.json['jobs'][0]['webResearch']['sourceCount'], 1)
        self.assertEqual(summary.json['jobs'][0]['backend'], 'codex')
        self.assertIn('private note', self.client.get('/api/reading/jobs/'+key).json['job']['markdown'])
        self.assertIn('sources', self.client.get('/api/reading/jobs').json['jobs'][0]['webResearch'])


if __name__ == '__main__':
    unittest.main()
