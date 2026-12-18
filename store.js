import { parseBackup } from './lib/exporter.js';
// Хранилище (localStorage). Схема версии 2. Синхронизация между телефонами подключится здесь же.
import { migrateColors, DEFAULT_COLORS } from './lib/appearance.js';
const KEY = 'we-money-v1';
export const SCHEMA = 2;

export const defaults = () => ({
  v: SCHEMA,
  viewer: null,                       // 'max' | 'dinara' — кто сейчас за телефоном
  txs: [],                            // операции (см. ledger.js)
  profiles: {                         // профиль каждого: имя, цвет, пол (для окончаний: «заработал/а»)
    max: { name: 'Максим', female: false, color: DEFAULT_COLORS.max },
    dinara: { name: 'Динара', female: true, color: DEFAULT_COLORS.dinara },
  },
  settings: {
    theme: 'auto',                    // 'auto' | 'light' | 'dark'
    currency: '₽',
    defaultShare: 50,                 // доля первого человека в общих тратах по умолчанию, %
    defaultMethod: 'card',            // 'card' | 'cash'
    pins: {},                         // { max: '<хэш>', dinara: '<хэш>' } — PIN каждого
    autoLockMin: 1,                   // через сколько минут в фоне блокировать (0 — выкл.)
    onboarded: false,
    notify: {                         // push-уведомления этого телефона (см. lib/push-core.js, normPrefs)
      enabled: false, partnerAdds: true, partnerReacts: true, payments: true,
      date: { on: true, dow: 0, hour: 19 }, debt: true, evening: { on: false, hour: 21 }, quiet: { from: 22, to: 8 },
    },
  },
  accounts: [], plans: [], pairPlans: [], requests: [], changes: [],
  trash: [], // только этот телефон
  budgets: {},                        // { 'Продукты': 3000000 } — лимит на месяц, копейки
  goals: [],                          // [{ id, name, target, emoji, createdAt, deadline? }]
  recurring: [],                      // [{ id, tpl:{...операция без id/date}, day:1..28, lastRun:'YYYY-MM'|null, active }]
  categories: { expense: [], income: [] }, // свои категории поверх встроенных
  // Списки с id, которые синхронизируются автоматически (см. COLLECTIONS в lib/sync-core.js):
  comments: [],                       // [{ id, txId, person, text?, emoji?, at }] — реакции и комментарии к операциям
  challenges: [],                     // [{ id, type, title, startedAt, ... }] — челленджи и их прогресс
  templates: [],                      // [{ id, title, tpl:{...операция без id/date} }] — быстрые шаблоны
  savings: [],                        // [{ id, name, kind, owner:'max'|'dinara'|'joint', amount, rate?, until?, note?, hidden?, history:[{at, amount}] }] — накопления (вне операций)
  dateNotes: [],                      // [{ id, month|date, person, text, at }] — заметки «финансового свидания»
});

const migrate = (d) => {
  const base = defaults();
  const out = { ...base, ...d, profiles: { ...base.profiles, ...(d.profiles || {}) }, settings: { ...base.settings, ...(d.settings || {}) }, categories: { ...base.categories, ...(d.categories || {}) } };
  for (const c of ['comments', 'challenges', 'templates', 'dateNotes', 'savings', 'accounts', 'plans', 'pairPlans', 'requests', 'changes', 'trash']) out[c] = Array.isArray(d[c]) ? d[c] : [];
  // защита от повреждённой копии: коллекции должны быть нужного типа
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  if (!Array.isArray(out.txs)) out.txs = [];
  if (!Array.isArray(out.goals)) out.goals = [];
  if (!Array.isArray(out.recurring)) out.recurring = [];
  out.budgets = obj(out.budgets);
  out.settings.pins = obj(out.settings.pins);
  out.categories = { expense: Array.isArray(out.categories.expense) ? out.categories.expense : [], income: Array.isArray(out.categories.income) ? out.categories.income : [] };
  out.profiles = migrateColors(out.profiles); // старые 'blue'/'rose' и др. → новый набор цветов
  pruneTrash(out);
  out.v = SCHEMA;
  if (d.txs && d.txs.length && !('onboarded' in (d.settings || {}))) out.settings.onboarded = true; // у уже пользующихся пропускаем знакомство
  return out;
};

let state = defaults();
const listeners = new Set();
let saved = null, saveFailed = false;
const notify = () => listeners.forEach((f) => f());

// Событие storage может ещё ждать в очереди, когда вторая вкладка записывает операцию.
function refresh() {
  const raw = localStorage.getItem(KEY);
  if (raw === saved || !raw) return false;
  if (saveFailed) throw new Error('В другой вкладке изменились данные. Сохраните локальную копию.');
  state = migrate(JSON.parse(raw));
  saved = raw;
  return true;
}
try { refresh(); } catch { saveFailed = true; }
globalThis.addEventListener?.('storage', (e) => {
  if (e.key !== KEY) return;
  try { if (refresh()) notify(); } catch { saveFailed = true; notify(); }
});

function pruneTrash(s) {
  const cutoff = Date.now() - 30 * 86400000;
  s.trash = s.trash.filter(x => Number.isFinite(x?.at) && x.at > cutoff);
}

function write(next) {
  pruneTrash(next);
  const raw = JSON.stringify(next);
  localStorage.setItem(KEY, raw);
  saved = raw;
  saveFailed = false;
}

// В журнал пишутся только автор, время и идентификаторы. Заметки и фото не копируем.
function logChanges(before, next) {
  if (!next.viewer) return;
  const old = new Map(before.map(t => [t.id, t]));
  const groups = { add: [], edit: [], remove: [] };
  for (const t of next.txs) {
    const prev = old.get(t.id);
    if (!prev) groups.add.push(t.id);
    else if (prev !== t && JSON.stringify(prev) !== JSON.stringify(t)) groups.edit.push(t.id);
    old.delete(t.id);
  }
  groups.remove = [...old.keys()];
  for (const [action, ids] of Object.entries(groups)) {
    if (ids.length) next.changes.push({ id: crypto.randomUUID(), at: Date.now(), author: next.viewer,
      action, count: ids.length, ids: ids.slice(0, 100) });
  }
}

// Все правки одного действия проверяем и записываем одним снимком до уведомления UI.
function atomic(fn) {
  if (refresh()) {
    notify();
    throw new Error('В другой вкладке изменились данные. Повторите действие.');
  }
  const next = structuredClone(state);
  const result = fn(next);
  if (result?.then) throw new Error('Ожидалось синхронное изменение');
  logChanges(state.txs, next);
  replace(next);
  return result;
}

function mutate(fn) {
  try { refresh(); } catch { saveFailed = true; }
  const before = state.txs.slice();
  fn(state);
  logChanges(before, state);
  try {
    if (localStorage.getItem(KEY) === saved) write(state);
    else saveFailed = true;
  } catch { saveFailed = true; }
  notify();
}

// Импорт и замена данных пары: прежнее состояние живёт до успешной записи.
function replace(snapshot) {
  const next = migrate(parseBackup(JSON.stringify(snapshot)));
  if (localStorage.getItem(KEY) !== saved) throw new Error('Данные изменились в другой вкладке');
  write(next);
  state = next;
  notify();
}

export const store = {
  get: () => state,
  subscribe: (f) => listeners.add(f),
  /** true, если последнее изменение не удалось записать на телефон. */
  saveFailed: () => saveFailed,
  /** Любое изменение состояния: store.mutate((s) => { s.settings.theme = 'dark'; }) */
  mutate, replace, atomic,
  add(tx) { mutate(s => s.txs.push({ id: crypto.randomUUID(), createdAt: Date.now(), ...tx })); },
  update(id, tx) { mutate(s => { s.txs = s.txs.map(t => t.id === id ? { ...t, ...tx, id } : t); }); },
  remove(id) { mutate(s => { s.txs = s.txs.filter(t => t.id !== id); }); },
  restore(tx) { atomic(s => {
    if (!s.txs.some(t => t.id === tx.id)) s.txs.push(tx);
    s.trash = s.trash.filter(x => !(x.kind === 'single' && x.txs?.[0]?.id === tx.id));
  }); },
  setViewer(v) { mutate(s => { s.viewer = v; }); },
  exportJson({ includeTrash = true } = {}) {
    const backup = { ...state, settings: { ...state.settings, pins: {} } };
    if (!includeTrash) delete backup.trash;
    return JSON.stringify(backup);
  },
  importJson(text) {
    const d = JSON.parse(text);
    replace({ ...d, viewer: state.viewer || d.viewer, settings: { ...d.settings, pins: state.settings.pins } });
  },
  reset() { mutate(s => Object.assign(s, defaults(), { viewer: s.viewer, profiles: s.profiles, settings: s.settings })); },
};
