import test from 'node:test';
import assert from 'node:assert/strict';
test('экспорт не содержит PIN-хэшей', async () => {
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const { store } = await import('../store.js?clean');
  store.mutate((s) => { s.settings.pins = { max: 'salt$hash' }; });
  assert.ok(!store.exportJson().includes('salt$hash'));
});
test('повреждённая копия не ломает схему', async () => {
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const { store } = await import('../store.js');
  store.importJson(JSON.stringify({ txs: [], goals: null, recurring: null, budgets: null, settings: { pins: null }, categories: null }));
  const s = store.get();
  assert.ok(Array.isArray(s.goals) && Array.isArray(s.recurring) && typeof s.budgets === 'object' && typeof s.settings.pins === 'object');
});

test('вторая вкладка добавляет к актуальному состоянию до события storage', async () => {
  let raw = null;
  globalThis.localStorage = { getItem: () => raw, setItem: (_, v) => { raw = v; } };
  const {store: a} = await import('../store.js?first');
  const {store: b} = await import('../store.js?second');
  a.add({ amount: 10000 });
  b.add({ amount: 20000 });
  assert.deepEqual(JSON.parse(raw).txs.map(t => t.amount), [10000, 20000]);
});

test('ошибка записи при восстановлении оставляет прежние данные в памяти и на диске', async () => {
  let raw = null;
  globalThis.localStorage = { getItem: () => raw, setItem: (_, v) => { raw = v; } };
  const { store } = await import('../store.js?quota');
  store.add({ amount: 10000 });
  const before = raw;
  localStorage.setItem = () => { throw Error('quota'); };
  assert.throws(() => store.importJson('{"txs":[]}'), /quota/);
  assert.equal(store.get().txs.length, 1);
  assert.equal(raw, before);
});
