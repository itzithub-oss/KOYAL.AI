import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { requiredEnv } from "@/lib/cashfree-server";

export const RECOVERY_STATE_COOKIE = "koyal_admin_recovery_state";
export const RECOVERY_TICKET_COOKIE = "koyal_admin_recovery_ticket";
const STATE_TTL = 10 * 60;
const TICKET_TTL = 10 * 60;

function secret() {
  return requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
}
function signature(value: string) {
  return createHmac("sha256", secret()).update(value).digest("base64url");
}
export function readCookie(request: Request, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = (request.headers.get("cookie") || "").match(new RegExp("(?:^|;\\s*)" + escaped + "=([^;]+)"));
  return match?.[1] ? decodeURIComponent(match[1]) : "";
}
export function cookieHeader(name: string, value: string, maxAge: number) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
}
export function clearCookie(name: string) {
  return cookieHeader(name, "", 0);
}
export function createRecoveryState() {
  const state = randomBytes(32).toString("base64url");
  return state;
}
export function createRecoveryTicket(userId: string) {
  const payload = Buffer.from(JSON.stringify({ sub: userId, exp: Date.now() + TICKET_TTL * 1000, nonce: randomBytes(24).toString("base64url") })).toString("base64url");
  const signed = `v1.${payload}`;
  return `${signed}.${signature(signed)}`;
}
export function verifyRecoveryTicket(token: string, userId: string) {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return false;
  const signed = parts.slice(0, 2).join(".");
  const actual = Buffer.from(parts[2]);
  const expected = Buffer.from(signature(signed));
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return payload.sub === userId && Number(payload.exp) > Date.now() && typeof payload.nonce === "string";
  } catch { return false; }
}
export function stateMatches(request: Request, state: string) {
  const saved = readCookie(request, RECOVERY_STATE_COOKIE);
  if (!saved || !state || saved.length !== state.length) return false;
  return timingSafeEqual(Buffer.from(saved), Buffer.from(state));
}
