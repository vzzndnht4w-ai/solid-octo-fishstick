import { signedKopecks } from './secureWalletBalances.js';
import { walletBalance } from './secureWallets.js';

const esc = v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const max = 9007199254740991n;
const states = Object.freeze({draft:'Черновик',pending:'На согласовании',approved:'Согласовано',rejected:'Отклонено',withdrawn:'Отозвано'});
const verbs = Object.freeze({submit:'Отправить на согласование',approve:'Согласовать',reject:'Отклонить',withdraw:'Отозвать'});
const resultText = Object.freeze({
  save:'Черновик сохранён.',submit:'Покупка отправлена партнёру.',
  approve:'Покупка согласована. Расход не записан.',reject:'Покупка отклонена.',withdraw:'Покупка отозвана.',
});

export function purchasePlanAmount(value) {
  const clean = String(value ?? '').trim();
  if (!/^\d/.test(clean)) return null;
  const amount = signedKopecks(clean);
  return amount && BigInt(amount) > 0n && BigInt(amount) <= max ? amount : null;
}

function formAmount(value) {
  const amount = BigInt(value);
  return amount/100n + ',' + String(amount%100n).padStart(2,'0');
}

export function purchasePlanActions(plan, partnerReady) {
  if (plan.mine) {
    if (plan.status === 'draft') return ['edit',...(partnerReady ? ['submit'] : []),'withdraw'];
    if (plan.status === 'pending') return ['withdraw'];
  } else if (plan.status === 'pending') return ['approve','reject'];
  return [];
}

export function createPurchasePlanScreen({root,rpc,render}) {
  let data, edit, review, pending;
  const focus = selector => root.querySelector(selector)?.focus();
  const back = '<button type="button" data-act="purchase-plan-back">К планам</button>';
  const listTitle = '<h2 id="sa-purchase-plans-title" tabindex="-1">Планы для двоих</h2>';
  const refresh = '<button type="button" data-act="purchase-plan-refresh">Обновить</button>';
  const cancel = '<button type="button" data-act="purchase-plan-cancel">Отмена</button>';

  async function call(name,args) {
    try { return await rpc(name,args); }
    catch (error) {
      if (error?.status !== 404) throw error;
      throw Object.assign(Error('Планы покупок пока не подключены. Попросите администратора обновить SQL отдельных аккаунтов.'),{status:404});
    }
  }

  const card = p => `<article><div class="sa-row"><b>${esc(p.title)}</b><b>${walletBalance(p.amount)}</b></div>
    <small>${states[p.status]} · ${p.mine ? 'Ваше предложение' : 'Предложение партнёра'}</small>
    <div class="sa-row">${(pending ? [] : purchasePlanActions(p,data.partner_ready)).map(act => {
      const title = act === 'edit' ? 'Изменить черновик' : verbs[act];
      return `<button data-act="purchase-plan-${act}" data-id="${esc(p.id)}" aria-label="${title}: ${esc(p.title)}">${title}</button>`;
    }).join('')}</div></article>`;

  function dashboard(notice = '', failed = false) {
    const active = data?.plans.filter(p => p.status === 'draft' || p.status === 'pending') ?? [];
    const history = data?.plans.filter(p => p.status !== 'draft' && p.status !== 'pending') ?? [];
    render(`<section aria-labelledby="sa-purchase-plans-title" class="sa-purchase-plans">
      <div class="sa-row">${listTitle}${refresh}</div>${back}
      <p>Планы покупок не записывают расходы и не меняют остатки.</p>
      ${failed ? '<p>Подтверждение записи не получено. Повторится то же действие, а не новая покупка.</p>'
        + '<button data-main data-act="purchase-plan-retry">Повторить запрос</button>' : ''}
      ${data?.paired ? `${data.partner_ready ? '' : '<p>Черновик можно сохранить сейчас. Чтобы отправить его, подключите партнёра.</p>'}
        ${pending ? '' : '<button data-main data-act="purchase-plan-new">Новая покупка</button>'}
        ${active.map(card).join('') || '<p>Действующих предложений пока нет.</p>'}
        ${history.length ? `<details><summary>История решений · ${history.length}</summary>${history.map(card).join('')}</details>` : ''}`
        : data ? '<p>Сначала создайте пару или присоединитесь к ней во вкладке «Общие».</p>' : ''}
      </section>`,notice);
  }

  async function load(notice = '', target = '#sa-purchase-plans-title') {
    edit = review = data = null;
    dashboard('Загружаем планы покупок…',Boolean(pending));
    const list = await call('purchase_plan_list');
    if (!list || typeof list.paired !== 'boolean' || typeof list.partner_ready !== 'boolean' ||
        !Array.isArray(list.plans) || list.plans.some(p => !p || typeof p.id !== 'string' ||
          typeof p.title !== 'string' || typeof p.mine !== 'boolean' || !Object.hasOwn(states,p.status) ||
          !Number.isInteger(p.version) || p.version < 1 || p.version > 2147483647 || typeof p.amount !== 'string' ||
          !/^[1-9]\d{0,15}$/.test(p.amount) || BigInt(p.amount) > max)) {
      throw Error('Не удалось получить планы покупок. Обновите список.');
    }
    data = list;
    dashboard(notice,Boolean(pending));
    focus(target);
  }

  function editor(plan) {
    edit = plan ? {id:plan.id,version:plan.version} : {id:crypto.randomUUID(),version:0};
    render(`<section aria-labelledby="sa-purchase-edit-title"><h2 id="sa-purchase-edit-title">${plan ? 'Изменить черновик' : 'Новая покупка'}</h2>
      <p>Черновик видите только вы, пока не отправите его на согласование.</p>
      <form data-form="purchase-plan-save"><label>Что купить<input name="title" maxlength="80" required value="${esc(plan?.title)}"></label>
      <label>Плановая сумма, ₽<input name="amount" maxlength="24" inputmode="decimal" required value="${plan ? formAmount(plan.amount) : ''}"></label>
      <button data-main>Сохранить черновик</button>${cancel}</form></section>`);
    focus('[name=title]');
  }

  function confirmAction(plan,act) {
    review = {plan,act};
    render(`<section aria-labelledby="sa-purchase-review-title"><h2 id="sa-purchase-review-title" tabindex="-1">${verbs[act]}?</h2>
      <p><b>${esc(plan.title)}</b> · ${walletBalance(plan.amount)}</p>
      <p>${act === 'submit' ? 'Партнёр увидит название и сумму покупки.' : 'Это решение не запишет расход и не изменит остаток.'}</p>
      <button data-main data-act="purchase-plan-commit">Подтвердить</button>${cancel}</section>`);
    focus('#sa-purchase-review-title');
  }

  const payload = (id,version,act,title=null,amount=null) => ({
    p_id:id,p_request:crypto.randomUUID(),p_expected:version,p_action:act,p_title:title,p_amount:amount,
  });
  async function commit(params) {
    let result;
    try {
      result = await call('purchase_plan_apply',params);
    } catch (error) {
      if (error?.status === 409) {
        pending = null;
        return load('Действие не применено. Обновили предложение; проверьте его состояние.', '[role=status]');
      }
      if (error?.status === 403) {
        pending = null;
        return load('Доступ к этому действию изменился. Проверьте список.', '[role=status]');
      }
      if (error?.status && error.status < 500) { pending = null; throw error; }
    }
    if (result?.id !== params.p_id || result?.version !== params.p_expected+1) {
      pending = params;
      edit = review = null;
      dashboard('Не удалось узнать результат запроса.',true);
      return focus('[role=status]');
    }
    pending = null;
    try { await load(resultText[params.p_action],'[role=status]'); }
    catch { throw Object.assign(Error(resultText[params.p_action] + ' Список не обновился. Нажмите «Обновить».'),
      {purchasePlanRecorded:resultText[params.p_action]}); }
  }

  async function action(act,id) {
    const key = act.replace(/^purchase-plan-/,'');
    if (key === 'refresh') return load(pending ? 'Проверьте карточку или повторите тот же запрос.' : '');
    if (key === 'retry' && pending) return commit(pending);
    if (key === 'cancel') { edit = review = null; dashboard('',Boolean(pending)); return focus('#sa-purchase-plans-title'); }
    if (pending) throw Error('Сначала повторите незавершённый запрос.');
    if (key === 'commit' && review) {
      const {plan,act:kind} = review;
      return commit(payload(plan.id,plan.version,kind));
    }
    if (key === 'new') { if (data?.paired) editor(); return; }
    const plan = data?.plans.find(p => p.id === id);
    if (!plan || !purchasePlanActions(plan,data.partner_ready).includes(key)) return;
    if (key === 'edit') editor(plan);
    else confirmAction(plan,key);
  }

  async function save(form,values) {
    if (!edit || pending) throw Error('Откройте черновик заново.');
    const title = String(values.title ?? '').trim();
    const amount = purchasePlanAmount(values.amount);
    if (!title || [...title].length > 80 || !amount) throw Error('Введите название и положительную сумму с точностью до копейки.');
    return commit(payload(edit.id,edit.version,'save',title,amount));
  }

  function reset() { data = edit = review = pending = null; }
  return {open:() => load(),action,save,reset};
}
