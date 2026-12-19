import type { NextConfig } from "next";

const MEDIA_EXTENSIONS = [
  "mp3",
  "wav",
  "m4a",
  "ogg",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "svg",
];

const nextConfig: NextConfig = {
  // Don't generate AGENTS.md / CLAUDE.md in the project root.
  agentRules: false,
  devIndicators: false,
  async rewrites() {
    return {
      fallback: [
        {
          source: "/local-library/:path*",
          destination: "/api/r2/local-library/:path*",
        },
        ...MEDIA_EXTENSIONS.map((ext) => ({
          source: `/:path*.${ext}`,
          destination: `/api/r2/:path*.${ext}`,
        })),
      ],
    };
  },
};

export default nextConfig;
