import { $, $$, esc, money as fm, MONTHS, monthLabel, monthSwitch, shiftMonth, subHeader } from '../core.js';
import { report } from '../lib/report.js';
import { shortDate } from '../lib/tools.js';

const dayNames = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
const signed = amount => (amount > 0 ? '+' : '') + fm(amount);
const rate = n => n == null ? '—' : n.toLocaleString('ru-RU') + '%';
const row = (label, amount) => `<div class="rp-row"><span>${label}</span><b>${amount}</b></div>`;
const note = text => `<p class="muted sm">${text}</p>`;
const summary = m => row('Доходы',fm(m.income)) + row('Расходы',fm(m.expense)) +
  row('Разница',signed(m.net)) + row('Норма сбережений',rate(m.rate));

function annual(r, year, today) {
  if (!r.months.length) return note('За выбранный год ещё нет данных.');
  const high = Math.max(0,...r.months.map(m=>m.capital));
  const low = Math.min(0,...r.months.map(m=>m.capital));
  const unit = 100 / (high - low || 1);
  const bars = r.months.map((m,i) => {
    const left = (Math.min(0,m.capital) - low) * unit;
    return `<div class="rp-bar"><span>${MONTHS[i].slice(0,3)}</span>
      <span class="rp-track"><i style="left:${left}%;width:${Math.abs(m.capital)*unit}%" class="${m.capital<0?'minus':''}"></i></span>
      <b>${fm(m.capital)}</b></div>`;
  }).join('');
  return `<h2>Годовой отчёт · ${year}</h2><section class="card">
    ${today.startsWith(year) ? note('С 1 января по ' + shortDate(today)) : ''}
    ${summary(r.year)}
    <details><summary>Итоги по месяцам</summary>
      ${r.months.map((m,i)=>`<details><summary>${MONTHS[i]} · ${signed(m.net)}</summary>${summary(m)}</details>`).join('')}
    </details></section>
    <h2>Капитал пары</h2><section class="card">
    ${note('Кошельки и доступные вам накопления на конец каждого месяца. Для текущего месяца показан остаток сегодня.')}
    ${bars}
    ${note('Резервы уже входят в общий кошелёк. История накоплений зависит от сохранённых сверок.')}
    </section>`;
}

function classification(r,s) {
  const fields = r.categories.map(([category,amount],i) => {
    const value = s.settings.reportClasses?.[s.viewer]?.[category];
    return `<label class="rp-field"><span>${esc(category)} · ${fm(amount)}</span>
      <select data-rp-category="${esc(category)}" data-fk="rp-${i}">
        <option value="">Не выбрано</option>
        <option value="required" ${value==='required'?'selected':''}>Обязательные</option>
        <option value="other" ${value==='other'?'selected':''}>Необязательные</option>
      </select></label>`;
  }).join('');
  return `<h2>Структура расходов</h2><section class="card">
    ${row('Обязательные',fm(r.required))}${row('Необязательные',fm(r.other))}${row('Без разбивки',fm(r.unclassified))}
    ${fields ? `<details id="rp-classes"><summary>Распределить категории</summary>
    ${note('Выбор применяется ко всем месяцам только для вашего профиля на этом устройстве.')}${fields}</details>` : ''}
    </section>`;
}

export default {
  render(s,a) {
    const ym = a.month, today = a.today(), year = ym.slice(0,4);
    const r = report(s,ym,today), current = r.current;
    const comparison = [['Доходы','income'],['Расходы','expense'],['Разница','net']].map(([label,key]) =>
      `<div class="rp-compare"><span>${label}</span><b>${fm(current[key])}</b><span>${fm(r.previous[key])}</span></div>`).join('');
    const maxDay = Math.max(...r.weekdays,1);
    const month = ym > today.slice(0,7) ? note('Месяц ещё не начался.') : `
      <section class="card">
        <div class="muted sm">Норма сбережений пары</div>
        <div class="rp-big">${rate(current.rate)}</div>
        ${note(current.rate == null ? 'Для расчёта нужен доход.' : 'Разница доходов и расходов в процентах от дохода. Переводы и сверки исключены.')}
        <div class="rp-compare muted sm"><span></span><span>${monthLabel(ym)}</span><span>${monthLabel(shiftMonth(ym,-1))}</span></div>
        ${comparison}
        ${row('Изменение расходов',signed(current.expense - r.previous.expense))}
        ${ym === today.slice(0,7) ? note('Сравниваем текущий месяц по ' + shortDate(today) + ' с полным прошлым месяцем.') : ''}
      </section>
      ${classification(r,s)}
      ${note('Скрытые покупки партнёра входят в общую сумму без разбивки. Ниже только открытые вам расходы.')}
      <h2>Крупные покупки</h2><section class="card">
      ${r.top.map(t=>`<button class="rp-purchase" data-rp-id="${esc(t.id)}">${row(esc(t.category || 'Покупка') + ' · ' + shortDate(t.date),fm(t.amount))}</button>`).join('') || note('Нет покупок за этот месяц.')}</section>
      <h2>Частые мелкие расходы</h2><section class="card">
      ${note('Траты до ' + fm(50000) + ' включительно в одной категории минимум в три разных дня.')}
      ${r.small.map(g=>row(esc(g.category) + ' · ×' + g.count,fm(g.total))).join('') || note('Таких покупок нет.')}</section>
      <h2>Расходы по дням недели</h2><section class="card">
      ${r.weekdays.map((amount,i)=>`<div class="rp-bar"><span>${dayNames[i]}</span><span class="rp-track"><i style="width:${amount/maxDay*100}%"></i></span><b>${fm(amount)}</b></div>`).join('')}
      </section>`;
    return `${subHeader('Анализ расходов')}${monthSwitch(ym)}
      <div class="rp"><a href="#rp-year" class="linkbtn">Перейти к отчёту за ${year} год</a>
      ${month}<div id="rp-year" tabindex="-1">${annual(r,year,today)}</div></div>`;
  },
  bind(root,s,a) {
    $('.rp a',root).onclick = e => { e.preventDefault(); $('#rp-year',root).focus(); $('#rp-year',root).scrollIntoView(); };
    $$('[data-rp-id]',root).forEach(b=>b.onclick=()=>a.openTx(b.dataset.rpId));
    $$('[data-rp-category]',root).forEach(el => el.onchange=()=>{
      const key = el.dataset.rpCategory;
      try {
        a.store.atomic(st=>{
          const prev = st.settings.reportClasses || {};
          st.settings.reportClasses = { ...prev, [s.viewer]:{...prev[s.viewer], [key]:el.value} };
        });
      } catch {
        el.value = s.settings.reportClasses?.[s.viewer]?.[key] || '';
        a.toast('Не удалось сохранить выбор');
        return;
      }
      const details = $('#rp-classes',root);
      if (details) {
        details.open = true;
        $('[data-fk="'+el.dataset.fk+'"]',details)?.focus({ preventScroll:true });
      }
    });
  },
};
