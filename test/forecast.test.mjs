import test from 'node:test';
import assert from 'node:assert/strict';
import { forecast, scheduled, purchase, goalEstimate, nextPayday } from '../lib/forecast.js';

const today = '2026-02-14';
const rule = (id, day, tpl) => ({ id, day, tpl });
const income = { type: 'income', amount: 4660000, wallet: 'joint', date: today };
const rent = { type: 'expense', amount: 1200000, paidFrom: 'joint' };
const plan = { id: 'household', payday: 26, reserve: 500000 };
const state = { txs: [income], plans: [plan], recurring: [rule('rent', 18, rent)] };

test('До зарплаты резервируем обязательные платежи, не тратим будущий доход и исключаем личные траты', () => {
  const f = forecast({ ...state, recurring: [...state.recurring, rule('pay', 26, income),
    rule('extra', 15, income), rule('mine', 15, { ...rent, paidFrom: 'max' })] }, today);
  assert.equal(f.days, 12);
  assert.equal(f.daily, 246666);
  assert.equal(f.free, 2960000);
  assert.equal(f.monthEnd, 4660000 * 3 - 1200000);
  assert.deepEqual(purchase(f, 2960001), { daily: 0, free: -1 });
  assert.equal(purchase(f, 80000).daily, 240000);
});
test('Конец месяца, високосный февраль и декабрь', () => {
  assert.equal(nextPayday('2028-02-27', 31), '2028-02-29');
  assert.equal(nextPayday('2026-02-28', 31), '2026-03-31');
  assert.equal(nextPayday('2026-12-30', 1), '2027-01-01');
  assert.equal(forecast({}, '2026-12-31').days, 1);
});
test('Запланированный, проведённый и пропущенный платежи не дублируются', () => {
  const recurring = [{...rule('a',18,rent), createdAt:'2026-03-20'}, {...rule('b',18,rent), lastRun:'2026-02'}, rule('c',18,rent)];
  const txs = [income, { ...rent, date:'2026-02-18', recurringId:'c' }];
  assert.deepEqual(scheduled({txs, recurring},today,30), []);
  const f = forecast({ txs, recurring, plans:[plan] },today);
  assert.equal(f.free,2960000);
});
test('Автоматический срок до общей зарплаты, переводы и цели', () => {
  const txs = [income, { type:'transfer',from:'joint',to:'joint',goalId:'a',amount:100000,date:today }];
  const recurring = [rule('salary',20,{...income,category:'Зарплата'}),rule('out',19,{type:'transfer',from:'joint',to:'max',amount:300000})];
  const f = forecast({txs,recurring},today);
  assert.equal(f.days,6);
  assert.equal(f.free,4260000);
  assert.equal(f.monthEnd,8920000);
});
test('Оценка цели учитывает месяцы без взносов и выводы', () => {
  const goal = {id:'a',target:100000};
  const move = {type:'transfer',goalId:'a',amount:40000,date:'2025-11-15'};
  assert.equal(goalEstimate(goal,[move,{...move,amount:-10000,date:'2026-01-10'}],today).eta,'2026-09');
  assert.equal(goalEstimate(goal,[],today).eta,null);
});
