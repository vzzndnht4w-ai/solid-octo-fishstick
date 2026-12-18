// Это ручные отметки двух участников. Операции, категории и деньги не участвуют.
export const habits=Object.freeze({
  cafe:'Неделя без кафе',impulse:'Без импульсивных покупок',
  nocash:'Не тратим наличные',weekend:'Выходные без трат',
});
const isoDay = /^\d{4}-\d{2}-\d{2}$/u;
const midnight = s=>Date.parse(s+'T00:00:00Z');
export function habitDate(value) {
  return typeof value==='string' && value.length===10 && isoDay.test(value) && value.slice(0,4)!=='0000'
    && Number.isFinite(midnight(value)) && new Date(midnight(value)).toISOString().slice(0,10)===value;
}
export function habitEligible(kind,day) {
  if(!Object.hasOwn(habits,kind) || !habitDate(day)) return false;
  const weekday=new Date(midnight(day)).getUTCDay();
  return kind!=='weekend' || weekday===6 || weekday===0;
}
export function habitProgress(row,today) {
  if(!row || typeof row.id!=='string' || !Object.hasOwn(habits,row.kind) || !habitDate(today)
      || !habitDate(row.start_date) || !habitDate(row.end_date) || !Array.isArray(row.days)) return null;
  const elapsedDays=(midnight(row.end_date)-midnight(row.start_date))/86400000;
  if(elapsedDays!==(row.kind==='weekend'?27:6)) return null;
  const days = new Map(), target = row.kind==='weekend'?8:7;
  for(const entry of row.days) {
    if(!entry || !habitEligible(row.kind,entry.day) || entry.day<row.start_date || entry.day>row.end_date || entry.day>today) continue;
    const saved=days.get(entry.day)??{mine:false,partner:false};
    days.set(entry.day,{mine:saved.mine||entry.mine===true,partner:saved.partner||entry.partner===true});
  }
  let together=0,mine=0,partner=0;
  for(const day of days.values()) {
    if(day.mine) mine++;
    if(day.partner) partner++;
    if(day.mine && day.partner) together++;
  }
  return {target,together,mine,partner,markedToday:days.get(today)?.mine??false,
    partnerToday:days.get(today)?.partner??false, canMark:today>=row.start_date && today<=row.end_date && habitEligible(row.kind,today),
    ended:today>row.end_date,reached:together>=target};
}
