import { INCOME_CATEGORIES, balancesByMethod, debt, stats, inMonth, other, reservedInGoals } from '../ledger.js';
import { ic, av, esc, nameOf, feminine, money as fm, monthLabel, dayLabel, $, $$ } from '../core.js';
import widgets from '../widgets/index.js';
import { debtAgeDays, plural } from '../lib/tools.js';
import { load as loadInbox, unreadCount } from '../lib/inbox.js';
import { balanceSeries, rangeDelta, chartPoints, smoothPath } from '../lib/series.js';
import { stagger } from '../lib/motion.js';
import { startWith } from './add.js';
import { txView } from './feed.js';
import { txBadge } from '../lib/together-ui.js';
import { backupDue, backupMarks, snoozeBackup, daysSince } from '../lib/backup.js';
import { isConnected as syncOn } from '../lib/sync.js';
import { forecastWidget } from './forecast.js';
import { hiddenBlocks, orderedBlocks } from '../lib/home-blocks.js';
import { openSettingsTab } from './settings.js';

const OLD_DEBT_DAYS = 14, OLD_DEBT_MIN = 100000;
/** Мягкое напоминание, если долг висит дольше 14 дней и больше 1 000 ₽. */
export function debtNote(txs, d, today) {
  if (Math.abs(d) <= OLD_DEBT_MIN) return '';
  const days = debtAgeDays(txs, today);
  if (days == null || days <= OLD_DEBT_DAYS) return '';
  const w = Math.round(days / 7), m = Math.round(days / 30);
  const age = days < 60 ? `${w} ${plural(w, 'неделю', 'недели', 'недель')}` : `около ${m} ${plural(m, 'месяца', 'месяцев', 'месяцев')}`;
  return `<p class="debtnote" role="note">Долг висит ${age} — самое время рассчитаться</p>`;
}

// ---------- Состояние экрана между перерисовками ----------
const HIDE_KEY = 'we-hide-bal';
const PERIODS = [[7, '7 дн'], [30, '30 дн'], [90, '3 мес']];
const MON = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const CHART_H = 190, SPIKE_STEP = 3, MIN_POINTS = 7;   // высота графика; шаг «шипов» на 90 днях; минимум точек
let period = 30, resizeWatch = null;

let hiddenFallback;
const isHidden = () => { try { return hiddenFallback ?? (localStorage.getItem(HIDE_KEY) === '1'); } catch { return hiddenFallback ?? false; } };
const setHidden = (v) => { try { v ? localStorage.setItem(HIDE_KEY, '1') : localStorage.removeItem(HIDE_KEY); hiddenFallback = undefined; } catch { hiddenFallback = v; } };
const shortDate = (ymd) => `${+ymd.slice(8)} ${MON[+ymd.slice(5, 7) - 1]}`;

// ---------- Разметка ----------
/** Колокольчик «Что нового» с числом непрочитанных. */
const bell = (viewer) => {
  const n = unreadCount(loadInbox(viewer));
  return `<button class="bell" data-inbox aria-label="Что нового${n ? `: непрочитанных ${n}` : ''}">${ic('bell')}${n ? `<span class="bn" aria-hidden="true">${n > 99 ? '99+' : n}</span>` : ''}</button>`;
};

function heroHtml(all, hidden, goals) {
  const eye = `<button class="eye" data-eye aria-pressed="${hidden}" aria-label="${hidden ? 'Показать суммы на главной' : 'Скрыть суммы на главной'}">${ic(hidden ? 'eyeoff' : 'eye')}</button>`;
  if (hidden) return `<section class="hero" data-hero><div class="hl"><span>Суммы скрыты</span>${eye}</div>
    <div class="bal" aria-hidden="true">••••••</div><button class="reveal" data-reveal>Показать данные</button></section>`;
  const { card, cash } = balancesByMethod(all).joint, total = card + cash, reserved = reservedInGoals(all);
  const detail = (label, amount) => `<div><span>${label}</span><b>${fm(amount)}</b></div>`;
  const amount = fm(total - reserved);
  const availablePct = total > 0 ? Math.max(0, Math.min(100, 100 * (total - reserved) / total)) : 0;
  const goalLabel = goals.length === 1 ? 'В цели «' + esc(goals[0].name) + '»' : 'В целях';
  return `<section class="hero" data-hero aria-label="Общий баланс">
    <div class="hl"><span>${reserved ? 'Свободно в общем кошельке' : 'Общий баланс'}</span>${eye}</div>
    <div class="bal${amount.length > 12 ? ' compact' : ''}" data-bal>${amount}</div>
    ${reserved > 0 && total > 0 ? `<div class="funds" aria-hidden="true"><i style="width:${availablePct}%"></i></div>` : ''}
    ${!all.length ? '' : `<div class="breakdown">${reserved ? detail('Всего', total) + detail(goalLabel, reserved) : detail('На карте', card) + detail('Наличные', cash)}</div>`}</section>`;
}

function actionsHtml(all, d, today) {
  if (!all.length) return `<section class="first-money">
    <b>С чего начнём?</b><p>Запишите доход в личный или общий кошелёк. Если уже потратились вдвоём, добавьте покупку.</p>
    <button class="primary" data-act="income">Записать доход</button>
    <button class="linkbtn" data-act="expense">Разделить покупку</button></section>`;
  const debtor = d > 0 ? 'dinara' : 'max';
  const settlement = d ? `<p class="debtline">${esc(nameOf(debtor))} → ${esc(nameOf(other(debtor)))} <b>${fm(Math.abs(d))}</b></p>${debtNote(all, d, today)}` : '';
  return `${settlement}<div class="row home-actions">
    ${d ? '<button class="linkbtn" data-settle>Рассчитаться</button>' : '<span class="muted sm">Между вами нет долгов</span>'}
    <button class="linkbtn" data-act="transfer">${ic('swap')} Перевести</button></div>`;
}

const chartHtml = () => `<section class="panel" aria-label="Динамика общего баланса">
  <div class="ph"><h2 class="ptitle">Общий баланс</h2><div class="pseg" role="group" aria-label="Период"><i class="pill" data-pill></i>${PERIODS.map(([n, l]) => `<button type="button" data-period="${n}" class="${n === period ? 'on' : ''}" aria-pressed="${n === period}">${l}</button>`).join('')}</div></div>
  <div class="muted sm" data-change-label>Изменение за период</div><div class="cbig"><span class="cval" data-cval></span><span class="delta" data-cdelta></span></div>
  <div class="chart" data-chart></div><div class="axis" data-axis></div></section>`;

function personHtml(p, ms) {
  const spent = ms[p].personal + ms[p].sharedShare, earned = ms[p].earned, left = earned - spent, f = feminine(p);
  return `<div class="pp ${p}">
    <div class="nm">${av(p, 'sm')}${esc(nameOf(p))}</div>
    <div class="pv ${left < 0 ? 'neg' : ''}">${fm(left)}</div><div class="pl">осталось за месяц</div>
    <dl class="pm"><div><dt>заработал${f}</dt><dd class="pos">${fm(earned)}</dd></div><div><dt>потратил${f}</dt><dd>${fm(spent)}</dd></div></dl></div>`;
}

function peopleHtml(s, a) {
  const ms = stats(inMonth(s.txs, a.month));
  return `<section class="sec"><div class="row whead"><b>${esc(monthLabel(a.month))}</b><span class="mswitch"><button data-m="-1" aria-label="Предыдущий месяц">${ic('left')}</button><button data-m="1" aria-label="Следующий месяц">${ic('right')}</button></span></div>
    <div class="ppl">${personHtml('max', ms)}${personHtml('dinara', ms)}</div></section>`;
}

function recentHtml(s) {
  const last = s.txs.map((t, i) => [t, i]).sort((x, y) => y[0].date.localeCompare(x[0].date) || y[1] - x[1]).slice(0, 5).map((x) => x[0]);
  if (!last.length) return '';
  const rows = last.map((t) => {
    const v = txView(t, s.viewer);
    return `<button class="tx" data-tx="${esc(t.id)}">${v.icon}<div class="mid"><b>${esc(v.title)}</b><div class="sub">${v.sub}${txBadge(s, t)}</div></div><span class="amt ${v.cls}">${v.amt}<small>${esc(dayLabel(t.date))}</small></span></button>`;
  }).join('');
  return `<section class="sec"><div class="row whead"><b>Последние операции</b><button class="linkbtn" data-feed>Вся лента</button></div><div class="rlist">${rows}</div></section>`;
}

// ---------- Порядок блоков: цели и бюджеты, ближайшее, остальное ----------
const byId = new Map(widgets.map(w=>[w.id,w]));
function homeSections(s,a,off) {
  return orderedBlocks(s.settings,s.viewer).filter(id=>!off.includes(id)).map(id => {
    if (id === 'forecast') return forecastWidget(s,a);
    if (id === 'recent') return recentHtml(s);
    if (id === 'chart') return s.txs.length ? chartHtml() : '';
    if (id === 'people') return s.txs.length ? peopleHtml(s,a) : '';
    return byId.get(id)?.render(s,a) || '';
  }).join('');
}

// ---------- График «Динамика» ----------
function drawChart(root, s, a, st, animate) {
  const box = $('[data-chart]', root), val = $('[data-cval]', root), dl = $('[data-cdelta]', root), axis = $('[data-axis]', root);
  const full = balanceSeries(s.txs, { days: period, end: a.today() }), last = full[full.length - 1];
  val.textContent = '';
  box.classList.toggle('still', !animate);
  const empty = full.every((p) => p.value === 0);
  $('[data-change-label]', root).hidden = empty;
  if (empty) {
    st.pts = [];
    box.tabIndex = -1;
    ['role', 'aria-label', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'aria-valuetext'].forEach((n) => box.removeAttribute(n));
    box.innerHTML = '<div class="chart-empty">График появится, когда в общем балансе будут операции</div>';
    dl.hidden = true; axis.innerHTML = '';
    return;
  }
  // график начинается за день до первой операции (но не короче недели), чтобы ширина не уходила на пустые дни
  const first0 = full.findIndex((p) => p.value !== 0), view = full.slice(Math.max(0, Math.min(first0 - 1, full.length - MIN_POINTS)));
  const { pct, amount } = rangeDelta(view);
  val.textContent = (amount > 0 ? '+' : '') + fm(amount);
  dl.hidden = pct == null;
  dl.className = `delta ${amount > 0 ? 'up' : amount < 0 ? 'down' : ''}`;
  dl.textContent = pct == null ? '' : `${pct > 0 ? '+' : ''}${pct.toFixed(1).replace('.', ',')} %`;
  const W = Math.round(box.clientWidth) || 320;
  const plot = period === 90 ? view.filter((_, i) => (view.length - 1 - i) % SPIKE_STEP === 0) : view;
  const pts = st.pts = chartPoints(plot, { w: W, h: CHART_H, top: 44 });
  const line = smoothPath(pts), end = pts[pts.length - 1], first = pts[0];
  const sw = pts.length > 40 ? 1.5 : 2.4;
  const spikes = pts.map((p, i) => `<line class="ch-spike" x1="${p.x}" y1="${p.y}" x2="${p.x}" y2="${CHART_H}" stroke="url(#chS)" stroke-width="${sw}" stroke-linecap="round" style="animation-delay:${i * 14}ms"/>`).join('');
  box.tabIndex = 0;
  box.setAttribute('role', 'slider');
  box.setAttribute('aria-valuemin', 0);
  box.setAttribute('aria-valuemax', plot.length - 1);
  box.setAttribute('aria-valuenow', plot.length - 1);
  box.setAttribute('aria-label', `График общего баланса за ${period} дн.: с ${fm(view[0].value)} до ${fm(last.value)}. Стрелки влево и вправо двигают маркер`);
  const g1 = Math.round(CHART_H * 0.45), g2 = Math.round(CHART_H * 0.72);   // две линии сетки для масштаба
  box.innerHTML = `<svg viewBox="0 0 ${W} ${CHART_H}" aria-hidden="true">
    <defs><linearGradient id="chA" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="st-a1"/><stop offset="1" class="st-a0"/></linearGradient>
    <linearGradient id="chS" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${CHART_H}"><stop offset="0" class="st-s1"/><stop offset="1" class="st-s0"/></linearGradient></defs>
    <g class="ch-grid"><line x1="0" x2="${W}" y1="${g1}" y2="${g1}"/><line x1="0" x2="${W}" y1="${g2}" y2="${g2}"/></g>${spikes}<path class="ch-area" fill="url(#chA)" d="${line} L${end.x} ${CHART_H} L${first.x} ${CHART_H}Z"/><path class="ch-line" d="${line}" pathLength="1"/>
    <g class="ch-mk"><line class="ch-mkl" y2="${CHART_H}"/><circle class="ch-glow" r="13"/><circle class="ch-dot" r="6"/></g></svg><div class="ctip"></div>`;
  place(box, pts[pts.length - 1]);
  axis.innerHTML = [0, 1, 2, 3].map((k) => `<span>${shortDate(plot[Math.round((k * (plot.length - 1)) / 3)].date)}</span>`).join('');
}

function place(box, p) {
  $$('.ch-glow,.ch-dot', box).forEach((c) => { c.setAttribute('cx', p.x); c.setAttribute('cy', p.y); });
  const l = $('.ch-mkl', box);
  l.setAttribute('x1', p.x); l.setAttribute('x2', p.x); l.setAttribute('y1', p.y);
}

/** Движение пальцем, мышью или стрелками по графику: маркер, сумма и дата. */
function bindScrub(root, st) {
  const box = $('[data-chart]', root);
  let down = false, idx = -1;   // -1: маркер ещё не двигали, стрелки стартуют с последней точки
  const showAt = (p) => {
    place(box, p);
    const tip = $('.ctip', box), half = tip.offsetWidth / 2;
    tip.innerHTML = `${esc(fm(p.value))}<small>${esc(shortDate(p.date))}</small>`;
    tip.style.left = `${Math.max(half, Math.min(box.clientWidth - half, p.x))}px`;
    tip.style.opacity = 1;
    box.setAttribute('aria-valuenow', st.pts.indexOf(p));
    box.setAttribute('aria-valuetext', `${shortDate(p.date)}: ${fm(p.value)}`);
  };
  const reset = () => {
    const tip = $('.ctip', box);
    if (!tip || !st.pts.length) return;
    tip.style.opacity = 0;
    idx = -1;
    place(box, st.pts[st.pts.length - 1]);
    box.setAttribute('aria-valuenow', st.pts.length - 1);
    box.removeAttribute('aria-valuetext');
  };
  const scrub = (e) => {
    if (!st.pts.length) return;
    const x = e.clientX - box.getBoundingClientRect().left;
    const p = st.pts.reduce((b, c) => (Math.abs(c.x - x) < Math.abs(b.x - x) ? c : b));
    idx = st.pts.indexOf(p);
    showAt(p);
  };
  box.onpointerdown = (e) => { down = true; box.setPointerCapture?.(e.pointerId); scrub(e); };
  box.onpointermove = (e) => { if (down || e.pointerType === 'mouse') scrub(e); };
  box.onpointerup = box.onpointercancel = () => { down = false; reset(); };
  box.onpointerleave = () => { if (!down) reset(); };
  box.onkeydown = (e) => {   // стрелки двигают маркер, Home/End — к краям
    if (!st.pts.length) return;
    if (idx < 0) idx = st.pts.length - 1;
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
    if (e.key === 'Home') idx = 0;
    else if (e.key === 'End') idx = st.pts.length - 1;
    else if (step) idx = Math.max(0, Math.min(st.pts.length - 1, idx + step));
    else return;
    e.preventDefault();
    showAt(st.pts[idx]);
  };
  box.onblur = reset;
}

function bindChart(root, s, a, fresh) {
  const st = { pts: [] }, box = $('[data-chart]', root), pill = $('[data-pill]', root);
  const movePill = () => {
    const on = $('.pseg .on', root);
    pill.style.transform = `translateX(${on.offsetLeft}px)`;
    pill.style.width = `${on.offsetWidth}px`;
  };
  movePill();
  requestAnimationFrame(() => pill.classList.add('ready'));
  document.fonts?.ready.then(() => pill.isConnected && movePill());
  $$('[data-period]', root).forEach((b) => (b.onclick = () => {
    period = +b.dataset.period;
    $$('[data-period]', root).forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
    movePill();
    drawChart(root, s, a, st, true);
  }));
  drawChart(root, s, a, st, fresh);
  bindScrub(root, st);
  resizeWatch?.disconnect();
  let width = box.clientWidth;
  resizeWatch = new ResizeObserver(() => {
    if (!box.isConnected) return resizeWatch.disconnect();
    if (Math.abs(box.clientWidth - width) < 2) return;
    width = box.clientWidth;
    movePill();
    drawChart(root, s, a, st, false);
  });
  resizeWatch.observe(box);
}

// ---------- Герой, люди ----------
function bindHero(root, s, a) {
  const toggle = () => {
    setHidden(!isHidden());
    a.render();
    $('[data-eye]', root)?.focus({ preventScroll: true });
  };
  $('[data-eye]', root).onclick = toggle;
  const reveal = $('[data-reveal]', root);
  if (reveal) reveal.onclick = toggle;
  $$('[data-act]', root).forEach((b) => (b.onclick = () => {
    const type = b.dataset.act;
    const preset = type === 'income' ? { category: INCOME_CATEGORIES[0] } : type === 'expense' ? { scope: 'shared' } : {};
    startWith({ type, ...preset }, s);
    a.go('add', { keepDraft: true });
  }));
  const st = $('[data-settle]', root);
  if (st) st.onclick = () => {
    const d = debt(s.txs); if (!d) return;
    const from = d > 0 ? 'dinara' : 'max', to = other(from);
    a.store.add({ type: 'transfer', amount: Math.abs(d), from, to, fromMethod: 'card', toMethod: 'card', date: a.today(), note: 'Взаиморасчёт', hidden: false });
    a.toast('Долг погашен');
  };
}

export default {
  render(s, a) {
    const all = s.txs, d = debt(all);
    const bm = backupMarks(), ago = daysSince(bm.last);
    const off = hiddenBlocks(s.settings, s.viewer);   // блоки, которые человек скрыл в настройках
    const backup = backupDue({ txCount: all.length, ...bm, synced: syncOn() }) ? `<div class="tip btip"><span class="tile">${ic('download')}</span><div><b>Сохраните резервную копию</b><br><span class="muted">Все данные лежат только на этом телефоне. ${ago == null ? 'Копий ещё не было.' : `Последняя копия: ${ago} ${plural(ago, 'день', 'дня', 'дней')} назад.`}</span><div class="btip-act"><button class="linkbtn" data-backup>Сохранить копию</button><button class="linkbtn later" data-backup-later>Позже</button></div></div></div>` : '';
    const hidden = isHidden();
    // В скрытом режиме денежные данные не попадают в DOM, включая доступные подписи графика.
    const pending = s.requests.some(x=>x.author!==s.viewer);
    const purchases = s.pairPlans.some(x=>x.kind==='approval' && x.status==='waiting' && x.author!==s.viewer);
    const details = hidden ? '' : `${actionsHtml(all, d, a.today())}
      ${pending ? '<button class="ghost" data-home-open="manage">Проверить запрос на изменение данных</button>' : ''}
      ${purchases ? '<button class="ghost" data-home-open="pair">Согласовать покупки</button>' : ''}
      ${homeSections(s,a,off)}`;
    return `<div class="home stack"><div class="top"><h1 class="wordmark">Мы</h1><div class="topr">${bell(s.viewer)}<button class="pair-switch" data-switch aria-label="Сменить пользователя. Сейчас ${esc(nameOf(s.viewer))}">${av(s.viewer)}${av(other(s.viewer))}</button></div></div>
    ${heroHtml(all, hidden, s.goals)}${backup}${details}
    <button type="button" class="homecfg" data-homecfg>Настроить главную${off.length ? ` · скрыто: ${off.length}` : ''}</button></div>`;
  },
  bind(root, s, a) {
    const fresh = root.dataset.fresh === '1';   // анимации — только при первом показе экрана, не при перерисовках
    delete root.dataset.fresh;
    resizeWatch?.disconnect();
    bindHero(root, s, a);
    $$('[data-home-open]',root).forEach(b=>b.onclick=()=>a.go(b.dataset.homeOpen));
    if ($('[data-chart]', root)) bindChart(root, s, a, fresh);
    $('[data-homecfg]', root).onclick = () => { openSettingsTab('view'); a.go('settings'); };
    $('[data-inbox]', root).onclick = () => a.go('inbox');
    const bk = $('[data-backup]', root);
    if (bk) { bk.onclick = () => a.go('data'); $('[data-backup-later]', root).onclick = () => { snoozeBackup(); a.render(); }; }
    $$('[data-tx]', root).forEach((b) => (b.onclick = () => a.openTx(b.dataset.tx)));
    const all = $('[data-feed]', root);
    if (all) all.onclick = () => a.go('feed');
    const off = hiddenBlocks(s.settings, s.viewer);
    if (!isHidden()) widgets.forEach((w) => !off.includes(w.id) && w.bind && w.bind(root, s, a));
    const forecastLink = $('[data-plan-go="forecast"]', root);
    if (forecastLink) forecastLink.onclick = () => a.go('forecast');
    if (fresh) stagger(root, '.home>*');
  },
};
