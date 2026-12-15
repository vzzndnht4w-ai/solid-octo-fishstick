// Все расчёты в копейках. Прогноз охватывает общий кошелёк, включая счета внутри него.
import { freeJoint } from '../ledger.js';
import { goalSaved, goalState } from './plan.js';
import { upcomingCharges, daysBetween, addDays } from './tools.js';

const pad = n => String(n).padStart(2, '0');
const shift = (date, n) => {
  const d = new Date(Date.UTC(+date.slice(0,4), +date.slice(5,7) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const endOfMonth = date => addDays(shift(date, 1) + '-01', -1);
const monthDay = (ym, day) => ym + '-' + pad(Math.min(day, +endOfMonth(ym).slice(8)));

export function nextPayday(today, day) {
  const current = monthDay(today.slice(0,7), day);
  return current > today ? current : monthDay(shift(today, 1), day);
}

// Учитываем первую дату правила и уже записанные операции, даже если lastRun ещё не пришёл.
export function scheduled({txs = [], recurring = []}, today, days) {
  const rules = new Map(recurring.map(r => [r.id, r]));
  const posted = new Set(txs.filter(t => t.recurringId).map(t => t.recurringId + ':' + t.date.slice(0,7)));
  return upcomingCharges(recurring, today, days).filter(c => {
    const start = rules.get(c.recId)?.createdAt;
    const d = typeof start === 'number' ? new Date(start) : null;
    const from = d ? d.getFullYear() + '-' + pad(d.getMonth()+1) + '-' + pad(d.getDate()) : start;
    return (!from || c.date >= from.slice(0,10)) && !posted.has(c.recId + ':' + c.date.slice(0,7));
  });
}

export function purchase(f, cost) {
  const free = f.free - cost;
  return { free, daily: Math.max(0, Math.floor(free / f.days)) };
}

export function forecast(s, today) {
  const plan = s.plans?.find(p => p.id === 'household');
  const reserve = Number.isSafeInteger(plan?.reserve) && plan.reserve >= 0 ? plan.reserve : 0;
  const payday = Number.isInteger(plan?.payday) && plan.payday >= 1 && plan.payday <= 31 ? plan.payday : 0;
  const txs = s.txs || [];
  const current = txs.filter(t => t.date <= today);
  const wallet = freeJoint(current);
  const flows = scheduled(s, today, 62).map(c => ({...c.tpl, date:c.date})).concat(txs.filter(t => t.date > today));
  const salary = flows.filter(t => t.type === 'income' && t.wallet === 'joint' && t.category === 'Зарплата' && t.date > today && t.date <= addDays(today,62))
    .map(t => t.date).sort()[0];
  const end = endOfMonth(today);
  const until = payday ? nextPayday(today, payday) : salary || addDays(end, 1);
  const days = daysBetween(today, until);
  const out = flows.filter(t => t.date < until).reduce((sum,t) => sum + Math.max(0, -freeJoint([t])), 0);
  const free = wallet - out - reserve;
  const monthEnd = wallet + freeJoint(flows.filter(t => t.date <= end));
  const past = current.filter(t => t.type === 'expense' && t.paidFrom === 'joint' && t.date >= shift(today,-3) + '-01' && t.date < today.slice(0,7) + '-01');
  const months = new Set(past.map(t => t.date.slice(0,7))).size;
  const monthly = months ? Math.round(past.reduce((n,t) => n + t.amount,0) / months) : 0;
  return { reserve, payday, wallet, out, until, days, free, daily: purchase({free, days},0).daily,
    monthEnd, monthly, months, salaryMode: !!(payday || salary) };
}

export function goalEstimate(goal, txs, today) {
  const current = txs.filter(t => t.date <= today);
  const status = goalState(goal, goalSaved(current, goal.id), today);
  const recent = current.filter(t => t.date >= shift(today,-3) + '-01' && t.date < today.slice(0,7) + '-01');
  const pace = goalSaved(recent, goal.id) / 3;
  const months = pace > 0 ? Math.ceil(status.left / pace) : null;
  const eta = !status.done && months && months <= 1200 ? shift(today, months) : null;
  return { ...status, eta };
}
