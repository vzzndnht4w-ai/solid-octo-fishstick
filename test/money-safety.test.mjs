import test from 'node:test';
import assert from 'node:assert/strict';
import { accountRemovalError, applyOp, availableForSaving, balanceOf, checkMove, removalError, withPoint } from '../lib/savings.js';

const income = { type: 'income', id: 'salary', wallet: 'joint', method: 'card', amount: 100000 };
const reserve = { type: 'transfer', id: 'deposit', goalId: 'trip', from: 'joint', to: 'joint', amount: 80000 };
const move = { type: 'saving', id: 'move', savingId: 'bank', amount: 50000, wallet: 'joint', method: 'card', createdAt: 2 };
const bank = withPoint({ id: 'bank' }, 0, 1);

test('Накопления учитывают и резерв, и способ оплаты', () => {
  const txs = [income, reserve];
  const limit = availableForSaving(txs, 'joint', 'card');
  assert.equal(limit, 20000);
  assert.equal(checkMove(20000, 1, limit), '');
  assert.ok(checkMove(20001, 1, limit));
  assert.equal(availableForSaving(txs, 'joint', 'cash'), 0);
  assert.equal(availableForSaving([...txs, { ...income, wallet: 'max' }], 'max', 'card'), 100000);
});

test('Удаление взноса не может обнулить уже потраченный резерв или присвоить деньги другой цели', () => {
  const txs = [income, reserve, { ...reserve, id: 'return', amount: -30000 }, { ...reserve, id: 'other', goalId: 'car', amount: 30000 }];
  assert.ok(removalError({ txs }, 'deposit'));
  assert.ok(removalError({ txs }, 'salary'));
  assert.ok(removalError({ txs }, 'return'));
  assert.equal(removalError({ txs }, 'other'), '');
});

test('Ручная сверка остатка запрещает удаление учтённого перевода', () => {
  const txs = [income, move];
  const { item } = applyOp(bank, 'in', 10000, 3, txs);
  assert.equal(balanceOf(item, txs), 60000);
  assert.ok(removalError({ txs, savings: [item] }, 'move'));
  assert.equal(removalError({ txs, savings: [bank] }, 'move'), '');
});

test('Связанный счёт и использованный взнос нельзя удалить даже при нулевом остатке', () => {
  const state = { savings: [bank], txs: [income, move, { ...move, amount: -50000, id: 'undo', createdAt: 4 }] };
  assert.ok(accountRemovalError(state, bank.id));
  assert.ok(removalError(state, 'move'));
  assert.equal(removalError(state, 'undo'), '');
  assert.equal(accountRemovalError({ savings: [bank], txs: [] }, bank.id), '');
  assert.ok(accountRemovalError({ savings: [{ ...bank, amount: 1 }], txs: [] }, bank.id));
});
