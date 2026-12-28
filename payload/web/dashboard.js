/* SPDX-License-Identifier: AGPL-3.0-only */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const all = (selector,root=document) => [...root.querySelectorAll(selector)];
  const {icon,diagram,layout} = window.KinboIcons;
  const A = window.KinboActivity;
  const pages = {home:'工作台',tasks:'任务记录',files:'文件库',reading:'深度阅读',models:'模型与用量',layout:'翻译与排版',help:'服务与帮助'};
  const state = { page:'home', recent:'all', taskFilter:'all', taskPage:1, filePage:1, history:[], tasks:[],
    readings:[], chats:[], files:[], activity:[], profiles:[], account:null, options:null, defaults:null, client:null,
    capabilities:{}, server:{}, connected:null, readingLoaded:false, expanded:'', detectedModel:'', snapshot:null };
  const storage = {
    get(key,fallback='') { try { return localStorage.getItem(key) ?? fallback; } catch (_) {return fallback;} },
    set(key,value) { try { localStorage.setItem(key,value); return true; } catch (_) {return false;} },
    remove(key) { try { localStorage.removeItem(key); } catch (_) { /* Privacy mode */ } },
  };
  const loading = new Set(), problems = new Map();
  let toastTimer;
  function toast(message,fail=false) {
    clearTimeout(toastTimer);
    $('toast').classList.toggle('error',fail); $('toast').textContent=message; $('toast').hidden=false;
    toastTimer=setTimeout(()=>{ $('toast').hidden=true; },fail?5600:3000);
  }
  function issue(label,failed) {
    if (failed) problems.set(label,true); else problems.delete(label);
    if (failed && label==='阅读记录' && !state.readingLoaded) { state.readingLoaded=true; renderTasks(true); }
    $('loadWarning').textContent = problems.size ? '暂时无法读取'+[...problems.keys()].join('、')+'。请刷新重试。' : '';
    $('loadWarning').hidden = !problems.size || state.connected===false;
  }
  async function json(path,body) {
    const request = await fetch(path,{cache:'no-store',...(body && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),
      signal:AbortSignal.timeout(15000)});
    if (!request.ok) throw new Error('无法读取本机服务');
    const result=await request.json();
    if (result.status==='error') throw new Error(result.message);
    return result;
  }
  function node(tag,cls,text) {
    const el=document.createElement(tag);
    if (cls) el.className=cls;
    if (text!=null) el.textContent=text;
    return el;
  }
  function block(cls,...children) { const el=node('div',cls); el.append(...children); return el; }
  function button(text,glyph,callback,cls='text-button') {
    const el=node('button',cls,text); el.type='button';
    if (glyph) el.prepend(icon(glyph));
    el.addEventListener('click',callback); return el;
  }
  function date(value,full=false) {
    const time=A.stamp(value);
    if(!time) return '未记录';
    const d=new Date(time), now=new Date(), pad=n=>String(n).padStart(2,'0');
    const hm=pad(d.getHours())+':'+pad(d.getMinutes());
    if (full) return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+' '+hm+':'+pad(d.getSeconds());
    if(d.toDateString()===now.toDateString()) return '今天 '+hm;
    now.setDate(now.getDate()-1);
    return d.toDateString()===now.toDateString()?'昨天 '+hm:pad(d.getMonth()+1)+'/'+pad(d.getDate())+' '+hm;
  }
  function factList(list, entries) {
    list.replaceChildren();
    for (const [title,value] of entries) {
      if(value==null || value==='') continue;
      list.append(block('',node('dt','',title),node('dd','',value)));
    }
    return list;
  }
  function timeLabel(value) {
    const label=node('time','',date(value)); label.title=date(value,true);
    if (value) label.dateTime=value; return label;
  }
  function titles(el) {
    el.querySelectorAll('.identity b,.model-line b,.model-line small,.clip').forEach(child=>{child.title=child.textContent;});
    return el;
  }
  function empty(glyph,title,body,action) {
    const el=block('empty',block('empty-mark',icon(glyph)),node('b','',title),node('p','',body));
    if(action) el.append(action); return el;
  }
  function updateDate() {
    const d=new Date();
    $('today').textContent=d.toLocaleDateString('zh-CN',{month:'long',day:'numeric'})+'　'+d.toLocaleDateString('zh-CN',{weekday:'long'});
    $('today').dateTime=d.toLocaleDateString('sv-SE');
  }
  function setPage(page,navigate=true) {
    if(page==='history') page='tasks';
    if(!Object.hasOwn(pages,page)) page='home';
    state.page=page;
    if(navigate && location.hash!=='#'+page) {
      const url=new URL(location.href); url.hash=page;
      if(page!=='reading') for(const key of ['reading','readingJob','api']) url.searchParams.delete(key);
      history.pushState(null,'',url);
    }
    for(const el of all('[data-page]')) el.hidden=el.dataset.page!==page;
    for(const link of all('nav a,.rail-end > a:not(.server-status)')) {
      if(link.hash==='#'+page) link.setAttribute('aria-current','page'); else link.removeAttribute('aria-current');
    }
    $('viewTitle').textContent=pages[page]; document.title=pages[page]+' · Kinbo';
    closeNav(); closeTheme();
    if(page==='tasks'||page==='home') renderTasks(true);
    if(page==='files') {renderFiles(); refreshFiles();}
    if(page==='help') renderService();
    if(page==='models') renderUsage();
    if(page==='layout') drawLayout();
    if(navigate) $('content').focus({preventScroll:true});
    window.scrollTo(0,0);
  }
  window.switchTab=setPage;
  function closeNav() {
    document.body.classList.remove('nav-open'); $('navBackdrop').hidden=true;
    $('navOpen').setAttribute('aria-expanded','false'); $('content').inert=false;
  }
  $('navOpen').onclick=()=>{
    document.body.classList.add('nav-open'); $('navBackdrop').hidden=false;
    $('navOpen').setAttribute('aria-expanded','true'); $('content').inert=true; $('navClose').focus();
  };
  $('navClose').onclick=$('navBackdrop').onclick=()=>{closeNav();$('navOpen').focus();};
  matchMedia('(max-width:980px)').addEventListener('change',closeNav);
  document.addEventListener('click',event=>{
    const link=event.target.closest('a[href^="#"]');
    if (link && Object.hasOwn(pages,link.hash.slice(1)) && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      event.preventDefault(); setPage(link.hash.slice(1));
    }
    const dest=event.target.closest('[data-view]');
    if(dest) setPage(dest.dataset.view);
  });
  window.addEventListener('popstate',()=>{ setPage(location.hash.slice(1),false); if(state.page==='reading') window.KinboReading?.fromURL(); });
  const dark = matchMedia('(prefers-color-scheme:dark)');
  function theme(value) {
    const effective=value==='system'?(dark.matches?'dark':'light'):value;
    document.documentElement.dataset.theme=value; document.documentElement.dataset.effective=effective;
    $('themeBtn').replaceChildren(icon(effective==='dark'?'moon':'sun'));
    $('themeBtn').title='外观 · '+({system:'跟随系统',light:'浅色',dark:'深色'}[value]||'跟随系统');
    for(const btn of all('[data-theme-value]')) btn.setAttribute('aria-pressed',String(btn.dataset.themeValue===value));
  }
  function closeTheme() { $('themeMenu').hidden=true; $('themeBtn').setAttribute('aria-expanded','false'); }
  $('themeBtn').onclick=()=>{ $('themeMenu').hidden=!$('themeMenu').hidden; $('themeBtn').setAttribute('aria-expanded',String(!$('themeMenu').hidden)); };
  document.addEventListener('click',e=>{if(!e.target.closest('#themeBtn,#themeMenu')) closeTheme();});
  for(const btn of all('[data-theme-value]')) btn.onclick=()=>{
    storage.set('kinbo.theme',btn.dataset.themeValue); theme(btn.dataset.themeValue); closeTheme(); $('themeBtn').focus();
  };
  dark.addEventListener('change',()=>theme(storage.get('kinbo.theme','system')));
  theme(storage.get('kinbo.theme','system'));

  // Submit only via the reading controller. A drop is a local import, never permission to generate.
  for (const b of all('[data-upload],#homeUpload')) b.onclick=()=>{
    $('readingFile').value=''; $('readingFile').click();
  };
  for (const zone of all('[data-drop]')) {
    zone.addEventListener('dragover',e=>{e.preventDefault(); zone.classList.add('drag');});
    zone.addEventListener('dragleave',e=>{if(!zone.contains(e.relatedTarget)) zone.classList.remove('drag');});
    zone.addEventListener('drop',e=>{
      e.preventDefault(); zone.classList.remove('drag');
      if(e.dataTransfer.files.length!==1) return toast('请一次选择一篇 PDF。',true);
      window.KinboReading?.upload(e.dataTransfer.files[0]);
    });
  }
  window.addEventListener('dragover',event=>{if(event.dataTransfer.types.includes('Files')) event.preventDefault();});
  window.addEventListener('drop',event=>{if(event.dataTransfer.types.includes('Files')) event.preventDefault();});

  function route(id,backend,text,description) {
    const el=$(id);
    el.dataset.mode=backend; el.textContent=text; el.title=description || text;
  }
  function renderRoutes() {
    const {client,account,defaults,options,profiles}=state;
    const ready=account?.authenticated;
    $('homeAccount').textContent=ready?'Codex 已登录':account?'Codex 未登录':'检查登录中';
    $('homeAccount').classList.toggle('signed',!!ready);
    const codexLabel=(value,chat=false)=>'Codex · '+(ready ? A.model(value)||(!chat && account.configuredModel)||state.detectedModel||'默认模型' : account?'未登录':'检查登录中');
    const apiLabel=(model,provider)=>'API · '+(model || A.service(provider) || '未配置');
    const saved=profiles.find(p=>p.id===state.active && p.id!=='codex')||profiles.find(p=>p.id!=='codex');
    if(defaults?.translationBackend==='codex') route('routeTranslation','codex',codexLabel(defaults.model));
    else if(!defaults) route('routeTranslation','unknown','等待配置');
    else if(client?.service) {
      const free=['bing','google','siliconflowfree'].includes(client.service);
      route('routeTranslation',free?'free':'api',free?A.service(client.service):apiLabel(client.model,client.service),
        '跟随 Zotero · '+A.service(client.service)+(client.model?' · '+client.model:''));
    } else route('routeTranslation','unknown','跟随 Zotero','打开 Zotero 后可核对翻译服务');
    if(options?.backend==='codex') route('routeReading','codex',codexLabel(options.codexModel));
    else if(!options) route('routeReading','unknown','等待配置');
    else route('routeReading','api',apiLabel(client?.readingModel||saved?.model,client?.readingService||saved?.label),
      'Zotero 右键阅读默认设置，网页阅读可单独选择');
    if(!client) route('routeChat','unknown','在阅读器中设置');
    else if(client.chatMode==='codex') route('routeChat','codex',codexLabel(client.chatModel,true));
    else if(client.chatMode==='api') route('routeChat','api','API · 侧栏选择','由 Zotero 论文对话侧栏选择服务');
    else route('routeChat','unknown','在阅读器中设置');
    const label=client?'Zotero 已连接':'Zotero 未连接';
    $('clientLabel').textContent=client?label:state.snapshot?'Zotero 未连接':'检查 Zotero';
    $('clientStatus').classList.toggle('connected',!!client);
    $('clientStatus').title=client?'Kinbo '+client.version+' · 查看服务':'打开 Zotero 后自动连接 · 查看服务';
  }
  function config(data) {
    Object.assign(state,data); renderRoutes(); renderService();
    $('profileList').replaceChildren();
    for(const profile of state.profiles.filter(p=>p.id!=='codex')) {
      $('profileList').append(block('profile-row',icon('link'),node('b','',profile.label),node('span','',profile.model)));
    }
  }
  function renderService() {
    const {client,server,capabilities,account}=state;
    const onOff=v=>typeof v!=='boolean'?null:v?'已启用':'已关闭';
    factList($('serviceInfo'),[
      ['服务地址',location.origin],['Kinbo 后台',capabilities.version||'正在检查'],
      ['Zotero 插件',client?.version?'Kinbo '+client.version:'尚未收到本机插件状态'],
      ['Codex 登录',account?.message||'正在检查'],['上游服务',server.version],
      ['翻译环境',server.enable_venv?'独立环境 · '+server.env_tool:server.version?'系统环境':null],
      ['自动启动',capabilities.windowsAutostart?.message],['下载镜像',server.enable_mirror?server.mirror_source:onOff(server.enable_mirror)],
      ['跳过依赖安装',onOff(server.skip_install)],['独立 winexe',onOff(server.enable_winexe)],
    ]);
    $('connectionHelp').textContent=client?'已收到插件状态，关闭 Zotero 后工作台仍可使用。':
      '打开 Zotero，检查 Kinbo 中的服务地址是否为 '+location.origin+'。插件启动后稍等片刻即可核对连接。';
  }
  function renderUsage() {
    const root=$('usageBreakdown');
    const items=state.activity.filter(t=>t.backend!=='local');
    const signature=JSON.stringify(items.map(t=>[t.backend,t.usage,t.searchUsage,t.usageComplete,t.searchComplete,t.searchCalls,t.calls,t.searchState]));
    if(root._signature===signature) return;
    root._signature=signature; root.replaceChildren();
    $('apiHistory').hidden=!items.some(t=>t.backend==='api');
    for(const [type,glyph] of [['codex','terminal'],['api','link'],['free','languages'],['unknown','help']]) {
      const records=items.filter(t=>t.backend===type), count=records.length;
      if(!count&&['unknown','free'].includes(type)) continue;
      const row=button('',glyph,()=>showBackend(type),'usage-line');
      row.append(node('span','',A.backends[type]),node('b','',count+' 个任务'),icon('right'));
      row.disabled=!count;
      const summary=A.usageSummary(records);
      if(summary.total) {
        const totals=summary.reported?'输入 '+summary.input.toLocaleString('zh-CN')+' · 输出 '+summary.output.toLocaleString('zh-CN'):'未提供';
        row.append(node('small','',totals+'  /  '+summary.reported+' 项有统计'));
      }
      root.append(row);
    }
    root.append(node('p','',items.length?'包含已发起的失败与中断任务。token 仅汇总阅读、检索和对话中统计完整的部分，不含翻译。':'此工作台还没有模型使用记录。'));
  }

  const taskIcons={translation:'languages',reading:'read',chat:'chat',file:'document'};
  function identity(kind,title,subtitle) {
    const mark=node('span','type-icon '+kind); mark.append(icon(taskIcons[kind]));
    const copy=node('span'); copy.append(node('b','',title),node('small','',subtitle));
    const el=node('span','identity'); el.append(mark,copy); return el;
  }
  function status(item) {
    const el=node('span','state '+item.state);
    const value=A.statuses[item.state]||'未记录';
    if(item.state==='running' && Number.isFinite(item.progress)) {
      const progress=Math.min(100,Math.max(0,Math.round(item.progress)));
      const strip=node('span','run-meter');
      el.append(value,node('span','',progress+'%'));
      const meter=node('progress'); meter.max=100; meter.value=progress; meter.setAttribute('aria-label',item.label+'进度');
      strip.append(el,meter); return strip;
    }
    el.append(icon(item.state==='completed'?'check':['running','cancelled'].includes(item.state)?'clock':'alert'),value);
    return el;
  }
  function labels(cls,names) { return block('entry list-label '+cls,...names.map(text=>node('span','',text))); }
  function taskEntry(item) {
    const row=button('',null,()=>inspect(item),'entry task-entry');
    row.dataset.key=item.key;
    const [provider,model]=A.description(item);
    const extra=item.state==='running' && item.message ? item.message :
      item.kind==='reading' && item.noteState==='saved'?'已存入 Zotero':
      item.kind==='reading' && item.noteState==='error'?'笔记待保存':
      item.kind==='translation'&&item.files?.length?item.files.length+' 份文件':
      item.kind==='chat'&&item.sources?item.sources+' 个来源':A.duration(item);
    const modelLabel=node('span','model-line');
    modelLabel.append(node('b','',provider)); if(model) modelLabel.append(node('small','',model));
    row.append(identity(item.kind,item.title,item.label+(extra?' · '+extra:'')),modelLabel,status(item),timeLabel(item.created),icon('right'));
    return titles(row);
  }
  function firstUse() {
    function way(type,title,info) {
      const graphic=node('span','diagram'); graphic.innerHTML=diagram(type);
      return block('',graphic,block('',node('h3','',title),node('p','',info)));
    }
    return block('first-use',way('translation','从 Zotero 开始翻译','右键论文，在 Kinbo 菜单选择翻译或双语对照。进度与生成的文件会显示在这里。'),
      node('span','divider'),way('chat','在阅读器中提问','打开论文，点击工具栏的 Kinbo 对话。也可以选中一段原文，直接针对选文提问。'));
  }
  function pager(el,total,key,render) {
    el.replaceChildren(); const max=Math.max(1,Math.ceil(total/12));
    const page=state[key]=Math.max(1,Math.min(max,state[key]));
    if(max>1) {
      const prev=button('上一页','left',()=>{state[key]--; render(true); window.scrollTo(0,0);},'secondary');
      const next=button('下一页',null,()=>{state[key]++; render(true); window.scrollTo(0,0);},'secondary'); next.append(icon('right'));
      prev.disabled=page<=1; next.disabled=page>=max;
      el.append(prev,node('span','',page+' / '+max),next);
    }
    return (page-1)*12;
  }
  function filterButtons(host,current,source,counts=false) {
    for(const btn of all('button',host)) {
      btn.setAttribute('aria-pressed',String(btn.dataset.filter===current));
      if(counts) {
        let num=btn.querySelector('span');
        if(!num) {num=node('span');btn.append(num);}
        num.textContent=source.filter(t=>A.matches(t,btn.dataset.filter)).length;
      }
    }
  }
  function activityChanged() {
    state.activity=A.collect(state.history,state.tasks,state.readings,state.chats);
    const running=state.activity.filter(item=>item.state==='running').length;
    $('taskBadge').textContent=running; $('taskBadge').hidden=!running;
    renderTasks(); renderUsage();
    if($('inspector').open && state.expanded) {
      const item=state.activity.find(entry=>entry.key===state.expanded);
      if(item) inspect(item,true);
    }
  }
  function renderTasks(force=false) {
    if(!['home','tasks'].includes(state.page)) return;
    const recent=state.page==='home', el=recent?$('recent'):$('historyList');
    const filter=recent?state.recent:state.taskFilter, filterEl=recent?$('recentFilter'):$('taskFilter');
    const type=$('taskType').value, backend=$('taskBackend').value;
    const base=recent?state.activity:state.activity.filter(i=>(type==='all'||i.kind===type)&&(backend==='all'||i.backend===backend)&&A.matchesText(i,$('taskSearch').value));
    if(recent) {
      const initial=state.readingLoaded&&!state.activity.length&&!problems.has('阅读记录')&&!problems.has('翻译记录');
      $('recentTitle').textContent=initial?'开始使用':'近期任务';
      $('noTasks').hidden=!initial; $('recentFilter').hidden=initial;
      $('allRecent').hidden=initial;
    }
    filterButtons(filterEl,filter,base,!recent);
    const selected=base.filter(i=>A.matches(i,filter));
    A.sort(selected,recent?'running':$('taskSort').value);
    const offset=recent?0:pager($('taskPager'),selected.length,'taskPage',renderTasks);
    const list=selected.slice(offset,offset+(recent?5:12));
    const signature=JSON.stringify([state.readingLoaded,filter,base.length,state.activity.length,list]);
    if(!force && signature===el._signature) return;
    el._signature=signature;
    const active=el.contains(document.activeElement)?document.activeElement.dataset.key:null;
    el.replaceChildren();
    if(list.length) {
      el.append(labels('task-entry',['论文与任务','模型来源','状态','发起时间','']),...list.map(taskEntry));
      if(active) all('[data-key]',el).find(row=>row.dataset.key===active)?.focus({preventScroll:true});
    } else if(!state.readingLoaded) el.append(node('div','loading','正在读取任务…'));
    else if(!state.activity.length && (problems.has('阅读记录')||problems.has('翻译记录'))) {
      el.append(empty('alert','未能完整加载任务','检查后台连接后重试。',button('刷新','refresh',()=>refreshAll(true))));
    }
    else if(recent && !state.activity.length && filter==='all') el.append(firstUse());
    else {
      const initial=!state.activity.length && filter==='all';
      const title=filter==='running'?'没有进行中的任务':filter==='attention'?'没有需要处理的任务':initial?'还没有任务记录':'没有匹配的记录';
      el.append(empty(filter==='attention'?'check':'tasks',title,initial?'从 Zotero 发起翻译，或在工作台导入一篇论文。':'切换筛选条件可查看其他任务。',
        button(initial?'新建深度阅读':'查看全部',null,()=>{if(initial) setPage('reading'); else resetTasks();})));
    }
  }
  function resetTasks() {
    $('taskSearch').value=''; $('taskType').value='all'; $('taskBackend').value='all';
    state.taskFilter='all'; state.recent='all'; state.taskPage=1;
    renderTasks(true);
  }
  function showBackend(mode) {
    resetTasks(); $('taskBackend').value=mode; setPage('tasks');
  }
  $('apiHistory').onclick=()=>showBackend('api');
  for(const [id,key] of [['recentFilter','recent'],['taskFilter','taskFilter']]) {
    for(const btn of all('button',$(id))) btn.onclick=()=>{state[key]=btn.dataset.filter;state.taskPage=1;renderTasks(true);};
  }
  for(const id of ['taskSearch','taskSort','taskType','taskBackend']) $(id).addEventListener('input',()=>{state.taskPage=1;renderTasks(true);});
  function downloadUrl(file) {return '/translatedFile/'+encodeURIComponent(file);}
  function preview(file) {
    $('pdfModalTitle').textContent=file; $('previewDownload').href=downloadUrl(file);
    $('pdfFrame').src=downloadUrl(file)+'?preview=true'; $('pdfModal').showModal();
  }
  $('pdfModal').onclose=()=>{$('pdfFrame').src='about:blank';};
  function fileActions(file) {
    const link=node('a','text-button','下载'); link.prepend(icon('download')); link.href=downloadUrl(file); link.download=file;
    const read=button('阅读','read',()=>{ if($('inspector').open) $('inspector').close(); window.KinboReading?.readExisting(file); });
    read.title='使用此 PDF 准备深度阅读';
    return block('file-actions',button('预览','preview',()=>preview(file)),link,read);
  }
  function inspect(item,update=false) {
    const el=$('detailBody'); if(!update) $('inspector').scrollTop=0;
    const signature=JSON.stringify(item); if(update && el._signature===signature) return;
    el._signature=signature; state.expanded=item.key;
    const desc=A.description(item), cfg=item.config || {};
    el.replaceChildren(node('h3','',item.title),status(item));
    if (item.message) el.append(node('p',A.attention(item)?'error':'muted',item.message));
    const list=[
      ['任务类型',item.label],['模型来源',desc.filter(Boolean).join(' · ')],['发起时间',date(item.created,true)],
      [item.state==='running'?'已经用时':'处理用时',A.duration(item)],['引擎',item.engine],
    ];
    if(item.kind==='translation') {
      const yesNo=v=>typeof v==='boolean'?(v?'开启':'关闭'):null;
      if(cfg.services?.length) list.push(['已确认的 API',cfg.services.join('\n')]);
      const output={mono:'纯译文',dual:'双语对照','dual-cut':'双语裁剪','mono-cut':'译文裁剪',compare:'左右对照','crop-compare':'裁剪对照'};
      list.push(['翻译方向',[cfg.sourceLang,cfg.targetLang].filter(Boolean).join(' → ')],
        ['输出类型',cfg.outputTypes?.map(k=>output[k]||k).join('、')],['双语模式',({LR:'左右并排',TB:'交替分页'})[cfg.dualMode]],
        ['OCR',yesNo(cfg.ocr)],['去水印',yesNo(cfg.noWatermark)],['跳过末页',cfg.skipLastPages],['每秒请求数',cfg.qps],
        ['并发池',cfg.poolSize===0?'跟随每秒请求数':cfg.poolSize],['线程数',cfg.threadNum],['BabelDOC',yesNo(cfg.babeldoc)]);
    } else {
      if(item.kind==='reading') list.push(['输入方式',({images:item.pages?'全部 '+item.pages+' 页图像':'全部页面图像',pdf:'完整 PDF'})[item.mode]],['联网核验',item.retrieval],
        ['检索结果',({verified:'已核验',running:'检索中',failed:'失败',pending:'等待检索',not_started:'尚未开始'})[item.searchState]],
        ['阅读请求',item.calls],['检索请求',item.searchCalls],['自动续写',item.continuations],
        ['子笔记',({saved:'已存入 Zotero',pending:'等待归档',error:'保存失败',waiting:'等待阅读完成'})[item.noteState]]);
      else if(item.search) list.push(['联网核验','已执行']);
      list.push(['网页来源',item.sources],['生成 token',item.calls===0?'未发起阅读请求':A.tokens(item.usage,item.usageComplete)]);
      if(item.searchCalls || item.searchUsage) list.push(['检索 token',A.tokens(item.searchUsage,item.searchComplete)]);
      if(Number.isFinite(item.price)) list.push(['阅读费用估算','¥'+item.price.toFixed(4)+'（不含检索）']);
    }
    el.append(factList(node('dl','facts'),list));
    if(item.kind==='reading') el.append(button(item.state==='running'?'查看阅读进度':'打开阅读记录','read',()=>{
      $('inspector').close();window.KinboReading?.openJob(item.id);
    },'primary'));
    if(item.kind==='chat') el.append(node('p','muted','在 Zotero 中打开原论文的 Kinbo 对话侧栏，可查看完整问答与引用。'));
    for(const file of item.files||[]) {
      const name=node('b','',A.fileType(file).label); name.title=file;
      el.append(block('output',name,fileActions(file)));
    }
    if(!update) $('inspector').showModal();
  }
  $('inspector').onclose=()=>{state.expanded='';};
  function size(value) {
    if(!Number.isFinite(value)) return '未知';
    return value>=1048576?(value/1048576).toFixed(1)+' MB':Math.max(1,Math.round(value/1024))+' KB';
  }
  function renderFiles() {
    const kind=$('fileType').value, sort=$('fileSort').value;
    const list=state.files.filter(f=>(kind==='all'||A.fileType(f.fileName).value===kind)&&A.matchesText(f,$('fileSearch').value));
    list.sort((a,b)=>sort==='size'?b.size-a.size:sort==='name'?a.fileName.localeCompare(b.fileName,'zh-CN'):b.mtime-a.mtime);
    const el=$('fileList'), offset=pager($('filePager'),list.length,'filePage',renderFiles);
    $('filesSummary').textContent=list.length+' 份 PDF'+(list.length?' · '+size(list.reduce((sum,i)=>sum+i.size,0)):'');
    el.replaceChildren(); el.className='files';
    if(!list.length) {
      const filtered=!!state.files.length;
      el.append(empty('folder',filtered?'没有匹配的文件':'文件库还是空的',
        filtered?'请更换文件名或类型。':'从 Zotero 翻译过的原文和译文会出现在这里。',
        button(filtered?'清除筛选':'导入 PDF 深度阅读',null,()=>{if(filtered) {$('fileSearch').value='';$('fileType').value='all';renderFiles();} else $('homeUpload').click();})));
      return;
    }
    el.append(labels('file-entry',['文件名','类型','大小','更新时间','操作']));
    for(const file of list.slice(offset,offset+12)) {
      const label=A.fileType(file.fileName).label;
      el.append(titles(block('entry file-entry',identity('file',file.fileName,''),node('span','datum',label),node('span','datum',size(file.size)),
        timeLabel(new Date(file.mtime*1000).toISOString()),fileActions(file.fileName))));
    }
  }
  for(const id of ['fileSearch','fileSort','fileType']) $(id).addEventListener('input',()=>{state.filePage=1;renderFiles();});
  function files(items) {state.files=items || [];if(state.page==='files') renderFiles();}
  async function refreshFiles() {
    try { await window.KinboReading?.loadExisting(); }
    catch (_) { issue('文件库',true); }
  }

  // Mirrored quick controls stay disabled until the owning endpoint responds.
  function drawLayout() {
    const columns=$('preserveColumns').checked, skip=$('sectionSkipEnabled').checked, math=$('mathMode').value;
    $('quickColumns').checked=columns; $('quickMath').value=math; $('quickSkip').checked=skip;
    $('quickColumns').disabled=$('preserveColumns').disabled; $('quickMath').disabled=$('mathMode').disabled;
    $('quickSkip').disabled=$('sectionSkipEnabled').disabled;
    layout(columns,math!=='off',skip);
    $('layoutCaption').textContent=(columns?'保留原有双栏并整页对照。':'按所选翻译引擎的版式输出。')+
      (skip?'虚线示意正文边界，之后保留原文。':'翻译范围按整篇和手动页码设置确定。');
  }
  async function section(save=false) {
    const toggle=$('sectionSkipEnabled'); toggle.disabled=true; drawLayout();
    try {
      const {settings,lastPlan}=await json('/api/section-settings',save?{enabled:toggle.checked}:null);
      toggle.checked=settings.enabled; toggle.disabled=false;
      $('sectionSkipStatus').textContent=toggle.checked?'已开启，新任务将自动识别正文结束位置。':'已关闭，使用原翻译范围。';
      $('sectionSkipLastPlan').textContent=!lastPlan?'':lastPlan.detected?
        `上次处理 ${lastPlan.filename} 时，在第 ${lastPlan.boundary.page} 页识别到「${lastPlan.boundary.heading}」，保留了 ${lastPlan.fully_skipped_pages} 个完整页面。`:
        '上次未发现明确的章节标题，沿用了原翻译范围。';
      if(save) toast('翻译范围已保存');
      issue('正文范围',false);
    } catch (_) {
      if(save) { toggle.checked=!toggle.checked;toggle.disabled=false;toast('翻译范围未保存，请刷新重试。',true); }
      $('sectionSkipStatus').textContent='读取设置失败，请检查本机服务。'; issue('正文范围',true);
    } finally { drawLayout(); }
  }
  $('sectionSkipEnabled').onchange=()=>section(true);
  for(const [quick,real] of [['quickSkip','sectionSkipEnabled'],['quickColumns','preserveColumns'],['quickMath','mathMode']]) {
    $(quick).onchange=()=>{
      const key=quick==='quickMath'?'value':'checked'; $(real)[key]=$(quick)[key];
      $(real).dispatchEvent(new Event('change')); drawLayout();
    };
  }

  const soundKey='pdf2zh_custom_sound', muteKey='pdf2zh_sound_muted';
  let sound=storage.get(soundKey), muted=storage.get(muteKey)==='true';
  if(!/^data:audio\/[\w.+-]+;base64,/i.test(sound)) sound='';
  const audio=new Audio(); audio.preload='none';
  function drawSound() {
    $('soundBtn').title=muted?'开启翻译完成提示音':'关闭翻译完成提示音';
    $('soundBtn').setAttribute('aria-pressed',String(!muted)); $('soundBtn').replaceChildren(icon(muted?'mute':'bell'));
    $('soundCheckbox').checked=!muted;
    $('soundDescription').textContent=(sound?'自定义提示音':'默认提示音')+(muted?' · 已静音':'');
    $('soundReset').disabled=!sound;
  }
  function play(force=false) {
    if(muted&&!force) return;
    audio.src=sound || '/bo.mp3';
    audio.play().catch(()=>{if(force) toast('浏览器未能播放提示音，请检查音频文件。',true);});
  }
  function toggleSound() {
    muted=!muted; storage.set(muteKey,String(muted)); drawSound(); if(muted) audio.pause();
    toast(muted?'已关闭翻译完成提示音':'已开启翻译完成提示音');
  }
  $('soundBtn').onclick=toggleSound; $('soundCheckbox').onchange=toggleSound; $('soundTest').onclick=()=>play(true);
  $('soundUpload').onclick=()=>$('soundUploadInput').click();
  $('soundUploadInput').onchange=e=>{
    const file=e.target.files[0]; e.target.value=''; if(!file) return;
    if(!file.type.startsWith('audio/')||file.size>500*1024) return toast('请选择不超过 500 KB 的音频文件。',true);
    const reader=new FileReader();
    reader.onload=()=>{
      if(!storage.set(soundKey,reader.result)) return toast('当前浏览器无法保存这段音频。',true);
      sound=reader.result; drawSound(); toast('已保存自定义提示音');
    };
    reader.onerror=()=>toast('无法读取音频文件。',true);
    reader.readAsDataURL(file);
  };
  $('soundReset').onclick=()=>{
    if(!confirm('移除当前浏览器中的自定义提示音，恢复默认提示音？')) return;
    storage.remove(soundKey); sound=''; drawSound(); toast('已恢复默认提示音');
  };
  drawSound();

  // The list is a local view. Clearing it never calls a server delete operation.
  const historyKey='pdf2zh_history_v2', ignoredKey='kinbo.history.hidden';
  function localList(key) {
    try { const list=JSON.parse(storage.get(key,'[]')); return Array.isArray(list)?list:[]; }
    catch (_) { return []; }
  }
  state.history=localList(historyKey).filter(t=>typeof t?.taskId==='string').map(A.stored);
  const ignored=new Set(localList(ignoredKey));
  function mergeHistory(records) {
    const map=new Map(state.history.map(record=>[record.taskId,record]));
    for(const record of records) if(record.taskId&&!ignored.has(record.taskId)) map.set(record.taskId,A.stored(record));
    state.history=[...map.values()].sort((a,b)=>A.stamp(b.startTime)-A.stamp(a.startTime)).slice(0,200);
    if(!storage.set(historyKey,JSON.stringify(state.history))) $('historyScope').textContent='浏览器存储不可用，新增翻译记录仅在当前会话中可见。';
  }
  $('clearHistory').onclick=()=>{
    if(!state.history.length) return toast('此浏览器没有可清除的翻译记录。');
    if(!confirm('仅清空此浏览器的翻译记录？后台文件、阅读笔记和论文对话都会保留。')) return;
    for(const item of state.history) ignored.add(item.taskId);
    storage.set(ignoredKey,JSON.stringify([...ignored].slice(-400))); storage.remove(historyKey);
    state.history=[]; state.tasks=state.tasks.filter(t=>t.active); activityChanged();toast('已清空本地翻译记录');
  };
  async function refreshHistory() {
    try {const data=await json('/api/history'); mergeHistory(data.history||[]); activityChanged(); issue('翻译记录',false);}
    catch (_) {issue('翻译记录',true);}
  }
  function readings(jobs) {
    state.readingLoaded=true; state.readings=jobs||[]; issue('阅读记录',false); activityChanged();
  }
  function updateTasks(tasks) {
    const current=tasks.filter(t=>t.active||!ignored.has(t.taskId));
    if(JSON.stringify(current)===JSON.stringify(state.tasks)) return;
    const finished=current.filter(t=>!t.active);
    const previous=new Set(state.tasks.filter(t=>t.active).map(t=>t.taskId));
    if(finished.some(t=>previous.has(t.taskId)&&['完成','success'].includes(t.status))) play();
    const left=[...previous].some(id=>!current.some(t=>t.taskId===id&&t.active));
    if(finished.length) mergeHistory(finished);
    state.tasks=current; activityChanged();
    if(left) {refreshHistory();refreshFiles();}
  }
  async function statusSnapshot() {
    if(loading.has('snapshot')) return;
    loading.add('snapshot');
    try {
      const data=await json('/api/dashboard');
      state.snapshot=Date.now(); state.client=data.client;
      renderRoutes(); renderService();
      if (JSON.stringify(data.chats)!==JSON.stringify(state.chats)) {state.chats=data.chats||[]; activityChanged();}
      issue('插件状态',false);
    } catch (_) {
      state.snapshot=null;state.client=null;renderRoutes();issue('插件状态',true);
    } finally {loading.delete('snapshot');}
  }
  function online(ok) {
    const before=state.connected; state.connected=ok;
    $('serverSignal').className='signal '+(ok?'on':'off');
    $('connectionStatus').textContent=ok?'本机后台在线':'后台连接中断';
    $('offline').hidden=ok; $('loadWarning').hidden=!ok||!problems.size;
    if(!ok) {state.client=null;state.snapshot=null;renderRoutes();$('clientLabel').textContent='连接中断';}
    if(ok&&before===false) refreshAll();
  }
  let stream;
  function connect() {
    if(!window.EventSource) return;
    stream?.close(); stream=new EventSource('/events');
    stream.onopen=()=>online(true);
    stream.onmessage=event=>{
      try { const packet=JSON.parse(event.data); if(packet.type==='tasks'&&Array.isArray(packet.data)) updateTasks(packet.data); }
      catch (_) { issue('实时进度',true); }
    };
    stream.onerror=()=>{online(false); if(stream?.readyState===EventSource.CLOSED) setTimeout(connect,4500);};
  }
  async function serverSummary() {
    try {
      const [caps,server,tasks]=await Promise.all([json('/api/capabilities'),json('/api/config'),json('/api/tasks')]);
      state.capabilities=caps; state.server=server.config;
      if(!window.EventSource) online(true);
      updateTasks(tasks.tasks||[]); renderService(); issue('服务信息',false);
    } catch (_) { issue('服务信息',true); if(!window.EventSource) online(false); }
  }
  async function refreshAll(user=false) {
    if(loading.has('all')) return;
    loading.add('all'); $('refresh').setAttribute('aria-busy','true');
    try {
      await Promise.allSettled([statusSnapshot(),serverSummary(),refreshHistory(),section(),window.KinboReading?.refresh()]);
      if(user) toast(problems.size?'部分内容刷新失败，请检查服务状态。':'工作台已刷新',problems.size>0);
    } finally {loading.delete('all');$('refresh').removeAttribute('aria-busy');}
  }
  $('refresh').onclick=$('checkService').onclick=()=>refreshAll(true);
  $('serverAddress').textContent=location.host;
  function watch() {
    if(document.hidden) return;
    updateDate();statusSnapshot();window.KinboReading?.loadHistory();
    if(!window.EventSource) serverSummary();
    if(state.page==='tasks'||state.page==='home') {
      const live=state.activity.filter(item=>item.state==='running');
      if(live.length) {
        for(const row of all('[data-key]')) {
          const task=live.find(item=>item.key===row.dataset.key);
          const timer=row.querySelector('.identity small');
          if(task&&!task.message&&timer) timer.textContent=task.label+' · '+A.duration(task);
        }
      }
    }
  }
  document.addEventListener('visibilitychange',()=>{if(!document.hidden) {watch();refreshHistory();}});
  window.addEventListener('pageshow',e=>{if(e.persisted){connect();refreshAll();}});
  window.addEventListener('pagehide',()=>stream?.close());
  setInterval(watch,6500);

  // Keyboard search only queries already loaded task and file metadata.
  let chosen=0, results=[];
  function search() {
    const query=$('paletteQuery').value.trim().toLowerCase(); chosen=0;
    results=Object.entries(pages).filter(([,name])=>name.toLowerCase().includes(query))
      .map(([id,name])=>({title:name,label:'页面',glyph:'arrow',run:()=>setPage(id)}));
    for(const task of state.activity.filter(item=>A.matchesText(item,query)).slice(0,8)) {
      results.push({title:task.title,label:task.label,glyph:taskIcons[task.kind],run:()=>inspect(task)});
    }
    for(const file of state.files.filter(item=>A.matchesText(item,query)).slice(0,8)) {
      results.push({title:file.fileName,label:'预览 PDF',glyph:'document',run:()=>preview(file.fileName)});
    }
    const host=$('matches'); host.replaceChildren(); host.scrollTop=0;
    if(!results.length) host.append(empty('search','没有匹配结果','试试论文标题中的关键词或模型名称。'));
    for(const [i,result] of results.entries()) {
      const btn=button('',result.glyph,()=>{$('palette').close();result.run();},'');
      btn.append(node('span','clip',result.title),node('small','',result.label));
      btn.setAttribute('aria-selected',String(i===0));host.append(btn);
    }
  }
  function find() {
    closeNav();closeTheme(); $('paletteQuery').value='';search();$('palette').showModal();$('paletteQuery').focus();
  }
  $('find').onclick=$('mobileFind').onclick=find;
  $('paletteQuery').oninput=search;
  $('paletteQuery').onkeydown=e=>{
    if(e.isComposing || !results.length) return;
    const list=all('button',$('matches'));
    if(e.key==='Enter') {e.preventDefault(); list[chosen].click();return;}
    if(!['ArrowDown','ArrowUp'].includes(e.key)) return;
    e.preventDefault(); list[chosen].setAttribute('aria-selected','false');
    chosen=(chosen+(e.key==='ArrowDown'?1:-1)+results.length)%results.length;
    list[chosen].setAttribute('aria-selected','true'); list[chosen].scrollIntoView({block:'nearest'});
  };
  for(const close of all('[data-close]')) close.onclick=()=>close.closest('dialog').close();
  function confirmAPI(filename,message) {
    const modal=$('apiConsent');
    if (modal.open) return Promise.resolve(false);
    $('consentPaper').textContent=filename;
    $('consentMessage').textContent=message;
    modal.returnValue='';
    return new Promise(resolve=>{
      modal.addEventListener('close',()=>resolve(modal.returnValue==='allow'),{once:true});
      $('acceptAPI').onclick=()=>modal.close('allow');
      modal.showModal();
    });
  }
  function readingTrail(job,documentInfo) {
    const panel=$('readingTrail');
    panel.hidden=!!job.markdown || job.state==='completed';
    if (panel.hidden) return;
    const live=job.state==='running', cancelled=job.state==='cancelled';
    const input=job.inputMode==='images'?'全部页面图像':'完整 PDF';
    const count=job.imagePages || documentInfo?.pages;
    const verified=job.searchState==='verified';
    const started=verified || job.searchApiCalls>0 || ['running','failed'].includes(job.searchState);
    const current=verified?2:started?1:0;
    const sources=job.webResearch?.sources?.length;
    const search=job.backend==='codex'?'Codex 联网检索':job.searchService || '联网核验';
    const states=[['准备论文',input+(count?' · '+count+' 页':'')],
      ['核验来源',verified && sources?sources+' 条网页来源':search],
      ['整篇阅读',job.apiCalls?job.apiCalls+' 次请求'+(job.continuations?' · '+job.continuations+' 次续写':''):job.model||'等待检索结果']];
    $('trailTitle').textContent=live?'阅读进度':cancelled?'已停止本次阅读':job.state==='interrupted'?'服务曾中断':'未能完成'+states[current][0];
    const steps=$('trailSteps'); steps.replaceChildren();
    for(const [i,[name,detail]] of states.entries()) {
      const state=i<current?'done':i>current?'waiting':live?'now':cancelled?'stopped':'failed';
      const glyph={done:'check',waiting:'clock',now:'clock',stopped:'clock',failed:'alert'}[state];
      const text={done:'已完成',waiting:live?'待处理':'未开始',now:'进行中',stopped:'已停止',failed:'未完成'}[state];
      const el=node('li',state);
      el.append(icon(glyph),block('',node('b','',name),node('small','',detail)),node('span','',text)); steps.append(el);
    }
    $('trailHint').textContent=live?'关闭工作台后任务仍会继续。请保持本机后台运行。':
      !documentInfo?'原 PDF 已不可用。要再次阅读，请重新选择论文。':
      (cancelled?'':current===0?'请检查 PDF 能否正常打开。':current===1?'请检查检索服务的联网权限和连接状态。':'请检查模型是否支持整篇论文输入。')+
      '可核对模型后重新开始阅读。使用计费 API 会再次请求确认。';
  }
  for(const dlg of all('dialog')) dlg.addEventListener('click',e=>{
    if(e.target!==dlg) return;
    const box=dlg.getBoundingClientRect();
    if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom) dlg.close();
  });
  document.addEventListener('keydown',e=>{
    if(e.isComposing||document.querySelector('dialog[open]')) return;
    if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k') {e.preventDefault();find();}
    if(e.key==='Escape') {if(document.body.classList.contains('nav-open')) $('navClose').click();closeTheme();}
  });
  window.KinboDesk={config,readings,files,toast,drawLayout,issue,confirmAPI,readingTrail,updateReading:job=>{
    readings([job,...state.readings.filter(entry=>entry.id!==job.id)].slice(0,50));
  }};
  updateDate(); setPage(location.hash.slice(1),false); connect();
  Promise.allSettled([serverSummary(),statusSnapshot(),refreshHistory(),section()]);
})();
