import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate, readAmount, statement, splitExpense } from '../lib/input.js';

test('Калькулятор учитывает приоритет операций и округляет до копеек', () => {
  assert.equal(calculate('1 234,50 + 10 × 2'), 125450);
  assert.equal(calculate('3,01/2'), 151);
  for (const bad of ['10/0','-2','0','1+','1.2.3','2e4']) assert.equal(calculate(bad), null);
});

test('Голосовой ввод и распознавание чека выбирают сумму, а не время', () => {
  assert.equal(readAmount('продукты 450 рублей'), 45000);
  assert.equal(readAmount('09:12\nСумма 1 567,89 ₽\nБаланс 5 400 ₽'), 156789);
  assert.equal(readAmount('чек без суммы'), null);
});

test('Деление чека сохраняет итог, счёт и единственный номер чека', () => {
  const tx = { type: 'expense', amount: 18090, accountId: 'c', category: 'Еда', receipt: '123' };
  const out = splitExpense(tx, [{ category: 'Дом', sum: '100' }, { category: 'Подарки', sum:'30,1' }]);
  assert.deepEqual(out.map(t=>t.amount), [5080,10000,3010]);
  assert.ok(out.every(t=>t.accountId==='c'));
  assert.equal(out.filter(t=>t.receipt).length,1);
  assert.throws(()=>splitExpense(tx,[{ category: 'Еда', sum:'30' }]));
  assert.throws(()=>splitExpense(tx,[{ category: 'Дом', sum:'180,90' }]));
});

test('Выписка с кавычками, датой и валютой проверяется построчно', () => {
  const input='Дата операции;Сумма платежа;Валюта платежа;Описание;Статус\n14.12.2026 10:11;-1 009,50;RUB;"Кофе; чай";OK\n2026-12-01;500;RUB;Доход;OK\n31.02.2026;100;RUB;;OK\n14.12.2026;34;USD;;OK\n14.12.2026;1;RUB;;FAILED';
  const { rows, skipped }=statement(input,'max');
  assert.equal(skipped,3);
  assert.equal(rows[0].note,'Кофе; чай');
  assert.equal(rows[0].amount,100950);
  assert.equal(rows[0].type,'expense');
  assert.equal(rows[1].type,'income');
  assert.equal(rows[0].date,'2026-12-14');
  assert.throws(()=>statement('Сумма;непонятное\n1;2','max'));
});

test('CSV не принимает повторный экспорт перевода как покупку', () => {
  const csv = 'Дата;Тип;Сумма\n01.02.2026;Перевод;200\n02.02.2026;Расход;15,20';
  const { rows, skipped } = statement(csv, 'dinara');
  assert.equal(skipped, 1);
  assert.equal(rows[0].paidFrom, 'dinara');
  assert.equal(rows[0].amount, 1520);
});
