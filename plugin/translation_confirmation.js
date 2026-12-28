/* SPDX-License-Identifier: AGPL-3.0-only
 * Injected into the pinned upstream translator by build_plugin.py. */
async function kinboTranslationPlan(config, operation, fileName, api) {
  if (operation === 'crop') return { backend: 'local' };
  // Ask the server which engine would actually run. The plugin's saved API
  // can differ from the selected backend. This step needs neither PDF nor key.
  const response = await fetch(config.serverUrl.replace(/\/+$/, '') + '/api/translation/preview', {
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation, fileName, engine: config.engine, service: config.service,
      next_service: config.next_service, disableGlossary: config.disableGlossary,
      llm_api: api ? { model: api.model, apiUrl: api.apiUrl } : {} }),
  });
  if (!response.ok) throw new Error('无法核对翻译后端，请检查 Kinbo 后台版本、模型设置和登录状态。独立 winexe 暂不支持。');
  const plan = await response.json();
  if (plan.status !== 'success' || !['codex', 'api', 'free', 'local'].includes(plan.backend)) {
    throw new Error('无法确定翻译后端，未提交 PDF');
  }
  if (plan.backend === 'api') {
    if (!plan.confirmationId || !plan.message) throw new Error('无法核对本次翻译 API，未提交 PDF');
    if (!Zotero.getMainWindow().confirm(fileName + '\n\n' + plan.message)) {
      throw Object.assign(new Error('已取消翻译，未调用 API'), { kinboCancelled: true });
    }
  }
  return plan;
}
