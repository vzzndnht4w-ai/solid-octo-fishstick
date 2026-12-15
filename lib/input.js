import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, parseMoney, validate } from '../ledger.js';
import { esc, money, $, $$ } from '../core.js';
import { needsApproval } from './pair.js';

// Дроби в целых числах, округляем только конечный результат.
export function calculate(raw) {
  const expr = raw.replace(/\s/g, '').replaceAll(',', '.').replaceAll('×', '*').replaceAll('÷', '/').replaceAll('−', '-');
  if (expr.length > 128 || !/^\d+(?:\.\d+)?(?:[+*/-]\d+(?:\.\d+)?)*$/.test(expr)) return null;
  let n = 0n, d = 1n, x = 0n, y = 1n;
  for (const [, op, whole, frac = ''] of ('+' + expr).matchAll(/([+*/-])(\d+)(?:\.(\d+))?/g)) {
    const a = BigInt(whole + frac), b = 10n ** BigInt(frac.length);
    if (op === '*') { x *= a; y *= b; }
    else if (op === '/') { if (!a) return null; x *= b; y *= a; }
    else {
      n = n * y + x * d; d *= y;
      x = op === '+' ? a : -a; y = b;
    }
  }
  const cents = ((n * y + x * d) * 200n + d * y) / (2n * d * y);
  return cents > 0n && cents < 100000000000000n ? Number(cents) : null;
}

export function readAmount(text) {
  const amount = /\d+(?:[ \u00a0]\d{3})*(?:[.,]\d{1,2})?/;
  const lines = text.split(/[\r\n]/);
  const preferred = lines.find(l => /итого|к оплате|сумма/i.test(l) && amount.test(l))
    || lines.find(l => /₽|руб|rub/i.test(l)) || text;
  return parseMoney(preferred.match(amount)?.[0] || '');
}

export function splitExpense(tx, parts) {
  const used = new Set([tx.category]);
  const first = { ...tx }, list = [first];
  for (const part of parts) {
    if (!part.category || used.has(part.category)) throw Error('Выберите разные категории');
    used.add(part.category);
    const amount = parseMoney(part.sum);
    if (!amount || amount >= first.amount) throw Error('Оставьте положительную сумму в основной категории');
    first.amount -= amount;
    const { photo, receipt, ...rest } = tx;
    list.push({ ...rest, category: part.category, amount });
  }
  return list;
}

function cells(line, sep) {
  let quote = false, value = '';
  const row = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') {
      if (quote && line[i+1] === '"') { value += '"'; i++; }
      else quote = !quote;
    } else if (line[i] === sep && !quote) { row.push(value.trim()); value = ''; }
    else value += line[i];
  }
  if (quote) throw Error('Проверьте кавычки и переносы строк в CSV');
  return [...row, value.trim()];
}

export function statement(input, viewer) {
  const [head = '', ...data] = input.trim().split(/\r?\n/).filter(l => l.trim());
  const sep = head.includes(';') ? ';' : head.includes('\t') ? '\t' : ',';
  const names = cells(head.toLowerCase(), sep);
  const find = (...keys) => keys.map(k => names.indexOf(k)).find(i => i >= 0);
  const dateCol = find('дата операции','дата','дата платежа','date');
  const amountCol = find('сумма платежа','сумма','сумма операции','amount');
  const currency = amountCol === names.indexOf('сумма платежа') ? find('валюта платежа','валюта','currency') : find('валюта операции','валюта','currency');
  const cat = find('категория','category'), desc = find('описание','заметка','назначение платежа','description');
  const status = find('статус','status'), kind = find('тип','type');
  if (amountCol == null || dateCol == null) throw Error('В первой строке нужны заголовки «Дата» и «Сумма»');
  if (data.length > 2000) throw Error('Выберите выписку до 2 000 строк');
  const rows = [];
  for (const line of data) {
    const c = cells(line, sep);
    if (c.length !== names.length || (c[currency] && !/^(руб\.?|₽|rub|rur|643)$/i.test(c[currency]))) continue;
    if (c[status] && !/^(ok|success|исполнено|успешно|проведено)$/i.test(c[status])) continue;
    if (c[kind] && !/^(доход|расход|income|expense)$/i.test(c[kind])) continue;
    const date = c[dateCol].split(/[T ]/)[0].replace(/^(\d\d)\.(\d\d)\.(\d{4})$/, '$3-$2-$1');
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) continue;
    const raw = c[amountCol].replace(/\s/g, '').replace('−','-').replace(/(₽|руб\.?|rub)$/i,'');
    if (!/^[+-]?\d+(?:[.,]\d{1,2})?$/.test(raw)) continue;
    const amount = parseMoney(raw.replace(/^[+-]/, ''));
    const expense = raw.startsWith('-') || /^(expense|расход)$/i.test(c[kind]);
    const cats = expense ? EXPENSE_CATEGORIES : INCOME_CATEGORIES;
    const category = cats.includes(c[cat]) ? c[cat] : 'Другое';
    const tx = { date, person: viewer, method:'card', category, amount, note: (c[desc] || c[cat] || '').slice(0,200),
      ...(expense ? { type:'expense', paidFrom:viewer, scope:'personal' } : { type:'income', wallet:viewer }) };
    if (!validate(tx).length) rows.push(tx);
  }
  return { rows, skipped:data.length - rows.length };
}

const key = (s,d) => s.viewer + '-' + d.type;
const cats = (s,d) => [...(d.type === 'expense' ? EXPENSE_CATEGORIES : INCOME_CATEGORIES), ...(s.categories[d.type] || [])];
const favorites = (s,d) => cats(s,d).filter(c => s.settings.favorites?.[key(s,d)]?.includes?.(c));
const partsOf = d => d.type === 'expense' && !d.editId ? d.parts || [] : [];
const photoOK = value => /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(value);

export function renderTools(d,s) {
  const transfer = d.type === 'transfer', parts = partsOf(d);
  const partRows = parts.map((p,i) => `<div class="it-part">
    <select data-part="${i}" aria-label="Категория части ${i+1}">${cats(s,d).map(c=>`<option ${c === p.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
    <input data-sum="${i}" inputmode="decimal" value="${esc(p.sum)}" placeholder="0" aria-label="Сумма части ${i+1}">
    <button class="chip" data-drop="${i}" aria-label="Убрать часть ${i+1}">×</button></div>`).join('');
  return `<details class="input-tools" ${d.toolsOpen || parts.length ? 'open' : ''}>
    <summary>Калькулятор, голос и чек${d.photo ? ' · Фото' : ''}</summary>
    <div class="it-row"><input id="it-calc" aria-label="Вычисление" placeholder="120 + 350 / 2" maxlength="128"><button class="chip" data-it="calc">Вычислить</button></div>
    <div class="chips">
      <button class="chip" data-it="voice">Голос</button>
      <button class="chip" data-it="ocr">Сумма со скриншота</button>
      <button class="chip" data-it="attach">Фото чека</button>
      <input hidden type="file" id="it-file" accept="image/*">
    </div>
    <div class="muted sm">Голос может обрабатываться сервисом браузера. Для распознавания изображения загружается Tesseract, обработка на устройстве. Прикреплённое фото хранится в сжатом виде и синхронизируется с операцией. Проверьте сумму перед записью.</div>
    ${photoOK(d.photo) ? `<img alt="Чек" src="${d.photo}"><button class="chip" data-it="remove">Убрать фото</button>` : ''}
    ${transfer ? '' : `<button class="ghost" data-it="favorite">${favorites(s,d).includes(d.category) ? 'Убрать из избранного' : 'В избранное'} · ${esc(d.category)}</button>`}
    ${d.type === 'expense' && !d.editId ? `<button class="ghost" data-it="split">Разделить чек по категориям</button>
      ${partRows}${parts.length ? '<output id="it-rest"></output><small>Каждая часть запишется отдельно. Доли округляются по каждой категории. Фото и QR останутся у первой записи.</small>' : ''}` : ''}
    <div role="status" id="it-status"></div>
  </details>`;
}

async function compress(file) {
  const image = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  try {
    for (let size = 960; size >= 240; size = Math.floor(size * .8)) {
      const k = Math.min(1, size / Math.max(image.width, image.height));
      canvas.width = Math.max(1, image.width * k); canvas.height = Math.max(1, image.height * k);
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      const photo = canvas.toDataURL('image/jpeg',.72);
      if (photoOK(photo) && photo.length < 39000) return photo;
    }
  } finally { image.close(); }
  throw Error('Не удалось уменьшить фото');
}

async function recognize(file) {
  const { default: engine } = await import('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.esm.min.js');
  const worker = await engine.createWorker('rus');
  try { return (await worker.recognize(file)).data.text; }
  finally { await worker.terminate(); }
}

export function bindTools(root,s,a,d,readForm) {
  const box = $('.input-tools', root);
  const el = selector => $(selector, box);
  const status = text => { if (box.isConnected) el('#it-status').textContent = text; };
  const button = (id,fn) => { const b = el('[data-it="' + id + '"]'); if (b) b.onclick = () => { readForm(); fn(); }; };
  const redraw = () => { d.toolsOpen = true; a.render(); };
  box.ontoggle = () => { if (box.isConnected) d.toolsOpen = box.open; };
  const setAmount = amount => {
    if (!box.isConnected) return;
    if (!amount) return status('Сумму не удалось определить. Введите вручную.');
    const input = $('#f-amount', root);
    input.value = (amount / 100).toFixed(2).replace('.', ',');
    input.dispatchEvent(new Event('input'));
    status('Сумма ' + money(amount) + '. Проверьте перед записью.');
  };
  button('calc', () => setAmount(calculate(el('#it-calc').value)));
  el('#it-calc').onkeydown = event => {
    if (event.key === 'Enter') { event.preventDefault(); setAmount(calculate(event.target.value)); }
  };
  button('voice', () => {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) return status('В этом браузере нет распознавания речи. Используйте диктовку клавиатуры.');
    if (!confirm('Браузер может отправить аудио своему сервису. Продолжить?')) return;
    const voice = new Recognition();
    voice.lang = 'ru-RU';
    voice.onresult = e => {
      if (!box.isConnected) return;
      const text = e.results[0][0].transcript;
      const amount = readAmount(text);
      if (!amount) return status('Не нашли сумму в «' + text + '». Попробуйте ещё раз.');
      const cat = cats(s,d).find(c => text.toLowerCase().includes(c.toLowerCase()));
      if (cat && d.type !== 'transfer') d.category = cat;
      setAmount(amount);
      if (cat) redraw();
      a.toast('Проверьте сумму ' + money(amount));
    };
    voice.onerror = () => status('Не удалось записать голос. Проверьте разрешение на микрофон.');
    try { voice.start(); status('Скажите сумму, например «Продукты 450 рублей»'); }
    catch { status('Диктовка недоступна'); }
  });
  const file = el('#it-file');
  button('ocr', () => {
    if (!confirm('Загрузить модуль Tesseract и русский словарь через интернет? Распознавание займёт некоторое время.')) return;
    file.dataset.mode = 'ocr'; file.click();
  });
  button('attach', () => { file.dataset.mode = 'photo'; file.click(); });
  button('remove', () => { d.photo = null; redraw(); });
  file.onchange = async () => {
    const f = file.files[0], mode = file.dataset.mode;
    file.value = '';
    if (!f) return;
    if (f.size > 12 * 1024 * 1024) return status('Выберите изображение до 12 МБ');
    const save = $('#f-save',root);
    save.disabled = true;
    try {
      if (mode === 'ocr') {
        status('Читаем изображение…');
        setAmount(readAmount(await recognize(f)));
      } else {
        const photo = await compress(f);
        if (!box.isConnected) return;
        readForm(); d.photo = photo; redraw();
      }
    } catch { status(mode === 'ocr' ? 'Проверьте интернет или введите сумму вручную.' : 'Не удалось прочитать фото. Выберите JPEG или PNG.'); }
    finally { save.disabled = false; }
  };

  if (d.type !== 'transfer') {
    const fav = favorites(s,d);
    const category = $('.choose-category',root);
    if (category && fav.length) {
      category.querySelector('summary').insertAdjacentHTML('afterend',
        `<div class="it-favorites chips">${fav.map(c => `<button data-fav="${esc(c)}" class="chip">${esc(c)}</button>`).join('')}</div>`);
      $$('[data-fav]',category).forEach(b => b.onclick = () => { readForm(); d.category = b.dataset.fav; a.render(); });
    }
    button('favorite', () => {
      d.toolsOpen = true;
      a.store.mutate(st => {
        st.settings.favorites ||= {};
        st.settings.favorites[key(s,d)] = fav.includes(d.category) ? fav.filter(c=>c!==d.category) : [...fav,d.category];
      });
      a.toast(fav.includes(d.category) ? 'Убрано из избранного' : 'В начале списка категорий');
    });
  }

  button('split', () => {
    const next = cats(s,d).find(c => c !== d.category && !partsOf(d).some(p => p.category === c));
    if (!next) return status('Все категории уже указаны');
    d.parts ||= []; d.parts.push({ category:next, sum:'' }); redraw();
  });
  const rest = () => {
    if (!el('#it-rest')) return;
    const amount = parseMoney($('#f-amount',root).value) || 0;
    const left = amount - partsOf(d).reduce((sum,p)=>sum+(parseMoney(p.sum)||0),0);
    el('#it-rest').textContent = d.category + ' · ' + money(left);
  };
  $$('[data-part]',box).forEach(b => b.onchange = () => { d.parts[b.dataset.part].category = b.value; });
  $$('[data-sum]',box).forEach(b => b.oninput = () => { d.parts[b.dataset.sum].sum = b.value; rest(); });
  $$('[data-drop]',box).forEach(b => b.onclick = () => { readForm(); d.parts.splice(+b.dataset.drop,1); redraw(); });
  $('#f-amount',root).addEventListener('input',rest);
  rest();
}

export function checkTools(tx,d,s) {
  if (photoOK(d.photo)) tx.photo = d.photo;
  else if (d.editId) tx.photo = null;
  if (!partsOf(d).length) return '';
  if (needsApproval(s,tx)) return 'Для согласования сохраните покупку одной операцией';
  try { splitExpense(tx,partsOf(d)); return ''; }
  catch(e) { return e.message; }
}

export function saveTools(tx,d,s,a) {
  if (!partsOf(d).length) return false;
  const list = splitExpense(tx,partsOf(d)), group = crypto.randomUUID();
  a.store.atomic(st => {
    if (needsApproval(st,tx)) throw Error('Для покупки нужно согласование');
    if (tx.receipt && (st.txs.some(t => t.receipt === tx.receipt) || st.pairPlans?.some(p=>p.status==='waiting' && p.tx?.receipt===tx.receipt))) throw Error('Чек уже добавлен');
    for (const row of list) {
      const errors = validate(row);
      if (errors.length) throw Error(errors[0]);
      st.txs.push({ ...row, id:crypto.randomUUID(), createdAt:Date.now(), splitGroup:group });
    }
  });
  return true;
}
