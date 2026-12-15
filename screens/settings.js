// Настройки: тема, валюта, общие траты, автоблокировка, свои категории, повтор знакомства.
import { subHeader, esc, ic, $, $$ } from '../core.js';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, PEOPLE } from '../ledger.js';
import { applyTheme } from '../lib/appearance.js';
import { seg, group, row, ctl } from '../lib/ui.js';
import { HOME_BLOCKS, hiddenBlocks, setBlock, orderedBlocks, moveBlock } from '../lib/home-blocks.js';

const CURRENCIES = ['₽', '$', '€', '£', '₸', '₴'];
const LOCKS = [[0, 'Выкл.'], [1, '1 мин'], [5, '5 мин'], [15, '15 мин']];
const KINDS = [['expense', 'Категории расходов', 'tag', EXPENSE_CATEGORIES], ['income', 'Категории доходов', 'coins', INCOME_CATEGORIES]];
const CAT_MAX = 24;
let confirmReset = false;
// Настройки разбиты на вкладки, чтобы экран не был длиной в пять прокруток.
const TABS = [['view', 'Вид'], ['spend', 'Траты'], ['cats', 'Категории'], ['other', 'Прочее']];
let tab = 'view';
/** Открыть настройки сразу на нужной вкладке (например, «Настроить главную»). */
export const openSettingsTab = (t) => { if (TABS.some((x) => x[0] === t)) tab = t; };

const homeBlock = (s) => {
  const off = hiddenBlocks(s.settings, s.viewer);
  const order = orderedBlocks(s.settings,s.viewer);
  const rows = order.map((id,i)=>{
    const [, label] = HOME_BLOCKS.find(b=>b[0]===id);
    const move = (offset,icon,word) => `<button data-shift="${offset}" aria-label="${word} · ${esc(label)}" ${order[i+offset] ? '' : 'disabled'}>${icon}</button>`;
    return `<div class="sort-row" data-block="${id}">
      <button class="drag-handle" aria-label="Перетащить · ${esc(label)}">${ic('list')}</button>
      <label>${esc(label)}<input type="checkbox" data-hb="${id}" data-fk="hb-${id}" ${off.includes(id) ? '' : 'checked'}></label>
      ${move(-1,'↑','Выше')}${move(1,'↓','Ниже')}</div>`;
  }).join('');
  return `<section class="grp"><h2>Главная</h2><p class="gnote">Тяните за значок слева или используйте стрелки. Порядок и видимость сохраняются для вашего профиля.</p><div class="hbl">${rows}</div></section>`;
};

function bindOrder(root,s,set) {
  const rows = $$('[data-block]',root);
  rows.forEach((row,i)=>{
    const save = index => set(st=>moveBlock(st,s.viewer,row.dataset.block,index));
    $$('[data-shift]',row).forEach(b=>b.onclick=()=>save(i+Number(b.dataset.shift)));
    const handle = $('.drag-handle',row);
    let target;
    const clear = () => { rows.forEach(r=>r.classList.remove('sort-target')); };
    handle.onpointerdown = e=>{ handle.setPointerCapture(e.pointerId); target=i; };
    handle.onpointermove = e=>{
      if (!handle.hasPointerCapture(e.pointerId)) return;
      if (e.clientY < 60 || e.clientY > innerHeight-100) window.scrollBy(0,e.clientY < 60 ? -16 : 16);
      const n = rows.findIndex(r=>{const box=r.getBoundingClientRect();return e.clientY>=box.top && e.clientY<=box.bottom;});
      if (n<0) return;
      clear(); target=n; rows[n].classList.add('sort-target');
    };
    handle.onpointercancel = clear;
    handle.onpointerup = ()=>{clear(); if (target!==i) save(target);};
  });
}

const shareText = (v) => `Как делим: ${PEOPLE.max} ${v}% · ${PEOPLE.dinara} ${100 - v}%`;

const catBlock = ([kind, label, icon, base], s) => {
  const mine = s.categories[kind] || [];
  return `<div class="srow col"><div class="top2"><span class="tile sm" style="--h:${kind === 'income' ? 'var(--max)' : 'var(--joint)'}">${ic(icon)}</span><span class="lbl"><b>${label}</b><small>Свои — с иконкой «Другое». Старые операции не меняются.</small></span></div>
    <ul class="cchips" aria-label="${label}">${base.map((c) => `<li class="cc base">${esc(c)}</li>`).join('')}${mine.map((c, i) => `<li class="cc mine">${esc(c)}<button type="button" data-delcat="${kind}:${i}" aria-label="Удалить категорию «${esc(c)}»">${ic('x')}</button></li>`).join('')}</ul>
    <form class="addrow" data-addcat="${kind}" novalidate><label class="sr" for="nc-${kind}">Новая категория</label><input id="nc-${kind}" class="txt" placeholder="Новая категория" maxlength="${CAT_MAX}" autocomplete="off" data-fk="nc-${kind}"><button type="submit" class="chip on addbtn" data-fk="nc-add-${kind}">Добавить</button></form>
    <p class="ferr" id="err-${kind}" role="alert"></p></div>`;
};

export default {
  render(s) {
    const st = s.settings, share = st.defaultShare ?? 50;
    const part = (t, html) => (tab === t ? html : '');
    return `${subHeader('Настройки')}<div class="stack">${seg('stab', TABS, tab, 'Раздел настроек')}
    ${part('view', group('Внешний вид',
      ctl({ icon: 'sun', hue: 'var(--joint)', label: 'Тема', control: seg('theme', [['auto', 'Авто'], ['light', 'Светлая'], ['dark', 'Тёмная']], st.theme || 'auto', 'Тема оформления') })
      + ctl({ icon: 'globe', hue: 'var(--accent)', label: 'Валюта', sub: 'Символ в суммах по всему приложению', control: `<div class="chips s-cur" role="group" aria-label="Валюта">${CURRENCIES.map((c) => `<button type="button" class="chip${st.currency === c ? ' on' : ''}" data-cur="${c}" data-fk="cur-${c}" aria-pressed="${st.currency === c}" aria-label="${c}">${c}</button>`).join('')}</div>` }))
    + group('Отображение',
      ctl({label:'Размер текста',control:seg('readingSize',[[16,'16'],[18,'18'],[20,'20']],st.readingSize||16,'Размер текста')})
      + ctl({label:'Плотность списков',control:seg('compact',[[0,'Подробно'],[1,'Компактно']],st.compact?1:0,'Плотность списков')}))
    + homeBlock(s))}
    ${part('spend', group('Общие траты',
      ctl({ icon: 'pie', hue: 'var(--accent)', label: 'Доля по умолчанию', sub: 'Подставляется в новую общую трату', control: `<p class="sharelab" id="s-sharelab" aria-live="polite">${esc(shareText(share))}</p><input type="range" id="s-share" min="0" max="100" step="5" value="${share}" aria-label="Доля ${esc(PEOPLE.max)} в процентах" aria-valuetext="${share}%"><div class="chips mt"><button type="button" class="chip" data-share="50">50/50</button><button type="button" class="chip" data-share="60">60/40</button><button type="button" class="chip" data-share="70">70/30</button></div>` })
      + ctl({ icon: 'users', hue: 'var(--max)', label: 'Делить общее по доходам', sub: 'Доля в новой общей трате — по доходам за последние 3 месяца', control: seg('splitInc', [['0', 'Выкл.'], ['1', 'Вкл.']], st.splitByIncome ? '1' : '0', 'Делить общее по доходам') })
      + ctl({ icon: 'card', hue: 'var(--accent)', label: 'Способ оплаты по умолчанию', control: seg('method', [['card', `${ic('card')} Карта`], ['cash', `${ic('cash')} Наличные`]], st.defaultMethod || 'card', 'Способ оплаты по умолчанию') }))
    )}
    ${part('other', group('Безопасность',
      ctl({ icon: 'timer', hue: 'var(--joint)', label: 'Автоблокировка', sub: 'Через сколько после ухода в фон спрашивать PIN-код', control: seg('lock', LOCKS, st.autoLockMin ?? 1, 'Автоблокировка') })
      + row({ icon: 'shield', hue: 'var(--max)', label: 'PIN-код', sub: 'Установить, сменить или отключить', value: st.pins?.[s.viewer] ? 'Включён' : 'Не задан', go: 'profile', fk: 'go-pin' }),
      'Приложение всегда просит PIN при запуске, если он задан. «Выкл.» — не блокировать при возврате из фона.')
    + group('Профиль', row({ icon: 'users', hue: 'var(--dinara)', label: 'Имена, цвета, обращение', go: 'profile', fk: 'go-profile' }))
    + group('Знакомство', row({ icon: 'refresh', hue: 'var(--muted)', label: confirmReset ? 'Точно пройти заново? Нажмите ещё раз' : 'Пройти знакомство заново', sub: 'Операции и цели не удаляются', go: 'reset-onb', fk: 'reset-onb', danger: confirmReset })))}
    ${part('cats', group('Свои категории', KINDS.map((k) => catBlock(k, s)).join('')))}
    </div>`;
  },
  bind(root, s, a) {
    const st = a.store;
    const set = (fn) => st.mutate((x) => fn(x.settings));
    $$('[data-seg]', root).forEach((b) => (b.onclick = () => {
      const v = b.dataset.v, k = b.dataset.seg;
      if (k === 'stab') { tab = v; a.render(); window.scrollTo(0, 0); return; }
      if (k === 'readingSize') set(z=>{z.readingSize=Number(v);});
      if (k === 'compact') set(z=>{z.compact=v==='1';});
      if (k === 'theme') { applyTheme(v); set((z) => { z.theme = v; }); }
      if (k === 'method') set((z) => { z.defaultMethod = v; });
      if (k === 'lock') set((z) => { z.autoLockMin = +v; });
      if (k === 'splitInc') set((z) => { z.splitByIncome = v === '1'; });
    }));
    $$('[data-cur]', root).forEach((b) => (b.onclick = () => set((z) => { z.currency = b.dataset.cur; })));

    const range = $('#s-share', root), lab = $('#s-sharelab', root);
    const preview = () => { lab.textContent = shareText(+range.value); range.setAttribute('aria-valuetext', `${range.value}%`); };
    if (range) { range.oninput = preview; range.onchange = () => set((z) => { z.defaultShare = +range.value; }); }
    bindOrder(root,s,set);
    $$('[data-hb]', root).forEach((c) => (c.onchange = () => set((z) => setBlock(z, s.viewer, c.dataset.hb, c.checked))));
    $$('[data-share]', root).forEach((b) => (b.onclick = () => set((z) => { z.defaultShare = +b.dataset.share; })));

    $$('[data-addcat]', root).forEach((f) => (f.onsubmit = (e) => {
      e.preventDefault();
      const kind = f.dataset.addcat, input = $('input', f), err = $('#err-' + kind, root);
      const name = input.value.trim().replace(/\s+/g, ' ');
      const base = KINDS.find((k) => k[0] === kind)[3];
      const all = [...base, ...(s.categories[kind] || [])].map((c) => c.toLowerCase());
      const fail = (m) => { err.textContent = m; input.setAttribute('aria-invalid', 'true'); input.focus(); };
      if (!name) return fail('Введите название категории');
      if (all.includes(name.toLowerCase())) return fail('Такая категория уже есть');
      st.mutate((x) => { x.categories[kind] = [...(x.categories[kind] || []), name]; });
      a.toast(`Категория «${name}» добавлена`);
    }));
    $$('[data-delcat]', root).forEach((b) => (b.onclick = () => {
      const [kind, i] = b.dataset.delcat.split(':'), idx = +i, name = s.categories[kind][idx];
      st.mutate((x) => { x.categories[kind].splice(idx, 1); });
      a.toast(`Категория «${name}» удалена`, { label: 'Отменить', fn: () => st.mutate((x) => { if (!x.categories[kind].includes(name)) x.categories[kind].splice(idx, 0, name); }) });
    }));

    $$('[data-go]', root).forEach((b) => (b.onclick = () => {
      const g = b.dataset.go;
      if (g === 'profile') return a.go('profile');
      if (g === 'reset-onb') {
        if (!confirmReset) { confirmReset = true; a.render(); setTimeout(() => { if (confirmReset) { confirmReset = false; if (a.route === 'settings') a.render(); } }, 4000); return; }
        confirmReset = false; set((z) => { z.onboarded = false; });
      }
    }));
  },
};
