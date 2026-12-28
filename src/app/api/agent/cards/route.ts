import { api, body } from "@/lib/agent/http";
import { resolveCards, validRefs, welcomeData } from "@/lib/agent/cards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return api(req, (user) => welcomeData(user));
}

export async function POST(req: Request) {
  return api(req, async (user) => {
    const b = await body(req);
    return { cards: await resolveCards(user, validRefs(b.cards, 100)) };
  });
}
