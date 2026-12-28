/* SPDX-License-Identifier: AGPL-3.0-only */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Node {
  constructor(doc, tag, text = '') {
    this.ownerDocument = doc; this.tagName = tag; this.localName = tag; this.namespaceURI = 'http://www.w3.org/1999/xhtml'; this.children = []; this.parentNode = null;
    this.style = { cssText: '' }; this.attributes = {}; this.listeners = {}; this._text = text;
    this._value = undefined; this.scrollTop = 0; this.scrollHeight = 120; this.clientHeight = 100;
  }
  set textContent(text) { this._text = String(text); this.children = []; }
  get textContent() { return this._text + this.children.map(node => node.textContent).join(''); }
  set value(value) { this._value = value; }
  get value() { return this._value ?? (this.tagName === 'select' ? this.children[0]?.value || '' : ''); }
  appendChild(child) { child.remove(); child.parentNode = this; this.children.push(child); return child; }
  insertBefore(child, other) { child.remove(); const i = this.children.indexOf(other); child.parentNode = this; this.children.splice(i < 0 ? this.children.length : i, 0, child); return child; }
  replaceChildren(...nodes) { this._text = ''; for (const child of this.children) child.parentNode = null; this.children = []; for (const node of nodes) this.appendChild(node); }
  remove() { if (this.parentNode) { this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; } }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  addEventListener(name, listener) { (this.listeners[name] ||= []).push(listener); }
  removeEventListener(name, listener) { this.listeners[name] = (this.listeners[name] || []).filter(item => item !== listener); }
  async trigger(name, event = {}) { for (const listener of this.listeners[name] || []) await listener({ target: this, preventDefault() {}, ...event }); }
  focus() { this.focused = true; }
  contains(other) { return this === other || this.children.some(node => node.contains(other)); }
  closest(tag) { return this.tagName === tag ? this : this.parentNode?.closest(tag); }
  get parentElement() { return this.parentNode; }
}

function fixture({ existingReader = false, lateToolbar = false, ensureBackend } = {}) {
  const listeners = {}, calls = [], prefs = {}, timers = new Map(); let timerID = 0;
  const windowListeners = new Map(), mediaListeners = new Set(), observers = new Map();
  const media = { matches: false, addEventListener: (_, fn) => mediaListeners.add(fn), removeEventListener: (_, fn) => mediaListeners.delete(fn) };
  const mutations = new Set();
  const win = { JSON, matchMedia: () => media, confirm: text => { calls.push({ confirmation: text }); return true; },
    MutationObserver: class { constructor(fn) { this.fn = fn; } observe() { mutations.add(this); } disconnect() { mutations.delete(this); } },
    setTimeout(fn) { timers.set(++timerID, fn); return timerID; }, clearTimeout(id) { timers.delete(id); },
    addEventListener(name, fn) { if (!windowListeners.has(name)) windowListeners.set(name, new Set()); windowListeners.get(name).add(fn); },
    removeEventListener(name, fn) { windowListeners.get(name)?.delete(fn); } };
  const doc = { defaultView: win, createElementNS(ns, tag) { const node = new Node(doc, tag); node.namespaceURI = ns; return node; }, createTextNode(text) { return new Node(doc, '#text', text); } };
  doc.documentElement = new Node(doc, 'html');
  const host = new Node(doc, 'div'), iframe = new Node(doc, 'iframe'); host.appendChild(iframe);
  const nativeToolbar = new Node(doc, 'div');
  doc.toolbarReady = !lateToolbar;
  doc.querySelector = selector => selector === '[data-kinbo-chat-toggle]'
    ? nativeToolbar.children.find(node => node.getAttribute('data-kinbo-chat-toggle') === 'true') || null
    : doc.toolbarReady && ['.toolbar .end', '.toolbar'].includes(selector) ? nativeToolbar : null;
  const pageDiv = new Node(doc, 'div');
  const characters = text => [...text].map((u, index) => ({ u, rect: [index, 0, index + 1, 10] }));
  const fullPages = ['FULL FIRST PAGE', 'FULL FINAL PAGE'];
  const reader = { itemID: 1, _iframe: iframe, _iframeWindow: { document: doc }, navigate: async value => { reader.navigated = value; },
    _internalReader: { _primaryView: { _iframeWindow: { JSON, PDFViewerApplication: {
      pdfDocument: { numPages: 2, getPageData: async ({ pageIndex }) => ({ chars: characters(fullPages[pageIndex]) }) },
      pdfViewer: { getPageView: () => ({ div: pageDiv, viewport: { convertToViewportRectangle: value => value } }) },
    } } } } };
  const session = { id: 'a'.repeat(32), messages: [], busy: false };
  const context = vm.createContext({
    Zotero: {
      getMainWindow: () => win,
      Prefs: { get: name => prefs[name], set: (name, value) => { prefs[name] = value; } },
      Reader: { _readers: existingReader ? [reader] : [], getByTabID: () => reader,
        registerEventListener: (name, listener) => { listeners[name] = listener; }, unregisterEventListener: name => { delete listeners[name]; } },
      Notifier: { registerObserver: observer => { observers.set(1, observer); return 1; }, unregisterObserver: id => observers.delete(id) },
      Items: { get: () => ({ key: 'PDFKEY12', libraryID: 1, parentID: null, getField: () => 'Synthetic paper' }) },
      HTTP: { request: async (method, url, options) => {
        const data = options.body ? JSON.parse(options.body) : undefined; calls.push({ method, url, data });
        if (url.endsWith('/config')) return { status: 200, response: { status: 'success', active: 'openai', profiles: [{ id: 'openai', label: 'API', model: 'fixture-model' }], codex: { available: true, authenticated: true } } };
        if (url.includes('/models?')) return { status: 200, response: { status: 'success', models: [{ id: 'codex-fixture', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }] } };
        if (url.endsWith('/preview')) return { status: 200, response: { status: 'success', backend: 'api', confirmationId: 'chat-once', message: 'API · fixture-model' } };
        if (url.endsWith('/messages')) { session.messages.push({ role: 'user', content: data.question }); session.busy = true; }
        if (url.endsWith('/cancel')) session.busy = false;
        if (url.endsWith('/clear')) session.messages = [];
        return { status: 200, response: { status: 'success', session: { ...session, messages: [...session.messages] } } };
      } }, launchURL: url => calls.push({ launched: url }),
    },
  });
  context.KinboChatStyles = fs.readFileSync(path.join(__dirname, '../plugin/paper_chat.css'), 'utf8');
  for (const file of ['paper_chat_reader.js', 'paper_chat_view.js', 'paper_chat.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../plugin/' + file), 'utf8'), context);
  const chat = context.KinboPaperChat;
  chat.start({ baseURL: () => 'http://127.0.0.1:8893', syncAPI: async () => 'openai', ensureBackend });
  return { chat, context, reader, doc, calls, listeners, host, iframe, timers, prefs, session, pageDiv, nativeToolbar, observers, win, windowListeners, media, mediaListeners, mutations };
}

(async () => {
  let backendReady = false;
  const gated = fixture({ ensureBackend: async () => backendReady });
  const gatedPanel = await gated.chat.open(gated.reader);
  assert.equal(gated.calls.length, 0, 'An unready backend must not receive API sync or session requests');
  assert.equal(gatedPanel.retry.hidden, false);
  backendReady = true; await gatedPanel.retry.trigger('click');
  assert.equal(gatedPanel.session.id, gated.session.id, 'Reader retry must run backend recovery before restoring a session');
  gated.chat.stop();
  const restored = fixture({ existingReader: true });
  assert.equal(restored.nativeToolbar.children.length, 1, 'An already-open PDF must receive its toolbar entry without a render event');
  restored.listeners.renderToolbar({ reader: restored.reader, doc: restored.doc, append: node => restored.nativeToolbar.appendChild(node) });
  assert.equal(restored.nativeToolbar.children.length, 1, 'Render events must not duplicate a restored toolbar button');
  assert.equal(restored.calls.length, 0, 'Restoring toolbar controls must not read a paper or invoke any service');
  const restoredPanel = await restored.chat.openFromWindow({ Zotero_Tabs: { selectedID: 'existing-reader' }, setTimeout: restored.win.setTimeout });
  assert.equal(restoredPanel.session.id, restored.session.id, 'The menu entry must open the active reader sidebar');
  assert.equal(restored.calls.filter(call => call.url?.endsWith('/messages')).length, 0);
  restored.chat.stop();
  assert.equal(restored.nativeToolbar.children.length, 0); assert.equal(restored.observers.size, 0);
  const late = fixture({ existingReader: true, lateToolbar: true });
  assert.equal(late.timers.size, 1);
  late.doc.toolbarReady = true;
  for (const [id, callback] of [...late.timers]) { late.timers.delete(id); callback(); }
  assert.equal(late.nativeToolbar.children.length, 1, 'Delayed reader initialization must still receive its toolbar button');
  late.chat.stop(); assert.equal(late.timers.size, 0);
  const switched = fixture(); switched.context.Zotero.Reader._readers.push(switched.reader);
  switched.observers.get(1).notify('select', 'tab');
  assert.equal(switched.nativeToolbar.children.length, 1, 'Switching reader tabs must restore a missing entry');
  switched.chat.stop();
  const f = fixture(), h = f.chat.helpers;
  assert.deepEqual(JSON.parse(JSON.stringify(h.citation('kinbo://page/12?quote=exact%20sentence'))), { page: 12, quote: 'exact sentence' });
  for (const value of ['javascript:alert(1)', 'kinbo://page/0', 'kinbo://page/1?quote=%broken', 'kinbo://page/1/../../etc', 'kinbo://page/9007199254740992']) assert.equal(h.citation(value), null);
  const chars = [{ u: 'of', rect: [0, 0, 2, 10] }, { u: '\ufb01ce', rect: [2, 0, 5, 10] }, { u: ' ', rect: [5, 0, 6, 10] }, { u: 'x', rect: [6, 0, 7, 10] }];
  assert.equal(h.quoteRects(chars, 'of\ufb01ce').length, 2);
  assert.equal(h.quoteRects(chars, 'office').length, 0, 'Compatibility forms must not silently match a different mathematical or text glyph');
  assert.equal(h.quoteRects([...chars, ...chars], 'of\ufb01ce').length, 0);
  assert.equal(h.quoteRects(chars, 'invented').length, 0);
  assert.equal(h.quoteRects(chars, '  ').length, 0);
  const pages = await h.extractPages(f.reader);
  assert.equal(pages.length, 2); assert.equal(pages[1].text, 'FULL FINAL PAGE');
  const blank = fixture(); blank.reader._internalReader._primaryView._iframeWindow.PDFViewerApplication.pdfDocument.getPageData = async () => ({ chars: [] });
  await assert.rejects(() => blank.chat.helpers.extractPages(blank.reader), /OCR/); blank.chat.stop();
  const rendered = new Node(f.doc, 'div'); h.renderText(f.doc, rendered, '<img src=x onerror=alert(1)>\n[bad](javascript:alert) [page](kinbo://page/2)\n```\n<script>\n```');
  assert(rendered.textContent.includes('<img src=x onerror=alert(1)>'));
  const descendants = node => node.children.flatMap(child => [child, ...descendants(child)]);
  const links = descendants(rendered).filter(node => node.tagName === 'a');
  assert.equal(links[0].getAttribute('href'), null); assert.equal(links[1].getAttribute('href'), 'kinbo://page/2');
  assert.equal(descendants(rendered).filter(node => node.tagName === 'script' || node.tagName === 'img').length, 0);
  assert(!h.safeError(new Error('Request sk-secret-key')).includes('sk-secret'));
  assert.equal(Object.keys(f.listeners).length, 2); assert.equal(f.calls.length, 0, 'Registering reader events must not call a model or service');
  const selected = { text: 'FULL FINAL PAGE', page: 2 };
  const panel = await f.chat.open(f.reader, selected);
  assert.equal(f.calls.filter(call => call.url?.endsWith('/messages')).length, 0, 'Opening and selecting text must not invoke a model');
  const creation = f.calls.find(call => call.url?.endsWith('/sessions'));
  assert.equal(creation.data.pages.length, 2); assert.equal(creation.data.pages[1].text, 'FULL FINAL PAGE');
  assert.equal(panel.selection.text, selected.text); assert.equal(panel.session.id, f.session.id);
  const confirm = f.win.confirm;
  f.win.confirm = message => { assert(message.includes('fixture-model')); return false; };
  panel.question.value = 'Retain my draft'; await panel.send.trigger('click');
  assert.equal(panel.question.value, 'Retain my draft'); assert.equal(panel.busy, false);
  assert.equal(panel.selection.text, selected.text);
  assert.equal(f.calls.filter(call => call.url?.endsWith('/messages')).length, 0);
  f.win.confirm = confirm;
  panel.question.value = 'Explain the final page'; await panel.send.trigger('click');
  const sent = f.calls.find(call => call.url?.endsWith('/messages'));
  assert.equal(sent.data.apiConfirmation, 'chat-once');
  assert.equal(sent.data.question, 'Explain the final page'); assert.equal(sent.data.selection.page, 2); assert.equal(sent.data.mode, 'api');
  assert.equal(sent.data.webSearch, false); assert.equal(panel.question.value, ''); assert.equal(panel.busy, true);
  panel.question.value = 'duplicate'; await panel.send.trigger('click');
  assert.equal(f.calls.filter(call => call.url?.endsWith('/messages')).length, 1, 'Busy sessions must not send duplicates');
  await panel.cancel.trigger('click'); assert.equal(panel.busy, false);
  panel.mode.value = 'codex'; await panel.mode.trigger('change'); assert.equal(panel.model.value, 'codex-fixture'); assert.equal(panel.effort.children.length, 2);
  panel.network.checked = true; panel.effort.value = 'high'; panel.question.value = 'Search context'; await panel.send.trigger('click');
  assert.equal(f.calls.filter(call => call.url?.endsWith('/messages')).at(-1).data.webSearch, true);
  assert.equal(f.calls.filter(call => call.url?.endsWith('/messages')).at(-1).data.effort, 'high');
  assert.equal(f.calls.filter(call => call.confirmation).length, 1, 'Codex needs no paid API prompt');
  assert.equal(f.calls.filter(call => call.url?.endsWith('/messages')).at(-1).data.provider, undefined);
  await panel.cancel.trigger('click'); await panel.clear.trigger('click');
  assert.equal(f.calls.filter(call => call.url?.endsWith('/clear')).length, 0, 'Clear must require the inline confirmation');
  assert.equal(panel.clearConfirmation.hidden, false);
  await panel.cancelClear.trigger('click'); assert.equal(panel.clearConfirmation.hidden, true);
  await panel.clear.trigger('click'); await panel.confirmClear.trigger('click'); assert.equal(panel.session.messages.length, 0);
  await panel.sideButton.trigger('click'); assert.equal(f.host.children[0], panel.aside);
  const cite = new Node(f.doc, 'a', 'Original'); cite.setAttribute('href', 'kinbo://page/2?quote=FULL%20FINAL%20PAGE'); panel.messages.appendChild(cite);
  await panel.aside.trigger('click', { target: cite });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.reader.navigated.position.pageIndex, 1); assert(f.pageDiv.children.length > 0);
  f.doc.documentElement.setAttribute('data-theme', 'dark');
  for (const observer of f.mutations) observer.fn();
  assert.equal(panel.aside.getAttribute('data-theme'), 'dark');
  f.media.matches = false; for (const fn of f.mediaListeners) fn();
  assert.equal(panel.aside.getAttribute('data-theme'), 'dark', 'Explicit Zotero theme must outrank the OS theme');
  panel.question.value = 'composition';
  await panel.question.trigger('keydown', { key: 'Enter', ctrlKey: true, isComposing: true });
  assert.equal(panel.question.value, 'composition', 'IME composition must not submit a question');
  f.chat.stop(); assert.equal(f.host.children.length, 1); assert.equal(f.host.children[0], f.iframe); assert.equal(f.pageDiv.children.length, 0); assert.equal(f.timers.size, 0); assert.equal(Object.keys(f.listeners).length, 0);
  assert.equal(f.mediaListeners.size, 0); assert.equal(f.mutations.size, 0);
  assert([...f.windowListeners.values()].every(list => list.size === 0));
  assert(descendants(panel.aside).every(node => Object.values(node.listeners).every(list => list.length === 0)), 'Close must remove every owned DOM listener');
  assert.equal(panel.aside.listeners.click.length, 0);
  const reopening = fixture();
  const first = await reopening.chat.open(reopening.reader);
  reopening.session.messages = [{ role: 'user', content: 'Retained history' }, { role: 'assistant', content: 'Retained answer [page](kinbo://page/1)' }];
  await first.closeButton.trigger('click'); const second = await reopening.chat.open(reopening.reader);
  assert(second.messages.textContent.includes('Retained answer'), 'Reopening must render the existing backend history');
  assert.equal(first.closed, true); assert.equal(reopening.mutations.size, 1);
  for (const fn of [...reopening.windowListeners.get('unload')]) fn();
  assert.equal(second.closed, true); assert.equal(reopening.mutations.size, 0); reopening.chat.stop();
  const pending = fixture();
  const originalRequest = pending.context.Zotero.HTTP.request;
  let releaseConfig;
  pending.context.Zotero.HTTP.request = (method, url, options) => url.endsWith('/config')
    ? new Promise(resolve => { releaseConfig = () => originalRequest(method, url, options).then(resolve); }) : originalRequest(method, url, options);
  const opening = pending.chat.open(pending.reader);
  await new Promise(resolve => setImmediate(resolve)); pending.chat.stop(); releaseConfig(); await opening;
  assert.equal(pending.calls.filter(call => call.url?.endsWith('/sessions')).length, 0, 'Late config must not create sessions after shutdown');
  assert.equal(pending.host.children.length, 1); assert.equal(pending.timers.size, 0);
  const pendingLogin = fixture(), loginPanel = await pendingLogin.chat.open(pendingLogin.reader);
  let releaseLogin;
  pendingLogin.context.Zotero.HTTP.request = () => new Promise(resolve => { releaseLogin = () => resolve({ status: 200, response: { login: { pending: true } } }); });
  const loggingIn = loginPanel.login.trigger('click'); pendingLogin.chat.stop(); releaseLogin(); await loggingIn;
  assert.equal(pendingLogin.timers.size, 0, 'Late login must not revive polling after shutdown');
  const recovery = fixture(), recoveryPanel = await recovery.chat.open(recovery.reader);
  recovery.session.error = 'Synthetic connection failure'; recovery.session.messages = [{ role: 'assistant', content: 'Preserved partial answer', incomplete: true }];
  await recoveryPanel.retry.trigger('click');
  assert.equal(recoveryPanel.retry.hidden, false, 'A failed task must expose recovery in the actual view');
  const recoveredCalls = recovery.calls.filter(call => call.url?.endsWith('/messages')).length;
  recovery.context.Zotero.HTTP.request = async () => { throw new Error('Connection still down'); };
  await recoveryPanel.retry.trigger('click');
  assert(recoveryPanel.messages.textContent.includes('Preserved partial answer'), 'Reconnect failure must keep the partial answer visible');
  assert.equal(recovery.calls.filter(call => call.url?.endsWith('/messages')).length, recoveredCalls, 'Reconnect must not generate or bill'); recovery.chat.stop();
  const dead = fixture({ existingReader: true });
  const deadButton = dead.nativeToolbar.children[0];
  Object.defineProperty(deadButton, 'isConnected', { get() { throw new Error("can't access dead object"); } });
  deadButton.removeEventListener = () => { throw new Error("can't access dead object"); };
  dead.chat.stop(); assert.equal(dead.observers.size, 0); assert.equal(Object.keys(dead.listeners).length, 0);
  const delayedReader = fixture();
  delete delayedReader.reader._internalReader;
  const waiting = delayedReader.chat.openFromWindow({ Zotero_Tabs: { selectedID: 'loading' }, setTimeout: delayedReader.win.setTimeout, clearTimeout: delayedReader.win.clearTimeout });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(delayedReader.timers.size, 1);
  delayedReader.chat.stop(); await waiting; assert.equal(delayedReader.timers.size, 0, 'Shutdown must release Reader readiness timers');
  console.log('Paper chat mocked-reader checks passed: full text, selection, API/Codex, safe citations, highlights, persistence and cleanup');
})().catch(error => { console.error(error); process.exit(1); });
