import type { Metadata } from 'next';
import { LEGAL_UPDATED } from '@/lib/site';
import { SiteFooter, SiteNav } from '../Chrome';

export const metadata: Metadata = {
  title: 'Privacy',
  description: 'What MotoNav keeps about a rider, why, for how long, who else sees it, and how to get a copy or have it removed.',
  alternates: { canonical: '/privacy' },
};

// Every row here describes what the code and the server really do (lib/db.ts,
// lib/sitestats.ts, nginx, Keycloak). Change the code, change the row.
const KEPT: [string, string, string][] = [
  ['Account', 'Your email, your name and your password. The password is kept only as a hash by our own sign-in service.', 'Until the account is removed'],
  ['Sign-in', 'One cookie, mn_session, that keeps you signed in, and the time you signed in. The sign-in page at id.motonav.app sets its own cookies for the same purpose.', '30 days, or until you sign out'],
  ['Saved places and routes', 'What you save in the app, so the phone and the computer show the same list.', 'Until you delete them'],
  ['A ride in progress', 'The route you are riding and how far along it you are, so a ride can be stopped and continued later, also on another phone.', 'Until you arrive, end the ride or discard it'],
  ['Feedback', 'The text you send from the Feedback button, your email, the screen you were on and your browser’s name.', 'Until it is handled, or until you ask us to remove it'],
  ['Invitation', 'The email address that used an invite link, and when.', 'Until the account is removed'],
  ['Visit statistics', 'Page, the site you came from, language, phone or computer, browser and system. No cookie and no IP address is stored; the visitor number changes every day and cannot be traced back to you.', 'Kept: nothing in it points to a person'],
  ['Server log', 'IP address, time, the address asked for (without anything typed into it) and the browser’s name.', '14 days'],
  ['Sign-in log', 'Failed sign-ins, with the email tried and the IP address, to notice attacks.', '30 days'],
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
                    {KEPT.map(([what, detail, long]) => (
                      <tr key={what}>
                        <th scope="row">{what}</th>
                        <td>{detail}</td>
                        <td>{long}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p>
                The account, the sign-in and what you save are kept because the service cannot work without them. The logs, the statistics and the feedback are kept
                because we have a legitimate interest in keeping MotoNav safe and making it better.
              </p>
              <p>The person who runs MotoNav can see the list of riders: email, name, when the account was made and when it was last used.</p>
            </section>

            <section>
              <h2>Your position</h2>
              <p>
                Your position is used on the phone. It goes to our server only when a route is calculated or drawn again from where you are, together with the
                destination, the stops and the bike’s range. The server calculates the route and answers; it does not store the position. A route that takes long to plan is held in memory for up to 15 minutes so your phone can fetch it. While you ride, the route and the distance ridden along it are kept on your account so the ride can be continued later; the position itself is not.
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
                  <dd>When you search for an address, your browser sends the text and your position to about a kilometre straight to photon.komoot.io.</dd>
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
                  <dd>Write to us and we remove the account and everything you saved, and take your email off the feedback you sent, within 30 days.</dd>
                </div>
                <div>
                  <dt>Objection</dt>
                  <dd>You may object to the statistics, the logs or the feedback being kept, or ask us to limit their use.</dd>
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
