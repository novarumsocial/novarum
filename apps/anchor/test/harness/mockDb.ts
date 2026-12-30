import { mock } from 'bun:test';

// unit tests have no database. this swaps `db` in src/db for a stub (the rest of the module,
// schema tables included, stays real). call restoreDb() in afterAll so later files in the same
// bun process see the real thing again.
const dbPath = '../../src/db';
const real = { ...(await import(dbPath)) };
// builds its queries from `db` when it loads, which a stub can't do, so stubbed tests keep the real one
const preparedPath = '../../src/db/prepared';
const prepared = { ...(await import(preparedPath)) };

export function mockDb(db: unknown) {
  mock.module(preparedPath, () => prepared);
  mock.module(dbPath, () => ({ ...real, db }));
}

export function restoreDb() {
  mock.module(dbPath, () => real);
}
