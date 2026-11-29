import type { ReceiptView } from '../../../server/domain/remit.ts';
import { api } from '../lib/api.ts';
import { button, kv, notice, pageHead } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatDateTime, formatKes, METHOD_LABEL, shortDay } from '../lib/format.ts';
import type { RenderResult } from '../lib/router.ts';
import { plate } from '../lib/widgets.ts';
import { S } from '../strings.ts';

const R = S.receipt;

export async function receiptPage(id: number): Promise<RenderResult> {
  const r = await api.get<ReceiptView>(`/api/receipts/${id}`);
  return {
    title: `${R.title} ${r.receiptNo}`,
    node: h(
      'div',
      { class: 'stack-l' },
      pageHead(
        R.title,
        null,
        button(S.common.print, { onclick: () => window.print() }),
        h('a', { class: 'btn', href: '#/' }, R.back),
      ),
      r.isTest ? notice('info', null, R.testBanner) : null,
      h(
        'article',
        {
          class: `receipt${r.isTest ? ' receipt--test' : ''}`,
          'aria-label': `${R.title} ${r.receiptNo}`,
        },
        h('p', { class: 'receipt-no' }, r.receiptNo),
        h('p', { class: 'big-figure' }, formatKes(r.amountKes)),
        kv([
          [R.from, r.crewName],
          [R.vehicle, plate(r.plate)],
          [R.how, METHOD_LABEL[r.method] ?? r.method],
          [R.mpesa, r.mpesaReceipt ?? 'None (cash)'],
          [R.payer, r.payerMasked ?? 'None'],
          [R.at, formatDateTime(r.receivedAt)],
          [R.counted, shortDay(r.creditDate)],
          ...(r.note ? ([[R.note, r.note]] as [string, string][]) : []),
        ]),
        r.afterCloseFor ? h('p', null, R.after(shortDay(r.afterCloseFor))) : null,
        h('p', { class: 'muted' }, R.demoLine),
      ),
    ),
  };
}
