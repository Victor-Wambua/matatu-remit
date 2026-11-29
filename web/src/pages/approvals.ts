import type { DeductionView } from '../../../server/domain/deductions.ts';
import type { DisputeView } from '../../../server/domain/disputes.ts';
import type { ExceptionView } from '../../../server/domain/exceptions.ts';
import type { SetupView } from '../../../server/domain/reports.ts';
import { parseKes } from '../../../shared/money.ts';
import { api, ApiError } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
  askDialog,
  button,
  buildForm,
  dataTable,
  empty,
  notice,
  pageHead,
  sectionTitle,
  status,
  tabBar,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatKes, formatDateTime, KIND_LABEL, shortDay, kesOf } from '../lib/format.ts';
import { refresh, type RenderResult } from '../lib/router.ts';
import { allowed } from '../lib/session.ts';
import { plate } from '../lib/widgets.ts';
import { S } from '../strings.ts';

const A = S.approvals;
const TABS = [
  ['costs', A.tabs.costs],
  ['queries', A.tabs.queries],
  ['payments', A.tabs.payments],
  ['cash', A.tabs.cash],
] as const;

export async function approvalsPage(q: URLSearchParams): Promise<RenderResult> {
  const tab = TABS.some(([id]) => id === q.get('tab')) ? (q.get('tab') as string) : 'costs';
  const root = h('div', { class: 'stack-l' }, pageHead(A.title), tabBar('/approvals', TABS, tab));
  if (tab === 'costs') root.append(await costsTab());
  else if (tab === 'queries') root.append(await queriesTab());
  else if (tab === 'payments') root.append(await paymentsTab());
  else root.append(await cashTab());
  return { title: A.title, node: root };
}

// ---- costs ------------------------------------------------------------------------------------------------

async function costsTab(): Promise<HTMLElement> {
  const list = await api.get<DeductionView[]>('/api/deductions');
  const pending = list.filter((d) => d.status === 'pending');
  const done = list.filter((d) => d.status !== 'pending');
  const decide = (d: DeductionView, decision: 'approve' | 'reject') => {
    askDialog({
      title: decision === 'approve' ? A.approveTitle : A.rejectTitle,
      body: [
        h(
          'p',
          null,
          h('strong', null, `${KIND_LABEL[d.kind]} ${formatKes(d.amountKes)}`),
          ` · ${shortDay(d.forDate)} · ${d.crewName}`,
        ),
        h('p', null, d.reason),
        decision === 'approve'
          ? h('p', null, A.approveBody(formatKes(d.amountKes), d.crewName))
          : h('p', null, A.rejectBody),
      ],
      fields: [
        {
          name: 'note',
          label: decision === 'approve' ? A.noteLabel : A.reasonLabel,
          hint: decision === 'reject' ? A.reasonHint : undefined,
          kind: 'text',
          required: decision === 'reject',
          maxlength: 200,
        },
      ],
      submitLabel: decision === 'approve' ? A.approve : A.reject,
      onSubmit: async (v, key) => {
        await api.post(`/api/deductions/${d.id}/decide`, { decision, note: v.note ?? '' }, key);
        toast(decision === 'approve' ? 'Approved.' : 'Rejected.');
        refresh();
      },
    });
  };
  return h(
    'div',
    { class: 'stack-l' },
    h(
      'section',
      { class: 'stack' },
      sectionTitle(A.costsPending),
      dataTable({
        caption: A.costsCaption,
        hideCaption: true,
        wide: true,
        empty: empty(A.noCosts),
        rows: pending,
        columns: [
          { label: A.colCrew, rowHeader: true, cell: (r) => r.crewName },
          { label: A.colVehicle, cell: (r) => plate(r.plate) },
          { label: A.colDay, cell: (r) => shortDay(r.forDate) },
          {
            label: A.colWhat,
            cell: (r) =>
              h('span', null, KIND_LABEL[r.kind], h('span', { class: 'muted' }, ` · ${r.reason}`)),
          },
          { label: A.colAmount, num: true, cell: (r) => formatKes(r.amountKes) },
          { label: A.colSlip, cell: (r) => r.slipNo || '' },
          {
            label: A.colDecide,
            cell: (r) =>
              h(
                'div',
                { class: 'cluster' },
                button(A.approve, {
                  small: true,
                  kind: 'primary',
                  ariaLabel: `${A.approve}: ${KIND_LABEL[r.kind]} ${formatKes(r.amountKes)}, ${r.crewName}`,
                  onclick: () => decide(r, 'approve'),
                }),
                button(A.reject, {
                  small: true,
                  ariaLabel: `${A.reject}: ${KIND_LABEL[r.kind]} ${formatKes(r.amountKes)}, ${r.crewName}`,
                  onclick: () => decide(r, 'reject'),
                }),
              ),
          },
        ],
      }),
    ),
    h(
      'section',
      { class: 'stack' },
      sectionTitle(A.costsDone),
      dataTable({
        caption: A.costsDone,
        hideCaption: true,
        wide: true,
        empty: empty(A.noDone),
        rows: done,
        columns: [
          { label: A.colCrew, rowHeader: true, cell: (r) => r.crewName },
          { label: A.colDay, cell: (r) => shortDay(r.forDate) },
          {
            label: A.colWhat,
            cell: (r) =>
              h('span', null, KIND_LABEL[r.kind], h('span', { class: 'muted' }, ` · ${r.reason}`)),
          },
          { label: A.colAmount, num: true, cell: (r) => formatKes(r.amountKes) },
          {
            label: S.costs.colStatus,
            cell: (r) =>
              h(
                'span',
                null,
                status(
                  r.status === 'approved' ? 'ok' : 'bad',
                  S.costs.status[r.status] ?? r.status,
                ),
                r.late && r.countedOn
                  ? h('span', { class: 'muted' }, ` ${S.costs.late(shortDay(r.countedOn))}`)
                  : null,
                r.decisionNote ? h('span', { class: 'muted' }, ` · ${r.decisionNote}`) : null,
              ),
          },
        ],
      }),
    ),
  );
}

// ---- queries ----------------------------------------------------------------------------------------------

async function queriesTab(): Promise<HTMLElement> {
  const list = await api.get<DisputeView[]>('/api/disputes');
  const open = list.filter((d) => d.status === 'open');
  const done = list.filter((d) => d.status === 'resolved');
  const owner = allowed('dispute.resolve');
  const answer = (d: DisputeView) =>
    askDialog({
      title: A.answerTitle,
      body: [
        h('p', null, A.answerLead(d.crewName, shortDay(d.forDate))),
        h('blockquote', null, d.text),
      ],
      fields: [
        {
          name: 'direction',
          label: A.adjustLabel,
          hint: A.adjustHint,
          kind: 'select',
          required: true,
          value: 'none',
          options: [
            { value: 'none', label: 'No change to the numbers' },
            { value: 'less', label: `${d.crewName} owes less (a credit)` },
            { value: 'more', label: `${d.crewName} owes more` },
          ],
        },
        { name: 'amount', label: 'Amount of the adjustment', kind: 'kes', min: 1, max: 1_000_000 },
        {
          name: 'note',
          label: A.answerLabel,
          hint: A.answerHint,
          kind: 'textarea',
          required: true,
          maxlength: 400,
          validate: (v) => (v.length < 3 ? S.errors.atLeastN(3) : null),
        },
      ],
      submitLabel: A.answer,
      onSubmit: async (v, key) => {
        const amount = v.direction === 'none' ? 0 : parseKes(v.amount ?? '');
        if (v.direction !== 'none' && (amount === null || amount < 1))
          throw new ApiError(422, 'amount', S.errors.wholeShillings, 'amount');
        const signed = v.direction === 'less' ? -(amount ?? 0) : (amount ?? 0);
        await api.post(
          `/api/disputes/${d.id}/resolve`,
          { adjustmentKes: signed, note: v.note },
          key,
        );
        toast('Answered.');
        refresh();
      },
    });
  return h(
    'div',
    { class: 'stack-l' },
    h(
      'section',
      { class: 'stack' },
      sectionTitle(A.queriesOpen),
      owner ? null : notice('info', null, A.ownerOnly),
      dataTable({
        caption: A.queriesCaption,
        hideCaption: true,
        wide: true,
        empty: empty(A.noQueries),
        rows: open,
        columns: [
          {
            label: A.colCrew,
            rowHeader: true,
            cell: (r) => h('span', null, r.crewName, ' ', plate(r.plate)),
          },
          { label: A.colDay, cell: (r) => shortDay(r.forDate) },
          { label: A.colAsked, cell: (r) => r.text },
          {
            label: A.colDecide,
            cell: (r) =>
              owner
                ? button(A.answer, {
                    small: true,
                    kind: 'primary',
                    ariaLabel: `${A.answer}: ${r.crewName}, ${shortDay(r.forDate)}`,
                    onclick: () => answer(r),
                  })
                : '',
          },
        ],
      }),
    ),
    h(
      'section',
      { class: 'stack' },
      sectionTitle(A.queriesDone),
      dataTable({
        caption: A.queriesDone,
        hideCaption: true,
        wide: true,
        empty: empty(A.noAnswered),
        rows: done,
        columns: [
          { label: A.colCrew, rowHeader: true, cell: (r) => r.crewName },
          { label: A.colDay, cell: (r) => shortDay(r.forDate) },
          { label: A.colAsked, cell: (r) => r.text },
          {
            label: A.colAnswer,
            cell: (r) =>
              h(
                'span',
                null,
                r.resolution,
                h(
                  'span',
                  { class: 'muted' },
                  r.adjustmentKes === null
                    ? ` · ${S.queries.noChange}`
                    : ` · ${S.queries.adjustment(r.adjustmentKes > 0 ? `+${formatKes(r.adjustmentKes)}` : `-${formatKes(-r.adjustmentKes)}`)}`,
                ),
              ),
          },
        ],
      }),
    ),
  );
}

// ---- payments to check --------------------------------------------------------------------------------------

async function paymentsTab(): Promise<HTMLElement> {
  const list = await api.get<ExceptionView[]>('/api/exceptions');
  const open = list.filter((x) => x.status === 'open');
  const done = list.filter((x) => x.status !== 'open');
  const resolve = (x: ExceptionView, action: 'apply' | 'dismiss') =>
    askDialog({
      title: action === 'apply' ? A.applyTitle : A.dismissTitle,
      body: [
        h('p', null, h('strong', null, `${formatKes(x.amountKes)} · ${x.crewName}`)),
        h('p', null, x.why),
        h('ol', null, ...x.steps.map((s) => h('li', null, s))),
        h('p', null, action === 'apply' ? A.applyBody : A.dismissBody),
      ],
      fields: [
        {
          name: 'note',
          label: A.checked,
          kind: 'text',
          required: true,
          maxlength: 200,
          validate: (v) => (v.length < 3 ? S.errors.atLeastN(3) : null),
        },
      ],
      submitLabel: action === 'apply' ? A.apply : A.dismiss,
      onSubmit: async (v, key) => {
        await api.post(`/api/exceptions/${x.id}/resolve`, { action, note: v.note }, key);
        toast(action === 'apply' ? 'Recorded.' : 'Dismissed.');
        refresh();
      },
    });
  return h(
    'div',
    { class: 'stack-l' },
    h(
      'section',
      { class: 'stack' },
      notice('info', null, A.paymentsLead),
      dataTable({
        caption: A.paymentsCaption,
        hideCaption: true,
        wide: true,
        empty: empty(A.noPayments),
        rows: open,
        columns: [
          {
            label: A.colCrew,
            rowHeader: true,
            cell: (r) => h('span', null, r.crewName, ' ', plate(r.plate)),
          },
          { label: A.colAmount, num: true, cell: (r) => formatKes(r.amountKes) },
          { label: A.colPayer, cell: (r) => r.phoneMasked ?? '' },
          { label: A.colReceipt, cell: (r) => r.mpesaReceipt ?? 'None yet' },
          { label: A.colWhy, cell: (r) => r.why },
          {
            label: A.colDecide,
            cell: (r) =>
              h(
                'div',
                { class: 'cluster' },
                button(A.apply, {
                  small: true,
                  kind: 'primary',
                  ariaLabel: `${A.apply}: ${formatKes(r.amountKes)}, ${r.crewName}`,
                  onclick: () => resolve(r, 'apply'),
                }),
                button(A.dismiss, {
                  small: true,
                  ariaLabel: `${A.dismiss}: ${formatKes(r.amountKes)}, ${r.crewName}`,
                  onclick: () => resolve(r, 'dismiss'),
                }),
              ),
          },
        ],
      }),
    ),
    done.length
      ? h(
          'section',
          { class: 'stack' },
          sectionTitle(A.costsDone),
          dataTable({
            caption: A.costsDone,
            hideCaption: true,
            wide: true,
            rows: done,
            columns: [
              { label: A.colCrew, rowHeader: true, cell: (r) => r.crewName },
              { label: A.colAmount, num: true, cell: (r) => formatKes(r.amountKes) },
              {
                label: S.costs.colStatus,
                cell: (r) =>
                  status(
                    r.status === 'applied' ? 'ok' : 'info',
                    r.status === 'applied' ? 'Recorded' : 'Dismissed',
                  ),
              },
              {
                label: A.colAnswer,
                cell: (r) =>
                  `${r.resolution}${r.resolvedAt ? ` (${formatDateTime(r.resolvedAt)})` : ''}`,
              },
            ],
          }),
        )
      : h('p', { class: 'muted' }, A.noPaymentsDone),
  );
}

// ---- cash ------------------------------------------------------------------------------------------------------

async function cashTab(): Promise<HTMLElement> {
  const setup = await api.get<SetupView>('/api/setup');
  const form = buildForm({
    name: 'record-cash',
    submitLabel: A.cashSubmit,
    fields: [
      {
        name: 'crewId',
        label: A.cashCrew,
        kind: 'select',
        required: true,
        value: '',
        options: [
          { value: '', label: A.cashChoose },
          ...setup.crews
            .filter((c) => c.plate)
            .map((c) => ({ value: String(c.id), label: `${c.name} (${c.plate})` })),
        ],
        validate: (v) => (v === '' ? S.errors.required : null),
      },
      { name: 'amountKes', label: A.cashAmount, kind: 'kes', required: true, min: 1 },
      { name: 'note', label: A.cashNote, hint: A.cashNoteHint, maxlength: 120 },
    ],
    onSubmit: async (v, key) => {
      const r = await api.post<{ id: number; receiptNo: string; creditDate: string }>(
        '/api/remittances/cash',
        { crewId: Number(v.crewId), amountKes: kesOf(v.amountKes), note: v.note ?? '' },
        key,
      );
      toast(A.cashDone(r.receiptNo, shortDay(r.creditDate)));
      refresh();
    },
  });
  return h(
    'section',
    { class: 'stack' },
    sectionTitle(A.cashTitle),
    h('p', { class: 'muted' }, A.cashLead),
    form.el,
  );
}
