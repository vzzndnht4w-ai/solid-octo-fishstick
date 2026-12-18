// Отдельный расчёт. Суммы формы не записываются ни в журнал, ни в хранилище браузера.
import { forecastExpenses, forecastScenario, scenarioMinor } from '../lib/secure-forecast.js';
import { walletBalance } from './secureWallets.js';
import { plural } from '../lib/tools.js';

const esc = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const money = value => walletBalance(value.toString());
const dates = new Intl.DateTimeFormat('ru-RU',{dateStyle:'long',timeZone:'UTC'});
const time = date => `<time datetime="${date}">${dates.format(new Date(`${date}T00:00:00Z`))}</time>`;
const row = (label,value) => `<div class="sa-row"><dt>${label}</dt><dd>${value}</dd></div>`;
const detailLimit = 12;

function summary(result, values, today) {
  const {until,days,upcoming,journalOutgoing,remaining,daily} = result;
  const details = upcoming.slice(0,detailLimit).map(entry => `<article class="sa-row"><span>${esc(entry.title)}<small>${time(entry.date)}</small></span><b>${money(entry.minor)}</b></article>`).join('');
  return `<section aria-labelledby="sa-forecast-result"><h2 id="sa-forecast-result" tabindex="-1">Расчёт сценария</h2>
    <p>С ${time(today)} до ${time(until)}, не включая эту дату · ${days} ${plural(days,'день','дня','дней')}.</p>
    <dl class="sa-balance-preview">
    ${row('Сумма на сегодня',money(values.available))}
    ${row('Будущие расходы из журнала',money(journalOutgoing))}
    ${row('Другие списания',money(values.otherOutgoing))}
    ${row('Дополнительный резерв',money(values.reserve))}
    ${values.purchase ? row('Пробная покупка',money(values.purchase)) : ''}
    ${row(remaining < 0n ? 'Не хватает по сценарию' : 'Остаток по сценарию',money(remaining < 0n ? -remaining : remaining))}
    ${remaining >= 0n ? row('Ориентир на день',money(daily)) : ''}</dl>
    <p>Это оценка по введённым суммам, не подтверждение доступного остатка. Будущие доходы не включены.</p>
    ${details ? `<details><summary>Будущие расходы из журнала: ${upcoming.length}</summary>${details}
      ${upcoming.length > detailLimit ? `<p>Показаны первые ${detailLimit} расходов. Остальные суммы уже учтены в расчёте.</p>` : ''}</details>`
      : '<p>В журнале нет будущих расходов за выбранный период.</p>'}</section>`;
}

export function createForecastScreen({root,rpc,today,userId,canShare,render}) {
  const query = selector => root.querySelector(selector);
  let generation = 0;
  function frame(scope,content = '',notice = '',refresh = true) {
    render(`<section aria-labelledby="sa-forecast-title">
      <div class="sa-row"><h2 id="sa-forecast-title" tabindex="-1">Прогноз до зарплаты</h2>
      <button type="button" data-act="forecast-back">К планам</button></div>
      ${refresh ? '<button type="button" data-act="forecast-refresh">Обновить журнал</button>' : ''}
      <p>${scope === 'shared' ? 'Общий' : 'Личный'} расчёт. Сумма на сегодня и настройки сценария не сохраняются.</p>
      ${content}</section><div data-forecast-result hidden></div>`,notice);
    query('#sa-forecast-title')?.focus();
  }

  function form(scope,expenses,asOf) {
    frame(scope,`<p>Введите сумму с учётом уже совершённых операций, без денег, отложенных на цели. Остатки со счетов не подставляются.</p>
      <form data-forecast-form autocomplete="off">
      <label>День зарплаты, от 1 до 31<input name="payday" inputmode="numeric" maxlength="2" aria-describedby="forecast-payday-hint"></label>
      <p id="forecast-payday-hint">Пустое поле — до конца месяца. В коротком месяце день зарплаты сдвигается на последний день.</p>
      <label>Сумма на сегодня, ₽<input name="available" inputmode="decimal" maxlength="44" required></label>
      <details><summary>Резерв, другие списания и покупка</summary>
      <label>Дополнительный резерв, ₽<input name="reserve" inputmode="decimal" maxlength="44" aria-describedby="forecast-reserve-hint"></label>
      <p id="forecast-reserve-hint">Не включайте деньги, которые уже вычли из суммы на сегодня.</p>
      <label>Другие списания, ₽<input name="other" inputmode="decimal" maxlength="44" aria-describedby="forecast-other-hint"></label>
      <p id="forecast-other-hint">До конца выбранного периода. Укажите только то, чего нет в журнале. События календаря не подставляются автоматически.</p>
      <label>Цена пробной покупки, ₽<input name="purchase" inputmode="decimal" maxlength="44"></label>
      <p>Пробная покупка не меняет журнал или остаток на счетах.</p></details>
      <p data-forecast-error role="alert" tabindex="-1"></p>
      <button data-main>Рассчитать сценарий</button></form>`);
    const input = query('[data-forecast-form]'), result = query('[data-forecast-result]'), error = query('[data-forecast-error]');
    const clear = () => { error.textContent = ''; result.hidden = true; result.replaceChildren(); };
    function fail(message) { error.textContent = message; error.focus(); }
    input.addEventListener('input',clear);
    input.addEventListener('submit', event => {
      event.preventDefault();
      event.stopPropagation();
      clear();
      if (today() !== asOf) return fail('Дата изменилась. Обновите журнал, чтобы рассчитать новый период.');
      const fields = new FormData(input), day = fields.get('payday').trim();
      const payday = day ? Number(day) : null;
      if (day && (!/^\d{1,2}$/.test(day) || payday < 1 || payday > 31)) return fail('Укажите день зарплаты от 1 до 31 или оставьте поле пустым.');
      const available = scenarioMinor(fields.get('available'));
      if (available === null) return fail('Укажите сумму на сегодня с точностью до копеек.');
      const optional = key => fields.get(key).trim() ? scenarioMinor(fields.get(key)) : 0n;
      const values = {available,reserve:optional('reserve'),otherOutgoing:optional('other'),purchase:optional('purchase')};
      if ([values.reserve,values.otherOutgoing,values.purchase].some(value => value === null || value < 0n))
        return fail('Резерв, списания и цена покупки должны быть неотрицательными суммами с точностью до копеек.');
      const outcome = forecastScenario({...values,expenses,today:asOf,payday});
      if (!outcome) return fail('Не удалось рассчитать период. Проверьте дату устройства.');
      result.innerHTML = summary(outcome,values,asOf);
      result.hidden = false;
      result.querySelector('#sa-forecast-result').focus();
    });
  }

  async function open(scope) {
    const request = ++generation, actor = userId();
    if (!actor || !(scope === 'personal' || scope === 'shared' && canShare())) {
      frame(scope,scope === 'shared' ? '<p>Сначала создайте пару во вкладке «Общие».</p>' : '', '', false);
      return;
    }
    frame(scope,'','Загружаем журнал для прогноза…',false);
    const current = () => generation === request && userId() === actor;
    try {
      const list = await rpc('entry_list',{});
      if (!current()) return;
      const expenses = forecastExpenses(list,scope,actor,canShare());
      if (!expenses) throw Error('Ответ журнала не содержит надёжных данных.');
      form(scope,expenses,today());
    } catch (error) {
      if (!current()) return;
      frame(scope,'<p>Без обновлённого журнала расчёт недоступен.</p>');
      throw Error('Не удалось загрузить операции для прогноза. Нажмите «Обновить журнал».',{cause:error});
    }
  }
  return {open,reset:() => { generation++; }};
}
