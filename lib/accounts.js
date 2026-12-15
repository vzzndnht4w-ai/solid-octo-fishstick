// Именованные счета входят в остатки кошельков, не суммируются с ними повторно.
import { balancesByMethod, method, validate, freeJoint, reservedInGoals } from '../ledger.js';
import { ACCENTS } from './appearance.js';

export const KINDS = { bank:'Банк', cash:'Наличные', credit:'Кредитная карта', crypto:'Криптовалюта', other:'Другой счёт' };
export const accountMethod = kind => kind === 'cash' ? 'cash' : 'card';
export function validAccount(a) {
  return !!a && typeof a.id === 'string' && !!a.id && typeof a.name === 'string' && !!a.name.trim() &&
    a.name.length <= 48 && ['max','dinara','joint'].includes(a.owner) && Object.hasOwn(KINDS,a.kind) &&
    a.method === accountMethod(a.kind) && Object.hasOwn(ACCENTS,a.color);
}

export function accountError(t, accounts = []) {
  const matches = (id, owner, m) => !id || accounts.some(a => a.id === id && a.owner === owner && a.method === m);
  const ok = t.type === 'transfer'
    ? matches(t.fromAccountId, t.from, method(t,'from')) && matches(t.toAccountId, t.to, method(t,'to'))
    : matches(t.accountId, t.type === 'expense' ? t.paidFrom : t.wallet, method(t));
  return ok ? '' : 'Счёт не найден или относится к другому кошельку. Выберите счёт заново.';
}

function movements(t, apply) {
  if (t.type === 'transfer') {
    if (t.fromAccountId) apply(t.fromAccountId, -t.amount);
    if (t.toAccountId) apply(t.toAccountId, t.amount);
  } else if (t.accountId) {
    if (['expense','saving'].includes(t.type)) apply(t.accountId, -t.amount);
    if (['income','adjustment'].includes(t.type)) apply(t.accountId, t.amount);
  }
}

export function accountDelta(t, id) {
  let delta = 0;
  movements(t, (key, value) => { if (key === id) delta += value; });
  return delta;
}

export function accountTotals(txs, accounts = []) {
  const rest = balancesByMethod(txs);
  const amounts = new Map(accounts.map(a => [a.id,0]));
  const add = (id,value) => { if (amounts.has(id)) amounts.set(id,amounts.get(id)+value); };
  for (const t of txs) movements(t,add);
  for (const a of accounts) rest[a.owner][a.method] -= amounts.get(a.id);
  return { amounts, rest };
}

export function openingTx(a, amount, allocate, person, date) {
  const base = { id:crypto.randomUUID(), createdAt:Date.now(), date, amount };
  if (allocate) return { ...base, type:'transfer', from:a.owner, to:a.owner, fromMethod:a.method, toMethod:a.method,
    toAccountId:a.id, note:'Распределение остатка · ' + a.name };
  return { ...base, type:'adjustment', wallet:a.owner, method:a.method, accountId:a.id, person, note:'Начальный остаток · ' + a.name };
}

export function reconcileAccount(st, id, expected, target, today) {
  const account = st.accounts.find(x=>x.id === id);
  const old = accountTotals(st.txs,st.accounts).amounts.get(id);
  if (!account || expected !== old) throw Error('Остаток изменился. Откройте счёт заново.');
  if (target === old) throw Error('Остаток уже совпадает');
  const tx = openingTx(account, target - old, false, st.viewer, today);
  tx.note = 'Сверка остатка · ' + account.name;
  if (validate(tx).length) throw Error('Проверьте сумму');
  const reserved = reservedInGoals(st.txs);
  if (account.owner === 'joint' && reserved > 0 && tx.amount < 0 && freeJoint(st.txs) + tx.amount < 0)
    throw Error('Сначала освободите резерв в целях');
  st.txs.push(tx);
}
