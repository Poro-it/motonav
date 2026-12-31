import type { Metadata } from 'next';
import { SiteFooter, SiteNav } from '../Chrome';
import { LEGAL_UPDATED, shareCard } from '../facts';

const DESCRIPTION = 'What MotoNav keeps about a rider, why, for how long, who else sees it, and how to get a copy or have it removed.';
export const metadata: Metadata = {
  title: 'Privacy',
  description: DESCRIPTION,
  alternates: { canonical: '/privacy' },
  ...shareCard('/privacy', 'Privacy at MotoNav', DESCRIPTION),
};

// Every row here describes what the code and the server really do (lib/db.ts, lib/retention.ts,
// lib/sitestats.ts, nginx, Keycloak). Change the code, change the row.
// The last field is the legal basis, explained under the table.
const CONTRACT = 'contract';
const ASKED = 'your request';
const INTEREST = 'legitimate interest';
const DUTY = 'legal duty';
const KEPT: [string, string, string, string][] = [
  ['Account', 'Your email, your name and your password. The password is kept only as a hash by our own sign-in service.', 'Until the account is removed', CONTRACT],
  ['Access level', 'Whether you have early access to countries that are new, or are an admin, and which admin set it and when.', 'Until the account is removed', CONTRACT],
  ['Sign-in', 'One cookie, mn_session, that keeps you signed in. On our server: when you signed in, and the sign-in token from id.motonav.app (it holds your email and name), which is handed back when you sign out. Every 15 minutes the server asks the sign-in service whether the account is still on. While you sign in, a second cookie, mn_signin, holds the one-time check values and the page to come back to. The sign-in page at id.motonav.app sets its own cookies for the same purpose.', 'mn_session: 30 days, or until you sign out; the server’s record of it is deleted then, or within a day. mn_signin: 10 minutes at most', CONTRACT],
  ['Saved places and routes', 'What you save in the app, so the phone and the computer show the same list.', 'Until you delete them', CONTRACT],
  ['A ride in progress', 'The route you are riding and how far along it you are, so a ride can be stopped and continued later, also on another phone.', 'Until you arrive, end the ride or discard it', CONTRACT],
  ['Recorded rides', 'Only when you switch on Record the ride: where you rode, with the time, your speed and the height, about once a second. It is shown only to you, for playing the ride back.', 'Until you delete them', CONTRACT],
  ['Feedback', 'The text you send from the Feedback button, your email, the screen you were on, and the name of your browser, system and kind of device (taken from what the browser sends; the rest of it is not kept).', 'Handled: deleted after 12 months. Still open after 12 months: the text stays, your email and the browser name are taken off. When your account is deleted, your email is taken off at once', INTEREST],
  ['Invitation', 'The email address that used an invite link, and when.', '90 days, or until the account is removed if that comes first', CONTRACT],
  ['Friends', 'Which riders you have paired with as friends, and requests waiting for an answer. The code in your friend QR works for 10 minutes.', 'Until you remove the friend or the account is removed', CONTRACT],
  ['Group ride', 'Who is in the ride and the route its leader shared. While you are in a group ride your position, heading and speed are sent to the server every few seconds and shown to the riders in that ride. Positions are never stored: only your latest one is held in memory, and it is forgotten when the ride ends.', 'The ride’s list and route: 30 days after the ride. Positions: not kept', CONTRACT],
  ['Crash detection', 'Only if you switch it on. The motion sensors are read on your phone during a ride and nothing of them is sent. When the phone feels a hard impact, your position at that moment is sent to the server. If you do not answer within about a minute, the riders in your group ride see it and the person you named gets a mail with it. That person’s email address is kept until you remove it, and they get one mail telling them you named them.', 'Suspected fall: one day at most. Contact address: until you remove it or your account', CONTRACT + '; for the person you name, ' + INTEREST],
  ['Follow link', 'When you make a follow link, anyone who has the link sees your first name, your latest position and the route of that ride on a map, without an account. It shows only you. You can switch it off at any time.', 'Until you switch it off or the ride ends', CONTRACT],
  ['Waiting list', 'When you ask for a place, with the form on the front page or on an invite link that has run out: your email, your name, which link you came by (or the front page), and when. A notice with the same goes to our own mailbox. To stop floods, the front page form counts how often it is sent from one IP address, kept as a scrambled code for 2 days.', 'Until you are invited or ask to be taken off; 12 months at most', ASKED],
  ['Sign-up notice', 'When an account is made, a mail goes to our own mailbox: your email and name, which invite link was used, the country guessed from your browser’s time zone, the browser’s language, and the kind of device, browser and system (not the full identification).', '12 months', INTEREST],
  ['Removal', 'When an account is removed: its id at the sign-in service, its email, who removed it (you or an admin) and when.', '14 days, then deleted with the account', INTEREST],
  ['Erasure record', 'For an account deleted for good: its id at the sign-in service and the day. No name and no email. If a backup is ever put back, the accounts in this record are deleted again within the hour.', 'No end: it is what keeps a deleted account deleted', DUTY],
  ['Visit statistics', 'Page, the site you came from, language, phone or computer, browser and system, and how long the page was in view. No cookie and no IP address is stored; the visitor number changes every day and cannot be traced back to you.', '14 months', INTEREST],
  ['Server log', 'IP address, time, the address asked for (without anything typed into it) and the browser’s name.', '14 days', INTEREST],
  ['Sign-in log', 'Failed sign-ins, with the email tried and the IP address, to notice attacks.', '30 days', INTEREST],
  ['Admin record', 'Which admin invited, removed or brought back a rider, changed a level, set a new password or made an invite link, and when.', '1 year', INTEREST],
  ['Backups', 'A copy of the databases and the riders’ files, made every night so that a fault or a mistake can be repaired. A removed account is still in the copies made before the removal.', 'Up to 30 days', INTEREST],
];

export default function Privacy() {
  return (
    <>
      <SiteNav />
      <main id="main" className="doc">
        <div className="container grid">
          <div className="head">
            <h1>Privacy</h1>
            <p className="lead">What MotoNav keeps about you, why, and how you get it back or have it removed.</p>
            <p className="caption">Updated {LEGAL_UPDATED}</p>
          </div>
          <div className="doc__body">
            <section>
              <h2>Who is responsible</h2>
              <p>
                MotoNav is made and run by Poro-IT OÜ, registry code 16655938, Tallinn, Estonia. For anything about your data, write to{' '}
                <a href="mailto:info@motonav.app">info@motonav.app</a>.
              </p>
            </section>

            <section>
              <h2>What is kept on our server</h2>
              <div className="doc__scroll">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">What</th>
                      <th scope="col">In detail</th>
                      <th scope="col">How long</th>
                    </tr>
                  </thead>
                  <tbody>
                    {KEPT.map(([what, detail, long, why]) => (
                      <tr key={what}>
                        <th scope="row">{what}</th>
                        <td>
                          {detail}
                          <span className="why">Why: {why}.</span>
                        </td>
                        <td>{long}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p>
                Why, in the table: <strong>contract</strong> means MotoNav cannot give you the service, or the feature you switched on, without it (GDPR article
                6(1)(b)). <strong>Your request</strong>: you asked for it before having an account, which the same article covers.{' '}
                <strong>Legitimate interest</strong>: keeping MotoNav safe and working, undoing mistakes and making it better, weighed against your own interests (article 6(1)(f)); you may object to
                these. <strong>Legal duty</strong>: to keep an erasure in force (article 6(1)(c)).
              </p>
              <p>The person who runs MotoNav can see the list of riders: email, name, level, when the account was made and when it was last used.</p>
            </section>

            <section>
              <h2>Your position</h2>
              <p>
                Your position is used on the phone. It goes to our server only in these cases: when a route is calculated or drawn again from where you are, together
                with the destination, the stops and the bike’s range; when you search for a place, rounded to about a kilometre, so that places near you come first;
                during a group ride or while a follow link is on, as the table above says; and with crash detection on, when the phone feels a hard impact.
              </p>
              <p>
                The server answers and does not store the position, with these exceptions. A route that takes long to plan is kept in our database while it is
                planned and for up to 15 minutes after, so it is not lost when your phone locks or loses its signal in the meantime; your
                phone fetches it, and it is then deleted. It is left out of the nightly backup and goes at once if your account is deleted. While you ride, the route and the distance ridden along it are kept on your account so the
                ride can be continued later; the position itself is not, unless you switch on Record the ride. Then the positions of that ride are kept on your
                account until you delete the ride. A suspected fall is kept for a day at most.
              </p>
            </section>

            <section>
              <h2>What stays on your phone</h2>
              <p>
                Your bikes, your settings, the Iron Butt log and the rides you keep for riding without signal are stored in your browser only. They never reach our
                server, and clearing the browser’s site data removes them.
              </p>
            </section>

            <section>
              <h2>Who else is involved</h2>
              <dl className="facts">
                <div>
                  <dt>UpCloud</dt>
                  <dd>Rents us the server, which stands in Helsinki, Finland. Account mail is sent from our own mail server, also at UpCloud.</dd>
                </div>
                <div>
                  <dt>OpenFreeMap</dt>
                  <dd>Your browser fetches the map pictures straight from tiles.openfreemap.org, which therefore sees your IP address and the area you look at.</dd>
                </div>
                <div>
                  <dt>Photon, by komoot</dt>
                  <dd>When you search for an address, our server passes the text and your position to about a kilometre on to photon.komoot.io. When you tap a point on the map, it passes that point on, to find its address. Photon sees our server, not your IP address or your account.</dd>
                </div>
                <div>
                  <dt>Height tiles on Amazon S3</dt>
                  <dd>The hill shading and contour lines come from the open Terrain Tiles set, which your browser fetches straight from Amazon’s storage (s3.amazonaws.com). Amazon therefore sees your IP address and the area you look at.</dd>
                </div>
                <div>
                  <dt>National mapping agencies</dt>
                  <dd>With aerial photos switched on, your browser fetches the pictures straight from the survey of the country you look at (for example Estonia’s Land Board), which sees your IP address and the area. Photos of Denmark and Finland, and the zoomed-out overview from EOX, pass through our server, so those services see only our server.</dd>
                </div>
                <div>
                  <dt>Wikimedia Commons</dt>
                  <dd>Photos of a spot you tap come from Wikimedia Commons. Our server asks for them and passes them on, so Wikimedia sees our server and the spot, not you.</dd>
                </div>
                <div>
                  <dt>Backups</dt>
                  <dd>The nightly backup is encrypted on our server and a copy is kept in UpCloud’s object storage in Frankfurt, Germany. Only we hold the key.</dd>
                </div>
                <div>
                  <dt>MET Norway</dt>
                  <dd>For the weather on a planned ride, our server asks api.met.no for the forecast at points along the route, rounded to about five kilometres. The request comes from our server and carries nothing about you.</dd>
                </div>
                <div>
                  <dt>Open-Meteo</dt>
                  <dd>How much rain fell in the last seven days comes from a weather server of our own, which downloads open model data from Open-Meteo's public store. What it downloads depends on the area, not on who asked, and carries nothing about you.</dd>
                </div>
              </dl>
              <p>There is no advertising and no outside statistics service, and we do not sell or hand over your data to anyone.</p>
            </section>

            <section>
              <h2>Your rights</h2>
              <dl className="facts">
                <div>
                  <dt>A copy</dt>
                  <dd>In the app, open Saved and choose Download my data. You get one file with everything above that is tied to your account.</dd>
                </div>
                <div>
                  <dt>Correction</dt>
                  <dd>Write to us and we change your name or email.</dd>
                </div>
                <div>
                  <dt>Removal</dt>
                  <dd>
                    On the Account page, choose Remove my account: the account is switched off at once, you are signed out, and a mail tells you the date. For the
                    next 14 days nobody can sign in to it, you are taken out of any group ride and your follow links stop working and friends no longer see
                    you. In those 14 days a mail to us brings everything back, so a mistake can be undone; write to us if you want it deleted sooner, and we
                    delete it at once. After 14 days the account and everything you saved are deleted, your email is taken off the feedback you sent, and only the
                    erasure record above is left. The same 14 days apply when we remove an account ourselves.
                  </dd>
                </div>
                <div>
                  <dt>Objection</dt>
                  <dd>You may object to anything kept for a legitimate interest (the statistics, the logs and the feedback, for example), or ask us to limit its use.</dd>
                </div>
                <div>
                  <dt>Complaint</dt>
                  <dd>
                    To the Estonian Data Protection Inspectorate, <a href="https://www.aki.ee/en">aki.ee</a>, or to the authority of the country you live in.
                  </dd>
                </div>
              </dl>
            </section>

            <section>
              <h2>Changes</h2>
              <p>When this page changes, the date at the top changes with it.</p>
            </section>
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
