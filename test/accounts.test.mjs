import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileAccount, accountTotals, openingTx, validAccount, accountError, accountDelta } from '../lib/accounts.js';
import { balances, debt, stats, validate } from '../ledger.js';

const bank = { id:'one', name:'Банк', kind:'bank', color:'cherry', owner:'max', method:'card' };
const second = { ...bank, id:'two', kind:'crypto', name:'Монеты' };
const accounts = [bank, second];
const income = { type:'income', amount:10000, person:'max', wallet:'max', method:'card' };

test('Счета проверяют владельца, вид и привязку к способу оплаты', () => {
  assert.ok(validAccount(bank));
  assert.ok(!validAccount({...bank, kind:'cash'}));
  assert.equal(accountError({...income, accountId:'one'}, accounts), '');
  assert.ok(accountError({...income, wallet:'joint', accountId:'one'}, accounts));
  assert.ok(accountError({...income, accountId:'missing'}, accounts));
});

test('Распределение старых денег не меняет общий остаток, доход и долг', () => {
  const opening = openingTx(bank, 7500, true, 'max', '2026-07-01');
  const move = {...opening, amount:1000, fromAccountId:bank.id, toAccountId:second.id};
  const txs = [income, opening, move];
  assert.deepEqual(validate(opening), []);
  assert.deepEqual(validate(move), []);
  assert.ok(validate({...move, toAccountId:bank.id}).length);
  const { amounts, rest } = accountTotals(txs, accounts);
  assert.equal(amounts.get('one'),6500);
  assert.equal(amounts.get('two'),1000);
  assert.equal(rest.max.card,2500);
  assert.deepEqual(stats(txs),stats([income]));
  assert.equal(debt(txs),0);
  assert.equal(balances(txs).max,10000);
});

test('Кредитная задолженность и остатки в валюте учёта не искажают статистику', () => {
  const credit = {...bank, kind:'credit'};
  const tx = openingTx(credit, -5000, false, 'max', '2026-07-01');
  assert.deepEqual(validate(tx), []);
  const txs = [tx,{...income, accountId:bank.id}];
  assert.equal(balances(txs).max,5000);
  assert.equal(accountTotals(txs, [credit]).rest.max.card,0);
  assert.equal(stats(txs).max.earned,10000);
  assert.equal(accountDelta({type:'expense',accountId:bank.id,amount:300},bank.id),-300);
  assert.equal(accountDelta({type:'saving',accountId:bank.id,amount:-250},bank.id),250);
});

test('Сверка меняет один счёт, сохраняет доход и отклоняет повтор', () => {
  const s = {txs:[{...income,accountId:'one'}],viewer:'max',accounts};
  reconcileAccount(s,'one',10000,0,'2026-03-01');
  assert.equal(accountTotals(s.txs,s.accounts).amounts.get('one'),0);
  assert.equal(balances(s.txs).max,0);
  assert.equal(stats(s.txs).max.earned,10000);
  assert.throws(()=>reconcileAccount(s,'one',10000,0,'2026-03-01'),/изменился/);
});
