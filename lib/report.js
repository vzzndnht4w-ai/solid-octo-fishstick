// В отчётах деньги хранятся в копейках. Норма сбережений — процент от дохода.
import { balances } from '../ledger.js';
import { daysInMonth, shiftYm, monthlySeries, isSecret } from './analytics.js';
import { isMasked } from './savings.js';

export function budgetSummary(income, expense) {
  const net = income - expense;
  return { income, expense, net, rate: income ? Math.round(net / income * 1000) / 10 : null };
}

// Исторический остаток складывается из кошельков и видимых накоплений.
// Снимок ручной сверки уже содержит все переводы до своего времени.
export function capitalAt(s, date) {
  const [year, month, day] = date.split('-').map(Number);
  const cutoff = new Date(year, month - 1, day + 1).getTime();
  const txs = s.txs.filter(t => t.date <= date);
  const wallets = balances(txs);
  let total = wallets.max + wallets.dinara + wallets.joint;
  const bases = new Map();
  for (const item of s.savings || []) {
    if (isMasked(item, s.viewer)) continue;
    const baseAt = item.baseAt || 0;
    let base = baseAt < cutoff ? {at:baseAt, amount:item.amount} : {at:0, amount:0};
    for (const point of item.history || []) {
      if (point.at < cutoff && point.at > base.at) base = point;
    }
    total += base.amount;
    bases.set(item.id, base.at);
  }
  for (const t of txs) {
    if (t.type === 'saving' && t.createdAt > bases.get(t.savingId)) total += t.amount;
  }
  return total;
}

export function report(s, ym, today) {
  const txs = s.txs.filter(t => t.date <= today);
  const [prev, cur] = monthlySeries(txs, ym, 2);
  const current = budgetSummary(cur.income, cur.expense);
  const previous = budgetSummary(prev.income, prev.expense);
  const end = ym.slice(0,4) + '-12';
  const months = monthlySeries(txs, end, 12).filter(m => m.ym <= today.slice(0,7));
  for (const m of months) {
    const last = m.ym + '-' + daysInMonth(m.ym);
    m.capital = capitalAt(s, last < today ? last : today);
  }
  const year = budgetSummary(months.reduce((sum,m) => sum + m.income,0), months.reduce((sum,m) => sum + m.expense,0));
  const purchases = txs.filter(t => t.type === 'expense' && t.date.startsWith(ym) && !isSecret(t, s.viewer, today));
  const weekdays = Array(7).fill(0);
  const categories = new Map(), repeated = new Map();
  let required = 0, other = 0;
  const classes = s.settings.reportClasses?.[s.viewer];
  for (const t of purchases) {
    weekdays[(new Date(t.date).getUTCDay()+6)%7] += t.amount;
    const category = t.category || 'Без категории';
    const group = classes?.[category];
    if (group === 'required') required += t.amount;
    if (group === 'other') other += t.amount;
    categories.set(category,(categories.get(category) || 0) + t.amount);
    if (t.amount <= 50000) {
      if (!repeated.has(category)) repeated.set(category, { category, count:0, total:0, days:new Set() });
      const entry = repeated.get(category);
      entry.count++;
      entry.total += t.amount;
      entry.days.add(t.date);
    }
  }
  const small = [...repeated.values()].filter(g => g.days.size >= 3)
    .map(({category,count,total}) => ({category,count,total})).sort((a,b) => b.total - a.total);
  const top = purchases.sort((a,b) => b.amount - a.amount).slice(0,5);
  return { current, previous, months, year, weekdays, small, top, required, other,
    unclassified: current.expense - required - other, categories: [...categories].sort((a,b) => b[1] - a[1]) };
}
