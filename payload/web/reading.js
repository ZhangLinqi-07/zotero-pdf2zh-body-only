/* SPDX-License-Identifier: AGPL-3.0-only */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const desk = window.KinboDesk;
  const configFields = ['pdfProtocol','documentMode','requestTimeout','inputPrice','outputPrice','unitCny'];
  let selectedProvider = '', selectedSearch = '', readingProfiles = [], options = null;
  let currentDocument = null, currentJob = null, searchReady = false, polling, loginPolling;
  let generation = 0, historySeq = 0, configSeq = 0, busy = false, submitting = false, cancelling = false;
  let savedLayout, defaults, account, savingBackend = false, savingOptions = false;
  async function api(url, options) {
    const response = await fetch(url, options);
    const data = await response.json();
    if (!response.ok || data.status === 'error') throw new Error(data.message || '操作失败');
    return data;
  }
  const post = data => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  function status(text, kind = '') { $('readingStatus').textContent = text; $('readingStatus').className = 'reading-status ' + kind; }
  function startState() {
    const provider = $('readingProvider').value;
    const configured = readingProfiles.some(item => item.id === provider && item.configured !== false);
    const codex = provider === 'codex', check = $('readingCheck');
    check.dataset.mode = provider || !options ? codex ? 'codex' : 'api' : 'none';
    check.textContent = !options ? '正在检查模型…' : !searchReady ? '后台暂不支持整篇阅读与联网核验。' :
      !configured ? codex ? '请在模型设置中登录 Codex。登录失效不会改用 API。' : '请先在模型设置中配置 API，或选择已登录的 Codex。' :
      codex ? '阅读和检索都使用 Codex，登录失效后停止。' : '可能消耗 API 额度。开始前会列出阅读和检索服务，请核对后确认。';
    $('startReading').disabled = !currentDocument || !configured || !searchReady || busy || submitting;
    $('cancelReading').hidden = !busy || !currentJob?.id;
    $('cancelReading').disabled = cancelling || !!currentJob?.cancelRequested;
    $('readingProvider').disabled = !options || submitting;
    $('readingSearchProvider').disabled = !options || submitting || codex || !provider;
  }
  function option(select, label, value) {
    const item = document.createElement('option'); item.textContent = label; item.value = value; select.append(item);
  }
  function feedback(id,text,fail=false) {
    $(id).textContent = text; $(id).className = fail ? 'error' : '';
  }
  async function layout(save=false) {
    const columns = $('preserveColumns'), math = $('mathMode');
    columns.disabled = math.disabled = true; desk?.drawLayout();
    try {
      const result = await api('/api/layout-settings', save ? post({preserveColumns:columns.checked, mathMode:math.value}) : undefined);
      savedLayout = result.settings;
      const report = result.lastReport;
      $('layoutStatus').textContent = report
        ? `上次保护了 ${report.protectedFormulaParagraphs ?? 0} 个公式段落，原位重排 ${report.compactInlineParagraphs ?? 0} 处，${report.continuedParagraphs ?? (report.continuations || []).length} 个段落使用完整译文续页。`
        : '保留公式位置。单页容纳不下的完整译文会放在续页。';
      if (save) desk?.toast('排版选项已保存');
      desk?.issue('排版选项', false);
    } catch (error) {
      $('layoutStatus').textContent = error.message;
      if (save) desk?.toast('排版选项未保存，请重试。',true);
      desk?.issue('排版选项', true);
    } finally {
      if (savedLayout) {
        columns.checked = savedLayout.preserveColumns; math.value = savedLayout.mathMode;
        columns.disabled = math.disabled = false;
      }
      desk?.drawLayout();
    }
  }
  function searchOptions(select,chosen) {
    select.replaceChildren(); option(select, '自动复用阅读 API', 'auto');
    for (const p of readingProfiles.filter(p => p.id !== 'codex')) {
      const name = /^https:\/\/api\.deepseek\.com(?:\/|$)/i.test(p.endpoint || '') ? 'DeepSeek 搜索工具' : p.label+' · '+p.model;
      option(select, name, p.id);
    }
    // If a provider disappeared, do not silently redirect a request.
    if (chosen && ![...select.options].some(item=>item.value===chosen)) option(select,'服务已失效，请重新选择',chosen);
    select.value = chosen || 'auto';
  }
  function updateSearch() {
    const search = $('readingSearchProvider');
    if ($('readingProvider').value === 'codex') {
      search.replaceChildren(); option(search, 'Codex 联网检索', 'codex'); search.value = 'codex';
    } else searchOptions(search,selectedSearch || options?.searchProvider);
    startState();
  }
  function applyConfig(data,reset=false,fill=true) {
    const select = $('readingProvider'), backend = data.options.backend || 'api';
    if (reset || backend !== options?.backend) selectedProvider = '';
    if (reset || options?.searchProvider !== data.options.searchProvider) selectedSearch = '';
    options = data.options; readingProfiles = data.profiles;
    const desired = selectedProvider || (backend === 'codex' ? 'codex' : data.selected);
    const found = readingProfiles.find(profile => profile.id === desired);
    select.replaceChildren();
    if (!found) option(select, desired ? '服务已失效，请重新选择' : '请选择已登录的 Codex 或配置 API', '');
    for (const p of readingProfiles) {
      option(select, (p.id==='codex' ? 'Codex' : p.label)+' · '+(p.model || '默认模型')+(p.configured===false?' · 未登录':''), p.id);
    }
    select.value = found?.id || '';
    updateSearch();
    const count = readingProfiles.filter(p=>p.id!=='codex').length;
    $('sharedApiStatus').textContent = count ? `有 ${count} 个可复用的翻译接口。阅读与检索服务会在调用前列出。` :
      '尚未配置共享 API。使用 Codex 登录时无需填写。';
    if (fill) {
      $('readingBackend').value = backend;
      searchOptions($('defaultSearchProvider'),options.searchProvider);
      for (const name of configFields) $(name).value = options[name] ?? '';
      const compatible = readingProfiles.find(p => p.id === 'openaicompatible');
      $('sharedEndpoint').value = compatible?.endpoint || ''; $('sharedModel').value = compatible?.model || '';
    }
    $('saveSharedApi').disabled = savingOptions;
    desk?.config({ options, profiles:readingProfiles, active:data.selected });
    describeDocument();
  }
  async function loadConfig(reset=false,fill=true) {
    const seq=++configSeq;
    try {
      const [data, capabilities] = await Promise.all([api('/api/reading/config'), api('/api/capabilities')]);
      if (seq!==configSeq) return;
      searchReady = capabilities.readingSearch === true && capabilities.fullPageImageReading === true;
      applyConfig(data,reset,fill);
      desk?.issue('阅读设置',false);
      return data;
    } catch (error) {
      if (seq!==configSeq) return;
      searchReady=false; startState(); $('sharedApiStatus').textContent=error.message;
      desk?.issue('阅读设置',true);
    }
  }
  function enableDefaults() {
    const ready = !!options && !!defaults && !savingBackend;
    for (const id of ['translationBackend','readingBackend','codexModel','saveModelBackend']) $(id).disabled = !ready;
  }
  async function loadCodex(reset=false) {
    const button = $('refreshCodex');
    if (button.disabled) return;
    button.disabled = true;
    try {
      const [data, backend, reading] = await Promise.all([api('/api/paper-chat/config'),api('/api/model-backend'),loadConfig(reset)]);
      account=data.codex || {}; defaults=backend.settings;
      $('codexAccountStatus').textContent = account.message || '尚未登录 Codex';
      $('loginCodex').hidden = account.authenticated === true;
      $('loginCodex').disabled = account.available === false || account.authenticated === true;
      $('codexInstallHelp').hidden = account.available !== false;
      $('translationBackend').value = defaults.translationBackend;
      desk?.config({account,defaults,detectedModel:''});
      if (!reading) return;
      const select = $('codexModel');
      select.replaceChildren(); option(select, '使用 Codex 默认模型', '');
      const saved = reading.options.codexModel || defaults.model || '';
      let models=[];
      if (account.available && account.authenticated) {
        try {
          models = (await api('/api/paper-chat/models?mode=codex')).models || [];
          const primary = models.find(m=>m.isDefault);
          if (primary) desk?.config({detectedModel:primary.model || primary.id});
        } catch (_) {feedback('backendFeedback','暂时无法读取模型列表，已保留原选择。',true);}
      }
      for (const m of models) option(select, m.displayName || m.model || m.id, m.model || m.id);
      if (saved && ![...select.options].some(item => item.value === saved)) option(select, saved, saved);
      select.value = saved;
      desk?.issue('模型设置', false);
    } catch (error) {
      $('codexAccountStatus').textContent = error.message; desk?.issue('模型设置',true);
    } finally {button.disabled=false;enableDefaults();}
  }
  async function loginCodex() {
    try {
      const result = await api('/api/paper-chat/login', post({}));
      const login = result.login || result;
      const info = $('codexLoginInfo'); info.replaceChildren(); info.hidden = false;
      info.append(document.createTextNode(login.message || '请完成 Codex 登录'));
      const address = login.verificationUri || login.verificationUrl;
      if (address) {
        const url = new URL(address);
        if (url.protocol === 'https:' && ['auth.openai.com', 'auth0.openai.com'].includes(url.hostname)) {
          const link = document.createElement('a'); link.href = address; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = ' 打开官方登录页面'; info.append(link);
        }
      }
      if (login.userCode) info.append(document.createTextNode(' 登录代码 ' + login.userCode));
      clearTimeout(loginPolling);
      const check = async () => {
        try {
          const response = await api('/api/paper-chat/login'), state = response.login || response;
          if (state.authenticated) { info.textContent = 'Codex 登录完成'; await loadCodex(); }
          else if (state.completed) { info.textContent = state.message || '登录未完成，请重试'; }
          else loginPolling = setTimeout(check, 3000);
        } catch (error) { info.textContent = error.message; }
      };
      if (!login.authenticated) loginPolling = setTimeout(check, 3000); else await loadCodex();
    } catch (error) { $('codexLoginInfo').textContent = error.message; $('codexLoginInfo').hidden = false; }
  }
  async function saveModelBackend() {
    if (savingBackend) return;
    savingBackend=true;enableDefaults();
    feedback('backendFeedback','正在保存…');
    let changed = false;
    try {
      const model = $('codexModel').value;
      const value = { translationBackend: $('translationBackend').value, model };
      const reading = {backend: $('readingBackend').value, codexModel:model};
      await api('/api/model-backend', post(value));
      changed = true; defaults = value; desk?.config({defaults});
      const data = await api('/api/reading/config', post(reading));
      applyConfig(data,true,false);
      feedback('backendFeedback','已保存，下一次任务生效。');
    } catch (error) {
      feedback('backendFeedback',(changed?'已保存翻译设置，阅读设置未保存。':'')+error.message,true);
    } finally {savingBackend=false;enableDefaults();}
  }
  async function saveConfig() {
    if (savingOptions) return;
    const data = {pdfProtocol:$('pdfProtocol').value,documentMode:$('documentMode').value,
      requestTimeout:Number($('requestTimeout').value), searchProvider:$('defaultSearchProvider').value};
    for (const name of ['inputPrice','outputPrice','unitCny']) data[name] = $(name).value.trim() === '' ? null : Number($(name).value);
    const endpoint=$('sharedEndpoint').value.trim(),model=$('sharedModel').value.trim(),key=$('sharedKey').value.trim();
    const compatible=readingProfiles.find(p=>p.id==='openaicompatible');
    if (endpoint || model || key) {
      if (!endpoint || !model) {
        $('apiConfiguration').open=true;
        return feedback('sharedFeedback','请同时填写服务地址和模型名称。',true);
      }
      if (key || endpoint!==compatible?.endpoint || model!==compatible?.model) Object.assign(data,{endpoint,model,apiKey:key});
    }
    for (const name of configFields) if ($(name).checkValidity?.()===false) {
      $(name).closest('details').open=true; $(name).reportValidity(); return;
    }
    savingOptions=true; $('saveSharedApi').disabled=true;
    feedback('sharedFeedback','正在保存…');
    try {
      const result=await api('/api/reading/config',post(data));
      $('sharedKey').value=''; applyConfig(result,false);
      feedback('sharedFeedback','共享 API 与阅读选项已保存。');
    } catch (error) {feedback('sharedFeedback',error.message,true);}
    finally {savingOptions=false; $('saveSharedApi').disabled=false;}
  }
  function describeDocument() {
    if (!currentDocument) {
      $('readingFileLabel').textContent='拖入或选择 PDF';
      $('readingDocumentInfo').textContent='选择文件只会在本机准备论文。';
      return;
    }
    const {filename,pages}=currentDocument;
    $('readingFileLabel').textContent=filename;
    const input = $('readingProvider').value === 'codex' ? '全部页面转为 144 dpi 图像，与完整提示词一起提交给 Codex。' :
      options?.documentMode === 'images' ? '全部页面转为整页图像，随完整提示词提交。' :
      options?.documentMode === 'pdf' ? '提交完整 PDF 和阅读提示词。' : '自动模式下 DeepSeek Flash 使用全部页面图像，其余 API 使用完整 PDF。';
    $('readingDocumentInfo').textContent=`共 ${pages} 页。${input}`;
  }
  function setURL(doc,job) {
    const url=new URL(location.href);
    for (const key of ['api','reading','readingJob']) url.searchParams.delete(key);
    if (doc) url.searchParams.set('reading',doc);
    if (job) url.searchParams.set('readingJob',job);
    url.hash='reading'; history.replaceState(null,'',url);
  }
  function resetView() {
    ++generation; clearTimeout(polling);
    currentJob=null; currentDocument=null; busy=submitting=cancelling=false;
    $('readingExisting').value=$('readingHistory').value='';
    if (window.MathJax?.typesetClear) window.MathJax.typesetClear([$('readingReport')]);
    $('readingReport').replaceChildren();
    for (const id of ['readingReport','usageDetail','readingProgress','downloadReading','exportReadingHtml']) $(id).hidden=true;
    $('readingIntro').hidden=false;
    $('readingSource').hidden=true;
    $('readingTrail').hidden=true;
    $('readingNext').textContent='本次使用'; $('readingAction').textContent='开始深度阅读';
    $('readingNoteStatus').textContent='从 Zotero 右键发起阅读，可自动将笔记保存到原论文下。';
    describeDocument(); startState(); status('');
    return generation;
  }
  function selectDocument(doc) {
    currentDocument=doc; describeDocument(); startState();
    $('readingNoteStatus').textContent=doc.zoteroTarget ? '完成后自动存为「'+(doc.zoteroTarget.title || '所选论文')+'」的子笔记。' :
      '独立导入的论文可下载笔记。从 Zotero 右键发起阅读可自动归档。';
  }
  async function prepare(file,existing) {
    if (!file && !existing) return;
    window.switchTab?.('reading'); const seq=resetView(); setURL();
    if (file && (!/\.pdf$/i.test(file.name) || file.size>50*1024*1024)) return status('请选择不超过 50 MB 的 PDF。','error');
    status('正在本机准备完整论文…');
    try {
      let request;
      if (file) { const form=new FormData(); form.append('file',file); request={method:'POST',body:form}; }
      else request=post({existingFile:existing});
      const result=await api('/api/reading/documents',request);
      if (generation!==seq) return;
      selectDocument(result.document);
      if (existing) $('readingExisting').value=existing;
      if (location.hash==='#reading') setURL(currentDocument.id);
      status('论文已就绪。核对模型后，点击「开始深度阅读」。');
    } catch (error) { if (generation===seq) status(error.message,'error'); }
  }
  const upload=file=>prepare(file,null);
  const readExisting=filename=>prepare(null,filename);
  async function loadExisting() {
    const select=$('readingExisting');
    try {
      const {files=[]}=await api('/translatedInfo');
      const previous=select.value;
      select.replaceChildren(); option(select, files.length?'选择本机 PDF':'文件库暂无 PDF','');
      for (const file of files) option(select,file.fileName,file.fileName);
      select.disabled=!files.length; select.value=files.some(item=>item.fileName===previous)?previous:'';
      desk?.files(files); desk?.issue('文件库',false);
    } catch (_) { select.disabled=true;desk?.issue('文件库',true); }
  }
  async function renderReport(markdown) {
    const report = $('readingReport');
    if (window.MathJax?.typesetClear) window.MathJax.typesetClear([report]);
    const formulas = [];
    const source = markdown.replace(/\$\$[\s\S]*?\$\$|\$(?:\\.|[^$\\\n])+\$/g, match => {
      const index = formulas.push(match) - 1; return `ZOTEROMATHPLACEHOLDER${index}END`;
    });
    report.innerHTML = DOMPurify.sanitize(marked.parse(source), { USE_PROFILES: { html: true }, FORBID_TAGS: ['img', 'style', 'svg', 'math', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'video', 'audio', 'source', 'link', 'meta'], FORBID_ATTR: ['style','class','id','name','srcset','src'] });
    const walker = document.createTreeWalker(report, NodeFilter.SHOW_TEXT), nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      if (!node.textContent.includes('ZOTEROMATHPLACEHOLDER')) continue;
      node.textContent = node.textContent.replace(/ZOTEROMATHPLACEHOLDER(\d+)END/g, (_, index) => formulas[Number(index)] || '');
    }
    report.querySelectorAll('a').forEach(link => { link.rel = 'noopener noreferrer'; link.target = '_blank'; });
    report.hidden = false;
    if (window.MathJax?.startup?.promise) await window.MathJax.startup.promise;
    if (window.MathJax?.typesetPromise) await window.MathJax.typesetPromise([report]);
  }
  function describeUsage(job) {
    const details=[job.provider,job.model];
    const search=job.webResearch;
    const tokens=window.KinboActivity?.tokens || (()=>'未提供');
    const count=value=>Number.isFinite(value)?value.toLocaleString('zh-CN')+' 次':'未提供';
    details.push('阅读请求 '+count(job.apiCalls),'检索请求 '+count(job.searchApiCalls));
    if (job.apiCalls!==0) details.push('阅读 token '+tokens(job.usage,job.usageComplete));
    if (search?.protocol==='deepseek') details.push('DeepSeek 搜索工具按请求计费');
    else if (search?.model || job.searchService) details.push('检索服务 '+(search?.model || job.searchService));
    if (search?.usage && Object.keys(search.usage).length) details.push('检索 token '+tokens(search.usage,search.usageComplete));
    if (Number.isFinite(job.estimatedReadingTokenCny)) details.push(`阅读 token 估算 ${job.estimatedReadingTokenCny.toFixed(4)} 元，检索费用另计`);
    else if (Number.isFinite(job.estimatedCny)) details.push(`原记录估算 ${job.estimatedCny.toFixed(4)} 元`);
    $('readingUsage').textContent=details.filter(Boolean).join(' · ');
    $('usageDetail').hidden=false;
  }
  function noteStatus(job) {
    if (!job.zoteroTarget) return '这次阅读未关联 Zotero 条目。生成后可以下载笔记。';
    if (['failed','cancelled','interrupted'].includes(job.state) && !job.markdown) return '尚未生成子笔记，请查看任务状态。';
    const title=job.zoteroTarget.title || '所选论文';
    if (job.noteState==='saved') return '已存入「'+title+'」的子笔记。';
    if (job.noteState==='error') return job.noteError || '尚未保存子笔记。请保持 Zotero 开启并检查资料库权限。';
    if (job.noteState==='pending') return '等待 Zotero 将笔记保存到「'+title+'」，请保持 Zotero 开启。';
    return '阅读完成后会自动保存到「'+title+'」的子笔记中。';
  }
  async function showJob(job,seq) {
    if (seq!==generation) return;
    const changed=currentJob?.id!==job.id || currentJob?.markdown!==job.markdown;
    currentJob=job; busy=job.state==='running'; submitting=cancelling=false; startState();
    $('readingIntro').hidden=true;
    $('readingNext').textContent=busy?'下次阅读设置':'再次阅读使用';
    $('readingAction').textContent=busy?'正在阅读':'重新开始阅读';
    $('readingSource').hidden=false;
    const source=[job.backend==='codex'?'Codex':job.provider,job.model].filter(Boolean).join(' · ');
    $('readingSource').textContent=source?'本次模型 · '+source:'本次未记录模型';
    desk?.readingTrail(job,currentDocument);
    $('readingHistory').value=job.id || '';
    $('readingProgress').value=job.progress ?? 0; $('readingProgress').hidden=!busy;
    status(job.message || job.filename || '', ['failed','partial','interrupted'].includes(job.state)?'error':job.state==='completed'?'success':'');
    describeUsage(job); $('readingNoteStatus').textContent=noteStatus(job);
    $('downloadReading').hidden=!job.markdown;
    $('exportReadingHtml').hidden=!job.markdown;
    if (job.id) {
      const {markdown, ...metadata}=job;
      desk?.updateReading(metadata);
      if (location.hash==='#reading') setURL(currentDocument?.id,job.id);
    }
    if (job.markdown) {
      $('downloadReading').href=`/api/reading/jobs/${job.id}/download`;
      if (changed) {
        $('exportReadingHtml').disabled=true;
        try { await renderReport(job.markdown); }
        catch (_) {
          if (seq===generation) {
            $('readingReport').textContent=job.markdown; $('readingReport').hidden=false;
            desk?.toast('公式暂时无法排版，已保留笔记原文。',true);
          }
        } finally {if(seq===generation) $('exportReadingHtml').disabled=false;}
      }
    }
    if (seq!==generation) return;
    clearTimeout(polling);
    if (busy || ['pending','error'].includes(job.noteState)) polling=setTimeout(()=>pollJob(job.id,seq),busy?1400:5000);
    else await loadHistory();
  }
  async function pollJob(id,seq) {
    if (generation!==seq) return;
    try {
      const {job}=await api('/api/reading/jobs/'+id);
      if (seq!==generation || cancelling) return;
      await showJob(job,seq);
    } catch (error) {
      if (seq!==generation) return;
      if (busy) {
        status('暂时无法读取进度，将自动重试。可在任务记录中核对。','error');
        polling=setTimeout(()=>pollJob(id,seq),4500);
      } else {startState();status(error.message+'，可刷新阅读记录查看结果。','error');}
    }
  }
  async function openJob(id,doc) {
    if (!id && !doc) return;
    window.switchTab?.('reading');
    const seq=resetView();
    status('正在读取本机记录…');
    try {
      if (id && !/^[a-f0-9]{32}$/.test(id)) throw new Error('无效的阅读记录编号');
      const job=id?(await api('/api/reading/jobs/'+id)).job:null;
      if (seq!==generation) return;
      const documentId=job?job.documentId:doc;
      if (documentId) {
        try {
          const result=await api('/api/reading/documents/'+encodeURIComponent(documentId));
          if (seq!==generation) return;
          selectDocument(result.document);
        } catch (error) { if (!job) throw error; }
      }
      if (seq!==generation) return;
      if (location.hash==='#reading') setURL(currentDocument?.id,id);
      if (job) await showJob(job,seq);
      else status('论文已就绪。核对模型后，点击「开始深度阅读」。');
    } catch (error) { if (seq===generation) status(error.message,'error'); }
  }
  async function fromURL() {
    const params=new URL(location.href).searchParams;
    if (params.get('readingJob') || params.get('reading')) await openJob(params.get('readingJob'),params.get('reading'));
  }
  async function startReading() {
    if ($('startReading').disabled || !currentDocument || busy || submitting) return;
    const job={documentId:currentDocument.id, provider:$('readingProvider').value};
    const seq=generation;
    submitting=true;startState();clearTimeout(polling);
    try {
      if (job.provider!=='codex') {
        job.searchProvider=$('readingSearchProvider').value;
        const plan=await api('/api/reading/preview',post(job));
        if (seq!==generation) return;
        if (plan.backend!=='api' || !plan.confirmationId || !plan.message) throw new Error('无法核对本次阅读与检索 API，请刷新后重试');
        if (job.documentId!==currentDocument.id || job.provider!==$('readingProvider').value ||
            job.searchProvider!==$('readingSearchProvider').value) throw new Error('论文或模型已变化，请重新开始阅读');
        const approved = desk?.confirmAPI ? await desk.confirmAPI(currentDocument.filename,plan.message) : window.confirm(plan.message);
        if (seq!==generation) return;
        if (!approved) {
          submitting=false;startState();status('已取消本次阅读，未调用 API。');return;
        }
        if (job.provider!==$('readingProvider').value || job.searchProvider!==$('readingSearchProvider').value) {
          throw new Error('模型选择已变化，请重新核对。');
        }
        job.apiConfirmation=plan.confirmationId;
      }
      status('正在提交阅读任务…');
      const result=await api('/api/reading/jobs',post(job));
      if (seq!==generation) {await loadHistory();return;}
      currentJob=null; $('readingReport').hidden=true; $('readingReport').replaceChildren();
      await showJob(result.job,seq);
    } catch (error) {
      if (generation===seq) {busy=submitting=false;startState();status(error.message,'error');}
    }
  }
  async function cancelReading() {
    if (!currentJob || !busy || cancelling || currentJob.cancelRequested) return;
    const seq=generation; cancelling=true;startState();clearTimeout(polling);
    try {
      const result=await api('/api/reading/jobs/'+currentJob.id+'/cancel',post({clientID:currentJob.zoteroTarget?.clientID}));
      await showJob(result.job,seq);
    } catch (error) {
      if (generation!==seq) return;
      cancelling=false;startState();status(error.message,'error');
      polling=setTimeout(()=>pollJob(currentJob.id,seq),3000);
    }
  }
  async function loadHistory() {
    const seq=++historySeq;
    try {
      const data=await api('/api/reading/jobs?summary=1'),select=$('readingHistory');
      if (seq!==historySeq) return;
      const labels=window.KinboActivity?.statuses || {};
      const signature=JSON.stringify(data.jobs.map(job=>[job.id,job.filename,job.state]));
      if (select._signature!==signature) {
        select._signature=signature;
        select.replaceChildren();option(select,'查看已有阅读记录','');
        for (const job of data.jobs) option(select,`${job.filename} · ${labels[job.state] || job.state}`,job.id);
        select.value=currentJob?.id || '';
      }
      desk?.readings(data.jobs);
    } catch (_) {desk?.issue('阅读记录',true);}
  }
  function exportHtml() {
    if (!currentJob?.markdown) return;
    const css = `.report{max-width:960px;margin:48px auto;padding:0 28px;font:16px/1.95 system-ui;color:#243447}h2{margin-top:32px}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:8px}mjx-container{max-width:100%;overflow:auto}pre{white-space:pre-wrap}`;
    const blob = new Blob([`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>论文深度阅读</title><style>${css}</style><article class="report">${$('readingReport').innerHTML}</article></html>`], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = (currentJob.filename || 'paper').replace(/\.pdf$/i, '') + '.深度阅读.html'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  function refresh() {
    return Promise.allSettled([layout(),loadCodex(),loadExisting(),loadHistory()]);
  }
  window.KinboReading={upload,readExisting,openJob,loadHistory,loadExisting,refresh,fromURL};
  window.addEventListener('load',async()=>{
    $('preserveColumns').addEventListener('change',()=>layout(true));
    $('mathMode').addEventListener('change',()=>layout(true));
    $('readingProvider').addEventListener('change',()=>{
      selectedProvider=$('readingProvider').value;updateSearch();describeDocument();
    });
    $('readingSearchProvider').addEventListener('change',()=>{selectedSearch=$('readingSearchProvider').value;});
    $('loginCodex').addEventListener('click',loginCodex);
    $('refreshCodex').addEventListener('click',()=>loadCodex());
    $('saveModelBackend').addEventListener('click',saveModelBackend);
    $('saveSharedApi').addEventListener('click',saveConfig);
    $('refreshSharedApi').addEventListener('click',()=>loadConfig());
    $('readingFile').addEventListener('change',event=>upload(event.target.files[0]));
    $('readingExisting').addEventListener('change',event=>readExisting(event.target.value));
    $('readingHistory').addEventListener('change',event=>openJob(event.target.value));
    $('startReading').addEventListener('click',startReading);
    $('cancelReading').addEventListener('click',cancelReading);
    $('exportReadingHtml').addEventListener('click',exportHtml);
    startState();describeDocument();
    await Promise.all([refresh(),fromURL()]);
  });
})();
