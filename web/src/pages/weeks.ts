import type { WeekItem, WeekStatement } from '../../../server/domain/weeks.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
  askDialog,
  button,
  confirmDialog,
  dataTable,
  empty,
  notice,
  pageHead,
  sectionTitle,
  status,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import {
  DAY_STATUS_LABEL,
  formatDateTime,
  formatKes,
  KIND_LABEL,
  percentText,
  shortDay,
  weekText,
} from '../lib/format.ts';
import { refresh, type RenderResult } from '../lib/router.ts';
import { allowed } from '../lib/session.ts';
import { plate } from '../lib/widgets.ts';
import { S } from '../strings.ts';
import type { Totals } from '../../../shared/settlement.ts';

const W = S.weeks;
interface WeekRow {
  weekEnd: string;
  state: string;
  closedDays: number;
}

const KIND: Record<string, 'ok' | 'warn' | 'info'> = {
  settled: 'ok',
  ready: 'info',
  reopened: 'warn',
  open: 'info',
};

const weekTable = (rows: WeekRow[]): HTMLElement =>
  dataTable({
    caption: W.listCaption,
    hideCaption: true,
    empty: empty(W.none),
    rows,
    columns: [
      {
        label: W.colWeek,
        rowHeader: true,
        cell: (r) => h('a', { href: `#/week/${r.weekEnd}` }, weekText(r.weekEnd)),
      },
      {
        label: W.colState,
        cell: (r) => status(KIND[r.state] ?? 'info', W.state[r.state] ?? r.state),
      },
      { label: W.colDays, num: true, cell: (r) => `${r.closedDays} of 7` },
    ],
  });

export async function weeksPage(): Promise<RenderResult> {
  const weeks = await api.get<WeekRow[]>('/api/weeks');
  return {
    title: W.title,
    node: h('div', { class: 'stack-l' }, pageHead(W.title, W.lead), weekTable(weeks)),
  };
}

/** A crew member's statements: the same weeks and the same numbers the owner sees for them. */
export async function crewStatementPage(): Promise<RenderResult> {
  const weeks = await api.get<WeekRow[]>('/api/weeks');
  const latest = weeks[0];
  const node = h('div', { class: 'stack-l' }, pageHead(W.crewTitle, W.crewLead));
  if (latest)
    node.append(
      h(
        'p',
        null,
        h(
          'a',
          { class: 'btn btn--primary', href: `#/week/${latest.weekEnd}` },
          weekText(latest.weekEnd),
        ),
      ),
    );
  node.append(sectionTitle(W.previous), weekTable(weeks));
  return { title: W.crewTitle, node };
}

const totalCells = (t: Totals): [string, string, string, string, string, string] => [
  formatKes(t.targetKes),
  formatKes(t.adjustedKes),
  formatKes(t.remittedKes),
  formatKes(t.deductedKes),
  formatKes(t.waivedKes),
  signed(t.carriedKes),
];
const signed = (n: number): string => (n < 0 ? `${formatKes(-n)} credit` : formatKes(n));

function itemTable(title: string, rows: WeekItem[], labels: (r: WeekItem) => string): HTMLElement {
  return h(
    'section',
    { class: 'stack' },
    sectionTitle(title),
    rows.length
      ? dataTable({
          caption: title,
          hideCaption: true,
          wide: true,
          rows,
          columns: [
            { label: W.colDay, rowHeader: true, cell: (r) => shortDay(r.date) },
            { label: W.colCrew, cell: (r) => h('span', null, r.crewName, ' ', plate(r.plate)) },
            { label: W.colWhat, cell: labels },
            {
              label: W.colAmount,
              num: true,
              cell: (r) =>
                r.amountKes < 0 ? `-${formatKes(-r.amountKes)}` : formatKes(r.amountKes),
            },
            { label: W.colNote, cell: (r) => r.note },
          ],
        })
      : h('p', { class: 'muted' }, W.noItems),
  );
}

export async function weekPage(end: string): Promise<RenderResult> {
  const s = await api.get<WeekStatement>(`/api/weeks/${end}`);
  const staff = allowed('statement.view');
  const root = h('div', { class: 'stack-l' });
  const range = weekText(end);

  const actions: (HTMLElement | null)[] = [
    button(S.common.print, { onclick: () => window.print() }),
  ];
  if (allowed('week.settle') && s.state === 'ready')
    actions.push(
      button(W.settle, {
        kind: 'primary',
        onclick: () =>
          confirmDialog(W.settleTitle, [h('p', null, W.settleBody)], W.settle, async () => {
            await api.post(`/api/weeks/${end}/settle`, {});
            toast(W.settledOk);
            refresh();
          }),
      }),
    );
  if (allowed('week.reopen') && s.state === 'settled')
    actions.push(
      button(W.reopen, {
        onclick: () =>
          askDialog({
            title: W.reopenTitle,
            body: [h('p', null, W.reopenBody)],
            fields: [
              {
                name: 'reason',
                label: W.reopenReason,
                kind: 'text',
                required: true,
                maxlength: 200,
                validate: (v) => (v.length < 3 ? S.errors.atLeastN(3) : null),
              },
            ],
            submitLabel: W.reopen,
            onSubmit: async (v, key) => {
              await api.post(`/api/weeks/${end}/reopen`, { reason: v.reason }, key);
              toast(W.reopenedOk);
              refresh();
            },
          }),
      }),
    );
  actions.push(h('a', { class: 'btn', href: staff ? '#/weeks' : '#/statement' }, S.common.back));

  const stateLine: HTMLElement[] = [status(KIND[s.state] ?? 'info', W.state[s.state] ?? s.state)];
  if (s.version > 0) stateLine.push(h('span', { class: 'muted' }, ` ${W.version(s.version)}`));
  root.append(
    pageHead(W.weekTitle(range), `${W.sameNumbers}`, ...actions),
    h(
      'div',
      { class: 'stmt-head' },
      h('p', null, ...stateLine),
      s.settledAt
        ? h('p', null, W.settledOn(formatDateTime(s.settledAt)), ' ', s.intact ? W.intact : '')
        : null,
      s.state === 'settled' && !s.intact ? notice('bad', null, W.drifted) : null,
      s.state === 'reopened' && s.reopenedAt
        ? notice('warn', null, W.reopenedOn(formatDateTime(s.reopenedAt), s.reopenReason))
        : null,
      s.closedDays < 7
        ? notice(
            'info',
            null,
            `${s.closedDays} of 7 days are closed. The numbers below cover the closed days.`,
          )
        : null,
    ),
    h('p', { class: 'print-only' }, W.printNote),
  );

  const t = s.totals;
  root.append(
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'tot' },
      h('h2', { id: 'tot' }, W.totals),
      h(
        'dl',
        { class: 'glance' },
        h(
          'div',
          null,
          h('dt', null, W.colTarget),
          h('dd', null, formatKes(t.targetKes + t.adjustedKes)),
        ),
        h('div', null, h('dt', null, W.colPaid), h('dd', null, formatKes(t.remittedKes))),
        h('div', null, h('dt', null, W.colCosts), h('dd', null, formatKes(t.deductedKes))),
      ),
    ),
  );

  for (const v of s.vehicles) {
    const footer = h(
      'tr',
      { class: 'stmt-total' },
      h('th', { scope: 'row' }, 'Vehicle total'),
      h('td', null, ''),
      ...totalCells(v.totals).map((c) => h('td', { class: 'num' }, c)),
      h('td', { class: 'num' }, ''),
    );
    root.append(
      h(
        'section',
        { class: 'stack' },
        h('h2', null, plate(v.plate), ' ', v.route),
        dataTable({
          caption: W.vehicleCaption(v.plate),
          hideCaption: true,
          wide: true,
          rows: v.crews,
          cardsBelowRem: 40,
          footer: [footer],
          columns: [
            { label: W.colCrew, rowHeader: true, cell: (c) => c.name },
            { label: W.colShare, num: true, cell: (c) => percentText(c.shareBp) },
            ...(
              [
                'colTarget',
                'colAdjusted',
                'colPaid',
                'colCosts',
                'colWaived',
                'colCarried',
              ] as const
            ).map((k, i) => ({
              label: W[k],
              num: true,
              cell: (c: (typeof v.crews)[number]) => totalCells(c.totals)[i] as string,
            })),
            {
              label: W.colOwed,
              num: true,
              cell: (c: (typeof v.crews)[number]) => signed(c.closingKes),
            },
          ],
        }),
        ...v.crews.map((c) =>
          h(
            'details',
            { class: 'table-alt', open: true },
            h('summary', null, W.daysTitle(c.name)),
            dataTable({
              caption: W.daysCaption(c.name),
              hideCaption: true,
              wide: true,
              rows: c.days,
              columns: [
                { label: W.colDay, rowHeader: true, cell: (d) => shortDay(d.date) },
                {
                  label: W.colKind,
                  cell: (d) => DAY_STATUS_LABEL[d.vehicleStatus] ?? d.vehicleStatus,
                },
                {
                  label: W.colTarget,
                  num: true,
                  cell: (d) => formatKes(d.targetKes + d.adjustedKes),
                },
                { label: W.colPaid, num: true, cell: (d) => formatKes(d.remittedKes) },
                { label: W.colCosts, num: true, cell: (d) => formatKes(d.deductedKes) },
                { label: W.colWaived, num: true, cell: (d) => formatKes(d.waivedKes) },
                { label: W.colCarried, num: true, cell: (d) => signed(d.carriedKes) },
                { label: W.colBalance, num: true, cell: (d) => signed(d.closingKes) },
              ],
            }),
          ),
        ),
      ),
    );
  }
  if (s.vehicles.length === 0) root.append(empty(W.none));

  root.append(
    itemTable(W.itemsCosts, s.deductions, (r) => KIND_LABEL[r.label] ?? r.label),
    itemTable(W.itemsWaivers, s.waivers, () => 'Waiver'),
    itemTable(W.itemsAdjustments, s.adjustments, (r) => r.label),
    itemTable(W.itemsLate, s.lateRemittances, (r) => r.label),
  );
  if (s.history.length)
    root.append(
      h(
        'section',
        { class: 'stack' },
        sectionTitle(W.history),
        h(
          'ul',
          null,
          ...s.history.map((x) =>
            h(
              'li',
              null,
              W.historyLine(
                x.version,
                formatDateTime(x.settledAt),
                x.reopenedAt ? W.historyReopened(formatDateTime(x.reopenedAt), x.reopenReason) : '',
              ),
            ),
          ),
        ),
      ),
    );
  return { title: W.weekTitle(range), node: root };
}
