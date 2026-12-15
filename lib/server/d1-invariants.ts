import {
  D1_INVARIANT_STATEMENTS,
  D1_LEGACY_QUOTA_INDEXES,
  D1_QUOTA_CURRENCY_INDEXES,
  D1_QUOTA_INDEX_STATEMENTS,
} from '../../db/invariants.ts';

export async function initializeD1Invariants(database: D1Database) {
  const triggerNames = D1_INVARIANT_STATEMENTS.map((statement) => {
    const match = /^CREATE TRIGGER IF NOT EXISTS ([a-z0-9_]+)/u.exec(statement);
    if (!match) throw new Error('Invalid D1 invariant trigger definition.');
    return match[1];
  });
  const check = () =>
    database
      .prepare(
        `SELECT
          COUNT(CASE WHEN type = 'trigger' AND name IN (${triggerNames.map(() => '?').join(', ')})
            THEN 1 END) AS triggers,
          COUNT(CASE WHEN type = 'index' AND name IN (?, ?) THEN 1 END) AS currency_indexes,
          COUNT(CASE WHEN type = 'index' AND name IN (?, ?) THEN 1 END) AS legacy_indexes
         FROM sqlite_schema`,
      )
      .bind(...triggerNames, ...D1_QUOTA_CURRENCY_INDEXES, ...D1_LEGACY_QUOTA_INDEXES);

  type InvariantStatus = {
    triggers: number;
    currency_indexes: number;
    legacy_indexes: number;
  };

  const isComplete = (status: InvariantStatus | null | undefined) =>
    status !== null &&
    status !== undefined &&
    Number(status.triggers) === triggerNames.length &&
    Number(status.currency_indexes) === D1_QUOTA_CURRENCY_INDEXES.length &&
    Number(status.legacy_indexes) === 0;

  if (isComplete(await check().first<InvariantStatus>())) return;

  const results = await database.batch([
    ...D1_QUOTA_INDEX_STATEMENTS.map((statement) => database.prepare(statement)),
    ...D1_INVARIANT_STATEMENTS.map((statement) => database.prepare(statement)),
    check(),
  ]);
  if (!isComplete(results.at(-1)?.results[0] as InvariantStatus | undefined)) {
    throw new Error('D1 quota indexes or invariant triggers are incomplete.');
  }
}
