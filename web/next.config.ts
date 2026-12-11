import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Same-origin path to our FastAPI backend, so WebGL can load tiles without CORS.
  async rewrites() {
    const backend = process.env.BACKEND_URL ?? "http://localhost:8000";
    return [{ source: "/tiles/:path*", destination: `${backend}/tiles/:path*` }];
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
