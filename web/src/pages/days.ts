import type { DayDetail, DaysView } from '../../../server/domain/reports.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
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
  clockText,
  DAY_STATUS_LABEL,
  formatDateTime,
  formatKes,
  percentText,
  shortDay,
} from '../lib/format.ts';
import { refresh, type RenderResult } from '../lib/router.ts';
import { plate } from '../lib/widgets.ts';
import { S } from '../strings.ts';
import { addDays } from '../../../shared/time.ts';

const D = S.days;

const signed = (n: number): string => (n < 0 ? `${formatKes(-n)} credit` : formatKes(n));

export async function daysPage(): Promise<RenderResult> {
  const v = await api.get<DaysView>('/api/days');
  const cutoff = clockText(v.cutoffMin);
  const root = h('div', { class: 'stack-l' });
  root.append(
    pageHead(D.title, D.lead),
    h(
      'p',
      null,
      h('strong', null, `${D.rule}: `),
      v.rule,
      ' ',
      h('a', { href: '#/setup?tab=rules' }, D.ruleEdit),
    ),
  );

  const yesterday = addDays(v.today, -1);
  const behind =
    v.firstOpen < v.today
      ? Math.round(
          (Date.parse(`${v.today}T00:00:00Z`) - Date.parse(`${v.firstOpen}T00:00:00Z`)) /
            86_400_000,
        )
      : 0;

  if (!v.preview) {
    root.append(notice('info', null, v.firstOpen > v.today ? D.notStarted : D.nothingToClose));
  } else {
    const p = v.preview;
    const closeIt = (early: boolean) =>
      confirmDialog(
        D.closeConfirmTitle(shortDay(p.date)),
        [
          h('p', null, D.closeConfirmBody),
          early ? notice('warn', null, D.earlyBody(cutoff)) : null,
        ],
        early ? D.closeEarly(shortDay(p.date)) : D.close(shortDay(p.date)),
        async () => {
          await api.post('/api/days/close', early ? { early: true } : {});
          toast(D.closedOk(shortDay(p.date)));
          refresh();
        },
        false,
      );
    root.append(
      h(
        'section',
        { class: 'stack' },
        sectionTitle(D.closeTitle(shortDay(p.date))),
        p.vehicleNotes.length
          ? h('ul', null, ...p.vehicleNotes.map((n) => h('li', null, plate(n.plate), ' ', n.note)))
          : null,
        dataTable({
          caption: D.previewCaption(shortDay(p.date)),
          hideCaption: true,
          wide: true,
          empty: empty(D.nothingToClose),
          rows: p.lines,
          columns: [
            {
              label: D.colCrew,
              rowHeader: true,
              cell: (r) =>
                h(
                  'span',
                  null,
                  h('a', { href: `#/crew/${r.crewId}` }, r.name),
                  ' ',
                  plate(r.plate),
                ),
            },
            { label: D.colOpening, num: true, cell: (r) => signed(r.openingKes) },
            { label: D.colTarget, num: true, cell: (r) => formatKes(r.targetKes) },
            { label: D.colAdjusted, num: true, cell: (r) => formatKes(r.adjustedKes) },
            { label: D.colPaid, num: true, cell: (r) => formatKes(r.remittedKes) },
            { label: D.colCosts, num: true, cell: (r) => formatKes(r.deductedKes) },
            { label: D.colWaived, num: true, cell: (r) => formatKes(r.waivedKes) },
            { label: D.colCarried, num: true, cell: (r) => signed(r.carriedKes) },
            { label: D.colClosing, num: true, cell: (r) => signed(r.closingKes) },
          ],
        }),
        h(
          'div',
          { class: 'cluster' },
          button(p.early ? D.closeEarly(shortDay(p.date)) : D.close(shortDay(p.date)), {
            kind: 'primary',
            onclick: () => closeIt(p.early),
          }),
          behind > 1
            ? button(D.closeBehind(behind, shortDay(yesterday)), {
                onclick: () =>
                  confirmDialog(
                    D.closeBehind(behind, shortDay(yesterday)),
                    [h('p', null, D.closeBehindBody(behind))],
                    D.closeBehind(behind, shortDay(yesterday)),
                    async () => {
                      await api.post('/api/days/close', { through: yesterday });
                      toast(D.closedOk(shortDay(yesterday)));
                      refresh();
                    },
                  ),
              })
            : null,
        ),
        h('p', { class: 'muted' }, D.noteRule),
      ),
    );
  }

  root.append(
    h(
      'section',
      { class: 'stack' },
      sectionTitle(D.closedTitle),
      dataTable({
        caption: D.closedCaption,
        hideCaption: true,
        wide: true,
        empty: empty('No day has been closed yet.'),
        rows: v.closed,
        columns: [
          {
            label: D.colDay,
            rowHeader: true,
            cell: (r) =>
              h(
                'span',
                null,
                h('a', { href: `#/day/${r.date}` }, shortDay(r.date)),
                r.early ? [' ', status('warn', D.early)] : null,
              ),
          },
          { label: D.colClosed, cell: (r) => formatDateTime(r.closedAt) },
          { label: D.colBy, cell: (r) => r.closedBy },
          { label: S.dash.colExpected, num: true, cell: (r) => formatKes(r.targetKes) },
          { label: D.colRemitted, num: true, cell: (r) => formatKes(r.remittedKes) },
          { label: D.colShort, num: true, cell: (r) => signed(r.carriedKes) },
        ],
      }),
    ),
  );
  return { title: D.title, node: root };
}

export async function dayPage(date: string): Promise<RenderResult> {
  const v = await api.get<DayDetail>(`/api/days/${date}`);
  return {
    title: shortDay(date),
    node: h(
      'div',
      { class: 'stack-l' },
      pageHead(
        shortDay(date),
        `${D.closedWith(v.rule)}${v.early ? ` (${D.early})` : ''}. ${formatDateTime(v.closedAt)}.`,
        h('a', { class: 'btn', href: '#/days' }, S.common.back),
      ),
      h(
        'section',
        { class: 'stack' },
        sectionTitle(D.detailVehicles),
        dataTable({
          caption: D.detailVehiclesCaption,
          hideCaption: true,
          wide: true,
          rows: v.vehicles,
          columns: [
            {
              label: D.colVehicle,
              rowHeader: true,
              cell: (r) => h('span', null, plate(r.plate), ' ', r.route),
            },
            {
              label: D.colKind,
              cell: (r) =>
                h(
                  'span',
                  null,
                  DAY_STATUS_LABEL[r.status],
                  r.note && r.status === 'working'
                    ? h('span', { class: 'muted' }, ` · ${r.note}`)
                    : null,
                ),
            },
            { label: D.colBase, num: true, cell: (r) => formatKes(r.baseKes) },
            { label: D.colCounted, num: true, cell: (r) => formatKes(r.effectiveKes) },
            {
              label: D.colUnassigned,
              num: true,
              cell: (r) => (r.unassignedKes > 0 ? formatKes(r.unassignedKes) : ''),
            },
          ],
        }),
      ),
      h(
        'section',
        { class: 'stack' },
        sectionTitle(D.detailLines),
        dataTable({
          caption: D.detailLines,
          hideCaption: true,
          wide: true,
          rows: v.lines,
          columns: [
            {
              label: D.colCrew,
              rowHeader: true,
              cell: (r) =>
                h(
                  'span',
                  null,
                  h('a', { href: `#/crew/${r.crewId}` }, r.name),
                  ' ',
                  plate(r.plate),
                  r.shareBp > 0 && r.shareBp < 10_000
                    ? h('span', { class: 'muted' }, ` ${percentText(r.shareBp)}`)
                    : null,
                ),
            },
            { label: D.colOpening, num: true, cell: (r) => signed(r.openingKes) },
            { label: D.colTarget, num: true, cell: (r) => formatKes(r.targetKes) },
            { label: D.colAdjusted, num: true, cell: (r) => formatKes(r.adjustedKes) },
            { label: D.colPaid, num: true, cell: (r) => formatKes(r.remittedKes) },
            { label: D.colCosts, num: true, cell: (r) => formatKes(r.deductedKes) },
            { label: D.colWaived, num: true, cell: (r) => formatKes(r.waivedKes) },
            { label: D.colCarried, num: true, cell: (r) => signed(r.carriedKes) },
            { label: D.colClosing, num: true, cell: (r) => signed(r.closingKes) },
          ],
        }),
      ),
    ),
  };
}
