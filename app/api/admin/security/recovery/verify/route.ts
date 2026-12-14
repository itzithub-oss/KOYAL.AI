import { getKoyalAdminUser, writeAdminLog } from "@/lib/koyal-admin";
import { requiredEnv } from "@/lib/cashfree-server";
import { consumeKoyalRateLimit } from "@/lib/koyal-rate-limit";
import { readLimitedRequest, requestClientIp } from "@/lib/koyal-request";
import { clearCookie, cookieHeader, createRecoveryTicket, readCookie, RECOVERY_STATE_COOKIE, RECOVERY_TICKET_COOKIE, stateMatches } from "@/lib/koyal-admin-recovery";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const user = await getKoyalAdminUser(request);
    if (!user) return Response.json({ error: "Sign in to the authorized administrator account first." }, { status: 403, headers: { "Cache-Control": "no-store" } });
    const ip = requestClientIp(request);
    if (!await consumeKoyalRateLimit("admin-recovery-verify:ip:" + ip, 5, 900) ||
        !await consumeKoyalRateLimit("admin-recovery-verify:user:" + user.id, 5, 900)) {
      return Response.json({ error: "Too many recovery verification attempts. Please wait." }, { status: 429, headers: { "Cache-Control": "no-store" } });
    }
    let body: any;
    try { body = await (await readLimitedRequest(request, 4 * 1024)).json(); }
    catch { return Response.json({ error: "The recovery verification request is invalid." }, { status: 400 }); }
    const state = typeof body?.state === "string" ? body.state : "";
    const tokenHash = typeof body?.token_hash === "string" ? body.token_hash : "";
    const type = typeof body?.type === "string" ? body.type : "";
    if (!/^[A-Za-z0-9_-]{40,100}$/.test(state) || !/^[A-Za-z0-9_-]{20,300}$/.test(tokenHash) ||
        !["magiclink", "email"].includes(type) || !stateMatches(request, state)) {
      return Response.json({ error: "This recovery link is invalid or has expired. Request a new link." }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    const base = requiredEnv("NEXT_PUBLIC_SUPABASE_URL").replace(/\/$/, "");
    const anonKey = requiredEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY");
    const response = await fetch(`${base}/auth/v1/verify`, {
      method: "POST",
      headers: { apikey: anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ token_hash: tokenHash, type }),
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || String(data?.user?.email || "").trim().toLowerCase() !== user.email || typeof data?.user?.id !== "string" || data.user.id !== user.id) {
      await writeAdminLog(user, "admin_recovery_email_verification_rejected");
      return Response.json({ error: "The email link could not be verified for this administrator account. Request a fresh link while signed in." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    const ticket = createRecoveryTicket(user.id);
    await writeAdminLog(user, "admin_recovery_email_verified");
    return Response.json({ success: true }, {
      headers: {
        "Cache-Control": "no-store",
        "Set-Cookie": cookieHeader(RECOVERY_TICKET_COOKIE, ticket, 600) + ", " + clearCookie(RECOVERY_STATE_COOKIE),
      },
    });
  } catch (error) {
    console.error("KOYAL admin recovery email verification failed:", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "Could not verify the recovery link. Please request a new one." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
