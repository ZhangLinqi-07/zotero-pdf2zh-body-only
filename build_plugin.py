#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Reproducibly add the readable body-only bridge to the pinned upstream XPI."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import zipfile
import urllib.parse
from scripts.build_backend_bundle import build_bytes

ROOT = Path(__file__).resolve().parent
PLUGIN_VERSION = '4.1.7.19'
DEVELOPMENT_VERSION = '4.1.7.20pre1'
UPDATE_URL = 'https://raw.githubusercontent.com/ZhangLinqi-07/zotero-pdf2zh-body-only/main/updates.json'
MAX_ZOTERO_VERSION = '10.0.*'


def patch_translation(source):
    """Check the billing route once, outside the upstream network retry loop."""
    def replace_once(before, after):
        nonlocal source
        if source.count(before) != 1:
            raise ValueError('Unsupported upstream translation entry')
        source = source.replace(before, after)

    entry = '  var PDF2zhHelperFactory = class {'
    replace_once(entry, (ROOT / 'plugin/translation_confirmation.js').read_text(encoding='utf-8') + '\n' + entry)
    replace_once('      return this.retryOperation(async () => {\n        let llmApiConfig;', '      let llmApiConfig;')
    replace_once('        const requestBody = {\n          fileName: fileData.fileName,', '''      const plan = await kinboTranslationPlan(config2, endpoint, fileData.fileName, llmApiConfig);
      if (plan.backend === "codex") {
        // Each file owns its config object. Keep Zotero preferences untouched.
        config2.service = config2.next_service = "Codex";
      }
      if (plan.backend !== "api") {
        const freeJsonMode = llmApiConfig?.extraData?.siliconflow_free_enable_json_mode;
        llmApiConfig = plan.backend === "free" && freeJsonMode != null
          ? { extraData: { siliconflow_free_enable_json_mode: freeJsonMode } } : null;
      }
      return this.retryOperation(async () => {
        const requestBody = {
          expectedBackend: plan.backend,
          apiConfirmation: plan.confirmationId,
          fileName: fileData.fileName,''')
    replace_once('        ztoolkit.getGlobal("alert")(\n          getString("operation-error-single-file",',
                 '        if (error?.kinboCancelled) throw error;\n        ztoolkit.getGlobal("alert")(\n          getString("operation-error-single-file",')
    return source


def build(source, destination, server_url=None, development=False):
    source, destination = Path(source), Path(destination)
    if source.resolve() == destination.resolve():
        raise ValueError('Choose a different output path for the enhanced XPI')
    manifest = json.loads((ROOT / 'downloads.json').read_text(encoding='utf-8'))
    if hashlib.sha256(source.read_bytes()).hexdigest() != manifest['plugin']['sha256']:
        raise ValueError('Build requires the unmodified upstream Zotero PDF2zh 4.1.7 XPI')
    with zipfile.ZipFile(source) as archive:
        files = {name: archive.read(name) for name in archive.namelist() if not name.endswith('/')}
    metadata = json.loads(files['manifest.json'])
    metadata.update(name='Kinbo', version=DEVELOPMENT_VERSION if development else PLUGIN_VERSION,
                    description='PDF translation, in-reader paper conversations and evidence-based deep reading for Zotero.',
                    author='ZhangLinqi-07; guaguastandup and contributors',
                    icons={'48': 'content/icons/kinbo-mark.svg', '96': 'content/icons/kinbo-mark.svg'},
                    homepage_url='https://github.com/ZhangLinqi-07/zotero-pdf2zh-body-only')
    metadata['applications']['zotero'].update(update_url=UPDATE_URL, strict_max_version=MAX_ZOTERO_VERSION)
    files['manifest.json'] = json.dumps(metadata, ensure_ascii=False, indent=2).encode('utf-8')
    bootstrap = files['bootstrap.js'].decode('utf-8')
    bootstrap = bootstrap.replace('var chromeHandle;', 'var chromeHandle;\nvar bodyOnlyBridge;\nvar bodyOnlyGeneration = 0;')
    bootstrap = bootstrap.replace('    await Zotero.initializationPromise;',
        '    const bodyOnlyLifecycle = ++bodyOnlyGeneration;\n'
        '    await Zotero.initializationPromise;\n'
        '    if (bodyOnlyLifecycle !== bodyOnlyGeneration) return;')
    bootstrap = bootstrap.replace('    const ctx = {',
        '    Promise.all([Zotero.unlockPromise, Zotero.uiReadyPromise]).then(async () => {\n'
        '    if (bodyOnlyLifecycle !== bodyOnlyGeneration) return;\n'
        '    if (Zotero.pdf2zh) {\n'
        '        try { Zotero.pdf2zh.hooks.onShutdown(); }\n'
        '        catch (_) { Zotero.logError(new Error("Kinbo previous instance cleanup failed")); }\n'
        '        finally { delete Zotero.pdf2zh; }\n'
        '    }\n    const ctx = {')
    original = '    Zotero.pdf2zh.hooks.onStartup();'
    if bootstrap.count(original) != 1:
        raise ValueError('Unsupported upstream bootstrap entry')
    bootstrap = bootstrap.replace(original,
        '    await Zotero.pdf2zh.hooks.onStartup();\n'
        '    if (bodyOnlyLifecycle !== bodyOnlyGeneration) return;\n'
        '    const bridgeContext = { Zotero, Services, Components, ChromeUtils, BodyOnlyRootURI: rootURI, IOUtils: typeof IOUtils !== "undefined" ? IOUtils : Zotero.getMainWindow()?.IOUtils };\n'
        '    bridgeContext.BodyOnlyVersion = ' + json.dumps(metadata['version']) + ';\n'
        '    Services.scriptloader.loadSubScript(`${rootURI}content/scripts/body-only.js`, bridgeContext);\n'
        '    bodyOnlyBridge = bridgeContext.BodyOnlyBridge;\n    bodyOnlyBridge.start();\n'
        '    }).catch(() => Zotero.logError(new Error("PDF2zh Body Only bridge initialization failed")));')
    if server_url:
        parsed = urllib.parse.urlsplit(server_url)
        if parsed.scheme not in {'http', 'https'} or parsed.hostname not in {'localhost', '127.0.0.1', '::1'} or parsed.query or parsed.fragment or parsed.username or parsed.password:
            raise ValueError('A local build override must point to a loopback service')
        bootstrap = bootstrap.replace('    bodyOnlyBridge = bridgeContext.BodyOnlyBridge;',
            '    bridgeContext.BodyOnlyLocalServer = ' + json.dumps(server_url.rstrip('/')) + ';\n    bodyOnlyBridge = bridgeContext.BodyOnlyBridge;')
    bootstrap = bootstrap.replace('    Zotero.pdf2zh?.hooks.onMainWindowLoad(window);',
        '    await Zotero.pdf2zh?.hooks.onMainWindowLoad(window);\n    bodyOnlyBridge?.addWindow(window);')
    bootstrap = bootstrap.replace('    Zotero.pdf2zh?.hooks.onMainWindowUnload(window);',
        '    try { bodyOnlyBridge?.removeWindow(window); }\n'
        '    finally { Zotero.pdf2zh?.hooks.onMainWindowUnload(window); }')
    bootstrap = bootstrap.replace('    if (reason === APP_SHUTDOWN) {',
        '    bodyOnlyGeneration++;\n    if (reason === APP_SHUTDOWN) {')
    bootstrap = bootstrap.replace('    Zotero.pdf2zh?.hooks.onShutdown();',
        '    try { bodyOnlyBridge?.stop(); }\n'
        '    catch (_) { Zotero.logError(new Error("Kinbo bridge cleanup failed")); }\n'
        '    finally { bodyOnlyBridge = null; Zotero.pdf2zh?.hooks.onShutdown(); }')
    files['bootstrap.js'] = ('// Body-only modifications by ZhangLinqi-07, 2026-10-21. SPDX-License-Identifier: AGPL-3.0-only\n' + bootstrap).encode('utf-8')
    script = 'content/scripts/pdf2zh.js'
    files[script] = patch_translation(files[script].decode('utf-8')).encode('utf-8')
    files['prefs.js'] = files['prefs.js'].replace(b'http://localhost:8890', b'http://127.0.0.1:8891')
    files['content/scripts/body-only.js'] = (ROOT / 'plugin/body_only_bridge.js').read_bytes()
    files['content/scripts/body-only-note.js'] = (ROOT / 'plugin/reading_note.js').read_bytes()
    files['content/scripts/kinbo-paper-chat.js'] = (ROOT / 'plugin/paper_chat.js').read_bytes()
    for name in ('reader', 'view'):
        files[f'content/scripts/kinbo-paper-chat-{name}.js'] = (ROOT / f'plugin/paper_chat_{name}.js').read_bytes()
    styles = (ROOT / 'plugin/paper_chat.css').read_text(encoding='utf-8')
    files['content/scripts/kinbo-paper-chat-styles.js'] = ('var KinboChatStyles = ' + json.dumps(styles, ensure_ascii=False) + ';\n').encode('utf-8')
    for name in ('mark', 'read', 'stop', 'chat', 'settings', 'refresh'):
        files[f'content/icons/kinbo-{name}.svg'] = (ROOT / f'plugin/icons/kinbo-{name}.svg').read_bytes()
    files['content/scripts/kinbo-updater.js'] = (ROOT / 'plugin/backend_update.js').read_bytes()
    files['content/scripts/kinbo-connection.js'] = (ROOT / 'plugin/backend_connection.js').read_bytes()
    files['content/scripts/kinbo-macos-start.py'] = (ROOT / 'payload/utils/macos_autostart.py').read_bytes()
    bundle, bundle_info = build_bytes(ROOT)
    files['content/kinbo-backend.b64'] = base64.b64encode(bundle)
    files['content/kinbo-backend.json'] = json.dumps(bundle_info, sort_keys=True).encode('utf-8')
    for source, target in [('marked.js', 'body-only-marked.js'), ('purify.js', 'body-only-purify.js')]:
        files['content/scripts/' + target] = (ROOT / 'payload/web/vendor' / source).read_bytes()
    for license in (ROOT / 'payload/web/vendor').glob('*LICENSE*'):
        files['licenses/' + license.name] = license.read_bytes()
    files['LICENSE.body-only'] = (ROOT / 'LICENSE').read_bytes()
    files['NOTICE.body-only.md'] = (ROOT / 'NOTICE.md').read_bytes()
    destination.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(destination, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        for name in sorted(files):
            info = zipfile.ZipInfo(name, date_time=(2026, 10, 21, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, files[name])
    return {'file': destination.name, 'version': metadata['version'], 'sha256': hashlib.sha256(destination.read_bytes()).hexdigest()}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--upstream-xpi', required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--server-url', help='Optional, once-only server preference migration for a local installation')
    parser.add_argument('--development', action='store_true', help='Build the unreleased integration version without changing the published update channel')
    options = parser.parse_args()
    print(json.dumps(build(options.upstream_xpi, options.output, options.server_url, options.development)))
