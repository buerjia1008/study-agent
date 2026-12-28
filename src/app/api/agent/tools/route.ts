import { api } from "@/lib/agent/http";
import { discoverTools, internalBase } from "@/lib/agent/mcp";
import { getTool, serverInfo } from "@/lib/agent/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return api(req, async (user) => {
    const servers = await discoverTools(user, internalBase(req));
    return {
      servers: servers.map((s) => ({
        name: s.server,
        description: serverInfo[s.server].description,
        status: s.status,
        tools: s.tools.map((t) => ({
          name: t.name,
          title: t.title || getTool(t.name)?.title || t.name,
          description: t.description || "",
        })),
      })),
    };
  });
}