import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAuthClient} from '../lib/auth.js';

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { getItem:key=>values.get(key), setItem:(key,value)=>values.set(key,value), removeItem:key=>values.delete(key) };
}

const url = 'https://auth.example.test', email = 'fixture@example.test';
function client(fetcher) {
  const api = createAuthClient(fakeStorage(),fakeStorage(),fetcher,'https://app.example.test/email-confirmed');
  api.configure(url,'sb_publishable_fake');
  return api;
}

test('Signup and provider settings work on WebViews without AbortSignal.timeout', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal,'timeout');
  Object.defineProperty(AbortSignal,'timeout',{value:undefined,configurable:true});
  t.after(() => descriptor ? Object.defineProperty(AbortSignal,'timeout',descriptor) : delete AbortSignal.timeout);
  const calls = [];
  const api = client(async (endpoint,options) => {
    const target = new URL(endpoint);
    calls.push(target.pathname);
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.signal.aborted,false);
    assert.equal(options.redirect,'error');
    if (target.pathname === '/auth/v1/signup') {
      assert.equal(target.searchParams.get('redirect_to'),'https://app.example.test/email-confirmed');
      assert.equal(JSON.parse(options.body).email,email);
      return Response.json({id:'synthetic-confirmation-pending'});
    }
    return Response.json({external:{phone:false}});
  });
  assert.equal(await api.register(email,'test password'),null);
  assert.equal(await api.phoneAuthStatus(),'disabled');
  assert.equal(api.session(),null);
  assert.deepEqual(calls,['/auth/v1/signup','/auth/v1/settings']);
});

test('Auth timer still aborts an unanswered request and does not retry signup', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let attempts = 0;
  const api = client((_url,{signal}) => {
    attempts++;
    return new Promise((_res,reject) => signal.addEventListener('abort',() => reject(signal.reason),{once:true}));
  });
  const result = assert.rejects(api.register(email,'test password'),/Нет связи с сервером/);
  t.mock.timers.tick(15000);
  await result;
  assert.equal(attempts,1);
});

test('Auth timer still reports connection failure if headers arrived but the body did not', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let parsing = false, attempts = 0;
  const api = client(async (_url,{signal}) => {
    attempts++;
    return {ok:true,json:() => {
      parsing = true;
      return new Promise((_res,reject) => signal.addEventListener('abort',() => reject(signal.reason),{once:true}));
    }};
  });
  const result = assert.rejects(api.register(email,'test password'),/Нет связи с сервером/);
  await Promise.resolve();
  assert.equal(parsing,true);
  t.mock.timers.tick(15000);
  await result;
  assert.equal(attempts,1);
});
