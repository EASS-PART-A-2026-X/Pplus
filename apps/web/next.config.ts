import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // The dev badge sits in the same corner as the floating WhatsApp button; errors still open the overlay.
  devIndicators: false,
};

export default config;
