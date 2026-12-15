import { validate, other } from '../ledger.js';
import { accountError } from './accounts.js';

export const pairItem = (s, id) => s.pairPlans?.find(x => x.id === id);
export const pairMode = s => pairItem(s, 'rules')?.mode === 'separate' ? 'separate' : 'shared';

export function setPair(s, item) {
  s.pairPlans ||= [];
  const previous = pairItem(s, item.id);
  if (previous) Object.assign(previous, item);
  else s.pairPlans.push(item);
}

// Каждый голос синхронизируется отдельно. Одновременный выбор партнёров не затирает чужой голос.
export function vote(s, target, yes) {
  setPair(s, { id: 'vote:' + target + ':' + s.viewer, target, yes });
}
export const votes = (s, target) => ['max','dinara'].filter(p => pairItem(s,'vote:' + target + ':' + p)?.yes);

export function monthPlan(s, month) {
  const spent = {joint:0, max:0, dinara:0};
  for (const t of s.txs) {
    if (t.type !== 'expense' || !t.date.startsWith(month)) continue;
    spent[t.scope === 'shared' ? 'joint' : t.person] += t.amount;
  }
  return Object.entries(spent).map(([who, amount]) => {
    const id = 'month:' + month + ':' + who;
    return { id, who, limit:pairItem(s,id)?.limit || 0, spent:amount };
  });
}

export function needsApproval(s, tx) {
  const threshold = pairItem(s,'rules')?.threshold;
  return !!threshold && tx.type === 'expense' && tx.scope === 'shared' && tx.amount >= threshold;
}

function checkExpense(s, tx) {
  if (tx?.type !== 'expense' || tx.scope !== 'shared' || validate(tx).length) throw Error('Проверьте данные покупки');
  if (tx.receipt && s.txs.some(t => t.receipt === tx.receipt)) throw Error('Чек уже записан');
  if (accountError(tx,s.accounts) || (tx.accountId && s.accounts.some(a => a.id === tx.accountId && a.archived))) {
    throw Error('Счёт больше не доступен. Создайте новый запрос');
  }
}

export function askApproval(a, tx) {
  if (!needsApproval(a.store.get(), tx)) return false;
  a.store.atomic(s => {
    checkExpense(s, tx);
    if (tx.receipt && s.pairPlans.some(p => p.status === 'waiting' && p.tx?.receipt === tx.receipt)) {
      throw Error('Чек уже на согласовании');
    }
    setPair(s, { id:crypto.randomUUID(), kind:'approval', author:s.viewer, status:'waiting', tx:{...tx} });
  });
  return true;
}

export function decide(s, id, action) {
  const item = pairItem(s,id);
  if (item?.kind !== 'approval' || item.status !== 'waiting') throw Error('Запрос уже закрыт');
  if (action === 'cancel' && item.author === s.viewer) { item.status = 'cancelled'; return; }
  if (other(item.author) !== s.viewer) throw Error('Решение принимает второй участник');
  if (action === 'decline') { item.status = 'declined'; return; }
  if (action !== 'approve') throw Error('Выберите действие');
  checkExpense(s,item.tx);
  const txId = 'purchase-' + id;
  if (s.txs.some(t => t.id === txId)) throw Error('Расход уже записан');
  s.txs.push({ ...item.tx, id:txId, createdAt:Date.now() });
  item.status = 'approved';
}
