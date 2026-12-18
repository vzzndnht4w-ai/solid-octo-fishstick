import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const page = read('pilot-auth-confirmed.html');
const script = page.match(/<script>([\s\S]*?)<\/script>/)[1];
const clean = 'https://example.test/solid-octo-fishstick/pilot-auth-confirmed.html';
const dirty = clean + '?code=SYNTHETIC#access_token=OTHER_SYNTHETIC';

test('Переход из письма очищает адрес до показа точной ссылки, без ресурсов и заявлений об успехе', () => {
  const csp = page.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  for (const tag of ['script','style']) {
    const bytes = page.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))[1];
    const hash = createHash('sha256').update(bytes).digest('base64');
    assert.match(csp, new RegExp(`${tag}-src 'sha256-`));
    assert.ok(csp.includes(`'${'sha256-' + hash}'`));
  }
  assert.match(csp,/default-src 'none'/);
  assert.match(csp,/connect-src 'none'/);
  assert.match(page,/<meta name="referrer" content="no-referrer">/);
  assert.deepEqual([...page.matchAll(/\bhref="([^"]+)"/g)].map(m=>m[1]), [
    'data:,','com.wemoney.preview.pilot.auth://auth/email-confirmed',
  ]);
  assert.doesNotMatch(page,/\bsrc=|адрес подтверждён|почта подтверждена/i);
  assert.match(read('.github/workflows/pages.yml'),/cp index\.html pilot-auth-confirmed\.html style\.css/);

  const opened = {hidden:true}, calls = [];
  runInNewContext(script,{
    location:new URL(dirty),
    history:{replaceState(...args) { calls.push(args); }},
    document:{
      addEventListener(event,onReady) { assert.equal(event,'DOMContentLoaded'); onReady(); },
      getElementById() { assert.equal(calls.length,1); return opened; },
    },
  });
  assert.deepEqual(calls,[[null,'',clean]]);
  assert.equal(opened.hidden,false);
});

test('Если заменить текущую запись истории нельзя, повторно открывается только чистая HTTPS-страница', () => {
  const location = new URL(dirty);
  const routes = [];
  location.replace = url => routes.push(url);
  runInNewContext(script,{
    location, history:{replaceState() { throw Error('unavailable'); }},
    document:{addEventListener() { assert.fail('Кнопка не должна раскрыться до чистого URL'); }},
  });
  assert.deepEqual(routes,[clean]);
});

test('Service worker не кэширует callback и при наличии query перенаправляет только на чистый URL', async () => {
  const events = {};
  runInNewContext(read('sw.js'), {
    Response, URL, self:{
      location:new URL(clean), registration:{scope:new URL('./',clean).href},
      addEventListener(name,fn) { events[name]=fn; },
    },
    caches:{open() { assert.fail('Callback не должен попадать в кэш'); }},
    fetch() { assert.fail('Callback с query не должен отправляться по сети'); },
  });
  let response;
  const dispatch = url => events.fetch({request:{method:'GET',mode:'navigate',url},
    respondWith(value) { response=value; }});
  dispatch(clean);
  assert.equal(response,undefined);
  dispatch(dirty);
  const redirected = await response;
  assert.equal(redirected.status,302);
  assert.equal(redirected.headers.get('Location'),clean+'#');
  assert.equal(redirected.headers.get('Referrer-Policy'),'no-referrer');
  assert.equal(redirected.headers.get('Cache-Control'),'no-store');
});
