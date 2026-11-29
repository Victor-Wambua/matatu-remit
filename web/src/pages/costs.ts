import type { DeductionView } from '../../../server/domain/deductions.ts';
import { addDays } from '../../../shared/time.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
  buildForm,
  dataTable,
  empty,
  notice,
  pageHead,
  sectionTitle,
  status,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatKes, KIND_LABEL, shortDay, kesOf } from '../lib/format.ts';
import { refresh, type RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings.ts';

const K = S.costs;

export async function costsPage(): Promise<RenderResult> {
  const list = await api.get<DeductionView[]>('/api/deductions');
  const today = current()?.today ?? '';
  const form = buildForm({
    name: 'record-cost',
    submitLabel: K.submit,
    fields: [
      {
        name: 'forDate',
        label: K.day,
        kind: 'date',
        hint: K.dayHint,
        value: today,
        required: true,
        min: undefined,
        enterkeyhint: 'next',
      },
      {
        name: 'kind',
        label: K.kind,
        kind: 'select',
        required: true,
        value: 'fuel',
        options: Object.entries(KIND_LABEL).map(([value, label]) => ({ value, label })),
      },
      {
        name: 'amountKes',
        label: K.amount,
        kind: 'kes',
        required: true,
        min: 1,
        max: 100_000,
        enterkeyhint: 'next',
      },
      {
        name: 'reason',
        label: K.reason,
        hint: K.reasonHint,
        required: true,
        maxlength: 200,
        enterkeyhint: 'next',
        validate: (v) => (v.length < 3 ? S.errors.atLeastN(3) : null),
      },
      { name: 'slipNo', label: K.slip, maxlength: 40, enterkeyhint: 'done' },
    ],
    rows: [['forDate', 'kind'], ['amountKes'], ['reason'], ['slipNo']],
    extra: h(
      'div',
      { class: 'field' },
      h('p', null, h('strong', null, K.photo)),
      h('p', { class: 'hint' }, K.photoNote),
    ),
    onSubmit: async (v, key) => {
      await api.post(
        '/api/deductions',
        {
          forDate: v.forDate,
          kind: v.kind,
          amountKes: kesOf(v.amountKes),
          reason: v.reason,
          slipNo: v.slipNo ?? '',
        },
        key,
      );
      toast(K.sent);
      refresh();
    },
  });
  const dateInput = form.field('forDate').input as HTMLInputElement;
  if (today) {
    dateInput.max = today;
    dateInput.min = addDays(today, -7);
  }

  return {
    title: K.title,
    node: h(
      'div',
      { class: 'stack-l' },
      pageHead(K.title, K.lead),
      h('section', { class: 'stack' }, sectionTitle(K.recordTitle), form.el),
      h(
        'section',
        { class: 'stack' },
        sectionTitle(K.listTitle),
        dataTable({
          caption: K.caption,
          hideCaption: true,
          wide: true,
          empty: empty(K.empty),
          rows: list,
          columns: [
            { label: K.colDay, rowHeader: true, cell: (r) => shortDay(r.forDate) },
            {
              label: K.colWhat,
              cell: (r) =>
                h(
                  'span',
                  null,
                  KIND_LABEL[r.kind] ?? r.kind,
                  h('span', { class: 'muted' }, ` · ${r.reason}`),
                ),
            },
            { label: K.colAmount, num: true, cell: (r) => formatKes(r.amountKes) },
            {
              label: K.colStatus,
              cell: (r) =>
                h(
                  'span',
                  null,
                  status(
                    r.status === 'approved' ? 'ok' : r.status === 'rejected' ? 'bad' : 'warn',
                    K.status[r.status] ?? r.status,
                  ),
                  r.countedOn && r.late
                    ? h('span', { class: 'muted' }, ` ${K.late(shortDay(r.countedOn))}`)
                    : null,
                  r.status === 'rejected' && r.decisionNote
                    ? h('span', { class: 'muted' }, ` ${K.why(r.decisionNote)}`)
                    : null,
                ),
            },
          ],
        }),
      ),
      notice('info', null, S.costs.lead),
    ),
  };
}
