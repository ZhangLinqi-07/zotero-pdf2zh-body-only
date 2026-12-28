/* SPDX-License-Identifier: AGPL-3.0-only
 * Body-only enhancements by ZhangLinqi-07, 2026-10-21. */
var BodyOnlyBridge = (() => {
  const entries = new Map();
  const prefix = 'extensions.zotero.pdf2zh.';
  let active = false, timer = null, syncing = false, noteTools = null, paperChat = null, updater = null, connection = null;
  const readingWindows = new Map(), preparing = new Set();
  class SafeReadingError extends Error {}
  function progressWindow(text) {
    const popup = new Zotero.ProgressWindow({ closeOnClick: true });
    popup.changeHeadline('Kinbo 深度结构化阅读');
    const progress = new popup.ItemProgress('chrome://zotero/skin/16/universal/item-type-note.svg', text);
    progress.setProgress(0); popup.show();
    return { popup, progress };
  }
  function finishWindow(jobID, text, error = false) {
    const view = readingWindows.get(jobID);
    if (!view) return;
    view.progress.setText(text);
    if (error) view.progress.setError(); else view.progress.setProgress(100);
    view.popup.startCloseTimer(error ? 12000 : 8000);
    readingWindows.delete(jobID);
  }
  const supported = new Set(['openailiked', 'openaicompatible', 'openai', 'gemini', 'deepseek', 'siliconflow', 'modelscope', 'zhipu', 'grok', 'groq']);
  function preference(name) { return Zotero.Prefs.get(prefix + name, true); }
  function clientID() {
    let value = preference('bodyOnlyNoteClient');
    if (!/^[a-f0-9]{32}$/.test(value || '')) {
      value = Services.uuid.generateUUID().toString().replace(/[{}-]/g, '').toLowerCase();
      Zotero.Prefs.set(prefix + 'bodyOnlyNoteClient', value, true);
    }
    return value;
  }
  function baseURL() {
    const result = String(preference('new_serverip') || 'http://127.0.0.1:8891').replace(/\/+$/, '');
    const uri = Services.io.newURI(result);
    if (!['http', 'https'].includes(uri.scheme)) throw new SafeReadingError('请在 Kinbo 设置中填写有效的本地服务地址');
    return result;
  }
  async function post(url, data) {
    const response = await Zotero.HTTP.request('POST', url, {
      body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' },
      responseType: 'json', timeout: 120000, successCodes: [200, 202, 400, 403, 404, 409, 413, 422, 500],
    });
    const result = response.response;
    if (result?.status === 'error' && result.code === 'READING_VALIDATION' && typeof result.message === 'string') {
      throw new SafeReadingError(result.message.replace(/sk-[A-Za-z0-9_-]+/g, '***').slice(0, 600));
    }
    if (!result || result.status === 'error' || response.status >= 400) throw new SafeReadingError('增强服务拒绝了请求，请检查后台版本和日志');
    return result;
  }
  async function selectedPDF(win) {
    const tabId = win.Zotero_Tabs?.selectedID;
    const reader = tabId && Zotero.Reader?.getByTabID(tabId);
    let item = reader?.itemID ? Zotero.Items.get(reader.itemID) : win.ZoteroPane?.getSelectedItems()?.[0];
    if (!item) throw new SafeReadingError('请先选择一篇论文或 PDF 附件');
    if (!item.isAttachment()) item = await item.getBestAttachment();
    if (!item || item.attachmentContentType !== 'application/pdf') throw new SafeReadingError('所选条目没有可读取的 PDF 附件');
    const path = await item.getFilePathAsync();
    if (!path) throw new SafeReadingError('PDF 尚未下载到本机，请先打开附件');
    const parent = item.parentID && Zotero.Items.get(item.parentID);
    if (!parent?.isRegularItem() || parent.deleted) throw new SafeReadingError('请先为独立 PDF 创建父条目，再开始深度阅读');
    if (!Zotero.Libraries.get(parent.libraryID)?.editable) throw new SafeReadingError('论文所在资料库不可编辑，无法保存子笔记');
    return { item, parent, path };
  }
  function activeProfiles() {
    let profiles = [];
    try { profiles = JSON.parse(preference('llmApis') || '[]'); } catch (_) { /* The reading page can configure an API. */ }
    return Array.isArray(profiles) ? profiles.filter(p => p?.activate) : [];
  }
  function readingProfile(profiles) {
    const service = preference('next_service');
    const eligible = profiles.filter(p => p.apiKey && p.model && supported.has(p.service));
    return eligible.find(p => p.service === service) || eligible[0];
  }
  async function syncAPI(base) {
    const profile = readingProfile(activeProfiles());
    if (!profile) return null;
    const response = await post(base + '/api/reading/sync-translation-api', {
      service: profile.service, model: profile.model, apiKey: profile.apiKey, apiUrl: profile.apiUrl || '',
    });
    return response.profile.id;
  }
  let lastState = '', lastSeen = 0;
  async function reportClient(base) {
    // No tokens, API URLs, paper metadata, account details or generation calls.
    if (typeof BodyOnlyVersion !== 'string' || !/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(base)) return;
    const engine = preference('engine'), service = preference(engine === 'pdf2zh' ? 'service' : 'next_service');
    const profiles = activeProfiles(), reader = readingProfile(profiles);
    const chatMode = preference('paperChat.mode') || 'auto';
    const body = JSON.stringify({
      version: BodyOnlyVersion, engine, service,
      model: supported.has(service) ? profiles.find(p => p.service === service)?.model : undefined,
      readingService: reader?.service, readingModel: reader?.model,
      chatMode, chatModel: chatMode === 'codex' ? preference('paperChat.codexModel') : undefined,
    });
    if (body === lastState && Date.now() - lastSeen < 15000) return;
    await Zotero.HTTP.request('POST', base + '/api/dashboard/client', {
      body, headers: { 'Content-Type': 'application/json', 'X-Kinbo-Client': 'zotero' },
      responseType: 'json', timeout: 3000, successCodes: [200, 404],
    });
    lastState = body; lastSeen = Date.now();
  }
  async function openReading(win) {
    let view, preparingKey, acquired = false;
    try {
      if (connection && !await connection.ensure(win)) return;
      const base = baseURL();
      const capability = await Zotero.HTTP.request('GET', base + '/api/capabilities', { responseType: 'json', timeout: 10000 });
      if (!capability.response?.zoteroNotes || !capability.response?.pdfReading || !capability.response?.readingSearch || !capability.response?.fullPageImageReading) throw new SafeReadingError('请先启动 0.3.6 或更新版本的增强服务，才能使用全部页面图像阅读。无需重新填写 API');
      const { item, parent, path } = await selectedPDF(win);
      preparingKey = parent.libraryID + '/' + item.key;
      if (preparing.has(preparingKey)) return;
      preparing.add(preparingKey);
      acquired = true;
      view = progressWindow('正在准备论文并核对阅读后端');
      const settings = await Zotero.HTTP.request('GET', base + '/api/reading/config', { responseType: 'json', timeout: 45000 });
      const backend = settings.response?.options?.backend;
      if (!['api', 'codex'].includes(backend)) throw new SafeReadingError('无法确定阅读后端，请刷新 Kinbo 模型设置后重试');
      const provider = backend === 'codex' ? 'codex' : await syncAPI(base);
      const io = typeof IOUtils !== 'undefined' ? IOUtils : win.IOUtils;
      let binary;
      if (io?.read) {
        if (io.stat && (await io.stat(path)).size > 50 * 1024 * 1024) throw new SafeReadingError('深度阅读暂时接受不超过 50 MB 的 PDF');
        const bytes = await io.read(path);
        if (bytes.length > 50 * 1024 * 1024) throw new SafeReadingError('深度阅读暂时接受不超过 50 MB 的 PDF');
        const chunks = [];
        for (let index = 0; index < bytes.length; index += 32768) chunks.push(String.fromCharCode(...bytes.subarray(index, index + 32768)));
        binary = chunks.join('');
      } else {
        binary = await Zotero.File.getBinaryContentsAsync(path);
        if (binary.length > 50 * 1024 * 1024) throw new SafeReadingError('深度阅读暂时接受不超过 50 MB 的 PDF');
      }
      const filename = path.replace(/\\/g, '/').split('/').pop();
      const result = await post(base + '/api/reading/documents', { fileName: filename, fileContent: win.btoa(binary),
        zoteroTarget: { clientID: clientID(), libraryID: parent.libraryID, parentKey: parent.key, attachmentKey: item.key, title: parent.getField('title') } });
      const job = { documentId: result.document.id, provider: provider || undefined };
      if (backend === 'api') {
        const plan = await post(base + '/api/reading/preview', job);
        if (plan.backend !== 'api' || !plan.confirmationId || !plan.message) throw new SafeReadingError('未能核对阅读与检索 API，请刷新模型设置并检查后台版本');
        if (!win.confirm(plan.message)) {
          view.progress.setText('已取消阅读，未调用 API'); view.popup.startCloseTimer(2500);
          return;
        }
        job.apiConfirmation = plan.confirmationId;
      }
      const started = await post(base + '/api/reading/jobs', job);
      const prior = readingWindows.get(started.job.id);
      if (prior) prior.popup.close();
      readingWindows.set(started.job.id, view);
      view.progress.setText(`正在使用 ${started.job.provider || backend} · ${started.job.model || '默认模型'} 深度阅读，完成后会自动保存为论文子笔记`);
      view.progress.setProgress(started.job.progress || 0);
    } catch (error) {
      // Never display an HTTP exception that may contain the API request body.
      const message = error instanceof SafeReadingError ? error.message : '无法连接或读取增强服务，请检查 Kinbo 的服务器地址、后台版本和本机网络';
      if (view) { view.progress.setError(); view.progress.setText(message); view.popup.startCloseTimer(12000); }
      win.alert('无法开始深度阅读。' + message);
    }
    finally { if (acquired) preparing.delete(preparingKey); }
  }
  async function stopReading(win) {
    try {
      const base = baseURL(), { item } = await selectedPDF(win), identity = clientID();
      const response = await Zotero.HTTP.request('GET', base + '/api/reading/jobs', { responseType: 'json', timeout: 10000 });
      for (const job of response.response?.jobs || []) {
        if (job.state !== 'running' || job.zoteroTarget?.clientID !== identity || job.zoteroTarget?.attachmentKey !== item.key) continue;
        await post(base + '/api/reading/jobs/' + job.id + '/cancel', { clientID: identity });
        readingWindows.get(job.id)?.progress.setText('已请求停止，当前响应结束后保存已有笔记');
      }
    } catch (_) { win.alert('未能停止续写，请确认增强服务仍在运行，并选中正在阅读的论文。'); }
  }
  async function openChat(win) {
    try {
      if (connection && !await connection.ensure(win)) return;
      if (!paperChat) throw new SafeReadingError('论文对话尚未加载，请重新启用 Kinbo 插件');
      await paperChat.openFromWindow(win);
    } catch (error) {
      const message = error instanceof SafeReadingError || error?.kinboSafe ? String(error.message).replace(/sk-[\w-]+/g, '***').slice(0, 600) : '无法打开论文对话，请确认 PDF 已加载并且 Kinbo 后台可连接';
      win.alert(message);
    }
  }
  function tools() {
    if (!noteTools) {
      const context = { window: Zotero.getMainWindow() };
      context.globalThis = context; context.self = context;
      Services.scriptloader.loadSubScript(BodyOnlyRootURI + 'content/scripts/body-only-marked.js', context);
      Services.scriptloader.loadSubScript(BodyOnlyRootURI + 'content/scripts/body-only-purify.js', context);
      Services.scriptloader.loadSubScript(BodyOnlyRootURI + 'content/scripts/body-only-note.js', context);
      noteTools = context;
    }
    return noteTools;
  }
  async function syncNotes() {
    if (syncing || !active) return;
    syncing = true;
    try {
      const base = baseURL(), identity = clientID();
      reportClient(base).catch(() => {}); // Note delivery works with older backends too.
      const response = await Zotero.HTTP.request('GET', base + '/api/reading/zotero/pending?clientID=' + identity, { responseType: 'json', timeout: 10000 });
      for (const job of response.response?.jobs || []) {
        if (!active) break;
        try {
          const target = job.zoteroTarget;
          if (target?.clientID !== identity || !/^[a-f0-9]{32}$/.test(job.id)) continue;
          const parent = await Zotero.Items.getByLibraryAndKeyAsync(target.libraryID, target.parentKey);
          if (!parent?.isRegularItem() || parent.deleted || !Zotero.Libraries.get(parent.libraryID)?.editable) throw new Error('Unavailable parent');
          await parent.loadDataType('childItems');
          const children = await Zotero.Items.getAsync(parent.getNotes());
          for (const child of children) await child.loadDataType('note');
          const marker = 'readingJob=' + job.id;
          let note = children.find(child => !child.deleted && child.getNote().includes(marker));
          if (!note) {
            const renderer = tools();
            note = new Zotero.Item('note'); note.libraryID = parent.libraryID; note.parentID = parent.id;
            note.setNote(renderer.BodyOnlyNotes.render(job, base, renderer.marked, renderer.DOMPurify));
            note.addTag('深度结构化阅读', 1);
            await note.saveTx();
          }
          await post(base + '/api/reading/jobs/' + job.id + '/zotero-note', { clientID: identity, state: 'saved', noteKey: note.key });
          if (!readingWindows.has(job.id)) readingWindows.set(job.id, progressWindow('阅读笔记已保存'));
          finishWindow(job.id, (job.state === 'partial' ? '未完成的阅读稿已保存，请检查笔记中的提示' : '阅读完成，子笔记已保存') + ' · ' + parent.getField('title'));
        } catch (_) {
          const view = readingWindows.get(job.id);
          if (view) view.progress.setText('阅读完成，笔记暂未保存，正在等待可编辑的原论文条目');
          try { await post(base + '/api/reading/jobs/' + job.id + '/zotero-note', { clientID: identity, state: 'error' }); } catch (_) {}
        }
      }
      for (const [id, view] of readingWindows) {
        try {
          const response = await Zotero.HTTP.request('GET', base + '/api/reading/jobs/' + id, { responseType: 'json', timeout: 10000 });
          const job = response.response.job;
          if (['failed', 'interrupted'].includes(job.state)) finishWindow(id, job.message || '阅读未完成，请检查 API 和本地服务', true);
          else if (job.state === 'cancelled') finishWindow(id, job.message || '阅读已停止');
          else if (job.noteState === 'saved') finishWindow(id, '阅读完成，子笔记已保存');
          else { view.progress.setProgress(job.progress || 0); view.progress.setText(job.message || '正在深度阅读'); }
        } catch (_) { view.progress.setText('等待本地服务恢复连接，已完成的结果会自动保存'); }
      }
    } catch (_) { /* Offline Zotero/server sessions retry without disturbing reading. */ }
    finally { syncing = false; }
  }
  async function pollNotes() {
    await syncNotes();
    if (active) timer = Zotero.getMainWindow()?.setTimeout(pollNotes, 5000);
  }
  function menuIcon(node, name) {
    if (typeof BodyOnlyRootURI !== 'string') return;
    node.setAttribute('image', BodyOnlyRootURI + 'content/icons/kinbo-' + name + '.svg');
    node.classList.add(node.localName === 'menu' ? 'menu-iconic' : 'menuitem-iconic');
    node.style.setProperty('-moz-context-properties', 'fill'); node.style.fill = 'currentColor';
  }
  async function readingState(win) {
    const { item } = await selectedPDF(win), identity = clientID();
    const response = await Zotero.HTTP.request('GET', baseURL() + '/api/reading/jobs', { responseType: 'json', timeout: 10000 });
    if (!Array.isArray(response.response?.jobs)) throw new SafeReadingError('无法确认阅读任务状态，请检查 Kinbo 后台后重试');
    return response.response.jobs.some(job => job.state === 'running' && job.zoteroTarget?.clientID === identity && job.zoteroTarget?.attachmentKey === item.key);
  }
  function readingAction(entry, running) {
    entry.reading.setAttribute('label', running ? '停止阅读' : '深度阅读');
    menuIcon(entry.reading, running ? 'stop' : 'read');
  }
  async function refreshReadingMenu(win, entry) {
    if (entry.working) return;
    const revision = entry.revision = (entry.revision || 0) + 1;
    try {
      const running = await readingState(win);
      if (entries.get(win) === entry && revision === entry.revision) readingAction(entry, running);
    } catch (_) { if (entries.get(win) === entry && revision === entry.revision) readingAction(entry, false); }
  }
  async function toggleReading(win, entry) {
    if (entry.working) return;
    entry.working = true; entry.revision = (entry.revision || 0) + 1; entry.reading.disabled = true;
    try {
      if (connection && !await connection.ensure(win)) return;
      if (await readingState(win)) await stopReading(win); else await openReading(win);
    } catch (error) {
      win.alert(error instanceof SafeReadingError ? error.message : '无法确认阅读任务状态，请检查 Kinbo 后台后重试');
    } finally {
      if (entries.get(win) === entry) { entry.working = false; entry.reading.disabled = false; refreshReadingMenu(win, entry); }
    }
  }
  function addWindow(win) {
    // The pinned upstream appends its current menu. Older failed shutdowns can
    // leave both an earlier root and bridge actions with duplicate IDs behind.
    const menus = [...win.document.querySelectorAll('[id="zotero-itemmenu-pdf2zh"]')];
    const menu = menus.pop();
    if (entries.get(win)?.menu === menu) return;
    removeWindow(win);
    for (const stale of menus) stale.remove();
    const nodes = [];
    const popup = menu?.querySelector('menupopup');
    if (popup) {
      for (const id of ['pdf2zh-body-only-compare', 'pdf2zh-body-only-reading', 'pdf2zh-body-only-stop-reading',
        'pdf2zh-body-only-chat', 'pdf2zh-body-only-model', 'kinbo-dashboard', 'kinbo-backend-update', 'kinbo-paper-chat-tools']) {
        for (const stale of win.document.querySelectorAll('[id="' + id + '"]')) stale.remove();
      }
      while (popup.lastElementChild?.localName === 'menuseparator') popup.lastElementChild.remove();
      const labels = [menu, ...popup.querySelectorAll('menuitem')].map(node => [node, node.getAttribute('label')]);
      const menuAttributes = ['image', 'class', 'style'].map(name => [name, menu.getAttribute(name)]);
      menu.setAttribute('label', 'Kinbo');
      menuIcon(menu, 'mark');
      for (const [node, label] of labels.slice(1)) node.setAttribute('label', (label || '').replace(/^PDF2zh[:：]\s*/, ''));
      const separator = win.document.createXULElement('menuseparator');
      popup.appendChild(separator); nodes.push(separator);
      const entry = { nodes, labels, menu, menuAttributes, disposers: [], working: false };
      const command = (node, handler) => {
        node.addEventListener('command', handler, false, true);
        entry.disposers.push(() => node.removeEventListener('command', handler));
      };
      const node = win.document.createXULElement('menuitem');
      node.id = 'pdf2zh-body-only-reading'; entry.reading = node;
      readingAction(entry, false); command(node, () => toggleReading(win, entry)); popup.appendChild(node); nodes.push(node);
      const onShowing = event => { if (event.target === popup) refreshReadingMenu(win, entry); };
      popup.addEventListener('popupshowing', onShowing, false, true);
      entry.disposers.push(() => popup.removeEventListener('popupshowing', onShowing));
      const toolsPopup = win.document.getElementById('menu_ToolsPopup');
      if (toolsPopup) {
        const dashboard = win.document.createXULElement('menuitem'); dashboard.id = 'kinbo-dashboard';
        dashboard.setAttribute('label', 'Kinbo 工作台'); menuIcon(dashboard, 'mark');
        command(dashboard, async () => { if (await connection?.ensure(win)) Zotero.launchURL(baseURL() + '/#home'); });
        toolsPopup.appendChild(dashboard); nodes.push(dashboard);
        const toolsChat = win.document.createXULElement('menuitem'); toolsChat.id = 'kinbo-paper-chat-tools';
        toolsChat.setAttribute('label', 'Kinbo 论文对话边栏');
        menuIcon(toolsChat, 'chat'); command(toolsChat, () => openChat(win)); toolsPopup.appendChild(toolsChat); nodes.push(toolsChat);
        const model = win.document.createXULElement('menuitem'); model.id = 'pdf2zh-body-only-model';
        model.setAttribute('label', 'Kinbo 模型后端与 Codex 登录'); menuIcon(model, 'settings');
        command(model, async () => { if (await connection?.ensure(win)) Zotero.launchURL(baseURL() + '/#models'); });
        toolsPopup.appendChild(model); nodes.push(model);
        const update = win.document.createXULElement('menuitem'); update.id = 'kinbo-backend-update';
        update.setAttribute('label', 'Kinbo 后台更新状态与重试'); menuIcon(update, 'refresh');
        command(update, async () => { if (await connection?.ensure(win)) updater?.tick(true); }); toolsPopup.appendChild(update); nodes.push(update);
      }
      entries.set(win, entry);
    }
  }
  function removeWindow(win) {
    const entry = entries.get(win);
    entries.delete(win);
    for (const dispose of entry?.disposers || []) cleanup(dispose);
    for (const node of entry?.nodes || []) cleanup(() => node.remove());
    for (const [node, label] of entry?.labels || []) cleanup(() => node.setAttribute('label', label || ''));
    for (const [name, value] of entry?.menuAttributes || []) {
      cleanup(() => { if (value === null) entry.menu.removeAttribute(name); else entry.menu.setAttribute(name, value); });
    }
  }
  function cleanup(action) {
    try { action(); } catch (_) { Zotero.logError(new Error('Kinbo plugin cleanup failed')); }
  }
  return { addWindow, removeWindow, openReading, syncNotes,
    start() {
      if (active) return;
      active = true;
      if (typeof BodyOnlyLocalServer === 'string' && !preference('bodyOnlyServerMigrated_0_3_0')) {
        Zotero.Prefs.set(prefix + 'new_serverip', BodyOnlyLocalServer, true);
        Zotero.Prefs.set(prefix + 'bodyOnlyServerMigrated_0_3_0', true, true);
      }
      if (typeof BodyOnlyRootURI === 'string') {
        const scope = { Zotero, Services, Components, ChromeUtils };
        Services.scriptloader.loadSubScript(BodyOnlyRootURI + 'content/scripts/kinbo-connection.js', scope);
        connection = scope.KinboBackendConnection;
        connection.start({ baseURL, rootURI: BodyOnlyRootURI });
      }
      for (const win of Zotero.getMainWindows()) addWindow(win);
      if (!paperChat && typeof BodyOnlyRootURI === 'string') {
        try {
          const scope = { Zotero, Services };
          for (const file of ['kinbo-paper-chat-styles.js', 'kinbo-paper-chat-reader.js', 'kinbo-paper-chat-view.js', 'kinbo-paper-chat.js']) {
            Services.scriptloader.loadSubScript(BodyOnlyRootURI + 'content/scripts/' + file, scope);
          }
          paperChat = scope.KinboPaperChat;
          paperChat.start({ baseURL, syncAPI, rootURI: BodyOnlyRootURI, ensureBackend: win => connection.ensure(win) });
        } catch (_) { Zotero.logError(new Error('Kinbo paper chat initialization failed')); }
      }
      pollNotes();
      if (!updater && typeof BodyOnlyRootURI === 'string') {
        try {
          const scope = { Zotero, Services };
          Services.scriptloader.loadSubScript(BodyOnlyRootURI + 'content/scripts/kinbo-updater.js', scope);
          updater = scope.KinboBackendUpdate;
          updater.start({ baseURL, rootURI: BodyOnlyRootURI });
        } catch (_) { Zotero.logError(new Error('Kinbo updater initialization failed')); }
      }
    },
    stop() {
      active = false;
      cleanup(() => connection?.stop()); connection = null;
      cleanup(() => updater?.stop()); updater = null;
      cleanup(() => paperChat?.stop()); paperChat = null;
      if (timer) cleanup(() => Zotero.getMainWindow()?.clearTimeout(timer));
      timer = null; noteTools = null;
      for (const view of readingWindows.values()) cleanup(() => view.popup.close());
      readingWindows.clear();
      for (const win of [...entries.keys()]) removeWindow(win);
    },
  };
})();
