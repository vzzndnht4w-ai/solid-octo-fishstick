import test from 'node:test';
import assert from 'node:assert/strict';
import { filterHistory, historyEntries, historyOptions } from '../screens/secureHistory.js';

const row = (id, fields = {}) => ({id,owner:'me',scope:'personal',date:'2026-01-03',kind:'expense',title:'Ёлка дома',...fields});
const list = [
  row('a',{wallet_id:'card',category_id:'food'}),
  row('b',{date:'2026-01-01',kind:'income',title:'Ёлка дома',wallet_id:'card'}),
  row('c',{date:'2026-01-03',title:'В другой комнате',category_id:'food'}),
  row('d',{owner:'another',title:'Не показывать'}),
  row('e',{owner:'another',scope:'shared'}),
  row('f',{deleted_at:'2026-01-03'}),
];
const ids = items => items.map(t => t.id);
test('Личные и общие снимки изолированы, корзина исключена', () => {
  assert.deepEqual(ids(historyEntries(list,'personal','me',true)),['a','b','c']);
  assert.deepEqual(ids(historyEntries(list,'shared','me',true)),['e']);
  assert.deepEqual(historyEntries(list,'shared','me',false),[]);
  assert.deepEqual(historyEntries(list,'personal',null,true),[]);
});
test('Текст ё/е, обе границы периода, и пересечение всех фильтров', () => {
  const personal = historyEntries(list,'personal','me',true);
  assert.deepEqual(ids(filterHistory(personal,{query:'  ДОМА   елка ',from:'2026-01-03',to:'2026-01-03',kind:'expense',wallet:'card',category:'food'})),['a']);
  assert.deepEqual(ids(filterHistory(personal,{from:'2026-01-01',to:'2026-01-01',kind:'income',category:'@unlinked'})),['b']);
  assert.deepEqual(ids(filterHistory(personal,{wallet:'@unlinked',category:'food'})),['c']);
  assert.deepEqual(filterHistory(personal,{query:'<b>совпадений нет</b>'}),[]);
  assert.deepEqual(ids(filterHistory(personal)),['a','b','c']);
});
test('Справочники показывают только используемые доступные привязки, включая архивные', () => {
  const refs = [
    {id:'card',name:'Карта',scope:'personal',owner:'me',archived_at:'2026-01-03'},
    {id:'unused',name:'Неиспользуемый',scope:'personal',owner:'me'},
    {id:'foreign',name:'Чужой счёт',scope:'personal',owner:'different'},
    {id:'other-scope',name:'Общий',scope:'shared',owner:'me'},
  ];
  const entries = [...list,row('x',{wallet_id:'foreign'}),row('y',{wallet_id:'other-scope'})];
  assert.deepEqual(historyOptions(refs,entries,'wallet_id','personal','me'),
    [{id:'card',name:'Карта',archived:true}]);
  assert.deepEqual(historyOptions(null,entries,'wallet_id','personal','me'),[]);
});
