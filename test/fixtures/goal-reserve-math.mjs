// Модель предпросмотра, не источник авторизации или серверного состояния.
const signed = /^(0|-?[1-9][0-9]*)$/u;
const unsigned = /^(0|[1-9][0-9]*)$/u;
const commandMoney = /^[1-9][0-9]{0,17}$/u;
function minor(value, pattern, field) {
  if (typeof value !== 'string' || value !== value.trim() || !pattern.test(value))
    throw new TypeError('Некорректная сумма: ' + field);
  return BigInt(value);
}
export function keepsGoalReserve(walletBalance, totalReserved) {
  const b = minor(walletBalance,signed,'остаток счёта'), r = minor(totalReserved,unsigned,'сумма резервов');
  return r === 0n || b >= r;
}
export function quoteGoalReserve({kind,amount,walletBalance,totalReserved,goalReserved,goalTarget}) {
  if (kind !== 'reserve' && kind !== 'release') throw new TypeError('Некорректное действие');
  const a = minor(amount,commandMoney,'сумма операции'), b = minor(walletBalance,signed,'остаток счёта');
  const r = minor(totalReserved,unsigned,'сумма резервов'), g = minor(goalReserved,unsigned,'резерв цели');
  const t = minor(goalTarget,commandMoney,'целевая сумма');
  if (g > r || r > 0n && b < r) throw new RangeError('Несогласованный снимок резерва');
  if (kind === 'reserve' && a > b-r) return {ok:false,reason:'insufficient_free'};
  if (kind === 'release' && a > g) return {ok:false,reason:'insufficient_goal'};
  const delta = kind === 'reserve' ? a : -a, total = r+delta, goal = g+delta;
  return {ok:true,walletBalance,totalReserved:String(total),goalReserved:String(goal),free:String(b-total),
    left:String(goal<t?t-goal:0n),reached:goal>=t};
}
