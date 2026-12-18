import {habits,habitDate,habitProgress} from '../lib/pair-habits.js';

const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const utcDate=new Intl.DateTimeFormat('ru-RU',{year:'numeric',month:'long',day:'numeric',timeZone:'UTC'});
const time=day=>`<time datetime="${esc(day)}">${esc(utcDate.format(new Date(day+'T00:00:00Z')))}</time>`;

export function createChallengeScreen({root,rpc,render}) {
  let snapshot=null;
  const focus=selector=>root.querySelector(selector)?.focus();

  function row(c,p) {
    const name=habits[c.kind];
    return `<article aria-label="${esc(name)}">
    <h3>${esc(name)}</h3><small>${time(c.start_date)} – ${time(c.end_date)}${c.created_by_me===true?' · Создали вы':' · Создал партнёр'}</small>
    <p>Оба отметили ${p.together} из ${p.target} дней</p>
    <progress aria-label="Дни с отметкой обоих" value="${p.together}" max="${p.target}">${p.together} из ${p.target}</progress>
    <p>Ваших отметок: ${p.mine}. Партнёра: ${p.partner}.</p>
    ${p.reached?'<p>Цель достигнута</p>':p.ended?'<p>Челлендж завершён</p>':!p.canMark?'<p>Сегодня отметка не предусмотрена</p>':''
    }${p.canMark && !p.markedToday?
      `<button data-act="challenge-mark" type="button" data-id="${esc(c.id)}" aria-label="Отметить сегодня: ${esc(name)}">Отметить сегодня</button>`:
      p.markedToday?'<p>Сегодня вы уже отметились.</p>':''}
    ${p.partnerToday?'<p>Партнёр сегодня отметился.</p>':''}</article>`;
  }
  function show(notice='') {
    const usable=snapshot && snapshot.roster;
    const cards=usable?snapshot.challenges.flatMap(c=>{
      const progress=habitProgress(c,snapshot.day);
      return progress?[row(c,progress)]:[];
    }):[];
    render(`<section aria-labelledby="sa-challenge-title"><div class="sa-row">
      <h2 id="sa-challenge-title" tabindex="-1">Челленджи</h2><button data-act="challenge-refresh">Обновить</button></div>
      <button data-act="challenge-back">К планам</button>
      <p>Каждый сам отмечает, что выполнил привычку. Журнал расходов не проверяется, деньги никуда не переводятся.</p>
      ${snapshot?`<p>Сегодня по UTC: ${time(snapshot.day)}.</p>`:''}
      ${usable?'<button data-main data-act="challenge-new">Новый челлендж</button>':
        snapshot?'<p>Чтобы начать, вступите в пару и пригласите второго участника.</p>':''}</section>
      ${usable?`<section aria-label="Привычки пары">${cards.join('') || '<p>Челленджей пока нет.</p>'}</section>`:''}`,notice);
  }
  function unavailable(saved='') {
    snapshot=null; show((saved?saved+' ':'')+'Челленджи пока не подключены. Попросите администратора обновить SQL отдельных аккаунтов.');
    focus('[role=status]');
  }
  async function load(saved='') {
    snapshot=null; show(saved||'Загружаем челленджи…');
    try {
      const result=await rpc('challenge_list');
      if(!result || !Array.isArray(result.challenges) || !habitDate(result.day)
          || result.roster!==null && (typeof result.roster!=='string' || !/^[0-9a-f]{64}$/.test(result.roster)))
        throw Error('Не удалось прочитать челленджи. Обновите список.');
      snapshot=result;
      show(saved); focus(saved?'[role=status]':'#sa-challenge-title');
    } catch (e) {
      if(e?.status===404) return unavailable(saved);
      if(!saved || e?.status===401) throw e;
      show(saved+' Список не обновился. Нажмите «Обновить».');
      focus('[role=status]');
    }
  }
  function editor() {
    render(`<section><h2>Новый челлендж</h2><p>Оба участника видят челлендж. Отметка подтверждает только ваш день.</p>
      <p>Обычные привычки идут 7 дней, «Выходные без трат» — 4 недели с отметками по субботам и воскресеньям UTC.</p>
      <form data-form="challenge-create">
      <label for="sa-challenge-kind">Привычка</label><select id="sa-challenge-kind" name="kind">
      ${Object.entries(habits).map(([id,title])=>`<option value="${id}">${esc(title)}</option>`).join('')}</select>
      <button data-main>Начать челлендж</button><button type="button" data-act="challenge-cancel">Отмена</button>
      </form></section>`);
    focus('[name=kind]');
  }
  async function action(act,id) {
    if(act==='challenge-refresh') return load();
    if(act==='challenge-cancel') { show(); focus('#sa-challenge-title'); return; }
    if(!snapshot?.roster) return;
    if(act==='challenge-new') return editor();
    if(act==='challenge-mark') {
      const c=snapshot.challenges.find(record=>record.id===id), p=habitProgress(c,snapshot.day);
      if(!p?.canMark || p.markedToday) return;
      const result=await rpc('challenge_mark',{p_id:id,p_day:snapshot.day,p_roster:snapshot.roster});
      if(result?.id!==id || result?.day!==snapshot.day) throw Error('Сервер не подтвердил отметку. Обновите список.');
      return load('Отметка сохранена.');
    }
  }
  async function save(form,values) {
    if(!snapshot?.roster || !Object.hasOwn(habits,values.kind)) throw Error('Выберите привычку для вашей пары.');
    let request=form.dataset.request;
    if(!request) form.dataset.request=request=crypto.randomUUID();
    // Повтор сохраняет первоначальный UUID, состав пары и вид, не подменяя неясный исход другим действием.
    const kind=form.dataset.firstKind ||= values.kind;
    if(kind!==values.kind) throw Error('Сначала подтвердите или обновите список для предыдущего запроса.');
    const saved=await rpc('challenge_create',{p_id:request,p_kind:kind,p_roster:snapshot.roster});
    if(saved!==request) throw Error('Сервер не подтвердил создание. Обновите список.');
    return load('Челлендж создан.');
  }
  return {open:load,action,save,unavailable,reset:()=>{snapshot=null;}};
}
