import test from 'node:test';
import assert from 'node:assert/strict';
import {purchasePlanActions,purchasePlanAmount} from '../screens/securePurchasePlans.js';

test('Плановая сумма — точные положительные копейки, без округления или float', () => {
  assert.equal(purchasePlanAmount('1 234,56'),'123456');
  assert.equal(purchasePlanAmount('90071992547409,91'),'9007199254740991');
  for (const value of ['90071992547409,92','1,001','0','-1','1e3','']) assert.equal(purchasePlanAmount(value),null);
});

test('Черновик и отзыв у автора, решение у текущего партнёра, закрытый план не редактируется', () => {
  assert.deepEqual(purchasePlanActions({mine:true,status:'draft'},true),['edit','submit','withdraw']);
  assert.deepEqual(purchasePlanActions({mine:true,status:'draft'},false),['edit','withdraw']);
  assert.deepEqual(purchasePlanActions({mine:true,status:'pending'},true),['withdraw']);
  assert.deepEqual(purchasePlanActions({mine:false,status:'pending'},true),['approve','reject']);
  for (const status of ['approved','rejected','withdrawn']) {
    assert.deepEqual(purchasePlanActions({mine:true,status},true),[]);
    assert.deepEqual(purchasePlanActions({mine:false,status},true),[]);
  }
});
