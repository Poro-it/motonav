# Breach response plan

What to do when riders' personal data may have been seen, changed, lost or
deleted by someone who should not have: the server, the database, Keycloak,
the backups, the mailbox or an admin account. GDPR articles 33 and 34.

## Who

- **Controller:** Poro-IT OÜ (registry code 16655938), Tallinn, Estonia, which
  makes and runs MotoNav. The owner decides every step below and sends every
  notice. There is no one else on call; a second person who can act if the
  owner cannot is still to be named.
- **Contact for riders and the authority:** info@motonav.app.
- **Supervisory authority:** the Estonian Data Protection Inspectorate
  (Andmekaitse Inspektsioon, AKI), https://www.aki.ee/en.
- **Processors to inform if they are involved:** UpCloud (the server in
  Helsinki and the backup storage in Frankfurt).

## The clock

The 72 hours start when we become **aware** that a breach has happened (a
reasonable degree of certainty, not the first suspicion). Write that moment
down at once. If the full picture is not ready in 72 hours, notify with what is
known and send the rest later (article 33(4)).

## Steps

1. **Write it down.** Start the incident record (below) with the time, who
   noticed, and what was seen. Keep adding to it as you go.
2. **Contain.** Stop the leak first, preserve evidence second, repair third.
   - Take the affected service off the net if it is still being abused
     (`systemctl stop` the app or Keycloak; close the port in the UpCloud
     firewall). The upgrade page shows while the app is down.
   - Copy the logs before they rotate: nginx (14 days), journald, the
     Keycloak sign-in events (30 days), the `admin_log` table.
   - Sign every rider out: delete all rows in `sessions`, and log out all
     sessions in the Keycloak realm.
3. **Rotate the secrets** that could have been read: everything in
   `/etc/motonav/` (database password, `AUTH_SECRET`, the Keycloak client
   secret and admin password, `FEEDBACK_TOKEN`, SMTP password, map API keys,
   backup storage keys), and the UpCloud API token. If the backup key may
   have leaked, make a new one and re-encrypt; the old copies are readable by
   whoever holds the old key.
4. **Assess.** Which data, which riders, how many, since when. Use the
   privacy page's table (app/app/(site)/privacy/page.tsx) as the list of what
   exists. Decide the risk to riders:
   - **No likely risk** (for example, encrypted backups taken without the
     key): no notice needed, but record the reasoning.
   - **Risk:** notify AKI within 72 hours.
   - **High risk** (for example, password hashes, positions or email
     addresses with names taken in bulk): notify AKI **and** tell the riders
     without undue delay.
5. **Notify AKI** through the breach notification form on aki.ee. Give: what
   happened and when; the kinds of data and about how many riders and records;
   the likely consequences; what was done and will be done; the contact
   (info@motonav.app).
6. **Tell the riders** (article 34) when the risk is high: a plain mail from
   the app's own mail server, the same way account mails go out. Say what
   happened, what data, what we did, what they should do (change the password,
   watch for phishing mails that use the leaked data), and where to ask. If
   mailing each rider is not possible, put the notice on the front page.
7. **Repair and restore.** Rebuild from a clean source if the server itself
   was taken over. When a backup is put back, follow
   infra/server/README-backup.md so the erasure log stays current and deleted
   riders stay deleted.
8. **Learn.** Within a week, write what let it happen and what changes; add
   it to the record and to the vault's MotoNav decisions note.

## The incident record (article 33(5))

Every breach is recorded, **also when nobody is notified**. Keep the record
outside this repository, which is public: in the owner's private notes. One
entry per incident:

- when it happened, when we became aware, when it was contained
- what happened and how it was found
- data and riders affected (kinds and numbers, no copies of the data)
- the risk assessment and why
- notified AKI? when, and the reference number
- told riders? when, how, and the text sent
- what was changed afterwards

## Rider mail, starting point

> Subject: Something happened to your MotoNav data
>
> On [date] we found that [what happened]. It concerned [which data] of [whom].
> We have [what was done]. You should [what to do]. If you have questions,
> answer this mail or write to info@motonav.app. We have reported it to the
> Estonian Data Protection Inspectorate.
