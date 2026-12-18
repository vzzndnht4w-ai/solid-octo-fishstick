import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { build, buildConfig } from './build-web.mjs';
import { renderSecure } from '../../screens/secureAccounts.js';

const testConfig = {
  WE_IOS_SUPABASE_URL: 'https://api.example.test',
  WE_IOS_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic_preview',
  WE_IOS_AUTH_CONFIRM_URL: 'https://app.example.test/email-confirmed',
};

test('No configuration means no backend; partial values and privileged keys are rejected', () => {
  assert.equal(buildConfig({}), null);
  assert.throws(() => buildConfig({ WE_IOS_SUPABASE_URL: testConfig.WE_IOS_SUPABASE_URL }), /все три/);
  assert.throws(() => buildConfig({ ...testConfig, WE_IOS_SUPABASE_URL: 'http://localhost:54321' }), /HTTPS/);
  assert.throws(() => buildConfig({ ...testConfig, WE_IOS_AUTH_CONFIRM_URL: 'capacitor://localhost' }), /HTTPS/);
  assert.throws(() => buildConfig({ ...testConfig, WE_IOS_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_synthetic_preview' }), /публичный ключ/);
});

test('Standalone assets exclude PWA, legacy journal, service worker and old public keys', async (t) => {
  const output = await mkdtemp(join(tmpdir(), 'we-money-ios-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  await build({ output, env: {} });
  const html = await readFile(join(output, 'index.html'), 'utf8');
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /src="public-start\.js"/);
  assert.equal(await readFile(join(output, 'public-config.js'), 'utf8'), 'export default null;\n');
  const files = await readdir(output);
  for (const file of ['app.js', 'sw.js', 'store.js', 'start.js', 'core.js', 'planui.js', 'manifest.webmanifest', 'docs', 'test']) {
    assert.equal(files.includes(file), false);
  }
  assert.deepEqual((await readdir(join(output, 'screens'))).sort(),
    ['secureAccounts.js', 'secureCategories.js', 'secureWalletBalances.js', 'secureWallets.js']);
  assert.deepEqual((await readdir(join(output, 'lib'))).sort(), ['auth.js', 'vendor']);
  await build({ output, env: testConfig });
  assert.match(await readFile(join(output, 'index.html'), 'utf8'), /connect-src https:\/\/api\.example\.test/);
  assert.match(await readFile(join(output, 'public-config.js'), 'utf8'), /email-confirmed/);
});

test('Public app login does not expose a manual project switch or legacy mode', async () => {
  const root = { innerHTML: '', querySelector() {}, setAttribute() {}, removeAttribute() {} };
  const api = { settings: () => ({}), session: () => null };
  await renderSecure(root, api, { publicApp: true });
  assert.match(root.innerHTML, /Вход в аккаунт/);
  assert.doesNotMatch(root.innerHTML, /legacy=1|Настройка Supabase|data-form="setup"/);
  await renderSecure(root, api);
  assert.match(root.innerHTML, /legacy=1/);
  assert.match(root.innerHTML, /data-form="setup"/);
});
