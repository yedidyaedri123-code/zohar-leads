import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import webpush from "npm:web-push@3.6.7";
import {
  attributionLabel,
  collapse,
  matchRabbanit,
  normalizePhone,
} from "./match.js";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-sync-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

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

function authorized(req: Request): boolean {
  const expected = Deno.env.get("LEADS_SYNC_SECRET") ?? "";
  if (!expected) return false;
  const header = req.headers.get("x-sync-secret") ?? req.headers.get("X-Sync-Secret") ?? "";
  return timingSafeEqual(header, expected);
}

type IncomingLead = {
  external_lead_id?: unknown;
  name?: unknown;
  phone?: unknown;
  city?: unknown;
  ad_name?: unknown;
  campaign_name?: unknown;
  rabbanit_name?: unknown;
  source?: unknown;
  notes?: unknown;
  arrived_at?: unknown;
};

type Rabbaniya = {
  id: string;
  name: string;
  active: boolean;
  profile_id: string | null;
};

function asText(value: unknown): string {
  return collapse(value == null ? "" : String(value));
}

function parseArrived(value: unknown): string | null {
  const text = asText(value);
  if (!text) return null;
  const date = new Date(text);
  return isNaN(date.getTime()) ? null : date.toISOString();
}

function leadsFromBody(body: unknown): IncomingLead[] {
  if (Array.isArray(body)) return body as IncomingLead[];
  if (body && typeof body === "object") {
    const obj = body as Record<string, unknown>;
    if (Array.isArray(obj.leads)) return obj.leads as IncomingLead[];
    if (Array.isArray(obj.data)) return obj.data as IncomingLead[];
    return [obj as IncomingLead];
  }
  return [];
}

function vapidReady(): boolean {
  return Boolean(
    Deno.env.get("VAPID_PUBLIC_KEY") &&
      Deno.env.get("VAPID_PRIVATE_KEY") &&
      Deno.env.get("VAPID_SUBJECT"),
  );
}

async function sendLeadPushes(
  admin: ReturnType<typeof createClient>,
  lead: {
    id: string;
    name: string;
    phone: string;
    city: string;
    rabbanit_ref: string | null;
    rabbanit_name: string;
    ad_name: string;
  },
) {
  if (!vapidReady()) return { sent: 0, skipped: "vapid_unconfigured" };

  webpush.setVapidDetails(
    Deno.env.get("VAPID_SUBJECT")!,
    Deno.env.get("VAPID_PUBLIC_KEY")!,
    Deno.env.get("VAPID_PRIVATE_KEY")!,
  );

  const { data: profiles } = await admin
    .from("profiles")
    .select("id, role, active")
    .eq("active", true);
  const recipients = new Set<string>();
  for (const profile of profiles ?? []) {
    if (profile.role === "admin" || profile.role === "call_center") {
      recipients.add(profile.id);
    }
  }
  if (lead.rabbanit_ref) {
    const { data: host } = await admin
      .from("rabbaniyot")
      .select("profile_id")
      .eq("id", lead.rabbanit_ref)
      .maybeSingle();
    if (host?.profile_id) recipients.add(host.profile_id);
  }
  if (!recipients.size) return { sent: 0 };

  const { data: subs } = await admin
    .from("push_subscriptions")
    .select("id, user_id, endpoint, p256dh, auth")
    .in("user_id", [...recipients]);

  const title = lead.rabbanit_name
    ? `ליד חדש — ${lead.rabbanit_name}`
    : "ליד חדש";
  const body = [lead.name, lead.city, lead.phone, lead.ad_name]
    .filter(Boolean)
    .join(" · ");
  const payload = JSON.stringify({
    title,
    body: body || "ליד חדש במערכת",
    url: "/#leads",
    leadId: lead.id,
  });

  let sent = 0;
  const stale: string[] = [];
  for (const sub of subs ?? []) {
    try {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        payload,
      );
      sent += 1;
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) stale.push(sub.id);
    }
  }
  if (stale.length) {
    await admin.from("push_subscriptions").delete().in("id", stale);
  }
  return { sent, removed: stale.length };
}

async function ingestOne(
  admin: ReturnType<typeof createClient>,
  raw: IncomingLead,
  rabbaniyot: Rabbaniya[],
) {
  const name = asText(raw.name) || "ליד חדש";
  const phone = normalizePhone(raw.phone);
  const city = asText(raw.city);
  const ad_name = asText(raw.ad_name);
  const campaign_name = asText(raw.campaign_name);
  const rabbanit_name = asText(raw.rabbanit_name);
  const notes = raw.notes == null ? "" : String(raw.notes);
  const external = asText(raw.external_lead_id) || null;
  const arrived = parseArrived(raw.arrived_at);
  const incomingSource = asText(raw.source);
  const label = attributionLabel({
    ad_name,
    campaign_name,
    source: incomingSource,
  });

  const matched = matchRabbanit(rabbaniyot, {
    rabbanit_name,
    ad_name,
    campaign_name,
    source: incomingSource,
  });

  if (external) {
    const { data: existing } = await admin
      .from("leads")
      .select("id, name, phone, city, notes, source, ad_name, campaign_name, rabbanit_ref, treatment_status, status")
      .eq("external_lead_id", external)
      .maybeSingle();
    if (existing) {
      // Retry / upsert: never overwrite call-center status, notes, or assignment
      // once a person has started working the lead. Fill only empty attribution.
      const patch: Record<string, unknown> = {};
      if (!existing.ad_name && ad_name) patch.ad_name = ad_name;
      if (!existing.campaign_name && campaign_name) patch.campaign_name = campaign_name;
      if (!existing.source && (label || incomingSource)) patch.source = label || incomingSource;
      if (!existing.rabbanit_ref && matched) patch.rabbanit_ref = matched.id;
      if (Object.keys(patch).length) {
        await admin.from("leads").update(patch).eq("id", existing.id);
      }
      return {
        ok: true,
        duplicate: true,
        id: existing.id,
        rabbanit_ref: existing.rabbanit_ref || matched?.id || null,
        rabbanit_name: matched?.name || "",
      };
    }
  }

  const insert = {
    name,
    phone: phone || null,
    city: city || null,
    notes: notes || null,
    source: label || incomingSource,
    ad_name,
    campaign_name,
    external_lead_id: external,
    rabbanit_ref: matched?.id ?? null,
    arrived_at: arrived ?? new Date().toISOString(),
    treatment_status: "new",
    status: "not_closed",
  };

  const { data: created, error } = await admin
    .from("leads")
    .insert(insert)
    .select("id, name, phone, city, rabbanit_ref, ad_name")
    .single();

  if (error) {
    if (external && (error.code === "23505" || /duplicate|unique/i.test(error.message))) {
      const { data: raced } = await admin
        .from("leads")
        .select("id, rabbanit_ref")
        .eq("external_lead_id", external)
        .maybeSingle();
      if (raced) {
        return {
          ok: true,
          duplicate: true,
          id: raced.id,
          rabbanit_ref: raced.rabbanit_ref,
          rabbanit_name: matched?.name || "",
        };
      }
    }
    return { ok: false, error: "insert_failed", detail: error.message };
  }

  const push = await sendLeadPushes(admin, {
    id: created.id,
    name: created.name || name,
    phone: created.phone || phone,
    city: created.city || city,
    rabbanit_ref: created.rabbanit_ref,
    rabbanit_name: matched?.name || "",
    ad_name: created.ad_name || ad_name,
  });

  return {
    ok: true,
    duplicate: false,
    id: created.id,
    rabbanit_ref: created.rabbanit_ref,
    rabbanit_name: matched?.name || "",
    push,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!Deno.env.get("LEADS_SYNC_SECRET")) {
    return json({ error: "sync_secret_unconfigured" }, 503);
  }
  if (!authorized(req)) return json({ error: "unauthorized" }, 401);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const incoming = leadsFromBody(body);
  if (!incoming.length) return json({ error: "no_leads" }, 400);
  if (incoming.length > 100) return json({ error: "batch_too_large", limit: 100 }, 400);

  const admin = createClient(SUPABASE_URL, SERVICE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: rabbaniyot, error: rErr } = await admin
    .from("rabbaniyot")
    .select("id, name, active, profile_id")
    .eq("active", true);
  if (rErr) return json({ error: "rabbaniyot_failed", detail: rErr.message }, 500);

  const results = [];
  for (const lead of incoming) {
    results.push(await ingestOne(admin, lead ?? {}, (rabbaniyot ?? []) as Rabbaniya[]));
  }

  const failed = results.filter((row) => !row.ok).length;
  return json({
    ok: failed === 0,
    imported: results.filter((row) => row.ok && !row.duplicate).length,
    duplicates: results.filter((row) => row.ok && row.duplicate).length,
    failed,
    results,
  }, failed && failed === results.length ? 400 : 200);
});
