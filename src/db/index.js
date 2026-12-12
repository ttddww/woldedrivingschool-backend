const { Pool, types } = require("pg");
const { AsyncLocalStorage } = require("async_hooks");
const fs = require("fs");
const path = require("path");
const config = require("../config");

// PostgreSQL BIGINT values are returned as numbers.
// Note: JavaScript numbers are only exact up to Number.MAX_SAFE_INTEGER.
types.setTypeParser(20, (value) => Number(value));

const transactionStorage = new AsyncLocalStorage();

if (!config.databaseUrl) {
  throw new Error(
    "DATABASE_URL is required. Set it to your Supabase PostgreSQL connection string in backend/.env.",
  );
}

const pool = new Pool({
  connectionString: config.databaseUrl,
  max: Number(process.env.DB_POOL_MAX || 10),
  idleTimeoutMillis: Number(process.env.DB_IDLE_TIMEOUT_MS || 30000),
  connectionTimeoutMillis: Number(
    process.env.DB_CONNECTION_TIMEOUT_MS || 10000,
  ),
  ssl: config.databaseSsl === "disable" ? false : { rejectUnauthorized: false },
});

pool.on("error", (err) => {
  console.error("[PostgreSQL pool error]", err);
});

function currentClient() {
  return transactionStorage.getStore() || pool;
}

/**
 * Convert common SQLite SQL syntax to PostgreSQL syntax.
 *
 * Important:
 * - Does not automatically convert 0/1 to TRUE/FALSE.
 * - Boolean comparisons must match the actual PostgreSQL column type.
 */
function translateSql(sql, params = []) {
  let text = String(sql)
    .replace(/datetime\(\s*'now'\s*\)/gi, "CURRENT_TIMESTAMP")
    .replace(
      /datetime\(\s*'now'\s*,\s*'\+(\d+)\s+(second|seconds|minute|minutes|hour|hours|day|days)'\s*\)/gi,
      "CURRENT_TIMESTAMP + INTERVAL '$1 $2'",
    )
    .replace(
      /datetime\(\s*'now'\s*,\s*'-(\d+)\s+(second|seconds|minute|minutes|hour|hours|day|days)'\s*\)/gi,
      "CURRENT_TIMESTAMP - INTERVAL '$1 $2'",
    )
    .replace(/\bifnull\s*\(/gi, "COALESCE(");

  // Support named parameters such as @userId.
  if (
    params.length === 1 &&
    params[0] &&
    typeof params[0] === "object" &&
    !Array.isArray(params[0])
  ) {
    const named = params[0];
    const values = [];

    text = text.replace(/@([A-Za-z_][A-Za-z0-9_]*)/g, (_, key) => {
      values.push(named[key]);
      return `$${values.length}`;
    });

    return { text, values };
  }

  // Convert SQLite-style ? placeholders to PostgreSQL $1, $2, etc.
  let index = 0;

  text = text.replace(/\?/g, () => `$${++index}`);

  return {
    text,
    values: params,
  };
}

class PreparedStatement {
  constructor(sql) {
    this.sql = sql;
  }

  async get(...params) {
    const query = translateSql(this.sql, params);

    try {
      const result = await currentClient().query(query);
      return result.rows[0];
    } catch (err) {
      logQueryError("GET", this.sql, query, err);
      throw err;
    }
  }

  async all(...params) {
    const query = translateSql(this.sql, params);

    try {
      const result = await currentClient().query(query);
      return result.rows;
    } catch (err) {
      logQueryError("ALL", this.sql, query, err);
      throw err;
    }
  }

  async run(...params) {
    let sql = this.sql.trim().replace(/;\s*$/, "");

    const isInsert = /^INSERT\b/i.test(sql);

    if (isInsert && !/\bRETURNING\b/i.test(sql)) {
      sql += " RETURNING *";
    }

    const query = translateSql(sql, params);

    try {
      const result = await currentClient().query(query);
      const first = result.rows[0] || null;

      return {
        changes: result.rowCount || 0,
        lastInsertRowid: first?.id ?? null,
        row: first,
      };
    } catch (err) {
      logQueryError("RUN", this.sql, query, err);
      throw err;
    }
  }
}

function logQueryError(method, originalSql, query, err) {
  console.error(`[Database ${method} failed]`, {
    originalSql,
    translatedSql: query.text,
    parameters: query.values,
    code: err.code,
    message: err.message,
    detail: err.detail,
    hint: err.hint,
    position: err.position,
  });
}

const db = {
  prepare(sql) {
    return new PreparedStatement(sql);
  },

  /**
   * Supports the existing SQLite-style transaction call:
   *
   * await db.transaction(async () => {
   *   // database operations
   * })();
   */
  transaction(callback) {
    return async (...args) => {
      const client = await pool.connect();

      try {
        await client.query("BEGIN");

        const result = await transactionStorage.run(client, () =>
          callback(...args),
        );

        await client.query("COMMIT");

        return result;
      } catch (err) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("[Database rollback failed]", rollbackError);
        }

        throw err;
      } finally {
        client.release();
      }
    };
  },

  async close() {
    await pool.end();
  },

  async initialize() {
    const schemaPath = path.join(__dirname, "schema.sql");

    if (!fs.existsSync(schemaPath)) {
      throw new Error(`Database schema file not found: ${schemaPath}`);
    }

    const schema = fs.readFileSync(schemaPath, "utf8");

    if (!schema.trim()) {
      console.warn("[Database] schema.sql is empty.");
      return;
    }

    await pool.query(schema);

    console.log("[Database] Schema initialized successfully.");
  },

  pool,
};

module.exports = db;

