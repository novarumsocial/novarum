import 'dotenv/config';
import { BunSQLSession, drizzle } from 'drizzle-orm/bun-sql';
import { getConfig } from '../../utils/config';
import { dbQueries, dbQueriesInFlight, timed } from '../../utils/metrics';
import { relations } from './relations';

// drizzle can't tell us when a query ends, and a transaction makes sessions of its own, so this is
// the one place every query goes through
const { prepareQuery } = BunSQLSession.prototype;
Object.assign(BunSQLSession.prototype, {
  prepareQuery(this: BunSQLSession<any, any>, ...args: Parameters<typeof prepareQuery>) {
    const prepared = prepareQuery.apply(this, args);
    const { sql } = args[0];
    const execute = prepared['executor'];
    prepared['executor'] = async (params) => {
      const operation = sql.match(/^\s*(select|insert|update|delete)\b/i)?.[1]?.toLowerCase();
      const table = sql.match(/\b(?:from|into|update) "(\w+)"/i)?.[1];
      const labels = { operation: operation ?? 'other', table: table ?? 'none' };
      dbQueriesInFlight.inc();
      try {
        return await timed(dbQueries, labels, () => execute(params) as Promise<unknown>);
      } finally {
        dbQueriesInFlight.dec();
      }
    };
    return prepared;
  },
});

const db = drizzle({
  connection: process.env.DATABASE_URL || getConfig().server.database_url,
  relations,
});
export { db };
export * from './schema';
export * from './relations';
