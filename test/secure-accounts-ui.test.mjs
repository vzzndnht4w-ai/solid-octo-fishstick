import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderSecure } from '../screens/secureAccounts.js';

test('setup distinguishes saving local settings from a verified connection', async () => {
  const root = { innerHTML: '', setAttribute() {}, removeAttribute() {}, querySelector: () => null };
  let cfg, calls = 0;
  const api = {
    settings: () => cfg,
    configure: (url, key) => { cfg = { url, key }; },
    session: () => null,
    rpc: () => { calls++; throw Error('local setup must not access the backend'); },
  };
  await renderSecure(root, api);
  assert.match(root.innerHTML, /Отдельные аккаунты/);
  assert.match(root.innerHTML, /Прежние операции остаются в старом журнале/);
  assert.match(root.innerHTML, /Сохранить настройки/);
  const Orig = globalThis.FormData;
  try {
    globalThis.FormData = class { *[Symbol.iterator]() { yield ['url','https://qa.example.test']; yield ['key','test-only']; } };
    root.onsubmit({ preventDefault() {}, target: { dataset: { form: 'setup' } } });
    await new Promise(resolve => setImmediate(resolve));
  } finally { globalThis.FormData = Orig; }
  assert.match(root.innerHTML, /Настройки сохранены\. Подключение проверится при входе/);
  assert.match(root.innerHTML, /Вход в аккаунт/);
  assert.equal(calls, 0);
});
