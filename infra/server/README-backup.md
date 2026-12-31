# MotoNav backup and restore

`motonav-backup` runs every night at 02:30 UTC (`motonav-backup.timer`). See the
script's head for what it writes and where.

## Restore (on the server, as deploy)

    # a copy from object storage is decrypted first, on a machine that has the private key (KeePass):
    #   age -d -i key.txt motonav-<time>.tar.age > motonav-<time>.tar
    mkdir /tmp/restore && sudo tar -C /tmp/restore -xf /var/backups/motonav/motonav-<time>.tar
    sudo systemctl stop motonav keycloak
    sudo -u postgres pg_restore --clean --if-exists -d motonav  /tmp/restore/motonav.dump
    sudo -u postgres pg_restore --clean --if-exists -d keycloak /tmp/restore/keycloak.dump
    sudo cp /srv/motonav/user-data/erased.log /tmp/erased.log.now 2>/dev/null || true   # the erasure log as it is today
    sudo tar -C /srv/motonav -xzf /tmp/restore/user-data.tar.gz
    [ -f /tmp/erased.log.now ] && sudo install -o motonav -g motonav -m 644 /tmp/erased.log.now /srv/motonav/user-data/erased.log
    sudo systemctl start keycloak motonav && sudo rm -rf /tmp/restore

One rider only (an account deleted by mistake): restore both dumps into scratch
databases (`createdb motonav_old`, `pg_restore -d motonav_old ...`) and copy the
rider's rows across; the account in Keycloak has to come from the same night's dump.

## Riders erased after the copy was made

A restored copy brings back every rider who was deleted for good after it was made.
`user-data/erased.log` lists the Keycloak id and day of each such deletion (no name,
no address). The app reads it once an hour and erases again any rider in it who is
back, so the steps above keep today's log across the restore. On a new server, where
there is no log of today, take `erased.log` out of the NEWEST copy's `user-data.tar.gz`
and put it in place before starting the app. Not covered: an account that was never
signed in to (it has no row in the app's database); check Keycloak for those by hand.

## Settings file

`/etc/motonav/backup.env` must belong to root with mode 600 (`sudo chown root:root`,
`sudo chmod 600`); the script refuses to send anything otherwise, because it runs the
file as root. A good run writes `user-data/.backup-stamp`; the app mails the owner
when that is more than 30 hours old, and when the disk is over 80 % full.
