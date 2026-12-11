import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: [
    "@basement-protocol/sdk",
    "@basement-protocol/attester",
    "@basement-protocol/mcp-agent",
  ],
};

export default nextConfig;
