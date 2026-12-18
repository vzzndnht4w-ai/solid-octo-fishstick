import {test} from 'node:test';
import assert from 'node:assert/strict';
import {keepsGoalReserve,quoteGoalReserve} from './fixtures/goal-reserve-math.mjs';
const sample={kind:'reserve',amount:'2000',walletBalance:'12000',totalReserved:'5000',goalReserved:'1000',goalTarget:'3000'};
const quote=(overrides={})=>quoteGoalReserve({...sample,...overrides});
test('резерв уменьшает только свободную часть и может превышать целевую сумму',()=>{
  assert.deepEqual(quote(),{ok:true,walletBalance:'12000',totalReserved:'7000',goalReserved:'3000',
    free:'5000',left:'0',reached:true});
  assert.equal(quote({amount:'7000'}).free,'0');
  assert.deepEqual(quote({amount:'7001'}),{ok:false,reason:'insufficient_free'});
});
test('возврат освобождает резерв цели, не зачисляя деньги второй раз',()=>{
  assert.deepEqual(quote({kind:'release',amount:'1000'}),{ok:true,walletBalance:'12000',totalReserved:'4000',
    goalReserved:'0',free:'8000',left:'3000',reached:false});
  assert.deepEqual(quote({kind:'release',amount:'1001'}),{ok:false,reason:'insufficient_goal'});
});
test('отрицательный баланс допустим только без резерва',()=>{
  assert.equal(keepsGoalReserve('-900','0'),true);
  assert.equal(keepsGoalReserve('-900','1'),false);
  assert.equal(keepsGoalReserve('900','900'),true);
  assert.equal(keepsGoalReserve('899','900'),false);
  assert.deepEqual(quote({walletBalance:'-900',totalReserved:'0',goalReserved:'0'}),{ok:false,reason:'insufficient_free'});
});
test('точные копейки за пределом JS Number и 18 цифр агрегата',()=>{
  const result=quote({walletBalance:'1000000000000000002',totalReserved:'999999999999999999',
    goalReserved:'9007199254740993',amount:'3',goalTarget:'9007199254740997'});
  assert.deepEqual(result,{ok:true,walletBalance:'1000000000000000002',totalReserved:'1000000000000000002',
    goalReserved:'9007199254740996',free:'0',left:'1',reached:false});
});
test('неканонические числа и несогласованные снимки не используются',()=>{
  for(const amount of [5,5n,null,'','0','-1','+1','01','1.0','1e6','1\n',' 1','1000000000000000000'])
    assert.throws(()=>quote({amount}),TypeError);
  assert.throws(()=>quote({kind:'spend'}),TypeError);
  assert.throws(()=>quote({goalTarget:'0'}),TypeError);
  assert.throws(()=>quote({goalReserved:'-1'}),TypeError);
  assert.throws(()=>quote({goalReserved:'5001'}),RangeError);
  assert.throws(()=>quote({walletBalance:'4999'}),RangeError);
});
test('малые значения: сохранение суммы счёта и резервов других целей',()=>{
  for(let b=0;b<=9;b++) for(let r=0;r<=b;r++) for(let g=0;g<=r;g++) {
    for(const kind of ['reserve','release']) for(let a=1;a<=10;a++) {
      const result=quote({kind,amount:String(a),walletBalance:String(b),totalReserved:String(r),goalReserved:String(g)});
      assert.equal(result.ok,kind==='reserve'?a<=b-r:a<=g);
      if(!result.ok) continue;
      assert.equal(BigInt(result.free)+BigInt(result.totalReserved),BigInt(b));
      assert.equal(BigInt(result.totalReserved)-BigInt(result.goalReserved),BigInt(r-g));
      assert.equal(result.walletBalance,String(b));
    }
  }
});
