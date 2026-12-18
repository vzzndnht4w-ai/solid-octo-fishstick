import test from 'node:test';
import assert from 'node:assert/strict';
import { balanceDelta, isBalanceWallet, signedKopecks } from '../screens/secureWalletBalances.js';

test('Остаток читается со знаком с точностью до копеек без округления и потери цифр', () => {
  assert.equal(signedKopecks('12,34', true), '-1234');
  assert.equal(signedKopecks('−1 234,5'), '-123450');
  assert.equal(signedKopecks('0,00', true), '0');
  assert.equal(signedKopecks('1,001'), null);
  const max = '9'.repeat(30);
  assert.equal(signedKopecks('9'.repeat(28)+',99'), max);
  assert.equal(signedKopecks('9'.repeat(29)), null);
  assert.equal(balanceDelta('-'+max, max), '1' + '9'.repeat(29) + '8');
});

test('Корректировка доступна только своему активному личному счёту на новой схеме', () => {
  const source = {id:'test', owner:'author', scope:'personal', archived_at:null, opening_available:false, balance:'0'};
  assert.equal(isBalanceWallet(source,'author'),true);
  assert.equal(isBalanceWallet({...source,opening_available:true},'author'),true);
  assert.equal(isBalanceWallet({...source,opening_available:undefined},'author'),false);
  assert.equal(isBalanceWallet({...source,scope:'shared'},'author'),false);
  assert.equal(isBalanceWallet({...source,archived_at:'2026-01-01'},'author'),false);
  assert.equal(isBalanceWallet(source,'partner'),false);
});
