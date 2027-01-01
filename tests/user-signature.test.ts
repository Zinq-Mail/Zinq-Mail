import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_COMPANY_SIGNATURE,
  saveCompanySignatureSettings,
} from "../src/lib/mail/company-signature";
import {
  bodyHasSignature,
  resolvePersonalSignature,
  withUserSignature,
} from "../src/lib/mail/user-signature";
import { saveUserPreferences } from "../src/lib/settings/preferences";

function createTestDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE organisations (
      id TEXT PRIMARY KEY,
      name TEXT,
      plan_id TEXT,
      billing_status TEXT DEFAULT 'active',
      trial_ends_at TEXT
    );
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      org_id TEXT,
      email TEXT,
      name TEXT,
      status TEXT DEFAULT 'active',
      signature TEXT DEFAULT ''
    );
    CREATE TABLE aliases (
      id TEXT PRIMARY KEY,
      address TEXT,
      type TEXT
    );
    CREATE TABLE user_preferences (
      user_id TEXT PRIMARY KEY,
      preferences_json TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO organisations (id, name, plan_id) VALUES ('org-1', 'Zinq Co', 'business');
    INSERT INTO users (id, org_id, email, name, signature) VALUES
      ('u1', 'org-1', 'partners@zinqmail.com', 'Zinq Mail Team', ''),
      ('u2', 'org-1', 'legacy@zinqmail.com', 'Legacy User', 'Legacy Name\nLegacy Role');
  `);
  return db;
}

const u1 = { id: "u1", name: "Zinq Mail Team", org_id: "org-1" };
const u2 = { id: "u2", name: "Legacy User", org_id: "org-1" };

test("no signature saved leaves text and HTML unchanged", () => {
  const db = createTestDb();
  const out = withUserSignature(db, u1, {
    fromEmail: "partners@zinqmail.com",
    textBody: "Thank you.",
    htmlBody: "<p>Thank you.</p>",
    isReply: false,
  });
  assert.equal(out.changed, false);
  assert.equal(out.textBody, "Thank you.");
  assert.equal(out.htmlBody, "<p>Thank you.</p>");
});

test("personal plain-text signature is appended to both text and HTML", () => {
  const db = createTestDb();
  saveUserPreferences(db, "u1", {
    signatures: [
      {
        id: "sig-1",
        name: "Default",
        content: "Zinq Mail Team\npartners@zinqmail.com",
      },
    ],
    defaultNewSignatureId: "sig-1",
  });

  const out = withUserSignature(db, u1, {
    fromEmail: "partners@zinqmail.com",
    textBody: "Hello!\n\nThank you.",
    htmlBody: "<p>Hello!<br/><br/>Thank you.</p>",
    isReply: false,
  });
  assert.equal(out.changed, true);
  assert.equal(out.textBody, "Hello!\n\nThank you.\n\n--\nZinq Mail Team\npartners@zinqmail.com");
  assert.ok(out.htmlBody.includes("Zinq Mail Team<br/>partners@zinqmail.com"));
  assert.ok(out.htmlBody.startsWith("<p>Hello!<br/><br/>Thank you.</p>"));
});

test("custom HTML signature sends HTML part and derived plain-text part", () => {
  const db = createTestDb();
  saveUserPreferences(db, "u1", {
    signatures: [
      {
        id: "sig-html",
        name: "Partners HTML",
        content: "",
        design: {
          style: "html",
          fullName: "",
          role: "",
          company: "",
          phone: "",
          website: "",
          accent: "#B4481C",
          html: '<p><strong>Zinq Mail Team</strong><br/><a href="https://zinqmail.com">zinqmail.com</a></p>',
        },
      },
    ],
    defaultNewSignatureId: "sig-html",
  });

  const out = withUserSignature(db, u1, {
    fromEmail: "partners@zinqmail.com",
    textBody: "Thank you.",
    htmlBody: "<p>Thank you.</p>",
    isReply: false,
  });
  assert.equal(out.changed, true);
  assert.equal(out.textBody, "Thank you.\n\n--\nZinq Mail Team\nzinqmail.com");
  assert.ok(out.htmlBody.includes("<strong>Zinq Mail Team</strong>"));
  assert.ok(out.htmlBody.includes('href="https://zinqmail.com"'));
});

test("designed signature sends structured HTML table and plain text", () => {
  const db = createTestDb();
  saveUserPreferences(db, "u1", {
    signatures: [
      {
        id: "sig-mod",
        name: "Modern",
        content: "Zinq Mail Team\nPartnerships, Zinq Mail\nzinqmail.com",
        design: {
          style: "modern",
          fullName: "Zinq Mail Team",
          role: "Partnerships",
          company: "Zinq Mail",
          phone: "",
          website: "zinqmail.com",
          accent: "#B4481C",
        },
      },
    ],
    defaultNewSignatureId: "sig-mod",
  });

  const out = withUserSignature(db, u1, {
    fromEmail: "partners@zinqmail.com",
    textBody: "Thank you.",
    htmlBody: "<html><body><p>Thank you.</p></body></html>",
    isReply: false,
  });
  assert.equal(out.changed, true);
  assert.equal(
    out.textBody,
    "Thank you.\n\n--\nZinq Mail Team\nPartnerships, Zinq Mail\nzinqmail.com"
  );
  assert.match(out.htmlBody, /<p>Thank you\.<\/p><table[\s\S]*Zinq Mail Team[\s\S]*<\/table><\/body>/);
});

test("signature already present in body is not duplicated", () => {
  const db = createTestDb();
  const sigText = "Zinq Mail Team\npartners@zinqmail.com";
  saveUserPreferences(db, "u1", {
    signatures: [{ id: "sig-1", name: "Default", content: sigText }],
    defaultNewSignatureId: "sig-1",
  });

  // With `--` separator
  const withDash = withUserSignature(db, u1, {
    fromEmail: "partners@zinqmail.com",
    textBody: `Thank you.\n\n--\n${sigText}`,
    htmlBody: "<p>Thank you.</p>",
    isReply: false,
  });
  assert.equal(withDash.changed, false);

  // Without `--` separator (manually typed into textBody)
  const withoutDash = withUserSignature(db, u1, {
    fromEmail: "partners@zinqmail.com",
    textBody: `Thank you.\n\n${sigText}`,
    htmlBody: "<p>Thank you.</p>",
    isReply: false,
  });
  assert.equal(withoutDash.changed, false);

  assert.equal(bodyHasSignature("Thanks for the note", "Thanks"), false);
  assert.equal(bodyHasSignature("Hello\n\nThanks", "Thanks"), true);
});

test("respects defaultNewSignatureId empty and signatureOnReply", () => {
  const db = createTestDb();
  saveUserPreferences(db, "u1", {
    signatures: [{ id: "sig-1", name: "Default", content: "Zinq Mail Team" }],
    defaultNewSignatureId: "",
    defaultReplySignatureId: "sig-1",
    signatureOnReply: false,
  });

  assert.equal(resolvePersonalSignature(db, "u1", "partners@zinqmail.com", false), null);
  assert.equal(resolvePersonalSignature(db, "u1", "partners@zinqmail.com", true), null);

  saveUserPreferences(db, "u1", { signatureOnReply: true });
  assert.equal(
    resolvePersonalSignature(db, "u1", "partners@zinqmail.com", true)?.text,
    "Zinq Mail Team"
  );
});

test("falls back to legacy users.signature when no structured signatures exist", () => {
  const db = createTestDb();
  const out = withUserSignature(db, u2, {
    fromEmail: "legacy@zinqmail.com",
    textBody: "Hi there.",
    htmlBody: "<p>Hi there.</p>",
    isReply: false,
  });
  assert.equal(out.changed, true);
  assert.equal(out.textBody, "Hi there.\n\n--\nLegacy Name\nLegacy Role");
});

test("company signature takes precedence over personal signature when enabled", () => {
  const before = process.env.ZINQ_EDITION;
  process.env.ZINQ_EDITION = "cloud";
  try {
    const db = createTestDb();
    saveUserPreferences(db, "u1", {
      signatures: [{ id: "sig-1", name: "Personal", content: "My Personal Sig" }],
      defaultNewSignatureId: "sig-1",
    });
    saveCompanySignatureSettings(db, "org-1", {
      ...DEFAULT_COMPANY_SIGNATURE,
      enabled: true,
      company: "Zinq Co",
    });

    const out = withUserSignature(db, u1, {
      fromEmail: "partners@zinqmail.com",
      textBody: "Hello.",
      htmlBody: "<p>Hello.</p>",
      isReply: false,
    });
    assert.equal(out.changed, true);
    assert.ok(out.textBody.includes("Zinq Co"));
    assert.ok(!out.textBody.includes("My Personal Sig"));
  } finally {
    if (before === undefined) delete process.env.ZINQ_EDITION;
    else process.env.ZINQ_EDITION = before;
  }
});
