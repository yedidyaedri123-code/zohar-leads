import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import webpush from "npm:web-push@3.6.7";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY") || "";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type AdminClient = ReturnType<typeof createClient>;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return "";
  }
}

async function readSecret(admin: AdminClient, envName: string, vaultName: string): Promise<string> {
  const fromEnv = Deno.env.get(envName) || "";
  if (fromEnv) return fromEnv;
  const { data, error } = await admin.rpc("read_push_secret", { p_name: vaultName });
  if (error) return "";
  return typeof data === "string" ? data : "";
}

async function vapidConfig(admin: AdminClient) {
  const publicKey = await readSecret(admin, "VAPID_PUBLIC_KEY", "vapid_public_key");
  const privateKey = await readSecret(admin, "VAPID_PRIVATE_KEY", "vapid_private_key");
  const subject = await readSecret(admin, "VAPID_SUBJECT", "vapid_subject") ||
    "mailto:yedidya.edri123@gmail.com";
  return { publicKey, privateKey, subject, ready: Boolean(publicKey && privateKey && subject) };
}

async function logDelivery(
  admin: AdminClient,
  row: {
    kind: string;
    user_id?: string | null;
    lead_id?: string | null;
    endpoint_host?: string;
    status: string;
    detail?: string;
  },
) {
  await admin.from("push_delivery_log").insert({
    kind: row.kind,
    user_id: row.user_id || null,
    lead_id: row.lead_id || null,
    endpoint_host: row.endpoint_host || "",
    status: row.status,
    detail: (row.detail || "").slice(0, 400),
  });
}

async function sendToUsers(
  admin: AdminClient,
  opts: {
    kind: string;
    userIds: string[];
    leadId?: string | null;
    payload: Record<string, unknown>;
  },
) {
  const vapid = await vapidConfig(admin);
  if (!vapid.ready) {
    await logDelivery(admin, {
      kind: opts.kind,
      lead_id: opts.leadId,
      status: "skipped",
      detail: "vapid_unconfigured",
    });
    return { sent: 0, failed: 0, skipped: "vapid_unconfigured" };
  }

  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);

  const ids = [...new Set(opts.userIds.filter(Boolean))];
  if (!ids.length) return { sent: 0, failed: 0 };

  const { data: subs } = await admin
    .from("push_subscriptions")
    .select("id, user_id, endpoint, p256dh, auth")
    .in("user_id", ids);

  let sent = 0;
  let failed = 0;
  const stale: string[] = [];
  const results: { endpoint: string; host: string; status: number }[] = [];
  const body = JSON.stringify(opts.payload);

  for (const sub of subs ?? []) {
    const host = endpointHost(sub.endpoint);
    try {
      const response = await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        body,
      );
      const status = response.statusCode || 201;
      sent += 1;
      results.push({ endpoint: sub.endpoint, host, status });
      await logDelivery(admin, {
        kind: opts.kind,
        user_id: sub.user_id,
        lead_id: opts.leadId,
        endpoint_host: host,
        status: "sent",
        detail: String(status),
      });
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode || 0;
      const detail = String((err as { body?: string; message?: string }).body ||
        (err as { message?: string }).message || status || "send_failed");
      results.push({ endpoint: sub.endpoint, host, status });
      if (status === 404 || status === 410) {
        stale.push(sub.id);
        await logDelivery(admin, {
          kind: opts.kind,
          user_id: sub.user_id,
          lead_id: opts.leadId,
          endpoint_host: host,
          status: "stale",
          detail,
        });
      } else {
        failed += 1;
        await logDelivery(admin, {
          kind: opts.kind,
          user_id: sub.user_id,
          lead_id: opts.leadId,
          endpoint_host: host,
          status: "failed",
          detail,
        });
      }
    }
  }

  if (stale.length) {
    await admin.from("push_subscriptions").delete().in("id", stale);
  }
  return { sent, failed, removed: stale.length, devices: (subs ?? []).length, results };
}

async function adminRecipients(admin: AdminClient): Promise<string[]> {
  const { data } = await admin.from("profiles").select("id, role, active").eq("active", true);
  return (data ?? [])
    .filter((row) => row.role === "admin" || row.role === "call_center")
    .map((row) => row.id);
}

async function handleNewLead(admin: AdminClient, lead: Record<string, unknown>) {
  const recipients = new Set(await adminRecipients(admin));
  const rabbanitRef = typeof lead.rabbanit_ref === "string" ? lead.rabbanit_ref : "";
  if (rabbanitRef) {
    const { data: host } = await admin
      .from("rabbaniyot")
      .select("profile_id")
      .eq("id", rabbanitRef)
      .maybeSingle();
    if (host?.profile_id) recipients.add(host.profile_id);
  }
  const rabbanitName = String(lead.rabbanit_name || "");
  const title = rabbanitName ? `ליד חדש — ${rabbanitName}` : "ליד חדש";
  const body = [lead.name, lead.city, lead.phone, lead.ad_name].filter(Boolean).join(" · ");
  const leadId = String(lead.id || "");
  return sendToUsers(admin, {
    kind: "new_lead",
    userIds: [...recipients],
    leadId,
    payload: {
      title,
      body: body || "ליד חדש במערכת",
      url: leadId ? `/#lead=${leadId}` : "/#leads",
      leadId,
    },
  });
}

async function handleDueCallbacks(admin: AdminClient) {
  const now = new Date().toISOString();
  const { data: due, error } = await admin
    .from("leads")
    .select("id, name, reminder_at, reminder_sent_at, agent_id, closer_id, status, treatment_status")
    .eq("status", "not_closed")
    .not("reminder_at", "is", null)
    .lte("reminder_at", now)
    .is("reminder_sent_at", null)
    .limit(50);
  if (error) return { ok: false, error: error.message };

  const admins = (await admin.from("profiles").select("id, role, active").eq("active", true)).data ?? [];
  const adminIds = admins.filter((row) => row.role === "admin").map((row) => row.id);

  const results = [];
  for (const lead of due ?? []) {
    const recipients = new Set<string>(adminIds);
    if (lead.agent_id) recipients.add(lead.agent_id);
    if (lead.closer_id) recipients.add(lead.closer_id);
    const name = String(lead.name || "הליד");
    const push = await sendToUsers(admin, {
      kind: "callback",
      userIds: [...recipients],
      leadId: lead.id,
      payload: {
        title: "תזכורת שיחה",
        body: `הגיע הזמן להתקשר ל${name}`,
        url: `/#lead=${lead.id}`,
        leadId: lead.id,
      },
    });
    await admin.from("leads").update({ reminder_sent_at: new Date().toISOString() }).eq("id", lead.id);
    results.push({ id: lead.id, name, push });
  }
  return { ok: true, due: results.length, results };
}

async function userFromAuth(req: Request) {
  const header = req.headers.get("Authorization") || req.headers.get("authorization") || "";
  const token = header.replace(/^Bearer\s+/i, "").trim();
  if (!token || !ANON_KEY) return null;
  const client = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data, error } = await client.auth.getUser(token);
  if (error || !data?.user) return null;
  return data.user;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const admin = createClient(SUPABASE_URL, SERVICE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const action = String(body.action || "");

  const cronSecret = await readSecret(admin, "PUSH_CRON_SECRET", "push_cron_secret");
  const cronHeader = req.headers.get("x-cron-secret") || "";
  const serviceHeader = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const isService = Boolean(SERVICE_KEY && serviceHeader && timingSafeEqual(serviceHeader, SERVICE_KEY));
  const isCron = Boolean(cronSecret && cronHeader && timingSafeEqual(cronHeader, cronSecret));

  if (action === "due_callbacks") {
    if (!isCron && !isService) return json({ error: "unauthorized" }, 401);
    const result = await handleDueCallbacks(admin);
    return json(result, result.ok === false ? 500 : 200);
  }

  if (action === "new_lead") {
    if (!isService) return json({ error: "unauthorized" }, 401);
    const lead = (body.lead && typeof body.lead === "object") ? body.lead as Record<string, unknown> : {};
    if (!lead.id) return json({ error: "lead_required" }, 400);
    const push = await handleNewLead(admin, lead);
    return json({ ok: true, push });
  }

  const user = await userFromAuth(req);
  if (!user) return json({ error: "unauthorized" }, 401);

  const { data: profile } = await admin
    .from("profiles")
    .select("id, role, active")
    .eq("id", user.id)
    .maybeSingle();
  if (!profile?.active) return json({ error: "unauthorized" }, 401);

  if (action === "status") {
    const endpoint = String(body.endpoint || "");
    const { count } = await admin
      .from("push_subscriptions")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id);
    let thisDevice = false;
    if (endpoint) {
      const { count: deviceCount } = await admin
        .from("push_subscriptions")
        .select("id", { count: "exact", head: true })
        .eq("user_id", user.id)
        .eq("endpoint", endpoint);
      thisDevice = (deviceCount || 0) > 0;
    }
    const vapid = await vapidConfig(admin);
    return json({
      ok: true,
      subscribed: (count || 0) > 0,
      thisDevice,
      devices: count || 0,
      vapid: vapid.ready,
    });
  }

  if (action === "test") {
    const push = await sendToUsers(admin, {
      kind: "test",
      userIds: [user.id],
      payload: {
        title: "בדיקת התראות",
        body: "ההתראות פועלות במכשיר הזה",
        url: "/#leads",
        leadId: "",
      },
    });
    return json({ ok: push.sent > 0, push });
  }

  return json({ error: "unknown_action" }, 400);
});
