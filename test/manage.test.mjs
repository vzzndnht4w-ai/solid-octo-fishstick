import test from 'node:test';
import assert from 'node:assert/strict';
import { balancesByMethod, stats, debt } from '../ledger.js';
import { defaults } from '../store.js';
import { prepare, submit, approve, restoreTrash, trashTx, listTrash, parseTarget } from '../lib/manage.js';

const date = '2026-09-10';
const start = () => ({ ...defaults(), viewer: 'max', requests: [], trash: [], txs: [
  { id: 'a', type: 'income', amount: 50000, wallet: 'joint', method: 'card', date, person: 'max' },
  { id: 'b', type: 'expense', amount: 10000, paidFrom: 'max', scope: 'shared', shareMax: 50, method: 'cash', person: 'max', date: '2026-09-11' },
] });

test('Сверка меняет только остаток, принимает явный ноль и отклоняет неоднозначный ввод', () => {
  const s = start(), before = stats(s.txs);
  for (const bad of ['', ' ', '−', '1e3', '0,001', '5..1']) assert.throws(() => parseTarget(bad));
  assert.equal(parseTarget('0,00'), 0);
  assert.equal(parseTarget('−1 200,01'), -120001);
  submit(s, prepare(s, { kind:'adjust', wallet:'max', method:'cash', target:0 }), date);
  assert.equal(balancesByMethod(s.txs).max.cash, 0);
  assert.deepEqual(stats(s.txs), before);
  assert.equal(debt(s.txs), 5000);
});

test('Списание долга требует второго профиля и не меняет деньги', () => {
  const s = start(), before = balancesByMethod(s.txs);
  submit(s, prepare(s, {kind:'debt'}), date);
  const id = s.requests[0].id;
  assert.throws(() => approve(s, id, date));
  s.viewer = 'dinara'; approve(s, id, date);
  assert.equal(debt(s.txs), 0);
  assert.deepEqual(balancesByMethod(s.txs), before);
  assert.throws(() => approve(s, id, date));
});

test('Изменение данных отменяет старый предпросмотр и подтверждение', () => {
  const s = start(), p = prepare(s, {kind:'all'});
  submit(s, p, date);
  s.txs[0].amount++;
  assert.throws(() => submit(s, p, date));
  s.viewer = 'dinara';
  assert.throws(() => approve(s, s.requests[0].id, date));
  assert.equal(s.txs.length, 2);
});

test('Период включает обе границы. Восстановление не теряет новые операции и не дублирует', () => {
  const s = start();
  submit(s, prepare(s, {kind:'period', from:date, to:date}), date);
  s.viewer = 'dinara'; approve(s, s.requests[0].id, date);
  assert.deepEqual(s.txs.map(t=>t.id), ['b']);
  s.txs.push({...s.txs[0], id:'c'});
  const id = s.trash[0].id;
  restoreTrash(s, id);
  assert.deepEqual(s.txs.map(t=>t.id).sort(), ['a','b','c']);
  assert.throws(() => restoreTrash(s, id));
});

test('Начать заново сохраняет профили и настройки и допускает откат', () => {
  const s = start();
  s.budgets = { Дом: 10000 };
  s.settings.pins = { max: 'local' };
  submit(s, prepare(s, {kind:'reset'}), date);
  s.viewer = 'dinara'; approve(s, s.requests[0].id, date);
  assert.deepEqual(s.txs, []);
  assert.deepEqual(s.budgets, {});
  assert.equal(s.settings.pins.max, 'local');
  assert.ok(!JSON.stringify(s.trash).includes('"pins"'));
  restoreTrash(s, s.trash[0].id);
  assert.equal(s.budgets.Дом, 10000);
  assert.equal(s.txs.length, 2);
});

test('Корзина доступна ровно 30 дней', () => {
  const s = start();
  trashTx(s, s.txs.pop());
  const expires = s.trash[0].at + 30*86400000;
  assert.equal(listTrash(s, expires - 1).length, 1);
  assert.deepEqual(listTrash(s, expires), []);
  assert.throws(() => restoreTrash(s, s.trash[0].id, expires));
});

test('Нельзя обнулить зарезервированные деньги', () => {
  const s = start();
  s.txs.push({id:'goal', type:'transfer', goalId:'g', from:'joint', to:'joint', amount:1000, date});
  assert.throws(() => prepare(s, {kind:'adjust', wallet:'joint', method:'card', target:0}), /резерв/);
});

test('Выбранные личные операции восстанавливаются без согласования', () => {
  const s = start();
  s.txs[0].wallet = 'max';
  submit(s, prepare(s, {kind:'selected',ids:['a']}), date);
  assert.deepEqual(s.txs.map(t=>t.id), ['b']);
  restoreTrash(s, s.trash[0].id);
  assert.deepEqual(s.txs.map(t=>t.id), ['a','b']);
});

test('Отпечаток запроса учитывает правки, но не порядок данных на устройстве партнёра', () => {
  const s = start();
  submit(s, prepare(s, {kind:'selected', ids:['b']}), date);
  const partner = structuredClone(s);
  partner.viewer = 'dinara';
  partner.txs.reverse();
  approve(partner, s.requests[0].id, date);
  assert.deepEqual(partner.txs.map(t=>t.id), ['a']);
  assert.deepEqual(partner.requests, []);
});

test('Подтверждение одного обнуления долга на двух устройствах создаёт одинаковую запись', () => {
  const s = defaults();
  s.viewer = 'max';
  s.txs.push({id:'owed', type:'expense', amount:2000, scope:'shared', paidFrom:'max', person:'max', shareMax:50, date});
  submit(s, prepare(s, {kind:'debt'}), date);
  const a = structuredClone(s);
  const b = structuredClone(s);
  a.viewer = b.viewer = 'dinara';
  approve(a, s.requests[0].id, date);
  approve(b, s.requests[0].id, date);
  assert.equal(a.txs.at(-1).id, b.txs.at(-1).id);
  assert.equal(a.txs.at(-1).amount, -1000);
});
