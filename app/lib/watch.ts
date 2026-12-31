// The server looks after itself a little: once an hour, when someone passes by, it checks the
// disk and the nightly backup, and mails the owner when either needs a hand. One mail a day
// per trouble at most. Never throws; without mail settings it only writes to the log.
import { readFile, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { tellOwner } from './mail';

const DIR = join(process.cwd(), 'user-data');
const DISK_FULL_PCT = 80;
const BACKUP_LATE_H = 30; // the backup runs every night; a day and a bit without one is a missed run
let lookedAt = 0;
const told: Record<string, number> = {};

// A mail to the owner about `kind`, at most once a day (per process). Also used by the purge of removed riders.
export async function tellOnce(kind: string, subject: string, lines: string[]) {
  if (Date.now() - (told[kind] ?? 0) < 86400_000) return;
  told[kind] = Date.now();
  console.error('watch:', subject);
  await tellOwner(subject, lines);
}
const tell = tellOnce;

export async function watchServer() {
  if (process.env.NODE_ENV !== 'production' || Date.now() - lookedAt < 3600_000) return;
  lookedAt = Date.now();
  try {
    const s = await statfs(DIR);
    const used = Math.round(100 * (1 - Number(s.bavail) / Number(s.blocks)));
    const freeGb = (Number(s.bavail) * Number(s.bsize)) / 1e9;
    if (used >= DISK_FULL_PCT)
      await tell('disk', `MotoNav server disk is ${used}% full`, [
        `The disk that holds the maps, the riders' files and the backups is ${used}% full; ${freeGb.toFixed(1)} GB is free.`,
        'What grows on it: local backups (/var/backups/motonav), old releases (/srv/motonav/releases), the overview photo cache (user-data/sat-eu) and map graphs.',
      ]);
  } catch {
    /* no such folder on this install */
  }
  try {
    // written by the backup script when a run ends well: "<unix seconds> <local|sent>"
    const [at, how] = (await readFile(join(DIR, '.backup-stamp'), 'utf8')).trim().split(' ');
    const hours = (Date.now() / 1000 - Number(at)) / 3600;
    if (Number.isFinite(hours) && hours > BACKUP_LATE_H)
      await tell('backup', 'MotoNav backup has not run', [
        `The last good backup is ${Math.round(hours)} hours old (${how === 'sent' ? 'sent to object storage' : 'kept on the server only'}).`,
        'On the server: systemctl status motonav-backup.service; journalctl -u motonav-backup -n 50',
      ]);
  } catch {
    /* no stamp yet: the backup is not set up here, or has not run since this was added */
  }
}
