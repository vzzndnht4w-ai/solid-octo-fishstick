import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAuthClient } from '../../lib/auth.js';
import { openNativeAuth } from '../native-auth.js';
import { build } from './build-web.mjs';

const origin = 'https://auth.example.test';
const key = 'sb_publishable_synthetic_preview';
const configured = { getItem: () => JSON.stringify({url:origin,key}) };
const session = { access_token:'synthetic-access',refresh_token:'synthetic-refresh',
  expires_in:3600,user:{id:'fixture',email:'synthetic@example.test',email_confirmed_at:'2026-01-01'} };
const syntheticFetch = async () => Response.json(session);
const host = plugin => ({Plugins:{WeMoneyAuth:plugin}});

function fakeNative(initial = null) {
  let value = initial, received = false, listener;
  const calls = [];
  return {
    calls,
    session: () => value,
    readSession: async () => ({value}),
    writeSession: async input => { calls.push('write'); value = input.value; },
    clearSession: async () => { calls.push('clear'); value = null; },
    consumeEmailReturn: async () => { const result = received; received = false; return {received:result}; },
    addListener: async (name, fn) => { assert.equal(name,'emailReturn'); listener = fn; },
    signal: () => { received = true; listener?.(); },
  };
}

test('Native bootstrap has no fallback; a session from another fixed backend is discarded', async () => {
  await assert.rejects(openNativeAuth({},origin), /Защищённое хранилище/);
  const bridge = fakeNative(JSON.stringify({url:'https://other.example.test',data:session}));
  const native = await openNativeAuth(host(bridge),origin);
  assert.deepEqual(bridge.calls,['clear']);
  assert.equal(native.storage.getItem(),null);
});

test('Cold-start and warm email returns are one-shot hints; they never create a session', async () => {
  const bridge = fakeNative();
  bridge.signal();
  const native = await openNativeAuth(host(bridge),origin);
  let received = 0;
  await native.watchEmailReturn(() => { received++; });
  assert.equal(received,1);
  bridge.signal();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(received,2);
  assert.equal(native.storage.getItem(),null);
  assert.deepEqual(bridge.calls,[]);
});

test('Logout during native write cannot restore tokens after the pending write completes', async () => {
  const bridge = fakeNative();
  const original = bridge.writeSession;
  let writing, release;
  const started = new Promise(resolve => { writing = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  bridge.writeSession = async input => { writing(); await held; await original(input); };
  const native = await openNativeAuth(host(bridge),origin);
  const api = createAuthClient(configured,native.storage,syntheticFetch);
  const login = api.login('synthetic@example.test','test password');
  const cancelled = assert.rejects(login,/Вход отменён/);
  await started;
  assert.equal(api.session(),null);
  const logout = api.logout();
  release();
  await cancelled;
  await logout;
  const reopened = await openNativeAuth(host(bridge),origin);
  assert.deepEqual(bridge.calls,['write','clear']);
  assert.equal(reopened.storage.getItem(),null);
  assert.equal(api.session(),null);
});

test('A native storage failure cannot admit the account or masquerade as durable logout', async () => {
  const bridge = fakeNative();
  const {storage} = await openNativeAuth(host(bridge),origin);
  const api = createAuthClient(configured,storage,syntheticFetch);
  const write = bridge.writeSession, clear = bridge.clearSession;
  bridge.writeSession = async () => { throw Error('OS write rejected'); };
  await assert.rejects(api.login('synthetic@example.test','test password'),/Не удалось сохранить/);
  assert.equal(api.session(),null);
  assert.equal(bridge.session(),null);
  bridge.writeSession = write;
  await api.login('synthetic@example.test','test password');
  bridge.clearSession = async () => { throw Error('OS clear rejected'); };
  await assert.rejects(api.logout(),/Повторите выход/);
  assert.equal(api.session().user.id,'fixture');
  assert.ok(bridge.session());
  bridge.clearSession = clear;
  await api.logout();
  assert.equal(api.session(),null);
  assert.equal(bridge.session(),null);
});

test('Standalone asset build ships the common native bridge and does not boot web storage', async t => {
  const output = await mkdtemp(join(tmpdir(),'we-money-auth-'));
  t.after(() => rm(output,{recursive:true,force:true}));
  await build({output,env:{}});
  assert.match(await readFile(join(output,'native-auth.js'),'utf8'), /readSession/);
  assert.doesNotMatch(await readFile(join(output,'public-start.js'),'utf8'), /sessionStorage|localStorage/);
});
