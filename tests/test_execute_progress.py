# SPDX-License-Identifier: AGPL-3.0-only
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'payload'))
from utils.section_skip_runtime import install_progress_reporting


class HeadlessProgressTests(unittest.TestCase):
    def setUp(self):
        self.tasks = Mock()
        spec = importlib.util.spec_from_file_location('kinbo_execute_test', ROOT / 'payload/utils/execute.py')
        self.execute = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {
            'utils.task_manager': SimpleNamespace(task_manager=self.tasks),
            'utils.deepseek_thinking': SimpleNamespace(prepare_deepseek_runtime_command=lambda cmd, env: cmd),
            'utils.environment_lifecycle': SimpleNamespace(managed_python_env=lambda env: env),
        }):
            spec.loader.exec_module(self.execute)

    def test_hidden_windows_uses_pipe_and_visible_console_keeps_native_ui(self):
        for size in (None, (80, 24)):
            with self.subTest(console=size), \
                 patch.object(self.execute.sys, 'platform', 'win32'), \
                 patch.object(self.execute, '_windows_visible_console_size', return_value=size), \
                 patch.object(self.execute, 'prepare_runtime_command', side_effect=lambda cmd: cmd), \
                 patch.object(self.execute, '_execute_with_pipe') as pipe, \
                 patch.object(self.execute, '_execute_with_inherit') as native, \
                 contextlib.redirect_stdout(io.StringIO()):
                self.execute.execute_with_progress(['synthetic-engine'], 'task', SimpleNamespace(enable_venv=False), None)
                if size is None:
                    self.assertEqual(pipe.call_args.args[1]['KINBO_PROGRESS_EVENTS'], '1')
                    native.assert_not_called()
                else:
                    native.assert_called_once()
                    pipe.assert_not_called()

    def test_real_child_stdout_and_stderr_update_progress_before_completion(self):
        event = {'overall_progress': 42.5, 'stage': 'Translate Paragraphs', 'stage_current': 3, 'stage_total': 7}
        payload = '[kinbo-progress] ' + json.dumps(event)
        script = f'import sys; print({payload!r}, file=sys.stderr, flush=True)'
        with contextlib.redirect_stdout(io.StringIO()):
            self.execute._execute_with_pipe([sys.executable, '-c', script], os.environ.copy(), 'task')
        self.tasks.update_task.assert_called_once_with('task', {
            'progress': 42, 'status': 'running', 'message': 'Translate Paragraphs 3/7'})

    def test_engine_failure_is_not_reported_as_success(self):
        with contextlib.redirect_stdout(io.StringIO()), self.assertRaises(subprocess.CalledProcessError):
            self.execute._execute_with_pipe([sys.executable, '-c', 'raise SystemExit(3)'], os.environ.copy(), 'task')
        self.tasks.update_task.assert_not_called()

    def test_progress_reserves_100_for_completed_output_and_ignores_invalid_records(self):
        self.execute._parse_progress('[kinbo-progress] ' + json.dumps({
            'overall_progress': 100, 'stage': 'Save PDF', 'stage_current': 1, 'stage_total': 1}), 'task')
        self.assertEqual(self.tasks.update_task.call_args.args[1]['progress'], 99)
        self.tasks.reset_mock()
        for payload in ('{', '{}', 'null', '{"overall_progress": 120}', '{"overall_progress": "50"}'):
            self.execute._parse_progress('[kinbo-progress] ' + payload, 'task')
        self.tasks.update_task.assert_not_called()

    def test_reporter_uses_actual_engine_events_without_document_content(self):
        high_level = SimpleNamespace(create_progress_handler=Mock())
        original = high_level.create_progress_handler
        with patch.dict(sys.modules, {'pdf2zh_next': SimpleNamespace(high_level=high_level)}):
            with patch.dict(os.environ, {'KINBO_PROGRESS_EVENTS': '0'}):
                install_progress_reporting()
                self.assertIs(high_level.create_progress_handler, original)
            with patch.dict(os.environ, {'KINBO_PROGRESS_EVENTS': '1'}):
                install_progress_reporting()
                context, report = high_level.create_progress_handler(None)
                output = io.StringIO()
                event = {'type': 'progress_update', 'overall_progress': 35.5,
                         'stage': 'Parse PDF', 'stage_current': 2, 'stage_total': 4,
                         'private_document': 'never emit this'}
                with context, contextlib.redirect_stdout(output):
                    report(event)
                    report({'type': 'finish'})
                payload = json.loads(output.getvalue().split('[kinbo-progress] ', 1)[1])
                self.assertEqual(payload['overall_progress'], 35.5)
                self.assertNotIn('private_document', payload)


if __name__ == '__main__':
    unittest.main()
