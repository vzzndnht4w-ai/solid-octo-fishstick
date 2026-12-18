// Два самостоятельных отчёта только по авторизованным записям. Карточки не
// используют отправку, экспорт, внешние изображения и локальное хранилище.
import { analyzeMonth, analyzeYear, readReportEntries, reportMonthShift } from '../lib/secure-reports.js';
import { walletBalance } from './secureWallets.js';
import { ic } from '../icons.js';

const fmt = options => new Intl.DateTimeFormat('ru-RU',{...options,timeZone:'UTC'});
const monthFmt = fmt({month:'long',year:'numeric'}), monthShort = fmt({month:'short'}), dateFmt = fmt({dateStyle:'long'});
const dateOf = iso => new Date(`${iso}T00:00:00Z`);
const monthLabel = ym => monthFmt.format(dateOf(`${ym}-01`));
const money = amount => walletBalance(amount.toString());
const days = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
const fullDays = ['понедельник','вторник','среда','четверг','пятница','суббота','воскресенье'];
const labels = [['Доходы','income'],['Расходы','expense'],['Разница','net']];
const span = entry => entry ? `${dateFmt.format(dateOf(entry.from))} — ${dateFmt.format(dateOf(entry.to))}` : 'Нет периода';
const amount = (entry,key) => entry?.count ? money(entry[key]) : 'Нет записей';
const level = (minor,max) => max ? Number(minor*10000n/max)/100 : 0;
const magnitude = n => n < 0n ? -n : n;
const rate = tenths => tenths === null ? '—' : `${tenths < 0n ? '−' : ''}${(magnitude(tenths)/10n).toLocaleString('ru-RU')}${tenths % 10n ? ',' + magnitude(tenths%10n) : ''}%`;
const scopeName = scope => scope === 'shared' ? 'Общие' : 'Личные';
const row = (label,value) => `<div class="rp-row"><span>${label}</span><b>${value}</b></div>`;
const text = message => `<p class="muted sm">${message}</p>`;
const scoped = (scope,actor,canShare) => Boolean(actor && (scope === 'personal' || scope === 'shared' && canShare));

function reader({rpc,today,userId,canShare}, {loading,failed,ready}) {
  let generation = 0, current = null;
  async function open(scope,keepMonth = false,ownsRoute = () => true) {
    const request = ++generation, actor = userId(), was = current;
    current = null;
    if (!scoped(scope,actor,canShare())) return;
    loading(scope);
    const active = () => ownsRoute() && generation === request && userId() === actor;
    try {
      const payload = await rpc('entry_list',{});
      if (!active()) return;
      const entries = readReportEntries(payload,scope,actor,canShare());
      const asOf = today(), latest = asOf.slice(0,7);
      if (!entries || !analyzeMonth([],latest,asOf)) throw Error('Некорректные данные журнала.');
      const ym = keepMonth && was?.actor === actor && was.ym <= latest ? was.ym : latest;
      const model = {entries,scope,actor,asOf,ym,index:0};
      current = model;
      ready(model);
    } catch (error) {
      if (!active()) return;
      current = null;
      failed(scope);
      throw Error('Не удалось загрузить журнал для отчёта. Нажмите «Обновить отчёт».',{cause:error});
    }
  }
  function shift(state,d,apply) {
    const ym = reportMonthShift(state.ym,d);
    if (state !== current || !ym || ym > state.asOf.slice(0,7)) return;
    state.ym = ym;
    state.index = 0;
    apply(state);
  }
  return {open,shift,isCurrent:state => state === current,reset:() => { current = null; generation++; }};
}

function screenHeader(title,mode,detail,refresh = true) {
  return `<section aria-labelledby="sa-${mode}-title"><div class="sa-row"><h2 id="sa-${mode}-title" tabindex="-1">${title}</h2>
    <button type="button" data-act="${mode}-back">К планам</button></div><p>${detail}</p>
    ${refresh ? `<button type="button" data-act="${mode}-refresh">Обновить отчёт</button>` : ''}</section>`;
}

function monthControls(state, style = 'regular') {
  const prev = reportMonthShift(state.ym,-1), next = reportMonthShift(state.ym,1);
  const button = (direction,name,enabled,icon) => `<button type="button" aria-label="${name}" data-view-month="${direction}" ${enabled ? '' : 'disabled'}>${ic(icon)}</button>`;
  const previous = button(-1,'Предыдущий месяц',prev,'left'), forward = button(1,'Следующий месяц',next && next <= state.asOf.slice(0,7),'right');
  return style === 'story' ? `<div class="pw-msw">${previous}${forward}</div>` :
    `<div class="sa-budget-month">${previous}<h3 id="sa-insights-month" tabindex="-1">${monthLabel(state.ym)}</h3>${forward}</div>`;
}

function comparison(label, current, previous, change, key) {
  return `<div role="table" aria-label="${label}" data-analysis-comparison="${key}"><div role="row" class="rp-compare muted">
    <span role="columnheader">Показатель</span><span role="columnheader">${span(current)}</span><span role="columnheader">${span(previous)}</span></div>
    ${labels.map(([label,prop]) => `<div role="row" class="rp-compare"><span role="rowheader">${label}</span>
      <b role="cell">${amount(current,prop)}</b><span role="cell">${amount(previous,prop)}</span></div>`).join('')}</div>
    ${change === null ? text('Изменение не считаем: недостаточно записей для сравнения.') : row('Изменение расходов',change > 0n ? `+${money(change)}` : money(change))}`;
}

function weekdayRows(values) {
  const max = values.reduce((n,value) => value > n ? value : n,0n);
  if (!max) return text('За выбранный месяц нет записанных расходов.');
  return values.map((value,i) => `<div class="rp-bar"><span title="${fullDays[i]}">${days[i]}</span>
    <span class="rp-track" aria-hidden="true"><i style="width:${level(value,max)}%"></i></span><b>${value ? money(value) : 'Нет записей'}</b></div>`).join('');
}

function annual(result) {
  const {current,previous,change} = result;
  const coverage = period => period ? `${period.observed} из ${period.months.length} мес.` : 'нет периода';
  const maximum = current.months.reduce((n,m) => magnitude(m.net) > n ? magnitude(m.net) : n,0n);
  return `<section class="card" aria-labelledby="sa-insights-year"><h2 id="sa-insights-year" tabindex="-1">С начала года</h2>
    <p>До выбранной даты, в сравнении с тем же периодом прошлого года.</p>
    ${text(`Месяцы с записями: ${current.total.from.slice(0,4)}: ${coverage(current)}${previous ? `; ${previous.total.from.slice(0,4)}: ${coverage(previous)}` : ''}. Пропущенные месяцы не означают, что трат не было.`)}
    ${comparison('Сравнение с начала года',current.total,previous?.total,change,'year')}
    <h3>Разница доходов и расходов по месяцам</h3>
    ${current.months.map(m => {
      const percent = level(magnitude(m.net),maximum)/2;
      return `<div class="rp-bar" data-analysis-year-month="${m.ym}"><span>${monthShort.format(dateOf(`${m.ym}-01`))}</span>
        <span class="rp-track" aria-hidden="true"><i class="${m.net < 0n ? 'minus' : ''}" style="left:${m.net < 0n ? 50-percent : 50}%;width:${percent}%"></i></span>
        <b>${amount(m,'net')}</b></div>`;
    }).join('')}</section>`;
}

export function createAnalysisScreen(deps) {
  const {root,render} = deps, title = 'Анализ расходов', mode = 'insights';
  const focus = selector => root.querySelector(selector)?.focus();
  function header(scope, detail,content = '',refresh = true,notice = '') {
    render(screenHeader(title,mode,`${scopeName(scope)} операции. ${detail}`,refresh) + content,notice);
  }
  function show(state, target = '#sa-insights-title') {
    const month = analyzeMonth(state.entries,state.ym,state.asOf);
    const year = analyzeYear(state.entries,month.month.to);
    header(state.scope,'Расчёты только по записанным доходам и расходам. Будущие операции, корзина, переводы и сверки исключены.',
      `<div class="rp sa-insight-view"><section class="card" aria-labelledby="sa-insights-month">${monthControls(state)}
      <button type="button" class="linkbtn" data-insight-year>К отчёту с начала года</button>
      <p>${span(month.month)}</p><dl class="sa-balance-preview">${labels.map(([label,key]) =>
        `<div class="sa-row"><dt>${label}</dt><dd>${amount(month.month,key)}</dd></div>`).join('')}</dl>
      <div class="muted sm">Разница в процентах от дохода</div><div class="rp-big">${rate(month.rateTenths)}</div>${text(month.rateTenths === null ? 'Чтобы рассчитать долю разницы, нужен записанный доход.' : 'Разница доходов и расходов в процентах от дохода. Это не сумма накоплений.')}
      <h3>Сравнение с предыдущим месяцем</h3>
      ${month.matchedDays ? text(`Сравниваем первые ${month.matchedDays} дн. каждого месяца.`) : ''}
      ${comparison('Сравнение месяцев',month.compared,month.previous,month.change,'month')}</section>
      <section class="card" aria-labelledby="sa-insights-week"><h2 id="sa-insights-week">Расходы по дням недели</h2>${weekdayRows(month.weekdays)}</section>
      ${annual(year)}</div>`);
    root.querySelectorAll('[data-view-month]').forEach(button => button.onclick = () =>
      model.shift(state,Number(button.dataset.viewMonth),next => show(next,'#sa-insights-month')));
    root.querySelector('[data-insight-year]').onclick = () => focus('#sa-insights-year');
    focus(target);
  }
  const model = reader(deps,{
    loading:scope => {
      header(scope,'Загружаем журнал…','',false,'Загружаем операции для анализа…');
      focus('#sa-insights-title');
    },
    failed:scope => header(scope,'Журнал недоступен. Суммы не рассчитаны.'),
    ready:show,
  });
  return model;
}

function storySlides(stats) {
  const slides = [{theme:'night',icon:'sparkle',kind:'intro',header:'Итоги месяца в карточках'}];
  if (!stats.month.count) return slides;
  slides.push({theme:'blue',icon:'chart',header:'Ваш месяц в цифрах',html:`<ul class="pw-rows">${labels.map(([label,key]) =>
    `<li><span>${label}</span><span class="pw-rowbig">${money(stats.month[key])}</span></li>`).join('')}</ul>`});
  if (stats.change !== null) slides.push({theme:'rose',icon:'chart',header:'В сравнении с прошлым месяцем',
    html:`<p class="pw-sub">Расходы по журналу ${stats.change === 0n ? 'не изменились' : `${stats.change > 0n ? 'выросли' : 'снизились'} на ${money(magnitude(stats.change))}`}.</p>
    <p class="pw-hint">${stats.matchedDays ? `Первые ${stats.matchedDays} дн. каждого месяца.` : 'Два завершённых месяца.'}</p>`});
  const max = stats.weekdays.reduce((n,value) => value > n ? value : n,0n);
  if (max) slides.push({theme:'violet',icon:'calendar',header:'Расходы по дням недели',
    html:`<div class="pw-bars7" role="img" aria-label="${stats.weekdays.map((value,i) => `${fullDays[i]}: ${value ? money(value) : 'нет записей'}`).join('; ')}">
      ${stats.weekdays.map((value,i) => `<div class="${value === max ? 'hi' : ''}"><i style="height:${level(value,max)}%"></i><span>${days[i]}</span></div>`).join('')}</div>
      <p class="pw-hint">Только записанные расходы. Карточки видны здесь, ничего не отправляется.</p>`});
  return slides;
}

export function createMonthlyCardsScreen(deps) {
  const {root,render,canShare} = deps, title = 'Итоги месяца в карточках', mode = 'wrapped';
  function header(scope, detail,refresh = true,notice = '') {
    render(screenHeader(title,mode,`${scopeName(scope)} операции. ${detail}`,refresh),notice);
  }
  function show(state) {
    const stats = analyzeMonth(state.entries,state.ym,state.asOf), slides = storySlides(stats);
    const current = slides[state.index], total = slides.length, shown = state.index + 1;
    const scope = option => `<button type="button" data-act="wrapped-${option}" aria-pressed="${state.scope === option}" ${option === 'shared' && !canShare() ? 'disabled' : ''}>${scopeName(option)}</button>`;
    const cutoff = state.ym === state.asOf.slice(0,7) ? `По ${dateFmt.format(dateOf(state.asOf))} включительно.` : 'По записям за месяц.';
    const intro = `<p class="pw-sub pw-month-big">${monthLabel(state.ym)}</p>
      <p class="pw-sub">${stats.month.count ? `${cutoff} Ничего не отправляется.` : 'За этот месяц нет записей. Это не значит, что расходов не было.'}</p>
      <div class="sa-story-scope" role="group" aria-label="Область учёта">${scope('personal')}${scope('shared')}</div>${monthControls(state,'story')}`;
    render(`<div class="pw pw-secure" role="region" aria-roledescription="карусель" aria-label="${title}">
      <div class="pw-prog" role="progressbar" aria-label="Карточка ${shown} из ${total}" aria-valuemin="1" aria-valuemax="${total}" aria-valuenow="${shown}">${slides.map((_,i) => `<i class="${i <= state.index ? 'done' : ''}"></i>`).join('')}</div>
      <div class="pw-top"><span class="pw-pill">${scopeName(state.scope)} · ${monthLabel(state.ym)}</span><button type="button" class="pw-x" aria-label="Закрыть итоги" data-act="wrapped-back">${ic('x')}</button></div>
      <div class="pw-stage"><div class="pw-card on pw-t-${current.theme}"><span class="pw-ic" aria-hidden="true">${ic(current.icon)}</span>
        <h2 class="pw-text" id="sa-story-slide" tabindex="-1">${current.header}</h2>${current.kind === 'intro' ? intro : current.html}
        <span class="pw-deco" aria-hidden="true">${ic(current.icon)}</span></div></div>
      ${total > 1 ? `<div class="sa-story-nav"><button type="button" data-story-prev ${state.index ? '' : 'disabled'}>${ic('left')} Назад</button>
        <button type="button" data-story-next ${shown < total ? '' : 'disabled'}>Дальше ${ic('right')}</button></div>` : ''}</div>`,'',true);
    const deck = root.querySelector('.pw-secure');
    const go = delta => {
      const index = state.index + delta;
      if (!model.isCurrent(state) || index < 0 || index >= total) return;
      state.index = index;
      show(state);
    };
    deck.querySelectorAll('[data-view-month]').forEach(button => button.onclick = () => model.shift(state,Number(button.dataset.viewMonth),show));
    const prev = deck.querySelector('[data-story-prev]'), next = deck.querySelector('[data-story-next]');
    if (prev) prev.onclick = () => go(-1);
    if (next) next.onclick = () => go(1);
    deck.onkeydown = event => {
      if (event.key === 'Escape') { event.preventDefault(); deck.querySelector('[data-act=wrapped-back]').click(); }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); go(event.key === 'ArrowLeft' ? -1 : 1); }
    };
    let start = null;
    const stage = deck.querySelector('.pw-stage');
    stage.onpointerdown = event => {
      if (!event.target.closest('button')) start = {id:event.pointerId,x:event.clientX,y:event.clientY};
    };
    stage.onpointercancel = () => { start = null; };
    stage.onpointerup = event => {
      const down = start;
      start = null;
      if (down?.id !== event.pointerId) return;
      const dx = event.clientX-down.x, dy = event.clientY-down.y;
      if (Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
    };
    deck.querySelector('#sa-story-slide').focus();
  }
  const model = reader(deps,{
    loading:scope => {
      header(scope,'Загружаем журнал…',false,'Загружаем операции для карточек…');
      root.querySelector('#sa-wrapped-title')?.focus();
    },
    failed:scope => header(scope,'Журнал недоступен. Карточки не рассчитаны.'),
    ready:show,
  });
  return model;
}
