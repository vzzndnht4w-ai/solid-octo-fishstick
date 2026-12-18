import {test} from 'node:test';
import assert from 'node:assert/strict';
import {habitDate,habitEligible,habitProgress} from '../lib/pair-habits.js';
const cafe={id:'a',kind:'cafe',start_date:'2028-02-26',end_date:'2028-03-03',days:[]};
test('только действительные UTC-даты и выходные для недельного шаблона',()=>{
  assert.equal(habitDate('2028-02-29'),true);
  assert.equal(habitDate('2027-02-29'),false);
  assert.equal(habitDate('2028-02-29\n'),false);
  assert.equal(habitEligible('weekend','2028-02-26'),true);
  assert.equal(habitEligible('weekend','2028-02-28'),false);
  assert.equal(habitEligible('invented','2028-02-26'),false);
});
test('день считается общим только с обеими отметками, повторы и будущее не учитываются',()=>{
  const result=habitProgress({...cafe,days:[
    {day:'2028-02-25',mine:true,partner:true},{day:'2028-02-26',mine:true,partner:false},
    {day:'2028-02-27',mine:true,partner:true},{day:'2028-02-27',mine:true,partner:true},
    {day:'2028-02-29',mine:true,partner:true},{day:'2028-02-28',mine:false,partner:true},
  ]},'2028-02-28');
  assert.deepEqual(result,{target:7,together:1,mine:2,partner:2,markedToday:false,partnerToday:true,
    canMark:true,ended:false,reached:false});
});
test('истёкшие и выходные: прогресс без отметок в будни',()=>{
  assert.equal(habitProgress(cafe,'2028-03-04').ended,true);
  assert.equal(habitProgress(cafe,'2028-03-04').canMark,false);
  const weekend={...cafe,kind:'weekend',end_date:'2028-03-24',days:[
    {day:'2028-02-26',mine:true,partner:true},{day:'2028-02-28',mine:true,partner:true},
  ]};
  const p=habitProgress(weekend,'2028-02-28');
  assert.equal(p.target,8);
  assert.equal(p.together,1);
  assert.equal(p.canMark,false);
  assert.equal(habitProgress({...weekend,end_date:'2028-03-25'},'2028-02-28'),null);
});
