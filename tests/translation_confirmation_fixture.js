/* SPDX-License-Identifier: AGPL-3.0-only */
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync(0, 'utf8');
const begin = source.indexOf('async function kinboTranslationPlan(');
const end = source.indexOf('  var JobProgressPopup = class', begin);
assert(begin > 0 && end > begin);

async function run(operation, backend, choice) {
  const calls = [], prompts = [];
  const context = {
    Zotero: { getMainWindow: () => ({ confirm: text => { prompts.push(text); return choice; } }) },
    ztoolkit: { log() {} }, version2: 'fixture',
    fetch: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      if (url.endsWith('/preview')) return { ok: true, json: async () => ({
        status: 'success', backend, ...(backend === 'api' && { message: 'API · deepseek-flash', confirmationId: 'test-only' }),
      }) };
      return { ok: true, text: async () => JSON.stringify({ status: 'success' }) };
    },
  };
  vm.runInNewContext(source.slice(begin, end), context);
  const helper = context.PDF2zhHelperFactory;
  helper.getActiveLLMApiConfig = () => ({ model: 'deepseek-flash', apiKey: 'test-key',
    extraData: { siliconflow_free_enable_json_mode: 'false' } });
  const config = { engine: 'pdf2zh_next', next_service: 'deepseek', serverUrl: 'http://localhost' };
  const sending = helper.sendRequest({ fileName: 'fixture.pdf', base64: 'private-fixture' }, config, operation);
  if (backend === 'api' && !choice) await assert.rejects(sending, error => error.kinboCancelled);
  else await sending;
  assert.equal(prompts.length, backend === 'api' ? 1 : 0);
  if (operation !== 'crop') {
    assert(calls[0].url.endsWith('/api/translation/preview'));
    assert(!/test-key|private-fixture/.test(JSON.stringify(calls[0])));
  }
  if (backend === 'api') {
    assert.match(prompts[0], /deepseek-flash/);
    if (!choice) return assert.equal(calls.length, 1);
    assert.equal(calls.at(-1).body.apiConfirmation, 'test-only');
    assert.equal(calls.at(-1).body.llm_api.apiKey, 'test-key');
  } else {
    const freeOptions = { extraData: { siliconflow_free_enable_json_mode: 'false' } };
    assert.deepEqual(calls.at(-1).body.llm_api, backend === 'free' ? freeOptions : undefined);
    assert.equal(calls.at(-1).body.apiConfirmation, undefined);
  }
  assert.equal(calls.at(-1).body.expectedBackend, backend);
  assert(calls.at(-1).url.endsWith('/' + operation));
  if (backend === 'codex') assert.equal(config.next_service, 'Codex');
}

(async () => {
  for (const operation of ['translate', 'compare', 'crop-compare']) {
    await run(operation, 'api', false);
    await run(operation, 'api', true);
    await run(operation, 'codex');
    await run(operation, 'free');
  }
  await run('crop', 'local');
})().catch(error => { console.error(error); process.exitCode = 1; });
