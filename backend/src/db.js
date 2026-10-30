import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(__dirname, '../data');
const dbPath = process.env.SQLITE_PATH || path.join(dataDir, 'app.db');

fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new DatabaseSync(dbPath, {
	timeout: 5000,
	enableForeignKeyConstraints: true
});

db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA synchronous = FULL');
db.exec('DROP TABLE IF EXISTS favorites');

const pingStmt = db.prepare('SELECT 1 AS ok');

export function pingDb() {
	return pingStmt.get();
}
