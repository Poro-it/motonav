import type { Metadata } from 'next';
import { SITE, SITE_DESCRIPTION, SITE_UPDATED } from '@/lib/site';
import { SiteLinks } from './Chrome';
import Screens, { type Screen } from './Screens';

export const metadata: Metadata = { alternates: { canonical: '/' } };

// What the page is, for search engines. Only what is true: no ratings, no counts.
const LD = {
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'WebSite', '@id': `${SITE}/#site`, url: `${SITE}/`, name: 'MotoNav', description: SITE_DESCRIPTION, inLanguage: 'en', dateModified: SITE_UPDATED },
    { '@type': 'Organization', '@id': `${SITE}/#org`, name: 'MotoNav', legalName: 'Poro-IT OÜ', url: `${SITE}/`, logo: `${SITE}/icon-512.png`, email: 'info@motonav.app', founder: { '@type': 'Person', name: 'Sami Porokka', url: `${SITE}/founder` } },
    {
      '@type': 'WebApplication',
      '@id': `${SITE}/#app`,
      name: 'MotoNav',
      url: `${SITE}/`,
      description: SITE_DESCRIPTION,
      applicationCategory: 'TravelApplication',
      applicationSubCategory: 'Motorcycle navigation',
      operatingSystem: 'Any, in a web browser',
      browserRequirements: 'A current browser on a phone, with location turned on',
      areaServed: ['Finland', 'Estonia'],
      image: `${SITE}/site/share.jpg`,
      screenshot: [`${SITE}/site/screen-plan.webp`, `${SITE}/site/screen-ride.webp`, `${SITE}/site/screen-rider.webp`],
      featureList: ['Route planning by curves and views', 'Fuel stops planned against the tank range', 'Spoken turn guidance', 'Offline rides', 'GPX track import', 'Iron Butt ride planning'],
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR', description: 'Finland, Estonia, Latvia and Lithuania are free. By invitation.' },
      publisher: { '@id': `${SITE}/#org` },
    },
  ],
};

// The public front page. The app itself lives at /app.

const SCREENS: Screen[] = [
  {
    id: 'plan',
    tab: 'Plan',
    title: 'Slide between fast and curvy.',
    line: 'Set the hours or the kilometres, and MotoNav draws a loop from where you stand.',
    facts: [
      ['Fuel', 'Counted against your tank, stops planned before the reserve'],
      ['On the map', 'Fuel, fireplaces, sights, cafés and speed cameras'],
    ],
    src: '/site/screen-plan.webp',
    alt: 'The planning screen: a 242 km loop around Hämeenlinna with sliders for ride time, fast and curvy',
  },
  {
    id: 'ride',
    tab: 'Ride',
    title: 'The next turn, set large.',
    line: 'The turn above, kilometres left and arrival below, and a pause button for the pump.',
    facts: [
      ['Voice', 'Turns, fuel stops and speed cameras'],
      ['Off the route', 'A new line back to it'],
    ],
    src: '/site/screen-ride.webp',
    alt: 'The ride screen: a tilted map of Hämeenlinna, a turn 150 m ahead, 241 km left',
  },
  {
    id: 'rider',
    tab: 'Rider’s view',
    title: 'Drop to road level.',
    line: 'Your bike rides the line, and the buildings between you and it are cleared away.',
    facts: [
      ['Views', 'Rider’s view, tilted map or flat map'],
      ['Cursor', 'Adventure bike, cruiser or arrow'],
    ],
    src: '/site/screen-rider.webp',
    alt: 'The rider’s view: the map seen from behind a small adventure bike on the route',
  },
];

// Asked by riders; every answer is something the app does today.
const FAQ: [string, string][] = [
  ['Which countries does MotoNav cover?', 'Finland, Estonia, Latvia and Lithuania, and all four are free to ride. More of Europe is planned for members.'],
  [
    'Does the navigation work offline?',
    'Yes. Keep a planned ride on the phone before you leave: the route, the turns, the fuel stops and the map along it are stored, and the ride runs with no signal. Planning a new route needs a connection.',
  ],
  ['Do I need to install an app?', 'No. MotoNav is a web app. It opens in the phone’s browser and can be added to the home screen; nothing comes from an app store.'],
  ['How does the route planner choose roads?', 'You set the ride time or the distance and slide between fast and curvy. MotoNav then prefers winding, scenic roads, counts the fuel against your tank range, and plans the fuel stops.'],
  ['Can it plan an Iron Butt ride?', 'Yes: SaddleSore 1600K, SaddleSore 2000K and Bun Burner 2500K, as a round trip or one way, with a fuel station for every receipt and a planned time at each.'],
  ['Can I follow a GPX track?', 'Yes. Import a GPX file and MotoNav follows the track with spoken turns, gravel included.'],
  ['How do I get an account?', 'By invitation. A rider who uses MotoNav sends you an invite link, and you make your account with it.'],
];
const FAQ_LD = {
  '@type': 'FAQPage',
  '@id': `${SITE}/#faq`,
  mainEntity: FAQ.map(([name, text]) => ({ '@type': 'Question', name, acceptedAnswer: { '@type': 'Answer', text } })),
};

// A real plan: SaddleSore 1600K round trip from Hämeenlinna, east first,
// calculated by the app on 2026-12-03 for a 06:00 start.
const SHEET: [string, string, string, string, boolean?][] = [
  ['Start', 'Neste, Hämeenlinna', '0', '06:00'],
  ['Turn', 'Korupirtti automaatti', '273', '09:20'],
  ['Turn', 'ABC', '581', '13:19'],
  ['Turn', 'ABC Sale Keiska', '1,038', '19:28'],
  ['Turn', 'Boden Vexala', '1,323', '23:10'],
  ['Finish', 'Neste, Hämeenlinna', '1,688', '04:11', true],
];

export default function Landing() {
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ ...LD, '@graph': [...LD['@graph'], FAQ_LD] }).replace(/</g, '\u003c') }} />
      <a className="skip" href="#main">
        Skip to content
      </a>
      <div className="banner">
        <div className="container">
          <span>MotoNav is invite only for now.</span>
          <a href="#invite">How invites work</a>
        </div>
      </div>
      <header className="nav">
        <div className="container">
          <a className="wordmark" href="/" aria-label="MotoNav, front page">
            MotoNav
          </a>
          <nav aria-label="On this page">
            <ul>
              <li>
                <a href="#screens">On the road</a>
              </li>
              <li>
                <a href="#sheet">The ride sheet</a>
              </li>
              <li>
                <a href="#offline">Without signal</a>
              </li>
              <li>
                <a href="/founder">The founder</a>
              </li>
              <li>
                <a className="btn btn--small" href="/app">
                  Sign in
                </a>
              </li>
            </ul>
          </nav>
        </div>
      </header>

      <main id="main">
        <section className="hero">
          <figure className="hero__field" data-slot="hero" data-alt="Your own photograph: the bike on an empty road with the view ahead">
            <img
              src="/site/hero-1280.webp"
              srcSet="/site/hero-800.webp 800w, /site/hero-1280.webp 1280w, /site/hero-1920.webp 1920w"
              sizes="100vw"
              width={1920}
              height={1276}
              alt="An empty road running straight into a steep green valley under big clouds"
              style={{ objectPosition: '50% 60%' }}
              fetchPriority="high"
            />
          </figure>
          <div className="hero__base">
            <div className="container grid">
              <p className="slogan">Live free and wild.</p>
              <div className="hero__say">
                <h1 className="lead">A motorcycle route planner and navigator for the curves, the view and the tank.</h1>
                <div className="actions">
                  <a className="btn btn--primary" href="/app">
                    Sign in
                  </a>
                  <a className="btn" href="#sheet">
                    See a planned ride
                  </a>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="section needs">
          <div className="container grid">
            <div className="head">
              <h2>A phone and a full tank.</h2>
              <p className="lead">That is all MotoNav asks for.</p>
            </div>
            <dl className="rows">
              <div>
                <dt>Phone</dt>
                <dd>A web app: it opens in the browser and installs to the home screen.</dd>
              </div>
              <div>
                <dt>Maps</dt>
                <dd>Finland, Estonia, Latvia and Lithuania, free to ride.</dd>
              </div>
              <div>
                <dt>Network</dt>
                <dd>Needed to plan a ride, not to ride it: a kept ride works offline.</dd>
              </div>
              <div>
                <dt>Garage</dt>
                <dd>Your bikes, each with its own tank range.</dd>
              </div>
            </dl>
          </div>
        </section>

        <section className="well" id="screens">
          <div className="container">
            <h2>Three screens, one ride.</h2>
            <Screens screens={SCREENS} />
          </div>
        </section>

        <section className="section section--l stop">
          <div className="container">
            <div className="grid">
              <h2>Stop where the view is.</h2>
              <p className="lead">Ride until the place is right, then stay the night.</p>
            </div>
            <figure className="photo wide" data-slot="camp" data-alt="Your own photograph: the tent pitched beside the bike, in the open">
              <img
                src="/site/camp-1280.webp"
                srcSet="/site/camp-800.webp 800w, /site/camp-1280.webp 1280w, /site/camp-1920.webp 1920w"
                sizes="(min-width: 90rem) 1312px, 100vw"
                width={1920}
                height={1276}
                decoding="async"
                alt="A small pale tent pitched on a steep grassy hillside in low golden light"
                style={{ objectPosition: '45% 55%' }}
                loading="lazy"
              />
            </figure>
            <p className="caption">Marked along every route: fireplaces, lean-to shelters, wilderness huts, viewpoints, towers and waterfalls.</p>
          </div>
        </section>

        <section className="band" id="sheet">
          <div className="container">
            <div className="grid">
              <h2>An Iron Butt ride of 1,688 km, planned to the minute.</h2>
              <p className="lead">A SaddleSore 1600K day, at the speed limits.</p>
            </div>
            <div className="sheet">
              <div className="sheet__scroll">
                <table>
                  <caption className="visually-hidden">Iron Butt SaddleSore 1600K plan from Hämeenlinna: fuel receipts, kilometres and planned times</caption>
                  <thead>
                    <tr>
                      <th scope="col">Receipt</th>
                      <th scope="col">Station</th>
                      <th scope="col" className="num">
                        Kilometre
                      </th>
                      <th scope="col" className="num">
                        Planned
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {SHEET.map(([stop, place, km, at, point]) => (
                      <tr key={km} className={point ? 'point' : undefined}>
                        <td>{stop}</td>
                        <td>{place}</td>
                        <td className="num">{km}</td>
                        <td className="num">{at}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="caption">
                Planned by MotoNav on 3 December 2026. Fuel at every turn, and 1 h 48 min to spare inside the 24 hours.
              </p>
            </div>
          </div>
        </section>

        <section className="section offline" id="offline">
          <div className="container grid">
            <div className="head">
              <h2>Offline navigation, past the last village.</h2>
              <p className="lead">Keep the ride on the phone before you leave.</p>
            </div>
            <div className="kept">
              <p className="figure">47&nbsp;MB</p>
              <p>The map for a 233 km loop, kept on the phone in 16 seconds.</p>
              <dl className="facts">
                <div>
                  <dt>With signal</dt>
                  <dd>Plans the ride, and draws a new line when you leave it.</dd>
                </div>
                <div>
                  <dt>Without</dt>
                  <dd>Rides the kept route, and points the way back to it.</dd>
                </div>
              </dl>
            </div>
          </div>
        </section>

        <section className="section faq" id="questions">
          <div className="container grid">
            <div className="head">
              <h2>Questions riders ask.</h2>
              <p className="lead">The motorcycle route planner, in plain words.</p>
            </div>
            <div className="asked">
              {FAQ.map(([ask, answer]) => (
                <details key={ask}>
                  <summary>
                    <h3>{ask}</h3>
                  </summary>
                  <p>{answer}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="close" id="invite">
          <div className="container grid">
            <h2>Let’s build a community of bikers.</h2>
            <div className="close__say">
              <p className="lead">Riders invite riders, and sharing routes between them comes next. MotoNav is invite only while it grows: ask a rider who uses it, then sign in.</p>
              <a className="btn btn--primary" href="/app">
                Sign in
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="colophon">
        <div className="container grid">
          <span className="wordmark">MotoNav</span>
          <SiteLinks />
          <p>MotoNav is made and run by Poro-IT OÜ, Tallinn, Estonia.</p>
          <p>
            Map data from{' '}
            <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, drawn with <a href="https://openfreemap.org">OpenFreeMap</a>; routes
            calculated with <a href="https://www.graphhopper.com">GraphHopper</a>.
          </p>
          {/* prettier-ignore */}
          <p data-credits>
            Photographs: <a href="https://commons.wikimedia.org/wiki/File:Snostskali_Valley,_Mountain_road,_Khevi,_Georgia.jpg">Vyacheslav Argenberg</a> (CC BY 4.0, Wikimedia Commons), <a href="https://commons.wikimedia.org/wiki/File:Zagedan_Ridge,_Camping_tent,_Caucasus_Mountains.jpg">Vyacheslav Argenberg</a> (CC BY 4.0, Wikimedia Commons).
          </p>
        </div>
      </footer>
    </>
  );
}
