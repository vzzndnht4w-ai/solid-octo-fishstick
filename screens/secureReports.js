import { expenseBreakdown, readReportEntries, reportMonthShift, summarizeReport } from '../lib/secure-reports.js';
import { fetchCategories } from './secureCategories.js';
import { walletBalance } from './secureWallets.js';
import { plural } from '../lib/tools.js';

const esc = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const money = value => walletBalance(value.toString());
const monthName = new Intl.DateTimeFormat('ru-RU',{year:'numeric',month:'long',timeZone:'UTC'});
const monthShort = new Intl.DateTimeFormat('ru-RU',{month:'short',timeZone:'UTC'});
const dayName = new Intl.DateTimeFormat('ru-RU',{dateStyle:'long',timeZone:'UTC'});
const dateOf = date => new Date(`${date}T00:00:00Z`);
const monthLabel = ym => monthName.format(dateOf(`${ym}-01`));
const dayLabel = day => dayName.format(dateOf(day));
const line = (label,value) => `<div class="sa-row"><dt>${label}</dt><dd>${money(value)}</dd></div>`;

function table(label, rows, type) {
  return `<details class="vz-table sa-report-details"><summary>${label}</summary>
    <div class="sa-report-table" tabindex="0" role="region" aria-label="${label}"><table aria-label="${label}">
    <thead><tr><th scope="col">${type === 'date' ? 'Дата' : 'Месяц'}</th><th scope="col">Доходы</th><th scope="col">Расходы</th><th scope="col">Разница</th></tr></thead>
    <tbody>${rows.map(row => `<tr><th scope="row"><time datetime="${row[type]}">${type === 'date' ? dayLabel(row.date) : monthLabel(row.ym)}</time></th>
      <td>${money(row.income)}</td><td>${money(row.expense)}</td><td>${money(row.net)}</td></tr>`).join('')}</tbody></table></div></details>`;
}

function chart(months) {
  const max = months.reduce((all,month) => [month.income,month.expense].reduce((n,v) => v > n ? v : n,all),0n);
  const bar = (x,value,cls) => {
    if (!value) return '';
    const height = Math.max(1,Number(value * 9600n / max) / 100);
    return `<rect class="vz-bar ${cls}" x="${x}" y="${108-height}" width="13" height="${height}" rx="2"/>`;
  };
  return `<section aria-labelledby="sa-report-series">
    <h2 id="sa-report-series">Доходы и расходы по месяцам</h2>
    <p>До шести месяцев, включая выбранный. Для текущего месяца только по сегодняшнюю дату.</p>
    <div class="vz-legend" aria-hidden="true"><span><i class="inc"></i>Доходы</span><span><i class="exp"></i>Расходы</span></div>
    <svg class="vz" viewBox="0 0 300 130" aria-hidden="true" focusable="false">
    ${[12,44,76,108].map(y => `<line class="vz-grid${y === 108 ? ' zero' : ''}" x1="2" x2="298" y1="${y}" y2="${y}"/>`).join('')}
    ${months.map(({ym,income,expense},i) => {
      const x = (i + .5) * 300 / months.length;
      return `${bar(x-16,income,'inc')}${bar(x+3,expense,'exp')}<text class="vz-x${i === months.length-1 ? ' sel' : ''}" x="${x}" y="124" text-anchor="middle">${monthShort.format(dateOf(`${ym}-01`))}</text>`;
    }).join('')}</svg>
    ${table('Точные суммы по месяцам',months,'ym')}</section>`;
}

export function createReportsScreen({root,rpc,render,today,userId,canShare,canFeature}) {
  let generation = 0, current = null;
  const query = selector => root.querySelector(selector);
  const focus = selector => query(selector)?.focus();
  function header(scope, content = '', notice = '', refresh = true) {
    render(`<section aria-labelledby="sa-report-title">
      <div class="sa-row"><h2 id="sa-report-title" tabindex="-1">Итоги</h2><button type="button" data-act="stats-back">К планам</button></div>
      <p>${scope === 'shared' ? 'Общие' : 'Личные'} операции. Считаем только доходы и расходы, записанные в журнале. Переводы, сверки, корзина и будущие операции не учитываются.</p>
      ${refresh ? '<button type="button" data-act="stats-refresh">Обновить отчёт</button>' : ''}</section>${content}`,notice);
  }
  function categories(report,state) {
    const groups = expenseBreakdown(report.categories,state.catalog,state.scope,state.actor,canShare());
    return groups.length ? `<dl class="sa-balance-preview">${groups.map(group => line(esc(group.label),group.minor)).join('')}</dl>`
      : '<p>Расходов в этом месяце пока нет.</p>';
  }
  function show(state, target = '#sa-report-title') {
    const {scope,ym,asOf,entries} = state;
    const report = summarizeReport(entries,ym,asOf);
    const {total,elapsedDays,average,months,days} = report;
    const previous = reportMonthShift(ym,-1), next = reportMonthShift(ym,1);
    header(scope,`<section aria-labelledby="sa-report-month"><div class="sa-budget-month">
      <button type="button" data-report-shift="-1" aria-label="Предыдущий месяц" ${previous ? '' : 'disabled'}>‹</button>
      <h2 id="sa-report-month" tabindex="-1">${monthLabel(ym)}</h2>
      <button type="button" data-report-shift="1" aria-label="Следующий месяц" ${next && next <= asOf.slice(0,7) ? '' : 'disabled'}>›</button></div>
      <dl class="sa-balance-preview" data-report-totals>${line('Доходы',total.income)}${line('Расходы',total.expense)}${line('Доходы минус расходы',total.net)}</dl>
      <p>${total.count ? 'Это итог операций, не остаток на счетах.' : 'За этот месяц нет записанных операций в отчёте.'}</p>
      ${average === null ? '' : `<dl class="sa-balance-preview">${line('Средние расходы в день',average)}</dl>
      <p>За ${elapsedDays} ${plural(elapsedDays,'календарный день','календарных дня','календарных дней')}${ym === asOf.slice(0,7) ? ', включая сегодня' : ''}.</p>`}
      ${days.length ? table('Точные суммы по дням',days,'date') : ''}</section>
      ${months.some(month => month.count) ? chart(months) : ''}
      <section aria-labelledby="sa-report-categories"><h2 id="sa-report-categories">Куда уходят деньги</h2><div data-report-categories>${categories(report,state)}</div></section>`);
    root.querySelectorAll('[data-report-shift]').forEach(button => button.onclick = () => {
      const shifted = reportMonthShift(state.ym,Number(button.dataset.reportShift));
      if (current !== state || !shifted || shifted > state.asOf.slice(0,7)) return;
      state.ym = shifted;
      show(state,'#sa-report-month');
    });
    focus(target);
  }
  async function open(scope, refresh = false) {
    const request = ++generation, actor = userId(), previous = current;
    current = null;
    if (!actor || !(scope === 'personal' || scope === 'shared' && canShare())) return;
    header(scope,'','Загружаем операции для отчёта…',false);
    const active = () => generation === request && userId() === actor;
    try {
      const entries = readReportEntries(await rpc('entry_list',{}),scope,actor,canShare());
      if (!active()) return;
      if (!entries) throw Error('Не удалось проверить журнал.');
      const asOf = today(), latest = asOf.slice(0,7);
      if (!reportMonthShift(latest,0) || !summarizeReport([],latest,asOf)) throw Error('Проверьте дату устройства.');
      const ym = refresh && previous?.scope === scope && previous.actor === actor && previous.ym <= latest ? previous.ym : latest;
      const state = {scope,actor,asOf,entries,ym,catalog:null};
      current = state;
      show(state);
      if (canFeature('categories') && entries.some(e => e.kind === 'expense' && e.categoryId)) {
        try {
          const catalog = await fetchCategories(rpc,actor);
          if (!active()) return;
          state.catalog = catalog;
          const slot = query('[data-report-categories]');
          if (slot) slot.innerHTML = categories(summarizeReport(entries,state.ym,asOf),state);
        } catch (error) {
          // Отказ справочника не отменяет итоги. Истёкшую сессию обработает общий вход.
          if (error?.status === 401) throw error;
        }
      }
    } catch (error) {
      if (!active()) return;
      current = null;
      header(scope,'<section><p>Не удалось получить подтверждённые операции. Итоги не рассчитаны.</p></section>');
      throw Error('Не удалось открыть отчёт. Нажмите «Обновить отчёт».',{cause:error});
    }
  }
  return {open, reset:() => { current = null; generation++; }};
}
