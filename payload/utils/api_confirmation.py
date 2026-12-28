# SPDX-License-Identifier: AGPL-3.0-only
"""One local user confirmation per paid task, before any model or search call."""
import hashlib
import json
from pathlib import Path
import re
import secrets
import threading
import time

import toml

from utils.shared_api import PROVIDERS


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def display_name(name):
    text = re.sub(r'(?i)sk-[\w-]+', '***', str(name or '默认模型'))
    return ' '.join(text.split())[:200]


def profile_line(action, profile):
    return f'{action} · {profile.label} · {display_name(profile.model)}'


def profile_identity(profile):
    return profile.provider, profile.model, profile.endpoint, profile.key


def service_name(service):
    return PROVIDERS[service][0] if service in PROVIDERS else display_name(service)


def translation_route(config, path, service, mapping):
    """Resolve the requested engine and any separately configured glossary API."""
    stored = {}
    terms = {}
    if Path(path).is_file():
        if config.engine == 'pdf2zh_next':
            data = toml.load(path)
            stored = data.get(service + '_detail', {})
            if not config.disable_glossary:
                terms = {key[5:]: data.get(key + '_detail', {}) for key, enabled in data.items()
                         if key.startswith('term_') and not key.endswith('_detail')
                         and enabled and key != 'term_siliconflowfree'}
        else:
            data = json.loads(Path(path).read_text(encoding='utf-8'))
            stored = next((item.get('envs', {}) for item in data.get('translators', [])
                           if item.get('name') == service), {})
    extra = config.llm_api.get('extraData') or {}

    def effective(field):
        key = mapping.get(field)
        if not key:
            return None
        return extra.get(key) or config.llm_api.get(field) or stored.get(key)

    model, endpoint = effective('model'), effective('apiUrl')
    lines = []
    if service not in {'bing', 'google', 'siliconflowfree'}:
        # Some providers use the upstream "model" field for a credential.
        name = display_name(model) if 'model' in str(mapping.get('model')).lower() else '服务默认设置'
        lines.append(f'PDF 翻译 · {service_name(service)} · {name}')
    for provider, detail in terms.items():
        term_model = next((v for k, v in detail.items() if k.endswith('_model')), None)
        lines.append(f'术语提取 · {service_name(provider)} · {display_name(term_model)}')
    # Bind the server's saved account and term settings without keeping copies
    # of credentials in a queued job or putting keys into preview requests.
    identity = _digest((config.engine, service, model, endpoint, stored.get(mapping.get('apiKey')), terms))
    public_model = display_name(model) if 'model' in str(mapping.get('model')).lower() else None
    return identity, lines, public_model


class APIConfirmations:
    """Keep only short-lived digests in memory. Never persist consent or credentials."""
    def __init__(self):
        self.lock = threading.Lock()
        self.pending = {}

    def check(self, identity, lines, *, preview, token=None):
        digest = _digest(identity)
        with self.lock:
            now = time.monotonic()
            if preview:
                while self.pending:
                    oldest = next(iter(self.pending))
                    if len(self.pending) < 128 and self.pending[oldest][0] > now:
                        break
                    del self.pending[oldest]
                ticket = secrets.token_urlsafe(24)
                self.pending[ticket] = (now + 300, digest)
                return {'backend': 'api', 'confirmationId': ticket,
                        'message': '\n'.join(lines) + '\n\n本次任务可能多次调用以上 API 并消耗相应平台的额度。是否继续？'}
            if not isinstance(token, str) or not token:
                raise ValueError('本次任务需要先确认 API 用量。请更新 Kinbo 插件和后台或刷新控制页后重试')
            expires, expected = self.pending.pop(token, (0, None))
            if expires <= now or expected != digest:
                raise ValueError('API 配置或任务已变化，或确认已失效。请重新发起并确认，未调用 API')
