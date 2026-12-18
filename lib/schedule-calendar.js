// Календарь раздельных аккаунтов: даты и отображение планов, без авторизации или записи операций.
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const amountPattern = /^[1-9][0-9]{0,17}$/;
const prefix = date => Date.parse(date+'T00:00:00Z');
const iso = ms => new Date(ms).toISOString().slice(0,10);
export const validScheduleDate = date => typeof date === 'string' && date.length===10 && datePattern.test(date)
  && date.slice(0,4)!=='0000' && Number.isFinite(prefix(date)) && iso(prefix(date))===date;
export const validScheduleAmount = value => typeof value==='string' && value===value.trim() && amountPattern.test(value);
export const scheduleCadence = (cadence,date) => validScheduleDate(date)
  && (cadence==='once' || cadence==='monthly' && Number(date.slice(8))<=28);

export function scheduleAmount(value) {
  const match = /^(\d{1,16})(?:[,.](\d{1,2}))?$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const amount=String(BigInt(match[1])*100n+BigInt((match[2]??'').padEnd(2,'0')));
  return validScheduleAmount(amount)?amount:null;
}
export function scheduleInput(value) {
  if (!validScheduleAmount(value)) return '';
  const n=BigInt(value), r=n%100n;
  return (n/100n)+(r?','+String(r).padStart(2,'0'):'');
}
export function formatScheduledMinor(value) {
  const n=BigInt(value), r=n%100n;
  return (n/100n).toLocaleString('ru-RU')+(r?','+String(r).padStart(2,'0'):'')+' ₽';
}
const month = date=>Number(date.slice(0,4))*12+Number(date.slice(5,7))-1;
const monthDate = (idx,day)=>String(Math.floor(idx/12)).padStart(4,'0')+'-'+String(idx%12+1).padStart(2,'0')+'-'+day;
export function isScheduleRecord(row) {
  return row && typeof row.id==='string' && typeof row.owner==='string' && typeof row.revision==='string'
    && typeof row.title==='string' && ['personal','shared'].includes(row.scope) && ['income','expense'].includes(row.kind)
    && validScheduleAmount(row.amount) && scheduleCadence(row.cadence,row.start_date)
    && typeof row.paused==='boolean' && typeof row.subscription==='boolean'
    && (!row.subscription || row.kind==='expense' && row.cadence==='monthly');
}
/** 0..30 суток вперёд, включая обе даты. Идентификатор даты нужен лишь для отображения. */
export function scheduledDates(rows,today,days=30) {
  if (!validScheduleDate(today) || !Number.isInteger(days) || days<0 || days>30) return [];
  const end=iso(Math.min(prefix('9999-12-31'),prefix(today)+days*86400000)), out=[], seen=new Set();
  for (const row of rows) {
    if (!isScheduleRecord(row) || row.paused || seen.has(row.id)) continue;
    seen.add(row.id);
    const add=date=>{ if(date>=today && date<=end && date>=row.start_date) out.push({date,row}); };
    if (row.cadence==='once') add(row.start_date);
    else for(let i=month(today);i<=month(end);i++) add(monthDate(i,row.start_date.slice(8)));
  }
  return out.sort((a,b)=>a.date.localeCompare(b.date) || a.row.title.localeCompare(b.row.title,'ru') || a.row.id.localeCompare(b.row.id));
}
