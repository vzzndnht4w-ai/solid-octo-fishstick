import test from 'node:test';
import assert from 'node:assert/strict';
import { categorizedEntryRequest, categoryField, fetchCategories } from '../screens/secureCategories.js';

test('В операции видны категории той же области и вида; прежняя архивная — только у самой записи', async () => {
  const list = await fetchCategories(async () => [
    {id:'private',scope:'personal',owner:'partner',kind:'expense',name:'Чужая личная'},
    {id:'mine',scope:'personal',owner:'author',kind:'expense',name:'&Еда'},
    {id:'old',scope:'personal',owner:'author',kind:'expense',name:'Старая',archived_at:'2026-01-01'},
    {id:'income',scope:'personal',owner:'author',kind:'income',name:'Дивиденды'},
    {id:'shared',scope:'shared',owner:'partner',kind:'expense',name:'Для дома'},
  ],'author');
  assert.match(categoryField(list,'personal','expense'), /&amp;Еда/);
  assert.doesNotMatch(categoryField(list,'personal','expense'), /Чужая|Старая|Дивиденды|Для дома/);
  const entry = {kind:'expense',category_id:'old'};
  assert.match(categoryField(list,'personal','expense',entry), /Старая · В архиве/);
  assert.match(categoryField(list,'personal','income',entry), /Для нового типа выберите другую/);
  assert.doesNotMatch(categoryField(list,'personal','income',entry), /Старая/);
});

test('Одним RPC сохраняются счёт и категория; неизвестная совместимость не очищает старую ссылку', () => {
  const params = {p_id:'entry',p_kind:'expense'};
  assert.equal(categorizedEntryRequest(params,{},undefined),null);
  assert.deepEqual(categorizedEntryRequest(params,{wallet_id:'card',category_id:'food'}),[
    'entry_save_with_category',{...params,p_wallet_id:'card',p_category_id:'food'},
  ]);
  const previous = {wallet_id:'card',category_id:'food',kind:'expense'};
  assert.deepEqual(categorizedEntryRequest(params,{},previous),[
    'entry_save_with_category',{...params,p_wallet_id:'card',p_category_id:'food'},
  ]);
  assert.deepEqual(categorizedEntryRequest({...params,p_kind:'income'},{category_id:''},previous),[
    'entry_save_with_category',{...params,p_kind:'income',p_wallet_id:'card',p_category_id:null},
  ]);
  assert.throws(() => categorizedEntryRequest({...params,p_kind:'income'}, {}, previous), /загрузите список категорий/);
});
