import { getKoyalAdminUser, reauthenticateKoyalAdmin, writeAdminLog } from "@/lib/koyal-admin";
import { requiredEnv } from "@/lib/cashfree-server";
import { consumeKoyalRateLimit } from "@/lib/koyal-rate-limit";
import { readLimitedRequest, requestClientIp } from "@/lib/koyal-request";
import { cookieHeader, createRecoveryState, RECOVERY_STATE_COOKIE } from "@/lib/koyal-admin-recovery";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const user = await getKoyalAdminUser(request);
    if (!user) return Response.json({ error: "This account is not authorized for KOYAL AI administration." }, { status: 403 });
    const ip = requestClientIp(request);
    if (!await consumeKoyalRateLimit("admin-recovery-start:ip:" + ip, 3, 900) ||
        !await consumeKoyalRateLimit("admin-recovery-start:user:" + user.id, 3, 900)) {
      return Response.json({ error: "Too many recovery requests. Please wait 15 minutes." }, { status: 429, headers: { "Retry-After": "900", "Cache-Control": "no-store" } });
    }
    let body: any;
    try { body = await (await readLimitedRequest(request, 2 * 1024)).json(); }
    catch { return Response.json({ error: "The recovery request is invalid." }, { status: 400 }); }
    if (!await reauthenticateKoyalAdmin(body?.password)) {
      await writeAdminLog(user, "admin_recovery_password_rejected");
      return Response.json({ error: "The administrator password could not be verified." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    const state = createRecoveryState();
    const callback = new URL("/admin/recovery/callback", request.url);
    callback.searchParams.set("state", state);
    const base = requiredEnv("NEXT_PUBLIC_SUPABASE_URL").replace(/\/$/, "");
    const anonKey = requiredEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY");
    const response = await fetch(`${base}/auth/v1/otp?redirect_to=${encodeURIComponent(callback.toString())}`, {
      method: "POST",
      headers: { apikey: anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ email: user.email, create_user: false }),
      cache: "no-store",
    });
    if (!response.ok) {
      const details = await response.text();
      console.error("KOYAL admin recovery email request failed:", response.status, details.slice(0, 250));
      return Response.json({ error: "Supabase could not send the recovery email. Check the Auth email template and SMTP configuration." }, { status: 502, headers: { "Cache-Control": "no-store" } });
    }
    await writeAdminLog(user, "admin_recovery_email_requested");
    return Response.json({ success: true, message: "A secure recovery link has been requested for the administrator email." }, {
      headers: { "Cache-Control": "no-store", "Set-Cookie": cookieHeader(RECOVERY_STATE_COOKIE, state, 600) },
    });
  } catch (error) {
    console.error("KOYAL admin recovery start failed:", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "Could not start admin recovery. Please try again later." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
