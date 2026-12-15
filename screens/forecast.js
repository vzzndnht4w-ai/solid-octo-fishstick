import { subHeader, esc, money as fm, monthLabel, $, $$ } from '../core.js';
import { parseMoney } from '../ledger.js';
import { shortDate, plural } from '../lib/tools.js';
import { forecast, purchase, goalEstimate } from '../lib/forecast.js';
import { kopToInput } from '../planui.js';

const period = f => (f.salaryMode ? 'До зарплаты ' + shortDate(f.until) : 'До конца месяца') + ' · ' + f.days + ' ' + plural(f.days, 'день', 'дня', 'дней');
const limit = f => f.free < 0 ? 'Не хватает ' + fm(-f.free) : fm(f.daily) + ' в день';
const row = (title, value) => `<div class="fc-row"><span>${title}</span><b>${value}</b></div>`;

export function forecastWidget(s, a) {
  if (!s.txs.length && !s.recurring.length) return '';
  const f = forecast(s, a.today());
  return `<button class="fc-widget" data-plan-go="forecast">
    <span><small>${period(f)}</small><b class="${f.free < 0 ? 'neg' : ''}">${limit(f)}</b></span>
    <span class="fc-action">Прогноз</span></button>`;
}

function goals(s, today) {
  const list = s.goals.map(g => {
    const status = goalEstimate(g, s.txs, today);
    if (status.done) return '';
    const caption = status.eta ? 'Ориентир · ' + monthLabel(status.eta) : 'Нет устойчивого темпа взносов';
    const note = status.overdue ? 'Срок прошёл' : status.need ? 'Для выполнения в срок · ' + fm(status.need) + ' в месяц' : '';
    return `<div class="fc-goal">${row(esc(g.name), 'Ещё ' + fm(status.left))}<p>${caption}</p>${note ? `<p>${note}</p>` : ''}</div>`;
  }).join('');
  return list ? `<section class="card"><h2>Когда достигнем целей</h2>${list}<p>По среднему приросту за три полных месяца с учётом возвратов и месяцев без взносов.</p><button class="ghost" data-fc-go="goals">Открыть цели</button></section>` : '';
}

export default {
  render(s, a) {
    const today = a.today(), f = forecast(s, today);
    const warning = f.monthEnd < f.reserve ? `<p class="neg">К концу месяца до резерва не хватит ${fm(f.reserve - f.monthEnd)}</p>` : '';
    return `${subHeader('Прогноз')}<div class="stack fc">
      <section class="card"><p>${period(f)}</p>
      <div class="fc-big ${f.free < 0 ? 'neg' : ''}">${limit(f)}</div>
      ${row('Свободно сегодня',fm(f.wallet))}
      ${row('Предстоящие списания',fm(f.out))}
      ${row('Дополнительный резерв',fm(f.reserve))}
      ${row('Можно потратить',fm(Math.max(0, f.free)))}
      <p>Только общий кошелёк. Деньги в целях уже исключены. Делим остаток с сегодняшнего дня до даты зарплаты, без будущих поступлений.</p>
      <button class="ghost" data-fc-go="calendar">Календарь платежей</button></section>
      <section class="card"><h2>Проверить покупку</h2>
      <label class="l" for="fc-cost">Цена, ${esc(s.settings.currency)}</label>
      <input id="fc-cost" inputmode="decimal" placeholder="0">
      <output for="fc-cost" id="fc-result" aria-live="polite">Покупка не попадёт в ленту</output></section>
      <section class="card"><h2>Остаток к концу месяца</h2>
      <div class="fc-big">${fm(f.monthEnd)}</div>
      <p>После всех запланированных операций, включая поступления. Без повседневных трат, которые вы ещё не записали.</p>${warning}</section>
      <section class="card"><h2>Финансовая подушка</h2>
      ${f.monthly ? `${row('Средние траты в месяц',fm(f.monthly))}${row('Запас на три месяца',fm(3*f.monthly))}
        ${row('Свободных денег хватит', (Math.floor(Math.max(f.wallet,0) / f.monthly * 10) / 10).toLocaleString('ru-RU') + ' мес.')}
        <p>Расходы общего кошелька за три предыдущих месяца. Месяцев с расходами в расчёте — ${f.months}.</p>` : '<p>Для оценки нужны расходы из общего кошелька хотя бы в одном из трёх предыдущих месяцев.</p>'}</section>
      ${goals(s,today)}
      <form class="card" id="fc-plan"><h2>Настройки пары</h2>
      <label class="l" for="fc-day">День зарплаты, от 1 до 31</label>
      <input id="fc-day" inputmode="numeric" placeholder="Автоматически" value="${f.payday || ''}">
      <p>Оставьте пустым для расчёта до ближайшей зарплаты в общем кошельке или до конца месяца. В коротком месяце используем последний день.</p>
      <label class="l" for="fc-reserve">Дополнительный резерв, ${esc(s.settings.currency)}</label>
      <input id="fc-reserve" inputmode="decimal" placeholder="0" value="${kopToInput(f.reserve)}">
      <p>Учитывается только в прогнозе. Не включайте сюда деньги, уже выделенные на цели.</p>
      <div class="error" role="alert"></div><button class="primary">Сохранить настройки</button></form></div>`;
  },
  bind(root,s,a) {
    $$('[data-fc-go]',root).forEach(b => b.onclick = () => a.go(b.dataset.fcGo));
    const f = forecast(s, a.today());
    $('#fc-cost', root).oninput = e => {
      const input = e.target.value.trim(), price = parseMoney(input);
      const result = $('#fc-result',root), sim = purchase(f,price || 0);
      result.classList.toggle('neg', !!price && sim.free < 0);
      result.textContent = !input ? 'Покупка не попадёт в ленту' : !price ? 'Введите цену больше нуля'
        : sim.free < 0 ? 'С учётом резерва не хватает ' + fm(-sim.free)
        : 'Останется ' + fm(sim.free) + ' · ' + limit(sim);
    };
    $('#fc-plan',root).onsubmit = e => {
      e.preventDefault();
      const raw = $('#fc-day',root).value.trim(), cash = $('#fc-reserve',root).value.trim();
      const reserve = !cash || /^0+([.,]0+)?$/.test(cash) ? 0 : parseMoney(cash);
      const error = $('#fc-plan .error',root);
      if (raw && (!/^\d{1,2}$/.test(raw) || +raw < 1 || +raw > 31)) { error.textContent = 'Укажите число от 1 до 31'; return; }
      if (reserve === null) { error.textContent = 'Введите сумму резерва от нуля'; return; }
      try {
        a.store.atomic(st => {
          st.plans = [...(st.plans || []).filter(p => p.id !== 'household'), { id:'household', payday:+raw, reserve }];
        });
        window.scrollTo(0,0);
        a.toast('Прогноз обновлён');
      } catch (err) { error.textContent = err.message; }
    };
  },
};
