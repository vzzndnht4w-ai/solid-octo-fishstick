import { $, $$, esc, subHeader, money, nameOf } from '../core.js';
import { statement } from '../lib/input.js';

const fingerprint = t => JSON.stringify([t.person,t.type,t.date,t.amount,t.note || '']);
const duplicates = txs => new Set(txs.filter(t=>t.type==='income'||t.type==='expense').map(fingerprint));

export default {
  render(s) {
    return `${subHeader('Выписка банка')}<div class="imp-screen stack">
      <div class="card"><b>На личную карту · ${esc(nameOf(s.viewer))}</b>
      <p class="muted sm">CSV в рублях. Выберите файл с заголовками «Дата» и «Сумма». Отрицательные суммы станут личными расходами, положительные — доходами. Без привязки к отдельному счёту.</p>
      <input type="file" id="imp-file" class="imp-file" aria-label="Выписка CSV" accept=".csv,.tsv,.txt">
      <p class="muted sm">До 2 000 строк. Файл разбирается на устройстве. После подтверждения операции синхронизируются как обычно.</p></div>
      <div id="imp-preview" class="stack"></div>
      <div role="status" id="imp-msg"></div>
    </div>`;
  },
  bind(root,s,a) {
    const file = $('#imp-file',root), box = $('#imp-preview',root), msg = $('#imp-msg',root);
    file.onchange = async () => {
      box.replaceChildren(); msg.textContent = '';
      const f = file.files[0]; if (!f) return;
      try {
        if (f.size > 2000000) throw Error('Размер файла должен быть до 2 МБ');
        const buf = await f.arrayBuffer();
        let text;
        try { text = new TextDecoder('utf-8',{fatal:true}).decode(buf); }
        catch { text = new TextDecoder('windows-1251').decode(buf); }
        const { rows, skipped } = statement(text,s.viewer);
        if (!rows.length) throw Error('Нет подходящих строк. Проверьте даты, валюту и формат суммы.');
        const seen = duplicates(s.txs);
        box.innerHTML = `<b>Распознано ${rows.length} · пропущено ${skipped}</b>
          <div class="muted sm">Снимите отметки с переводов и возвратов. Совпадения по дате, сумме и описанию не выбраны.</div>
          <label class="imp-all"><input type="checkbox" id="imp-all"> Выбрать все новые</label>
          <div class="imp-list">${rows.map((t,i)=>{
            const key = fingerprint(t), dupe = seen.has(key);
            seen.add(key);
            return `<label><input type="checkbox" data-row="${i}" ${dupe?'data-repeat':'checked'}>
            <span>${esc(t.note || t.category)}<small>${t.date}${dupe?' · Совпадение':''}</small></span><b>${money(t.type==='income'?t.amount:-t.amount)}</b></label>`;
          }).join('')}</div>
          <div id="imp-total"></div><button class="primary" id="imp-save">Добавить выбранные</button>`;
        const controls = $$('[data-row]',box), all = $('#imp-all',box), save = $('#imp-save',box);
        const selected = () => controls.filter(el=>el.checked).map(el=>rows[el.dataset.row]);
        const update = () => {
          const list = selected(), sum = list.reduce((v,t)=>v+(t.type==='income'?t.amount:-t.amount),0);
          all.checked = controls.some(el=>!el.hasAttribute('data-repeat')) && controls.every(el=>el.checked || el.hasAttribute('data-repeat'));
          save.disabled = !list.length || !Number.isSafeInteger(sum);
          $('#imp-total',box).textContent = 'Выбрано ' + list.length + ' · Изменение баланса ' + money(sum);
        };
        all.onchange = () => { for(const el of controls) el.checked = all.checked && !el.hasAttribute('data-repeat'); update(); };
        controls.forEach(el=>el.onchange=update);
        update();
        save.onclick = () => {
          const list = selected();
          if (!list.length || !confirm('Добавить операций на личную карту: ' + list.length + '?')) return;
          try {
            a.store.atomic(st=>{
              if (st.viewer !== s.viewer || JSON.stringify(st.txs) !== JSON.stringify(s.txs)) throw Error('Данные изменились. Откройте выписку ещё раз.');
              for (const t of list) st.txs.push({ ...t, id:crypto.randomUUID(), createdAt:Date.now() });
            });
            a.setMonth(list.map(t=>t.date).sort().at(-1).slice(0,7));
            a.go('feed'); a.toast('Добавлено операций: ' + list.length);
          } catch(e) { msg.textContent = e.message; }
        };
      } catch(e) { msg.textContent = e.message; }
      finally { file.value = ''; }
    };
  },
};
