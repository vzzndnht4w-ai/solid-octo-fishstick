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


const ownEntry = {id:'own',owner:'author',title:'Тестовая покупка',date:'2026-01-01',scope:'shared',amount:13550,kind:'expense'};
const partnerEntry = {...ownEntry,id:'partner',owner:'partner',title:'Покупка партнёра'};
const missingRpc = () => Object.assign(Error('PGRST202'), {status:404});

async function journal(t, legacy = false) {
  const confirm = globalThis.confirm;
  const prompts = [];
  globalThis.confirm = message => { prompts.push(message); return true; };
  t.after(() => {
    if (confirm === undefined) delete globalThis.confirm;
    else globalThis.confirm = confirm;
  });
  const calls = [];
  const status = {textContent:'',focus() {}}, alert = {textContent:'',focus() {}};
  const root = {
    innerHTML: '', setAttribute() {}, removeAttribute() {},
    querySelector: selector => selector === '[role=alert]' ? alert : selector === '[role=status]' ? status : null,
  };
  let active = [ownEntry, partnerEntry], trash = [];
  const session = {user:{id:'author',email:'author@example.test'}};
  const api = {
    settings: () => ({}), session: () => session,
    rpc: async (name, params) => {
      calls.push(name);
      switch (name) {
        case 'we_pair_state': return {members:2};
        case 'we_entry_list': return active;
        case 'we_entry_to_trash':
          if (legacy) throw missingRpc();
          assert.deepEqual(params, {p_id:ownEntry.id});
          active = [partnerEntry];
          trash = [{...ownEntry,deleted_at:'2026-01-01T10:00:00Z',expires_at:'2026-01-31T10:00:00Z'}];
          return {id:ownEntry.id};
        case 'we_entry_trash':
          if (legacy) throw missingRpc();
          return trash;
        case 'we_entry_restore':
          assert.deepEqual(params, {p_id:ownEntry.id});
          trash = [];
          active = [ownEntry,partnerEntry];
          return {id:ownEntry.id};
        case 'we_entry_delete':
          active = [partnerEntry];
          throw Error('The old permanent-delete endpoint must never be called');
        default: throw Error('Unexpected RPC: ' + name);
      }
    },
  };
  await renderSecure(root, api);
  return {root, calls, prompts, alert, async click(act, id) {
    const button = {dataset:{act,id},closest:() => null};
    root.onclick({target:{closest: selector => selector === '[data-act]' ? button : null}});
    await new Promise(resolve => setImmediate(resolve));
  }};
}

test('Корзина отдельного журнала: запись автора возвращается в тот же раздел', async t => {
  const ui = await journal(t);
  await ui.click('shared');
  await ui.click('operations');
  assert.match(ui.root.innerHTML, /Тестовая покупка/);
  assert.match(ui.root.innerHTML, /Покупка партнёра/);
  assert.doesNotMatch(ui.root.innerHTML, /data-act="to-trash" data-id="partner"/);
  await ui.click('to-trash', ownEntry.id);
  assert.match(ui.prompts[0], /Партнёр тоже перестанет её видеть/);
  assert.match(ui.root.innerHTML, /Операция в корзине/);
  assert.doesNotMatch(ui.root.innerHTML, /Тестовая покупка/);
  await ui.click('trash');
  assert.match(ui.root.innerHTML, /Восстановить: Тестовая покупка/);
  assert.match(ui.root.innerHTML, /datetime="2026-01-31T10:00:00Z"/);
  assert.doesNotMatch(ui.root.innerHTML, /Покупка партнёра/);
  await ui.click('restore', ownEntry.id);
  assert.match(ui.root.innerHTML, /Операция восстановлена в общем журнале/);
  assert.match(ui.root.innerHTML, /Корзина пуста/);
  await ui.click('shared');
  await ui.click('operations');
  assert.match(ui.root.innerHTML, /Тестовая покупка/);
  assert.ok(!ui.calls.includes('we_entry_delete'));
});

test('До миграции новый интерфейс не вызывает необратимое удаление', async t => {
  const ui = await journal(t, true);
  await ui.click('shared');
  await ui.click('operations');
  await ui.click('to-trash', ownEntry.id);
  assert.match(ui.alert.textContent, /Корзина пока не подключена/);
  assert.match(ui.root.innerHTML, /Тестовая покупка/);
  assert.ok(ui.calls.includes('we_entry_to_trash'));
  assert.ok(!ui.calls.includes('we_entry_delete'));
  await ui.click('trash');
  assert.match(ui.alert.textContent, /обновить SQL/);
  assert.doesNotMatch(ui.root.innerHTML, /Корзина пуста/);
  await ui.click('shared');
  await ui.click('operations');
  assert.match(ui.root.innerHTML, /Тестовая покупка/);
});
