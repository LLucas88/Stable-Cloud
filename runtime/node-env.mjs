import { isAbsolute } from 'node:path';
import { SqliteD1 } from './sqlite-d1.mjs';

const databaseKey=Symbol.for('stable-cloud.sqlite.database');
export const env = new Proxy({}, {
  get(_target,key) {
    if (key !== 'DB') return typeof key === 'string' ? process.env[key] : undefined;
    const file=process.env.STABLE_DATABASE_PATH;
    if (!file || !isAbsolute(file)) throw new Error('STABLE_DATABASE_PATH must be an absolute path');
    globalThis[databaseKey] ??= new SqliteD1(file);
    return globalThis[databaseKey];
  },
});
