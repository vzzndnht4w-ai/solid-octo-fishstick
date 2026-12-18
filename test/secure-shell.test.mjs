import test from 'node:test';
import assert from 'node:assert/strict';
import {secureDock, securePlanGroups, secureStatement, summarizeWallets} from '../screens/secureShell.js';

test('secure home sums only readable active wallet totals in exact minor units', () => {
  const personal = (owner,balance,extra) => ({owner,balance,scope:'personal',kind:'card',...extra});
  const data = [
    personal('self','9007199254740991'),personal('self','9007199254740991'),personal('self','-5',{kind:'cash'}),
    personal('self','400',{archived_at:'old'}),personal('partner','999999999'),
    {owner:'partner',scope:'shared',kind:'other',balance:'160'},
  ];
  assert.deepEqual(summarizeWallets(data,'personal','self',true), {
    total:18014398509481977n,parts:[['На карте',18014398509481982n],['Наличные',-5n]],
  });
  assert.equal(summarizeWallets(data,'shared','self',true).total,160n);
  assert.equal(summarizeWallets(data,'shared','self',false),null);
  assert.equal(summarizeWallets(data,'private','self',true),null);
  assert.equal(summarizeWallets(data,'personal',null,true),null);
  assert.equal(summarizeWallets([],'personal','self',true),null);
  assert.equal(summarizeWallets([...data,personal('self',3)],'personal','self',true),null);
  assert.equal(summarizeWallets([personal('self','0')],'personal','self',true).total,0n);
});

test('shell never presents a sheet for disabled actions or unavailable balances', () => {
  const rendered = securePlanGroups(new Set(['budgets']), () => false);
  assert.match(rendered, /data-act="budgets"[^>]+disabled/);
  assert.match(rendered, /Календарь платежей/);
  assert.doesNotMatch(rendered,/data-act="schedules"/);
  assert.doesNotMatch(secureStatement(null,'shared',false,String,'данные недоступны'),/Общий баланс/);
  assert.doesNotMatch(secureStatement({total:937n,parts:[['На карте',937n]]},'shared',true,String,''),/937/);
  assert.match(secureDock('plans',false,true),/class="on" aria-current="page"[\s\S]*data-act="plans"/);
});
