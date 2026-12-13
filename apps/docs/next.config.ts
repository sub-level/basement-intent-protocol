import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The repo has no ESLint setup; type checking still runs during build.
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;
