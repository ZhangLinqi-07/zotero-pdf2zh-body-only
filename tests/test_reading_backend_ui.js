/* SPDX-License-Identifier: AGPL-3.0-only */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Element {
  constructor() { this.value = ''; this.children = []; this.handlers = {}; this.dataset = {}; this.disabled = false; }
  get options() { return this.children; }
  append(child) { this.children.push(child); }
  appendChild(child) { this.append(child); return child; }
  replaceChildren(...children) { this.children = children; this.value = ''; }
  addEventListener(type, handler) { this.handlers[type] = handler; }
}

(async () => {
  const elements = new Map(), calls = [], loadHandlers = [];
  const get = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  let authenticated = true, available = true, backend = 'api', accept = false;
  const prompts = [];
  const profiles = () => [
    { id: 'openaicompatible', label: 'Existing API', model: 'existing-model', endpoint: 'https://example.invalid/v1', configured: true },
    { id: 'codex', label: 'Codex', model: 'Default', configured: authenticated },
  ];
  const location = { href: 'http://127.0.0.1:19739/?api=openaicompatible', hash: '' };
  const scope = vm.createContext({
    document: { getElementById: get, createElement: () => new Element(), createTextNode: text => ({ textContent: text }), querySelectorAll: () => [] },
    window: { confirm: message => { prompts.push(message); return accept; },
      addEventListener: (name, callback) => { if (name === 'load') loadHandlers.push(callback); } },
    location, history: { replaceState: (_, __, url) => { location.href = String(url); } }, URL,
    MutationObserver: class { observe() {} }, setTimeout: () => 1, clearTimeout() {}, console,
    fetch: async (url, options) => {
      calls.push({ url, method: options?.method || 'GET', data: options?.body && JSON.parse(options.body) });
      let result = { status: 'success' };
      if (url === '/api/reading/config') {
        if (options?.method === 'POST') backend = JSON.parse(options.body).backend || backend;
        result = { ...result, profiles: profiles(), selected: backend === 'codex' ? 'codex' : 'openaicompatible',
          options: { backend, codexModel: '', documentMode: 'auto', pdfProtocol: 'auto', searchProvider: 'auto' } };
      } else if (url === '/api/capabilities') result = { ...result, readingSearch: true, fullPageImageReading: true };
      else if (url === '/api/layout-settings') result = { ...result, settings: { preserveColumns: true, mathMode: 'auto' } };
      else if (url === '/api/paper-chat/config') result = { ...result, codex: { available, authenticated, message: 'Local status' } };
      else if (url === '/api/paper-chat/login') result = { status: 'error', message: 'Codex login fixture failed' };
      else if (url.startsWith('/api/paper-chat/models')) result = { ...result, models: [] };
      else if (url === '/api/model-backend') result = { ...result, settings: { translationBackend: 'api', model: '' } };
      else if (url === '/api/reading/preview') result = { ...result, backend: 'api', message: '阅读 existing-model，检索 deepseek-flash', confirmationId: 'read-once' };
      else if (url === '/api/reading/jobs' || url === '/api/reading/jobs?summary=1') result = { ...result, jobs: [], job: { state: 'completed', model: 'test' } };
      else if (url === '/api/reading/documents') result = { ...result, document: { id: 'a'.repeat(32), filename: 'synthetic.pdf', pages: 2 } };
      else if (url === '/translatedInfo') result = { ...result, files: [] };
      else throw new Error('Unexpected route ' + url);
      return { ok: true, json: async () => result };
    },
  });
  vm.runInContext(fs.readFileSync(require('node:path').join(__dirname, '../payload/web/reading.js'), 'utf8'), scope);
  await loadHandlers[0]();
  await get('readingExisting').handlers.change({ target: { value: 'synthetic.pdf' } });
  assert.equal(get('readingProvider').value, 'openaicompatible');
  assert.equal(get('startReading').disabled, false);
  get('readingBackend').value = 'codex';
  get('translationBackend').value = 'codex';
  await get('saveModelBackend').handlers.click();
  assert.equal(get('readingProvider').value, 'codex', 'Saving Codex must override the previous API and URL query');
  await get('refreshCodex').handlers.click();
  assert.equal(get('readingProvider').value, 'codex', 'Refresh must ignore an old API URL');
  assert.equal(get('readingSearchProvider').disabled, true);
  assert.equal(get('readingSearchProvider').value, 'codex');
  authenticated = false;
  await get('refreshSharedApi').handlers.click();
  assert.equal(get('readingProvider').value, 'codex', 'Login expiry must not silently choose the paid API');
  assert.equal(get('startReading').disabled, true);
  get('readingProvider').value = 'openaicompatible';
  get('readingProvider').handlers.change();
  assert.equal(get('readingSearchProvider').disabled, false);
  assert.equal(get('startReading').disabled, false, 'An explicit API selection can enable reading');
  available = false;
  const modelCalls = calls.filter(call => call.url.startsWith('/api/paper-chat/models')).length;
  await get('refreshCodex').handlers.click();
  assert.equal(get('loginCodex').disabled, true, 'Missing Codex cannot start a login');
  assert.equal(get('codexInstallHelp').hidden, false, 'Missing Codex shows installation guidance');
  assert.equal(get('readingProvider').value, 'openaicompatible');
  assert.equal(get('startReading').disabled, false, 'Missing Codex must not block the selected API');
  assert.equal(calls.filter(call => call.url.startsWith('/api/paper-chat/models')).length, modelCalls);
  available = true;
  await get('refreshCodex').handlers.click();
  assert.equal(get('loginCodex').disabled, false, 'Refresh detects an installed Codex without reloading the page');
  assert.equal(get('codexInstallHelp').hidden, true);
  const readingStatus = get('readingStatus').textContent;
  await get('loginCodex').handlers.click();
  assert.equal(get('codexLoginInfo').hidden, false);
  assert.equal(get('codexLoginInfo').textContent, 'Codex login fixture failed');
  assert.equal(get('readingStatus').textContent, readingStatus, 'Codex login errors stay beside the login controls');
  assert.equal(calls.filter(call => call.url === '/api/reading/jobs' && call.method === 'POST').length, 0);
  const submitted = () => calls.filter(call => call.url === '/api/reading/jobs' && call.method === 'POST');
  await get('startReading').handlers.click();
  assert.equal(submitted().length, 0);
  assert.match(prompts[0], /deepseek-flash/);
  assert.equal(get('startReading').disabled, false);
  accept = true;
  await get('startReading').handlers.click();
  assert.equal(submitted().length, 1);
  assert.equal(submitted()[0].data.apiConfirmation, 'read-once');
  assert.equal(submitted()[0].data.searchProvider, 'auto');
  assert.equal(calls.find(call => call.url === '/api/reading/preview').data.searchProvider, 'auto');
  authenticated = true;
  await get('refreshCodex').handlers.click();
  get('readingProvider').value = 'codex';
  get('readingProvider').handlers.change();
  await get('startReading').handlers.click();
  assert.equal(prompts.length, 2);
  assert.equal(submitted()[1].data.provider, 'codex');
  assert.equal(submitted()[1].data.apiConfirmation, undefined);
  assert.equal(submitted()[1].data.searchProvider, undefined);
  console.log('Reading backend selection and expired-login billing isolation passed');
})().catch(error => { console.error(error); process.exit(1); });
