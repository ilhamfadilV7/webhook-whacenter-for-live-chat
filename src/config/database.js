const { Pool } = require("pg");

const pool = new Pool({
  host: process.env.DB_HOST,
  port: process.env.DB_PORT || 5432,
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,

  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool
  .connect()
  .then((client) => {
    client.release();
  })
  .catch((err) => {
    console.error("PostgreSQL connection failed:");
    console.error(err);
    process.exit(1);
  });

pool.on("error", (err) => {
  console.error("Unexpected PG error", err);
});

module.exports = pool;
