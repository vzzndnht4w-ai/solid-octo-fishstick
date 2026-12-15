// Синхронизация между телефонами через Supabase (REST, без SDK). Логика слияния — в sync-core.js.
import { store, defaults } from '../store.js';
import { onRemoteApplied } from './inbox.js';
import { collect, stampLocal, applyRemote, deriveKeys, sealRecord, openRecord, makeInvite, parseInvite, normUrl } from './sync-core.js';
import { announceNew, getVapidPublic, setVapidPublic } from './push.js';

const KEY = 'we-money-sync';
const PAGE = 500, BATCH = 200;
let cfg = null, known = {}, cursor = 0, keys = null, timer = null, interval = null, busy = false, again = false;
const status = { state: 'off', last: null, err: '' }; // off | idle | syncing | error | offline
const subs = new Set();
const emit = () => subs.forEach((f) => f());

// Приглашение из ссылки (#join=...) запоминаем и убираем из адресной строки.
const INVITE_KEY = 'we-money-pending-invite';
let pendingInvite = null;
try {
  if (location.hash.startsWith('#join=')) {
    pendingInvite = parseInvite(location.hash);
    history.replaceState(null, '', location.pathname + location.search);
    if (pendingInvite) sessionStorage.setItem(INVITE_KEY, makeInvite('', pendingInvite));
  } else pendingInvite = parseInvite(sessionStorage.getItem(INVITE_KEY));
} catch {}

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (d && d.cfg) { cfg = d.cfg; known = d.known || {}; cursor = d.cursor || 0; status.last = d.last || null; status.state = 'idle'; }
  } catch {}
}
function persist() {
  localStorage.setItem(KEY, JSON.stringify({ cfg, known, cursor, last: status.last }));
}

// Новые ключи Supabase (sb_publishable_…) — не JWT: их передают только в apikey. Старый anon-ключ (eyJ…) — и в Authorization.
const authHeaders = (key) => ({ apikey: key, ...(key.startsWith('sb_') ? {} : { Authorization: 'Bearer ' + key }), 'Content-Type': 'application/json' });
const rpc = (connection, name, body) => fetch(`${connection.url}/rest/v1/rpc/${name}`, {
  method: 'POST', headers: authHeaders(connection.key), body: JSON.stringify(body),
});

async function pullAll(connection, pairKeys, since) {
  const rows = [];
  for (;;) {
    const r = await rpc(connection, 'sync_pull', { p_room: pairKeys.room, p_since: since, p_limit: PAGE });
    if (!r.ok) throw new Error(httpError(r.status));
    const page = await r.json();
    if (!Array.isArray(page) || page.some(r => !Number.isSafeInteger(r.srv) || r.srv <= since || !Number.isSafeInteger(r.u))) {
      throw new Error('Сервер вернул неполные данные');
    }
    rows.push(...page);
    if (page.length < PAGE) break;
    since = page[page.length - 1].srv;
  }
  return rows;
}

async function pushAll(connection, pairKeys, list) {
  for (let i = 0; i < list.length; i += BATCH) {
    const rows = await Promise.all(list.slice(i, i + BATCH).map((r) => sealRecord(pairKeys, r)));
    if (cfg !== connection) return;
    if (rows.some(row => row.payload.length > 65536)) throw new Error('Размер записи превышает лимит сервера');
    const r = await rpc(connection, 'sync_push', { p_rows: rows });
    if (!r.ok) throw new Error(httpError(r.status));
  }
}

function httpError(code) {
  if (code === 401 || code === 403) return 'Сервер не принял ключ. Проверьте ключ anon public';
  if (code === 404) return 'Функции синхронизации не найдены. Выполните SQL из инструкции';
  return `Ошибка сервера (${code})`;
}

export async function syncNow() {
  if (!cfg) return;
  if (busy) { again = true; return; }
  const connection = cfg, previous = new Set(Object.keys(known));
  busy = true; status.state = 'syncing'; status.err = ''; emit();
  try {
    const pairKeys = keys || await deriveKeys(connection.code);
    if (connection !== cfg) return;
    keys = pairKeys;
    const rows = await pullAll(connection, pairKeys, cursor);
    const recs = [];
    for (const row of rows) recs.push(await openRecord(pairKeys, row));
    if (connection !== cfg) return;

    // Снимок после загрузки учитывает изменения пользователя во время запроса.
    const firstLoad = !status.last;
    const staged = { ...known };
    const pending = stampLocal(store.get(), staged, Date.now(), collect(defaults()));
    for (const id of pending.keys()) staged[id].dirty = true;
    const applied = [];
    if (recs.length) {
      const next = structuredClone(store.get());
      for (const rec of recs) if (applyRemote(next, staged, rec)) applied.push(rec);
      if (applied.length) store.replace(next);
      if (!firstLoad && applied.length) { try { onRemoteApplied(applied); } catch {} }
      cursor = rows.at(-1).srv;
    }

    known = staged;
    // h уже содержит полную запись. Восстанавливаем очередь вместе с исходным
    // временем правки, включая удаления, даже после перезапуска приложения.
    const outgoing = [];
    for (const [id, k] of Object.entries(known)) {
      if (k.dirty) outgoing.push({ id, data: k.del ? null : JSON.parse(k.h), u: k.u, deleted: k.del });
    }
    persist();
    await pushAll(connection, pairKeys, outgoing);
    if (connection !== cfg) return;
    for (const rec of outgoing) delete known[rec.id].dirty;
    status.last = Date.now();
    persist();
    status.state = 'idle';
    if (!firstLoad) announceNew(outgoing.filter(r => pending.has(r.id) && !previous.has(r.id)));
  } catch (e) {
    if (connection !== cfg) return;
    status.state = navigator.onLine === false ? 'offline' : 'error';
    status.err = navigator.onLine === false ? 'Нет сети. Синхронизируем, когда появится' : (e.message === 'Failed to fetch' ? 'Нет связи с сервером' : e.message);
  } finally {
    busy = false; emit();
    if (again) { again = false; schedule(800); }
  }
}

const schedule = (ms = 1500) => { if (!cfg) return; clearTimeout(timer); timer = setTimeout(syncNow, ms); };

/** Проверка подключения до сохранения: достучались ли до сервера и есть ли таблица. */
export async function check({ url, key, code }) {
  const k = await deriveKeys(code);
  let r;
  try { r = await fetch(`${normUrl(url)}/rest/v1/rpc/sync_pull`, { method: 'POST', headers: authHeaders(key.trim()), body: JSON.stringify({ p_room: k.room, p_since: 0, p_limit: 1 }) }); }
  catch { return 'Нет связи с сервером. Проверьте адрес проекта'; }
  return r.ok ? null : httpError(r.status);
}

/**
 * Подключение. mode: 'create' — первый телефон пары (отправит всё своё);
 * 'replace' — присоединиться и взять данные пары (свои операции удалятся с этого телефона);
 * 'merge' — присоединиться и объединить с данными пары.
 */
export async function connect({ url, key, code, vapid }, mode = 'create') {
  if (busy || cfg) throw new Error('Подключение уже выполняется или настроено');
  const connection = { url: normUrl(url), key: key.trim(), code };
  if (mode === 'replace') {
    busy = true;
    try {
      const original = JSON.stringify(store.get());
      const pairKeys = await deriveKeys(code);
      const rows = await pullAll(connection, pairKeys, 0);
      const next = defaults(), nextKnown = {};
      const local = JSON.parse(original);
      next.viewer = local.viewer;
      next.trash = local.trash;
      const { currency, defaultShare, defaultMethod } = next.settings;
      next.settings = { ...local.settings, currency, defaultShare, defaultMethod };
      for (const row of rows) {
        const rec = await openRecord(pairKeys, row);
        applyRemote(next, nextKnown, rec);
      }
      if (!rows.length && collect(local).size > collect(defaults()).size) {
        throw new Error('В паре пока нет записей. Сначала синхронизируйте первый телефон или выберите «Объединить».');
      }
      if (localStorage.getItem(KEY) || JSON.stringify(store.get()) !== original) throw new Error('Данные на телефоне изменились. Повторите подключение');
      const last = Date.now(), nextCursor = rows.at(-1)?.srv || 0;
      localStorage.setItem(KEY, JSON.stringify({ cfg: connection, known: nextKnown, cursor: nextCursor, last }));
      try {
        store.replace(next);
      } catch (e) {
        localStorage.removeItem(KEY);
        throw e;
      }
      cfg = connection; known = nextKnown; cursor = nextCursor; keys = pairKeys;
      Object.assign(status, { state: 'idle', err: '', last });
    } finally { busy = false; }
  } else {
    cfg = connection; keys = null; known = {}; cursor = 0; status.last = null;
    await syncNow();
    if (status.state !== 'idle') {
      const message = status.err;
      disconnect();
      throw new Error(message || 'Подключение прервано');
    }
  }
  if (vapid && !getVapidPublic()) setVapidPublic(vapid);
  takePendingInvite();
  emit();
}

export function disconnect() {
  cfg = null; known = {}; cursor = 0; keys = null; status.state = 'off'; status.last = null; status.err = '';
  try { localStorage.removeItem(KEY); } catch {}
  emit();
}

export const getStatus = () => ({ ...status, connected: !!cfg });
export const isConnected = () => !!cfg;
export const inviteLink = () => (cfg ? makeInvite(location.origin + location.pathname, { ...cfg, vapid: getVapidPublic() }) : '');
export const getCfg = () => cfg;
export const getRoom = async () => (keys ||= await deriveKeys(cfg.code)).room;
export const getCode = () => cfg?.code || '';
export function takePendingInvite() {
  const invite = pendingInvite;
  pendingInvite = null;
  try { sessionStorage.removeItem(INVITE_KEY); } catch {}
  return invite;
}
export const peekPendingInvite = () => pendingInvite;
export const subscribe = (f) => { subs.add(f); return () => subs.delete(f); };

export function init() {
  load();
  store.subscribe(() => schedule());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });
  window.addEventListener('online', () => syncNow());
  // Не отправляем заменённые в соседней вкладке данные в прежнюю пару.
  window.addEventListener('storage', (event) => {
    if (event.key !== KEY) return;
    let next;
    try { next = JSON.parse(localStorage.getItem(KEY)); } catch { return; }
    if (!next?.cfg || next.cfg.code !== cfg?.code || next.cfg.url !== cfg?.url || next.cfg.key !== cfg?.key) {
      cfg = null; known = {}; cursor = 0; keys = null;
      Object.assign(status, { state: 'off', last: null, err: '' });
      load();
      emit();
    }
  });
  clearInterval(interval); interval = setInterval(() => { if (!document.hidden) syncNow(); }, 30000);
  if (cfg) syncNow();
}
