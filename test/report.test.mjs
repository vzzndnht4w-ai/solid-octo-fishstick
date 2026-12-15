import test from 'node:test';
import assert from 'node:assert/strict';
import { report, capitalAt, budgetSummary } from '../lib/report.js';

const tx = (amount, day, extra = {}) => ({ id: String(day), amount, person: 'max', wallet: 'max', paidFrom: 'max', method: 'card', type: 'expense', category: 'Кофе', date: '2026-01-' + String(day).padStart(2,'0'), ...extra });
const settings = { reportClasses: { max: { 'Кофе':'other', 'Жильё':'required' } } };
const state = txs => ({ viewer:'max', settings, txs, savings:[] });
const jan = txs => report(state(txs), '2026-01', '2026-01-21');

test('Итог пары исключает переводы и не делит на ноль', () => {
  assert.deepEqual(budgetSummary(0, 100), { income:0, expense:100, net:-100, rate:null });
  const a = jan([tx(10000,1,{type:'income'}),tx(2500,2),tx(5000,3,{type:'transfer',from:'max',to:'joint'}),tx(2400,4,{date:'2025-12-01'}),tx(100,30)]);
  assert.equal(a.current.rate,75);
  assert.equal(a.previous.expense,2400);
  assert.equal(a.year.expense,2500);
  assert.equal(a.weekdays[4],2500);
  assert.equal(a.months.length,1);
});

test('Скрытые покупки входят только в суммы, включая неразобранные', () => {
  const hidden = tx(20000,1,{ person:'dinara',hidden:true,category:'Подарок',note:'секрет' });
  const a = jan([hidden,tx(15000,3),tx(20000,4,{category:'Жильё'})]);
  assert.equal(a.current.expense,55000);
  assert.equal(a.unclassified,20000);
  assert.equal(a.required,20000);
  assert.equal(a.other,15000);
  assert.equal(a.top.length,2);
  assert.ok(!JSON.stringify(a).includes('Подарок'));
  assert.ok(!JSON.stringify(a).includes('секрет'));
  assert.equal(jan([{...hidden,revealOn:'2026-01-21'}]).top.length,1);
});

test('Повторяющиеся небольшие траты считаются с трёх разных дней', () => {
  const a = jan([tx(3000,1),tx(2000,1),tx(50000,2),tx(10000,3),tx(50001,4)]);
  assert.deepEqual(a.small,[{category:'Кофе',count:4,total:65000}]);
  assert.deepEqual(jan([tx(3000,1),tx(2000,1),tx(50000,2)]).small,[]);
});

test('Капитал учитывает ручную сверку, не удваивает переводы и не раскрывает скрытый счёт', () => {
  const at = new Date(2026,0,10).getTime();
  const s = state([tx(20000,1,{type:'income'}),tx(5000,4,{type:'saving',savingId:'bank',createdAt:at-1})]);
  s.savings = [{id:'bank',amount:7000,baseAt:at,history:[{at:at-1000,amount:0},{at,amount:7000}]},{id:'private',owner:'dinara',hidden:true,amount:100000}];
  assert.equal(capitalAt(s,'2026-01-09'),20000);
  assert.equal(capitalAt(s,'2026-01-10'),22000);
  assert.equal(capitalAt(s,'2025-12-31'),0);
});

test('Годовой отчёт ограничен выбранным годом и датой расчёта', () => {
  const s=state([tx(1000,2),tx(500,3,{date:'2026-12-01'}),tx(100,1,{date:'2025-03-01'})]);
  const a=report(s,'2026-12','2027-01-01');
  assert.equal(a.months.length,12);
  assert.equal(a.year.expense,1500);
  assert.equal(a.months.at(-1).capital,-1600);
});

test('Сверка кошелька меняет капитал, прощение долга нет, обе операции не меняют доход', () => {
  const a = jan([tx(35000,1,{type:'adjustment'}),tx(-2000,2,{type:'debtAdjustment'})]);
  assert.equal(a.months[0].capital,35000);
  assert.deepEqual(a.year,budgetSummary(0,0));
  assert.equal(a.top.length,0);
});
