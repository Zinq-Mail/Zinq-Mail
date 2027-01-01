import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { NextRequest } from "next/server";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zinq-mcp-test-"));
process.env.ZINQ_DATA_DIR = tmpDir;
process.env.ZINQ_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.ZINQ_BLOB_DIR = path.join(tmpDir, "blobs");
process.env.ZINQ_JWT_SECRET = "test-jwt-secret-mcp-server-0123456789";

function makeReq(body: unknown, token?: string) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return {
    headers,
    url: "https://app.zinqmail.com/api/mcp",
    nextUrl: new URL("https://app.zinqmail.com/api/mcp"),
    json: async () => body,
  } as unknown as NextRequest;
}

async function seedAccount(scope = "mail:read mail:send contacts:read calendar:write") {
  const { getDb } = await import("../src/lib/db");
  const {
    registerOAuthClient,
    createAuthorizationCode,
    exchangeAuthorizationCode,
  } = await import("../src/lib/oauth/mcp-oauth");
  const { saveUserPreferences } = await import("../src/lib/settings/preferences");

  const db = getDb();
  const suffix = crypto.randomBytes(4).toString("hex");
  const orgId = `org-mcp-${suffix}`;
  const domainId = `dom-mcp-${suffix}`;
  const domainName = `mcp-${suffix}.test`;
  const userId = `usr-mcp-${suffix}`;
  const email = `partners-${suffix}@${domainName}`;
  const peerId = `usr-peer-${suffix}`;
  const peerEmail = `peer-${suffix}@${domainName}`;

  db.prepare(
    "INSERT INTO organisations (id, name, slug, plan_id, status) VALUES (?, 'MCP Test Org', ?, 'business', 'active')"
  ).run(orgId, `mcp-${suffix}`);
  db.prepare(
    "INSERT INTO domains (id, org_id, name, dkim_public_key, dkim_private_key) VALUES (?, ?, ?, 'pub', 'priv')"
  ).run(domainId, orgId, domainName);
  db.prepare(
    `INSERT INTO users (id, org_id, domain_id, email, name, password_hash, role, status)
     VALUES (?, ?, ?, ?, 'Zinq Mail Team', 'hash', 'owner', 'active')`
  ).run(userId, orgId, domainId, email);
  db.prepare(
    `INSERT INTO users (id, org_id, domain_id, email, name, password_hash, role, status)
     VALUES (?, ?, ?, ?, 'Peer', 'hash', 'member', 'active')`
  ).run(peerId, orgId, domainId, peerEmail);

  saveUserPreferences(db, userId, {
    signatures: [
      {
        id: "sig-html",
        name: "Partners",
        content: "Zinq Mail Team\npartners@mcp.test\n|\nzinqmail.com",
        design: {
          style: "html",
          fullName: "",
          role: "",
          company: "",
          phone: "",
          website: "",
          accent: "#B4481C",
          html: "<p><strong>Zinq Mail Team</strong><br>partners@mcp.test | zinqmail.com</p>",
        },
      },
    ],
    defaultNewSignatureId: "sig-html",
  });

  const client = registerOAuthClient({
    clientName: "Test Client",
    redirectUris: ["http://127.0.0.1:43210/callback"],
  });
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const challenge = crypto.createHash("sha256").update(verifier, "utf8").digest("base64url");
  const code = createAuthorizationCode({
    clientId: client.client_id,
    userId,
    orgId,
    redirectUri: "http://127.0.0.1:43210/callback",
    scope,
    codeChallenge: challenge,
    codeChallengeMethod: "S256",
  });
  const exchanged = exchangeAuthorizationCode({
    code,
    clientId: client.client_id,
    redirectUri: "http://127.0.0.1:43210/callback",
    codeVerifier: verifier,
  });
  assert.equal(exchanged.ok, true);
  if (!exchanged.ok) throw new Error("token exchange failed");

  return { db, orgId, userId, email, peerEmail, token: exchanged.data.access_token };
}

test("MCP POST: rejects unauthorized requests and invalid JSON-RPC", async () => {
  const { POST } = await import("../src/app/api/mcp/route");
  const unauth = await POST(makeReq({ jsonrpc: "2.0", id: 1, method: "ping" }));
  assert.equal(unauth.status, 401);

  const { token } = await seedAccount();
  const bad = await POST(makeReq({ nope: true }, token));
  assert.equal(bad.status, 400);

  const notif = await POST(makeReq({ jsonrpc: "2.0", method: "notifications/initialized" }, token));
  assert.equal(notif.status, 202);
});

test("MCP POST: initialize and tools/list return send_email with includeSignature default true", async () => {
  const { POST } = await import("../src/app/api/mcp/route");
  const { token } = await seedAccount();

  const init = await POST(
    makeReq({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, token)
  );
  const initJson = await init.json();
  assert.equal(initJson.result.protocolVersion, "2025-06-18");

  const list = await POST(makeReq({ jsonrpc: "2.0", id: 2, method: "tools/list" }, token));
  const listJson = await list.json();
  const sendTool = listJson.result.tools.find((t: { name: string }) => t.name === "send_email");
  assert.ok(sendTool);
  assert.equal(sendTool.inputSchema.properties.includeSignature.default, true);
});

test("MCP send_email: appends signature when includeSignature is omitted, skips when false, and saves to Sent", async () => {
  const { POST } = await import("../src/app/api/mcp/route");
  const { db, userId, peerEmail, token } = await seedAccount();

  // 1) Omitted includeSignature -> defaults to true
  const res1 = await POST(
    makeReq(
      {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "send_email",
          arguments: { to: [peerEmail], subject: "Default sig", textBody: "Hello.\n\nThank you." },
        },
      },
      token
    )
  );
  const j1 = await res1.json();
  const sent1 = JSON.parse(j1.result.content[0].text);
  const row1 = db
    .prepare("SELECT text_body, html_body FROM messages WHERE id = ? AND user_id = ?")
    .get(sent1.messageId, userId) as { text_body: string; html_body: string };
  assert.ok(row1.text_body.includes("--\nZinq Mail Team\npartners@mcp.test | zinqmail.com"), row1.text_body);
  assert.ok(row1.html_body.includes("<strong>Zinq Mail Team</strong>"), row1.html_body);

  // read_message returns the signature in the Sent copy
  const read1 = await POST(
    makeReq(
      {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "read_message", arguments: { id: sent1.messageId } },
      },
      token
    )
  );
  const readJson = JSON.parse((await read1.json()).result.content[0].text);
  assert.ok(readJson.text_body.includes("Zinq Mail Team"));

  // 2) includeSignature: false -> no signature
  const res2 = await POST(
    makeReq(
      {
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: {
          name: "send_email",
          arguments: {
            to: [peerEmail],
            subject: "No sig",
            textBody: "Plain only.",
            includeSignature: false,
          },
        },
      },
      token
    )
  );
  const sent2 = JSON.parse((await res2.json()).result.content[0].text);
  const row2 = db
    .prepare("SELECT text_body FROM messages WHERE id = ? AND user_id = ?")
    .get(sent2.messageId, userId) as { text_body: string };
  assert.equal(row2.text_body, "Plain only.");

  // 3) Invalid recipient rejected before send
  const res3 = await POST(
    makeReq(
      {
        jsonrpc: "2.0",
        id: 13,
        method: "tools/call",
        params: {
          name: "send_email",
          arguments: { to: ["not-an-email"], subject: "Bad", textBody: "Hi" },
        },
      },
      token
    )
  );
  const j3 = await res3.json();
  assert.equal(j3.result.isError, true);
  assert.match(j3.result.content[0].text, /Invalid recipient/);
});

test("MCP list_messages rejects invalid folders and enforces scopes", async () => {
  const { POST } = await import("../src/app/api/mcp/route");
  const { token: readOnlyToken } = await seedAccount("mail:read");

  const badFolder = await POST(
    makeReq(
      {
        jsonrpc: "2.0",
        id: 20,
        method: "tools/call",
        params: { name: "list_messages", arguments: { folder: "junk" } },
      },
      readOnlyToken
    )
  );
  const badFolderJson = await badFolder.json();
  assert.equal(badFolderJson.result.isError, true);
  assert.match(badFolderJson.result.content[0].text, /Invalid folder/);

  const noSendScope = await POST(
    makeReq(
      {
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: {
          name: "send_email",
          arguments: { to: ["a@b.test"], subject: "Hi", textBody: "No scope" },
        },
      },
      readOnlyToken
    )
  );
  const noSendJson = await noSendScope.json();
  assert.equal(noSendJson.error.code, -32003);
});

test("MCP OAuth rejects vbscript redirect URIs and non-S256 PKCE downgrade", async () => {
  const {
    isValidRedirectUri,
    registerOAuthClient,
    createAuthorizationCode,
    exchangeAuthorizationCode,
  } = await import("../src/lib/oauth/mcp-oauth");

  assert.equal(isValidRedirectUri("vbscript:msgbox(1)"), false);
  assert.equal(isValidRedirectUri("javascript:alert(1)"), false);
  assert.equal(isValidRedirectUri("https://claude.ai/callback"), true);

  const { userId, orgId } = await seedAccount();
  const client = registerOAuthClient({
    clientName: "Plain PKCE",
    redirectUris: ["https://client.test/cb"],
  });
  const code = createAuthorizationCode({
    clientId: client.client_id,
    userId,
    orgId,
    redirectUri: "https://client.test/cb",
    scope: "mail:read",
    codeChallenge: "plain-challenge",
    codeChallengeMethod: "plain",
  });
  const out = exchangeAuthorizationCode({
    code,
    clientId: client.client_id,
    redirectUri: "https://client.test/cb",
    codeVerifier: "plain-challenge",
  });
  assert.equal(out.ok, false);
  if (!out.ok) assert.match(out.description, /S256/);
});

test("MCP send_email blocks sending when the organisation is suspended", async () => {
  const { POST } = await import("../src/app/api/mcp/route");
  const { db, orgId, peerEmail, token } = await seedAccount();
  const prev = process.env.ZINQ_EDITION;
  process.env.ZINQ_EDITION = "cloud";
  try {
    db.prepare("UPDATE organisations SET status = 'suspended' WHERE id = ?").run(orgId);
    const res = await POST(
      makeReq(
        {
          jsonrpc: "2.0",
          id: 30,
          method: "tools/call",
          params: {
            name: "send_email",
            arguments: { to: [peerEmail], subject: "Blocked", textBody: "Should not send" },
          },
        },
        token
      )
    );
    const j = await res.json();
    assert.equal(j.result.isError, true);
  } finally {
    if (prev === undefined) delete process.env.ZINQ_EDITION;
    else process.env.ZINQ_EDITION = prev;
  }
});

test("MCP scheduling: schedule_email, send_email(sendAt), list_scheduled_emails, cancel_scheduled_email", async () => {
  const { POST } = await import("../src/app/api/mcp/route");
  const { db, userId, peerEmail, token } = await seedAccount();
  const other = await seedAccount();
  const future1 = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const future2 = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const past = new Date(Date.now() - 60 * 1000).toISOString();

  // Invalid / missing / past sendAt rejected
  for (const [tool, args] of [
    ["schedule_email", { to: [peerEmail], subject: "Missing", textBody: "Hi" }],
    ["schedule_email", { to: [peerEmail], subject: "Bad", textBody: "Hi", sendAt: "not-a-date" }],
    ["schedule_email", { to: [peerEmail], subject: "Past", textBody: "Hi", sendAt: past }],
    ["send_email", { to: [peerEmail], subject: "Past", textBody: "Hi", sendAt: past }],
  ] as const) {
    const r = await POST(
      makeReq({ jsonrpc: "2.0", id: 40, method: "tools/call", params: { name: tool, arguments: args } }, token)
    );
    const j = await r.json();
    assert.equal(j.result.isError, true, `${tool} should reject invalid sendAt`);
  }

  // schedule_email saves with signature applied
  const s1Res = await POST(
    makeReq(
      {
        jsonrpc: "2.0",
        id: 41,
        method: "tools/call",
        params: {
          name: "schedule_email",
          arguments: { to: [peerEmail], subject: "Later 1", textBody: "See you tomorrow.", sendAt: future1 },
        },
      },
      token
    )
  );
  const s1 = JSON.parse((await s1Res.json()).result.content[0].text);
  assert.equal(s1.scheduled, true);
  assert.ok(s1.id);
  const row1 = db
    .prepare("SELECT text_body, html_body, status FROM scheduled_messages WHERE id = ? AND user_id = ?")
    .get(s1.id, userId) as { text_body: string; html_body: string; status: string };
  assert.equal(row1.status, "pending");
  assert.ok(row1.text_body.includes("--\nZinq Mail Team\npartners@mcp.test | zinqmail.com"));
  assert.ok(row1.html_body.includes("<strong>Zinq Mail Team</strong>"));

  // send_email with sendAt also schedules instead of sending immediately
  const s2Res = await POST(
    makeReq(
      {
        jsonrpc: "2.0",
        id: 42,
        method: "tools/call",
        params: {
          name: "send_email",
          arguments: {
            to: [peerEmail],
            subject: "Later 2",
            textBody: "No sig scheduled.",
            sendAt: future2,
            includeSignature: false,
          },
        },
      },
      token
    )
  );
  const s2 = JSON.parse((await s2Res.json()).result.content[0].text);
  assert.equal(s2.scheduled, true);
  const row2 = db
    .prepare("SELECT text_body FROM scheduled_messages WHERE id = ?")
    .get(s2.id) as { text_body: string };
  assert.equal(row2.text_body, "No sig scheduled.");

  // list_scheduled_emails returns only this user's scheduled emails, soonest first
  const listRes = await POST(
    makeReq({ jsonrpc: "2.0", id: 43, method: "tools/call", params: { name: "list_scheduled_emails", arguments: {} } }, token)
  );
  const listed = JSON.parse((await listRes.json()).result.content[0].text) as Array<{ id: string; subject: string }>;
  assert.deepEqual(listed.map((r) => r.id), [s1.id, s2.id]);

  // Another user cannot see or cancel this user's scheduled email
  const otherList = JSON.parse(
    (
      await (
        await POST(
          makeReq({ jsonrpc: "2.0", id: 44, method: "tools/call", params: { name: "list_scheduled_emails", arguments: {} } }, other.token)
        )
      ).json()
    ).result.content[0].text
  ) as Array<{ id: string }>;
  assert.equal(otherList.length, 0);

  const otherCancel = await POST(
    makeReq(
      { jsonrpc: "2.0", id: 45, method: "tools/call", params: { name: "cancel_scheduled_email", arguments: { id: s1.id } } },
      other.token
    )
  );
  assert.equal((await otherCancel.json()).result.isError, true);

  // Owner cancels s1, and double-cancel fails
  const cancelRes = await POST(
    makeReq(
      { jsonrpc: "2.0", id: 46, method: "tools/call", params: { name: "cancel_scheduled_email", arguments: { id: s1.id } } },
      token
    )
  );
  assert.equal(JSON.parse((await cancelRes.json()).result.content[0].text).cancelled, true);

  const cancelAgain = await POST(
    makeReq(
      { jsonrpc: "2.0", id: 47, method: "tools/call", params: { name: "cancel_scheduled_email", arguments: { id: s1.id } } },
      token
    )
  );
  assert.equal((await cancelAgain.json()).result.isError, true);

  // Remaining list has only s2
  const afterList = JSON.parse(
    (
      await (
        await POST(
          makeReq({ jsonrpc: "2.0", id: 48, method: "tools/call", params: { name: "list_scheduled_emails", arguments: {} } }, token)
        )
      ).json()
    ).result.content[0].text
  ) as Array<{ id: string }>;
  assert.deepEqual(afterList.map((r) => r.id), [s2.id]);
});

test("MCP scheduling enforces mail:read and mail:send scopes", async () => {
  const { POST } = await import("../src/app/api/mcp/route");
  const { token: readOnly } = await seedAccount("mail:read");
  const { token: sendOnly } = await seedAccount("mail:send");
  const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();

  const r1 = await POST(
    makeReq(
      { jsonrpc: "2.0", id: 50, method: "tools/call", params: { name: "schedule_email", arguments: { to: ["a@b.test"], subject: "x", textBody: "y", sendAt: future } } },
      readOnly
    )
  );
  assert.equal((await r1.json()).error.code, -32003);

  const r2 = await POST(
    makeReq(
      { jsonrpc: "2.0", id: 51, method: "tools/call", params: { name: "cancel_scheduled_email", arguments: { id: "abc" } } },
      readOnly
    )
  );
  assert.equal((await r2.json()).error.code, -32003);

  const r3 = await POST(
    makeReq({ jsonrpc: "2.0", id: 52, method: "tools/call", params: { name: "list_scheduled_emails", arguments: {} } }, sendOnly)
  );
  assert.equal((await r3.json()).error.code, -32003);
});
