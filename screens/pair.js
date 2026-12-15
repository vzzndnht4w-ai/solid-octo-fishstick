import { esc, nameOf, money as fm, subHeader, monthSwitch, $, $$ } from '../core.js';
import { parseMoney, WALLETS } from '../ledger.js';
import { pairItem, setPair, monthPlan, pairMode, votes, vote, decide } from '../lib/pair.js';
import { goalSaved } from '../lib/plan.js';
import { isSecret } from '../lib/tools.js';

const person = p => esc(nameOf(p));
const field = n => n ? String(n / 100).replace('.', ',') : '';
const button = (action, text) => `<button class="chip" type="button" data-do="${action}">${text}</button>`;
const status = { waiting:'На согласовании', approved:'Записано', declined:'Отклонено', cancelled:'Отозвано' };

function approvals(s) {
  const entries = s.pairPlans.filter(x => x.kind === 'approval' && x.tx);
  const render = x => {
    const t = x.tx;
    const secret = isSecret(t, s.viewer);
    const actions = s.viewer === x.author ? button('cancel','Отозвать')
      : button('approve','Одобрить и записать') + button('decline','Отказать');
    return `<article data-pid="${esc(x.id)}">
      <div class="row"><b>${secret ? 'Скрытая покупка' : esc(t.category)}</b><b>${fm(t.amount)}</b></div>
      <p class="muted sm">${person(x.author)} · ${esc(t.date)} · ${esc(WALLETS[t.paidFrom])}</p>
      <p class="sm">${person('max')} ${t.shareMax}% · ${person('dinara')} ${100 - t.shareMax}%</p>
      ${!secret && t.note ? `<p>${esc(t.note)}</p>` : ''}
      ${x.status === 'waiting' ? `<div class="chips">${actions}</div>` : `<small>${status[x.status]}</small>`}
    </article>`;
  };
  const pending = entries.filter(x => x.status === 'waiting');
  const past = entries.filter(x => x.status !== 'waiting');
  return `<h2>Согласование покупок</h2>
    ${pending.length ? pending.map(render).join('') : '<p class="muted">Нет запросов на согласование</p>'}
    ${past.length ? `<details><summary>История решений · ${past.length}</summary>${past.slice().reverse().map(render).join('')}</details>` : ''}`;
}

function rules(s) {
  const threshold = pairItem(s,'rules')?.threshold;
  return `<form data-rules>
    <h2>Правила пары</h2>
    <label>Как начинать новую запись
      <select name="mode">
        <option value="shared">Совместно · общая трата</option>
        <option value="separate" ${pairMode(s) === 'separate' ? 'selected' : ''}>Раздельно · личная трата</option>
      </select>
    </label>
    <p class="muted sm">Меняет начальный выбор для обоих. В каждой записи его можно изменить.</p>
    <label>Согласовывать покупки от ${esc(s.settings.currency)}
      <input inputmode="decimal" name="threshold" value="${field(threshold)}" placeholder="Выключено">
    </label>
    <p class="muted sm">Только новые общие расходы через форму операции. Второй участник подтверждает запись в этом разделе. Пустое поле отключает согласование.</p>
    <button class="primary">Сохранить правила</button>
  </form>`;
}

function monthly(s, month) {
  const limits = monthPlan(s, month);
  const line = ({ who, limit, spent }) => {
    const label = who === 'joint' ? 'Общие покупки' : person(who);
    const left = limit - spent;
    return `<article><div class="row"><b>${label}</b><span>${fm(spent)}${limit ? ' из ' + fm(limit) : ''}</span></div>
      ${limit ? `<progress max="${limit}" value="${Math.min(spent,limit)}" aria-label="${label}"></progress>
        <small class="${left < 0 ? 'neg' : 'muted'}">${left < 0 ? 'Сверх лимита' : 'Осталось'} ${fm(Math.abs(left))}</small>` : '<small class="muted">Без лимита</small>'}
    </article>`;
  };
  const note = pairItem(s,'plan:' + month)?.note || '';
  return `${monthSwitch(month)}
    <div class="row"><h2>Расходы за месяц</h2><b>${fm(limits.reduce((n,x)=>n+x.spent,0))}</b></div>
    <p class="muted sm">В личных лимитах учитываются только личные покупки.</p>
    ${limits.map(line).join('')}
    ${note ? `<div class="preview">${esc(note)}</div>` : ''}
    <details><summary>Лимиты и план месяца</summary>
      <form data-plan>
      ${limits.filter(x => x.who === s.viewer || x.who === 'joint').map(x =>
        `<label>${x.who === 'joint' ? 'Общий лимит' : 'Мой лимит'} · ${esc(s.settings.currency)}
          <input inputmode="decimal" name="${x.who}" placeholder="Без лимита" value="${field(x.limit)}">
        </label>`).join('')}
      <label>О чём договорились<textarea name="note" rows="3" maxlength="500" placeholder="Например, отложить на отпуск">${esc(note)}</textarea></label>
      <button class="primary">Сохранить план</button></form>
    </details>`;
}

function ballot(s, target) {
  const yes = votes(s, target);
  return `<div class="row">
    <small class="muted">${yes.length === 2 ? 'Оба за' : yes.length ? 'За · ' + person(yes[0]) : 'Нет голосов'}</small>
    <button type="button" class="chip" data-vote="${esc(target)}" aria-pressed="${yes.includes(s.viewer)}">${yes.includes(s.viewer) ? 'Снять голос' : 'Я за'}</button>
  </div>`;
}

function list(s) {
  const items = s.pairPlans.filter(x => x.kind === 'shop');
  const remaining = items.filter(x => !x.done);
  const done = items.filter(x => x.done);
  const row = x => `<article data-pid="${esc(x.id)}">
    <div class="row"><b>${esc(x.title)}</b><span>${fm(x.price)}</span></div>
    ${x.done ? '' : ballot(s,x.id)}
    <div class="chips">${button('toggle',x.done ? 'В список' : 'Куплено')}${button('delete','Убрать')}</div>
  </article>`;
  return `<div class="row"><h2>Список покупок</h2><b>≈ ${fm(remaining.reduce((v,x)=>v+x.price,0))}</b></div>
    <p class="muted sm">Отметка «Куплено» не списывает деньги. Фактический расход запишите через «+».</p>
    <form data-shopping class="card">
      <label>Что купить<input name="title" maxlength="80" required placeholder="Например, кофеварка"></label>
      <label>Примерная цена · ${esc(s.settings.currency)}<input name="price" inputmode="decimal" required placeholder="0"></label>
      <button class="primary">В список покупок</button>
    </form>
    ${remaining.map(row).join('')}
    ${done.length ? `<details><summary>Куплено · ${done.length}</summary>${done.map(row).join('')}</details>` : ''}
    <h2>Приоритет целей</h2>
    ${s.goals.map(g => `<article><b>${esc(g.name)}</b>
      <p class="muted sm">${fm(goalSaved(s.txs,g.id))} из ${fm(g.target)}</p>${ballot(s,'goal:' + g.id)}</article>`).join('')}
    ${button('goals','Открыть цели')}`;
}

let tab;
function amount(value) {
  const v = String(value).trim();
  if (!v) return 0;
  const n = parseMoney(v);
  if (!n) throw Error('Введите сумму больше нуля');
  return n;
}

export default {
  leave() { tab = undefined; },
  render(s,a) {
    const pending = s.pairPlans.filter(x=>x.kind === 'approval' && x.status === 'waiting').length;
    tab ||= pending ? 'rules' : 'month';
    const tabs = [['month','Месяц'],['list','Список'],['rules','Решения' + (pending ? ' · ' + pending : '')]];
    return `${subHeader('Планы для двоих')}<div class="pair-plans stack">
      <div class="seg">${tabs.map(([id,text])=>`<button data-pt="${id}" class="${tab===id?'on':''}" aria-pressed="${tab===id}">${text}</button>`).join('')}</div>
      ${tab === 'month' ? monthly(s,a.month) : tab === 'list' ? list(s) : approvals(s) + rules(s)}
    </div>`;
  },
  bind(root,s,a) {
    const save = (fn,msg) => {
      try { a.store.atomic(fn); a.toast(msg); }
      catch(e) { a.toast(e.message || 'Не удалось сохранить'); }
    };
    $$('[data-pt]',root).forEach(b=>b.onclick=()=>{ tab=b.dataset.pt; a.render(); });
    $$('form',root).forEach(form=>form.onsubmit=e=>{
      e.preventDefault();
      const f=Object.fromEntries(new FormData(form));
      save(st=>{
        if (form.hasAttribute('data-rules')) setPair(st,{id:'rules',mode:f.mode,threshold:amount(f.threshold)});
        else if (form.hasAttribute('data-plan')) {
          for (const who of ['joint',s.viewer]) setPair(st,{id:'month:'+a.month+':'+who,limit:amount(f[who])});
          setPair(st,{id:'plan:'+a.month,note:f.note.trim()});
        } else {
          const price=amount(f.price);
          if (!price || !f.title.trim()) throw Error('Укажите покупку и примерную цену');
          setPair(st,{id:crypto.randomUUID(),kind:'shop',price,title:f.title.trim(),done:false});
        }
      },'Сохранено');
    });
    $$('[data-vote]',root).forEach(b=>b.onclick=()=>save(st=>{
      vote(st,b.dataset.vote,b.getAttribute('aria-pressed') !== 'true');
    },'Голос учтён'));
    $$('[data-do]',root).forEach(b=>b.onclick=()=>{
      const action=b.dataset.do;
      if (action==='goals') return a.go('goals');
      const id=b.closest('[data-pid]').dataset.pid;
      save(st=>{
        const item=pairItem(st,id);
        if (!item) throw Error('Запись уже удалена');
        if (action==='toggle') item.done=!item.done;
        else if (action==='delete') st.pairPlans=st.pairPlans.filter(x=>x.id!==id && x.target!==id);
        else decide(st,id,action);
      },action==='approve'?'Расход записан':'Сохранено');
    });
  },
};
