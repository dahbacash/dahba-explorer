// Local test database: a real PostgreSQL that lives in this project's folder (.dev/pg). Nothing is installed system-wide.
//   node scripts/db.mjs [port] [database]
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2] || 54329);
const database = process.argv[3] || 'dahba';
const databaseDir = process.env.PG_DIR || resolve(root, '.dev/pg');

const pg = new EmbeddedPostgres({ databaseDir, user: 'postgres', password: 'postgres', port, persistent: true, onLog: () => {}, onError: () => {} });
if (!existsSync(resolve(databaseDir, 'PG_VERSION'))) await pg.initialise();
await pg.start();
try { await pg.createDatabase(database); } catch { /* exists */ }
console.log(`database ready: postgres://postgres:postgres@127.0.0.1:${port}/${database}`);
const stop = async () => { await pg.stop(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
