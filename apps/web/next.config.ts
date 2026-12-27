import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: [
    '@stellar-whatsapp/i18n',
    '@stellar-whatsapp/ui',
    '@stellar-whatsapp/db',
    '@stellar-whatsapp/harness',
    '@stellar-whatsapp/intelligence',
    '@stellar-whatsapp/whatsapp',
  ],
  async headers() {
    return [
      ...['/', '/approve/:path*', '/api/:path*'].map((source) => ({
        source,
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' }],
      })),
      {
        source: '/:path*',
        headers: [
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'Content-Security-Policy',
            value: "frame-ancestors 'none'",
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'Referrer-Policy',
            value: 'no-referrer',
          },
        ],
      },
    ];
  },
};

export default nextConfig;
