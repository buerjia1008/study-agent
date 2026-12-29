import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: [],
  ...(process.env.STUDY_STANDALONE === "1"
    ? { output: "standalone" as const, outputFileTracingExcludes: { "*": ["./data/**", "./snapshot/**", "./.env*"] } }
    : {}),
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
