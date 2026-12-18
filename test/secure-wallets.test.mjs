import test from 'node:test';
import assert from 'node:assert/strict';
import { entryRequest, fetchWallets, walletBalance, walletField } from '../screens/secureWallets.js';

test('Остаток счёта точен за пределами безопасного JS Number', () => {
  assert.equal(walletBalance('90071992547409910001').replaceAll('\u00a0', ' '), '900 719 925 474 099 100,01 ₽');
  assert.equal(walletBalance('-101').replaceAll('\u00a0', ' '), '−1,01 ₽');
  assert.equal(walletBalance('0').replaceAll('\u00a0', ' '), '0 ₽');
  assert.equal(walletBalance(100), '—');
});

test('Выбор счёта ограничен областью и сохраняет существующую архивную привязку', async () => {
  const list = await fetchWallets(async () => [
    {id:'ours',owner:'me',scope:'personal',name:'Карта'},
    {id:'theirs',owner:'partner',scope:'personal',name:'Чужой личный'},
    {id:'shared',owner:'partner',scope:'shared',name:'Дом'},
    {id:'archived',owner:'me',scope:'personal',name:'Старая карта',archived_at:'2027-01-01'},
  ], 'me');
  assert.deepEqual(list.map(w => w.id), ['ours','shared','archived']);
  assert.match(walletField(list,'personal'), /ours/);
  assert.doesNotMatch(walletField(list,'personal'), /shared|archived/);
  assert.match(walletField(list,'personal','archived'), /value="archived" selected/);
  assert.match(walletField(list,'shared'), /shared/);
  assert.match(walletField(null,'personal','archived'), /Текущая привязка сохранится/);
});

test('Привязка и отвязка используют только атомарный RPC; обычная запись не зависит от обновления схемы', () => {
  const params = {p_id:'entry',p_amount:101};
  assert.deepEqual(entryRequest(params,undefined,undefined), ['entry_save',params]);
  assert.deepEqual(entryRequest(params,'card',null), ['entry_save_with_wallet',{...params,p_wallet_id:'card'}]);
  assert.deepEqual(entryRequest(params,undefined,'archive'), ['entry_save_with_wallet',{...params,p_wallet_id:'archive'}]);
  assert.deepEqual(entryRequest(params,'','archive'), ['entry_save_with_wallet',{...params,p_wallet_id:null}]);
});
