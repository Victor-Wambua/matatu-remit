import { run, insert } from '../db/core.ts';
import type { Db } from '../db/core.ts';

/** The empty book: one owner and the default rules. Everything else is added through the domain code. */
export function initBooks(
  db: Db,
  opts: { now: number; booksStart: string; ownerName: string },
): number {
  const ownerId = insert(
    db,
    'INSERT INTO owners (name, created_at) VALUES (?,?)',
    opts.ownerName,
    opts.now,
  );
  const put = (k: string, v: string) =>
    run(db, 'INSERT INTO settings (key, value) VALUES (?,?)', k, v);
  put('books_start', opts.booksStart);
  put('cutoff_min', String(20 * 60));
  put('carry_rule', 'full');
  put('carry_cap_kes', '0');
  put('settlement_dow', '0');
  return ownerId;
}
