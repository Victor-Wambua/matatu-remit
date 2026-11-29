import type { Db } from './core.ts';

/**
 * Schema, in numbered migrations. The money tables are append-only: triggers refuse UPDATE and DELETE.
 * The few tables that change state (a deduction, a dispute, an exception, a settled week) allow exactly one
 * transition, enforced by a trigger. Closed-day lines carry the settlement identity as CHECK constraints, a
 * journal side can never exceed its entry's stated total, and days can only close in date order.
 */
const APPEND_ONLY = [
  'targets',
  'day_reductions',
  'remittances',
  'receipts',
  'daily_closes',
  'close_lines',
  'close_vehicles',
  'waivers',
  'adjustments',
  'journal_entries',
  'journal_lines',
  'audit_log',
];

const MIGRATION_1 = `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
INSERT INTO counters (name, value) VALUES ('receipt', 0), ('test_receipt', 0);

CREATE TABLE owners (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  created_at INTEGER NOT NULL
);

CREATE TABLE vehicles (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES owners(id),
  plate TEXT NOT NULL UNIQUE CHECK (length(plate) BETWEEN 4 AND 12),
  kind TEXT NOT NULL DEFAULT 'matatu' CHECK (kind IN ('matatu','bus','van')),
  route TEXT NOT NULL CHECK (length(route) BETWEEN 1 AND 60),
  capacity INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 80),
  off_dow_mask INTEGER NOT NULL DEFAULT 1 CHECK (off_dow_mask BETWEEN 0 AND 127),
  created_at INTEGER NOT NULL
);

CREATE TABLE crews (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES owners(id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  phone_hash TEXT,
  phone_masked TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE CHECK (username GLOB '[a-z0-9]*' AND length(username) BETWEEN 2 AND 40),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  role TEXT NOT NULL CHECK (role IN ('owner','manager','crew')),
  pin_hash TEXT NOT NULL,
  crew_id INTEGER REFERENCES crews(id),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at INTEGER NOT NULL,
  CHECK ((role = 'crew') = (crew_id IS NOT NULL))
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE login_attempts (
  username TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE idempotency_keys (
  key TEXT NOT NULL,
  scope TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status INTEGER NOT NULL,
  response TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (key, scope)
);

-- Who is accountable for a vehicle's target, and for what share of it (basis points). A conductor owes nothing.
CREATE TABLE assignments (
  id INTEGER PRIMARY KEY,
  crew_id INTEGER NOT NULL REFERENCES crews(id),
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  role TEXT NOT NULL CHECK (role IN ('driver','conductor')),
  share_bp INTEGER NOT NULL CHECK (share_bp BETWEEN 0 AND 10000),
  start_date TEXT NOT NULL,
  end_date TEXT,
  created_at INTEGER NOT NULL,
  CHECK (end_date IS NULL OR end_date >= start_date),
  CHECK ((role = 'conductor' AND share_bp = 0) OR (role = 'driver' AND share_bp > 0))
);
CREATE INDEX assignments_vehicle ON assignments(vehicle_id);
CREATE INDEX assignments_crew ON assignments(crew_id);

CREATE TABLE targets (
  id INTEGER PRIMARY KEY,
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  effective_from TEXT NOT NULL,
  amount_kes INTEGER NOT NULL CHECK (amount_kes BETWEEN 0 AND 1000000),
  reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX targets_vehicle ON targets(vehicle_id, effective_from);

CREATE TABLE calendar_days (
  date TEXT PRIMARY KEY,
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  created_at INTEGER NOT NULL
);

CREATE TABLE garage_spells (
  id INTEGER PRIMARY KEY,
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 200),
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  CHECK (to_date >= from_date)
);
CREATE INDEX garage_vehicle ON garage_spells(vehicle_id);

-- A breakdown at noon: the latest row for a vehicle and date wins, and only while that date is open.
CREATE TABLE day_reductions (
  id INTEGER PRIMARY KEY,
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  date TEXT NOT NULL,
  reduced_kes INTEGER NOT NULL CHECK (reduced_kes BETWEEN 0 AND 1000000),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 200),
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX reductions_vehicle ON day_reductions(vehicle_id, date);

-- Money received. A sandbox KES 1 test (is_test = 1) is stored but never counted anywhere.
CREATE TABLE remittances (
  id INTEGER PRIMARY KEY,
  crew_id INTEGER NOT NULL REFERENCES crews(id),
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0 AND amount_kes <= 10000000),
  method TEXT NOT NULL CHECK (method IN ('mpesa_prompt','cash')),
  credit_date TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  after_close_for TEXT,
  source_ref TEXT NOT NULL UNIQUE,
  mpesa_receipt TEXT,
  payer_masked TEXT,
  is_test INTEGER NOT NULL DEFAULT 0 CHECK (is_test IN (0,1)),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX remittances_crew ON remittances(crew_id, credit_date);

CREATE TABLE receipts (
  id INTEGER PRIMARY KEY,
  receipt_no TEXT NOT NULL UNIQUE,
  remittance_id INTEGER NOT NULL UNIQUE REFERENCES remittances(id),
  is_test INTEGER NOT NULL DEFAULT 0 CHECK (is_test IN (0,1)),
  issued_at INTEGER NOT NULL
);

-- A fuel, repair, fine or parking cost a crew member paid. It changes state once: pending to approved or rejected.
CREATE TABLE deductions (
  id INTEGER PRIMARY KEY,
  crew_id INTEGER NOT NULL REFERENCES crews(id),
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  for_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('fuel','repair','fine','parking')),
  amount_kes INTEGER NOT NULL CHECK (amount_kes BETWEEN 1 AND 1000000),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 200),
  slip_no TEXT NOT NULL DEFAULT '' CHECK (length(slip_no) <= 40),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  submitted_by INTEGER,
  submitted_at INTEGER NOT NULL,
  decided_by INTEGER,
  decided_at INTEGER,
  decision_note TEXT NOT NULL DEFAULT '' CHECK (length(decision_note) <= 200),
  counted_on TEXT
);
CREATE INDEX deductions_status ON deductions(status);
CREATE INDEX deductions_crew ON deductions(crew_id, for_date);
CREATE TRIGGER deductions_decide_once BEFORE UPDATE ON deductions
BEGIN
  SELECT RAISE(ABORT, 'a decided deduction cannot change') WHERE OLD.status != 'pending';
  SELECT RAISE(ABORT, 'a decision must be approved or rejected') WHERE NEW.status = 'pending';
  SELECT RAISE(ABORT, 'only the decision can change') WHERE
    NEW.crew_id != OLD.crew_id OR NEW.vehicle_id != OLD.vehicle_id OR NEW.for_date != OLD.for_date
    OR NEW.kind != OLD.kind OR NEW.amount_kes != OLD.amount_kes OR NEW.reason != OLD.reason
    OR NEW.slip_no != OLD.slip_no OR NEW.submitted_at != OLD.submitted_at;
END;
CREATE TRIGGER deductions_no_delete BEFORE DELETE ON deductions BEGIN SELECT RAISE(ABORT, 'deductions cannot be deleted'); END;

CREATE TABLE disputes (
  id INTEGER PRIMARY KEY,
  crew_id INTEGER NOT NULL REFERENCES crews(id),
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  for_date TEXT NOT NULL,
  text TEXT NOT NULL CHECK (length(text) BETWEEN 3 AND 400),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  resolved_by INTEGER,
  resolved_at INTEGER,
  resolution TEXT NOT NULL DEFAULT '' CHECK (length(resolution) <= 400),
  adjustment_id INTEGER
);
CREATE TRIGGER disputes_resolve_once BEFORE UPDATE ON disputes
BEGIN
  SELECT RAISE(ABORT, 'a resolved dispute cannot change') WHERE OLD.status != 'open';
  SELECT RAISE(ABORT, 'only the resolution can change') WHERE
    NEW.crew_id != OLD.crew_id OR NEW.vehicle_id != OLD.vehicle_id OR NEW.for_date != OLD.for_date OR NEW.text != OLD.text;
END;
CREATE TRIGGER disputes_no_delete BEFORE DELETE ON disputes BEGIN SELECT RAISE(ABORT, 'disputes cannot be deleted'); END;

-- A correction is a new signed entry, never an edit. Positive: the crew owes more. Negative: owes less.
CREATE TABLE adjustments (
  id INTEGER PRIMARY KEY,
  crew_id INTEGER NOT NULL REFERENCES crews(id),
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  for_date TEXT NOT NULL,
  effective_date TEXT NOT NULL,
  amount_kes INTEGER NOT NULL CHECK (amount_kes != 0 AND amount_kes BETWEEN -1000000 AND 1000000),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 400),
  dispute_id INTEGER REFERENCES disputes(id),
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX adjustments_crew ON adjustments(crew_id, effective_date);

-- An owner's waiver of part of what a crew owes, with a reason. The rule's own forgiveness is recorded on the close line.
CREATE TABLE waivers (
  id INTEGER PRIMARY KEY,
  crew_id INTEGER NOT NULL REFERENCES crews(id),
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  for_date TEXT,
  effective_date TEXT NOT NULL,
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0 AND amount_kes <= 10000000),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 400),
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX waivers_crew ON waivers(crew_id, effective_date);

CREATE TABLE daily_closes (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL UNIQUE,
  closed_at INTEGER NOT NULL,
  closed_by INTEGER,
  early INTEGER NOT NULL DEFAULT 0 CHECK (early IN (0,1)),
  rule TEXT NOT NULL
);
-- Days close in date order, one at a time.
CREATE TRIGGER daily_closes_in_order BEFORE INSERT ON daily_closes
WHEN (SELECT COUNT(*) FROM daily_closes) > 0
BEGIN
  SELECT RAISE(ABORT, 'days close in date order')
  WHERE date(NEW.date, '-1 day') != (SELECT MAX(date) FROM daily_closes);
END;

-- One row per vehicle per closed day: what kind of day it was and what the target came to.
CREATE TABLE close_vehicles (
  id INTEGER PRIMARY KEY,
  close_id INTEGER NOT NULL REFERENCES daily_closes(id),
  date TEXT NOT NULL,
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  status TEXT NOT NULL CHECK (status IN ('working','off_weekday','holiday','garage')),
  base_kes INTEGER NOT NULL CHECK (base_kes >= 0),
  effective_kes INTEGER NOT NULL CHECK (effective_kes >= 0),
  unassigned_kes INTEGER NOT NULL CHECK (unassigned_kes >= 0),
  reduction_reason TEXT NOT NULL DEFAULT '',
  UNIQUE (date, vehicle_id)
);

-- One row per crew per closed day. The settlement identity is a constraint, not just code.
CREATE TABLE close_lines (
  id INTEGER PRIMARY KEY,
  close_id INTEGER NOT NULL REFERENCES daily_closes(id),
  date TEXT NOT NULL,
  crew_id INTEGER NOT NULL REFERENCES crews(id),
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  share_bp INTEGER NOT NULL,
  opening_kes INTEGER NOT NULL,
  target_kes INTEGER NOT NULL CHECK (target_kes >= 0),
  adjusted_kes INTEGER NOT NULL,
  expected_kes INTEGER NOT NULL,
  remitted_kes INTEGER NOT NULL CHECK (remitted_kes >= 0),
  deducted_kes INTEGER NOT NULL CHECK (deducted_kes >= 0),
  waived_kes INTEGER NOT NULL CHECK (waived_kes >= 0),
  carried_kes INTEGER NOT NULL,
  closing_kes INTEGER NOT NULL,
  rule_waived_kes INTEGER NOT NULL DEFAULT 0 CHECK (rule_waived_kes >= 0),
  UNIQUE (date, crew_id),
  CHECK (expected_kes = target_kes + adjusted_kes),
  CHECK (expected_kes = remitted_kes + deducted_kes + waived_kes + carried_kes),
  CHECK (closing_kes = opening_kes + carried_kes)
);
CREATE INDEX close_lines_crew ON close_lines(crew_id, date);
CREATE INDEX close_lines_vehicle ON close_lines(vehicle_id, date);

CREATE TABLE journal_entries (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  biz_date TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref_type TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  total_kes INTEGER NOT NULL CHECK (total_kes > 0),
  created_by INTEGER
);
CREATE TABLE journal_lines (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES journal_entries(id),
  account TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('D','C')),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  crew_id INTEGER REFERENCES crews(id),
  vehicle_id INTEGER REFERENCES vehicles(id)
);
CREATE INDEX journal_lines_entry ON journal_lines(entry_id);
CREATE INDEX journal_lines_crew ON journal_lines(crew_id, account);
CREATE TRIGGER journal_lines_within_total AFTER INSERT ON journal_lines
BEGIN
  SELECT RAISE(ABORT, 'journal side exceeds the entry total')
  WHERE (SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE entry_id = NEW.entry_id AND side = NEW.side)
      > (SELECT total_kes FROM journal_entries WHERE id = NEW.entry_id);
END;

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  actor_id INTEGER,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  request_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX audit_entity ON audit_log(entity, entity_id);

-- A settled week is frozen. It changes once: to reopened, by the owner, with a reason.
CREATE TABLE weeks (
  id INTEGER PRIMARY KEY,
  week_end TEXT NOT NULL,
  version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('settled','reopened')),
  checksum TEXT NOT NULL,
  settled_at INTEGER NOT NULL,
  settled_by INTEGER,
  reopened_at INTEGER,
  reopened_by INTEGER,
  reopen_reason TEXT NOT NULL DEFAULT '',
  UNIQUE (week_end, version)
);
CREATE TRIGGER weeks_reopen_once BEFORE UPDATE ON weeks
BEGIN
  SELECT RAISE(ABORT, 'only a settled week can be reopened') WHERE OLD.status != 'settled' OR NEW.status != 'reopened';
  SELECT RAISE(ABORT, 'only the reopen fields can change') WHERE
    NEW.week_end != OLD.week_end OR NEW.version != OLD.version OR NEW.checksum != OLD.checksum OR NEW.settled_at != OLD.settled_at;
END;
CREATE TRIGGER weeks_no_delete BEFORE DELETE ON weeks BEGIN SELECT RAISE(ABORT, 'weeks cannot be deleted'); END;

-- Payments that need a person: a late success, or a success the gateway could not verify.
CREATE TABLE exceptions (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('gateway_review')),
  source_ref TEXT NOT NULL UNIQUE,
  request_id TEXT,
  crew_id INTEGER REFERENCES crews(id),
  vehicle_id INTEGER REFERENCES vehicles(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  mpesa_receipt TEXT,
  phone_masked TEXT,
  details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','applied','dismissed')),
  resolution TEXT NOT NULL DEFAULT '' CHECK (length(resolution) <= 400),
  remittance_id INTEGER REFERENCES remittances(id),
  resolved_by INTEGER,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TRIGGER exceptions_resolve_once BEFORE UPDATE ON exceptions
BEGIN
  SELECT RAISE(ABORT, 'a resolved exception cannot change') WHERE OLD.status != 'open';
  SELECT RAISE(ABORT, 'only the resolution can change') WHERE
    NEW.source_ref != OLD.source_ref OR NEW.amount_kes != OLD.amount_kes OR NEW.crew_id IS NOT OLD.crew_id;
END;
CREATE TRIGGER exceptions_no_delete BEFORE DELETE ON exceptions BEGIN SELECT RAISE(ABORT, 'exceptions cannot be deleted'); END;

CREATE TABLE payment_requests (
  id TEXT PRIMARY KEY,
  crew_id INTEGER NOT NULL REFERENCES crews(id),
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  provider TEXT NOT NULL CHECK (provider IN ('simulator','gateway','sandbox')),
  idem_key TEXT NOT NULL UNIQUE,
  gateway_payment_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('creating','pending','succeeded','failed','cancelled','timed_out','needs_review')),
  flags TEXT NOT NULL DEFAULT '[]',
  result_desc TEXT NOT NULL DEFAULT '',
  receipt TEXT,
  remittance_id INTEGER REFERENCES remittances(id),
  phone_masked TEXT,
  requested_by INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_polled_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX payment_requests_crew ON payment_requests(crew_id);
`;

const appendOnlyTriggers = (): string =>
  APPEND_ONLY.map(
    (t) => `
CREATE TRIGGER ${t}_no_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;
CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;`,
  ).join('\n');

/** Bump when the schema changes; the browser demo keeps its saved database only for the same version. */
export const SCHEMA_VERSION = 1;

export function migrate(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  const current = row?.user_version ?? 0;
  if (current >= SCHEMA_VERSION) return;
  db.exec('BEGIN');
  try {
    if (current < 1) {
      db.exec(MIGRATION_1);
      db.exec(appendOnlyTriggers());
    }
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
