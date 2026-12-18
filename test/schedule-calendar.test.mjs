import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validScheduleDate,scheduleCadence,scheduleAmount,scheduleInput,scheduledDates} from '../lib/schedule-calendar.js';
const monthly={id:'m',owner:'u',revision:'r',title:'Аренда',scope:'personal',kind:'expense',amount:'12345',
  start_date:'2028-01-01',cadence:'monthly',paused:false,subscription:false};

test('точные копейки без преобразования в Number',()=>{
  assert.equal(scheduleAmount('90071992547409,93'),'9007199254740993');
  assert.equal(scheduleInput('9007199254740993'),'90071992547409,93');
  assert.equal(scheduleAmount('9999999999999999.99'),'999999999999999999');
  for(const raw of ['0','-0,1','1e2','1.001','1 000','10000000000000000']) assert.equal(scheduleAmount(raw),null);
});
test('даты однозначны, ежемесячный день ограничен диапазоном 1–28',()=>{
  for(const date of ['0000-01-01','2026-02-29','2028-02-30','2026-13-01','2026-01-01\n'])
    assert.equal(validScheduleDate(date),false);
  assert.equal(scheduleCadence('once','2028-02-29'),true);
  assert.equal(scheduleCadence('monthly','2028-02-29'),false);
  assert.equal(scheduleCadence('monthly','2028-02-28'),true);
});
test('календарь включает сегодня, конец окна и не удваивает один шаблон',()=>{
  const leap={...monthly,id:'once',start_date:'2028-02-29',cadence:'once'};
  assert.deepEqual(scheduledDates([monthly,monthly,leap],'2028-02-01',29).map(x=>[x.row.id,x.date]),
    [['m','2028-02-01'],['once','2028-02-29'],['m','2028-03-01']]);
  assert.deepEqual(scheduledDates([monthly,leap],'2028-02-29',0).map(x=>x.row.id),['once']);
});
test('пауза и будущая первая дата, переход года, несуществующие дни исключены',()=>{
  const normal={...monthly,start_date:'2028-12-28'};
  assert.deepEqual(scheduledDates([normal,{...normal,id:'paused',paused:true},{...normal,id:'future',start_date:'2029-03-28'}],
    '2028-12-28').map(x=>x.date),['2028-12-28']);
  assert.deepEqual(scheduledDates([normal],'2029-01-27',2).map(x=>x.date),['2029-01-28']);
  assert.deepEqual(scheduledDates([{...normal,cadence:'once',start_date:'9999-12-31'}],'9999-12-31').map(x=>x.date), ['9999-12-31']);
});
