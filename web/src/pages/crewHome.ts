import type { CrewHomeView } from '../../../server/domain/reports.ts';
import { api } from '../lib/api.ts';
import { dataTable, empty, notice, pageHead, sectionTitle, status } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import {
  clockText,
  DAY_STATUS_LABEL,
  formatAmount,
  formatKes,
  percentText,
  shortDay,
} from '../lib/format.ts';
import type { RenderResult } from '../lib/router.ts';
import { plate } from '../lib/widgets.ts';
import { S } from '../strings.ts';

const C = S.crew;

/** A crew member's home: what they owe now, one big button to pay it, and their own recent days. Staff can open the same view read-only. */
export async function crewHomePage(crewId?: number): Promise<RenderResult> {
  const v = await api.get<CrewHomeView>(
    crewId === undefined ? '/api/me/home' : `/api/crews/${crewId}/home`,
  );
  const own = crewId === undefined;
  const p = v.position;
  const owed = p.owedKes;
  const cutoff = clockText(v.cutoffMin);
  const root = h('div', { class: 'stack-l' });

  const vehicleBlock = v.vehicle
    ? h(
        'div',
        { class: 'stack-s' },
        h('p', null, plate(v.vehicle.plate), ' ', v.vehicle.route),
        h(
          'p',
          { class: 'muted' },
          v.vehicle.role === 'driver'
            ? C.roleDriver(percentText(v.vehicle.shareBp))
            : C.roleConductor,
          v.vehicle.mates.length ? `. ${C.withCrew(v.vehicle.mates.join(', '))}` : '',
        ),
      )
    : notice('warn', null, C.noVehicle);

  root.append(
    pageHead(
      own ? C.title : v.crew.name,
      own ? `${v.crew.name}. ${C.cutoff(cutoff, v.pastCutoff)}` : C.cutoff(cutoff, v.pastCutoff),
      ...(own ? [] : [h('a', { class: 'btn', href: '#/' }, S.common.back)]),
    ),
    vehicleBlock,
  );

  if (v.vehicle?.role === 'conductor') {
    root.append(
      notice('info', null, C.conductorHint),
      h('a', { class: 'btn btn--primary', href: '#/costs' }, S.nav.costs),
    );
  } else if (v.vehicle) {
    if (v.dayStatus !== 'working')
      root.append(notice('info', DAY_STATUS_LABEL[v.dayStatus] ?? null, v.statusNote));
    const credit = owed < 0;
    const earlier = owed - (p.todayTargetKes - p.todayRemittedKes - p.todayDeductedKes);
    root.append(
      h(
        'section',
        { class: `owe${credit ? ' owe--credit' : ''}`, 'aria-labelledby': 'owe-label' },
        h('p', { class: 'label', id: 'owe-label' }, credit ? C.creditNow : C.owedNow),
        h('p', { class: 'big-figure' }, formatKes(Math.abs(owed))),
        owed === 0 ? h('p', null, C.nothingOwed) : null,
        h(
          'dl',
          { class: 'owe-lines' },
          h('div', null, h('dt', null, C.todayTarget), h('dd', null, formatKes(p.todayTargetKes))),
          h('div', null, h('dt', null, C.paidToday), h('dd', null, formatKes(p.todayRemittedKes))),
          h('div', null, h('dt', null, C.costsToday), h('dd', null, formatKes(p.todayDeductedKes))),
          h(
            'div',
            null,
            h('dt', null, C.earlier),
            h('dd', null, earlier < 0 ? `${formatKes(-earlier)} credit` : formatKes(earlier)),
          ),
        ),
        own
          ? owed > 0
            ? h('a', { class: 'btn btn--primary btn--block btn--pay', href: '#/pay' }, C.pay)
            : h('p', { class: 'muted' }, C.payOff)
          : null,
      ),
    );
  }

  root.append(
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'days-title' },
      sectionTitle(C.recentDays, h('span', { class: 'muted' }, 'KES')),
      dataTable({
        caption: C.recentDaysCaption,
        hideCaption: true,
        compact: true,
        empty: empty(C.noDays),
        rows: v.history.slice(0, 7),
        columns: [
          {
            label: C.colDate,
            rowHeader: true,
            cell: (r) =>
              h(
                'span',
                null,
                h('span', { class: 'nowrap' }, shortDay(r.date)),
                r.vehicleStatus !== 'working'
                  ? h('div', { class: 'muted' }, DAY_STATUS_LABEL[r.vehicleStatus] ?? '')
                  : null,
              ),
          },
          { label: C.colTarget, num: true, cell: (r) => formatAmount(r.targetKes + r.adjustedKes) },
          {
            label: C.colPaid,
            num: true,
            cell: (r) =>
              h(
                'span',
                null,
                formatAmount(r.remittedKes),
                r.deductedKes
                  ? h('div', { class: 'muted' }, `+ ${formatAmount(r.deductedKes)} costs`)
                  : null,
                r.waivedKes
                  ? h('div', { class: 'muted' }, `+ ${formatAmount(r.waivedKes)} waived`)
                  : null,
              ),
          },
          {
            label: C.colBalance,
            num: true,
            cell: (r) =>
              r.closingKes < 0
                ? h(
                    'span',
                    null,
                    formatAmount(-r.closingKes),
                    h('div', { class: 'muted' }, 'credit'),
                  )
                : formatAmount(r.closingKes),
          },
        ],
      }),
      h('p', { class: 'muted' }, C.ruleIs(v.rule)),
    ),
    h(
      'section',
      { class: 'stack' },
      sectionTitle(C.receipts),
      dataTable({
        caption: C.receiptsCaption,
        hideCaption: true,
        compact: true,
        empty: empty(C.noReceipts),
        rows: v.remittances.slice(0, 5),
        columns: [
          {
            label: C.colReceipt,
            rowHeader: true,
            cell: (r) =>
              h(
                'span',
                null,
                h('a', { href: `#/receipt/${r.id}` }, r.receiptNo),
                r.isTest ? h('div', null, status('info', C.testReceipt)) : null,
              ),
          },
          { label: C.colAmount, num: true, cell: (r) => formatAmount(r.amountKes) },
          {
            label: C.colCounted,
            cell: (r) =>
              h(
                'span',
                null,
                shortDay(r.creditDate),
                r.afterCloseFor
                  ? h('div', { class: 'muted' }, C.lateNote(shortDay(r.afterCloseFor)))
                  : null,
              ),
          },
        ],
      }),
    ),
  );
  return { title: own ? C.title : v.crew.name, node: root };
}
