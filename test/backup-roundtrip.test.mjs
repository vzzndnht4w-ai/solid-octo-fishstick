import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBackup } from '../lib/exporter.js';
import { balancesByMethod, freeJoint } from '../ledger.js';
import { balanceOf } from '../lib/savings.js';
import { backupMarks } from '../lib/backup.js';

const storage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
const { store } = await import('../store.js');
const income = { type: 'income', amount: 50000, date: '2024-02-29', person: 'max', wallet: 'joint' };
const saving = { ...income, method: 'cash', type: 'saving', savingId: 's', amount: 5000, createdAt: 12 };

test('Копия сохраняет кошельки, цель, взнос и возврат из накоплений', () => {
  store.mutate(s => {
    s.settings.pins = { max: 'local-only' };
    s.savings = [{ id: 's', amount: 0, name: 'Счёт', owner: 'joint', baseAt: 1 }];
    s.goals = [{ id: 'g', target: 20000, name: 'Поездка' }];
    s.txs = [
      { ...income, method: 'cash' }, saving, { ...saving, amount: -2000, createdAt: 13 },
      { type: 'transfer', goalId: 'g', date: income.date, amount: 4000, from: 'joint', to: 'joint' },
      { type: 'expense', amount: 500, date: income.date, method: 'cash', scope: 'shared', paidFrom: 'joint', person: 'max', shareMax: 50 },
    ].map((tx, i) => ({ ...tx, id: String(i) }));
  });
  const backup = store.exportJson();
  const wallets = balancesByMethod(store.get().txs);
  assert.ok(!backup.includes('local-only'));
  store.reset();
  store.importJson(backup);
  const { txs, savings, settings } = store.get();
  assert.equal(settings.pins.max, 'local-only');
  assert.deepEqual(balancesByMethod(txs), wallets);
  assert.equal(freeJoint(txs), 42500);
  assert.equal(balanceOf(savings[0], txs), 3000);
});

test('Старые операции без способа учитываются по карте', () => {
  const { txs } = parseBackup(JSON.stringify({ txs: [income] }));
  assert.equal(txs[0].method, 'card');
  assert.ok(txs[0].id);
});

test('Невалидная копия не заменяет ни состояние, ни запись в хранилище', () => {
  const old = store.exportJson(), saved = storage.get('we-money-v1');
  for (const data of [
    { txs: [{ ...income, wallet: undefined }] },
    { txs: [{ ...income, date: '2025-02-29' }] },
    { txs: [{ ...income, amount: 0 }] },
    { txs: [saving] },
    { txs: [{ ...income, id: 'a' }, { ...income, id: 'a' }] },
    { txs: [], recurring: [{ id: 'r' }] },
    { txs: [], goals: [null] },
    { txs: [], v: 999 },
  ]) {
    assert.throws(() => store.importJson(JSON.stringify(data)));
    assert.equal(store.exportJson(), old);
    assert.equal(storage.get('we-money-v1'), saved);
  }
});

test('Показ текста и отмена не обновляют отметку резервной копии', async () => {
  const { default: data } = await import('../screens/data.js');
  const buttons = ['backupText', 'closeOut', 'confirmBackup'].map(d => ({ dataset: { d } }));
  const root = { querySelectorAll: q => q === '[data-d]' ? buttons : [], querySelector: () => null };
  const api = { store, month: '2024-02', render() {}, toast() {} };
  data.bind(root, store.get(), api);
  const [show, close, confirm] = buttons;
  show.onclick();
  assert.equal(backupMarks().last, 0);
  assert.ok(!data.render(store.get(), api).includes('local-only'));
  close.onclick();
  assert.equal(backupMarks().last, 0);
  show.onclick();
  confirm.onclick();
  assert.ok(backupMarks().last > 0);
});

const deleted = { ...income, method: 'card', id: 'deleted', note: 'deleted-note', photo: 'data:image/jpeg;base64,AAAA' };
const seedTrash = () => store.mutate(s => {
  s.settings.pins = { max: 'local-only' };
  s.trash = [{ id: 'bin', kind: 'single', at: Date.now(), txs: [deleted] }];
});

test('Копия без корзины не переносит удалённые записи, не меняя локальный журнал', () => {
  seedTrash();
  const withTrash = store.exportJson();
  const withoutTrash = store.exportJson({ includeTrash: false });
  assert.deepEqual(parseBackup(withTrash).trash[0].txs, [deleted]);
  const safe = parseBackup(withoutTrash);
  assert.equal(Object.hasOwn(safe, 'trash'), false);
  assert.deepEqual(safe.txs, parseBackup(withTrash).txs);
  assert.deepEqual(safe.settings.pins, {});
  assert.equal(withoutTrash.includes('deleted-note'), false);
  assert.equal(withoutTrash.includes('data:image/jpeg'), false);
  assert.equal(store.get().trash[0].txs[0].id, 'deleted');

  store.importJson(withoutTrash);
  assert.deepEqual(store.get().trash, []);
  assert.equal(store.get().settings.pins.max, 'local-only');
  store.importJson(withTrash);
  assert.deepEqual(store.get().trash[0].txs, [deleted]);
});

test('Экран Данные применяет флажок и к тексту, и к файлу', async () => {
  seedTrash();
  const { default: data } = await import('../screens/data.js');
  const buttons = ['backupText', 'backup'].map(d => ({ dataset: { d } }));
  const checkbox = { checked: true };
  const root = {
    querySelectorAll: q => q === '[data-d]' ? buttons : [],
    querySelector: q => q === '#backupTrash' ? checkbox : null,
  };
  const api = { store, month: '2024-02', today: () => '2024-02-29', render() {}, toast() {} };
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const files = [];
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true, value: { canShare: () => true, share: async ({ files: [file] }) => files.push(await file.text()) },
  });
  const html = () => data.render(store.get(), api);
  try {
    assert.match(html(), /id="backupTrash"[^>]+checked/);
    data.bind(root, store.get(), api);
    const [backupText, backupFile] = buttons;
    backupText.onclick();
    assert.match(html(), /deleted-note/);
    checkbox.checked = false;
    checkbox.onchange();
    assert.doesNotMatch(html(), /deleted-note/);
    backupText.onclick();
    assert.doesNotMatch(html(), /deleted-note/);
    await backupFile.onclick();
    assert.equal(Object.hasOwn(parseBackup(files[0]), 'trash'), false);
    assert.deepEqual(parseBackup(files[0]).settings.pins, {});
    checkbox.checked = true;
    checkbox.onchange();
    await backupFile.onclick();
    assert.equal(parseBackup(files[1]).trash[0].txs[0].note, 'deleted-note');
    assert.deepEqual(parseBackup(files[1]).settings.pins, {});
  } finally {
    data.leave();
    if (nav) Object.defineProperty(globalThis, 'navigator', nav);
    else delete globalThis.navigator;
  }
});
