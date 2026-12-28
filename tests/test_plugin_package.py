# SPDX-License-Identifier: AGPL-3.0-only
import hashlib
import json
import shutil
import subprocess
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import build_plugin
from scripts.build_update_manifest import make_update


class PluginPackageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.upstream = self.root / 'upstream.xpi'
        metadata = {'manifest_version': 2, 'version': '4.1.7', 'applications': {'zotero': {
            'id': 'pdf2zh@guaguastandup.com', 'update_url': 'https://upstream.invalid/updates.json',
            'strict_min_version': '6.999', 'strict_max_version': '10.*'}}}
        with zipfile.ZipFile(self.upstream, 'w') as archive:
            archive.writestr('manifest.json', json.dumps(metadata))
            archive.writestr('bootstrap.js', '''var chromeHandle;
async function startup({ rootURI }, reason) {
    await Zotero.initializationPromise;
    const ctx = { rootURI };
    Services.scriptloader.loadSubScript(rootURI + 'pdf2zh.js', ctx);
    Zotero.pdf2zh.hooks.onStartup();
}
async function onMainWindowLoad({ window }, reason) {
    Zotero.pdf2zh?.hooks.onMainWindowLoad(window);
}
async function onMainWindowUnload({ window }, reason) {
    Zotero.pdf2zh?.hooks.onMainWindowUnload(window);
}
function shutdown(data, reason) {
    if (reason === APP_SHUTDOWN) { return; }
    Zotero.pdf2zh?.hooks.onShutdown();
}
''')
            archive.writestr('prefs.js', 'pref("server", "http://localhost:8890");')
            archive.writestr('content/scripts/pdf2zh.js', """  var PDF2zhHelperFactory = class {
    static async sendRequest(fileData, config2, endpoint) {
      return this.retryOperation(async () => {
        let llmApiConfig;
        const requestBody = {
          fileName: fileData.fileName,
        };
        return result;
      });
    }
    static parseServerPayload() {}
    static showFailure(error) {
        ztoolkit.getGlobal("alert")(
          getString("operation-error-single-file", {})
        );
    }
  };""")
        (self.root / 'downloads.json').write_text(json.dumps({'plugin': {'sha256': hashlib.sha256(self.upstream.read_bytes()).hexdigest()}}))
        for name in ('plugin/body_only_bridge.js', 'plugin/translation_confirmation.js', 'plugin/reading_note.js', 'plugin/paper_chat.js', 'plugin/paper_chat_reader.js',
                     'plugin/paper_chat_view.js', 'plugin/paper_chat.css', 'plugin/backend_update.js', 'plugin/backend_connection.js',
                     'payload/utils/macos_autostart.py',
                     'payload/web/vendor/marked.js', 'payload/web/vendor/purify.js', 'LICENSE', 'NOTICE.md'):
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('/* Public build fixture */')
        for name in ('mark', 'read', 'stop', 'chat', 'settings', 'refresh'):
            icon = self.root / f'plugin/icons/kinbo-{name}.svg'
            icon.parent.mkdir(parents=True, exist_ok=True)
            icon.write_text('<svg xmlns="http://www.w3.org/2000/svg"/>')
        self.public = self.root / 'public.xpi'
        bundled = patch.object(build_plugin, 'build_bytes', return_value=(b'fixture bundle', {'backendVersion': '0.4.1'}))
        bundled.start()
        self.addCleanup(bundled.stop)

    def build(self, output=None, server_url=None):
        with patch.object(build_plugin, 'ROOT', self.root):
            return build_plugin.build(self.upstream, output or self.public, server_url)

    def test_public_package_contains_required_zotero10_fields_and_own_update_channel(self):
        self.build()
        with zipfile.ZipFile(self.public) as archive:
            metadata = json.loads(archive.read('manifest.json'))
            bootstrap = archive.read('bootstrap.js')
            translator = archive.read('content/scripts/pdf2zh.js')
            self.assertLess(translator.index(b'await kinboTranslationPlan'), translator.index(b'return this.retryOperation'))
            self.assertIn(b'apiConfirmation: plan.confirmationId', translator)
            for name in ('kinbo-connection.js', 'kinbo-macos-start.py'):
                self.assertIn('content/scripts/' + name, archive.namelist())
            for name in ('reader', 'view', 'styles'):
                self.assertIn(f'content/scripts/kinbo-paper-chat-{name}.js', archive.namelist())
            self.assertTrue(archive.read('content/scripts/kinbo-paper-chat-styles.js').startswith(b'var KinboChatStyles = '))
            for name in ('mark', 'read', 'stop', 'chat', 'settings', 'refresh'):
                self.assertIn(f'content/icons/kinbo-{name}.svg', archive.namelist())
        app = metadata['applications']['zotero']
        self.assertEqual(app['id'], 'pdf2zh@guaguastandup.com')
        self.assertEqual(app['update_url'], build_plugin.UPDATE_URL)
        self.assertEqual(app['strict_max_version'], '10.0.*')
        self.assertEqual(app['strict_min_version'], '6.999')
        self.assertEqual(metadata['version'], build_plugin.PLUGIN_VERSION)
        self.assertEqual(metadata['name'], 'Kinbo')
        self.assertEqual(metadata['icons']['48'], 'content/icons/kinbo-mark.svg')
        self.assertNotIn(b'BodyOnlyLocalServer =', bootstrap)
        self.build(self.root / 'repeat.xpi')
        self.assertEqual(self.public.read_bytes(), (self.root / 'repeat.xpi').read_bytes())

    def test_update_manifest_matches_the_built_xpi_hash_and_compatibility(self):
        self.build()
        update = make_update(self.public, 'v0.3.5')['addons']['pdf2zh@guaguastandup.com']['updates'][0]
        self.assertEqual(update['version'], build_plugin.PLUGIN_VERSION)
        self.assertEqual(update['update_hash'], 'sha256:' + hashlib.sha256(self.public.read_bytes()).hexdigest())
        self.assertEqual(update['update_link'], 'https://github.com/ZhangLinqi-07/zotero-pdf2zh-body-only/releases/download/v0.3.5/zotero-pdf2zh-body-only-v0.3.5.xpi')
        self.assertEqual(update['applications']['zotero']['strict_max_version'], '10.0.*')

    @unittest.skipUnless(shutil.which('node'), 'Bootstrap lifecycle regression requires Node.js')
    def test_built_bootstrap_cleans_up_after_reader_errors_and_ignores_late_startup(self):
        self.build()
        with zipfile.ZipFile(self.public) as archive:
            bootstrap = archive.read('bootstrap.js').decode()
        result = subprocess.run(['node', str(ROOT / 'tests/plugin_lifecycle_fixture.js')],
                                input=bootstrap, text=True, capture_output=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_development_package_preserves_published_update_channel(self):
        with patch.object(build_plugin, 'ROOT', self.root):
            build_plugin.build(self.upstream, self.public, development=True)
        with zipfile.ZipFile(self.public) as archive:
            metadata = json.loads(archive.read('manifest.json'))
            self.assertIn('content/scripts/kinbo-paper-chat.js', archive.namelist())
        self.assertEqual(metadata['version'], build_plugin.DEVELOPMENT_VERSION)
        self.assertEqual(metadata['applications']['zotero']['update_url'], build_plugin.UPDATE_URL)

    def test_local_build_cannot_accidentally_be_published_as_an_update(self):
        # Supply the normal bridge hook so the build's once-only local override
        # is present in this fixture, just as in the real upstream bootstrap.
        self.build(server_url='http://127.0.0.1:8893')
        with self.assertRaisesRegex(ValueError, 'local server'):
            make_update(self.public, 'v0.3.5')

    def test_shipped_update_document_preserves_a_published_stable_version(self):
        data = json.loads((ROOT / 'updates.json').read_text(encoding='utf-8'))
        update = data['addons']['pdf2zh@guaguastandup.com']['updates'][0]
        self.assertLessEqual(tuple(map(int, update['version'].split('.'))), tuple(map(int, build_plugin.PLUGIN_VERSION.split('.'))))
        self.assertEqual(update['applications']['zotero']['strict_max_version'], build_plugin.MAX_ZOTERO_VERSION)
        self.assertRegex(update['update_hash'], r'^sha256:[a-f0-9]{64}$')

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js')
    def test_real_packaged_translation_confirms_before_sending_pdf_or_key(self):
        source = ROOT / '.downloads' / json.loads((ROOT / 'downloads.json').read_text())['plugin']['name']
        if not source.is_file():
            self.skipTest('Requires the pinned upstream XPI')
        build_plugin.build(source, self.public, development=True)
        with zipfile.ZipFile(self.public) as archive:
            script = archive.read('content/scripts/pdf2zh.js')
        result = subprocess.run(['node', str(ROOT / 'tests/translation_confirmation_fixture.js')],
                                input=script, capture_output=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr.decode('utf-8', errors='replace'))


if __name__ == '__main__':
    unittest.main()
