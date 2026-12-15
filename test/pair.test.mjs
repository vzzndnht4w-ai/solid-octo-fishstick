import test from 'node:test';
import assert from 'node:assert/strict';
import { askApproval, decide, pairMode, monthPlan, setPair, votes, vote } from '../lib/pair.js';

const tx = {type:'expense', scope:'shared', person:'max', paidFrom:'joint', method:'card', shareMax:60, date:'2026-04-03', category:'Жильё', amount:10000};
const init = () => ({viewer:'max', txs:[], pairPlans:[], goals:[]});
const api = s => ({store:{get:()=>s, atomic:fn=>fn(s)}});
test('порог действует со значения включительно, личные расходы исключены', () => {
  const s = init();
  assert.equal(pairMode(s), 'shared');
  assert.equal(askApproval(api(s), tx), false);
  setPair(s, {id:'rules', mode:'separate', threshold:10000});
  assert.equal(pairMode(s),'separate');
  assert.equal(askApproval(api(s), {...tx,scope:'personal',paidFrom:'max'}),false);
  assert.equal(askApproval(api(s), {...tx,amount:9999}),false);
  assert.equal(askApproval(api(s), tx), true);
  assert.equal(s.txs.length, 0);
  const id = s.pairPlans.at(-1).id;
  assert.throws(()=>decide(s,id,'approve'));
  s.viewer='dinara';
  decide(s,id,'approve');
  assert.equal(s.txs.length,1);
  assert.equal(s.txs[0].amount,10000);
  assert.throws(()=>decide(s,id,'approve'));
  assert.equal(s.txs.length,1);
});
test('при отказе деньги не списываются, дубликат чека блокируется',()=>{
  const s=init();
  setPair(s,{id:'rules',threshold:1});
  askApproval(api(s),{...tx,receipt:'abc'});
  assert.throws(()=>askApproval(api(s),{...tx,receipt:'abc'}));
  s.viewer='dinara';
  decide(s,s.pairPlans.at(-1).id,'decline');
  assert.equal(s.txs.length,0);
});
test('расходы по трём бюджетам не пересекаются и не включают доход или другой месяц',()=>{
  const s=init();
  s.txs=[tx,{...tx,date:'2026-05-01'},{...tx,type:'income'},{...tx,scope:'personal',person:'max',amount:500}];
  setPair(s,{id:'month:2026-04:max',limit:1000});
  assert.deepEqual(monthPlan(s,'2026-04').map(x=>[x.limit,x.spent]),[[0,10000],[1000,500],[0,0]]);
});
test('голоса хранятся независимо и меняются по одному',()=>{
  const s=init();
  vote(s,'goal:g',true);
  s.viewer='dinara';vote(s,'goal:g',true);
  assert.deepEqual(votes(s,'goal:g'),['max','dinara']);
  vote(s,'goal:g',false);
  assert.deepEqual(votes(s,'goal:g'),['max']);
});

test('счёт сохраняется при согласовании, смена владельца блокирует запись',()=>{
  const s=init();
  setPair(s,{id:'rules',threshold:1});
  s.accounts=[{id:'bank',owner:'joint',method:'card'}];
  askApproval(api(s),{...tx,accountId:'bank'});
  s.viewer='dinara';
  const id=s.pairPlans.at(-1).id;
  s.accounts[0].owner='max';
  assert.throws(()=>decide(s,id,'approve'));
  assert.equal(s.txs.length,0);
  s.accounts[0].owner='joint';
  decide(s,id,'approve');
  assert.equal(s.txs[0].accountId,'bank');
});
