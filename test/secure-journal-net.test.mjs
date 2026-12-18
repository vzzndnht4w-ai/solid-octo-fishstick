import test from 'node:test';
import assert from 'node:assert/strict';
import { entryNetMinor } from '../screens/secureAccounts.js';
import { walletBalance } from '../screens/secureWallets.js';

test('Entry net is exact beyond Number.MAX_SAFE_INTEGER, for negative totals and cancellation', () => {
  const income = amount => ({kind:'income',amount});
  const expense = amount => ({kind:'expense',amount});
  const max = Number.MAX_SAFE_INTEGER;
  assert.equal(entryNetMinor([]), 0n);
  assert.equal(entryNetMinor([income(max),income(2)]), 9007199254740993n);
  assert.equal(entryNetMinor([expense(max),expense(2)]), -9007199254740993n);
  const net = entryNetMinor([income(max),income(2),expense(max)]);
  assert.equal(walletBalance(String(net)), '0,02\u00a0₽');
});

test('Unreadable entry data never produces a zero or an invented expense', () => {
  for (const row of [null, {kind:'transfer',amount:3}, {kind:'expense',amount:null},
    {kind:'income',amount:-4}, {kind:'expense',amount:0.1},
    {kind:'income',amount:Number.MAX_SAFE_INTEGER+1}]) {
    const net = entryNetMinor([row]);
    assert.equal(net, null);
    assert.equal(walletBalance(net?.toString()), '—');
  }
});
