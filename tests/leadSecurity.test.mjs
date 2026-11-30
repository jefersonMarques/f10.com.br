import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  isValidLeadName,
  validateLeadFields,
  createRateLimiter,
  readLimitedLeadBody,
  readLeadRequest,
  checkLeadPhoneLimit,
} from "../src/lib/server/leads/lead-security.js";
import { queueLeadWrite } from "../src/lib/server/leads/lead-backup.js";

test("accepts real names and rejects all observed malformed probes", () => {
  for (const name of ["Adil Neto", "João da Silva", "D’Ávila", "O'Connor", "Ana-Maria", "J. Silva", "Maria  Souza", "李明"]) {
    assert.equal(isValidLeadName(name), true, name);
  }
  for (const name of ["'", '"', "\\", "')", "'))", "\x60", "'\"", "1'", "';", "' AND 1=1--", "' OR 1=1--", '" OR ""="', "' UNION SELECT NULL--", "' UNION SELECT NULL,NULL--", "1' ORDER BY 10--", "' || (SELECT '') || '", "'; SELECT 1--", "admin'--", "' OR '1'='1", "x' AND '1'='1", "A", "A.", "Ana\nSilva", "<script>", "A".repeat(121)]) {
    assert.equal(isValidLeadName(name), false, name);
  }
});

test("validates field types and sizes without rejecting ordinary business text", () => {
  const valid = {
    name: "Ana D'Ávila",
    phone: "+55 (41) 99999-1234",
    schoolName: "Escola 123 & Filhos",
    email: "ana@example.com",
    message: "Olá!\nGostaria de saber os preços.",
    description: "Plano A / B",
    source: "/sobre",
  };
  assert.equal(validateLeadFields(valid), null);
  for (const patch of [
    { phone: "phone41" }, { name: {} }, { schoolName: "A".repeat(201) },
    { source: "a\nb" }, { message: "A".repeat(2001) }, { message: "a\u0000b" },
  ]) {
    assert.notEqual(validateLeadFields({ ...valid, ...patch }), null);
  }
});

test("rate limiting isolates keys, bounds memory, and expires entries", () => {
  const consume = createRateLimiter(2, 1000, 2);
  assert.equal(consume("a", 0), 0);
  assert.equal(consume("a", 1), 0);
  assert.equal(consume("a", 2), 1);
  assert.equal(consume("b", 3), 0);
  assert.equal(consume("c", 4), 1);
  assert.equal(consume("a", 1000), 0);
  assert.equal(consume("c", 1003), 1);
  assert.equal(consume("c", 2000), 0);
  assert.equal(consume("a", 2001), 0);
  assert.equal(consume("a", 2002), 0);
  assert.equal(consume("a", 2003), 1);
});

test("body reader rejects invalid JSON and oversize data without relying on content-length", async () => {
  const request = (body, headers) => new Request("https://example.com/api/whatsapp-lead", {
    method: "POST", body, headers,
  });
  assert.deepEqual(await readLimitedLeadBody(request('{"name":"Ana"}')), { ok: true, body: { name: "Ana" } });
  assert.deepEqual(await readLimitedLeadBody(request("[]")), { ok: false, status: 400 });
  assert.deepEqual(await readLimitedLeadBody(request("{")), { ok: false, status: 400 });
  assert.deepEqual(await readLimitedLeadBody(request(JSON.stringify({ name: "á".repeat(9000) }))), { ok: false, status: 413 });
  assert.deepEqual(await readLimitedLeadBody(request("{}", { "content-length": "17000" })), { ok: false, status: 413 });
});

test("guard blocks repeated requests across routes and shares phone quotas", async () => {
  const request = (endpoint, name = "Ana Silva") => new Request("https://example.com" + endpoint, {
    method: "POST",
    body: JSON.stringify({ name, phone: "41999991234" }),
  });
  const address = () => "203.0.113.12";
  const invalid = await readLeadRequest(request("/api/whatsapp-lead", "'"), address);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.response.status, 400);
  for (let index = 0; index < 4; index += 1) {
    const result = await readLeadRequest(request("/api/contact/lead"), address);
    assert.equal(result.ok, true);
  }
  const limited = await readLeadRequest(request("/api/contact-modal"), address);
  assert.equal(limited.ok, false);
  assert.equal(limited.response.status, 429);
  assert.ok(limited.response.headers.get("Retry-After"));
  for (let index = 0; index < 3; index += 1) {
    assert.equal(checkLeadPhoneLimit(request("/api/whatsapp-lead"), address(), "41999991234"), null);
  }
  assert.equal(checkLeadPhoneLimit(request("/api/contact-modal"), "203.0.113.13", "41999991234").status, 429);
});

test("concurrent backup writes preserve existing entries and all new entries", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "lead-security-"));
  try {
    const file = path.join(directory, "leads.json");
    await fs.writeFile(file, JSON.stringify([{ id: 0 }]), { mode: 0o640 });
    await Promise.all(Array.from({ length: 20 }, (_, index) => queueLeadWrite(file, { id: index + 1 })));
    const stored = JSON.parse(await fs.readFile(file, "utf8"));
    assert.deepEqual(stored.map((entry) => entry.id), Array.from({ length: 21 }, (_, index) => index));
    assert.equal((await fs.stat(file)).mode & 0o777, 0o640);
    assert.deepEqual(await fs.readdir(directory), ["leads.json"]);
    await fs.writeFile(file, "{broken");
    await assert.rejects(queueLeadWrite(file, { id: 99 }));
    assert.equal(await fs.readFile(file, "utf8"), "{broken");
    await fs.writeFile(file, "[]");
    await queueLeadWrite(file, { id: 100 });
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), [{ id: 100 }]);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
