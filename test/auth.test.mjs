import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthClient, authConfig } from '../lib/auth.js';

const storage = () => {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
};
const settings = {url:'https://demo.supabase.co',key:'sb_publishable_demo'};
const session = token => ({user:{id:'person-1',email:'one@example.com',email_confirmed_at:'2026-01-01T00:00:00Z'},access_token:token,refresh_token:'refresh',expires_in:3600});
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

const otpPhone = '+12025550143';
const phoneSession = {
  ...session('phone-access'),
  user: {id:'phone-person',phone:'12025550143',phone_confirmed_at:'2026-01-01T00:00:00Z',is_anonymous:false},
};
const errResponse = (code,status,extra={}) => new Response(JSON.stringify({code,...extra}),{status});

test('Email registration hands off to email confirmation; password login is separate', async () => {
  const calls = [];
  const confirmation = 'https://app.example.test/?go=secureAccounts';
  const client = createAuthClient(storage(),storage(), async (url,opt) => {
    calls.push({url,opt});
    return ok(url.includes('/signup') ? {id:'person-1',email:'one@example.com'} : session('access'));
  },confirmation);
  client.configure(settings.url,settings.key);
  assert.equal(await client.register(' one@example.com ','example password'),null);
  assert.equal(new URL(calls[0].url).searchParams.get('redirect_to'),confirmation);
  assert.deepEqual(JSON.parse(calls[0].opt.body),{email:'one@example.com',password:'example password'});
  assert.equal(client.session(),null);
  await client.login('one@example.com','example password');
  assert.match(calls[1].url,/grant_type=password$/);
  assert.equal(client.session().user.id,'person-1');
});

test('Email signup does not silently start a session if confirmation is off', async () => {
  const client = createAuthClient(storage(),storage(), async () => ok(session('access')));
  client.configure(settings.url,settings.key);
  await assert.rejects(client.register('one@example.com','example password'),/подтверждение почты/);
  assert.equal(client.session(),null);
});

test('Phone OTP requests create users only in registration and never establish a session', async () => {
  const calls = [];
  const client = createAuthClient(storage(),storage(), async (url,opt) => {
    calls.push({url,body:JSON.parse(opt.body),headers:opt.headers});
    return ok({message_id:'queued'});
  });
  client.configure(settings.url,settings.key);
  for (const bad of ['','12025550143','0046701234567','+1A2025550143','+1 202 555 0143#01','+012025550143'])
    await assert.rejects(client.requestPhoneCode(bad,true),/кодом страны/);
  assert.equal(calls.length,0);
  await client.requestPhoneCode('+1 (202) 555-0143',true);
  await client.requestPhoneCode(otpPhone);
  assert.deepEqual(calls.map(c=>c.body), [
    {phone:otpPhone,create_user:true,channel:'sms'},
    {phone:otpPhone,create_user:false,channel:'sms'},
  ]);
  assert.ok(calls.every(c => c.url === settings.url+'/auth/v1/otp' && !c.headers.Authorization));
  assert.equal(client.session(),null);
});

test('Phone requires a real verification session and keeps number and code out of browser storage', async () => {
  const calls = [], config = storage(), saved = new Map();
  const tab = {getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v),removeItem:k=>saved.delete(k)};
  const client = createAuthClient(config,tab, async (url,opt) => {
    calls.push({url,body:JSON.parse(opt.body),headers:opt.headers});
    return ok(url.endsWith('/verify') ? phoneSession : {});
  });
  client.configure(settings.url,settings.key);
  await assert.rejects(client.verifyPhoneCode(otpPhone,'1234'),/шесть цифр/);
  assert.equal(calls.length,0);
  await client.verifyPhoneCode(otpPhone,'077731');
  assert.equal(calls[0].url,settings.url+'/auth/v1/verify');
  assert.deepEqual(calls[0].body,{phone:otpPhone,token:'077731',type:'sms'});
  assert.equal(client.session().user.id,'phone-person');
  assert.equal(client.session().user.phone,undefined);
  assert.ok(!JSON.stringify([...saved.values()]).includes(otpPhone.slice(1)));
  assert.ok(!JSON.stringify([...saved.values()]).includes('077731'));
  await client.rpc('we_entry_list');
  assert.equal(calls[1].headers.Authorization,'Bearer phone-access');
});

test('Alternative accounts, missing session and verification errors never sign in or surface phone data', async () => {
  const config = storage();
  const responses = [
    ok({...phoneSession,access_token:null}),
    ok({...phoneSession,user:{...phoneSession.user,phone_confirmed_at:null}}),
    ok({...phoneSession,user:{...phoneSession.user,phone:'12025550144'}}),
    ok({...phoneSession,user:{...phoneSession.user,is_anonymous:true}}),
    errResponse('otp_expired',403,{message:'Код для +12025550143 истёк'}),
  ];
  const client = createAuthClient(config,storage(), async () => responses.shift());
  client.configure(settings.url,settings.key);
  for (const re of [/данные для входа/,/не подтвердил/,/не подтвердил/,/не подтвердил/,/запросите новый/]) {
    await assert.rejects(client.verifyPhoneCode(otpPhone,'123456'),error=>{
      assert.match(error.message,re);
      assert.ok(!error.message.includes(otpPhone));
      return true;
    });
    assert.equal(client.session(),null);
  }
});

test('Phone disabled, misconfigured, and rate-limited paths return truthful errors without creating a session', async () => {
  const responses = [
    errResponse('phone_provider_disabled',400),
    errResponse('captcha_failed',400),
    errResponse('over_sms_send_rate_limit',429),
    errResponse('sms_send_failed',500,{message:'Сбой для +12025550143'}),
    ok(phoneSession),
  ];
  const client = createAuthClient(storage(),storage(), async () => responses.shift());
  client.configure(settings.url,settings.key);
  for (const re of [/пока не подключён/,/не настроена проверка/,/Слишком много попыток/,/Не удалось запросить SMS/,/Не удалось запросить SMS/]) {
    await assert.rejects(client.requestPhoneCode(otpPhone),error=>{
      assert.match(error.message,re);
      assert.ok(!error.message.includes(otpPhone));
      return true;
    });
    assert.equal(client.session(),null);
  }
});

test('New configuration invalidates an in-flight phone verification', async () => {
  let reply;
  const client = createAuthClient(storage(),storage(), () => new Promise(resolve=>{reply=resolve;}));
  client.configure(settings.url,settings.key);
  const old = client.verifyPhoneCode(otpPhone,'123456');
  client.configure('https://another.supabase.co',settings.key);
  reply(ok(phoneSession));
  await assert.rejects(old,/Вход отменён/);
  assert.equal(client.session(),null);
});


test('Phone availability uses only public settings and requires phone confirmation on the project', async () => {
  const calls = [];
  const responses = [
    ok({external:{phone:false},phone_autoconfirm:false}),
    ok({external:{phone:true},phone_autoconfirm:true}),
    ok({external:{phone:true},phone_autoconfirm:false}),
    ok({external:{phone:true}}),
    errResponse('not_found',404),
  ];
  const client = createAuthClient(storage(),storage(), async (url,opt) => {
    calls.push({url,opt});
    return responses.shift();
  });
  client.configure(settings.url,settings.key);
  for (const status of ['disabled','unsafe','ready','unknown','unknown'])
    assert.equal(await client.phoneAuthStatus(),status);
  assert.ok(calls.every(({url,opt}) => url === settings.url+'/auth/v1/settings' && !opt.body
    && opt.headers.apikey === settings.key && !opt.headers.Authorization));
});

test('Email password sign-in rejects an unconfirmed user even if a token is returned', async () => {
  const res = session('token');
  delete res.user.email_confirmed_at;
  const client = createAuthClient(storage(),storage(), async () => ok(res));
  client.configure(settings.url,settings.key);
  await assert.rejects(client.login('one@example.com','example password'),/Подтвердите почту/);
  assert.equal(client.session(),null);
});
