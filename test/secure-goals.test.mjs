import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goalInput, goalTarget } from '../screens/secureGoals.js';
test('целевая сумма хранится в копейках точно выше диапазона JS Number', () => {
  for (const [input,count] of [['90071992547409,93','9007199254740993'],['9999999999999999.99','999999999999999999'],['0,01','1'],['1.5','150']]) {
    assert.equal(goalTarget(input),count);
    assert.equal(goalTarget(goalInput(count)),count);
  }
  for (const input of ['0','1.123','1e6','10000000000000000','-1','','1 000']) assert.equal(goalTarget(input),null);
});
