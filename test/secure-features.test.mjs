import {test} from 'node:test';
import assert from 'node:assert/strict';
import {renderSecure} from '../screens/secureAccounts.js';
import {featureLabels,normalizeFeatures,rpcFeature} from '../screens/secureFeatures.js';

test('availability accepts only literal flags and respects dependencies', () => {
  const absent = {wallets:false,transfers:false,adjustments:false,categories:false,budgets:false,goals:false,schedules:false,purchase_plans:false,'financial-date':false,challenges:false};
  for (const flags of [null, [], true, {}, 'yes', {wallets:'true',categories:true,budgets:true},
    Object.create({wallets:true,goals:true})]) assert.deepEqual(normalizeFeatures(flags),absent);
  assert.deepEqual(normalizeFeatures({wallets:true,transfers:true,adjustments:1,categories:false,budgets:true}),
    {...absent,wallets:true,transfers:true});
  assert.equal(normalizeFeatures({goals:true}).goals,true);
  assert.equal(normalizeFeatures({schedules:true}).schedules,true);
  assert.equal(normalizeFeatures({schedules:'true'}).schedules,false);
  assert.equal(rpcFeature('schedule_list'),'schedules');
  assert.equal(rpcFeature('challenge_list'),'challenges');
  assert.equal(normalizeFeatures({'financial-date':true})['financial-date'],true);
  assert.equal(normalizeFeatures({'financial-date':'true'})['financial-date'],false);
  assert.equal(normalizeFeatures({challenges:true,'financial-date':0}).challenges,true);
  for (const suffix of ['list','save','note','cancel']) assert.equal(rpcFeature('financial_date_'+suffix),'financial-date');
  const allFeatures = Object.fromEntries(Object.keys(absent).map(key => [key,true]));
  assert.deepEqual(normalizeFeatures(allFeatures),allFeatures);
  assert.ok(!Object.hasOwn(normalizeFeatures({stats:true}),'stats'));
  assert.equal(rpcFeature('goal_list'),'goals');
  assert.equal(normalizeFeatures({purchase_plans:true}).purchase_plans,true);
  assert.equal(normalizeFeatures({purchase_plans:'true'}).purchase_plans,false);
  assert.equal(rpcFeature('purchase_plan_list'),'purchase_plans');
  assert.equal(rpcFeature('purchase_plan_apply'),'purchase_plans');
  assert.equal(rpcFeature('purchase_plan_delete'),undefined);
  assert.equal(featureLabels.goals,'Цели');
  assert.equal(rpcFeature('entry_save'),undefined);
  assert.equal(rpcFeature('entry_trash'),undefined);
  assert.equal(rpcFeature('entry_save_with_category'),'categories');
});

test('pending availability never waits in base journal, base refresh or trash; logout discards late results', async () => {
  const calls = [];
  let reply, active = true;
  const availability = new Promise(resolve => {reply = resolve;});
  const status = {}, retry = {}, nav = [{dataset:{feature:'wallets'}},{dataset:{feature:'categories'}},{dataset:{feature:'goals'}},{dataset:{feature:'schedules'}},{dataset:{feature:'purchase_plans'}},{dataset:{feature:'financial-date'}},{dataset:{feature:'challenges'}}];
  const dock = {innerHTML:'',setAttribute(){},querySelectorAll:() => nav};
  const root = {
    innerHTML:'',ownerDocument:{getElementById:() => dock},setAttribute(){},removeAttribute(){}, querySelectorAll:() => [],
    querySelector(selector) {
      if (!active) return null;
      if (selector === '[data-secure-features]') return status;
      if (selector === '[data-act=feature-refresh]') return retry;
      return null;
    },
  };
  const ui = {
    session:() => active && {user:{id:'fixture'}},
    settings:() => ({}), logout:async () => {active = false;},
    rpc:async (name,args) => {
      calls.push(name);
      switch (name) {
        case 'we_client_features': assert.deepEqual(args,{}); return availability;
        case 'we_pair_state': return null;
        case 'we_entry_list':
        case 'we_entry_trash': return [];
        default: throw Error('Unexpected request: ' + name);
      }
    },
  };
  async function click(act) {
    root.onclick({target:{closest: selector => selector === '[data-act]' ? {dataset:{act},closest:() => null} : null}});
    await new Promise(resolve => setImmediate(resolve));
  }
  await renderSecure(root,ui);
  assert.match(dock.innerHTML,/Добавить операцию/);
  assert.ok(nav.every(button => button.disabled));
  await click('goals');
  await click('schedules');
  await click('challenges');
  await click('financial-date');
  await click('recurring');
  await click('pair-plans');
  assert.ok(!calls.includes('we_purchase_plan_list'));
  assert.ok(!calls.includes('we_goal_list'));
  assert.ok(!calls.includes('we_schedule_list'));
  assert.ok(!calls.includes('we_challenge_list'));
  assert.ok(!calls.includes('we_financial_date_list'));
  await click('refresh');
  assert.match(dock.innerHTML,/Добавить операцию/);
  await click('trash');
  assert.match(root.innerHTML,/Корзина пуста/);
  assert.equal(calls.filter(name => name === 'we_client_features').length,1);
  await click('logout');
  reply({wallets:true,categories:true,goals:true,schedules:true,purchase_plans:true,challenges:true,'financial-date':true});
  await new Promise(resolve => setImmediate(resolve));
  assert.match(root.innerHTML,/Вы вышли из аккаунта/);
  assert.ok(nav.every(button => button.disabled));
});
