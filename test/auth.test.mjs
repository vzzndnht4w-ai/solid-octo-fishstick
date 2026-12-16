import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthClient, authConfig } from '../lib/auth.js';

const storage = () => {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
};
const settings = {url:'https://demo.supabase.co',key:'sb_publishable_demo'};
const session = token => ({user:{id:'person-1',email:'one@example.com'},access_token:token,refresh_token:'refresh',expires_in:3600});
const ok = value => new Response(JSON.stringify(value),{status:200});

test('Конфигурация принимает публичный ключ и безопасный URL', () => {
  assert.deepEqual(authConfig(settings.url+'/',settings.key),settings);
  for (const [url,key] of [
    ['http://demo.supabase.co',settings.key],
    [settings.url,'sb_secret_demo'],
    [settings.url+'?redirect=wrong',settings.key],
    ['https://user@demo.supabase.co',settings.key],
  ]) assert.throws(()=>authConfig(url,key));
});

test('Личные запросы используют токен сессии, выход очищает сессию', async () => {
  const calls = [];
  const client = createAuthClient(storage(),storage(), async (url,opt) => {
    calls.push({url,opt});
    return ok(url.includes('/token') ? session('access') : {});
  });
  client.configure(settings.url,settings.key);
  await assert.rejects(client.rpc('we_entry_list'));
  await client.login('one@example.com','example password');
  await client.rpc('we_entry_list');
  assert.equal(calls.at(-1).opt.headers.Authorization,'Bearer access');
  await client.logout();
  assert.equal(client.session(),null);
  await assert.rejects(client.rpc('we_entry_list'));
});

test('Истёкшая сессия обновляется перед записью', async () => {
  const calls = [];
  const client = createAuthClient(storage(),storage(), async (url,opt) => {
    calls.push({url,opt});
    if (url.includes('grant_type=password')) return ok({...session('expired'),expires_in:0});
    if (url.includes('grant_type=refresh_token')) return ok(session('refreshed'));
    return ok({});
  });
  client.configure(settings.url,settings.key);
  await client.login('one@example.com','example password');
  await client.rpc('we_entry_save',{p_title:'Покупка'});
  assert.match(calls[1].url,/grant_type=refresh_token/);
  assert.equal(calls[2].opt.headers.Authorization,'Bearer refreshed');
});
