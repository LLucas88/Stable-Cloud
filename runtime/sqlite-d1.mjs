import { DatabaseSync } from 'node:sqlite';

// The application uses the D1 prepared-statement API. Keep its transactions and
// existing quota triggers while storing data in a durable local SQLite file.
export class SqliteD1 {
  constructor(path) {
    this.database = new DatabaseSync(path);
    this.database.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
  }
  prepare(sql) { return new Prepared(this, sql, []); }
  async batch(statements) {
    if (!statements.every(s => s instanceof Prepared && s.owner === this)) throw new Error('Invalid batch statement');
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const results = statements.map(s => s.execute());
      this.database.exec('COMMIT');
      return results;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }
  async exec(sql) {
    const start = performance.now();
    this.database.exec(sql);
    return { count: 1, duration: performance.now()-start };
  }
  close() { this.database.close(); }
}

class Prepared {
  constructor(owner, sql, values) { this.owner=owner; this.sql=sql; this.values=values; }
  bind(...values) {
    const normalized = values.map(value => {
      if (value === null || typeof value === 'string' || typeof value === 'number') return value;
      if (value instanceof ArrayBuffer) return new Uint8Array(value);
      if (ArrayBuffer.isView(value)) return value;
      throw new TypeError('Unsupported database binding');
    });
    return new Prepared(this.owner,this.sql,normalized);
  }
  execute() {
    const start=performance.now();
    const stmt=this.owner.database.prepare(this.sql);
    const results=stmt.columns().length ? stmt.all(...this.values).map(row=>({...row})) : (stmt.run(...this.values), []);
    const meta=this.owner.database.prepare('SELECT changes() AS changes, last_insert_rowid() AS last_row_id').get();
    return { success:true, results, meta:{...meta,duration:performance.now()-start} };
  }
  async all() { return this.execute(); }
  async run() { return this.execute(); }
  async first(column) {
    const row=this.owner.database.prepare(this.sql).get(...this.values);
    if (!row) return null;
    if (column === undefined) return {...row};
    if (!Object.hasOwn(row,column)) throw new Error('Requested column does not exist');
    return row[column];
  }
  async raw(options={}) {
    const stmt=this.owner.database.prepare(this.sql);
    const names=stmt.columns().map(c=>c.name);
    stmt.setReturnArrays(true);
    const rows=stmt.all(...this.values);
    return options.columnNames ? [names,...rows] : rows;
  }
}
