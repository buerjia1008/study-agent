import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { dbGet } from "./db";

export type SessionUser = {
  id: string;
  username: string;
  real_name: string;
  role: "student" | "teacher" | "admin";
  student_no: string | null;
  department: string | null;
};

const COOKIE = "study_agent_session";

function secret(): string {
  return process.env.AUTH_SECRET || "dev-only-secret";
}

export function hashPassword(password: string, salt = randomBytes(16).toString("hex")): string {
  const hash = scryptSync(password, salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const next = scryptSync(password, salt, 32);
  const prev = Buffer.from(hash, "hex");
  return prev.length === next.length && timingSafeEqual(prev, next);
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("hex");
}

export function encodeSession(userId: string): string {
  const payload = `${userId}.${Date.now()}`;
  return `${payload}.${sign(payload)}`;
}

export function decodeSession(token: string | undefined): string | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const payload = `${parts[0]}.${parts[1]}`;
  const expected = sign(payload);
  const a = Buffer.from(parts[2]);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return parts[0];
}

export async function getSessionUser(): Promise<SessionUser | null> {
  const jar = await cookies();
  const userId = decodeSession(jar.get(COOKIE)?.value);
  if (!userId) return null;
  return (
    dbGet<SessionUser>(
      "SELECT id, username, real_name, role, student_no, department FROM users WHERE id = ?",
      [userId],
    ) || null
  );
}

export function sessionCookieName(): string {
  return COOKIE;
}
