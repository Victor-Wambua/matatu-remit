import type { DashboardView, DashVehicle } from '../../../server/domain/reports.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
  button,
  copyText,
  dataTable,
  empty,
  notice,
  pageHead,
  sectionTitle,
  status,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { clockText, formatKes, percentText, shortDay } from '../lib/format.ts';
import type { RenderResult } from '../lib/router.ts';
import { plate, trendChart, trendSummary } from '../lib/widgets.ts';
import { S } from '../strings.ts';

const D = S.dash;

function stateOf(v: DashVehicle): { kind: 'ok' | 'warn' | 'bad' | 'info'; text: string } {
  if (v.expectedKes === 0) return { kind: 'info', text: D.state.off };
  if (v.shortfallKes === 0) return { kind: 'ok', text: D.state.paid };
  return v.remittedKes + v.deductedKes === 0
    ? { kind: 'bad', text: D.state.none }
    : { kind: 'warn', text: D.state.part };
}

export async function dashboardPage(): Promise<RenderResult> {
  const v = await api.get<DashboardView>('/api/dashboard');
  const cutoff = clockText(v.cutoffMin);
  const t = v.totals;
  const root = h('div', { class: 'stack-l' });

  root.append(
    pageHead(D.title, D.lead(shortDay(v.today), cutoff, v.pastCutoff)),
    h(
      'dl',
      { class: 'glance' },
      h(
        'div',
        null,
        h('dt', null, D.collected),
        h(
          'dd',
          null,
          formatKes(t.remittedKes),
          h('small', { class: 'muted' }, D.ofExpected(formatKes(t.expectedKes))),
        ),
      ),
      h(
        'div',
        null,
        h('dt', null, D.short),
        h('dd', { class: t.shortfallKes > 0 ? 'short' : '' }, formatKes(t.shortfallKes)),
      ),
      h('div', null, h('dt', null, D.costs), h('dd', null, formatKes(t.deductedKes))),
    ),
  );

  // ---- waiting for you ------------------------------------------------------------------------
  const items: HTMLElement[] = [];
  if (v.daysBehind > 0)
    items.push(
      h(
        'li',
        null,
        h('span', null, D.behind(v.daysBehind)),
        h('a', { class: 'btn btn--small', href: '#/days' }, D.closeDays),
      ),
    );
  if (v.counts.pendingDeductions > 0)
    items.push(
      h(
        'li',
        null,
        h('span', null, D.pendingCosts(v.counts.pendingDeductions)),
        h('a', { class: 'btn btn--small', href: '#/approvals?tab=costs' }, S.approvals.tabs.costs),
      ),
    );
  if (v.counts.openDisputes > 0)
    items.push(
      h(
        'li',
        null,
        h('span', null, D.openQueries(v.counts.openDisputes)),
        h(
          'a',
          { class: 'btn btn--small', href: '#/approvals?tab=queries' },
          S.approvals.tabs.queries,
        ),
      ),
    );
  if (v.counts.openExceptions > 0)
    items.push(
      h(
        'li',
        null,
        h('span', null, D.exceptions(v.counts.openExceptions)),
        h(
          'a',
          { class: 'btn btn--small', href: '#/approvals?tab=payments' },
          S.approvals.tabs.payments,
        ),
      ),
    );
  root.append(
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'attn' },
      h('h2', { id: 'attn' }, D.attention),
      items.length ? h('ul', { class: 'attention' }, ...items) : notice('ok', null, D.allClear),
    ),
  );

  // ---- vehicles -------------------------------------------------------------------------------
  root.append(
    h(
      'section',
      { class: 'stack' },
      sectionTitle(D.vehicles),
      dataTable({
        caption: D.vehiclesCaption,
        hideCaption: true,
        wide: true,
        rows: v.vehicles,
        columns: [
          {
            label: D.colVehicle,
            rowHeader: true,
            cell: (r) =>
              h(
                'div',
                null,
                plate(r.plate),
                h('div', { class: 'muted' }, r.route),
                r.note ? h('div', { class: 'muted' }, r.note) : null,
                r.crews.length > 1 || r.crews.some((c) => c.shareBp < 10_000)
                  ? h(
                      'ul',
                      { class: 'vehicle-row-crews' },
                      ...r.crews.map((c) =>
                        h(
                          'li',
                          null,
                          D.crewLine(
                            c.name,
                            percentText(c.shareBp),
                            formatKes(c.remittedKes + c.deductedKes),
                            formatKes(c.expectedKes),
                          ),
                        ),
                      ),
                    )
                  : null,
              ),
          },
          { label: D.colExpected, num: true, cell: (r) => formatKes(r.expectedKes) },
          { label: D.colRemitted, num: true, cell: (r) => formatKes(r.remittedKes) },
          { label: D.colCosts, num: true, cell: (r) => formatKes(r.deductedKes) },
          {
            label: D.colShort,
            num: true,
            cell: (r) =>
              h('span', { class: r.shortfallKes > 0 ? 'short' : '' }, formatKes(r.shortfallKes)),
          },
          { label: D.colState, cell: (r) => status(stateOf(r).kind, stateOf(r).text) },
        ],
      }),
    ),
  );

  // ---- missing --------------------------------------------------------------------------------
  root.append(
    h(
      'section',
      { class: 'stack' },
      sectionTitle(v.pastCutoff ? D.missingAfter : D.missingBefore),
      h('p', { class: 'muted' }, D.missingHint),
      dataTable({
        caption: D.missingCaption,
        hideCaption: true,
        wide: true,
        empty: notice('ok', null, D.missingEmpty),
        rows: v.missing,
        columns: [
          {
            label: D.colCrew,
            rowHeader: true,
            cell: (r) => h('a', { href: `#/crew/${r.crewId}` }, r.name),
          },
          { label: D.colVehicle, cell: (r) => plate(r.plate) },
          { label: D.colPaid, num: true, cell: (r) => formatKes(r.paidKes) },
          {
            label: D.colShort,
            num: true,
            cell: (r) => h('span', { class: 'short' }, formatKes(r.shortfallKes)),
          },
          {
            label: D.colDraft,
            cell: (r) =>
              h(
                'div',
                { class: 'draft-row' },
                h('span', null, r.reminder),
                button(S.common.copy, {
                  small: true,
                  ariaLabel: `${S.common.copy}: ${r.name}`,
                  onclick: async () =>
                    toast((await copyText(r.reminder)) ? S.common.copied : S.common.copyFailed),
                }),
              ),
          },
        ],
      }),
    ),
  );

  // ---- trends ---------------------------------------------------------------------------------
  root.append(
    h(
      'section',
      { class: 'stack' },
      sectionTitle(D.trend),
      h('p', { class: 'muted' }, D.trendDesc),
      trendChart(v.trend, trendSummary(v.trend)),
      h(
        'dl',
        { class: 'glance' },
        h(
          'div',
          null,
          h('dt', null, D.week),
          h(
            'dd',
            null,
            formatKes(v.weekToDate.remittedKes + v.weekToDate.deductedKes),
            h('small', { class: 'muted' }, D.ofExpected(formatKes(v.weekToDate.expectedKes))),
          ),
        ),
        h(
          'div',
          null,
          h('dt', null, D.month),
          h(
            'dd',
            null,
            formatKes(v.month.remittedKes + v.month.deductedKes),
            h('small', { class: 'muted' }, D.ofExpected(formatKes(v.month.expectedKes))),
          ),
        ),
        h(
          'div',
          null,
          h('dt', null, D.share),
          h(
            'dd',
            null,
            percentText(v.deductionShare.shareBp),
            h(
              'small',
              { class: 'muted' },
              D.shareBody(
                percentText(v.deductionShare.shareBp),
                formatKes(v.deductionShare.deductedKes),
                formatKes(v.deductionShare.incomeKes),
              ),
            ),
          ),
        ),
      ),
      h(
        'details',
        { class: 'table-alt' },
        h('summary', null, D.trendTable),
        dataTable({
          caption: D.trendCaption,
          hideCaption: true,
          rows: v.trend,
          columns: [
            {
              label: D.colDay,
              rowHeader: true,
              cell: (r) =>
                h(
                  'span',
                  null,
                  shortDay(r.date),
                  r.live ? h('span', { class: 'muted' }, ` (${D.live})`) : null,
                ),
            },
            { label: D.colExpected, num: true, cell: (r) => formatKes(r.expectedKes) },
            { label: D.colRemitted, num: true, cell: (r) => formatKes(r.remittedKes) },
            { label: D.colCosts, num: true, cell: (r) => formatKes(r.deductedKes) },
          ],
        }),
      ),
    ),
  );

  // ---- ranking and repeats --------------------------------------------------------------------
  const best = v.ranking[0];
  const worst = v.ranking.length > 1 ? v.ranking[v.ranking.length - 1] : undefined;
  root.append(
    h(
      'section',
      { class: 'stack' },
      sectionTitle(D.ranking),
      h('p', { class: 'muted' }, D.rankingLead),
      dataTable({
        caption: D.rankingCaption,
        hideCaption: true,
        empty: empty(D.noHistory),
        rows: v.ranking,
        columns: [
          {
            label: D.colVehicle,
            rowHeader: true,
            cell: (r) =>
              h(
                'span',
                null,
                plate(r.plate),
                r === best ? [' ', status('ok', D.best)] : null,
                r === worst ? [' ', status('warn', D.worst)] : null,
              ),
          },
          { label: D.colExpected, num: true, cell: (r) => formatKes(r.expectedKes) },
          { label: D.colRemitted, num: true, cell: (r) => formatKes(r.remittedKes) },
          { label: D.colRate, num: true, cell: (r) => percentText(r.rateBp) },
        ],
      }),
    ),
    h(
      'section',
      { class: 'stack' },
      sectionTitle(D.repeat),
      h('p', { class: 'muted' }, D.repeatLead(3)),
      v.repeatShortfalls.length
        ? h(
            'ul',
            { class: 'attention' },
            ...v.repeatShortfalls.map((r) =>
              h(
                'li',
                null,
                h(
                  'span',
                  null,
                  h('a', { href: `#/crew/${r.crewId}` }, r.name),
                  ' ',
                  plate(r.plate),
                ),
                status('warn', D.repeatDays(r.days)),
              ),
            ),
          )
        : notice('ok', null, D.repeatEmpty),
    ),
  );
  return { title: D.title, node: root };
}
