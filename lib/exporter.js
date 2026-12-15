import { validAccount, accountError } from './accounts.js';
// Экспорт и резервные копии: чистая логика без DOM.
import { WALLETS, method, validate, balancesByMethod } from '../ledger.js';
import { isSecret, templateErrors } from './tools.js';

const MASK = 'скрыто';
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+@\t\r]/.test(s) || /^-(?![\d.,]+$)/.test(s)) s = "'" + s; // защита от формул в Excel
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const rub = (kop) => `${kop < 0 ? '-' : ''}${Math.floor(Math.abs(kop) / 100)},${String(Math.abs(kop) % 100).padStart(2, '0')}`;

export const CSV_HEAD = ['Дата', 'Тип', 'Категория', 'Сумма', 'Кто', 'Общее/личное', 'Откуда', 'Способ', 'Заметка'];

/** CSV (разделитель «;», BOM для Excel). ym — только этот месяц. Чужие скрытые детали маскируются. */
export function toCsv(txs, { viewer, ym = null, names = { max: 'Максим', dinara: 'Динара' }, wallets = WALLETS } = {}) {
  const mname = (m) => (m === 'cash' ? 'наличные' : 'карта');
  const wname = (w) => (w === 'joint' ? 'Общий баланс' : names[w] || wallets[w] || w);
  const list = txs.filter((t) => !ym || t.date.startsWith(ym)).sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || 0) - (b.createdAt || 0));
  const rows = list.map((t) => {
    const secret = isSecret(t, viewer);
    const date = `${t.date.slice(8, 10)}.${t.date.slice(5, 7)}.${t.date.slice(0, 4)}`;
    if (t.type === 'adjustment' || t.type === 'debtAdjustment') {
      const balance = t.type === 'adjustment';
      return [date, balance ? 'Корректировка остатка' : 'Корректировка долга', '', rub(t.amount), names[t.person], '', balance ? wname(t.wallet) : '', balance ? mname(t.method) : '', t.note || ''];
    }
    if (t.type === 'transfer') {
      const same = t.from === t.to;
      return [date, 'Перевод', same ? 'Снятие/внесение' : '', rub(t.amount), '', '', `${wname(t.from)} → ${wname(t.to)}`, `${mname(method(t, 'from'))} → ${mname(method(t, 'to'))}`, secret ? '' : t.note || ''];
    }
    if (t.type === 'saving') return [date, 'Накопления', t.amount > 0 ? 'Отложено' : 'Возвращено', rub(-t.amount), names[t.person] || t.person, '', wname(t.wallet), mname(method(t)), secret ? '' : t.note || ''];
    const type = t.type === 'income' ? 'Доход' : 'Расход';
    const sc = t.type === 'income' ? '' : t.scope === 'personal' ? 'личное' : 'общее';
    const from = t.type === 'income' ? wname(t.wallet) : wname(t.paidFrom);
    return [date, type, secret ? MASK : t.category, rub(t.type === 'income' ? t.amount : -t.amount), names[t.person] || t.person, sc, from, mname(method(t)), secret ? '' : t.note || ''];
  });
  return '﻿' + [CSV_HEAD, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
}

/** Сводка: количество операций и период. */
export function dataSummary(txs) {
  if (!txs.length) return { count: 0, from: null, to: null };
  const ds = txs.map((t) => t.date).sort();
  return { count: txs.length, from: ds[0], to: ds[ds.length - 1] };
}

const record = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const validDate = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const time = Date.parse(v);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === v;
};

// До появления раздельного учёта наличных все операции проводились по карте.
function validOperation(t) {
  if (!record(t) || !Number.isSafeInteger(t.amount)) return false;
  if (t.type === 'debtAdjustment') return !validate(t).length;
  if (t.type === 'transfer') {
    if (![t.from, t.to].every((v) => typeof v === 'string' && Object.hasOwn(WALLETS, v))) return false;
    if ([t.fromMethod, t.toMethod].some((v) => v != null && !['card', 'cash'].includes(v))) return false;
  } else {
    if (!['max', 'dinara'].includes(t.person)) return false;
    const wallet = t.type === 'expense' ? t.paidFrom : t.wallet;
    if (typeof wallet !== 'string' || !Object.hasOwn(WALLETS, wallet)) return false;
    t.method ??= 'card';
  }
  if (t.type === 'expense' && t.scope === 'shared' && !Number.isFinite(t.shareMax)) return false;
  if (t.type === 'saving' && !Number.isFinite(t.createdAt)) return false;
  return !validate(t).length;
}

function checkCollections(d) {
  const fail = (field) => { throw new Error(`В копии повреждены данные (${field}). Восстановление остановлено.`); };
  for (const key of ['settings', 'profiles', 'budgets', 'categories']) {
    if (d[key] != null && !record(d[key])) fail(key);
  }
  if (d.viewer != null && !['max', 'dinara'].includes(d.viewer)) fail('профиль');
  for (const p of ['max', 'dinara']) {
    const profile = d.profiles?.[p];
    if (profile !== undefined && (!record(profile) || typeof profile.name !== 'string')) fail('профиль');
  }
  for (const type of ['expense', 'income']) {
    const cats = d.categories?.[type] ?? [];
    if (!Array.isArray(cats) || cats.some((c) => typeof c !== 'string')) fail('категории');
  }
  if (Object.values(d.budgets || {}).some((v) => !Number.isSafeInteger(v) || v < 0)) fail('бюджеты');
  const ids = {};
  for (const key of ['txs', 'goals', 'savings', 'recurring', 'templates', 'comments', 'dateNotes', 'challenges', 'accounts', 'pairPlans', 'requests', 'plans', 'changes', 'trash']) {
    const list = d[key] ?? [];
    if (!Array.isArray(list)) fail(key);
    ids[key] = new Set();
    for (const item of list) {
      if (!record(item)) fail(key);
      if (key === 'txs' && item.id == null && (d.v ?? 1) === 1) item.id = crypto.randomUUID();
      if (typeof item.id !== 'string' || !item.id || ids[key].has(item.id)) fail(key);
      ids[key].add(item.id);
    }
  }
  for (const g of d.goals || []) {
    if (typeof g.name !== 'string' || !Number.isSafeInteger(g.target) || g.target <= 0 || (g.deadline && !validDate(g.deadline))) fail('цели');
  }
  for (const s of d.savings || []) {
    const history = s.history ?? [];
    if (!Number.isSafeInteger(s.amount) || typeof s.name !== 'string' || !Array.isArray(history) ||
        history.some((h) => !record(h) || !Number.isSafeInteger(h.amount))) fail('накопления');
  }
  for (const r of d.recurring || []) {
    if (!validOperation(r.tpl) || (r.lastRun && !validDate(r.lastRun + '-01'))) fail('регулярные платежи');
  }
  for (const t of d.templates || []) {
    if (!record(t.tpl) || templateErrors(t.tpl, 'max').length) fail('шаблоны');
  }
  for (const entry of d.trash || []) {
    if (!Number.isFinite(entry.at) || !Array.isArray(entry.txs) ||
        entry.txs.some(t => !validOperation(t) || !validDate(t.date) || typeof t.id !== 'string') ||
        (entry.kind === 'reset' && !record(entry.fields)) ||
        (entry.comments != null && !Array.isArray(entry.comments))) fail('корзина');
  }
  for (const change of d.changes || []) {
    if (!Number.isFinite(change.at) || !['max','dinara'].includes(change.author) ||
        !['add','edit','remove'].includes(change.action) || !Number.isSafeInteger(change.count) ||
        !Array.isArray(change.ids)) fail('журнал изменений');
  }
  if ((d.accounts || []).some(a => !validAccount(a))) fail('счета');
  for (const t of d.txs) {
    if (accountError(t, d.accounts || [])) fail('связь со счётом');
    if (t.type === 'saving' && !ids.savings.has(t.savingId)) fail('нет счёта накоплений');
    if (t.type === 'transfer' && t.goalId && !ids.goals.has(t.goalId)) fail('нет цели');
  }
}

/** Проверяет копию целиком до замены локального состояния. */
export function parseBackup(text) {
  let d;
  try { d = JSON.parse(String(text).trim()); } catch { throw new Error('Это не похоже на резервную копию: текст не читается как JSON.'); }
  if (!record(d) || !Array.isArray(d.txs)) throw new Error('В копии нет списка операций — похоже, это не файл приложения «Мы».');
  if (d.v != null && ![1, 2].includes(d.v)) throw new Error('Неизвестная версия копии. Обновите приложение.');
  const bad = d.txs.filter((t) => !validOperation(t) || !validDate(t.date));
  if (bad.length) throw new Error(`В копии есть повреждённые операции: ${bad.length}. Восстановление остановлено, ваши данные не тронуты.`);
  checkCollections(d);
  const wallets = balancesByMethod(d.txs);
  if (!Object.values(wallets).every((w) => Number.isSafeInteger(w.card) && Number.isSafeInteger(w.cash))) {
    throw new Error('Не удалось точно рассчитать остатки по копии.');
  }
  return d;
}

export const backupFilename = (today) => `my-money-backup-${today}.json`;
export const csvFilename = (today, ym) => `my-money-${ym || 'all'}-${today}.csv`;
