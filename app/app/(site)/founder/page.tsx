import type { Metadata } from 'next';
import { SITE } from '@/lib/site';
import { SiteFooter, SiteNav } from '../Chrome';
import { freeCountries, listed, shareCard } from '../facts';

const DESCRIPTION = 'MotoNav is built by Sami Porokka: a rider, a former road captain in Finland, and the one who reads every bug and wish riders send.';

export const metadata: Metadata = {
  title: 'The founder',
  description: DESCRIPTION,
  alternates: { canonical: '/founder' },
  ...shareCard('/founder', 'The founder of MotoNav', DESCRIPTION, 'profile'),
};
// the Free row follows the countries open to every rider
export const revalidate = 300;

const LD = {
  '@context': 'https://schema.org',
  '@type': 'AboutPage',
  '@id': `${SITE}/founder`,
  url: `${SITE}/founder`,
  name: 'The founder of MotoNav',
  mainEntity: { '@type': 'Person', name: 'Sami Porokka', jobTitle: 'Founder of MotoNav', worksFor: { '@id': `${SITE}/#org` }, knowsAbout: ['Motorcycle touring', 'Group riding', 'Route planning'] },
};

// The founder's own bikes, with the ranges he gave for them; the same two the app starts a garage with.
const BIKES: [string, string][] = [
  ['BMW R 1250 GS Adventure', 'A 30-litre tank and 600 to 700 km between pumps. The bike for long days and for gravel.'],
  ['Harley-Davidson Fat Boy', 'About 300 km to a tank, 250 when the pace is high. The reason MotoNav counts fuel for each bike on its own.'],
];

// What the rider at the front of a group looks after, and what MotoNav does about it today.
const CAPTAIN: [string, string][] = [
  ['Know the route', 'Planned before the ride, kept on the phone, and spoken turn by turn.'],
  ['Fuel before anyone needs it', 'Stops are counted against the range of the bike you ride, with a reserve left in the tank.'],
  ['Find the place to stop', 'Fireplaces, shelters, viewpoints and cafés are marked along the line.'],
  ['Bring everyone home', 'A new line back when you leave the route, with signal or without.'],
];

const HELP = (free: string[]): [string, string][] => [
  ['Free', free.length ? `${listed(free)} cost nothing to ride.` : 'Every country open to every rider costs nothing to ride.'],
  ['Cost', 'Larger maps and more data need a larger server, and that costs more. If donations come later, they go to keeping the service running.'],
  ['Feedback', 'Tell me what is wrong and what you wish for. The button in the app comes straight to me, and I build from that list.'],
  ['Development', 'Riders who write code are welcome to help. The source is open on GitHub, at github.com/Poro-it/motonav, under the AGPL licence.'],
  ['Community', 'Let’s build a community of bikers. Riders bring riders, and sharing routes from rider to rider comes next.'],
];

const Rows = ({ rows }: { rows: [string, string][] }) => (
  <dl className="rows">
    {rows.map(([term, text]) => (
      <div key={term}>
        <dt>{term}</dt>
        <dd>{text}</dd>
      </div>
    ))}
  </dl>
);

export default async function Founder() {
  const free = await freeCountries();
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(LD).replace(/</g, '\\u003c') }} />
      <SiteNav />
      <main id="main">
        <section className="founder">
          <div className="container grid">
            <h1>Planned from the front of the group.</h1>
            <div className="hero__say">
              <p className="lead">I am Sami Porokka. I ride, I was a road captain in Finland, and I built MotoNav to help other riders.</p>
              <div className="actions">
                <a className="btn btn--primary" href="/app">
                  Sign in
                </a>
                <a className="btn" href="mailto:info@motonav.app">
                  Write to me
                </a>
              </div>
            </div>
          </div>
        </section>

        <section className="section needs">
          <div className="container grid">
            <div className="head">
              <h2>Two bikes, two tanks.</h2>
              <p className="lead">What I ride is what MotoNav was measured on.</p>
            </div>
            <Rows rows={BIKES} />
          </div>
        </section>

        <section className="band">
          <div className="container">
            <div className="grid">
              <h2>The road captain rides first and thinks for everyone.</h2>
              <p className="lead">The job, and what the app does about it.</p>
            </div>
            <Rows rows={CAPTAIN} />
          </div>
        </section>

        <section className="section needs">
          <div className="container grid">
            <div className="head">
              <h2>Made to help other riders.</h2>
              <p className="lead">A good day on the bike should not start with an hour of planning.</p>
            </div>
            <Rows rows={HELP(free)} />
          </div>
        </section>

        <section className="close">
          <div className="container grid">
            <h2>Tell me what is missing.</h2>
            <div className="close__say">
              <p className="lead">Ride with it, then send the bug or the wish. That is how MotoNav gets better.</p>
              <a className="btn btn--primary" href="/app">
                Sign in
              </a>
              <p className="close__signin">
                Want to work together? Talk to me, Sami Porokka at Poro-IT OÜ: <a href="https://www.poro-it.com">poro-it.com</a>.
              </p>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
