import {ic} from '../icons.js';

const esc = v => String(v ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const validUuid = v => typeof v === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v);
const validTime = v => typeof v === 'string' && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(v);
const validToken = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const clean = v => String(v ?? '').trim();
const length = v => Array.from(v).length;
const lines = v => esc(v).replaceAll('\n','<br>');
const fmt = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'});
const prompts = [
  'Какая трата тебя недавно порадовала, а какая оставила неприятный осадок?',
  'Что мы делаем с деньгами хорошо, и за что ты нас хвалишь?',
  'Какую общую цель хочется приблизить в этом месяце?',
  'Что в нашем быту мы могли бы упростить, чтобы тратить меньше сил и денег?',
  'Как бы ты хотел(а) отмечать важные события: подарки, ужины, поездки?',
  'Что помогает нам спокойно говорить о деньгах?',
];

export function validFinancialDate(value) {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000')) return false;
  const d = new Date(value+'T00:00:00Z');
  return Number.isFinite(+d) && d.toISOString().slice(0,10) === value;
}

export function financialDateQuestion(value) {
  if (!validFinancialDate(value)) return prompts[0];
  const d = new Date(value+'T00:00:00Z'), day = (d.getUTCDay()+6)%7;
  const week = Math.floor((+d / 86400000 - day) / 7);
  return prompts[(week%prompts.length + prompts.length)%prompts.length];
}

function validNote(v, mine) {
  return v && typeof v.answer === 'string' && typeof v.thanks === 'string'
    && (clean(v.answer) || clean(v.thanks)) && length(v.answer)<=600 && length(v.thanks)<=600
    && (!mine || validUuid(v.revision));
}
export function normalizeFinancialDate(value) {
  if (!value || !Array.isArray(value.meetings) || value.meetings.length > 20) return null;
  if (value.pair_version === null && !value.meetings.length) return {pairVersion:null,meetings:[]};
  if (!validToken(value.pair_version)) return null;
  const ids = new Set(), meetings = [];
  for (const row of value.meetings) {
    if (!row || !validUuid(row.id) || ids.has(row.id) || !validUuid(row.revision)
      || typeof row.own !== 'boolean' || typeof row.cancelled !== 'boolean' || typeof row.partner_ready !== 'boolean'
      || !validFinancialDate(row.date) || !validTime(row.time) || typeof row.agenda !== 'string' || length(row.agenda)>600
      || (row.mine !== null && !validNote(row.mine,true)) || (row.partner !== null && !validNote(row.partner,false))) return null;
    ids.add(row.id);
    // Do not render partner text without the server's mutual-reveal state, even in a malformed reply.
    const note = x => ({answer:x.answer,thanks:x.thanks});
    meetings.push({id:row.id,revision:row.revision,own:row.own,cancelled:row.cancelled,date:row.date,time:row.time,agenda:row.agenda,
      mine:row.mine ? {...note(row.mine),revision:row.mine.revision} : null, partnerReady:row.partner_ready,
      partner:row.mine && row.partner_ready && row.partner ? note(row.partner) : null});
  }
  return {pairVersion:value.pair_version,meetings};
}

export function createFinancialDateScreen({root,rpc,render,today,available,userId}) {
  let tab = 'meeting', state = null, boundUser = null;
  const focus = selector => root.querySelector(selector)?.focus();
  const heading = () => `<div class="sa-row"><h2 id="sa-date-title" class="dt-h" tabindex="-1">${ic('heart')} Финансовое свидание</h2><button type="button" class="linkbtn" data-act="financial-date-back">К планам</button></div>`;
  const safe = () => Boolean(available() && boundUser && userId() === boundUser);
  const loaded = () => safe() && state?.pairVersion;
  const titleAt = meeting => fmt.format(new Date(meeting.date+'T00:00:00Z'))+' · '+meeting.time;
  const noteHtml = (label,note,style) => `<div class="dt-theirs sa-date-note ${style}"><h3>${label}</h3>
    ${note.answer ? `<p><b>Ответ:</b> ${lines(note.answer)}</p>` : ''}
    ${note.thanks ? `<p><b>Благодарность:</b> ${lines(note.thanks)}</p>` : ''}</div>`;
  function row(meeting) {
    const id = meeting.id, status = meeting.cancelled ? '<p>Встреча отменена.</p>' : '';
    return `<section class="card dt-hist sa-date-card" aria-labelledby="sa-date-${id}"><h3 id="sa-date-${id}">${esc(titleAt(meeting))}</h3>
      ${status}${meeting.agenda ? `<p class="sa-date-note"><b>Повестка:</b> ${lines(meeting.agenda)}</p>` : ''}
      <p class="dt-q"><b>Вопрос недели.</b> ${esc(financialDateQuestion(meeting.date))}</p>
      ${meeting.mine ? noteHtml('Мои заметки',meeting.mine,'max') : ''}
      ${meeting.partner ? noteHtml('Заметки партнёра',meeting.partner,'dinara')
        : meeting.partnerReady ? '<p>Партнёр уже ответил. Ответ откроется после сохранения ваших заметок.</p>'
        : '<p>Партнёр ещё думает.</p>'}
      ${meeting.cancelled ? '' : `<div class="sa-head-actions">
        <button type="button" data-main data-act="financial-date-note" data-id="${id}" aria-label="${meeting.mine ? 'Изменить' : 'Добавить'} мои заметки: ${esc(titleAt(meeting))}">${meeting.mine ? 'Изменить заметки' : 'Мои заметки'}</button>
        ${meeting.own ? `<button type="button" data-act="financial-date-edit" data-id="${id}" aria-label="Изменить встречу: ${esc(titleAt(meeting))}">Изменить встречу</button>
          <button type="button" data-act="financial-date-cancel" data-id="${id}" aria-label="Отменить встречу: ${esc(titleAt(meeting))}">Отменить встречу</button>` : ''}
      </div>`}</section>`;
  }
  function show(notice = '', target = '#sa-date-title') {
    const pair = loaded();
    const meetings = pair ? state.meetings.filter(m => tab === 'history' || (!m.cancelled && m.date >= today())) : [];
    if (tab === 'meeting') meetings.reverse();
    const tabs = `<div class="seg dt-tabs" role="group" aria-label="Раздел свидания"><button type="button"
       class="${tab === 'meeting' ? 'on' : ''}" aria-pressed="${tab === 'meeting'}" data-act="financial-date-meeting">Свидание</button>
       <button type="button" class="${tab === 'history' ? 'on' : ''}" aria-pressed="${tab === 'history'}" data-act="financial-date-history">История</button></div>`;
    render(`<div class="stack dt-stack"><section>${heading()}
      <p>Раз в неделю, 5–10 минут вдвоём. Обсудите планы, ответьте на вопрос недели и напишите друг другу благодарность.</p>
      ${pair ? tabs + '<div class="sa-head-actions"><button type="button" data-main data-act="financial-date-new">Назначить встречу</button><button type="button" data-act="financial-date-refresh">Обновить</button></div>'
        : safe() && state?.pairVersion === null ? '<p>Подключите второго участника в общем журнале. Личные операции здесь не используются.</p>'
        : ''}</section>
      ${pair && tab === 'history' ? '<p>До 20 встреч с самыми поздними датами.</p>' : ''}
      ${pair ? meetings.map(row).join('') || `<section><p>${tab === 'history' ? 'История пока пуста.' : 'Ближайших встреч пока нет. Назначьте первую.'}</p></section>` : ''}
      </div>`,notice);
    if (target) focus(target);
  }
  function unavailable() {
    state = null;
    render(`<section>${heading()}<p>Финансовое свидание пока недоступно.</p>
      <button type="button" data-act="financial-date-refresh">Проверить подключение</button></section>`);
    focus('#sa-date-title');
  }
  async function load(notice = '') {
    if (!safe()) return unavailable();
    const intended = boundUser;
    state = null;
    show('Загружаем встречи…',null);
    try {
      const fresh = normalizeFinancialDate(await rpc('financial_date_list'));
      if (userId() !== intended || boundUser !== intended) return;
      if (!fresh) throw Error('Не удалось проверить встречи. Обновите список.');
      state = fresh;
      show(notice,notice ? '[role=status]' : '#sa-date-title');
    } catch (error) {
      if (error?.code === 'PGRST202' || error?.status === 404 || !available()) return unavailable();
      render(`<section>${heading()}<button type="button" data-act="financial-date-refresh">Обновить</button></section>`);
      throw error;
    }
  }
  function appointmentForm(m) {
    render(`<section class="card dt-card sa-date-card">${heading()}<h3>${m ? 'Изменить встречу' : 'Назначить встречу'}</h3>
      <p>Укажите общее для вас местное время. Приложение не отправляет приглашения и напоминания. Повестку увидит партнёр.</p>
      <form data-form="financial-date-save" data-id="${m?.id ?? ''}">
        <label>Дата встречи<input type="date" name="date" value="${esc(m?.date ?? today())}" required></label>
        <label>Время встречи<input type="time" name="time" value="${esc(m?.time ?? '')}" required></label>
        <label>Повестка<textarea name="agenda" rows="3" maxlength="600" placeholder="Что хотите обсудить?">${esc(m?.agenda ?? '')}</textarea></label>
        <button data-main>Сохранить встречу</button><button type="button" data-act="financial-date-form-back">Отмена</button>
      </form></section>`);
    focus('[name=date]');
  }
  function noteForm(m) {
    render(`<section class="card dt-card sa-date-card">${heading()}<h3>Мои заметки</h3>
      <p>Партнёр увидит ваши заметки только после того, как сохранит свои. Личный журнал здесь не используется.</p>
      <p class="dt-q">${esc(financialDateQuestion(m.date))}</p>
      <form data-form="financial-date-note" data-id="${m.id}">
        <label>Что отвечаю я<textarea name="answer" rows="4" maxlength="600" placeholder="Пара фраз, как получится">${esc(m.mine?.answer ?? '')}</textarea></label>
        <label>Благодарность<textarea name="thanks" rows="4" maxlength="600" placeholder="За что хочется сказать спасибо?">${esc(m.mine?.thanks ?? '')}</textarea></label>
        <button data-main>Сохранить заметки</button><button type="button" data-act="financial-date-form-back">Отмена</button>
      </form></section>`);
    focus('[name=answer]');
  }
  async function committed(action, args, notice) {
    const confirmed = await rpc(action,args);
    if (confirmed !== args.p_id) throw Error('Сохранение не подтверждено. Повторите запись из той же формы.');
    try { await load(notice); }
    catch (error) { throw Object.assign(Error('Изменение сохранено, но список не обновился. Нажмите «Обновить».',{cause:error}),{financialDateRecorded:true}); }
  }
  function find(id) { return loaded() ? state.meetings.find(m => m.id === id) : null; }
  async function action(act,id) {
    if (act === 'financial-date-refresh') return open();
    if (act === 'financial-date-form-back') return show();
    if (!loaded()) return;
    if (act === 'financial-date-history' || act === 'financial-date-meeting') {
      tab = act.endsWith('history') ? 'history' : 'meeting';
      return show('',`[data-act=${act}]`);
    }
    if (act === 'financial-date-new') return appointmentForm();
    const m = find(id);
    if (!m || m.cancelled) return;
    if (act === 'financial-date-note') return noteForm(m);
    if (act === 'financial-date-edit' && m.own) return appointmentForm(m);
    if (act === 'financial-date-cancel' && m.own && confirm('Отменить встречу? Заметки останутся в истории.')) {
      tab = 'history';
      return committed('financial_date_cancel',{p_id:m.id,p_pair_version:state.pairVersion,p_expected:m.revision},'Встреча отменена.');
    }
  }
  async function save(form,values) {
    if (!loaded()) throw Error('Сначала подтвердите доступ к встречам. Обновите список.');
    const m = form.dataset.id ? find(form.dataset.id) : null;
    if (form.dataset.id && (!m || m.cancelled)) throw Error('Встреча недоступна. Обновите список.');
    if (form.dataset.form === 'financial-date-save') {
      const agenda = clean(values.agenda);
      if (m && !m.own) throw Error('Менять встречу может её создатель.');
      if (!validFinancialDate(values.date) || !validTime(values.time) || length(agenda)>600) throw Error('Проверьте дату, время и повестку.');
      if (values.date < today()) tab = 'history';
      return committed('financial_date_save',{p_id:m?.id ?? (form.dataset.newId ||= crypto.randomUUID()),
        p_pair_version:state.pairVersion,p_date:values.date,p_time:values.time,p_agenda:agenda,
        p_expected:m?.revision ?? null},'Встреча сохранена.');
    }
    if (m && form.dataset.form === 'financial-date-note') {
      const answer = clean(values.answer), thanks = clean(values.thanks);
      if ((!answer && !thanks) || length(answer)>600 || length(thanks)>600) throw Error('Напишите ответ или записку до 600 символов.');
      return committed('financial_date_note',{p_id:m.id,p_pair_version:state.pairVersion,p_answer:answer,
        p_thanks:thanks,p_expected:m.mine?.revision ?? null},'Заметки сохранены.');
    }
  }
  async function open() {
    const person = userId();
    if (boundUser !== person) { tab = 'meeting'; state = null; }
    boundUser = person;
    return load();
  }
  return {open,action,save,unavailable,reset:() => { tab = 'meeting'; state = null; boundUser = null; }};
}
