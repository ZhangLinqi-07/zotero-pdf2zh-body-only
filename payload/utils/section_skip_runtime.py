# SPDX-License-Identifier: AGPL-3.0-only
# Body-only modifications by ZhangLinqi-07, 2026-10-21. See NOTICE.md.
"""Per-process BabelDOC filtering for a locally generated, immutable section plan."""
from contextlib import contextmanager, nullcontext
from functools import wraps
from pathlib import Path
import argparse
import json
import os
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from utils.section_skip import should_skip_paragraph


@contextmanager
def body_paragraphs(document, plan, guard=None):
    saved = []
    removed = 0
    try:
        if guard is not None:
            guard.remember_document(document)
        for page in document.page:
            original = page.pdf_paragraph
            kept = [p for p in original if not should_skip_paragraph(page.page_number, p.box, plan)
                    and not (guard is not None and guard.remember(page, p))]
            removed += len(original) - len(kept)
            saved.append((page, original, {id(p) for p in original}))
            page.pdf_paragraph = kept
        print(f'[section-skip] Excluded {removed} terminal-section paragraphs from this model stage.', flush=True)
        yield
    finally:
        for page, original, identities in saved:
            # The translator may append overflow paragraphs. Preserve these as
            # well as original unmodified references for the PDF renderer.
            added = [p for p in page.pdf_paragraph if id(p) not in identities]
            page.pdf_paragraph = original + added


def install_filters(plan):
    from importlib.metadata import version
    if version('pdf2zh-next') != '2.9.0' or version('babeldoc') != '0.6.2':
        raise RuntimeError('Body-only requires pdf2zh-next 2.9.0 and BabelDOC 0.6.2; no model request has been sent.')
    install_graphics_copy_support()
    from utils.table_text import install_table_text_support
    install_table_text_support()
    from babeldoc.format.pdf.document_il.midend.automatic_term_extractor import AutomaticTermExtractor
    from babeldoc.format.pdf.document_il.midend.il_translator import ILTranslator
    from babeldoc.format.pdf.document_il.midend.il_translator_llm_only import ILTranslatorLLMOnly
    from utils.layout_preservation import LayoutGuard
    guard = LayoutGuard(plan) if plan.get('layout') else None
    if guard is not None:
        guard.install()

    def wrap(original, coverage=False):
        if getattr(original, '_zotero_section_filter', False):
            return original
        @wraps(original)
        def filtered(self, document, *args, **kwargs):
            with body_paragraphs(document, plan, guard):
                if coverage:
                    from utils.translation_coverage import verify_document
                    translator = getattr(self, 'il_translator', self)
                    finish = verify_document(translator, document, plan.get('coverageReport'))
                result = original(self, document, *args, **kwargs)
                if coverage:
                    finish()
                return result
        filtered._zotero_section_filter = True
        return filtered

    AutomaticTermExtractor.procress = wrap(AutomaticTermExtractor.procress)
    ILTranslator.translate = wrap(ILTranslator.translate, True)
    ILTranslatorLLMOnly.translate = wrap(ILTranslatorLLMOnly.translate, True)


def copy_graphics_instruction(instruction, memo):
    """Freeze lazy graphics as their exact string value, without copying history.

    BabelDOC may store thousands of persistent linked graphics-state nodes in
    one string-compatible instruction. Generic deepcopy follows every parent
    recursively. Materialization already walks that history iteratively and
    preserves clipping, transforms, colours, and suffix instructions.
    """
    value = instruction.materialize()
    memo[id(instruction)] = value
    return value


def install_graphics_copy_support():
    # Only this translation subprocess is patched. Older compatible engine
    # builds store plain strings and do not expose the lazy wrapper.
    try:
        from babeldoc.format.pdf.document_il.frontend.il_creater_active_support import LazyPassthroughInstruction
    except ImportError:
        return
    if '__deepcopy__' not in LazyPassthroughInstruction.__dict__:
        LazyPassthroughInstruction.__deepcopy__ = copy_graphics_instruction


def install_progress_reporting():
    if os.environ.get('KINBO_PROGRESS_EVENTS') != '1':
        return
    from pdf2zh_next import high_level

    def create_progress_handler(*args, **kwargs):
        def report(event):
            if event.get('type') in {'progress_start', 'progress_update', 'progress_end'}:
                fields = {key: event[key] for key in (
                    'overall_progress', 'stage', 'stage_current', 'stage_total')}
                print('[kinbo-progress] ' + json.dumps(fields, ensure_ascii=True), flush=True)
        return nullcontext(), report

    high_level.create_progress_handler = create_progress_handler


def isolate_model_settings(engine_args):
    """Let only this job select translators, including glossary extraction."""
    if '--config-file' not in engine_args:
        raise ValueError('缺少任务翻译配置，未调用模型')
    from pdf2zh_next.config import ConfigManager, TRANSLATION_ENGINE_METADATA
    task = Path(engine_args[engine_args.index('--config-file') + 1]).resolve()
    manager = ConfigManager()
    model_fields = set()
    for item in TRANSLATION_ENGINE_METADATA:
        for field in (item.cli_flag_name, item.cli_detail_field_name):
            if field:
                model_fields.update((field, 'term_' + field))

    # pdf2zh_next 2.9 merges CLI > environment > task file > global TOML.
    # Preserve non-model preferences from both lower and higher priority sources.
    read_file, parse_env = manager._read_toml_file, manager.parse_env_vars

    def preferences(config):
        return {key: value for key, value in config.items() if key not in model_fields}

    def read(path):
        values = read_file(path)
        if Path(path).resolve() == task:
            if not values or not manager.test_config(values):
                raise ValueError('任务翻译配置无效，已停止，未使用其他模型')
            if '--no-auto-extract-glossary' in engine_args:
                # The engine health-checks a separate translator even with
                # extraction disabled. Do not construct that unused client.
                return {key: value for key, value in values.items() if not key.startswith('term_')}
            return values
        return preferences(values) if path == manager._default_config_file_path else values

    # ConfigManager is a singleton in this short-lived engine subprocess.
    manager._read_toml_file = read
    manager.parse_env_vars = lambda: preferences(parse_env())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--plan', required=True)
    parser.add_argument('engine_args', nargs=argparse.REMAINDER)
    options = parser.parse_args()
    plan = json.loads(Path(options.plan).read_text(encoding='utf-8'))
    # Windows starts BabelDOC in a fresh Python process. Its __mp_main__ import
    # must install the same filter before invoking the native worker target.
    os.environ['ZOTERO_PDF2ZH_SECTION_PLAN'] = str(Path(options.plan).resolve())
    plan['coverageReport'] = str(Path(options.plan).with_suffix('.coverage.json'))
    from utils.section_skip import _write_json
    _write_json(Path(plan['coverageReport']), {'status': 'pending', 'runs': []})
    install_filters(plan)
    install_progress_reporting()
    engine_args = options.engine_args
    if engine_args and engine_args[0] == '--':
        engine_args = engine_args[1:]
    sys.argv = ['pdf2zh_next', *engine_args]
    isolate_model_settings(engine_args)
    from pdf2zh_next.main import cli
    try:
        cli()
    except SystemExit as result:
        if result.code not in (None, 0):
            raise
    from utils.translation_coverage import require_passed
    require_passed(plan['coverageReport'])
    from utils.layout_overflow import finish_layout_outputs
    finish_layout_outputs(plan, engine_args)


if __name__ == '__mp_main__' and os.environ.get('ZOTERO_PDF2ZH_SECTION_PLAN'):
    child_plan_path = Path(os.environ['ZOTERO_PDF2ZH_SECTION_PLAN'])
    child_plan = json.loads(child_plan_path.read_text(encoding='utf-8'))
    child_plan['coverageReport'] = str(child_plan_path.with_suffix('.coverage.json'))
    install_filters(child_plan)

if __name__ == '__main__':
    main()
