import test from 'node:test';
import assert from 'node:assert/strict';
import { expenseBreakdown, readReportEntries, reportMonthShift, summarizeReport } from '../lib/secure-reports.js';

const entry = (id,date,amount,extra) => ({id,owner:'alpha',scope:'personal',date,kind:'expense',amount,title:`Не для отчёта: ${id}`,...extra});
const normalize = (entries,scope = 'personal') => readReportEntries(entries,scope,'alpha',true);

test('Месяц сдвигается через границу года, без фиктивных дат и 1900-х', () => {
  assert.equal(reportMonthShift('2026-12',1),'2027-01');
  assert.equal(reportMonthShift('2027-01',-1),'2026-12');
  assert.equal(reportMonthShift('0001-02',-1),'0001-01');
  assert.equal(reportMonthShift('0001-01',-1),null);
  assert.equal(reportMonthShift('9999-12',1),null);
  assert.equal(reportMonthShift('2026-13',1),null);
});

test('Права личного и общего отчёта, только активные доходы и расходы, без названий', () => {
  const date = '2027-01-03';
  const rows = [entry('personal',date,1030),entry('other',date,80000,{owner:'beta'}),
    entry('a-shared',date,1800,{scope:'shared'}),entry('b-shared',date,5000,{scope:'shared',owner:'beta',kind:'income'}),
    entry('trash',date,2400,{deleted_at:'2027-01-03T08:30:00Z'}),entry('transfer',date,70,{kind:'transfer'}),
    entry('adjust',date,2000,{kind:'reconcile'}),entry('initial',date,980,{kind:'opening'})];
  assert.deepEqual(normalize(rows),[{date,kind:'expense',minor:1030n,categoryId:null}]);
  assert.deepEqual(normalize(rows,'shared').map(row => row.minor),[1800n,5000n]);
  assert.equal(readReportEntries(rows,'shared','alpha',false),null);
  assert.equal(readReportEntries(rows,'personal',null,true),null);
  assert.equal(normalize(null),null);
  assert.equal(normalize([rows[0],rows[0]]),null);
  assert.equal(normalize([entry('bad','2027-02-29',70)]),null);
  assert.equal(normalize([entry('bad',date,Number.MAX_SAFE_INTEGER+1)]),null);
});

test('Точные копейки по месяцам и дням, граница раньше будущих операций', () => {
  const huge = Number.MAX_SAFE_INTEGER;
  const rows = normalize([entry('old','2026-07-30',100),entry('past','2026-08-31',340),
    entry('a','2027-01-01',huge,{kind:'income'}),entry('b','2027-01-02',huge,{kind:'income'}),
    entry('c','2027-01-02',huge),entry('d','2027-01-02',huge-1),entry('future','2027-01-03',10000),
    entry('nextmonth','2027-02-01',10000)]);
  const possibly = summarizeReport(rows,'2027-01','2027-01-02');
  assert.equal(possibly.total.net,1n);
  assert.equal(possibly.total.income,2n*BigInt(huge));
  assert.equal(possibly.total.expense,2n*BigInt(huge)-1n);
  assert.deepEqual(possibly.days.map(v => [v.date,v.count,v.net]),[
    ['2027-01-01',1,BigInt(huge)],['2027-01-02',3,-BigInt(huge)+1n]]);
  assert.deepEqual(possibly.months.map(m => m.ym),['2026-08','2026-09','2026-10','2026-11','2026-12','2027-01']);
  assert.equal(possibly.months[0].expense,340n);
  assert.equal(possibly.elapsedDays,2);
  assert.equal(possibly.average,BigInt(huge));
  assert.equal(summarizeReport(rows,'2027-02','2027-01-02'),null);
  assert.equal(summarizeReport(rows,'2028-02','2028-03-01').elapsedDays,29);
});

test('Категории доступны только в текущей области; неразмеченное и неизвестное не смешиваются', () => {
  const date = '2027-01-03';
  const entries = normalize([entry('a',date,480),entry('b',date,400,{category_id:'home'}),
    entry('c',date,120,{category_id:'foreign'}),entry('d',date,120,{category_id:'income-cat'}),
    entry('e',date,80,{category_id:'shared'})]);
  const cat = (id,name,extra) => ({id,name,kind:'expense',scope:'personal',owner:'alpha',...extra});
  const catalog = [cat('home','Дом',{archived_at:'2026-12-28'}),cat('foreign','Нельзя читать',{owner:'beta'}),
    cat('income-cat','Зарплата',{kind:'income'}),cat('shared','Не та область',{scope:'shared'})];
  const {categories,total} = summarizeReport(entries,'2027-01',date);
  const result = expenseBreakdown(categories,catalog,'personal','alpha',true);
  assert.deepEqual(result,[{label:'Без категории',minor:480n},{label:'Дом · В архиве',minor:400n},{label:'Категория недоступна',minor:320n}]);
  assert.equal(result.reduce((sum,row) => sum + row.minor,0n),total.expense);
  assert.deepEqual(expenseBreakdown(categories,null,'personal','alpha',true),[
    {label:'Категория недоступна',minor:720n},{label:'Без категории',minor:480n}]);
});
