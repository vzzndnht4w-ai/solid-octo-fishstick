import test from 'node:test';
import assert from 'node:assert/strict';
import {budgetLimit,budgetStatus,stepBudgetMonth} from '../screens/secureBudgets.js';

test('Месяц бюджета переключается по календарю, независимо от часового пояса', () => {
  assert.equal(stepBudgetMonth('2026-01',-1),'2025-12');
  assert.equal(stepBudgetMonth('2026-12',1),'2027-01');
  assert.equal(stepBudgetMonth('0099-12',1),'0100-01');
  for (const [m,step] of [['0001-01',-1],['9999-12',1],['2026-13',1],['0000-12',1],['2026-06',0]])
    assert.equal(stepBudgetMonth(m,step),null);
});

test('Лимит, остаток и превышение считаются до копейки даже за пределами безопасного JS Number', () => {
  assert.equal(budgetLimit(' 1 234,5 '),'123450');
  assert.equal(budgetLimit('90071992547409,91'),'9007199254740991');
  for (const amount of ['90071992547409,92','1,005','0,00','-1','1e3','1,2.3'])
    assert.equal(budgetLimit(amount),null);
  assert.deepEqual(budgetStatus('1','18014398509481982'),{
    text:'Превышение на 180 143 985 094 819,81 ₽',over:true,
  });
  assert.deepEqual(budgetStatus('50002','50001'),{text:'Осталось 0,01 ₽',over:false});
  assert.deepEqual(budgetStatus('50002','50002'),{text:'Лимит исчерпан',over:false});
  assert.deepEqual(budgetStatus(null,'50002'),{text:'Лимит не задан',over:false});
});
