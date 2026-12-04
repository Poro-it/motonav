/** @type {import('next').NextConfig} */
const nextConfig = {
  // Development only: lets a phone on the home network load the dev server
  // by the PC's LAN address. Without it the page arrives but never starts.
  allowedDevOrigins: ['192.168.*.*'],
  poweredByHeader: false,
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
    return [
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
