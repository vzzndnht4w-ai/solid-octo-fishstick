import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeFinancialDate,validFinancialDate,financialDateQuestion} from '../screens/secureFinancialDate.js';
const revision = '00000000-0000-0000-0000-000000000001';
const base = {id:revision,revision,own:false,cancelled:false,partner_ready:true,date:'2026-12-22',time:'19:30',agenda:'Синтетическая повестка',
  mine:null,partner:{answer:'Чужая заметка',thanks:''}};
const fixture = row=>({pair_version:'a'.repeat(64),meetings:[row]});
test('date validation rejects calendar rollover and uses one weekly prompt across time zones', () => {
  assert.ok(validFinancialDate('2028-02-29'));
  for (const val of [null,'','2026-2-29','2026-02-29','2026-02-31','2026-01-00','0000-01-01'])
    assert.equal(validFinancialDate(val),false,val);
  assert.equal(financialDateQuestion('2026-12-28'),financialDateQuestion('2027-01-03'));
  assert.notEqual(financialDateQuestion('2027-01-03'),financialDateQuestion('2027-01-04'));
});
test('financial date payload does not display unshared notes, accepts no invalid IDs or states', () => {
  assert.equal(normalizeFinancialDate(fixture(base)).meetings[0].partner,null);
  assert.equal(normalizeFinancialDate(fixture({...base,mine:{answer:' ',thanks:'',revision}})),null);
  const filled = {...base,mine:{answer:'Моя заметка',thanks:'',revision}};
  assert.equal(normalizeFinancialDate(fixture(filled)).meetings[0].partner.answer,'Чужая заметка');
  assert.equal(normalizeFinancialDate(fixture({...filled,partner_ready:false})).meetings[0].partner,null);
  assert.equal(normalizeFinancialDate(fixture({...base,id:'inline malicious selector'})),null);
  assert.equal(normalizeFinancialDate(fixture({...base,time:'24:00'})),null);
  assert.equal(normalizeFinancialDate({...fixture(base),meetings:[base,base]}),null);
  assert.equal(normalizeFinancialDate({...fixture(base),pair_version:null}),null);
  assert.deepEqual(normalizeFinancialDate({pair_version:null,meetings:[]}),{pairVersion:null,meetings:[]});
});
