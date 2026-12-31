// The bar and the foot shared by the site's inner pages (founder, privacy, terms).
export function SiteNav() {
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="nav">
        <div className="container">
          <a className="wordmark" href="/" aria-label="MotoNav, front page">
            MotoNav
          </a>
          <nav aria-label="Site">
            <ul>
              <li>
                <a href="/">Front page</a>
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
    </>
  );
}

// MotoNav's own pages elsewhere: [name, address]. Shown in every footer.
export const SOCIAL: [string, string][] = [['Instagram', 'https://www.instagram.com/motonav.app/']];

export function SiteLinks() {
  return (
    <ul className="colophon__links">
      <li>
        <a href="/founder">The founder</a>
      </li>
      <li>
        <a href="/privacy">Privacy</a>
      </li>
      <li>
        <a href="/terms">Terms</a>
      </li>
      <li>
        <a href="https://github.com/Poro-it/motonav">Source</a>
      </li>
      {SOCIAL.map(([name, url]) => (
        <li key={url}>
          <a href={url} rel="me noopener">
            {name}
          </a>
        </li>
      ))}
      <li>
        <a href="mailto:info@motonav.app">info@motonav.app</a>
      </li>
    </ul>
  );
}

// For anyone who wants to work with us rather than ride: on every page's footer and the founder page.
export function WorkTogether() {
  return (
    <p>
      Working together? Talk to Sami Porokka, Poro-IT OÜ: <a href="https://www.poro-it.com">poro-it.com</a>
    </p>
  );
}

export function SiteFooter() {
  return (
    <footer className="colophon">
      <div className="container grid">
        <a className="wordmark" href="/">
          MotoNav
        </a>
        <SiteLinks />
        <p>MotoNav is made and run by Poro-IT OÜ, Tallinn, Estonia.</p>
        <WorkTogether />
      </div>
    </footer>
  );
}
