import test from 'node:test';
import assert from 'node:assert/strict';
import { forecastExpenses, forecastPeriod, forecastScenario, scenarioMinor } from '../lib/secure-forecast.js';

const entry = (id,date,amount,extra) => ({id,owner:'alpha',scope:'personal',date,kind:'expense',amount,title:id,...extra});

test('Период включает сегодня, но не день зарплаты, и не зависит от часового пояса', () => {
  assert.deepEqual(forecastPeriod('2026-12-31',2),{until:'2027-01-02',days:2});
  assert.deepEqual(forecastPeriod('2026-01-31',31),{until:'2026-02-28',days:28});
  assert.deepEqual(forecastPeriod('2028-01-31',31),{until:'2028-02-29',days:29});
  assert.deepEqual(forecastPeriod('2026-02-28',31),{until:'2026-03-31',days:31});
  assert.deepEqual(forecastPeriod('2026-12-31'),{until:'2027-01-01',days:1});
  assert.deepEqual(forecastPeriod('2026-03-28',2),{until:'2026-04-02',days:5});
  assert.equal(forecastPeriod('2026-02-29',7),null);
  assert.equal(forecastPeriod('2026-01-01',0),null);
});

test('Личный прогноз не видит партнёра; общий содержит только операции пары', () => {
  const date = '2026-01-31';
  const list = [entry('personal',date,2400), entry('other',date,9900,{owner:'beta'}),
    entry('a-shared',date,5000,{scope:'shared'}), entry('b-shared',date,1110,{owner:'beta',scope:'shared'}),
    entry('removed',date,100,{deleted_at:'2026-01-30T05:30:00Z'})];
  assert.deepEqual(forecastExpenses(list,'personal','alpha',true).map(row => row.title),['personal']);
  assert.deepEqual(forecastExpenses(list,'personal','beta',true).map(row => row.title),['other']);
  assert.deepEqual(forecastExpenses(list,'shared','alpha',true).map(row => row.title),['a-shared','b-shared']);
  assert.equal(forecastExpenses(list,'shared','alpha',false),null);
  assert.equal(forecastExpenses(null,'personal','alpha',true),null);
  assert.equal(forecastExpenses([list[0],list[0]],'personal','alpha',true),null);
  assert.equal(forecastExpenses([entry('bad','2026-02-31',1)],'personal','alpha',true),null);
  assert.equal(forecastExpenses([entry('bad',date,Number.MAX_SAFE_INTEGER+1)],'personal','alpha',true),null);
  assert.equal(forecastExpenses([entry('bad',date,10,{scope:null})],'personal','alpha',true),null);
});

test('Расходы между сегодня и зарплатой считаются только один раз; будущий доход не расходуем', () => {
  const list = [entry('past','2026-01-29',10000),entry('today','2026-01-30',10000),
    entry('scheduled-1','2026-01-31',1001),entry('scheduled-2','2026-02-01',999),
    entry('future-income','2026-02-01',90000,{kind:'income'}),entry('on-payday','2026-02-02',10000)];
  const expenses = forecastExpenses(list,'personal','alpha',true);
  const base = {expenses,today:'2026-01-30',payday:2,available:10000n,reserve:1050n,otherOutgoing:550n};
  const result = forecastScenario({...base,purchase:1100n});
  assert.deepEqual(result.upcoming.map(row => row.title),['scheduled-1','scheduled-2']);
  assert.deepEqual([result.journalOutgoing,result.remaining,result.daily],[2000n,5300n,1766n]);
  assert.equal(forecastScenario(base).remaining,6400n);
  assert.equal(forecastScenario({...base,expenses:null}),null);
  assert.equal(forecastScenario({...base,otherOutgoing:-1n}),null);
});

test('Копейки сверх предела Number, отрицательный результат и один день до конца месяца', () => {
  assert.equal(scenarioMinor('90 071 992 547 409,93'),9007199254740993n);
  assert.equal(scenarioMinor('-10,01'),-1001n);
  assert.equal(scenarioMinor('1,001'),null);
  assert.equal(scenarioMinor('1e3'),null);
  const entries = [entry('a','2026-01-31',Number.MAX_SAFE_INTEGER),entry('b','2026-02-01',2)];
  const expenses = forecastExpenses(entries,'personal','alpha',false);
  const base = {expenses,today:'2026-01-30',payday:2,available:9007199254740994n};
  const exact = forecastScenario(base);
  assert.deepEqual([exact.journalOutgoing,exact.remaining,exact.daily],[9007199254740993n,1n,0n]);
  assert.deepEqual(forecastScenario({...base,available:-1n}).daily,0n);
  const none = forecastScenario({expenses:[],today:'2026-12-31',available:1n});
  assert.equal(none.daily,1n);
});
