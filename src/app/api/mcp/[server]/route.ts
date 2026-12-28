import { handleMcpHttp } from "@/lib/agent/mcp-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ server: string }> };

export async function POST(req: Request, context: Context) {
  return handleMcpHttp(req, (await context.params).server);
}
export async function GET(req: Request, context: Context) {
  return handleMcpHttp(req, (await context.params).server);
}
export async function DELETE(req: Request, context: Context) {
  return handleMcpHttp(req, (await context.params).server);
}
