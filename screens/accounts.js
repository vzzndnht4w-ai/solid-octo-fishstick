import { WALLETS, parseMoney, validate, reservedInGoals, other } from '../ledger.js';
import { $, $$, esc, nameOf, money, dayLabel, ic } from '../core.js';
import { openSheet } from '../planui.js';
import { parseTarget } from '../lib/manage.js';
import { reconcileAccount, KINDS, accountMethod, accountDelta, accountTotals, openingTx, validAccount } from '../lib/accounts.js';
import { ACCENTS } from '../lib/appearance.js';
import { totalFor, isMasked } from '../lib/savings.js';
import { isSecret } from '../lib/tools.js';
import { startWith } from './add.js';

const methodLabel = m => m === 'cash' ? 'Наличные' : 'Карта';
const ownerLabel = p => p === 'joint' ? 'Общий кошелёк' : WALLETS[p];
const dot = a => `<i class="ac-mark" style="--ac:${ACCENTS[a.color].light[0]};--ac-dark:${ACCENTS[a.color].dark[0]}"></i>`;
const options = (entries, value) => Object.entries(entries).map(([v,l]) =>
  `<option value="${esc(v)}" ${value === v ? 'selected' : ''}>${esc(l)}</option>`).join('');

function edit(a, old) {
  const s = a.store.get();
  const title = old ? 'Изменить счёт' : 'Новый счёт';
  const sh = openSheet(`<form class="account-form">
    <h2>${title}</h2>
    <label>Название<input name="title" maxlength="48" required value="${esc(old?.name)}" placeholder="Например, Карта для покупок"></label>
    ${old ? `<p class="muted">${esc(ownerLabel(old.owner))} · ${KINDS[old.kind]}</p>` : `
      <label>Кошелёк<select name="owner">${options(WALLETS,s.viewer)}</select></label>
      <label>Вид счёта<select name="kind">${options(KINDS,'bank')}</select></label>
      <label>Начальный остаток<input name="balance" inputmode="decimal" placeholder="0"></label>
      <label class="ac-check"><input name="negative" type="checkbox"> Это долг</label>
      <label>Как учесть остаток<select name="mode">
        <option value="add">Добавить к балансу кошелька</option>
        <option value="allocate">Взять из уже учтённых денег</option>
      </select></label><p class="muted sm" id="ac-hint"></p>`}
    <label>Цвет<select name="color">${options(Object.fromEntries(Object.entries(ACCENTS).map(([k,v])=>[k,v.label])),old?.color || 'cherry')}</select></label>
    <div role="alert" class="error"></div><button class="primary">Сохранить</button>
    </form>`, { label:title });
  const form = $('form',sh.el);
  const el = form.elements;
  if (!old) {
    const { rest } = accountTotals(s.txs,s.accounts);
    form.oninput = () => {
      const m = accountMethod(el.kind.value);
      const note = el.kind.value === 'crypto' ? 'Укажите стоимость в валюте учёта. Курс не обновляется автоматически. ' : '';
      $('#ac-hint',form).textContent = note + (el.mode.value === 'allocate'
        ? `Без привязки к счёту · ${methodLabel(m)}: ${money(rest[el.owner.value][m])}. Итог кошелька не изменится.`
        : 'Если сумма уже есть в кошельке, выберите «Взять из уже учтённых денег». Иначе она учтётся дважды.');
    };
    form.oninput();
  }
  form.onsubmit = e => {
    e.preventDefault();
    try {
      const account = { ...(old || {id:crypto.randomUUID(), owner:el.owner.value, kind:el.kind.value, method:accountMethod(el.kind.value)}),
        name:el.namedItem('title').value.trim(), color:el.color.value };
      if (!validAccount(account)) throw Error('Введите название счёта');
      a.store.atomic(st => {
        if (st.accounts.some(x => x.id !== account.id && x.owner === account.owner && x.name.toLowerCase() === account.name.toLowerCase()))
          throw Error('В этом кошельке уже есть счёт с таким названием');
        if (old) {
          const current = st.accounts.find(x => x.id === account.id);
          if (!current) throw Error('Счёт больше не существует');
          Object.assign(current, { name:account.name, color:account.color });
          return;
        }
        const raw = el.balance.value.trim();
        const amount = !raw || /^0+([,.]0{1,2})?$/.test(raw) ? 0 : parseMoney(raw);
        if (amount == null) throw Error('Проверьте сумму остатка');
        if (amount) {
          const allocate = el.mode.value === 'allocate';
          const available = accountTotals(st.txs, st.accounts).rest[account.owner][account.method];
          if (allocate && (amount > available || el.negative.checked)) throw Error('Недостаточно свободных денег без привязки к счёту');
          const tx = openingTx(account, el.negative.checked ? -amount : amount, allocate, s.viewer, a.today());
          const err = validate(tx)[0];
          if (err) throw Error(err);
          st.txs.push(tx);
        }
        st.accounts.push(account);
      });
      sh.close(); a.toast('Счёт сохранён');
    } catch (e) { $('.error',form).textContent = e.message; }
  };
}

function details(account, s, a) {
  const id = account.id;
  const { amounts } = accountTotals(s.txs,s.accounts);
  const history = s.txs.filter(t => accountDelta(t,id)).sort((x,y) => y.date.localeCompare(x.date) || (y.createdAt || 0)-(x.createdAt || 0));
  const sh = openSheet(`<div class="ac-view"><h2>${dot(account)}${esc(account.name)}</h2>
    <span class="muted">${esc(ownerLabel(account.owner))} · ${KINDS[account.kind]}</span>
    <div class="big">${money(amounts.get(id))}</div>
    <div class="chips"><button class="chip" data-transfer>Перевести</button><button class="chip" data-edit>Изменить</button><button class="chip" data-check>Сверить</button></div>
    <h2>Операции по счёту</h2><div id="ac-list"></div>
    ${history.length ? '<button class="ghost" data-more>Ещё операции</button>' : '<p class="muted">Здесь появятся операции по счёту</p>'}
    </div>`, { label:account.name });
  const more = $('[data-more]',sh.el);
  let page = 0;
  const draw = () => {
    const rows = history.slice(page, page + 40);
    page += rows.length;
    $('#ac-list',sh.el).insertAdjacentHTML('beforeend',rows.map(t => {
      const title = isSecret(t,s.viewer) ? 'Скрытая операция' : ({transfer:'Перевод', adjustment:'Корректировка',saving:'Накопления'})[t.type] || t.category || 'Операция';
      const n = accountDelta(t,id);
      return `<button class="ac-row" data-tx="${esc(t.id)}"><span>${esc(title)}<small>${esc(dayLabel(t.date))}</small></span><b>${n > 0 ? '+' : ''}${money(n)}</b></button>`;
    }).join(''));
    more.hidden = page >= history.length;
  };
  if (more) { more.onclick = draw; draw(); }
  $('#ac-list',sh.el).onclick = e => {
    const b = e.target.closest('[data-tx]');
    if (b) { sh.close(); a.openTx(b.dataset.tx); }
  };
  $('[data-check]',sh.el).onclick = () => {
    sh.close();
    const old = amounts.get(id);
    const sheet = openSheet(`<form class="account-form"><h2>${esc(account.name)}</h2>
      <p>Сейчас на счёте ${money(old)}</p>
      <label>Фактический остаток<input required name="actual" inputmode="decimal" placeholder="0"></label>
      <label class="ac-check"><input name="negative" type="checkbox"> Это долг</label>
      <p class="muted sm">Для обнуления введите 0. Сверка изменит баланс кошелька и сохранится в истории без изменения доходов и расходов.</p>
      <div role="alert" class="error"></div><button class="primary">Установить остаток</button></form>`,{label:'Сверка счёта'});
    const form = $('form',sheet.el);
    form.onsubmit = e => {
      e.preventDefault();
      try {
        const value = parseTarget(form.elements.actual.value);
        const target = form.elements.negative.checked ? -Math.abs(value) : value;
        a.store.atomic(st=>reconcileAccount(st,id,old,target,a.today()));
        sheet.close(); a.toast('Остаток обновлён');
      } catch (e) { $('.error',form).textContent = e.message; }
    };
  };
  $('[data-edit]',sh.el).onclick = () => { sh.close(); edit(a, account); };
  $('[data-transfer]',sh.el).onclick = () => {
    sh.close();
    startWith({ type:'transfer', from:account.owner, fromMethod:account.method, fromAccountId:id, to:account.owner, toMethod:account.method },s);
    a.go('add',{keepDraft:true});
  };
}

export default {
  render(s) {
    const { amounts, rest } = accountTotals(s.txs,s.accounts);
    const owners = ['joint', s.viewer, other(s.viewer)];
    const reserved = reservedInGoals(s.txs);
    const saved = totalFor(s.savings, s.viewer, s.txs);
    const masked = s.savings.some(x => isMasked(x, s.viewer));
    let walletTotal = 0;
    const groups = owners.map(owner => {
      const accounts = s.accounts.filter(x => x.owner === owner);
      const unmatched = rest[owner];
      const total = unmatched.cash + unmatched.card + accounts.reduce((sum,x)=>sum+amounts.get(x.id),0);
      walletTotal += total;
      const methods = ['card','cash'].filter(m => unmatched[m] || !accounts.length);
      return `<section class="ac-wallet">
        <h2><span>${owner === 'joint' ? 'Общий кошелёк' : esc(nameOf(owner))}</span><b>${money(total)}</b></h2>
        ${owner === 'joint' && reserved ? `<p class="ac-reserve">В целях ${money(reserved)} · свободно ${money(total - reserved)}</p>` : ''}
        ${accounts.map(x => `<button class="ac-row" data-account="${esc(x.id)}">${dot(x)}
          <span>${esc(x.name)}<small>${KINDS[x.kind]}</small></span><b>${money(amounts.get(x.id))}</b>${ic('right')}</button>`).join('')}
        ${methods.length ? `<div class="ac-unassigned">${methods.map(m => `<span>${methodLabel(m)}${accounts.length ? ' без счёта' : ''} <b>${money(unmatched[m])}</b></span>`).join('')}</div>` : ''}
      </section>`;
    }).join('');
    return `<div class="ac-view ac-page">
      <div class="top"><h1>Счета</h1><button class="linkbtn" data-create>${ic('plus')} Добавить счёт</button></div>
      <section class="ac-summary">
        <span>На всех кошельках</span>
        <strong>${money(walletTotal)}</strong>
        <div class="ac-shortcuts">
          <button data-ac-go="savings"><span>Накопления ${ic('right')}</span><b>${money(saved)}</b></button>
          <button data-ac-go="manage"><span>Управление ${ic('right')}</span><b>Сверить баланс</b></button>
        </div>
        <p>Накопления считаются отдельно.${masked ? ' Скрытые суммы не включены.' : ''}</p>
      </section>
      ${groups}
      <details class="ac-guide"><summary>Как считаются остатки</summary>
        <p>Суммы на счетах уже входят в кошельки. При создании счёта выберите «Взять из уже учтённых денег», если вы записывали этот остаток раньше.</p>
        <p>Старые операции и записи без выбранного счёта учитываются отдельно внутри кошелька. Все безналичные счета относятся к карте. Выбрать счёт можно при оплате или зачислении.</p>
      </details>
    </div>`;
  },
  bind(root,s,a) {
    $$('[data-ac-go]',root).forEach(b=>b.onclick=()=>a.go(b.dataset.acGo));
    $('[data-create]',root).onclick = () => edit(a);
    $$('[data-account]',root).forEach(b=>b.onclick=()=>details(s.accounts.find(x=>x.id===b.dataset.account),s,a));
  },
};
