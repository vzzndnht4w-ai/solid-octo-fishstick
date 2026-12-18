import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMonth, analyzeYear, readReportEntries } from '../lib/secure-reports.js';

const entry = (date,amount,extra) => ({id:`${date}-${amount}`,owner:'alpha',scope:'personal',kind:'expense',date,amount,...extra});
const read = rows => readReportEntries(rows,'personal','alpha',true);

test('Текущий месяц сравнивается с теми же днями прошлого, не с его полным остатком', () => {
  const rows = read([entry('2028-03-29',990),entry('2028-03-30',100),entry('2028-03-31',9000),
    entry('2028-02-29',800),entry('2028-03-29',10000,{scope:'shared'}),entry('2028-02-15',10000,{owner:'beta'}),
    entry('2028-02-21',90,{deleted_at:'2028-03-01'}),entry('2028-03-29',2100,{kind:'reconcile'})]);
  const result = analyzeMonth(rows,'2028-03','2028-03-30');
  assert.equal(result.month.expense,1090n);
  assert.equal(result.compared.to,'2028-03-29');
  assert.equal(result.previous.to,'2028-02-29');
  assert.equal(result.matchedDays,29);
  assert.equal(result.change,190n);
  assert.equal(result.weekdays.reduce((a,b) => a+b,0n),1090n);
  const complete = analyzeMonth(rows,'2028-02','2028-03-30');
  assert.equal(complete.month.expense,800n);
  assert.equal(complete.previous.count,0);
  assert.equal(complete.change,null);
  assert.equal(analyzeMonth(rows,'2028-04','2028-03-30'),null);
});

test('Годовые интервалы до совпадающей даты, 29 февраля и явные пропуски', () => {
  const rows = read([entry('2028-02-29',500),entry('2028-03-01',95000),entry('2027-01-01',600),entry('2027-02-28',700)]);
  let result = analyzeYear(rows,'2028-02-29');
  assert.equal(result.current.total.expense,500n);
  assert.equal(result.current.observed,1);
  assert.equal(result.current.months[0].count,0);
  assert.equal(result.previous.total.to,'2027-02-28');
  assert.equal(result.previous.total.expense,1300n);
  assert.equal(result.change,null);
  result = analyzeYear([...rows,...read([entry('2028-01-01',1000)])],'2028-02-29');
  assert.equal(result.change,200n);
  assert.equal(analyzeYear(rows,'2027-02-29'),null);
});

test('Разница, доля и календарные суммы не теряют копейки на больших журналах', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const rows = read([entry('2027-02-01',max,{kind:'income',id:'inc'}),entry('2027-02-02',max,{kind:'income',id:'inc2'}),
    entry('2027-02-01',max,{id:'exp'}),entry('2027-02-02',max-1,{id:'exp2'}),entry('2027-02-03',1,{kind:'income',id:'future'})]);
  const result = analyzeMonth(rows,'2027-02','2027-02-02');
  assert.equal(result.month.income,2n*BigInt(max));
  assert.equal(result.month.net,1n);
  assert.equal(result.rateTenths,0n);
  const negative = analyzeMonth(read([entry('2027-02-01',100,{kind:'income'}),entry('2027-02-02',125)]),'2027-02','2027-02-02');
  assert.equal(negative.rateTenths,-250n);
});
