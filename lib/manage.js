import { balancesByMethod, debt, freeJoint, reservedInGoals, parseMoney, other } from '../ledger.js';
import { accountError } from './accounts.js';
import { balanceOf } from './savings.js';
import { goalSaved } from './plan.js';
import { canon, COLLECTIONS } from './sync-core.js';

const DAY = 86400000;
const uid = () => crypto.randomUUID();
const stale = 'Данные изменились. Проверьте суммы заново.';
function ensure(ok, text = stale) { if (!ok) throw new Error(text); }

export function parseTarget(value) {
  const clean = String(value).trim().replace(/\s/g, '').replace('−', '-');
  ensure(/^-?\d{1,12}([,.]\d{1,2})?$/.test(clean), 'Введите остаток в рублях, например 0 или 1200,50');
  return (clean.startsWith('-') ? -1 : 1) * (parseMoney(clean.replace('-', '')) || 0);
}

export const listTrash = (s, now = Date.now()) => (s.trash || []).filter(t => t.at > now - 30 * DAY);
export function trashTx(s, tx) {
  s.trash = [{ id: uid(), kind: 'single', at: Date.now(), txs: [tx] }, ...listTrash(s)];
}

// Храним компактный отпечаток для сверки предпросмотра на двух телефонах.
// Порядок прихода записей на разных телефонах может отличаться.
function fingerprint(data) {
  const value = canon(Object.fromEntries(Object.entries(data).map(([k, v]) =>
    [k, Array.isArray(v) ? v.slice().sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : v])));
  let a = 0, b = 1;
  for (let i=0; i<value.length; i++) {
    a = Math.imul(a ^ value.charCodeAt(i), 16777619);
    b = Math.imul(b ^ value.charCodeAt(i), 2654435761);
  }
  return value.length + '/' + a + '/' + b;
}

function savedFields(s) {
  return Object.fromEntries(['txs','goals','budgets','recurring', ...COLLECTIONS]
    .filter(k => !['requests', 'changes'].includes(k) && s[k] != null).map(k => [k, s[k]]));
}

function checkLinks(s, txs) {
  if (reservedInGoals(txs) > 0) ensure(freeJoint(txs) >= Math.min(0, freeJoint(s.txs)), 'Сначала освободите резерв в целях');
  for (const goal of s.goals) ensure(goalSaved(txs, goal.id) >= 0, 'У цели останется отрицательный резерв. Измените период.');
  for (const item of s.savings) ensure(balanceOf(item, txs) >= 0, 'На счёте накоплений останется отрицательная сумма');
}

export function prepare(s, spec, initiator = s.viewer) {
  const { kind, wallet, method, target, from, to } = spec;
  let after = s.txs, entries = [], removed = [], pair = true;
  if (kind === 'adjust') {
    ensure(['max','dinara','joint'].includes(wallet) && ['card','cash'].includes(method) && Number.isSafeInteger(target));
    const amount = target - balancesByMethod(s.txs)[wallet][method];
    ensure(amount && Number.isSafeInteger(amount), 'Такой остаток уже установлен');
    entries = [{ type:'adjustment', wallet, method, amount, note:'Сверка остатка' }];
    pair = false;
  } else if (kind === 'debt') {
    const amount = -debt(s.txs);
    ensure(amount, 'Сейчас долгов нет');
    entries = [{ type:'debtAdjustment', amount, note:'Обнуление долга по договорённости' }];
  } else {
    ensure(['period','all','reset','selected'].includes(kind));
    if (kind === 'period') ensure([from,to].every(v => /^\d{4}-\d{2}-\d{2}$/.test(v)) && from <= to, 'Проверьте начало и конец периода');
    if (kind === 'selected') {
      ensure(Array.isArray(spec.ids) && spec.ids.length, 'Выберите операции');
      const chosen = new Set(spec.ids);
      removed = s.txs.filter(t => chosen.has(t.id));
      ensure(removed.length === chosen.size);
    } else removed = s.txs.filter(t => kind !== 'period' || (t.date >= from && t.date <= to));
    pair = kind === 'reset' || removed.some(t => t.person !== initiator || t.scope === 'shared' ||
      t.type === 'transfer' || t.type === 'debtAdjustment' || t.wallet === 'joint' || t.type === 'saving');
    ensure(removed.length || kind === 'reset', 'За этот период операций нет');
    const ids = new Set(removed.map(t => t.id));
    after = s.txs.filter(t => !ids.has(t.id));
    if (kind === 'period' || kind === 'selected') {
      for (const t of removed) if (t.type === 'saving') {
        const account = s.savings.find(x => x.id === t.savingId);
        ensure(account && t.createdAt > (account.baseAt || 0), 'Перевод уже учтён при сверке накоплений. Измените период.');
      }
    }
  }
  if (entries.length) after = [...s.txs, ...entries];
  if (kind !== 'reset') checkLinks(s, after);
  const mark = fingerprint({ ...savedFields(s), spec });
  return { spec, mark, entries, removed, after, pair };
}

function execute(s, plan, date, author, requestId) {
  const { spec, removed, entries } = plan;
  if (entries.length) {
    for (const e of entries) s.txs.push({ ...e, id: requestId ? `manage-${requestId}` : uid(), person: author, date, createdAt: Date.now(), hidden: false });
    return;
  }
  // Локальная страховочная копия всех изменяемых полей записывается вместе с удалением.
  const bin = { kind: spec.kind, at: Date.now(), id: uid(), txs: removed };
  if (spec.kind === 'reset') {
    const { txs, ...fields } = savedFields(s);
    bin.fields = fields;
    for (const key of Object.keys(fields)) s[key] = Array.isArray(s[key]) ? [] : {};
    s.requests = [];
  } else {
    const ids = new Set(removed.map(t => t.id));
    bin.comments = s.comments.filter(c => ids.has(c.txId));
    s.comments = s.comments.filter(c => !ids.has(c.txId));
  }
  s.trash = [bin, ...listTrash(s)];
  s.txs = plan.after;
}

export function submit(s, preview, date) {
  const fresh = prepare(s, preview.spec);
  ensure(fresh.mark === preview.mark);
  if (!fresh.pair) return execute(s, fresh, date, s.viewer);
  ensure(JSON.stringify(fresh.spec).length <= 32000, 'Слишком большой набор для отправки. Выберите период или меньше операций.');
  ensure(!s.requests.some(r => r.kind === 'manage' && r.mark === fresh.mark), 'Такой запрос уже есть');
  s.requests.push({ kind:'manage', id:uid(), at: Date.now(), author:s.viewer, spec:fresh.spec, mark:fresh.mark });
}

export function approve(s, id, date) {
  const req = s.requests.find(r => r.id === id && r.kind === 'manage');
  ensure(req && req.author === other(s.viewer), 'Нужно подтверждение второго профиля');
  const fresh = prepare(s, req.spec, req.author);
  ensure(fresh.pair && fresh.mark === req.mark);
  execute(s, fresh, date, req.author, req.id);
  s.requests = s.requests.filter(r => r.id !== id);
}

export function restoreTrash(s, id, now = Date.now()) {
  const bin = listTrash(s, now).find(b => b.id === id);
  ensure(bin, 'Копия уже недоступна');
  const ids = new Set(s.txs.map(t => t.id));
  ensure(!bin.txs.some(t => ids.has(t.id)), 'Часть операций уже восстановлена');
  if (bin.kind === 'reset') {
    ensure(Object.values(savedFields(s)).every(v => !Object.keys(v).length), 'После сброса появились новые данные. Восстановление не может их заменить.');
    for (const key of Object.keys(savedFields(s))) {
      if (key !== 'txs' && Object.hasOwn(bin.fields, key)) s[key] = bin.fields[key];
    }
  }
  for (const t of bin.txs) {
    ensure(!accountError(t, s.accounts), 'Связанный счёт изменился');
    if (t.goalId) ensure(s.goals.some(g => g.id === t.goalId), 'Связанная цель удалена');
    if (t.savingId) ensure(s.savings.some(i => i.id === t.savingId), 'Связанный счёт удалён');
  }
  const after = [...bin.txs, ...s.txs];
  checkLinks(s, after);
  s.txs = after;
  const comments = new Set(s.comments.map(c => c.id));
  s.comments.push(...(bin.comments || []).filter(c => !comments.has(c.id)));
  s.trash = listTrash(s, now).filter(x => x.id !== id);
}
