import { esc, tile, monthLabel, money as fm } from '../core.js';
import { spentByCategory, budgetRows } from '../lib/plan.js';
import { pbar, budgetCaption, bindGo } from '../planui.js';

export default {
  id: 'budgets',
  render(s, a) {
    const rows = budgetRows(s.budgets, spentByCategory(s.txs, a.month, s.viewer));
    if (!rows.length) return '';
    const items = rows.slice(0, 3).map((r) => `<div class="wb lvl-${r.level}">${tile(r.cat)}<div class="g"><div class="row"><b>${esc(r.cat)}</b><span>${fm(r.spent)} из ${fm(r.limit)}</span></div>${pbar(r.pct)}<span class="cap">${budgetCaption(r)}</span></div></div>`).join('');
    return `<section class="sec wbud"><div class="row whead"><b>Бюджет на ${monthLabel(a.month).split(" ")[0].toLowerCase()}${a.month.slice(0,4) === a.today().slice(0,4) ? "" : " " + a.month.slice(0,4)}</b><button class="linkbtn" data-plan-go="budgets">Лимиты</button></div>${items}</section>`;
  },
  bind: (root, s, a) => bindGo(root, a),
};
