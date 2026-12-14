import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const script = readFileSync(join(root, 'sw.js'), 'utf8');

function worker(addAll) {
  const events = {};
  let skipped = false;
  const self = {
    addEventListener(name, fn) { events[name] = fn; },
    skipWaiting() { skipped = true; },
  };
  const caches = { open: async () => ({ addAll }) };
  runInNewContext(script, { self, caches, Request: class { constructor(path) { this.path = path; } } });
  return {
    install() { return new Promise((waitUntil) => events.install({ waitUntil })); },
    skipped: () => skipped,
  };
}

test('Первый офлайн-запуск: сохраняются все модули, стили и значки', async () => {
  const files = ['index.html', './', 'manifest.webmanifest'];
  for (const dir of ['', 'lib', 'screens', 'css', 'widgets', 'icons']) {
    for (const entry of readdirSync(join(root, dir), { recursive: !!dir })) {
      if (/\.(js|css|png|ttf)$/.test(entry) && entry !== 'sw.js') files.push(join(dir, entry).replaceAll('\\', '/'));
    }
  }
  const sw = worker((requests) => assert.deepEqual(Array.from(requests, r => r.path).sort(), files.sort()));
  await sw.install();
  assert.ok(sw.skipped());
});

test('Прерванное обновление не активирует неполную версию', async () => {
  const sw = worker(async () => { throw Error('offline'); });
  await assert.rejects(sw.install(), /offline/);
  assert.equal(sw.skipped(), false);
});
