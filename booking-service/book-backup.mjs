import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupBook } from './migration.mjs';

// Use in either direction. Always create a fresh, integrity-checked file.
export function copyBook(from, to) {
  if (!from || !to) throw Error('Specify the input book and a new output path');
  const db = new DatabaseSync(from, { readOnly: true });
  try {
    const count = db.prepare('SELECT count(*) AS n FROM bookings').get().n;
    backupBook(db, to);
    return count;
  } finally {
    db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const count = copyBook(process.argv[2], process.argv[3]);
  console.log('Verified SQLite snapshot with ' + count + ' reservations.');
}
