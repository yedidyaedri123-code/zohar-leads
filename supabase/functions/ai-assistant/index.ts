import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const ROLES = ["admin", "activist", "rabbanit", "call_center"] as const;
type Role = typeof ROLES[number];

const LEAD_STATUSES = ["closed", "not_closed"] as const;
const TREATMENTS = ["new", "no_answer", "call_back", "not_interested", "class_scheduled"] as const;
const EVENT_STATUSES = ["pending", "held", "did_not_happen", "cancelled"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_MESSAGES = 20;
const MAX_TEXT = 4000;
const MAX_TOOL_ROUNDS = 6;
const CONFIRM_TTL_MS = 10 * 60 * 1000;

const TOOL_LABELS: Record<string, string> = {
  search_leads: "מחפש לידים",
  get_crm_summary: "מסכם נתונים",
  list_upcoming_events: "טוען אירועים קרובים",
  list_home_classes: "טוען חוגי בית",
  list_rabbaniyot: "טוען רשימת רבניות",
  list_date_availability: "בודק זמינות",
  get_event_finance: "קורא נתוני כספים",
  list_audit_log: "קורא יומן פעולות",
  list_rabbanit_goals: "קורא יעדים",
  create_lead: "יוצר ליד",
  update_lead: "מעדכן ליד",
  record_home_class: "רושם סגירת חוג בית",
  update_date_availability: "מעדכן זמינות",
  update_event_finance: "מעדכן כספי אירוע",
  delete_record: "מוחק רשומה",
};

type Json = Record<string, unknown>;
// Untyped on purpose: this project has no generated Database types, and the
// default client generic collapses table rows to `never` under deno check.
// deno-lint-ignore no-explicit-any
type UserClient = ReturnType<typeof createClient<any>>;

type Profile = {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  active: boolean;
};

type ChatMessage = { role: "user" | "assistant"; content: string };

type ToolDecl = {
  name: string;
  description: string;
  parameters: Json;
};

type ActionBadge = {
  tool: string;
  label: string;
  status: "ok" | "error" | "pending" | "forbidden";
};

type PendingPayload = {
  v: 1;
  uid: string;
  tool: string;
  args: Json;
  exp: number;
  nonce: string;
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

function asText(value: unknown): string {
  return value == null ? "" : String(value).trim();
}

function asNumber(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

function digitsPhone(value: unknown): string {
  let digits = String(value ?? "").replace(/\D/g, "");
  if (digits.indexOf("972") === 0) digits = "0" + digits.slice(3);
  return digits;
}

function validIsraeliPhone(value: unknown): boolean {
  const digits = digitsPhone(value);
  if (/^05\d{8}$/.test(digits)) return true;
  if (/^07\d{8}$/.test(digits)) return true;
  if (/^0[23489]\d{7}$/.test(digits)) return true;
  return false;
}

function likeSafe(value: string): string {
  return value.replace(/[%_,.()]/g, " ").replace(/\s+/g, " ").trim();
}

function jerusalemToday(): string {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jerusalem",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return fmt.format(new Date());
}

function startOfJerusalemDayIso(dateKey: string): string {
  return `${dateKey}T00:00:00+02:00`;
}

function confirmSecret(): string {
  return (
    Deno.env.get("GEMINI_API_KEY") ||
    Deno.env.get("GROQ_API_KEY") ||
    Deno.env.get("OPENROUTER_API_KEY") ||
    ""
  );
}

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64urlDecode(text: string): Uint8Array {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacSign(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return b64url(new Uint8Array(sig));
}

async function makeConfirmToken(payload: PendingPayload): Promise<string> {
  const secret = confirmSecret();
  const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await hmacSign(secret, body);
  return `${body}.${sig}`;
}

async function readConfirmToken(token: string, uid: string): Promise<PendingPayload | null> {
  const secret = confirmSecret();
  if (!secret || !token || token.indexOf(".") < 0) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = await hmacSign(secret, body);
  if (expected.length !== sig.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  if (diff !== 0) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(b64urlDecode(body))) as PendingPayload;
    if (!parsed || parsed.v !== 1 || parsed.uid !== uid) return null;
    if (!parsed.exp || parsed.exp < Date.now()) return null;
    if (!parsed.tool || typeof parsed.args !== "object" || !parsed.args) return null;
    return parsed;
  } catch {
    return null;
  }
}

function toolsForRole(role: Role): ToolDecl[] {
  const tools: ToolDecl[] = [];
  const add = (decl: ToolDecl) => tools.push(decl);

  if (role !== "activist") {
    add({
      name: "search_leads",
      description:
        "Search leads visible to the signed-in user. Filter by name, phone, city, status (closed|not_closed), treatment_status, or rabbanit name/id. Returns at most 20 rows.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Free text: name, phone, or city" },
          name: { type: "string" },
          phone: { type: "string" },
          city: { type: "string" },
          status: { type: "string", description: "closed or not_closed" },
          treatment_status: {
            type: "string",
            description: "new | no_answer | call_back | not_interested | class_scheduled",
          },
          rabbanit: { type: "string", description: "Rabbanit name or UUID" },
          open_only: { type: "boolean", description: "If true, only not_closed leads" },
          arrived_today: { type: "boolean", description: "If true, only leads that arrived today in Israel" },
        },
      },
    });
  }

  add({
    name: "get_crm_summary",
    description:
      "Return counts the signed-in user is allowed to see: leads, home classes, upcoming events, and related totals. Never invent numbers.",
    parameters: { type: "object", properties: {} },
  });

  if (role !== "call_center") {
    add({
      name: "list_upcoming_events",
      description: "List upcoming events visible to the user. Optional city, rabbanit, status, and date range.",
      parameters: {
        type: "object",
        properties: {
          city: { type: "string" },
          rabbanit: { type: "string" },
          status: { type: "string", description: "pending | held | did_not_happen | cancelled" },
          from_date: { type: "string", description: "YYYY-MM-DD" },
          to_date: { type: "string", description: "YYYY-MM-DD" },
        },
      },
    });
  }

  if (role !== "activist") {
    add({
      name: "list_home_classes",
      description: "List home-class closings visible to the user.",
      parameters: {
        type: "object",
        properties: {
          city: { type: "string" },
          rabbanit: { type: "string" },
          upcoming_only: { type: "boolean" },
          include_cancelled: { type: "boolean" },
        },
      },
    });
  }

  add({
    name: "list_rabbaniyot",
    description: "List rabbaniyot names the user can see. Non-admins see active rows only.",
    parameters: {
      type: "object",
      properties: { active_only: { type: "boolean" } },
    },
  });

  if (role !== "activist") {
    add({
      name: "list_date_availability",
      description: "List dates when a rabbanit is marked free for the whole day.",
      parameters: {
        type: "object",
        properties: {
          rabbanit: { type: "string" },
          from_date: { type: "string", description: "YYYY-MM-DD" },
          to_date: { type: "string", description: "YYYY-MM-DD" },
        },
      },
    });
  }

  if (role === "admin") {
    add({
      name: "get_event_finance",
      description: "Admin only. Read event_finance rows, optionally for one event id.",
      parameters: {
        type: "object",
        properties: { event_id: { type: "string" } },
      },
    });
    add({
      name: "list_audit_log",
      description: "Admin only. Read recent audit_log rows.",
      parameters: {
        type: "object",
        properties: {
          entity: { type: "string", description: "lead | home_class | event" },
          limit: { type: "number" },
        },
      },
    });
    add({
      name: "list_rabbanit_goals",
      description: "Admin only. Read monthly rabbanit_goals.",
      parameters: {
        type: "object",
        properties: {
          rabbanit: { type: "string" },
          month: { type: "string", description: "YYYY-MM-01" },
        },
      },
    });
  }

  if (role === "admin" || role === "call_center" || role === "rabbanit") {
    add({
      name: "create_lead",
      description: "Create a new lead. Name is required. Phone should be a valid Israeli number when given.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string" },
          phone: { type: "string" },
          city: { type: "string" },
          notes: { type: "string" },
          rabbanit: { type: "string", description: "Rabbanit name or UUID. Ignored for rabbanit users." },
          treatment_status: { type: "string" },
        },
        required: ["name"],
      },
    });
    add({
      name: "update_lead",
      description:
        "Update a visible lead. Identify it by id, or by exact phone/name if unique. Rabbanit cannot change assignment or treatment. Call center cannot change source/cost.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string" },
          lookup: { type: "string", description: "Name or phone if id is unknown" },
          name: { type: "string" },
          phone: { type: "string" },
          city: { type: "string" },
          notes: { type: "string" },
          status: { type: "string" },
          treatment_status: { type: "string" },
          rabbanit: { type: "string" },
          reminder_at: { type: "string" },
        },
      },
    });
    add({
      name: "record_home_class",
      description:
        "Record a home-class closing. Requires city, phone, and event_at. Optionally link lead_id. This also marks the lead closed and creates an event.",
      parameters: {
        type: "object",
        properties: {
          lead_id: { type: "string" },
          lead_lookup: { type: "string" },
          city: { type: "string" },
          street: { type: "string" },
          house_number: { type: "string" },
          phone: { type: "string" },
          event_at: { type: "string", description: "ISO datetime or YYYY-MM-DDTHH:MM" },
          closed_on: { type: "string", description: "YYYY-MM-DD" },
          rabbanit: { type: "string" },
        },
        required: ["city", "phone", "event_at"],
      },
    });
  }

  if (role === "admin") {
    add({
      name: "update_date_availability",
      description: "Admin only. Mark a rabbanit free or not free for a whole date (YYYY-MM-DD).",
      parameters: {
        type: "object",
        properties: {
          rabbanit: { type: "string" },
          on_date: { type: "string" },
          available: { type: "boolean" },
        },
        required: ["rabbanit", "on_date", "available"],
      },
    });
    add({
      name: "update_event_finance",
      description: "Admin only. Update event_finance fields for an event.",
      parameters: {
        type: "object",
        properties: {
          event_id: { type: "string" },
          cost: { type: "number" },
          event_cost: { type: "number" },
          one_time: { type: "number" },
          monthly_amount: { type: "number" },
          order_start: { type: "string", description: "YYYY-MM-DD or empty" },
        },
        required: ["event_id"],
      },
    });
    add({
      name: "delete_record",
      description:
        "Admin only. Delete a lead, event, or home class. Never execute immediately: the server will ask the user to confirm.",
      parameters: {
        type: "object",
        properties: {
          entity: { type: "string", description: "lead | event | home_class" },
          id: { type: "string" },
          lookup: { type: "string", description: "Name, phone, or city if id is unknown" },
        },
        required: ["entity"],
      },
    });
  }

  return tools;
}

function allowedToolNames(role: Role): Set<string> {
  return new Set(toolsForRole(role).map((tool) => tool.name));
}

function systemPrompt(profile: Profile, rabbaniyaId: string | null): string {
  const roleHe: Record<Role, string> = {
    admin: "מנהל",
    activist: "פעיל",
    rabbanit: "רבנית",
    call_center: "מוקד",
  };
  return [
    "את העוזרת של מערכת זוהר הרשב״י. עני תמיד בעברית, בקצרה ובנימוס.",
    `המשתמשת המחוברת: ${profile.display_name} (@${profile.username}), תפקיד: ${roleHe[profile.role]}.`,
    rabbaniyaId ? `מזהה הרבנית המקושרת: ${rabbaniyaId}.` : "",
    "השתמשי רק בכלים שניתנו לך. אל תמציאי מספרים או רשומות.",
    "אל תחשפי עלויות פרסום, event_finance, יומן פעולות או יעדים אם הכלי המתאים לא זמין.",
    "אם המשתמשת מבקשת פעולה שאין לה הרשאה אליה (למשל צפייה בכספי אירועים, מחיקה, או גישה ללידים אצל פעיל), סרבי בנימוס בעברית והסבירי שאין לה הרשאה.",
    "אל תבצעי מחיקה בעצמך בלי אישור. הכלי delete_record רק מכין בקשת אישור.",
    "סטטוס ליד: closed / not_closed. טיפול: new, no_answer, call_back, not_interested, class_scheduled.",
    "סטטוס אירוע: pending, held, did_not_happen, cancelled.",
    "זמינות רבנית היא לפי ימים שלמים, ורק מנהל משנה אותה.",
    "פעיל רואה רק אירועים שמשויכים אליו, ואין לו גישה ללידים או לחוגי בית.",
    "מוקד לא רואה אירועים. רבנית רואה רק את הלידים והאירועים שלה.",
    "כשמציגים רשימות, כתבי שמות, ערים, טלפונים וסטטוסים בעברית ברורה.",
  ].filter(Boolean).join("\n");
}

async function resolveRabbanitId(
  supabase: UserClient,
  value: unknown,
): Promise<{ id?: string; name?: string; error?: string }> {
  const raw = asText(value);
  if (!raw) return {};
  if (UUID.test(raw)) {
    const { data, error } = await supabase.from("rabbaniyot").select("id, name").eq("id", raw).maybeSingle();
    if (error) return { error: error.message };
    if (!data) return { error: "הרבנית לא נמצאה" };
    return { id: String(data.id), name: String(data.name) };
  }
  const needle = likeSafe(raw);
  const { data, error } = await supabase.from("rabbaniyot").select("id, name, active").ilike("name", `%${needle}%`).limit(8);
  if (error) return { error: error.message };
  const rows = data ?? [];
  if (!rows.length) return { error: "הרבנית לא נמצאה" };
  const exact = rows.find((row) => asText(row.name) === raw) ||
    rows.find((row) => asText(row.name).replace(/^הרבנית\s+/, "") === raw.replace(/^הרבנית\s+/, ""));
  const picked = exact || (rows.length === 1 ? rows[0] : null);
  if (!picked) return { error: "נמצאו כמה רבניות. ציינו שם מדויק יותר." };
  return { id: String(picked.id), name: String(picked.name) };
}

function leadSelect(role: Role): string {
  const cols = [
    "id", "name", "city", "phone", "rabbanit_ref", "status", "notes", "created_at",
    "treatment_status", "reminder_at", "agent_id", "arrived_at", "ad_name", "campaign_name",
    "rabbaniyot(name)",
  ];
  if (role === "admin") cols.push("source", "cost", "closer_id");
  return cols.join(",");
}

function publicLead(row: Json, role: Role) {
  const rel = row.rabbaniyot as { name?: string } | { name?: string }[] | null;
  const name = Array.isArray(rel) ? rel[0]?.name : rel?.name;
  const out: Json = {
    id: row.id,
    name: row.name,
    city: row.city,
    phone: row.phone,
    rabbanit_ref: row.rabbanit_ref,
    rabbanit_name: name || "",
    status: row.status,
    treatment_status: row.treatment_status,
    notes: row.notes,
    reminder_at: row.reminder_at,
    arrived_at: row.arrived_at,
    ad_name: row.ad_name,
    campaign_name: row.campaign_name,
  };
  if (role === "admin") {
    out.source = row.source;
    out.cost = row.cost;
    out.closer_id = row.closer_id;
    out.agent_id = row.agent_id;
  }
  return out;
}

async function findLead(supabase: UserClient, role: Role, id: unknown, lookup: unknown) {
  const leadId = asText(id);
  if (leadId) {
    if (!UUID.test(leadId)) return { error: "מזהה ליד אינו תקין" };
    const { data, error } = await supabase.from("leads").select(leadSelect(role)).eq("id", leadId).maybeSingle();
    if (error) return { error: error.message };
    if (!data) return { error: "הליד לא נמצא או שאין הרשאה" };
    return { row: data as unknown as Json };
  }
  const q = likeSafe(asText(lookup));
  if (!q) return { error: "חסר מזהה או פרטי חיפוש לליד" };
  const phone = digitsPhone(q);
  let query = supabase.from("leads").select(leadSelect(role)).limit(5);
  if (phone.length >= 9) query = query.ilike("phone", `%${phone.slice(-9)}%`);
  else query = query.or(`name.ilike.%${q}%,city.ilike.%${q}%`);
  const { data, error } = await query;
  if (error) return { error: error.message };
  const rows = (data ?? []) as unknown as Json[];
  if (!rows.length) return { error: "הליד לא נמצא או שאין הרשאה" };
  if (rows.length > 1) return { error: "נמצאו כמה לידים. ציינו מזהה או טלפון מדויק.", matches: rows.map((row) => publicLead(row, role)) };
  return { row: rows[0] };
}

function dbError(error: { message?: string; code?: string } | null): string {
  const message = String(error?.message || "");
  if (error?.code === "42501" || /row-level security|permission denied|not allowed|אין/i.test(message)) {
    return "אין הרשאה לבצע את הפעולה";
  }
  return message || "הפעולה נכשלה";
}

async function executeTool(
  supabase: UserClient,
  profile: Profile,
  rabbaniyaId: string | null,
  name: string,
  args: Json,
  opts: { confirm?: boolean } = {},
): Promise<{ result: Json; write?: boolean; pending?: { title: string; detail: string; args: Json } }> {
  const allowed = allowedToolNames(profile.role);
  if (!allowed.has(name)) {
    return {
      result: {
        ok: false,
        forbidden: true,
        error: "אין לך הרשאה לבצע את הפעולה הזו.",
      },
    };
  }

  if (name === "search_leads") {
    let query = supabase.from("leads").select(leadSelect(profile.role)).order("arrived_at", { ascending: false }).limit(20);
    const q = likeSafe(asText(args.query));
    if (q) {
      const phone = digitsPhone(q);
      if (phone.length >= 3 && /^\d+$/.test(phone)) query = query.ilike("phone", `%${phone}%`);
      else query = query.or(`name.ilike.%${q}%,city.ilike.%${q}%,phone.ilike.%${q}%`);
    }
    if (asText(args.name)) query = query.ilike("name", `%${likeSafe(asText(args.name))}%`);
    if (asText(args.phone)) query = query.ilike("phone", `%${digitsPhone(args.phone) || likeSafe(asText(args.phone))}%`);
    if (asText(args.city)) query = query.ilike("city", `%${likeSafe(asText(args.city))}%`);
    const status = asText(args.status);
    if ((LEAD_STATUSES as readonly string[]).includes(status)) query = query.eq("status", status);
    if (args.open_only === true) query = query.eq("status", "not_closed");
    const treatment = asText(args.treatment_status);
    if ((TREATMENTS as readonly string[]).includes(treatment)) query = query.eq("treatment_status", treatment);
    if (args.arrived_today === true) query = query.gte("arrived_at", startOfJerusalemDayIso(jerusalemToday()));
    if (asText(args.rabbanit)) {
      const rab = await resolveRabbanitId(supabase, args.rabbanit);
      if (rab.error) return { result: { ok: false, error: rab.error } };
      if (rab.id) query = query.eq("rabbanit_ref", rab.id);
    }
    const { data, error } = await query;
    if (error) return { result: { ok: false, error: dbError(error) } };
    return { result: { ok: true, count: (data ?? []).length, leads: ((data ?? []) as unknown as Json[]).map((row) => publicLead(row, profile.role)) } };
  }

  if (name === "get_crm_summary") {
    const summary: Json = { ok: true, role: profile.role, today: jerusalemToday() };
    if (profile.role !== "activist") {
      const leads = await supabase.from("leads").select("id, status, treatment_status, arrived_at");
      if (leads.error) return { result: { ok: false, error: dbError(leads.error) } };
      const rows = leads.data ?? [];
      const todayStart = startOfJerusalemDayIso(jerusalemToday());
      summary.leads_total = rows.length;
      summary.leads_open = rows.filter((row) => row.status !== "closed").length;
      summary.leads_closed = rows.filter((row) => row.status === "closed").length;
      summary.leads_arrived_today = rows.filter((row) => String(row.arrived_at || "") >= todayStart).length;
      const byTreatment: Record<string, number> = {};
      for (const row of rows) {
        const key = String(row.treatment_status || "new");
        byTreatment[key] = (byTreatment[key] || 0) + 1;
      }
      summary.leads_by_treatment = byTreatment;
      const classes = await supabase.from("home_classes").select("id, cancelled_at, event_at");
      if (!classes.error) {
        const classRows = classes.data ?? [];
        summary.home_classes_total = classRows.length;
        summary.home_classes_upcoming = classRows.filter((row) => !row.cancelled_at && row.event_at && String(row.event_at) >= new Date().toISOString()).length;
      }
    }
    if (profile.role !== "call_center") {
      const events = await supabase.from("events").select("id, status, event_at");
      if (!events.error) {
        const rows = events.data ?? [];
        summary.events_total = rows.length;
        summary.events_upcoming = rows.filter((row) => row.status === "pending" && row.event_at && String(row.event_at) >= new Date().toISOString()).length;
        summary.events_held = rows.filter((row) => row.status === "held").length;
      }
    }
    return { result: summary };
  }

  if (name === "list_upcoming_events") {
    let query = supabase
      .from("events")
      .select("id, phone, city, street, house_number, event_at, rabbanit_ref, status, fundraiser, standing_orders, cash, activist_id, rabbaniyot:rabbaniyot!rabbanit_ref(name)")
      .order("event_at", { ascending: true })
      .limit(25);
    if (asText(args.city)) query = query.ilike("city", `%${likeSafe(asText(args.city))}%`);
    const status = asText(args.status);
    if ((EVENT_STATUSES as readonly string[]).includes(status)) query = query.eq("status", status);
    else query = query.in("status", ["pending", "held"]);
    const from = asText(args.from_date) || jerusalemToday();
    if (DATE_KEY.test(from)) query = query.gte("event_at", startOfJerusalemDayIso(from));
    if (DATE_KEY.test(asText(args.to_date))) query = query.lte("event_at", `${asText(args.to_date)}T23:59:59+02:00`);
    if (asText(args.rabbanit)) {
      const rab = await resolveRabbanitId(supabase, args.rabbanit);
      if (rab.error) return { result: { ok: false, error: rab.error } };
      if (rab.id) query = query.eq("rabbanit_ref", rab.id);
    }
    const { data, error } = await query;
    if (error) return { result: { ok: false, error: dbError(error) } };
    const events = ((data ?? []) as unknown as Json[]).map((row) => {
      const rel = row.rabbaniyot as { name?: string } | { name?: string }[] | null;
      const rabName = Array.isArray(rel) ? rel[0]?.name : rel?.name;
      return {
        id: row.id,
        city: row.city,
        street: row.street,
        house_number: row.house_number,
        phone: row.phone,
        event_at: row.event_at,
        status: row.status,
        rabbanit_name: rabName || "",
        fundraiser: row.fundraiser,
        standing_orders: row.standing_orders,
        cash: row.cash,
      };
    });
    return { result: { ok: true, count: events.length, events } };
  }

  if (name === "list_home_classes") {
    let query = supabase
      .from("home_classes")
      .select("id, lead_id, city, street, house_number, phone, rabbanit_ref, closed_on, event_at, cancelled_at, cancel_reason, rabbaniyot(name)")
      .order("event_at", { ascending: true })
      .limit(25);
    if (asText(args.city)) query = query.ilike("city", `%${likeSafe(asText(args.city))}%`);
    if (args.include_cancelled !== true) query = query.is("cancelled_at", null);
    if (args.upcoming_only !== false) query = query.gte("event_at", new Date().toISOString());
    if (asText(args.rabbanit)) {
      const rab = await resolveRabbanitId(supabase, args.rabbanit);
      if (rab.error) return { result: { ok: false, error: rab.error } };
      if (rab.id) query = query.eq("rabbanit_ref", rab.id);
    }
    const { data, error } = await query;
    if (error) return { result: { ok: false, error: dbError(error) } };
    return { result: { ok: true, count: (data ?? []).length, home_classes: data ?? [] } };
  }

  if (name === "list_rabbaniyot") {
    let query = supabase.from("rabbaniyot").select("id, name, active, can_fundraise").order("name");
    if (profile.role !== "admin" || args.active_only === true) query = query.eq("active", true);
    const { data, error } = await query;
    if (error) return { result: { ok: false, error: dbError(error) } };
    return { result: { ok: true, rabbaniyot: data ?? [] } };
  }

  if (name === "list_date_availability") {
    let query = supabase.from("rabbanit_date_availability").select("rabbanit_id, on_date, rabbaniyot(name)").order("on_date").limit(60);
    const from = asText(args.from_date) || jerusalemToday();
    if (DATE_KEY.test(from)) query = query.gte("on_date", from);
    if (DATE_KEY.test(asText(args.to_date))) query = query.lte("on_date", asText(args.to_date));
    if (asText(args.rabbanit)) {
      const rab = await resolveRabbanitId(supabase, args.rabbanit);
      if (rab.error) return { result: { ok: false, error: rab.error } };
      if (rab.id) query = query.eq("rabbanit_id", rab.id);
    } else if (profile.role === "rabbanit" && rabbaniyaId) {
      query = query.eq("rabbanit_id", rabbaniyaId);
    }
    const { data, error } = await query;
    if (error) return { result: { ok: false, error: dbError(error) } };
    return { result: { ok: true, dates: data ?? [] } };
  }

  if (name === "get_event_finance") {
    let query = supabase.from("event_finance").select("event_id, cost, event_cost, one_time, monthly_amount, order_start").limit(50);
    if (asText(args.event_id)) {
      if (!UUID.test(asText(args.event_id))) return { result: { ok: false, error: "מזהה אירוע אינו תקין" } };
      query = query.eq("event_id", asText(args.event_id));
    }
    const { data, error } = await query;
    if (error) return { result: { ok: false, error: dbError(error) } };
    return { result: { ok: true, finance: data ?? [] } };
  }

  if (name === "list_audit_log") {
    const limit = Math.min(50, Math.max(1, Math.round(asNumber(args.limit, 20))));
    let query = supabase.from("audit_log").select("id, at, action, entity, entity_id, user_id").order("at", { ascending: false }).limit(limit);
    if (asText(args.entity)) query = query.eq("entity", asText(args.entity));
    const { data, error } = await query;
    if (error) return { result: { ok: false, error: dbError(error) } };
    return { result: { ok: true, rows: data ?? [] } };
  }

  if (name === "list_rabbanit_goals") {
    let query = supabase.from("rabbanit_goals").select("rabbanit_id, month, classes_target, orders_target, rabbaniyot(name)").order("month", { ascending: false }).limit(40);
    if (DATE_KEY.test(asText(args.month))) query = query.eq("month", asText(args.month));
    if (asText(args.rabbanit)) {
      const rab = await resolveRabbanitId(supabase, args.rabbanit);
      if (rab.error) return { result: { ok: false, error: rab.error } };
      if (rab.id) query = query.eq("rabbanit_id", rab.id);
    }
    const { data, error } = await query;
    if (error) return { result: { ok: false, error: dbError(error) } };
    return { result: { ok: true, goals: data ?? [] } };
  }

  if (name === "create_lead") {
    const leadName = asText(args.name);
    if (!leadName) return { result: { ok: false, error: "מלאו את השם" } };
    const phone = asText(args.phone);
    if (phone && !validIsraeliPhone(phone)) return { result: { ok: false, error: "מספר הטלפון אינו תקין" } };
    const insert: Json = {
      name: leadName,
      phone: phone || null,
      city: asText(args.city) || null,
      notes: asText(args.notes) || null,
      status: "not_closed",
      treatment_status: "new",
    };
    const treatment = asText(args.treatment_status);
    if ((profile.role === "admin" || profile.role === "call_center") && (TREATMENTS as readonly string[]).includes(treatment)) {
      insert.treatment_status = treatment;
      if (treatment === "class_scheduled") insert.status = "closed";
    }
    if (profile.role === "admin" || profile.role === "call_center") {
      if (asText(args.rabbanit)) {
        const rab = await resolveRabbanitId(supabase, args.rabbanit);
        if (rab.error || !rab.id) return { result: { ok: false, error: rab.error || "הרבנית לא נמצאה" } };
        insert.rabbanit_ref = rab.id;
      }
    }
    const { data, error } = await supabase.from("leads").insert(insert).select(leadSelect(profile.role)).single();
    if (error) return { result: { ok: false, error: dbError(error) } };
    return { result: { ok: true, lead: publicLead(data as unknown as Json, profile.role) }, write: true };
  }

  if (name === "update_lead") {
    const found = await findLead(supabase, profile.role, args.id, args.lookup);
    if (found.error || !found.row) return { result: { ok: false, error: found.error, matches: found.matches } };
    const patch: Json = {};
    if (args.name !== undefined && asText(args.name)) patch.name = asText(args.name);
    if (args.city !== undefined) patch.city = asText(args.city) || null;
    if (args.notes !== undefined) patch.notes = asText(args.notes) || null;
    if (args.phone !== undefined) {
      const phone = asText(args.phone);
      if (phone && !validIsraeliPhone(phone)) return { result: { ok: false, error: "מספר הטלפון אינו תקין" } };
      patch.phone = phone || null;
    }
    if (profile.role === "admin" || profile.role === "call_center") {
      const status = asText(args.status);
      if ((LEAD_STATUSES as readonly string[]).includes(status)) patch.status = status;
      const treatment = asText(args.treatment_status);
      if ((TREATMENTS as readonly string[]).includes(treatment)) {
        patch.treatment_status = treatment;
        if (treatment === "class_scheduled") patch.status = "closed";
      }
      if (args.reminder_at !== undefined) patch.reminder_at = asText(args.reminder_at) || null;
      if (asText(args.rabbanit)) {
        const rab = await resolveRabbanitId(supabase, args.rabbanit);
        if (rab.error || !rab.id) return { result: { ok: false, error: rab.error || "הרבנית לא נמצאה" } };
        patch.rabbanit_ref = rab.id;
      }
    }
    if (!Object.keys(patch).length) return { result: { ok: false, error: "לא נשלחו שדות לעדכון" } };
    const { data, error } = await supabase.from("leads").update(patch).eq("id", String(found.row.id)).select(leadSelect(profile.role));
    if (error) return { result: { ok: false, error: dbError(error) } };
    if (!data?.length) return { result: { ok: false, error: "הליד לא נמצא או שאין הרשאה" } };
    return { result: { ok: true, lead: publicLead(data[0] as unknown as Json, profile.role) }, write: true };
  }

  if (name === "record_home_class") {
    const city = asText(args.city);
    const phone = asText(args.phone);
    const eventAt = asText(args.event_at);
    if (!city || !phone) return { result: { ok: false, error: "מלאו עיר וטלפון" } };
    if (!validIsraeliPhone(phone)) return { result: { ok: false, error: "מספר הטלפון אינו תקין" } };
    if (!eventAt) return { result: { ok: false, error: "מלאו תאריך ושעת האירוע" } };
    const parsed = new Date(eventAt);
    if (isNaN(parsed.getTime())) return { result: { ok: false, error: "תאריך האירוע אינו תקין" } };
    let leadId: string | null = null;
    if (asText(args.lead_id) || asText(args.lead_lookup)) {
      const found = await findLead(supabase, profile.role, args.lead_id, args.lead_lookup);
      if (found.error || !found.row) return { result: { ok: false, error: found.error, matches: found.matches } };
      leadId = String(found.row.id);
    }
    const insert: Json = {
      lead_id: leadId,
      city,
      street: asText(args.street) || null,
      house_number: asText(args.house_number) || null,
      phone,
      event_at: parsed.toISOString(),
      closed_on: DATE_KEY.test(asText(args.closed_on)) ? asText(args.closed_on) : jerusalemToday(),
    };
    if (profile.role === "admin" || profile.role === "call_center") {
      if (asText(args.rabbanit)) {
        const rab = await resolveRabbanitId(supabase, args.rabbanit);
        if (rab.error || !rab.id) return { result: { ok: false, error: rab.error || "הרבנית לא נמצאה" } };
        insert.rabbanit_ref = rab.id;
      }
    }
    const { data, error } = await supabase.from("home_classes").insert(insert).select("id, lead_id, city, phone, event_at, rabbanit_ref").single();
    if (error) return { result: { ok: false, error: dbError(error) } };
    return { result: { ok: true, home_class: data }, write: true };
  }

  if (name === "update_date_availability") {
    const onDate = asText(args.on_date);
    if (!DATE_KEY.test(onDate)) return { result: { ok: false, error: "התאריך צריך להיות בפורמט YYYY-MM-DD" } };
    const rab = await resolveRabbanitId(supabase, args.rabbanit);
    if (rab.error || !rab.id) return { result: { ok: false, error: rab.error || "הרבנית לא נמצאה" } };
    const available = args.available === true || args.available === "true";
    if (available) {
      const { error } = await supabase.from("rabbanit_date_availability").upsert({
        rabbanit_id: rab.id,
        on_date: onDate,
      }, { onConflict: "rabbanit_id,on_date" });
      if (error) return { result: { ok: false, error: dbError(error) } };
    } else {
      const { error } = await supabase.from("rabbanit_date_availability").delete().eq("rabbanit_id", rab.id).eq("on_date", onDate);
      if (error) return { result: { ok: false, error: dbError(error) } };
    }
    return {
      result: { ok: true, rabbanit: rab.name, on_date: onDate, available },
      write: true,
    };
  }

  if (name === "update_event_finance") {
    const eventId = asText(args.event_id);
    if (!UUID.test(eventId)) return { result: { ok: false, error: "מזהה אירוע אינו תקין" } };
    const finance: Json = { event_id: eventId };
    if (args.cost !== undefined) finance.cost = Math.max(0, asNumber(args.cost));
    if (args.event_cost !== undefined) finance.event_cost = Math.max(0, asNumber(args.event_cost));
    if (args.one_time !== undefined) finance.one_time = Math.max(0, asNumber(args.one_time));
    if (args.monthly_amount !== undefined) finance.monthly_amount = Math.max(0, asNumber(args.monthly_amount));
    if (args.order_start !== undefined) finance.order_start = DATE_KEY.test(asText(args.order_start)) ? asText(args.order_start) : null;
    const { data: existing, error: readErr } = await supabase.from("event_finance").select("event_id").eq("event_id", eventId).maybeSingle();
    if (readErr) return { result: { ok: false, error: dbError(readErr) } };
    const write = existing
      ? await supabase.from("event_finance").update(finance).eq("event_id", eventId).select("event_id, cost, event_cost, one_time, monthly_amount, order_start")
      : await supabase.from("event_finance").insert(finance).select("event_id, cost, event_cost, one_time, monthly_amount, order_start");
    if (write.error) return { result: { ok: false, error: dbError(write.error) } };
    return { result: { ok: true, finance: write.data }, write: true };
  }

  if (name === "delete_record") {
    const entity = asText(args.entity);
    if (!["lead", "event", "home_class"].includes(entity)) {
      return { result: { ok: false, error: "אפשר למחוק רק ליד, אירוע או חוג בית" } };
    }
    let id = asText(args.id);
    let label = "";
    if (entity === "lead") {
      const found = await findLead(supabase, profile.role, args.id, args.lookup);
      if (found.error || !found.row) return { result: { ok: false, error: found.error, matches: found.matches } };
      id = String(found.row.id);
      label = `${found.row.name || ""} ${found.row.phone || ""}`.trim();
    } else if (entity === "event") {
      if (!UUID.test(id)) return { result: { ok: false, error: "חסר מזהה אירוע" } };
      const { data, error } = await supabase.from("events").select("id, city, phone, event_at").eq("id", id).maybeSingle();
      if (error) return { result: { ok: false, error: dbError(error) } };
      if (!data) return { result: { ok: false, error: "האירוע לא נמצא או שאין הרשאה" } };
      label = `${data.city || ""} ${data.phone || ""} ${data.event_at || ""}`.trim();
    } else {
      if (!UUID.test(id)) return { result: { ok: false, error: "חסר מזהה חוג בית" } };
      const { data, error } = await supabase.from("home_classes").select("id, city, phone, event_at").eq("id", id).maybeSingle();
      if (error) return { result: { ok: false, error: dbError(error) } };
      if (!data) return { result: { ok: false, error: "הסגירה לא נמצאה או שאין הרשאה" } };
      label = `${data.city || ""} ${data.phone || ""}`.trim();
    }

    if (!opts.confirm) {
      return {
        result: { ok: true, pending: true, entity, id, label },
        pending: {
          title: "לאשר מחיקה?",
          detail: `הפעולה תמחק ${entity === "lead" ? "ליד" : entity === "event" ? "אירוע" : "חוג בית"}: ${label || id}`,
          args: { entity, id, lookup: label },
        },
      };
    }

    const table = entity === "lead" ? "leads" : entity === "event" ? "events" : "home_classes";
    const { data, error } = await supabase.from(table).delete().eq("id", id).select("id");
    if (error) return { result: { ok: false, error: dbError(error) } };
    if (!data?.length) return { result: { ok: false, error: "הרשומה לא נמצאה או שאין הרשאה" } };
    return { result: { ok: true, deleted: { entity, id, label } }, write: true };
  }

  return { result: { ok: false, error: "כלי לא מוכר" } };
}

type ModelTurn = {
  text: string;
  calls: { name: string; args: Json; rawPart: Json }[];
  rawContent: Json | null;
  provider: string;
};

function parseArgs(value: unknown): Json {
  if (!value) return {};
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" ? parsed as Json : {};
    } catch {
      return {};
    }
  }
  if (typeof value === "object") return value as Json;
  return {};
}

async function callGemini(
  model: string,
  apiKey: string,
  system: string,
  contents: Json[],
  tools: ToolDecl[],
): Promise<{ turn?: ModelTurn; status: number; error?: string }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const geminiTools = tools.map((t) => {
    const props = (t.parameters as { properties?: Record<string, unknown> } | undefined)?.properties;
    if (!props || Object.keys(props).length === 0) {
      return { name: t.name, description: t.description };
    }
    return t;
  });
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      signal: AbortSignal.timeout(12000),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents,
        tools: [{ functionDeclarations: geminiTools }],
        generationConfig: { temperature: 0.2 },
      }),
    });
  } catch (err) {
    console.error("callGemini timeout/network error", model, err);
    return { status: 504, error: "timeout" };
  }
  if (!response.ok) {
    const detail = await response.text();
    console.error("callGemini failed", model, response.status, detail.slice(0, 500));
    return { status: response.status, error: detail.slice(0, 400) };
  }
  const payload = await response.json();
  const content = payload?.candidates?.[0]?.content ?? null;
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  const calls: ModelTurn["calls"] = [];
  const texts: string[] = [];
  for (const part of parts) {
    if (part?.functionCall?.name) {
      calls.push({
        name: String(part.functionCall.name),
        args: parseArgs(part.functionCall.args),
        rawPart: part,
      });
    } else if (part?.text && !part.thought) {
      texts.push(String(part.text));
    }
  }
  return {
    status: 200,
    turn: { text: texts.join("\n").trim(), calls, rawContent: content, provider: "gemini" },
  };
}

async function callOpenAiCompat(
  endpoint: string,
  apiKey: string,
  model: string,
  system: string,
  messages: Json[],
  tools: ToolDecl[],
  extraHeaders: Record<string, string> = {},
): Promise<{ turn?: ModelTurn; status: number; error?: string; rawMessage?: Json }> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      ...extraHeaders,
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages: [{ role: "system", content: system }, ...messages],
      tools: tools.map((tool) => ({
        type: "function",
        function: { name: tool.name, description: tool.description, parameters: tool.parameters },
      })),
    }),
  });
  if (!response.ok) {
    const detail = await response.text();
    return { status: response.status, error: detail.slice(0, 400) };
  }
  const payload = await response.json();
  const message = payload?.choices?.[0]?.message ?? {};
  const calls: ModelTurn["calls"] = [];
  for (const call of message.tool_calls ?? []) {
    calls.push({
      name: String(call?.function?.name || ""),
      args: parseArgs(call?.function?.arguments),
      rawPart: call,
    });
  }
  return {
    status: 200,
    rawMessage: message,
    turn: {
      text: asText(message.content),
      calls,
      rawContent: message,
      provider: endpoint.includes("groq") ? "groq" : "openrouter",
    },
  };
}

function historyToGemini(messages: ChatMessage[]): Json[] {
  return messages.map((msg) => ({
    role: msg.role === "assistant" ? "model" : "user",
    parts: [{ text: msg.content }],
  }));
}

function historyToOpenAi(messages: ChatMessage[]): Json[] {
  return messages.map((msg) => ({ role: msg.role, content: msg.content }));
}

async function runAssistant(
  supabase: UserClient,
  profile: Profile,
  rabbaniyaId: string | null,
  messages: ChatMessage[],
): Promise<{
  reply: string;
  actions: ActionBadge[];
  refresh: boolean;
  pending?: { token: string; title: string; detail: string };
  provider?: string;
}> {
  const tools = toolsForRole(profile.role);
  const system = systemPrompt(profile, rabbaniyaId);
  const actions: ActionBadge[] = [];
  let refresh = false;
  const geminiKey = Deno.env.get("GEMINI_API_KEY") ?? "";
  const groqKey = Deno.env.get("GROQ_API_KEY") ?? "";
  const openrouterKey = Deno.env.get("OPENROUTER_API_KEY") ?? "";
  const geminiModel = Deno.env.get("GEMINI_MODEL") || "gemini-3.5-flash-lite";

  let provider: "gemini" | "groq" | "openrouter" | "" = geminiKey ? "gemini" : groqKey ? "groq" : openrouterKey ? "openrouter" : "";
  if (!provider) {
    throw Object.assign(new Error("AI_NOT_CONFIGURED"), { code: "AI_NOT_CONFIGURED" });
  }

  const geminiContents = historyToGemini(messages);
  const openaiMessages = historyToOpenAi(messages);

  const invoke = async (): Promise<ModelTurn> => {
    const tryFallback = async (reasonStatus: number) => {
      if (groqKey) {
        const groq = await callOpenAiCompat(
          "https://api.groq.com/openai/v1/chat/completions",
          groqKey,
          Deno.env.get("GROQ_MODEL") || "llama-3.3-70b-versatile",
          system,
          openaiMessages,
          tools,
        );
        if (groq.turn) {
          provider = "groq";
          return groq.turn;
        }
      }
      if (openrouterKey) {
        const openrouter = await callOpenAiCompat(
          "https://openrouter.ai/api/v1/chat/completions",
          openrouterKey,
          Deno.env.get("OPENROUTER_MODEL") || "openrouter/free",
          system,
          openaiMessages,
          tools,
          { "HTTP-Referer": "https://zohar-leads.local", "X-Title": "Zohar CRM" },
        );
        if (openrouter.turn) {
          provider = "openrouter";
          return openrouter.turn;
        }
      }
      throw new Error(reasonStatus === 429 ? "שירות הבינה המלאכותית עמוס כרגע. נסו שוב בעוד רגע." : "שירות הבינה המלאכותית לא זמין כרגע.");
    };

    if (provider === "gemini") {
      const candidates = Array.from(new Set([
        geminiModel,
        "gemini-3.5-flash-lite",
        "gemini-2.5-flash-lite",
        "gemini-3.8-flash",
      ]));
      let lastStatus = 500;
      for (const candidate of candidates) {
        const gemini = await callGemini(candidate, geminiKey, system, geminiContents, tools);
        if (gemini.turn) return gemini.turn;
        lastStatus = gemini.status;
        if (![404, 429, 500, 502, 503, 504].includes(gemini.status)) break;
      }
      if (groqKey || openrouterKey) return await tryFallback(lastStatus);
      throw new Error(lastStatus === 429 || lastStatus === 503
        ? "שירות הבינה המלאכותית עמוס כרגע. נסו שוב בעוד רגע."
        : "שירות הבינה המלאכותית לא זמין כרגע.");
    }
    return await tryFallback(429);
  };

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const turn = await invoke();
    if (!turn.calls.length) {
      return {
        reply: turn.text || "לא הצלחתי להפיק תשובה. נסו לנסח שוב.",
        actions,
        refresh,
        provider,
      };
    }

    if (turn.rawContent && provider === "gemini") geminiContents.push(turn.rawContent);
    if (turn.rawContent && provider !== "gemini") openaiMessages.push(turn.rawContent);

    const functionResponses: Json[] = [];
    const toolMessages: Json[] = [];

    for (const call of turn.calls) {
      const executed = await executeTool(supabase, profile, rabbaniyaId, call.name, call.args);
      const forbidden = executed.result.forbidden === true;
      actions.push({
        tool: call.name,
        label: TOOL_LABELS[call.name] || call.name,
        status: executed.pending ? "pending" : forbidden ? "forbidden" : executed.result.ok === false ? "error" : "ok",
      });
      if (executed.write) refresh = true;
      if (executed.pending) {
        const token = await makeConfirmToken({
          v: 1,
          uid: profile.id,
          tool: "delete_record",
          args: executed.pending.args,
          exp: Date.now() + CONFIRM_TTL_MS,
          nonce: crypto.randomUUID(),
        });
        return {
          reply: `${executed.pending.detail}. לחצו על «אשר ביצוע» כדי למחוק, או על «ביטול».`,
          actions,
          refresh,
          pending: { token, title: executed.pending.title, detail: executed.pending.detail },
          provider,
        };
      }
      functionResponses.push({
        functionResponse: { name: call.name, response: executed.result },
      });
      const rawCall = call.rawPart as { id?: string };
      toolMessages.push({
        role: "tool",
        tool_call_id: rawCall.id || call.name,
        content: JSON.stringify(executed.result),
      });
    }

    if (provider === "gemini") geminiContents.push({ role: "user", parts: functionResponses });
    else openaiMessages.push(...toolMessages);
  }

  return {
    reply: "ביצעתי כמה פעולות, אבל לא הספקתי לנסח סיכום מלא. בדקו את הנתונים במסך.",
    actions,
    refresh,
    provider,
  };
}

function sanitizeMessages(input: unknown): ChatMessage[] {
  if (!Array.isArray(input)) return [];
  const out: ChatMessage[] = [];
  for (const item of input.slice(-MAX_MESSAGES)) {
    if (!item || typeof item !== "object") continue;
    const role = (item as ChatMessage).role;
    const content = asText((item as ChatMessage).content).slice(0, MAX_TEXT);
    if ((role === "user" || role === "assistant") && content) out.push({ role, content });
  }
  return out;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  if (!SUPABASE_URL || !ANON_KEY) {
    return json({ error: "server_misconfigured", code: "SERVER_MISCONFIGURED" }, 500);
  }

  const authHeader = req.headers.get("Authorization") ?? req.headers.get("authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) return json({ error: "unauthorized" }, 401);

  const supabase = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: userData, error: userErr } = await supabase.auth.getUser(token);
  if (userErr || !userData?.user) return json({ error: "unauthorized" }, 401);

  const { data: profileRow, error: profileErr } = await supabase
    .from("profiles")
    .select("id, username, display_name, role, active")
    .eq("id", userData.user.id)
    .maybeSingle();
  if (profileErr || !profileRow || !isRole(profileRow.role) || profileRow.active === false) {
    return json({ error: "unauthorized" }, 401);
  }
  const profile: Profile = {
    id: profileRow.id,
    username: profileRow.username,
    display_name: profileRow.display_name,
    role: profileRow.role,
    active: profileRow.active !== false,
  };

  let rabbaniyaId: string | null = null;
  if (profile.role === "rabbanit") {
    const { data: link } = await supabase.from("rabbaniyot").select("id").eq("profile_id", profile.id).maybeSingle();
    rabbaniyaId = link?.id ?? null;
  }

  let body: Json;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const confirmToken = asText((body.confirm as Json | undefined)?.token ?? body.confirm_token);
  if (confirmToken) {
    if (!confirmSecret()) {
      return json({
        ok: false,
        code: "AI_NOT_CONFIGURED",
        error: "חסר מפתח בינה מלאכותית בהגדרות השרת.",
      }, 503);
    }
    const pending = await readConfirmToken(confirmToken, profile.id);
    if (!pending) return json({ ok: false, error: "בקשת האישור פגה או אינה תקינה. נסו שוב." }, 400);
    if (!allowedToolNames(profile.role).has(pending.tool)) {
      return json({
        ok: true,
        reply: "אין לך הרשאה לבצע את הפעולה הזו.",
        actions: [{ tool: pending.tool, label: TOOL_LABELS[pending.tool] || pending.tool, status: "forbidden" }],
        refresh: false,
      });
    }
    const executed = await executeTool(supabase, profile, rabbaniyaId, pending.tool, pending.args, { confirm: true });
    const ok = executed.result.ok !== false;
    return json({
      ok,
      reply: ok
        ? `המחיקה בוצעה: ${asText((executed.result.deleted as Json | undefined)?.label) || "הרשומה הוסרה"}.`
        : asText(executed.result.error) || "המחיקה נכשלה.",
      actions: [{
        tool: pending.tool,
        label: TOOL_LABELS[pending.tool] || pending.tool,
        status: ok ? "ok" : "error",
      }],
      refresh: !!executed.write,
    });
  }

  const messages = sanitizeMessages(body.messages);
  if (!messages.length || messages[messages.length - 1].role !== "user") {
    return json({ error: "messages_required" }, 400);
  }

  if (!Deno.env.get("GEMINI_API_KEY") && !Deno.env.get("GROQ_API_KEY") && !Deno.env.get("OPENROUTER_API_KEY")) {
    return json({
      ok: false,
      code: "AI_NOT_CONFIGURED",
      error: "חסר מפתח בינה מלאכותית. יש להגדיר GEMINI_API_KEY בסודות של Supabase.",
      hint_he: "כדי להפעיל את העוזרת יש להוסיף את הסוד GEMINI_API_KEY ב-Supabase. אפשר גם להגדיר GROQ_API_KEY או OPENROUTER_API_KEY כגיבוי חינמי.",
    }, 503);
  }

  try {
    const result = await runAssistant(supabase, profile, rabbaniyaId, messages);
    return json({ ok: true, ...result });
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "AI_NOT_CONFIGURED") {
      return json({
        ok: false,
        code: "AI_NOT_CONFIGURED",
        error: "חסר מפתח בינה מלאכותית. יש להגדיר GEMINI_API_KEY בסודות של Supabase.",
      }, 503);
    }
    console.error("ai-assistant failed", err);
    return json({ ok: false, error: (err as Error).message || "העוזרת נכשלה" }, 500);
  }
});
