import {formatScheduledMinor,isScheduleRecord,scheduleAmount,scheduleCadence,scheduleInput,scheduledDates}
  from '../lib/schedule-calendar.js';

const esc = v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const dateFormatter = new Intl.DateTimeFormat('ru-RU',{year:'numeric',month:'long',day:'numeric',timeZone:'UTC'});
const time = date=>`<time datetime="${esc(date)}">${esc(dateFormatter.format(new Date(date+'T00:00:00Z')))}</time>`;
const kinds = Object.freeze({expense:'Расход',income:'Доход'});

export function createScheduleScreen({root,rpc,render,today,userId,canShare}) {
  let records=null, scope='personal', onlySubscriptions=false, mode='calendar';
  const focus=selector=>root.querySelector(selector)?.focus();
  function show(notice='') {
    const allowed = scope==='personal' || canShare();
    const rows = allowed ? records?.filter(r=>r.scope===scope && (mode==='calendar' || r.cadence==='monthly')) ?? [] : [];
    const due = mode==='calendar' ? scheduledDates(rows.filter(r=>!onlySubscriptions || r.subscription),today()) : [];
    const heading = mode==='calendar' ? 'Календарь платежей' : 'Регулярные платежи';
    const total = due.reduce((s,{row})=>{s[row.kind]+=BigInt(row.amount); return s;},{expense:0n,income:0n});
    const upcoming = ({row,date})=>`<article><b>${esc(row.title)}</b>
      <p>${time(date)} · ${kinds[row.kind]} · ${formatScheduledMinor(row.amount)}${row.subscription?' · Подписка':''}</p></article>`;
    const template = r=>`<article><b>${esc(r.title)}</b>
      <p>${kinds[r.kind]} · ${formatScheduledMinor(r.amount)} · ${r.cadence==='once'?'Один раз':'Каждый месяц'}
        ${r.subscription?' · Подписка':''}${r.paused?' · На паузе':''}</p>
      <small>${r.owner===userId()?'Вы':'Партнёр'} · ${r.cadence==='once'?'Дата:':'Первая дата:'} ${time(r.start_date)}</small>
      ${r.owner===userId()?`<div class="sa-row">
      <button data-act="schedule-edit" data-id="${esc(r.id)}" aria-label="Изменить план: ${esc(r.title)}">Изменить</button>
      <button data-act="schedule-toggle" data-id="${esc(r.id)}"
        aria-label="${r.paused?'Возобновить':'На паузу'}: ${esc(r.title)}">${r.paused?'Возобновить':'На паузу'}</button></div>`:''}</article>`;
    render(`<section aria-labelledby="sa-schedules-title"><div class="sa-row">
      <h2 id="sa-schedules-title" tabindex="-1">${heading}</h2><button data-act="schedule-refresh">Обновить</button></div>
      <button data-act="schedule-back">К планам</button>
      <div class="sa-tabs" role="group" aria-label="Область календаря">
      <button data-act="schedule-personal" aria-pressed="${scope==='personal'}">Личные планы</button>
      <button data-act="schedule-shared" aria-pressed="${scope==='shared'}">Общие планы</button></div>
      <p>${mode==='calendar'?'Это только планы. Календарь не списывает деньги и не добавляет операции. Запись расхода в журнале не закрывает план автоматически.'
        :'Здесь только ежемесячные шаблоны. Они появляются в календаре, но не проводят операции автоматически.'}</p>
      ${!allowed?'<p>Сначала создайте пару во вкладке «Общие» журнала.</p>':records?
        '<button data-main data-act="schedule-new">Добавить план</button>':''}</section>
      ${records && allowed ? (mode === 'calendar' ? `<section aria-label="Ближайшие платежи"><h2>Ближайшие 30 дней</h2>
      <div class="sa-tabs" role="group" aria-label="Виды платежей">
        <button data-act="schedule-all" aria-pressed="${!onlySubscriptions}">Все платежи</button>
        <button data-act="schedule-subscriptions" aria-pressed="${onlySubscriptions}">Подписки</button></div>
      <p>По плану: расходы ${formatScheduledMinor(total.expense)}, доходы ${formatScheduledMinor(total.income)}</p>
      ${due.map(upcoming).join('') || '<p>Предстоящих платежей нет.</p>'}</section>` : '') + `<section aria-label="Шаблоны платежей"><h2>Шаблоны</h2>${rows.map(template).join('') || '<p>Шаблонов пока нет.</p>'}</section>`:''}`,notice);
  }
  function unavailable(notice='') {
    records=null;
    show((notice?notice+' ':'')+'Календарь пока не подключён. Попросите администратора обновить SQL отдельных аккаунтов.');
    focus('[role=status]');
  }
  async function load(saved='',current=()=>true) {
    records=null; show(saved || 'Загружаем календарь…');
    if(!saved) focus('#sa-schedules-title');
    try {
      const result=await rpc('schedule_list');
      if(!current()) return;
      if(!Array.isArray(result)) throw Error('Не удалось прочитать планы. Обновите календарь.');
      records=result.filter(r=>isScheduleRecord(r) &&
        (r.scope==='personal' && r.owner===userId() || r.scope==='shared' && canShare()));
      show(saved); focus(saved?'[role=status]':'#sa-schedules-title');
    } catch (e) {
      if(!current()) return;
      if(e?.status===404) return unavailable(saved);
      if(!saved || e?.status===401) throw e;
      show(saved+' Список не обновился. Нажмите «Обновить».');
      focus('[role=status]');
    }
  }
  function editor(previous) {
    render(`<section aria-labelledby="sa-schedule-editor"><h2 id="sa-schedule-editor">${previous?'Изменить план':'Новый план'}</h2>
      <p>${scope==='shared'?'Общее. Название и сумма видны участникам пары.':'Личное. Запись видна только вам.'}</p>
      <form data-form="schedule-save" data-id="${esc(previous?.id)}">
      <label>Название платежа<input name="title" required maxlength="80" value="${esc(previous?.title)}"></label>
      <label>Вид платежа<select name="kind"><option value="expense">Расход</option><option value="income"
        ${previous?.kind==='income'?'selected':''}>Доход</option></select></label>
      <label>Сумма плана, ₽<input name="amount" required inputmode="decimal" value="${scheduleInput(previous?.amount)}"></label>
      ${mode==='monthly' ? '<input type="hidden" name="cadence" value="monthly"><p>Периодичность: каждый месяц</p>' :
        `<label>Периодичность<select name="cadence" aria-describedby="sa-schedule-month-tip">
        <option value="once">Один раз</option><option value="monthly" ${previous?.cadence==='monthly'?'selected':''}>Каждый месяц</option></select></label>`}
      <label>Дата первого платежа<input name="date" type="date" min="0001-01-01" max="9999-12-31" required
        aria-describedby="sa-schedule-month-tip" value="${esc(previous?.start_date??(mode==='monthly' && !scheduleCadence('monthly',today()) ? '' : today()))}"></label>
      <p id="sa-schedule-month-tip">У ежемесячного платежа выберите дату с 1-го по 28-е число.</p>
      <label for="sa-schedule-subscription">Подписка</label><select id="sa-schedule-subscription" name="subscription"><option value="no">Нет</option>
        <option value="yes" ${previous?.subscription?'selected':''}>Да, ежемесячный расход</option></select>
      <button data-main>Сохранить план</button><button type="button" data-act="schedule-cancel">Отмена</button>
      </form></section>`); focus('[name=title]');
  }
  const own=id=>records?.find(r=>r.id===id && r.owner===userId() && r.scope===scope && (mode==='calendar' || r.cadence==='monthly'));
  function open(originalScope,selection='calendar',current) {
    mode=selection==='monthly'?'monthly':'calendar';
    scope=originalScope==='shared'?'shared':'personal'; onlySubscriptions=false; return load('',current);
  }
  async function action(act,id,current) {
    if(act==='schedule-refresh') return load('',current);
    if(act==='schedule-cancel') { show(); focus('#sa-schedules-title'); return; }
    if(act==='schedule-personal' || act==='schedule-shared') {
      scope=act.slice(9); onlySubscriptions=false;
      if(!records) return load('',current);
      show(); focus(`[data-act=${act}]`); return;
    }
    if(!records) return;
    if(act==='schedule-all' || act==='schedule-subscriptions') {
      onlySubscriptions=act==='schedule-subscriptions'; show(); focus(`[data-act=${act}]`); return;
    }
    if(act==='schedule-new' && (scope==='personal'||canShare())) return editor();
    const previous=own(id);
    if(!previous) return;
    if(act==='schedule-edit') return editor(previous);
    if(act==='schedule-toggle') {
      const id=await rpc('schedule_set_paused',{p_id:previous.id,p_paused:!previous.paused,p_expected:previous.revision});
      if(id!==previous.id) throw Error('Сервер не подтвердил изменение. Обновите календарь.');
      return load(previous.paused?'План возобновлён.':'План на паузе.');
    }
  }
  async function save(form,values) {
    const previous=own(form.dataset.id);
    if(!records || form.dataset.id && !previous || scope==='shared' && !canShare())
      throw Error('План недоступен. Обновите календарь.');
    const title=values.title?.trim(), amount=scheduleAmount(values.amount), subscription=values.subscription==='yes';
    if(!title || [...title].length>80 || !amount || !Object.hasOwn(kinds,values.kind))
      throw Error('Укажите название, вид и положительную сумму с точностью до копейки.');
    if(mode==='monthly' && values.cadence!=='monthly' || !scheduleCadence(values.cadence,values.date))
      throw Error('Проверьте дату платежа. Для ежемесячного плана выберите число от 1 до 28.');
    if(subscription && (values.cadence!=='monthly' || values.kind!=='expense'))
      throw Error('Подпиской может быть только ежемесячный расход.');
    const id=previous?.id??(form.dataset.newId ||= crypto.randomUUID());
    const confirmed=await rpc('schedule_save',{p_id:id,p_scope:scope,p_kind:values.kind,p_title:title,
      p_amount:amount,p_start:values.date,p_cadence:values.cadence,p_subscription:subscription,p_expected:previous?.revision??null});
    if(confirmed!==id) throw Error('Сервер не подтвердил сохранение. Обновите календарь.');
    return load('План сохранён.');
  }
  return {open,action,save,unavailable,reset:()=>{records=null; scope='personal'; onlySubscriptions=false; mode='calendar';}};
}
