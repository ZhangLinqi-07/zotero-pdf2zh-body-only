# SPDX-License-Identifier: AGPL-3.0-only
"""Exercise the real Kinbo translation entry without starting a service."""
import importlib.util
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from flask import Flask
import toml

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'payload'))
from utils.api_confirmation import APIConfirmations
from utils.codex_provider import CodexProvider, configure
from utils.section_skip_runtime import isolate_model_settings


class Config:
    def __init__(self, data):
        self.engine = data['engine']
        self.service = data['next_service']
        self.llm_api = data.get('llm_api', {})
        self.disable_glossary = data.get('disableGlossary', False)

    def update_config_file(self, path):
        pass


class TranslationConfirmationTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        (self.root / 'config').mkdir()
        self.path = self.root / 'config/config.toml'
        self.path.write_text('[deepseek_detail]\ndeepseek_model="deepseek-flash"\n', encoding='utf-8')
        spec = importlib.util.spec_from_file_location('kinbo_server_test', ROOT / 'payload/server.py')
        server = importlib.util.module_from_spec(spec)
        stubs = {name: Mock() for name in ('pypdf', 'utils.venv', 'utils.config_migration', 'utils.cropper',
                                           'utils.auto_update', 'utils.task_manager', 'utils.execute',
                                           'utils.environment_lifecycle')}
        stubs.update({'utils.config': SimpleNamespace(Config=Config),
                      'utils.config_map': SimpleNamespace(pdf2zh_config_map={}, pdf2zh_next_service_aliases={},
                        pdf2zh_next_config_map={'deepseek': {'model': 'deepseek_model', 'apiKey': 'deepseek_api_key'}})})
        with patch.dict(sys.modules, stubs):
            spec.loader.exec_module(server)
        server.args = SimpleNamespace(port=8891, enable_winexe=False)
        self.args = server.args
        server.config_path = {'pdf2zh_next': str(self.path)}
        self.server = object.__new__(server.PDFTranslator)
        self.server.confirmations = APIConfirmations()
        self.codex = Mock()
        self.codex.status.return_value = {'authenticated': True}
        self.server.codex_provider = CodexProvider(self.root, self.codex)
        app = Flask(__name__)
        app.add_url_rule('/preview', 'preview', self.server.translation_preview, methods=['POST'])
        self.http = app.test_client()
        self.data = {'fileName': 'paper.pdf', 'operation': 'translate', 'engine': 'pdf2zh_next',
                     'next_service': 'deepseek'}

    def preview(self, **changes):
        result = self.http.post('/preview', json={**self.data, **changes})
        self.assertEqual(result.status_code, 200, result.json)
        return result.json

    def test_paid_translation_requires_confirmation_even_when_codex_logged_in(self):
        for operation in ('translate', 'compare', 'crop-compare'):
            plan = self.preview(operation=operation)
            self.assertIn('deepseek-flash', plan['message'])
            with self.assertRaisesRegex(ValueError, '确认'):
                self.server._translation_config(self.data, operation)
            approved = {**self.data, 'apiConfirmation': plan['confirmationId']}
            config = self.server._translation_config(approved, operation)
            self.assertEqual(config.service, 'deepseek')
            with self.assertRaisesRegex(ValueError, '失效'):
                self.server._translation_config(approved, operation)
        self.codex.answer.assert_not_called()

    def test_confirmation_does_not_follow_a_changed_model_file_or_operation(self):
        for changes, op in [({'llm_api': {'model': 'other'}}, 'translate'),
                            ({'fileName': 'other.pdf'}, 'translate'), ({}, 'compare')]:
            plan = self.preview()
            with self.assertRaisesRegex(ValueError, '确认'):
                self.server._translation_config({**self.data, **changes, 'apiConfirmation': plan['confirmationId']}, op)
        plan = self.preview()
        config = self.server._translation_config({**self.data, 'apiConfirmation': plan['confirmationId']}, 'translate')
        with self.server._job_config(config) as path:
            self.path.write_text('[deepseek_detail]\ndeepseek_model="other"\n', encoding='utf-8')
            self.assertIn('deepseek-flash', Path(path).read_text())
        self.assertFalse(Path(path).exists())
        with self.assertRaisesRegex(ValueError, '变化'), self.server._job_config(config):
            self.fail('The job must not launch')

    def test_confirmation_expires_and_is_bound_to_the_saved_account(self):
        with patch('utils.api_confirmation.time.monotonic', return_value=10):
            plan = self.preview()
        data = {**self.data, 'apiConfirmation': plan['confirmationId']}
        with patch('utils.api_confirmation.time.monotonic', return_value=311), self.assertRaisesRegex(ValueError, '失效'):
            self.server._translation_config(data, 'translate')
        data['apiConfirmation'] = self.preview()['confirmationId']
        self.path.write_text(toml.dumps({'deepseek_detail': {
            'deepseek_model': 'deepseek-flash', 'deepseek_api_key': 'changed-fixture'}}), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, '变化'):
            self.server._translation_config(data, 'translate')
        self.assertNotIn('changed-fixture', str(self.preview()))

    def test_unmanaged_engine_cannot_bypass_glossary_isolation(self):
        self.args.enable_winexe = True
        configure(self.root, {'translationBackend': 'codex'})
        with self.assertRaisesRegex(ValueError, 'winexe'):
            self.server._translation_config(self.data, 'translate')
        self.assertEqual(self.preview(operation='crop')['backend'], 'local')

    def test_local_and_free_operations_do_not_prompt_unless_a_paid_glossary_is_involved(self):
        self.assertEqual(self.preview(operation='crop')['backend'], 'local')
        self.assertEqual(self.preview(fileName='paper.dual.pdf', operation='compare')['backend'], 'local')
        self.assertEqual(self.preview(next_service='google')['backend'], 'free')
        self.path.write_text(toml.dumps({'term_deepseek': True, 'term_deepseek_detail': {
            'term_deepseek_model': 'deepseek-flash', 'term_deepseek_api_key': 'private-fixture'}}), encoding='utf-8')
        plan = self.preview(next_service='google')
        self.assertIn('术语提取', plan['message'])
        self.assertIn('deepseek-flash', plan['message'])
        self.assertNotIn('private-fixture', str(plan))
        self.assertEqual(self.preview(next_service='google', disableGlossary=True)['backend'], 'free')

    def test_codex_ignores_stale_api_and_never_falls_back(self):
        configure(self.root, {'translationBackend': 'codex', 'model': 'fixture-codex'})
        self.assertEqual(self.preview()['backend'], 'codex')
        data = {**self.data, 'expectedBackend': 'codex', 'llm_api': {'model': 'deepseek-flash', 'apiKey': 'old'}}
        config = self.server._translation_config(data, 'compare')
        self.assertEqual(config.llm_api['model'], 'fixture-codex')
        with self.server._job_config(config) as path:
            self.assertNotIn('deepseek', Path(path).read_text())
        self.assertFalse(Path(path).exists())
        self.codex.status.return_value = {'authenticated': False}
        with self.assertRaisesRegex(ValueError, '登录'):
            self.server._translation_config(data, 'compare')
        configure(self.root, {'translationBackend': 'api'})
        with self.assertRaisesRegex(ValueError, '确认'):
            self.server._translation_config(data, 'compare')
        self.codex.answer.assert_not_called()


class EngineSettingsTests(unittest.TestCase):
    def test_disabled_glossary_cannot_initialize_a_separate_paid_client(self):
        task = Path('job.toml')
        inherited = {'deepseek': True, 'term_deepseek': True, 'deepseek_detail': {},
                     'term_deepseek_detail': {'term_deepseek_model': 'deepseek-flash'}, 'pdf': {'ocr': True}}
        job = {'google': True, 'term_deepseek': True, 'term_deepseek_detail': {}}
        manager = SimpleNamespace(_default_config_file_path=Path('default.toml'), parse_env_vars=lambda: inherited,
                                  _read_toml_file=lambda path: job if path == task else inherited,
                                  test_config=lambda config: True)
        engine = SimpleNamespace(cli_flag_name='deepseek', cli_detail_field_name='deepseek_detail')
        module = SimpleNamespace(ConfigManager=lambda: manager, TRANSLATION_ENGINE_METADATA=[engine])
        with patch.dict(sys.modules, {'pdf2zh_next.config': module}):
            isolate_model_settings(['--config-file', str(task), '--no-auto-extract-glossary'])
        self.assertEqual(manager._read_toml_file(task), {'google': True})
        self.assertEqual(manager._read_toml_file(manager._default_config_file_path), {'pdf': {'ocr': True}})
        self.assertEqual(manager.parse_env_vars(), {'pdf': {'ocr': True}})
        self.assertTrue(job['term_deepseek'])
        manager.test_config = lambda config: False
        with self.assertRaisesRegex(ValueError, '无效'):
            manager._read_toml_file(task)
