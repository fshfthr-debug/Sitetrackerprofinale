'use strict';
// One PostgreSQL pool for scripts (the server builds its own). Same connection rules as
// backend-v3-enhanced.js so a script run inside the deployed container talks to the same database:
// DATABASE_URL wins when present, otherwise the five discrete settings, and TLS is enabled when
// the URL asks for it or DB_SSL=true. Managed providers' certificates are not in the Node trust
// store, hence rejectUnauthorized:false.
const { Pool } = require('pg');

require('dotenv').config();

const DATABASE_URL = (process.env.DATABASE_URL || '').trim();
const DB_WANTS_SSL = process.env.DB_SSL === 'true' ||
  /[?&]sslmode=(require|verify-ca|verify-full)/i.test(DATABASE_URL);

const pool = new Pool({
  ...(DATABASE_URL
    ? { connectionString: DATABASE_URL }
    : {
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        host: process.env.DB_HOST,
        port: process.env.DB_PORT,
        database: process.env.DB_NAME
      }),
  ssl: DB_WANTS_SSL && process.env.DB_SSL !== 'false' ? { rejectUnauthorized: false } : undefined
});

module.exports = { pool };
