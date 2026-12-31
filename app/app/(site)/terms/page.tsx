import type { Metadata } from 'next';
import { SiteFooter, SiteNav } from '../Chrome';
import { LEGAL_UPDATED, shareCard } from '../facts';

const DESCRIPTION = 'The terms for using MotoNav: accounts, price, your responsibility on the road, and what we answer for.';
export const metadata: Metadata = {
  title: 'Terms',
  description: DESCRIPTION,
  alternates: { canonical: '/terms' },
  ...shareCard('/terms', 'Terms of MotoNav', DESCRIPTION),
};

export default function Terms() {
  return (
    <>
      <SiteNav />
      <main id="main" className="doc">
        <div className="container grid">
          <div className="head">
            <h1>Terms</h1>
            <p className="lead">The agreement between you and MotoNav, in plain words.</p>
            <p className="caption">Updated {LEGAL_UPDATED}</p>
          </div>
          <div className="doc__body">
            <section>
              <h2>Who you agree with</h2>
              <p>
                MotoNav is a route planner and navigator for motorcycles, made and run by Poro-IT OÜ, registry code 16655938, Tallinn, Estonia. Write to{' '}
                <a href="mailto:info@motonav.app">info@motonav.app</a>. By making an account you accept these terms.
              </p>
            </section>

            <section>
              <h2>Your account</h2>
              <p>
                Accounts are by invitation and are for one person. Keep your password to yourself. We may close an account that is used to harm the service or
                other riders, for example by flooding it with requests or by copying the map data out of it.
              </p>
            </section>

            <section>
              <h2>Price</h2>
              <p>
                Every country open to every rider is free to ride; the <a href="/#countries">front page</a> lists them. A paid membership for more maps may come later; you are never charged for anything you have not chosen
                and paid for yourself.
              </p>
            </section>

            <section>
              <h2>The road comes first</h2>
              <p>
                You ride at your own risk and you are the one responsible for the ride. Road signs, the law and what you see in front of you always go before
                what MotoNav says.
              </p>
              <dl className="facts">
                <div>
                  <dt>Routes</dt>
                  <dd>Come from OpenStreetMap data, which can be wrong or out of date: a closed road, a gravel stretch, a speed limit, a speed camera.</dd>
                </div>
                <div>
                  <dt>Fuel</dt>
                  <dd>The fuel plan is an estimate from the range you gave. Stations close and tanks empty faster in wind and at speed. Check the gauge.</dd>
                </div>
                <div>
                  <dt>The phone</dt>
                  <dd>Mount it, set the ride before you leave, and do not handle it while moving.</dd>
                </div>
                <div>
                  <dt>Iron Butt rides</dt>
                  <dd>
                    MotoNav only plans them. It is not part of the Iron Butt Association, which alone decides what it certifies. Do not ride tired; stopping
                    is always allowed.
                  </dd>
                </div>
              </dl>
            </section>

            <section>
              <h2>What is yours</h2>
              <p>
                The routes and places you save are yours, and you can download or delete them at any time. Bugs and wishes you send may be used to make
                MotoNav better, with nothing owed either way.
              </p>
            </section>

            <section>
              <h2>The service</h2>
              <p>
                MotoNav is offered as it is. It can be changed, be out of reach for a while, or end. If it ends, we tell riders by email at least 30 days
                before, so everyone has time to download their data.
              </p>
            </section>

            <section>
              <h2>What we answer for</h2>
              <p>
                As far as the law allows, Poro-IT OÜ does not answer for loss or damage that comes from using MotoNav or from a route, a fuel plan or a
                warning being wrong or missing. This does not limit liability for intent or gross negligence, or any right the law gives you as a consumer.
              </p>
            </section>

            <section>
              <h2>Law and changes</h2>
              <p>
                Estonian law applies; a consumer keeps the protection of the law of the country they live in. When these terms change, the date at the top
                changes, and a change that matters is told to riders by email before it takes effect.
              </p>
            </section>
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
