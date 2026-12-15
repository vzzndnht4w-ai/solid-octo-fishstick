import test from 'node:test';
import assert from 'node:assert/strict';
import { balances, debt, stats, validate } from '../ledger.js';
import { collect, applyRemote } from '../lib/sync-core.js';
import { parseBackup, toCsv } from '../lib/exporter.js';

const adjustment = { id:'reconcile', date:'2026-10-12', type:'adjustment', person:'max', wallet:'joint', method:'cash', amount:-2250 };
const correction = { id:'writeoff', date:adjustment.date, type:'debtAdjustment', person:'max', amount:-10000 };
test('Корректировки отделены от оборота и отражаются в копии и CSV', () => {
  const txs = [adjustment,correction];
  for (const t of txs) {
    assert.deepEqual(validate(t), []);
    assert.ok(validate({...t,amount:0}).length);
  }
  assert.equal(debt(txs), -10000);
  assert.equal(balances(txs).joint,-2250);
  assert.deepEqual(stats(txs),stats([]));
  assert.deepEqual(parseBackup(JSON.stringify({txs})).txs, txs);
  assert.match(toCsv(txs,{viewer:'max'}), /Корректировка/);
});
test('Перевод внутри одного кошелька меняет только именованные счета', () => {
  const tx = {type:'transfer',from:'max',to:'max',fromAccountId:'bank1',toAccountId:'bank2',amount:2500};
  assert.deepEqual(validate(tx), []);
  assert.ok(validate({...tx,toAccountId:'bank1'}).length);
  assert.deepEqual(balances([tx]),balances([]));
  assert.equal(debt([tx]),0);
});
test('Ошибка записи отменяет всю группу изменений', async () => {
  const {store}=await import('../store.js?atomic');
  globalThis.localStorage={getItem:()=>null,setItem(){throw Error('quota')}};
  const old=store.exportJson();
  assert.throws(()=>store.atomic(s=>s.txs.push(adjustment)),/quota/);
  assert.equal(store.exportJson(),old);
});
test('Синхронизация переносит планы, запросы и историю, корзина остаётся локальной', async () => {
  const {defaults}=await import('../store.js');
  const a=defaults(),b=defaults();
  for(const name of ['accounts','plans','pairPlans','requests','changes','trash']) a[name].push({id:name});
  for(const [id,data] of collect(a)) applyRemote(b,{}, {id,data,u:1});
  assert.deepEqual(b.trash,[]);
  for(const name of ['accounts','plans','pairPlans','requests','changes']) assert.deepEqual(b[name],a[name]);
});
