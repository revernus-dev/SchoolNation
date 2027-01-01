import { test } from "node:test";
import assert from "node:assert/strict";
import { handle } from "../supabase/functions/student-accounts/index.js";

const room = "10000000-0000-0000-0000-000000000001";
const code = "1000000000";
const student = { id: "member", email: code+".01@students.schoolnation.invalid",
  app_metadata: { school_class: room, school_login: "01" } };
async function run(input, { access = { teacher: true, code, roster: [] }, user = student, pending = null, origin = "https://revernus-dev.github.io" } = {}) {
  const calls = [];
  const response = await handle(new Request("https://example.org", {
    method: "POST", body: JSON.stringify({ room, login: "01", nickname: "달", operation: "create", ...input }),
    headers: { Authorization: "Bearer teacher", Origin: origin },
  }), { get: k => k }, async (url, options) => {
    const path = url.split("SUPABASE_URL")[1];
    const body = options.body && JSON.parse(options.body);
    calls.push([path,options.method,body]);
    if (path === "/auth/v1/user" || path === "/rest/v1/rpc/school_access") {
      assert.equal(options.headers.Authorization, "Bearer teacher");
      return Response.json(path.endsWith("user") ? { id: "teacher" } : access);
    }
    assert.equal(options.headers.Authorization, "Bearer SUPABASE_SERVICE_ROLE_KEY");
    if (path === "/rest/v1/rpc/school_student_target") {
      assert.equal(body.actor, "teacher");
      return Response.json(body.operation === "lookup" ? pending : "member");
    }
    return Response.json(user);
  });
  assert.equal(response.headers.get("cache-control"), "no-store");
  return { calls, status: response.status, data: await response.json() };
}
test("only the class teacher can issue accounts", async () => {
  for (const access of [{ teacher: false }, { teacher: true }]) {
    const result = await run({}, { access });
    assert.equal(result.status, 403);
    assert.equal(result.calls.length, 2);
  }
  assert.equal((await run({}, { origin: "https://bad.invalid" })).calls.length, 0);
  assert.equal((await run({ login: "0@" })).calls.length, 0);
});
test("provision uses synthetic email and never mails a student", async () => {
  const { calls, status, data } = await run({ actor: "ignored" });
  assert.equal(status, 200);
  const body = calls[3][2];
  assert.equal(body.email, student.email);
  assert.equal(body.email_confirm, true);
  assert.deepEqual(body.app_metadata, student.app_metadata);
  assert.equal(body.password, data.password);
  assert.match(data.password, /^[A-Z2-9]{12}$/);
  assert.equal(calls[4][2].operation, "enroll");
});
test("do not reset duplicates or touch unrelated accounts", async () => {
  const duplicate = await run({}, { access: { teacher: true, code, roster: [{ login: "01" }] } });
  assert.equal(duplicate.status, 409);
  for (const user of [{ ...student, email: "other@example.org" }, { ...student, app_metadata: {} }]) {
    const r = await run({ operation: "reset" }, { user });
    assert.equal(r.status, 403);
    assert.ok(!r.calls.some(c => c[1] === "PUT"));
  }
});
test("reset resolves the target server-side, including interrupted signup", async () => {
  for (const operation of ["create","reset"]) {
    const r = await run({ operation, id: "other" }, { pending: "member" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.calls.at(-1), ["/auth/v1/admin/users/member", "PUT", r.data]);
  }
});
