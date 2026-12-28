# SPDX-License-Identifier: AGPL-3.0-only
"""Read-only activity summaries and a short-lived Zotero presence indicator."""
import ipaddress
import json
import re
import threading
import time
from urllib.parse import urlsplit

from flask import jsonify, request

from utils.api_confirmation import display_name


def _local():
    try:
        return (ipaddress.ip_address(request.remote_addr or '').is_loopback
                and urlsplit(request.host_url).hostname in {'127.0.0.1', 'localhost', '::1'}
                and request.headers.get('Origin') in (None, request.host_url.rstrip('/')))
    except ValueError:
        return False


def _chat_rows(session, live):
    # Do not return paper text, questions, answers, selections or source links.
    messages = session.get('messages') or []
    rows = []
    for index in range(len(messages) - 1, -1, -1):
        entry = messages[index]
        if entry.get('role') != 'assistant':
            continue
        latest = index == len(messages) - 1
        active = live and latest and session.get('busy')
        usage = entry.get('usage') or {}
        rows.append({
            'key': session['id'] + '-' + str(index), 'title': session.get('title') or '论文对话',
            'created': entry.get('createdAt', ''), 'finished': entry.get('finishedAt'),
            'state': 'running' if active else 'partial' if entry.get('incomplete') else 'completed',
            'backend': entry.get('mode'), 'model': display_name(entry['model']) if entry.get('model') else '',
            'provider': entry.get('provider', ''), 'search': bool(entry.get('searchPerformed')),
            'sources': len(entry.get('sources') or []),
            'usageComplete': entry.get('usageComplete') is not False and all(
                type(usage.get(k)) is int and usage[k] >= 0 for k in ('prompt_tokens', 'completion_tokens')),
            'usage': {k: usage[k] for k in ('prompt_tokens', 'completion_tokens', 'reasoning_tokens')
                      if type(usage.get(k)) is int and usage[k] >= 0},
        })
        if len(rows) >= 50:
            break
    return rows


class Dashboard:
    def __init__(self, chat):
        self.chat = chat
        self.client = None
        self.cache = {}
        self.lock = threading.Lock()

    def receive(self):
        if (not _local() or request.headers.get('X-Kinbo-Client') != 'zotero'
                or request.headers.get('Origin') or not request.is_json):
            return jsonify(status='error', message='仅接受本机 Zotero 状态'), 403
        if not request.content_length or request.content_length > 2048:
            return jsonify(status='error', message='无效的插件状态'), 400
        data = request.get_json(silent=True)
        if (not isinstance(data, dict) or not isinstance(data.get('version'), str)
                or not re.fullmatch(r'\d+(\.\d+){2,3}(pre\d+)?', data['version'])):
            return jsonify(status='error', message='无效的插件版本'), 400
        # A status report can never change the selected provider or authorize a request.
        client = {'version': data['version']}
        for key in ('engine', 'service', 'model', 'chatMode', 'chatModel', 'readingService', 'readingModel'):
            value = data.get(key)
            if isinstance(value, str) and value and '://' not in value and not re.search(r'(?i)\b(?:sk-|bearer )', value):
                client[key] = display_name(value)
        self.client = (time.monotonic(), client)
        return jsonify(status='success')

    def _recent_chats(self):
        # Atomic session writes let us reuse small projections across polls. Never
        # cache a second copy of PDF pages or hydrate the chat manager for this view.
        candidates = []
        for path in self.chat.folder.glob('*.json'):
            if re.fullmatch('[0-9a-f]{32}', path.stem) and not path.is_symlink():
                try:
                    candidates.append((path.stat().st_mtime_ns, path))
                except OSError:
                    continue
        next_cache, rows = {}, []
        with self.chat.lock:
            running = [sid for sid, s in self.chat.sessions.items() if s.get('busy')]
        for mtime, path in sorted(candidates, reverse=True):
            if len(next_cache) >= 32 and path.stem not in running:
                continue
            key = (path.name, mtime, path.stem in running)
            try:
                if key in self.cache:
                    items = self.cache[key]
                else:
                    with self.chat.lock:
                        current = self.chat.sessions.get(path.stem)
                        items = _chat_rows(current, True) if current else None
                    if items is None:
                        items = _chat_rows(json.loads(path.read_text(encoding='utf-8')), False)
                next_cache[key] = items
                rows.extend(items)
            except (ValueError, OSError, KeyError, AttributeError, TypeError):
                continue
        self.cache = next_cache
        rows.sort(key=lambda r: (r['state'] == 'running', str(r['created'] or '')), reverse=True)
        return rows[:50]

    def overview(self):
        if not _local():
            return jsonify(status='error', message='仅在本机显示 Zotero 状态和对话记录'), 403
        client = self.client
        with self.lock:
            rows = self._recent_chats()
        active = client and time.monotonic() - client[0] < 45
        result = jsonify(status='success', client=client[1] if active else None, chats=rows)
        result.headers['Cache-Control'] = 'no-store'
        return result


def register_dashboard(app, chat):
    dashboard = Dashboard(chat)
    app.add_url_rule('/api/dashboard', 'dashboard', dashboard.overview)
    app.add_url_rule('/api/dashboard/client', 'dashboard_client', dashboard.receive, methods=['POST'])
    return dashboard
