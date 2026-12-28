# SPDX-License-Identifier: AGPL-3.0-only
import base64
import io
import json
from pathlib import Path
import shutil
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from flask import Flask
import pymupdf
import toml

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'payload'))
from utils import shared_api, web_research, codex_reading
from utils.deep_reading import register_reading, ReadingManager, merge_continuation


class StructuredReadingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='structured-reading-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        codex_state = patch.object(codex_reading, 'public_profile', return_value={
            'id': 'codex', 'label': 'Codex', 'model': '默认模型', 'configured': False,
            'available': False, 'authenticated': False})
        codex_state.start()
        self.addCleanup(codex_state.stop)
        (self.root / 'config').mkdir()
        (self.root / 'prompts').mkdir()
        shutil.copy2(ROOT / 'payload/prompts/deep_reading_zh.txt', self.root / 'prompts/deep_reading_zh.txt')
        self.app = Flask(__name__)
        self.app.testing = True
        self.manager = register_reading(self.app, self.root)
        self.client = self.app.test_client()
        self.key = 'local-private-fixture-key'
        self.search_fixture = {'verified': True, 'provider': 'Fixture', 'model': 'local-search', 'protocol': 'responses',
                               'summary': 'Official publication metadata.', 'queries': ['Original paper'],
                               'sources': [{'url': 'https://publisher.example/paper', 'title': 'Official paper', 'snippet': 'Evidence.'}],
                               'searchedAt': '2026-10-21T00:00:00+00:00', 'usage': {'prompt_tokens': 3, 'completion_tokens': 2},
                               'usageComplete': True, 'searchCalls': 1, 'apiCalls': 1}
        search_patch = patch.object(web_research, 'research', return_value=self.search_fixture)
        self.search = search_patch.start()
        self.addCleanup(search_patch.stop)

    def configured(self, endpoint='http://127.0.0.1:19876/v1'):
        data = {'siliconflowfree': True, 'openaicompatible_detail': {
            'openai_compatible_api_key': self.key, 'openai_compatible_model': 'local-reading-model',
            'openai_compatible_base_url': endpoint}}
        (self.root / 'config/config.toml').write_text(toml.dumps(data), encoding='utf-8')

    def pdf(self, pages=2, dense=False):
        with pymupdf.open() as document:
            for index in range(pages):
                page = document.new_page()
                text = f'Source page {index + 1}. Evidence must retain its page. LAST_PAGE_{index + 1}.\n'
                text += ('Scientific claims require robustness audits and clear assumptions.\n' * (48 if dense else 4))
                page.insert_textbox((50, 70, 540, 760), text, fontsize=8)
                page.draw_rect((70, 770, 180, 790))
            return document.tobytes()

    def upload(self, **kwargs):
        response = self.client.post('/api/reading/documents', data={'file': (io.BytesIO(self.pdf(**kwargs)), 'paper.pdf')}, content_type='multipart/form-data')
        self.assertEqual(response.status_code, 200, response.data)
        return response.json['document']

    def wait_job(self, job_id):
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            result = self.client.get('/api/reading/jobs/' + job_id).json['job']
            if result['state'] != 'running':
                return result
            time.sleep(.02)
        self.fail('Reading job did not complete')

    def confirmed_job(self, document, **fields):
        data = {'documentId': document['id'], **fields}
        preview = self.client.post('/api/reading/preview', json=data)
        self.assertEqual(preview.status_code, 200, preview.json)
        return self.client.post('/api/reading/jobs', json={**data, 'apiConfirmation': preview.json['confirmationId']})

    def test_confirmation_covers_search_and_reading_is_one_time_and_bound_to_configuration(self):
        self.configured()
        data = {'documentId': self.upload()['id']}
        self.client.post('/api/reading/sync-translation-api', json={
            'service': 'deepseek', 'model': 'deepseek-flash', 'apiKey': 'private-search-fixture'})
        self.manager.configure({'searchProvider': 'deepseek'})
        with patch.object(shared_api, 'read_pdf', return_value=('完成。', {}, 'stop')) as reader:
            self.assertEqual(self.client.post('/api/reading/jobs', json=data).status_code, 400)
            preview = self.client.post('/api/reading/preview', json=data).json
            self.assertIn('DeepSeek 搜索工具', preview['message'])
            self.assertNotIn('deepseek-flash', preview['message'])
            self.assertIn('local-reading-model', preview['message'])
            self.assertNotIn('private-search-fixture', str(preview))
            self.assertNotIn(self.key, str(preview))
            self.manager.configure({'searchProvider': 'auto'})
            data['apiConfirmation'] = preview['confirmationId']
            self.assertEqual(self.client.post('/api/reading/jobs', json=data).status_code, 400)
            self.search.assert_not_called()
            reader.assert_not_called()
            self.assertFalse(self.manager.jobs)
            data['apiConfirmation'] = self.client.post('/api/reading/preview', json=data).json['confirmationId']
            job = self.client.post('/api/reading/jobs', json=data).json['job']
            self.wait_job(job['id'])
            self.assertEqual(self.client.post('/api/reading/jobs', json=data).status_code, 400)
            reader.assert_called_once()
            self.search.assert_called_once()

    def test_per_document_search_is_bound_to_consent_and_does_not_change_the_default(self):
        self.configured()
        self.client.post('/api/reading/sync-translation-api', json={
            'service': 'deepseek', 'model': 'deepseek-flash', 'apiKey': 'private-search-fixture'})
        document = self.upload()
        data = {'documentId': document['id'], 'provider': 'openaicompatible', 'searchProvider': 'deepseek'}
        with patch.object(shared_api, 'read_pdf', return_value=('完整正文。', {}, 'stop')) as reader:
            plan = self.client.post('/api/reading/preview', json=data).json
            self.assertIn('DeepSeek 搜索工具', plan['message'])
            self.assertIn('local-reading-model', plan['message'])
            changed = {**data, 'searchProvider': 'auto', 'apiConfirmation': plan['confirmationId']}
            self.assertEqual(self.client.post('/api/reading/jobs', json=changed).status_code, 400)
            for invalid in ('', 'invalid', 'codex', [], True):
                invalid_request = {**data, 'searchProvider': invalid}
                self.assertEqual(self.client.post('/api/reading/preview', json=invalid_request).status_code, 400)
            reader.assert_not_called()
            self.search.assert_not_called()
            accepted = self.confirmed_job(document, provider='openaicompatible', searchProvider='deepseek')
            completed = self.wait_job(accepted.json['job']['id'])
            self.assertEqual(completed['searchService'], 'DeepSeek 搜索工具')
            self.assertEqual(completed['state'], 'completed')
            self.assertTrue(completed['finishedAt'])
            self.assertEqual(self.search.call_args.args[0].provider, 'deepseek')
            self.assertEqual(self.manager.options()['searchProvider'], 'auto')
            reader.assert_called_once()

    def test_free_translation_cannot_start_reading_without_user_api(self):
        document = self.upload()
        with patch.object(shared_api, 'read_pdf') as call:
            response = self.client.post('/api/reading/jobs', json={'documentId': document['id']})
        self.assertEqual(response.status_code, 400)
        self.assertIn('自己的 API', response.json['message'])
        call.assert_not_called()

    def test_deepseek_all_pages_and_full_prompt_reading_queues_native_note(self):
        self.client.post('/api/reading/sync-translation-api', json={
            'service': 'deepseek', 'model': 'deepseek-flash', 'apiKey': self.key})
        document = self.manager.add_document(self.pdf(pages=3), 'paper.pdf', {
            'clientID': 'a' * 32, 'libraryID': 1, 'parentKey': 'ABCD1234', 'attachmentKey': 'PDFK1234'})
        with patch.object(shared_api, 'read_pdf', return_value=('完整图像笔记。', {}, 'stop')) as call:
            result = self.confirmed_job(document)
            job = self.wait_job(result.json['job']['id'])
        self.assertEqual(job['state'], 'completed')
        self.assertEqual(job['inputMode'], 'images')
        self.assertEqual(job['imagePages'], 3)
        self.assertEqual(len(call.call_args.kwargs['images']), 3)
        self.assertIn('论文基本信息', call.call_args.args[3])
        self.assertFalse(call.call_args.kwargs['search_tools'])
        self.assertIn('144 dpi', job['markdown'])
        self.assertNotIn('已提交完整原始 PDF', job['markdown'])
        self.assertEqual(len(self.manager.pending_notes('a' * 32)), 1)

    def test_image_oversize_fails_before_paid_search_or_read(self):
        self.client.post('/api/reading/sync-translation-api', json={
            'service': 'deepseek', 'model': 'deepseek-flash', 'apiKey': self.key})
        document = self.upload()
        with patch('utils.page_images.DEEPSEEK_BODY_LIMIT', 40), patch.object(shared_api, 'read_pdf') as call:
            result = self.confirmed_job(document)
            job = self.wait_job(result.json['job']['id'])
        self.assertEqual(job['state'], 'failed')
        self.assertEqual(job['apiCalls'], 0)
        self.assertEqual(job['searchApiCalls'], 0)
        self.search.assert_not_called()
        call.assert_not_called()

    def test_deepseek_explicit_pdf_gives_specific_safe_error(self):
        self.client.post('/api/reading/sync-translation-api', json={
            'service': 'deepseek', 'model': 'deepseek-flash', 'apiKey': self.key})
        self.manager.configure({'documentMode': 'pdf'})
        document = self.upload()
        response = self.client.post('/api/reading/jobs', json={'documentId': document['id']})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json['code'], 'READING_VALIDATION')
        self.assertIn('全部页面图像', response.json['message'])
        self.assertNotIn(self.key, response.get_data(as_text=True))

    def test_translation_api_is_reused_without_returning_the_key(self):
        self.configured()
        response = self.client.get('/api/reading/config')
        self.assertEqual(response.json['profiles'][0]['model'], 'local-reading-model')
        self.assertNotIn(self.key, response.get_data(as_text=True))
        self.assertNotIn(self.key, repr(shared_api.resolve(self.root / 'config')))
        document = self.upload()
        calls = []
        def answer(profile, pdf, filename, prompt, **options):
            calls.append((profile, pdf, prompt, options))
            return '## 方法\n\n公式为 $x_i^2$。\n\n$$E=mc^2$$\n\n研究边界见 PDF 第 2 页。', {'prompt_tokens': 50, 'completion_tokens': 20, 'total_tokens': 70}, 'stop'
        with patch.object(shared_api, 'read_pdf', side_effect=answer):
            response = self.confirmed_job(document)
            job = self.wait_job(response.json['job']['id'])
        self.assertEqual(job['state'], 'completed')
        self.assertEqual(calls[0][0].key, self.key)
        self.assertIn('论文基本信息', calls[0][2])
        self.assertIn('未核实', calls[0][2])
        self.assertEqual(job['usage']['total_tokens'], 70)
        self.assertEqual(job['apiCalls'], 1)
        self.assertNotIn(self.key, job['markdown'])
        self.assertIsNone(job['estimatedCny'])
        download = self.client.get('/api/reading/jobs/' + job['id'] + '/download')
        self.assertEqual(download.status_code, 200)
        self.assertIn(b'$x_i^2$', download.data)
        download.close()

    def test_shared_configuration_updates_translation_table_and_keeps_other_settings(self):
        self.configured('https://example.org/v1')
        response = self.client.post('/api/reading/config', json={'endpoint': 'https://example.org/v1', 'model': 'new-model', 'apiKey': ''})
        self.assertEqual(response.status_code, 200)
        data = toml.load(self.root / 'config/config.toml')
        self.assertEqual(data['openaicompatible_detail']['openai_compatible_api_key'], self.key)
        self.assertEqual(data['openaicompatible_detail']['openai_compatible_model'], 'new-model')
        self.assertEqual(data['openaicompatible_detail']['support_llm'], 'yes')
        self.assertTrue(data['siliconflowfree'])
        self.assertNotIn(self.key, response.get_data(as_text=True))

    def test_zotero_saved_api_can_sync_without_a_paid_translation_first(self):
        response = self.client.post('/api/reading/sync-translation-api', json={
            'service': 'openailiked', 'model': 'already-in-zotero', 'apiKey': self.key,
            'apiUrl': 'https://example.org/v1'})
        self.assertEqual(response.status_code, 200)
        self.assertNotIn(self.key, response.get_data(as_text=True))
        self.assertEqual(shared_api.resolve(self.root / 'config').model, 'already-in-zotero')

    def test_long_paper_is_sent_as_the_exact_original_pdf_in_one_request(self):
        self.configured()
        document = self.upload(pages=8, dense=True)
        original = self.manager.path(document['id'], '.pdf').read_bytes()
        seen = []
        def answer(profile, pdf, filename, prompt, **options):
            seen.append(pdf)
            self.assertNotIn('逐段证据', prompt)
            with pymupdf.open(stream=pdf, filetype='pdf') as actual:
                self.assertEqual(len(actual), 8)
                self.assertIn('LAST_PAGE_8', actual[-1].get_text())
            return '完整 PDF 阅读笔记。', {'prompt_tokens': 10, 'completion_tokens': 5}, 'stop'
        with patch.object(shared_api, 'read_pdf', side_effect=answer):
            result = self.confirmed_job(document)
            job = self.wait_job(result.json['job']['id'])
        self.assertEqual(seen, [original])
        self.assertEqual(job['apiCalls'], 1)
        self.assertEqual(job['inputMode'], 'pdf')
        self.assertNotIn('chunks', job)
        self.assertFalse(self.manager.path(document['id'], '.txt').exists())

    def test_scanned_pdf_needs_no_local_ocr_or_page_selection(self):
        self.configured()
        with pymupdf.open() as pdf:
            for _ in range(12):
                pdf.new_page().draw_rect((30, 30, 200, 200))
            original = pdf.tobytes()
        with patch.object(pymupdf.Page, 'get_text', side_effect=AssertionError('Local extraction must not run')):
            document = self.manager.add_document(original, 'scanned.pdf')
        with patch.object(shared_api, 'read_pdf', return_value=('扫描 PDF 阅读。', {}, 'stop')) as api:
            result = self.confirmed_job(document)
            job = self.wait_job(result.json['job']['id'])
        self.assertEqual(job['state'], 'completed')
        self.assertEqual(api.call_args.args[1], original)
        self.assertEqual(document['pages'], 12)

    def test_provider_output_limit_is_continued_until_finished_without_a_fixed_round_cap(self):
        self.configured()
        document = self.upload()
        outputs = [(f'正文段落 {index} 的独立证据。', {'prompt_tokens': 1, 'completion_tokens': 2}, 'length') for index in range(4)]
        outputs.append(('全部内容完成。', {'prompt_tokens': 1, 'completion_tokens': 2}, 'stop'))
        with patch.object(shared_api, 'read_pdf', side_effect=outputs) as api:
            result = self.confirmed_job(document)
            job = self.wait_job(result.json['job']['id'])
        self.assertEqual(api.call_count, 5)
        self.assertEqual(job['state'], 'completed')
        self.assertEqual(job['continuations'], 4)
        self.assertEqual(job['usage']['completion_tokens'], 10)
        for index in range(4):
            self.assertIn(f'正文段落 {index}', job['markdown'])
        self.assertIn('全部内容完成', job['markdown'])

    def test_own_pricing_and_recharge_ratio_are_used_without_inventing_a_rate(self):
        self.configured()
        self.manager.configure({'inputPrice': 1, 'outputPrice': 3, 'unitCny': 1})
        document = self.upload()
        with patch.object(shared_api, 'read_pdf', return_value=('报告完成。', {'prompt_tokens': 1000, 'completion_tokens': 2000, 'total_tokens': 3000}, 'stop')):
            result = self.confirmed_job(document)
            job = self.wait_job(result.json['job']['id'])
        self.assertAlmostEqual(job['estimatedReadingTokenCny'], .007)
        self.assertIsNone(job['estimatedCny'])
        self.assertIn('检索请求与搜索工具费用另计', job['markdown'])

    def test_every_reading_requires_actual_search_and_saves_clickable_sources(self):
        self.configured()
        document = self.upload()
        with patch.object(shared_api, 'read_pdf', return_value=('Complete report.', {}, 'stop')) as reader:
            started = self.confirmed_job(document)
            job = self.wait_job(started.json['job']['id'])
        self.search.assert_called_once()
        self.assertIn('https://publisher.example/paper', reader.call_args.args[3])
        self.assertIn('https://publisher.example/paper', job['markdown'])
        self.assertEqual(job['searchState'], 'verified')
        self.assertTrue(job['searchRequired'])
        self.assertEqual(job['searchApiCalls'], 1)
        self.assertEqual(job['totalApiCalls'], 2)

    def test_failed_search_stops_before_the_full_pdf_request(self):
        self.configured()
        document = self.upload()
        self.search.side_effect = ValueError('搜索工具没有返回可验证的网页来源')
        with patch.object(shared_api, 'read_pdf') as reader:
            started = self.confirmed_job(document)
            job = self.wait_job(started.json['job']['id'])
        reader.assert_not_called()
        self.assertEqual(job['state'], 'failed')
        self.assertEqual(job['searchState'], 'failed')
        self.assertEqual(job['apiCalls'], 0)
        self.assertNotIn('markdown', job)

    def test_stop_during_search_prevents_the_full_pdf_call(self):
        self.configured()
        document = self.upload()
        entered, release = threading.Event(), threading.Event()
        def search(*args, **kwargs):
            entered.set()
            release.wait(4)
            return self.search_fixture
        self.search.side_effect = search
        with patch.object(shared_api, 'read_pdf') as reader:
            started = self.confirmed_job(document).json['job']
            self.assertTrue(entered.wait(2))
            self.manager.request_cancel(started['id'])
            release.set()
            job = self.wait_job(started['id'])
        self.assertEqual(job['state'], 'cancelled')
        reader.assert_not_called()

    def test_search_can_reuse_another_existing_translation_profile(self):
        self.configured()
        config = toml.load(self.root / 'config/config.toml')
        config['deepseek_detail'] = {'deepseek_api_key': 'second-existing-private-key', 'deepseek_model': 'deepseek-flash'}
        (self.root / 'config/config.toml').write_text(toml.dumps(config), encoding='utf-8')
        self.manager.configure({'searchProvider': 'deepseek'})
        document = self.upload()
        with patch.object(shared_api, 'read_pdf', return_value=('Complete.', {}, 'stop')):
            started = self.confirmed_job(document)
            job = self.wait_job(started.json['job']['id'])
        self.assertEqual(job['state'], 'completed')
        self.assertEqual(self.search.call_args.args[0].provider, 'deepseek')
        self.assertNotIn('second-existing-private-key', self.client.get('/api/reading/config').get_data(as_text=True))

    def test_missing_usage_never_becomes_a_zero_fee_estimate(self):
        self.configured()
        self.manager.configure({'inputPrice': 1, 'outputPrice': 3, 'unitCny': 1})
        document = self.upload()
        with patch.object(shared_api, 'read_pdf', return_value=('报告完成。', {}, 'stop')):
            result = self.confirmed_job(document)
            job = self.wait_job(result.json['job']['id'])
        self.assertFalse(job['usageComplete'])
        self.assertIsNone(job['estimatedCny'])

    def test_changed_endpoint_cannot_reuse_another_services_credential(self):
        self.configured()
        previous = (self.root / 'config/config.toml').read_bytes()
        body = {'endpoint': 'https://other.example/v1', 'model': 'new-model'}
        denied = self.client.post('/api/reading/config', json=body)
        self.assertEqual(denied.status_code, 400)
        self.assertIn('新服务的密钥', denied.json['message'])
        self.assertEqual((self.root / 'config/config.toml').read_bytes(), previous)
        allowed = self.client.post('/api/reading/config', json={**body, 'apiKey': 'synthetic-replacement'})
        self.assertEqual(allowed.status_code, 200)
        self.assertNotIn('synthetic-replacement', str(allowed.json))
        self.assertEqual(shared_api.resolve(self.root / 'config').endpoint, body['endpoint'])

    def test_shared_endpoint_accepts_full_chat_url_without_breaking_translation(self):
        self.configured('https://example.org/v1')
        response = self.client.post('/api/reading/config', json={'endpoint': 'https://example.org/v1/chat/completions', 'model': 'new-model'})
        self.assertEqual(response.status_code, 200)
        profile = shared_api.resolve(self.root / 'config')
        self.assertEqual(profile.endpoint, 'https://example.org/v1')

    def test_cross_site_mutations_and_path_traversal_are_rejected(self):
        response = self.client.post('/api/reading/config', json={}, headers={'Origin': 'https://attacker.invalid'})
        self.assertEqual(response.status_code, 403)
        response = self.client.post('/api/reading/documents', json={'existingFile': '../secret.pdf'})
        self.assertEqual(response.status_code, 400)
        response = self.client.get('/api/reading/documents/not-an-id')
        self.assertEqual(response.status_code, 400)

    def test_backend_restart_marks_unfinished_jobs_as_interrupted(self):
        job_id = 'f' * 32
        self.manager.path(job_id, '.job.json').write_text(json.dumps({'id': job_id, 'state': 'running'}))
        self.assertEqual(self.manager.snapshot(job_id)['state'], 'interrupted')

    def bound_document(self):
        target = {'clientID': 'a' * 32, 'libraryID': 1, 'parentKey': 'ABCD1234',
                  'attachmentKey': 'PDFK1234', 'title': 'Original parent paper'}
        result = self.client.post('/api/reading/documents', json={
            'fileName': 'paper.pdf', 'fileContent': base64.b64encode(self.pdf()).decode(), 'zoteroTarget': target})
        self.assertEqual(result.status_code, 200)
        return result.json['document'], target

    def test_completed_reading_queues_the_original_parent_and_survives_restart(self):
        self.configured()
        document, target = self.bound_document()
        with patch.object(shared_api, 'read_pdf', return_value=('## Evidence\n\n$x_i$ and $$E=mc^2$$', {}, 'stop')):
            result = self.confirmed_job(document, zoteroTarget={'parentKey': 'WRONGKEY'})
            job = self.wait_job(result.json['job']['id'])
        self.assertEqual(job['zoteroTarget'], target)
        self.assertEqual(job['noteState'], 'pending')
        self.assertEqual(self.manager.pending_notes('b' * 32), [])
        restarted = ReadingManager(self.root)
        self.assertEqual(restarted.pending_notes(target['clientID'])[0]['id'], job['id'])
        saved = restarted.acknowledge_note(job['id'], {'clientID': target['clientID'], 'state': 'saved', 'noteKey': 'NOTE1234'})
        self.assertEqual(saved['noteState'], 'saved')
        self.assertEqual(restarted.pending_notes(target['clientID']), [])
        self.assertEqual(restarted.acknowledge_note(job['id'], {'clientID': target['clientID'], 'state': 'saved', 'noteKey': 'NOTE1234'})['noteKey'], 'NOTE1234')
        with self.assertRaises(ValueError):
            restarted.acknowledge_note(job['id'], {'clientID': target['clientID'], 'state': 'saved', 'noteKey': 'OTHER123'})

    def test_note_ack_rejects_other_clients_and_retries_without_more_model_calls(self):
        self.configured()
        document, target = self.bound_document()
        with patch.object(shared_api, 'read_pdf', return_value=('A complete report', {}, 'stop')) as model:
            result = self.confirmed_job(document)
            job = self.wait_job(result.json['job']['id'])
            route = '/api/reading/jobs/' + job['id'] + '/zotero-note'
            self.assertEqual(self.client.post(route, json={'clientID': 'b' * 32, 'state': 'saved', 'noteKey': 'NOTE1234'}).status_code, 400)
            failed = self.client.post(route, json={'clientID': target['clientID'], 'state': 'error'})
            self.assertEqual(failed.json['job']['noteState'], 'error')
            self.assertEqual(len(self.client.get('/api/reading/zotero/pending?clientID=' + target['clientID']).json['jobs']), 1)
            self.assertEqual(self.client.post(route, json={'clientID': target['clientID'], 'state': 'saved', 'noteKey': 'NOTE1234'}).status_code, 200)
        self.assertEqual(model.call_count, 1)

    def test_invalid_zotero_target_is_rejected_before_document_creation(self):
        for target in ({}, {'clientID': 'a' * 32, 'libraryID': True, 'parentKey': 'ABCD1234', 'attachmentKey': 'PDFK1234'}):
            response = self.client.post('/api/reading/documents', json={'fileName': 'paper.pdf', 'fileContent': base64.b64encode(self.pdf()).decode(), 'zoteroTarget': target})
            self.assertEqual(response.status_code, 400)
        self.assertEqual(list(self.manager.folder.glob('*.pdf')), [])

    def test_unbound_web_upload_does_not_guess_a_zotero_parent(self):
        self.configured()
        document = self.upload()
        with patch.object(shared_api, 'read_pdf', return_value=('A complete report', {}, 'stop')):
            result = self.confirmed_job(document)
            job = self.wait_job(result.json['job']['id'])
        self.assertNotIn('noteState', job)
        self.assertEqual(self.manager.pending_notes('a' * 32), [])

    def test_double_click_reuses_running_reading_without_a_second_api_call(self):
        self.configured()
        first, target = self.bound_document()
        second = self.manager.add_document(self.manager.path(first['id'], '.pdf').read_bytes(), 'same-paper.pdf', target)
        entered, release = threading.Event(), threading.Event()
        def model(*args, **kwargs):
            entered.set()
            release.wait(4)
            return 'Completed report', {}, 'stop'
        with patch.object(shared_api, 'read_pdf', side_effect=model) as call:
            initial = self.confirmed_job(first).json['job']
            self.assertTrue(entered.wait(2))
            try:
                repeat = self.confirmed_job(second).json['job']
                self.assertEqual(initial['id'], repeat['id'])
            finally:
                release.set()
                self.wait_job(initial['id'])
                if 'repeat' in locals():
                    self.wait_job(repeat['id'])
        self.assertEqual(call.call_count, 1)


    def test_old_token_and_chunk_settings_do_not_limit_the_new_pdf_request(self):
        self.configured()
        (self.root / 'config/reading.json').write_text(json.dumps({'maxOutputTokens': 1024, 'contextChars': 8000}), encoding='utf-8')
        options = self.client.get('/api/reading/config').json['options']
        self.assertNotIn('maxOutputTokens', options)
        self.assertNotIn('contextChars', options)
        self.assertEqual(options['requestTimeout'], 0)
        document = self.upload()
        with patch.object(shared_api, 'read_pdf', return_value=('Complete.', {}, 'stop')) as api:
            response = self.confirmed_job(document)
            self.wait_job(response.json['job']['id'])
        self.assertEqual(api.call_args.kwargs['timeout'], None)
        self.assertNotIn('max_tokens', api.call_args.kwargs)

    def test_continuation_failure_keeps_existing_output_and_queues_a_partial_child_note(self):
        self.configured()
        document, target = self.bound_document()
        with patch.object(shared_api, 'read_pdf', side_effect=[('已经生成的方法和公式。', {}, 'length'), ValueError('网络等待失败')]):
            response = self.confirmed_job(document)
            job = self.wait_job(response.json['job']['id'])
        self.assertEqual(job['state'], 'partial')
        self.assertEqual(job['noteState'], 'pending')
        self.assertIn('已经生成的方法和公式', job['markdown'])
        self.assertIn('本稿尚未完成', job['markdown'])
        self.assertFalse(job['usageComplete'])
        self.assertIsNone(job['estimatedCny'])
        self.assertEqual(self.manager.pending_notes(target['clientID'])[0]['id'], job['id'])

    def test_repeated_continuation_stops_instead_of_creating_an_infinite_paid_loop(self):
        self.configured()
        document = self.upload()
        with patch.object(shared_api, 'read_pdf', return_value=('完全重复的内容。', {}, 'length')) as api:
            response = self.confirmed_job(document)
            job = self.wait_job(response.json['job']['id'])
        self.assertEqual(api.call_count, 2)
        self.assertEqual(job['state'], 'partial')
        self.assertIn('重复', job['message'])

    def test_user_can_stop_future_continuations_without_losing_current_output(self):
        self.configured()
        document, target = self.bound_document()
        entered, release = threading.Event(), threading.Event()
        def waiting(*args, **kwargs):
            entered.set()
            release.wait(4)
            return '这部分证据已经生成。', {}, 'length'
        with patch.object(shared_api, 'read_pdf', side_effect=waiting) as api:
            response = self.confirmed_job(document)
            job_id = response.json['job']['id']
            try:
                self.assertTrue(entered.wait(2))
                denied = self.client.post('/api/reading/jobs/' + job_id + '/cancel', json={'clientID': 'b' * 32})
                self.assertEqual(denied.status_code, 400)
                cancelled = self.client.post('/api/reading/jobs/' + job_id + '/cancel', json={'clientID': target['clientID']})
                self.assertTrue(cancelled.json['job']['cancelRequested'])
            finally:
                release.set()
                job = self.wait_job(job_id)
        self.assertEqual(api.call_count, 1)
        self.assertEqual(job['state'], 'partial')
        self.assertIn('这部分证据', job['markdown'])

    def test_continuation_preserves_cut_latex_and_removes_boundary_overlap(self):
        self.assertEqual(merge_continuation('Result $$E=', 'mc^2$$'), 'Result $$E=mc^2$$')
        shared = 'Boundary evidence must appear only once.'
        self.assertEqual(merge_continuation('Prior. ' + shared, shared + ' Next.'), 'Prior. ' + shared + ' Next.')

    def test_restart_keeps_checkpoint_output_and_queues_it_as_an_unfinished_note(self):
        document, target = self.bound_document()
        job_id = 'e' * 32
        self.manager.path(job_id, '.job.json').write_text(json.dumps({
            'id': job_id, 'documentId': document['id'], 'state': 'running',
            'markdown': '已完成的正文与公式。', 'zoteroTarget': target, 'noteState': 'waiting'}), encoding='utf-8')
        recovered = ReadingManager(self.root)
        job = recovered.snapshot(job_id)
        self.assertEqual(job['state'], 'partial')
        self.assertEqual(job['noteState'], 'pending')
        self.assertIn('已完成的正文与公式', job['markdown'])
        self.assertIn('本稿尚未完成', job['markdown'])
        self.assertEqual(len(recovered.pending_notes(target['clientID'])), 1)

    def test_empty_output_at_provider_limit_is_continued_instead_of_discarded(self):
        self.configured()
        document = self.upload()
        with patch.object(shared_api, 'read_pdf', side_effect=[('', {}, 'length'), ('最终完整笔记。', {}, 'stop')]) as api:
            response = self.confirmed_job(document)
            job = self.wait_job(response.json['job']['id'])
        self.assertEqual(api.call_count, 2)
        self.assertEqual(job['state'], 'completed')
        self.assertIn('最终完整笔记', job['markdown'])

    def test_interleaved_empty_limit_responses_do_not_impose_a_lifetime_continuation_cap(self):
        self.configured()
        document = self.upload()
        responses = [('', {}, 'length'), ('正文第一部分。', {}, 'length'),
                     ('', {}, 'length'), ('正文第二部分与总结。', {}, 'stop')]
        with patch.object(shared_api, 'read_pdf', side_effect=responses) as api:
            started = self.confirmed_job(document)
            job = self.wait_job(started.json['job']['id'])
        self.assertEqual(api.call_count, 4)
        self.assertEqual(job['state'], 'completed')
        self.assertIn('第一部分', job['markdown'])
        self.assertIn('第二部分', job['markdown'])


if __name__ == '__main__':
    unittest.main()
