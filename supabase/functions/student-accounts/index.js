// No API keys, bearer tokens, roster data or passwords in logs.
const origins = new Set(["https://revernus-dev.github.io", "http://localhost:3000"]);
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function password() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), n => alphabet[n % 32]).join("");
}

export async function handle(req, env, request = fetch) {
  const origin = req.headers.get("origin");
  const headers = {
    "Access-Control-Allow-Origin": origins.has(origin) ? origin : "null",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Cache-Control": "no-store", Vary: "Origin",
  };
  const reply = (status, data = {}) => Response.json(data, { status, headers });
  if (origin && !origins.has(origin)) return reply(403);
  if (req.method === "OPTIONS") return reply(200);
  if (req.method !== "POST") return reply(405);
  const bearer = req.headers.get("authorization");
  if (!bearer?.startsWith("Bearer ")) return reply(401);
  const input = await req.json().catch(() => null);
  const { room, operation, login, nickname } = input ?? {};
  if (typeof room !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(room)
    || !["create", "reset"].includes(operation)
    || typeof login !== "string" || !/^[a-z0-9]{1,16}$/.test(login)
    || (operation === "create" && (typeof nickname !== "string" || !nickname.trim()
      || nickname.trim().length > 32 || /[\r\n\t]/.test(nickname)))) return reply(400);

  const url = env.get("SUPABASE_URL");
  const anon = env.get("SUPABASE_ANON_KEY");
  const service = env.get("SUPABASE_SERVICE_ROLE_KEY");
  async function api(path, method, body, admin = false) {
    const res = await request(url + path, {
      method, redirect: "error",
      headers: {
        apikey: admin ? service : anon,
        Authorization: admin ? "Bearer " + service : bearer,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error("Request failed");
    return res.json();
  }

  try {
    const actor = await api("/auth/v1/user", "GET");
    if (!actor?.id) return reply(401);
    const access = await api("/rest/v1/rpc/school_access", "POST", { target_class: room });
    if (!access?.teacher || !/^[A-F0-9]{10}$/.test(access.code ?? "")) return reply(403);
    const target = action => api("/rest/v1/rpc/school_student_target", "POST", {
      room, student: login, operation: action, actor: actor.id,
      nickname: operation === "create" ? nickname.trim() : null,
    }, true);
    const secret = password();
    const email = access.code.toLowerCase() + "." + login + "@students.schoolnation.invalid";
    if (operation === "create") {
      if (access.roster.some(s => s.login === login)) return reply(409);
      if (access.roster.length >= 60) return reply(422);
      const pending = await target("lookup");
      if (!pending) {
        await api("/auth/v1/admin/users", "POST", {
          email, password: secret, email_confirm: true,
          app_metadata: { school_class: room, school_login: login },
        }, true);
      }
      const enrolled = await target("enroll");
      if (!enrolled) return reply(409);
      if (!pending) return reply(200, { password: secret });
      // A previous request created the Auth user but did not finish enrollment.
    }
    const id = await target("reset");
    if (!id) return reply(404);
    const path = "/auth/v1/admin/users/" + encodeURIComponent(id);
    const user = await api(path, "GET", undefined, true);
    if (user?.id !== id || user.email !== email || user.app_metadata?.school_class !== room
      || user.app_metadata?.school_login !== login) return reply(403);
    await api(path, "PUT", { password: secret }, true);
    return reply(200, { password: secret });
  } catch {
    return reply(502);
  }
}

if (typeof Deno !== "undefined") Deno.serve(req => handle(req, Deno.env));
