'use strict';
/**
 * Postgres data layer.
 *  - Production: DATABASE_URL = Neon Postgres (pooled connection string, sslmode=require).
 *  - Local dev / tests: embedded Postgres (PGlite) in ./data/pglite, or in memory with PGLITE_DIR=memory.
 * Queries use `?` placeholders (converted to $1..$n) and are always parameterised.
 */
const path = require('node:path');
const fs = require('node:fs');

const SCHEMA = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
// plpgsql bodies contain ';', so safety.sql separates its statements with "-- ;;" lines
const SAFETY = fs.readFileSync(path.join(__dirname, 'safety.sql'), 'utf8');

const toPg = (sql) => {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
};

let driverPromise = null;

/** Returns { query(text, params) -> {rows, rowCount}, transaction(fn), kind } */
function driver() {
  if (driverPromise) return driverPromise;
  driverPromise = (async () => {
    if (process.env.DATABASE_URL) {
      const { Pool, types } = require('pg');
      types.setTypeParser(20, (v) => parseInt(v, 10)); // int8 (COUNT)
      types.setTypeParser(1700, (v) => parseFloat(v)); // numeric (ROUND/AVG)
      const pool = new Pool({
        connectionString: process.env.DATABASE_URL,
        max: Number(process.env.PG_POOL_MAX || 3),
        idleTimeoutMillis: 10000,
        connectionTimeoutMillis: 15000,
        ssl: /sslmode=disable/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: process.env.PG_SSL_NO_VERIFY !== 'true' },
      });
      pool.on('error', (e) => console.error('pg pool error', e.message));
      return {
        kind: 'postgres',
        query: (text, params) => pool.query(text, params),
        async transaction(fn) {
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            const r = await fn({ query: (t, p) => client.query(t, p) });
            await client.query('COMMIT');
            return r;
          } catch (e) {
            await client.query('ROLLBACK').catch(() => {});
            throw e;
          } finally {
            client.release();
          }
        },
      };
    }
    const { PGlite } = await import('@electric-sql/pglite');
    const dir = process.env.PGLITE_DIR || path.join(__dirname, '..', 'data', 'pglite');
    if (dir !== 'memory') fs.mkdirSync(dir, { recursive: true });
    const pg = new PGlite(dir === 'memory' ? undefined : dir, {
      parsers: { 20: (v) => parseInt(v, 10), 1700: (v) => parseFloat(v) },
    });
    await pg.waitReady;
    const wrap = (q) => async (text, params) => {
      const r = await q.query(text, params || []);
      return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
    };
    return {
      kind: 'pglite',
      query: wrap(pg),
      transaction: (fn) => pg.transaction((tx) => fn({ query: wrap(tx) })),
    };
  })();
  return driverPromise;
}

let readyPromise = null;
/** Creates tables once per process (advisory lock guards concurrent cold starts). */
function ready() {
  if (!readyPromise) {
    readyPromise = (async () => {
      const d = await driver();
      await d.transaction(async (c) => {
        await c.query('SELECT pg_advisory_xact_lock(9182001)');
        for (const stmt of SCHEMA.split(';').map((s) => s.trim()).filter(Boolean)) await c.query(stmt);
        for (const stmt of SAFETY.split(/^-- ;;$/m).map((s) => s.trim()).filter((s) => s.replace(/^--.*$/gm, '').trim())) await c.query(stmt);
      });
    })().catch((e) => {
      readyPromise = null;
      throw e;
    });
  }
  return readyPromise;
}

function api(q) {
  return {
    async one(sql, ...params) {
      const r = await q(toPg(sql), params);
      return r.rows[0];
    },
    async all(sql, ...params) {
      return (await q(toPg(sql), params)).rows;
    },
    /** Runs a statement; returns { changes, rows } */
    async run(sql, ...params) {
      const r = await q(toPg(sql), params);
      return { changes: r.rowCount, rows: r.rows };
    },
    /** INSERT ... and return the new row id */
    async insert(sql, ...params) {
      const r = await q(toPg(sql) + ' RETURNING id', params);
      return r.rows[0] ? Number(r.rows[0].id) : null;
    },
  };
}

const rootQuery = async (text, params) => {
  await ready();
  const d = await driver();
  return d.query(text, params);
};
const root = api(rootQuery);

/** Runs fn(t) inside a transaction; t has one/all/run/insert. */
async function tx(fn) {
  await ready();
  const d = await driver();
  return d.transaction((c) => fn(api(c.query)));
}

async function logActivity({ actorType, actorId = null, actorLabel = null, action, detail = null, courseId = null, ip = null }) {
  try {
    await root.run(
      'INSERT INTO activities (actor_type, actor_id, actor_label, action, detail, course_id, ip) VALUES (?,?,?,?,?,?,?)',
      actorType, actorId, actorLabel, action, detail ? String(detail).slice(0, 500) : null, courseId, ip
    );
  } catch (e) {
    console.error('activity log failed', e.message);
  }
}

module.exports = { ...root, tx, ready, logActivity, driver };
