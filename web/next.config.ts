import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["*.localhost"],
  turbopack: {
    root: __dirname,
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" },
    },
  },
  headers: () => [
    {
      // Browsers keep these for a year, so a changed film or song needs a new file name.
      source: "/:folder(audio|film)/:file",
      headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
    },
    {
      // Safari and Chrome both call every Mac "Intel". Chrome tells the truth if asked,
      // and Critical-CH makes it ask again before the first page is shown.
      source: "/",
      headers: [
        { key: "Accept-CH", value: "Sec-CH-UA-Arch" },
        { key: "Critical-CH", value: "Sec-CH-UA-Arch" },
        { key: "Vary", value: "User-Agent, Sec-CH-UA-Arch" },
      ],
    },
  ],
};

export default nextConfig;
