// Отчёт по активному журналу, не баланс счетов. Суммы — точные копейки.
const otherKinds = new Set(['transfer','opening','reconcile','balanceAdjustment','debtAdjustment','saving','reserve']);
const hasAccess = (scope, userId, canShare) => Boolean(userId && (scope === 'personal' || scope === 'shared' && canShare));
const safeString = value => typeof value === 'string' && value.length > 0;

function dateValue(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+date) && date.toISOString().slice(0,10) === value ? date : null;
}

export function reportMonthShift(ym, offset) {
  if (typeof ym !== 'string' || !/^\d{4}-\d{2}$/.test(ym) || !Number.isInteger(offset)) return null;
  const date = dateValue(`${ym}-01`);
  if (!date) return null;
  date.setUTCMonth(date.getUTCMonth() + offset);
  return Number.isFinite(+date) && date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999 ? date.toISOString().slice(0,7) : null;
}

// RPC уже применяет права доступа. Проверяем выбранную область ещё раз, а в отчёт
// переносим только дату, тип, сумму и ссылку на категорию. Названия операций не нужны.
export function readReportEntries(list, scope, userId, canShare) {
  if (!Array.isArray(list) || !hasAccess(scope,userId,canShare)) return null;
  const ids = new Set(), rows = [];
  for (const row of list) {
    if (!row || (row.scope !== 'personal' && row.scope !== 'shared')) return null;
    if (row.scope !== scope || scope === 'personal' && row.owner !== userId || row.deleted_at || otherKinds.has(row.kind)) continue;
    if (!safeString(row.id) || !safeString(row.owner) || ids.has(row.id) || !dateValue(row.date) ||
        (row.kind !== 'income' && row.kind !== 'expense') || !Number.isSafeInteger(row.amount) || row.amount <= 0) return null;
    ids.add(row.id);
    rows.push({date:row.date,kind:row.kind,minor:BigInt(row.amount),categoryId:safeString(row.category_id) ? row.category_id : null});
  }
  return rows;
}

const empty = () => ({income:0n,expense:0n,net:0n,count:0});
function add(target, entry) {
  target[entry.kind] += entry.minor;
  target.net = target.income - target.expense;
  target.count++;
}

// Месяцы календарные. Будущая операция не должна попасть в фактические расходы.
export function summarizeReport(entries, ym, today) {
  const date = dateValue(today), current = date && today.slice(0,7);
  if (!Array.isArray(entries) || !current || !reportMonthShift(ym,0) || ym > current) return null;
  const months = new Map(), days = new Map(), categories = new Map();
  for (let d = -5; d <= 0; d++) {
    const month = reportMonthShift(ym,d);
    if (month) months.set(month,{ym:month,...empty()});
  }
  for (const entry of entries) {
    if (entry.date > today) continue;
    const month = entry.date.slice(0,7), period = months.get(month);
    if (!period) continue;
    add(period,entry);
    if (month !== ym) continue;
    if (!days.has(entry.date)) days.set(entry.date,{date:entry.date,...empty()});
    add(days.get(entry.date),entry);
    if (entry.kind === 'expense') categories.set(entry.categoryId,(categories.get(entry.categoryId) ?? 0n) + entry.minor);
  }
  const total = months.get(ym), monthEnd = dateValue(`${ym}-01`);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1,0);
  const elapsedDays = ym === current ? date.getUTCDate() : monthEnd.getUTCDate();
  const n = BigInt(elapsedDays);
  return {total, months:[...months.values()], days:[...days.values()].sort((a,b) => a.date.localeCompare(b.date)),
    categories, elapsedDays, average:total.expense ? (total.expense + n / 2n) / n : null};
}

// Отсутствие доступа к названию — не то же самое, что отсутствие категории.
const unknown = Symbol('unknown category');
export function expenseBreakdown(amounts, catalog, scope, userId, canShare) {
  if (!hasAccess(scope,userId,canShare)) return [];
  const names = new Map();
  for (const row of catalog ?? []) {
    if (row?.scope !== scope || scope === 'personal' && row.owner !== userId || row.kind !== 'expense' ||
        !safeString(row.id) || !safeString(row.name)) continue;
    names.set(row.id,names.has(row.id) ? null : row.name + (row.archived_at ? ' · В архиве' : ''));
  }
  const groups = new Map();
  for (const [id,minor] of amounts) {
    const name = names.get(id), key = id === null ? null : name ? id : unknown;
    const label = id === null ? 'Без категории' : name || 'Категория недоступна';
    const group = groups.get(key) ?? {label,minor:0n};
    group.minor += minor;
    groups.set(key,group);
  }
  return [...groups.values()].sort((a,b) => a.minor === b.minor ? a.label.localeCompare(b.label,'ru') : a.minor > b.minor ? -1 : 1);
}
