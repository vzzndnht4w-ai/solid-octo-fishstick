import { $, $$, subHeader, money as fm, nameOf, esc } from '../core.js';
import { balancesByMethod, balances, debt, other, WALLETS } from '../ledger.js';
import { listTrash, parseTarget, prepare, submit, approve, restoreTrash } from '../lib/manage.js';

let preview, approvalId, restoringId, message;
const labels = {
  adjust:'Сверка остатка', debt:'Простить взаимный долг', all:'Удалить все операции',
  period:'Удалить за период', reset:'Начать заново', selected:'Удалить выбранное', single:'Удалённая операция',
};
const modes = {card:'Карта', cash:'Наличные'};
const dateText = value => value.split('-').reverse().join('.');
const money = v => esc(fm(v));
const debtText = v => v === 0 ? 'Долгов нет' :
  esc(nameOf(v > 0 ? 'dinara' : 'max')) + ' → ' + esc(nameOf(v > 0 ? 'max' : 'dinara')) + ' · ' + money(Math.abs(v));
const title = spec => spec.kind === 'period'
  ? dateText(String(spec.from)) + ' — ' + dateText(String(spec.to)) : labels[spec.kind];

function clear() {
  preview = approvalId = restoringId = message = null;
}

let selection;
export function setSelection(ids) {
  selection = [...ids];
}

function summary(s, plan) {
  const before = balances(s.txs), after = balances(plan.after);
  const oldDebt = debt(s.txs), newDebt = debt(plan.after);
  const {kind, wallet, method, target} = plan.spec;
  const rows = Object.keys(before).map(w => before[w] !== after[w] ?
    `<div class="manage-delta"><span>${esc(WALLETS[w])}</span><b>${money(before[w])} → ${money(after[w])}</b></div>` : '').join('');
  return `<h2>${esc(title(plan.spec))}</h2>
    ${kind === 'adjust' ? `<p>${esc(WALLETS[wallet])} · ${modes[method]}<br>${money(target - plan.entries[0].amount)} → <b>${money(target)}</b></p>
      <p class="muted sm">Корректировка попадёт в ленту. Доходы и расходы не изменятся.</p>` : ''}
    ${kind === 'debt' ? '<p>Долг станет нулевым. Остатки кошельков не изменятся.</p>' : ''}
    ${plan.entries.length ? '' : `<p>Операций к удалению — <b>${plan.removed.length}</b></p>`}
    ${kind === 'reset' ? '<p class="neg">Также будут удалены счета, накопления, цели, лимиты, планы, регулярные платежи, шаблоны, челленджи, заметки и запросы. Профили, настройки и свои категории останутся.</p>' : ''}
    ${rows}
    ${oldDebt !== newDebt ? `<div class="manage-delta"><span>Взаиморасчёты</span><b>${debtText(oldDebt)}<br>${debtText(newDebt)}</b></div>` : ''}
    ${plan.entries.length ? '' : '<p class="muted sm">Копия удалённых данных останется в корзине на 30 дней на устройстве, где подтвердят удаление. Изменения передаются при синхронизации.</p>'}`;
}

function confirmation(s) {
  const req = s.requests.find(r => r.id === approvalId);
  return `<section class="card">${summary(s, preview)}
    ${preview.pair ? `<p>${approvalId ? 'Запрос от ' + esc(nameOf(req?.author || other(s.viewer))) + '. Ваше подтверждение применит изменения.' :
    'Второй профиль должен подтвердить действие в этом разделе. До этого данные не изменятся.'}</p>` : ''}
    <button class="primary" data-commit>${approvalId ? 'Подтвердить запрос' : preview.pair ? 'Отправить на подтверждение' : preview.removed.length ? 'Переместить в корзину' : 'Установить остаток'}</button>
    <button class="ghost" data-cancel>Отмена</button></section>`;
}

function requests(s) {
  return s.requests.filter(r => r.kind === 'manage' && r.spec && Object.hasOwn(labels, r.spec.kind)).map(r => {
    const mine = r.author === s.viewer;
    return `<section class="card"><small class="muted">${mine ? 'Ожидает подтверждения · ' + esc(nameOf(other(s.viewer))) : 'Запрос от ' + esc(nameOf(r.author))}</small>
      <h2>${esc(title(r.spec))}</h2>
      ${mine ? '' : `<button class="primary" data-review="${esc(r.id)}">Проверить изменения</button>`}
      <button class="ghost" data-dismiss="${esc(r.id)}">${mine ? 'Отозвать' : 'Отклонить'}</button></section>`;
  }).join('');
}

function detail(bin) {
  if (bin.txs.length !== 1) return 'операций ' + bin.txs.length;
  const t = bin.txs[0];
  return dateText(String(t.date)) + ' · ' + fm(Math.abs(t.amount));
}

function trash(s) {
  const items = listTrash(s);
  return `<section class="card"><h2>Корзина · ${items.length}</h2>
    <p class="sm muted">Только на этом устройстве. Восстановление доступно 30 дней.</p>
    ${items.map(bin => `<button class="manage-bin" data-bin="${esc(bin.id)}">
      <span>${esc(labels[bin.kind])}<small>${esc(detail(bin))}</small><small>Доступно до ${new Date(bin.at + 30*86400000).toLocaleDateString('ru-RU')}</small></span>
      <b>Вернуть</b></button>`).join('')}</section>`;
}

function controls(s, a) {
  const b = balancesByMethod(s.txs);
  return `${requests(s)}
    <section class="card">
      <h2>Сверить остаток</h2>
      <p class="muted sm">Введите общий остаток по выбранному способу. Именованные счета входят в него, их баланс останется прежним.</p>
      <label class="l" for="mg-source">Кошелёк и способ</label>
      <select id="mg-source">${[s.viewer, 'joint'].flatMap(w => ['card','cash'].map(m =>
        `<option value="${w}:${m}">${w === 'joint' ? 'Общий' : esc(nameOf(w))} · ${modes[m]}</option>`)).join('')}</select>
      <p class="sm muted" id="mg-current" aria-live="polite">Сейчас ${money(b[s.viewer].card)}</p>
      <label class="l" for="mg-amount">Фактический остаток, ${esc(s.settings.currency)}</label>
      <input id="mg-amount" inputmode="decimal" placeholder="Например, 12 500">
      <button class="primary" data-kind="adjust">Проверить разницу</button>
      <button class="ghost" data-kind="zero">Обнулить выбранный остаток</button>
      <button class="ghost" data-accounts>Именованные счета</button>
    </section>
    <section class="card"><h2>Взаиморасчёты</h2><p>${debtText(debt(s.txs))}</p>
      ${debt(s.txs) ? '<button class="ghost" data-kind="debt">Обнулить долг без перевода</button>' : ''}</section>
    <section class="card"><h2>Очистка данных</h2>
      <p class="muted sm">На следующем шаге вы увидите, как изменятся остатки.</p>
      <div class="mg-dates"><label>С<input type="date" id="mg-from" value="${a.month}-01"></label>
      <label>По<input type="date" id="mg-to" value="${a.today()}"></label></div>
      <button class="ghost" data-kind="period">Выбрать период</button>
      <button class="ghost" data-kind="all">Удалить все операции</button>
      <button class="ghost neg" data-kind="reset">Начать заново</button>
    </section>${trash(s)}`;
}

export default {
  leave() { clear(); selection = null; },
  render(s, a) {
    if (selection) {
      try { preview = prepare(s, {kind:'selected', ids:selection}); } catch (e) { message = e.message; }
      selection = null;
    }
    const bin = listTrash(s).find(t => t.id === restoringId);
    return `${subHeader('Управление')}<div class="manage stack">
      ${message ? `<p class="error" role="alert">${esc(message)}</p>` : ''}
      ${bin ? `<section class="card"><h2>Восстановить данные?</h2>
        <p>${esc(labels[bin.kind])} · ${esc(detail(bin))}</p>
        <p class="muted sm">Остатки и долги пересчитаются. Записи вернутся и у партнёра при синхронизации.</p>
        <button class="primary" data-restore>Восстановить</button>
        <button class="ghost" data-cancel>Отмена</button></section>` :
        preview ? confirmation(s) : controls(s, a)}</div>`;
  },
  bind(root, s, a) {
    const source = $('#mg-source', root);
    if (source) source.onchange = () => {
      const [w,m] = source.value.split(':');
      $('#mg-current', root).textContent = 'Сейчас ' + fm(balancesByMethod(s.txs)[w][m]);
      $('#mg-amount', root).value = '';
    };
    const on = (selector, fn) => $$(selector, root).forEach(button => {
      button.onclick = () => {
        try {
          message = null;
          fn(button.dataset);
        } catch (e) {
          clear();
          message = e.name === 'QuotaExceededError' ? 'Недостаточно места для копии. Данные не изменены.' : e.message;
        }
        a.render();
        window.scrollTo(0,0);
      };
    });
    const commit = (fn, text) => {
      a.store.atomic(fn);
      clear();
      a.toast(text);
    };
    on('[data-kind]', ({kind}) => {
      const [wallet, method] = $('#mg-source', root).value.split(':');
      const spec = kind === 'adjust' || kind === 'zero' ?
        {kind:'adjust', wallet, method, target:kind === 'zero' ? 0 : parseTarget($('#mg-amount', root).value)} :
        kind === 'period' ? {kind, from:$('#mg-from', root).value, to:$('#mg-to', root).value} : {kind};
      preview = prepare(s, spec);
    });
    on('[data-review]', ({review}) => {
      const req = s.requests.find(r => r.id === review);
      preview = prepare(s, req.spec, req.author);
      if (preview.mark !== req.mark) throw new Error('Данные изменились. Отклоните запрос и создайте новый.');
      approvalId = review;
    });
    on('[data-dismiss]', ({dismiss}) => commit(st => { st.requests = st.requests.filter(r => r.id !== dismiss); }, 'Запрос снят'));
    on('[data-commit]', () => commit(st => approvalId ? approve(st, approvalId, a.today()) : submit(st, preview, a.today()),
      preview.pair && !approvalId ? 'Запрос создан' : 'Изменения сохранены'));
    on('[data-bin]', ({bin}) => { restoringId = bin; });
    on('[data-restore]', () => commit(st => restoreTrash(st, restoringId), 'Данные восстановлены'));
    on('[data-cancel]', clear);
    on('[data-accounts]', () => a.go('accounts'));
  },
};
