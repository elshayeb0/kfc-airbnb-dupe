import type { NextConfig } from 'next';

function readApiOrigin(): string {
  const configuredUrl: string | undefined = process.env.API_INTERNAL_URL;
  if (!configuredUrl) {
    throw new Error('API_INTERNAL_URL is required. Configure apps/web/.env.local using .env.example.');
  }
  const parsedUrl: URL = new URL(configuredUrl);
  if (!['http:', 'https:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password || parsedUrl.pathname !== '/' || parsedUrl.search || parsedUrl.hash) {
    throw new Error('API_INTERNAL_URL must be an HTTP(S) origin without credentials, path, query or fragment.');
  }
  return parsedUrl.origin;
}

const apiOrigin: string = readApiOrigin();
const nextConfig: NextConfig = {
  reactStrictMode: true,
  agentRules: false,
  async rewrites(): Promise<{ source: string; destination: string }[]> {
    return [{ source: '/api/:path*', destination: `${apiOrigin}/api/:path*` }];
  },
};

export default nextConfig;
