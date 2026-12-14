import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveKeys, makeInvite, openRecord, sealRecord } from '../lib/sync-core.js';

const storage = () => {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
};
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();
const pair = { url: 'https://pair.example', key: 'test', code: 'TEST' };
globalThis.location = { hash: makeInvite('', pair), pathname: '/', search: '' };
globalThis.history = { replaceState() { location.hash = ''; } };
const { store } = await import('../store.js');
const sync = await import('../lib/sync.js');
const keys = await deriveKeys(pair.code);
const income = id => ({ id, amount: 10000, type: 'income', person: 'max', wallet: 'max', method: 'card', date: '2026-10-10', category: 'Зарплата' });
const ok = (rows = []) => ({ ok: true, json: async () => rows });

test('Замена проходит только после загрузки без ошибок и без новых местных правок', async () => {
  store.add(income('local'));
  store.mutate(st => { st.savings = [{ id: 'old', name: 'Счёт', amount: 1000 }]; });
  const before = store.exportJson();
  globalThis.fetch = async () => ({ ok: false, status: 503 });
  await assert.rejects(sync.connect(pair, 'replace'), /503/);
  assert.equal(store.exportJson(), before);
  assert.equal(sync.isConnected(), false);
  assert.deepEqual(sync.peekPendingInvite(), pair);
  assert.deepEqual((await import('../lib/sync.js?refresh')).peekPendingInvite(), pair);
  globalThis.fetch = async () => ok();
  await assert.rejects(sync.connect(pair, 'replace'), /нет записей/);
  assert.equal(store.exportJson(), before);
  const row = { ...await sealRecord(keys, { id: 'tx:remote', data: income('remote'), u: 1 }), srv: 1 };
  globalThis.fetch = async () => { store.add(income('new')); return ok([row]); };
  await assert.rejects(sync.connect(pair, 'replace'), /изменились/);
  assert.equal(store.get().txs.length, 2);
  globalThis.fetch = async () => ok([row]);
  await sync.connect(pair, 'replace');
  assert.deepEqual(store.get().txs.map(t => t.id), ['remote']);
  assert.deepEqual(store.get().savings, []);
  assert.equal(sync.peekPendingInvite(), null);
  sync.disconnect();
});

test('Отказ отправки не теряет запись и удаление, повтор сохраняет метку времени', async () => {
  store.reset();
  globalThis.fetch = async () => ok();
  await sync.connect(pair);
  for (const deleted of [false, true]) {
    if (deleted) store.remove('test');
    else store.add(income('test'));
    const attempts = [];
    globalThis.fetch = async (url, opts) => {
      if (url.endsWith('sync_pull')) return ok();
      for (const row of JSON.parse(opts.body).p_rows) attempts.push(await openRecord(keys, row));
      return attempts.length === 1 ? { ok: false, status: 503 } : ok();
    };
    await sync.syncNow();
    assert.equal(sync.getStatus().state, 'error');
    const saved = () => JSON.parse(localStorage.getItem('we-money-sync')).known['tx:test'];
    assert.equal(saved().dirty, true);
    await sync.syncNow();
    await sync.syncNow();
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[0], attempts[1]);
    assert.equal(attempts[1].deleted, deleted);
    assert.ok(!saved().dirty);
  }
  sync.disconnect();
});
