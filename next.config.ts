import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: [],
  agentRules: false,
  allowedDevOrigins: ["127.0.0.1"],
  async redirects() {
    return ["agent", "dashboard", "library", "homework", "assessment", "classes", "browser", "tools"].map((view) => ({
      source: `/${view}`,
      destination: `/?view=${view}`,
      permanent: false,
    })).concat([
      { source: "/ability", destination: "/?view=assessment&kind=ability", permanent: false },
    ]);
  },
};

export default nextConfig;
