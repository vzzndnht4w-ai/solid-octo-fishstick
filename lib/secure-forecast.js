// Сценарий по отдельному журналу: без локальной истории, будущих доходов и
// непроверенного остатка. Даты — календарные, суммы — точные целые копейки.
const dayMillis = 86_400_000;

function calendarDate(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso) || iso.startsWith('0000-')) return null;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(+date) && date.toISOString().slice(0,10) === iso ? date : null;
}

// С сегодняшнего дня включительно, до дня зарплаты (не включая его).
// В коротком месяце день зарплаты сдвинут на его последний день.
export function forecastPeriod(today, payday = null) {
  const start = calendarDate(today);
  if (!start || payday !== null && (!Number.isInteger(payday) || payday < 1 || payday > 31)) return null;
  function monthDate(offset) {
    const end = new Date(+start);
    if (payday === null) end.setUTCMonth(start.getUTCMonth() + 1, 1);
    else {
      end.setUTCMonth(start.getUTCMonth() + offset + 1, 0);
      end.setUTCDate(Math.min(payday,end.getUTCDate()));
    }
    return end;
  }
  let end = monthDate(0);
  if (end <= start) end = monthDate(1);
  const until = end.toISOString().slice(0,10);
  if (!calendarDate(until)) return null;
  return {until,days:(+end - +start) / dayMillis};
}

// Входные денежные строки преобразуются до сложения — ни одного промежуточного Number.
export function scenarioMinor(input) {
  if (typeof input !== 'string') return null;
  const match = /^(-?)(\d{1,28})(?:[,.](\d{1,2}))?$/.exec(input.replace(/\s/g,''));
  if (!match) return null;
  const minor = BigInt(match[2]) * 100n + BigInt((match[3] ?? '').padEnd(2,'0'));
  return match[1] ? -minor : minor;
}

// RPC возвращает только разрешённый журнал; здесь ещё раз ограничиваем область
// и не подменяем повреждённый или неполный ответ пустым списком.
export function forecastExpenses(entries, scope, userId, canShare) {
  if (!Array.isArray(entries) || !userId || !(scope === 'personal' || scope === 'shared' && canShare)) return null;
  const seen = new Set(), expenses = [];
  for (const row of entries) {
    if (!row || (row.scope !== 'personal' && row.scope !== 'shared')) return null;
    if (row.scope !== scope || row.deleted_at || scope === 'personal' && row.owner !== userId) continue;
    if (!row.id || typeof row.id !== 'string' || !row.owner || typeof row.owner !== 'string' || seen.has(row.id) ||
        !calendarDate(row.date) || !Number.isSafeInteger(row.amount) || row.amount <= 0 ||
        (row.kind !== 'expense' && row.kind !== 'income') || typeof row.title !== 'string') return null;
    seen.add(row.id);
    if (row.kind === 'expense') expenses.push({date:row.date,title:row.title,minor:BigInt(row.amount)});
  }
  return expenses.sort((a,b) => a.date.localeCompare(b.date));
}

export function forecastScenario({expenses,today,payday = null,available,reserve = 0n,otherOutgoing = 0n,purchase = 0n}) {
  const period = forecastPeriod(today,payday);
  if (!period || !Array.isArray(expenses) || typeof available !== 'bigint' ||
      [reserve,otherOutgoing,purchase].some(v => typeof v !== 'bigint' || v < 0n)) return null;
  // Текущая фактическая сумма уже включает сегодняшние операции. На границе
  // зарплаты/месяца расход относится к следующему периоду. Календарь не
  // объединяем с журналом: у запланированного события ещё нет ссылки на проводку.
  const upcoming = expenses.filter(row => row.date > today && row.date < period.until);
  const journalOutgoing = upcoming.reduce((total,row) => total + row.minor,0n);
  const remaining = available - journalOutgoing - reserve - otherOutgoing - purchase;
  return {...period,upcoming,journalOutgoing,remaining,daily:remaining < 0n ? 0n : remaining / BigInt(period.days)};
}
