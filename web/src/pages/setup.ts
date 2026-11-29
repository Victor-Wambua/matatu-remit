import type { SetupView } from '../../../server/domain/reports.ts';
import { proRata } from '../../../shared/targets.ts';
import { parseKes } from '../../../shared/money.ts';
import { addDays } from '../../../shared/time.ts';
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
  tabBar,
  type FieldSpec,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { clockText, formatKes, percentText, shortDay, kesOf } from '../lib/format.ts';
import { refresh, type RenderResult } from '../lib/router.ts';
import { plate } from '../lib/widgets.ts';
import { S } from '../strings.ts';

const T = S.setup;
const TABS = [
  ['rules', T.tabs.rules],
  ['vehicles', T.tabs.vehicles],
  ['crews', T.tabs.crews],
  ['calendar', T.tabs.calendar],
] as const;

const dayOptions = T.weekdays.map((label, i) => ({ value: String(i), label }));
const parseClock = (v: string): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const mins = Number(m[1]) * 60 + Number(m[2]);
  return Number(m[1]) < 24 && Number(m[2]) < 60 ? mins : null;
};

export async function setupPage(q: URLSearchParams): Promise<RenderResult> {
  const tab = TABS.some(([id]) => id === q.get('tab')) ? (q.get('tab') as string) : 'rules';
  const v = await api.get<SetupView>('/api/setup');
  const root = h('div', { class: 'stack-l' }, pageHead(T.title), tabBar('/setup', TABS, tab));
  if (tab === 'rules') root.append(rulesTab(v));
  else if (tab === 'vehicles') root.append(vehiclesTab(v));
  else if (tab === 'crews') root.append(crewsTab(v));
  else root.append(calendarTab(v));
  return { title: T.title, node: root };
}

// ---- rules -----------------------------------------------------------------------------------------------

function rulesTab(v: SetupView): HTMLElement {
  const r = v.rules;
  const form = buildForm({
    name: 'rules',
    submitLabel: T.saveRules,
    fields: [
      {
        name: 'cutoff',
        label: T.cutoff,
        hint: T.cutoffHint,
        kind: 'text',
        required: true,
        value: clockText(r.cutoffMin),
        validate: (x) => (parseClock(x) === null ? 'Use a time like 20:00.' : null),
      },
      {
        name: 'carry',
        label: T.carry,
        kind: 'select',
        required: true,
        value: r.carry.kind,
        options: [
          { value: 'full', label: T.carryFull },
          { value: 'cap', label: T.carryCap },
          { value: 'forgive', label: T.carryForgive },
        ],
      },
      {
        name: 'capKes',
        label: T.cap,
        hint: T.capHint,
        kind: 'kes',
        value: r.carry.kind === 'cap' ? r.carry.capKes : '',
        min: 0,
      },
      {
        name: 'dow',
        label: T.dow,
        hint: T.dowHint,
        kind: 'select',
        required: true,
        value: String(r.settlementDow),
        options: dayOptions,
      },
    ],
    onSubmit: async (x) => {
      const carry = x.carry as 'full' | 'cap' | 'forgive';
      const cap = parseKes(x.capKes ?? '');
      if (carry === 'cap' && cap === null)
        throw new ApiError(422, 'invalid', S.errors.wholeShillings, 'capKes');
      await api.post('/api/rules', {
        cutoffMin: parseClock(x.cutoff ?? ''),
        carry,
        ...(carry === 'cap' ? { capKes: cap } : {}),
        settlementDow: Number(x.dow),
      });
      toast(T.rulesSaved);
      refresh();
    },
  });
  return h('section', { class: 'stack' }, h('p', { class: 'muted' }, T.rulesLead), form.el);
}

// ---- vehicles --------------------------------------------------------------------------------------------

function vehiclesTab(v: SetupView): HTMLElement {
  const earliest = v.earliestChange;
  const add = buildForm({
    name: 'add-vehicle',
    submitLabel: T.addVehicle,
    fields: [
      {
        name: 'plate',
        label: T.plate,
        hint: T.plateHint,
        required: true,
        maxlength: 12,
        validate: (x) => (x.length < 4 ? S.errors.atLeastN(4) : null),
      },
      { name: 'route', label: T.route, required: true, maxlength: 60 },
      {
        name: 'kind',
        label: T.kind,
        kind: 'select',
        required: true,
        value: 'matatu',
        options: Object.entries(T.kinds).map(([value, label]) => ({ value, label })),
      },
      {
        name: 'capacity',
        label: T.capacity,
        kind: 'int',
        required: true,
        value: 14,
        min: 1,
        max: 80,
      },
      { name: 'targetKes', label: T.target, kind: 'kes', required: true, min: 1, max: 1_000_000 },
      {
        name: 'effectiveFrom',
        label: T.startFrom,
        hint: T.startFromHint(shortDay(earliest)),
        kind: 'date',
        required: true,
        value: earliest,
      },
    ],
    rows: [
      ['plate', 'route'],
      ['kind', 'capacity'],
      ['targetKes', 'effectiveFrom'],
    ],
    extra: offDaysField('add-off', [0]).root,
    onSubmit: async (x, key) => {
      const offDays = [
        ...add.el.querySelectorAll<HTMLInputElement>('input[name="add-off"]:checked'),
      ].map((i) => Number(i.value));
      await api.post(
        '/api/vehicles',
        {
          plate: x.plate,
          route: x.route,
          kind: x.kind,
          capacity: Number(x.capacity),
          offDays,
          targetKes: kesOf(x.targetKes),
          effectiveFrom: x.effectiveFrom,
        },
        key,
      );
      toast(T.vehicleAdded);
      refresh();
    },
  });
  const root = h('div', { class: 'stack-l' });
  for (const veh of v.vehicles) root.append(vehicleBlock(v, veh));
  root.append(h('section', { class: 'stack' }, sectionTitle(T.vehiclesAdd), add.el));
  return root;
}

function offDaysField(name: string, selected: number[]): { root: HTMLElement } {
  return {
    root: h(
      'fieldset',
      null,
      h('legend', null, T.offDays),
      h(
        'div',
        { class: 'cluster' },
        ...T.weekdays.map((label, i) => {
          const id = `${name}-${i}`;
          return h(
            'span',
            { class: 'check' },
            h('input', {
              type: 'checkbox',
              id,
              name,
              value: String(i),
              checked: selected.includes(i),
            }),
            h('label', { for: id }, label),
          );
        }),
      ),
    ),
  };
}

function vehicleBlock(v: SetupView, veh: SetupView['vehicles'][number]): HTMLElement {
  const earliest = v.earliestChange;
  const section = h(
    'section',
    { class: 'stack' },
    h('h2', null, plate(veh.plate), ' ', veh.route),
    h(
      'p',
      { class: 'muted' },
      `${T.kinds[veh.kind] ?? veh.kind}, ${veh.capacity}. ${T.currentTarget(formatKes(veh.currentTargetKes))}`,
    ),
  );
  if (veh.unassignedBp > 0)
    section.append(notice('warn', null, T.shareLeft(percentText(veh.unassignedBp))));

  // who is on it
  section.append(
    h('h3', null, T.crewOn),
    dataTable({
      caption: T.crewOnCaption,
      hideCaption: true,
      wide: true,
      empty: empty('Nobody is assigned.'),
      rows: veh.assignments,
      columns: [
        { label: T.colCrew, rowHeader: true, cell: (a) => a.crewName },
        { label: T.colRole, cell: (a) => (a.role === 'driver' ? T.roleDriver : T.roleConductor) },
        {
          label: T.colShare,
          num: true,
          cell: (a) => (a.role === 'driver' ? percentText(a.shareBp) : ''),
        },
        { label: T.colSince, cell: (a) => shortDay(a.startDate) },
        { label: T.colUntil, cell: (a) => (a.endDate ? shortDay(a.endDate) : '') },
        {
          label: '',
          cell: (a) =>
            a.endDate
              ? ''
              : button(T.endAssign, {
                  small: true,
                  ariaLabel: `${T.endAssign}: ${a.crewName}, ${veh.plate}`,
                  onclick: () =>
                    askDialog({
                      title: T.endAssignTitle,
                      body: [h('p', null, T.endAssignBody)],
                      fields: [
                        {
                          name: 'lastDay',
                          label: T.lastDay,
                          kind: 'date',
                          required: true,
                          value: addDays(v.firstOpen, -1),
                        },
                      ],
                      submitLabel: T.endAssign,
                      onSubmit: async (x) => {
                        await api.post(`/api/assignments/${a.id}/end`, { lastDay: x.lastDay });
                        toast(T.endedOk);
                        refresh();
                      },
                    }),
                }),
        },
      ],
    }),
  );

  // target history and change
  section.append(
    h(
      'details',
      { class: 'table-alt' },
      h('summary', null, T.targetHistory),
      dataTable({
        caption: T.targetHistoryCaption,
        hideCaption: true,
        rows: veh.targets,
        columns: [
          { label: T.colFrom, rowHeader: true, cell: (t) => shortDay(t.effectiveFrom) },
          { label: T.colAmount, num: true, cell: (t) => formatKes(t.amountKes) },
          { label: T.colReason, cell: (t) => t.reason },
        ],
      }),
    ),
  );
  const change = buildForm({
    name: `target-${veh.id}`,
    submitLabel: T.changeSubmit,
    fields: [
      {
        name: 'amountKes',
        label: T.newTarget,
        kind: 'kes',
        required: true,
        min: 1,
        max: 1_000_000,
        value: veh.currentTargetKes,
      },
      {
        name: 'effectiveFrom',
        label: T.changeFrom,
        hint: T.startFromHint(shortDay(earliest)),
        kind: 'date',
        required: true,
        value: earliest,
      },
      {
        name: 'reason',
        label: T.changeReason,
        hint: T.changeReasonHint,
        required: true,
        maxlength: 200,
        validate: (x) => (x.length < 3 ? S.errors.atLeastN(3) : null),
      },
    ],
    onSubmit: async (x, key) => {
      await api.post(
        `/api/vehicles/${veh.id}/target`,
        { effectiveFrom: x.effectiveFrom, amountKes: kesOf(x.amountKes), reason: x.reason },
        key,
      );
      toast(T.targetChanged);
      refresh();
    },
  });
  section.append(
    h('details', { class: 'table-alt' }, h('summary', null, T.changeTarget), change.el),
  );

  // off days
  const off = offDaysField(`off-${veh.id}`, veh.offDays);
  const offForm = h(
    'form',
    { class: 'form', novalidate: true, 'aria-label': `${T.offDays}: ${veh.plate}` },
    off.root,
    button(T.offDaysSave, { type: 'submit', kind: 'primary' }),
  );
  offForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const days = [
      ...offForm.querySelectorAll<HTMLInputElement>(`input[name="off-${veh.id}"]:checked`),
    ].map((i) => Number(i.value));
    await api.post(`/api/vehicles/${veh.id}/off-days`, { offDays: days });
    toast(T.offDaysSaved);
    refresh();
  });
  section.append(h('details', { class: 'table-alt' }, h('summary', null, T.offDays), offForm));

  // garage
  const garage = buildForm({
    name: `garage-${veh.id}`,
    submitLabel: T.garageSubmit,
    fields: [
      { name: 'from', label: T.garageFrom, kind: 'date', required: true, value: v.firstOpen },
      { name: 'to', label: T.garageTo, kind: 'date', required: true, value: v.firstOpen },
      {
        name: 'reason',
        label: T.garageReason,
        required: true,
        maxlength: 200,
        validate: (x) => (x.length < 3 ? S.errors.atLeastN(3) : null),
      },
    ],
    rows: [['from', 'to'], ['reason']],
    onSubmit: async (x, key) => {
      await api.post(
        `/api/vehicles/${veh.id}/garage`,
        { from: x.from, to: x.to, reason: x.reason },
        key,
      );
      toast(T.garageDone);
      refresh();
    },
  });
  section.append(
    h(
      'details',
      { class: 'table-alt' },
      h('summary', null, T.garage),
      veh.garage.length
        ? h(
            'ul',
            null,
            ...veh.garage.map((g) =>
              h(
                'li',
                null,
                T.garageLine(shortDay(g.from), shortDay(g.to), g.reason),
                ' ',
                button(T.backOn, {
                  small: true,
                  ariaLabel: `${T.backOn}: ${veh.plate}, ${T.garageLine(shortDay(g.from), shortDay(g.to), g.reason)}`,
                  onclick: () =>
                    askDialog({
                      title: T.backOn,
                      fields: [
                        {
                          name: 'backOn',
                          label: T.backOn,
                          kind: 'date',
                          required: true,
                          value: g.to > v.firstOpen ? v.firstOpen : g.to,
                        },
                      ],
                      submitLabel: T.backOn,
                      onSubmit: async (x) => {
                        await api.post(`/api/garage/${g.id}/end`, { backOn: x.backOn });
                        toast(T.backOnDone);
                        refresh();
                      },
                    }),
                }),
              ),
            ),
          )
        : h('p', { class: 'muted' }, T.garageNone),
      h('h3', null, T.garageAdd),
      garage.el,
    ),
  );

  // breakdown
  const reduce = buildForm({
    name: `reduce-${veh.id}`,
    submitLabel: T.reduceSubmit,
    fields: [
      { name: 'date', label: T.reduceDay, kind: 'date', required: true, value: v.today },
      {
        name: 'until',
        label: T.reduceHours,
        hint: T.reduceHoursHint,
        kind: 'text',
        placeholder: undefined,
        value: '',
        enterkeyhint: 'next',
        validate: (x) => (x !== '' && parseClock(x) === null ? 'Use a time like 12:00.' : null),
      } as FieldSpec,
      {
        name: 'reducedKes',
        label: T.reduceTo,
        kind: 'kes',
        required: true,
        min: 0,
        max: 1_000_000,
      },
      {
        name: 'reason',
        label: T.reduceReason,
        required: true,
        maxlength: 200,
        validate: (x) => (x.length < 3 ? S.errors.atLeastN(3) : null),
      },
    ],
    rows: [['date', 'until'], ['reducedKes'], ['reason']],
    onSubmit: async (x, key) => {
      await api.post(
        `/api/vehicles/${veh.id}/reduce`,
        { date: x.date, reducedKes: kesOf(x.reducedKes), reason: x.reason },
        key,
      );
      toast(T.reduceDone);
      refresh();
    },
  });
  const until = reduce.field('until').input as HTMLInputElement;
  until.addEventListener('blur', () => {
    const m = parseClock(until.value);
    // A 05:00 to 22:00 working day: the pro-rata amount is a suggestion the owner can overwrite.
    if (m !== null)
      reduce.set(
        'reducedKes',
        String(proRata(veh.currentTargetKes, Math.max(0, m - 5 * 60), 17 * 60)),
      );
  });
  section.append(
    h(
      'details',
      { class: 'table-alt' },
      h('summary', null, T.reduce),
      h('p', { class: 'muted' }, T.reduceLead),
      reduce.el,
    ),
  );
  return section;
}

// ---- crews -----------------------------------------------------------------------------------------------

function crewsTab(v: SetupView): HTMLElement {
  const add = buildForm({
    name: 'add-crew',
    submitLabel: T.crewSubmit,
    fields: [
      {
        name: 'name',
        label: T.crewName,
        hint: T.crewNameHint,
        required: true,
        maxlength: 80,
        autocomplete: 'off',
      },
      { name: 'phone', label: T.crewPhone, hint: T.crewPhoneHint, kind: 'tel', maxlength: 20 },
      {
        name: 'username',
        label: T.crewUser,
        hint: T.crewUserHint,
        required: true,
        maxlength: 40,
        validate: (x) =>
          /^[a-z0-9]{2,40}$/.test(x) ? null : 'Use 2 to 40 lowercase letters or digits.',
      },
      {
        name: 'pin',
        label: T.crewPin,
        hint: T.crewPinHint,
        kind: 'password',
        required: true,
        maxlength: 12,
        autocomplete: 'new-password',
        inputmode: 'numeric',
        validate: (x) => (/^\d{6,12}$/.test(x) ? null : 'Use 6 to 12 digits.'),
      },
    ],
    onSubmit: async (x, key) => {
      await api.post(
        '/api/crews',
        { name: x.name, phone: x.phone ?? '', username: x.username, pin: x.pin },
        key,
      );
      toast(T.crewAdded);
      refresh();
    },
  });
  const assign = buildForm({
    name: 'assign-crew',
    submitLabel: T.assignSubmit,
    fields: [
      {
        name: 'crewId',
        label: T.assignCrew,
        kind: 'select',
        required: true,
        value: '',
        options: [
          { value: '', label: S.approvals.cashChoose },
          ...v.crews.map((c) => ({ value: String(c.id), label: c.name })),
        ],
        validate: (x) => (x === '' ? S.errors.required : null),
      },
      {
        name: 'vehicleId',
        label: T.assignVehicle,
        kind: 'select',
        required: true,
        value: '',
        options: [
          { value: '', label: 'Choose a vehicle' },
          ...v.vehicles.map((x) => ({ value: String(x.id), label: x.plate })),
        ],
        validate: (x) => (x === '' ? S.errors.required : null),
      },
      {
        name: 'role',
        label: T.assignRole,
        kind: 'select',
        required: true,
        value: 'driver',
        options: [
          { value: 'driver', label: T.roleDriver },
          { value: 'conductor', label: T.roleConductor },
        ],
      },
      {
        name: 'share',
        label: T.assignShare,
        hint: T.assignShareHint,
        kind: 'int',
        value: 100,
        min: 0,
        max: 100,
      },
      {
        name: 'startDate',
        label: T.assignFrom,
        kind: 'date',
        required: true,
        value: v.earliestChange,
      },
    ],
    rows: [['crewId', 'vehicleId'], ['role', 'share'], ['startDate']],
    onSubmit: async (x, key) => {
      await api.post(
        '/api/assignments',
        {
          crewId: Number(x.crewId),
          vehicleId: Number(x.vehicleId),
          role: x.role,
          shareBp: x.role === 'conductor' ? 0 : Number(x.share) * 100,
          startDate: x.startDate,
        },
        key,
      );
      toast(T.assigned);
      refresh();
    },
  });
  return h(
    'div',
    { class: 'stack-l' },
    h(
      'section',
      { class: 'stack' },
      sectionTitle(T.crewList),
      dataTable({
        caption: T.crewListCaption,
        hideCaption: true,
        wide: true,
        rows: v.crews,
        columns: [
          { label: T.colName, rowHeader: true, cell: (c) => c.name },
          { label: T.colVehicle, cell: (c) => (c.plate ? plate(c.plate) : T.noVehicle) },
          { label: T.colLogin, cell: (c) => c.username ?? T.none },
          { label: T.colPhone, cell: (c) => c.phoneMasked ?? T.none },
        ],
      }),
    ),
    h('section', { class: 'stack' }, sectionTitle(T.assignTitle), assign.el),
    h('section', { class: 'stack' }, sectionTitle(T.crewsAdd), add.el),
  );
}

// ---- calendar --------------------------------------------------------------------------------------------

function calendarTab(v: SetupView): HTMLElement {
  const add = buildForm({
    name: 'add-holiday',
    submitLabel: T.holidaySubmit,
    fields: [
      { name: 'date', label: T.holidayDate, kind: 'date', required: true, value: v.earliestChange },
      { name: 'label', label: T.holidayLabel, required: true, maxlength: 60 },
    ],
    onSubmit: async (x, key) => {
      await api.post('/api/calendar', { date: x.date, label: x.label }, key);
      toast(T.holidayAdded);
      refresh();
    },
  });
  return h(
    'div',
    { class: 'stack-l' },
    h('p', { class: 'muted' }, T.calendarLead),
    h(
      'section',
      { class: 'stack' },
      sectionTitle(T.holidays),
      dataTable({
        caption: T.holidaysCaption,
        hideCaption: true,
        empty: empty(T.holidaysNone),
        rows: v.holidays,
        columns: [
          { label: T.holidayDate, rowHeader: true, cell: (r) => shortDay(r.date) },
          { label: T.holidayLabel, cell: (r) => r.label },
          {
            label: '',
            cell: (r) =>
              button(T.remove, {
                small: true,
                ariaLabel: `${T.remove}: ${r.label}, ${shortDay(r.date)}`,
                onclick: async () => {
                  await api.post('/api/calendar/remove', { date: r.date });
                  toast(T.removed);
                  refresh();
                },
              }),
          },
        ],
      }),
    ),
    h('section', { class: 'stack' }, add.el),
  );
}
