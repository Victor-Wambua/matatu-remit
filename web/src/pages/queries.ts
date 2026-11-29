import type { DisputeView } from '../../../server/domain/disputes.ts';
import { addDays } from '../../../shared/time.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import { buildForm, dataTable, empty, pageHead, sectionTitle, status } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatKes, shortDay } from '../lib/format.ts';
import { refresh, type RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings.ts';

const Q = S.queries;

export async function queriesPage(): Promise<RenderResult> {
  const list = await api.get<DisputeView[]>('/api/disputes');
  const today = current()?.today ?? '';
  const form = buildForm({
    name: 'ask-about-a-day',
    submitLabel: Q.submit,
    fields: [
      {
        name: 'forDate',
        label: Q.day,
        kind: 'date',
        value: today ? addDays(today, -1) : '',
        required: true,
      },
      {
        name: 'text',
        label: Q.text,
        hint: Q.textHint,
        kind: 'textarea',
        required: true,
        maxlength: 400,
        validate: (v) => (v.length < 3 ? S.errors.atLeastN(3) : null),
      },
    ],
    onSubmit: async (v, key) => {
      await api.post('/api/disputes', { forDate: v.forDate, text: v.text }, key);
      toast(Q.sent);
      refresh();
    },
  });
  const dateInput = form.field('forDate').input as HTMLInputElement;
  if (today) {
    dateInput.max = today;
    dateInput.min = addDays(today, -60);
  }
  return {
    title: Q.title,
    node: h(
      'div',
      { class: 'stack-l' },
      pageHead(Q.title, Q.lead),
      h('section', { class: 'stack' }, sectionTitle(Q.askTitle), form.el),
      h(
        'section',
        { class: 'stack' },
        sectionTitle(Q.listTitle),
        dataTable({
          caption: Q.caption,
          hideCaption: true,
          wide: true,
          empty: empty(Q.empty),
          rows: list,
          columns: [
            { label: S.crew.colDate, rowHeader: true, cell: (r) => shortDay(r.forDate) },
            { label: Q.listTitle, cell: (r) => r.text },
            {
              label: S.costs.colStatus,
              cell: (r) =>
                status(
                  r.status === 'open' ? 'warn' : 'ok',
                  r.status === 'open' ? Q.open : Q.answered,
                ),
            },
            {
              label: S.approvals.colAnswer,
              cell: (r) =>
                r.status === 'resolved'
                  ? h(
                      'span',
                      null,
                      r.resolution,
                      ' ',
                      h(
                        'span',
                        { class: 'muted' },
                        r.adjustmentKes === null
                          ? Q.noChange
                          : Q.adjustment(
                              r.adjustmentKes > 0
                                ? `+${formatKes(r.adjustmentKes)}`
                                : `-${formatKes(-r.adjustmentKes)}`,
                            ),
                      ),
                    )
                  : '',
            },
          ],
        }),
      ),
    ),
  };
}
