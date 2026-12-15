import { subHeader, esc, nameOf, $$, $ } from '../core.js';
import { isSecret } from '../lib/tools.js';

const labels = {add:'Добавление', remove:'Удаление', edit:'Изменение'};
let limit = 50;
export default {
  leave() { limit = 50; },
  render(s) {
    const byId = new Map(s.txs.map(t => [t.id,t]));
    const actions = s.changes.slice().sort((a,b) => b.at-a.at);
    const rows = actions.slice(0,limit).map(c => {
      const t = c.count === 1 && byId.get(c.ids[0]);
      const title = t && !isSecret(t,s.viewer) ? t.category : '';
      const when = new Date(c.at).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short'});
      const tag = t ? 'button' : 'div';
      return `<${tag} class="tx" ${t ? 'data-event="'+esc(t.id)+'"' : ''}>
        <span class="mid"><b>${esc(nameOf(c.author))} · ${esc(labels[c.action])}</b>
        <span class="sub">${esc(when)} · ${title ? esc(title) : 'Операций ' + c.count}</span></span>${t ? '›' : ''}</${tag}>`;
    }).join('');
    return subHeader('История изменений') + `<div class="stack"><p class="muted sm">Записи с момента обновления. Указан активный профиль на устройстве, где сохранили изменение.</p>
      ${rows ? '<div class="list">'+rows+'</div>' : '<div class="card">Изменений пока нет</div>'}
      ${limit < actions.length ? '<button class="ghost" id="more-events">Показать ещё</button>' : ''}
      <button class="ghost" id="bin">Управление и корзина</button></div>`;
  },
  bind(root,s,a) {
    $('#bin',root).onclick = () => a.go('manage');
    $('#more-events',root)?.addEventListener('click',()=> {limit += 50; a.render();});
    $$('[data-event]',root).forEach(b=>b.onclick=()=>a.openTx(b.dataset.event));
  },
};
