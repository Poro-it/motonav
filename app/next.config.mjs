/** @type {import('next').NextConfig} */
const nextConfig = {
  // Development only: lets a phone on the home network load the dev server
  // by the PC's LAN address. Without it the page arrives but never starts.
  allowedDevOrigins: ['192.168.*.*'],
  poweredByHeader: false,
  // Regenerated pages stay in memory: on the server the app may not write its own release folder
  // (infra/server/split-users.sh); only .next/cache (images) is writable for it.
  experimental: { isrFlushToDisk: false },
  // Addresses people type from habit (seen as 404s in the server log) go where they meant.
  async redirects() {
    const to = (source, destination) => ({ source, destination, permanent: false });
    return [
      ...['/login', '/signin', '/sign-in', '/app/login', '/app/signin', '/app/sign-in'].map((s) => to(s, '/app')),
      to('/admin', '/app/admin'),
      to('/about', '/founder'),
      to('/founders', '/founder'),
      to('/privacy-policy', '/privacy'),
      to('/tos', '/terms'),
      to('/home', '/'),
      to('/index.html', '/'),
    ];
  },
  async headers() {
    // Enforced since 2026-12-13: three days in report-only mode logged nothing of ours, only a script that
    // Facebook's in-app browser pushes into pages. Blocked things are still reported to /api/csp (server log).
    // Scripts and styles: our own files, plus the inline ones Next.js writes into every page. Map tiles, photos
    // and height data come from many public servers, so pictures and fetches allow any https address.
    const csp = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data: https:",
      "connect-src 'self' https: data: blob:",
      "worker-src 'self' blob:",
      "media-src 'self' data: blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-src 'none'",
      "frame-ancestors 'none'",
      'report-uri /api/csp',
    ].join('; ');
    return [
      // the dev server runs its code through eval(), which this blocks: there it only reports
      { source: '/:path*', headers: [{ key: process.env.NODE_ENV === 'production' ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only', value: csp }] },
      {
        source: '/:path*',
        headers: [{ key: 'Permissions-Policy', value: 'camera=(), microphone=(), payment=(), usb=(), browsing-topics=(), geolocation=(self)' }],
      },
      // the photographs, share picture and icons carry no version in their names: a week, then asked again
      { source: '/site/:file*', headers: [{ key: 'Cache-Control', value: 'public, max-age=604800, stale-while-revalidate=2592000' }] },
    ];
  },
};
export default nextConfig;
