/* SPDX-License-Identifier: AGPL-3.0-only
 * Projections of actual task records. Never infer a historical model from current settings.
 */
(() => {
  'use strict';
  const statuses = { running: '进行中', completed: '已完成', failed: '失败', partial: '未完成', interrupted: '已中断', cancelled: '已停止' };
  const types = { translation: 'PDF 翻译', reading: '深度阅读', chat: '论文对话' };
  const backends = { api: 'API', codex: 'Codex', free: '免费翻译', local: '本地处理', unknown: '未记录' };
  const serviceNames = { codex: 'Codex', deepseek: 'DeepSeek', openai: 'OpenAI', openaicompatible: '兼容 API',
    openailiked: '兼容 API', google: 'Google', bing: 'Bing', siliconflowfree: '硅基流动 · 免费',
    siliconflow: '硅基流动', modelscope: 'ModelScope', gemini: 'Gemini', zhipu: '智谱' };
  function service(value) {
    return serviceNames[String(value || '').toLowerCase()] || value || '';
  }
  function fileType(filename) {
    const name = String(filename || '').toLowerCase().replace(/\.pdf$/, '');
    for (const [pattern, value, label] of [
      [/[._-]crop[._-]compare$/, 'cut', '裁剪对照'], [/[._-]mono[._-]cut$/, 'cut', '译文裁剪'],
      [/[._-]dual[._-]cut$/, 'cut', '双语裁剪'], [/[._-]origin[._-]cut$/, 'cut', '原文裁剪'],
      [/[._-]lr[._-]dual$/, 'dual', '左右双语'], [/[._-]tb[._-]dual$/, 'dual', '交替双语'],
      [/[._-]compare$/, 'dual', '左右对照'], [/[._-]mono$/, 'mono', '纯译文'], [/[._-]dual$/, 'dual', '双语对照'],
    ]) if (pattern.test(name)) return {value,label};
    return {value: 'origin',label:'原文'};
  }
  function title(value) { return (value || '未命名论文').replace(/\.pdf$/i,''); }
  function model(value) { return value === 'codex-auto' || value === 'Codex 默认模型' ? '默认模型' : value || ''; }
  function translation(task) {
    const cfg = task.config || {};
    const source = service(task.service);
    const mode = cfg.backend || (source==='Codex' ? 'codex' : ['google','bing','siliconflowfree'].includes(task.service) ? 'free' : 'unknown');
    const state = task.active ? 'running' : ['success','完成','completed'].includes(task.status) ? 'completed' : 'failed';
    const label = ({compare:'双语对照','crop-compare':'裁剪对照',crop:'裁剪 PDF'})[cfg.operation] || types.translation;
    return {kind:'translation', label, key:'t:'+task.taskId, title:title(task.fileName), filename:task.fileName,
      state, backend:mode, provider:source, model:mode==='free' || mode==='local' ? '' : model(task.modelName || cfg.modelName),
      created:task.startTime, end:task.endTime, progress:task.progress, message:task.error || task.message,
      files:task.fileList || [], engine:task.engine, config:cfg};
  }
  function reading(job) {
    const research = job.webResearch;
    const retrieval = research?.protocol==='deepseek' ? 'DeepSeek 搜索工具' :
      job.backend === 'codex' ? 'Codex 联网检索' :
        [research?.provider, research?.model].filter(Boolean).join(' · ') || job.searchService;
    return {kind:'reading',label:types.reading,key:'r:'+job.id,id:job.id,title:title(job.filename),filename:job.filename,
      state:job.state,backend:job.backend || (job.pdfProtocol==='codex' ? 'codex' : 'unknown'),provider:job.provider,
      model:model(job.model),created:job.created,end:job.finishedAt,progress:job.progress,message:job.message,
      usage:job.apiCalls===0?null:job.usage,searchUsage:research?.usage,searchComplete:research?.usageComplete,retrieval,
      sources:research?.sourceCount ?? research?.sources?.length,searchState:job.searchState,
      calls:job.apiCalls,searchCalls:job.searchApiCalls,continuations:job.continuations,mode:job.inputMode,pages:job.imagePages,
      noteState:job.noteState,usageComplete:job.usageComplete,price:job.estimatedReadingTokenCny};
  }
  function chat(message) {
    return {kind:'chat',label:types.chat,key:'c:'+message.key,title:message.title,state:message.state,
      created:message.created,end:message.finished,backend:message.backend || 'unknown',provider:message.provider,
      model:model(message.model),search:message.search,sources:message.sources,usage:message.usage,usageComplete:message.usageComplete};
  }
  const stamp = value => Number.isFinite(Date.parse(value)) ? Date.parse(value) : 0;
  const attention = item => ['partial','interrupted','failed'].includes(item.state) || item.noteState === 'error';
  const matches = (task, filter) => filter === 'all' || (filter === 'attention' ? attention(task) : filter===task.state);
  function sort(list, by='latest') {
    return list.sort((a,b) => (by==='running' && Number(b.state==='running')-Number(a.state==='running')) ||
      ((stamp(b.created)-stamp(a.created)) * (by==='oldest'?-1:1)));
  }
  function collect(history,tasks,readings,chats) {
    const merged = new Map();
    for (const job of [...history,...tasks]) if (job.taskId) merged.set(job.taskId,translation(job));
    return sort([...merged.values(),...readings.map(reading),...chats.map(chat)]);
  }
  function matchesText(item,query) {
    return !query || [item.title,item.filename,item.label,item.model,item.provider,item.retrieval,item.fileName,...(item.config?.services || []),
      statuses[item.state],backends[item.backend]].some(v=>v && v.toLowerCase().includes(query.trim().toLowerCase()));
  }
  function duration(item) {
    const from = stamp(item.created), to = item.state==='running' ? Date.now() : stamp(item.end);
    if (!from || to<from) return '';
    const seconds=Math.floor((to-from)/1000);
    if (seconds<60) return seconds+' 秒';
    const min=Math.floor(seconds/60);
    return min<60 ? min+' 分 '+seconds%60+' 秒' : Math.floor(min/60)+' 小时 '+min%60+' 分';
  }
  function tokens(usage,complete=true) {
    if (!usage || !Object.keys(usage).length) return '未提供';
    if (!complete && !usage.prompt_tokens && !usage.completion_tokens) return '未提供';
    const format=value=>Number.isFinite(value)?value.toLocaleString('zh-CN'):'未提供';
    return '输入 '+format(usage.prompt_tokens)+' · 输出 '+format(usage.completion_tokens)
      +(usage.reasoning_tokens ? '（含思考 '+format(usage.reasoning_tokens)+'）':'')+(complete?'':' · 统计不完整');
  }
  // Keep the scope explicit. Translations do not report their provider's
  // billed tokens. Never turn incomplete reports into zero-cost estimates.
  function usageSummary(items) {
    let total=0, reported=0, input=0, output=0;
    for (const item of items) {
      if (!['chat','reading'].includes(item.kind)) continue;
      const parts=[[item.usage,item.usageComplete]];
      if (item.kind==='reading' && (item.searchCalls>0 || item.searchState==='verified')) {
        parts.push([item.searchUsage,item.searchComplete]);
      }
      if (item.kind==='reading' && item.calls===0) parts.shift();
      for (const [usage,complete] of parts) {
        total++;
        if (complete===false || ![usage?.prompt_tokens,usage?.completion_tokens].every(v=>Number.isSafeInteger(v) && v>=0)) continue;
        reported++; input+=usage.prompt_tokens; output+=usage.completion_tokens;
      }
    }
    return {total,reported,input,output};
  }
  function description(item) {
    const via = backends[item.backend];
    if (item.backend==='codex') return ['Codex',item.model || '默认模型'];
    if (item.backend==='api') {
      const source=service(item.provider) || 'API';
      return [/\bAPI$/i.test(source)?source:source+' · API',item.model];
    }
    return [item.provider || via,item.model || (item.provider!==via?via:'')];
  }
  // Keep only fields used to render history. In particular, discard absolute
  // server paths, transport payloads and unfiltered error details from storage.
  function stored(task) {
    const {taskId,fileName,status,engine,service,modelName,startTime,endTime,fileList}=task;
    const config={};
    for (const key of ['backend','modelName','operation','services','sourceLang','targetLang','outputTypes','dualMode',
      'threadNum','babeldoc','qps','noWatermark','ocr','poolSize','skipLastPages']) {
      if (task.config?.[key] != null) config[key]=task.config[key];
    }
    return {taskId,fileName,status,engine,service,modelName,startTime,endTime,fileList,config};
  }
  window.KinboActivity = {statuses,types,backends,service,fileType,title,model,stamp,attention,matches,sort,collect,
    matchesText,duration,tokens,usageSummary,description,stored};
})();
