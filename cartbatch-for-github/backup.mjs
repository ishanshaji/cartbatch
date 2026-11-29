import { mkdirSync, mkdtempSync, renameSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = dirname(fileURLToPath(import.meta.url));
const directory = resolve(process.env.CARTBATCH_DATA || join(root, 'data'));
const filename = process.argv.includes('--demo') ? 'demo.sqlite' : 'cartbatch.sqlite';
const source = new DatabaseSync(join(directory, filename), { readOnly: true });
try {
  if (source.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('Source database failed its integrity check.');
  const backups = join(directory, 'backups');
  mkdirSync(backups, { recursive: true, mode: 0o700 });
  const prefix = new Date().toISOString().replaceAll(':', '-');
  const target = mkdtempSync(join(backups, prefix + '-'));
  const pending = join(target, 'incomplete.sqlite');
  source.exec('PRAGMA busy_timeout = 5000');
  source.prepare('VACUUM INTO ?').run(pending);
  const snapshot = new DatabaseSync(pending);
  try {
    snapshot.exec("PRAGMA journal_mode = DELETE; UPDATE app_state SET data = json_set(data, '$.sessions', json('{}')) WHERE id = 1;");
    if (snapshot.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
        !snapshot.prepare('SELECT 1 FROM app_state WHERE id = 1').get()) {
      throw new Error('The snapshot failed its integrity check.');
    }
  } finally {
    snapshot.close();
  }
  const complete = join(target, filename);
  renameSync(pending, complete);
  console.log('Verified backup saved to', complete);
} finally {
  source.close();
}
