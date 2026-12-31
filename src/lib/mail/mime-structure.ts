/**
 * Describes how a raw message is built (IMAP BODY / BODYSTRUCTURE) and returns
 * single parts of it (BODY[1.2], BODY[2.MIME], ...). Mail apps such as Outlook
 * read the structure first, then ask for just the part they want to show, so
 * both answers must come from the same bytes.
 */
import addressparser from "nodemailer/lib/addressparser";

const MAX_DEPTH = 20;
const MAX_PARTS = 1000;

interface HeaderField {
  name: string;
  value: string;
}

interface ParsedValue {
  value: string;
  params: Array<[string, string]>;
}

export interface MimeEntity {
  /** Offsets into the raw message. The header block includes its closing blank line. */
  start: number;
  bodyStart: number;
  end: number;
  fields: HeaderField[];
  type: string;
  subtype: string;
  params: Array<[string, string]>;
  /** Parts of a multipart. */
  children: MimeEntity[];
  /** The email inside a message/rfc822 part. */
  message: MimeEntity | null;
}

/** Offsets where the header block ends (blank line included) and the body starts. */
export function findBodyStart(raw: Buffer, start = 0, end = raw.length): number {
  let lineStart = start;
  while (lineStart < end) {
    const lf = raw.indexOf(10, lineStart);
    if (lf === -1 || lf >= end) return end;
    if (lf === lineStart || (lf === lineStart + 1 && raw[lineStart] === 13)) return lf + 1;
    lineStart = lf + 1;
  }
  return end;
}

function parseFields(raw: Buffer, start: number, end: number): HeaderField[] {
  const text = raw.toString("utf8", start, end).replace(/\r?\n(?=[ \t])/g, "");
  const fields: HeaderField[] = [];
  for (const line of text.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0) fields.push({ name: line.slice(0, colon).trim().toLowerCase(), value: line.slice(colon + 1).trim() });
  }
  return fields;
}

function field(entity: MimeEntity, name: string): string {
  return entity.fields.find((f) => f.name === name)?.value || "";
}

/** Splits `value; name=x; other="y"`. */
function parseValue(input: string): ParsedValue {
  const semi = input.indexOf(";");
  const value = (semi === -1 ? input : input.slice(0, semi)).trim();
  const params: Array<[string, string]> = [];
  if (semi !== -1) {
    const re = /;\s*([^\s=;"]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))/g;
    for (const m of input.slice(semi).matchAll(re)) {
      params.push([m[1], m[2] !== undefined ? m[2].replace(/\\(.)/g, "$1") : m[3].trim()]);
    }
  }
  return { value, params };
}

function param(params: Array<[string, string]>, name: string): string {
  return params.find(([key]) => key.toLowerCase() === name)?.[1] || "";
}

/** Content ranges between boundary lines, without the line break before each boundary. */
function splitParts(raw: Buffer, start: number, end: number, boundary: string): Array<[number, number]> {
  const marker = Buffer.from(`--${boundary}`, "utf8");
  const ranges: Array<[number, number]> = [];
  let partStart = -1;
  let from = start;
  while (from < end) {
    const at = raw.indexOf(marker, from);
    if (at === -1 || at + marker.length > end) break;
    from = at + marker.length;
    if (at !== start && raw[at - 1] !== 10) continue;

    let after = at + marker.length;
    const closing = raw[after] === 45 && raw[after + 1] === 45;
    if (closing) after += 2;
    while (after < end && (raw[after] === 32 || raw[after] === 9)) after += 1;
    if (after < end && raw[after] === 13) after += 1;
    if (after < end && raw[after] !== 10) continue; // a longer boundary that starts the same

    if (partStart !== -1) {
      let partEnd = at;
      if (partEnd > partStart && raw[partEnd - 1] === 10) partEnd -= 1;
      if (partEnd > partStart && raw[partEnd - 1] === 13) partEnd -= 1;
      ranges.push([partStart, partEnd]);
    }
    if (closing) return ranges;
    partStart = Math.min(after + 1, end);
    from = partStart;
  }
  if (partStart !== -1) ranges.push([partStart, end]); // cut-off message without a closing boundary
  return ranges;
}

export function parseMimeStructure(raw: Buffer): MimeEntity {
  return parseEntity(raw, 0, raw.length, 0, "text/plain", { parts: 0 });
}

function parseEntity(
  raw: Buffer,
  start: number,
  end: number,
  depth: number,
  defaultType: string,
  count: { parts: number }
): MimeEntity {
  count.parts += 1;
  const bodyStart = findBodyStart(raw, start, end);
  const entity: MimeEntity = {
    start,
    bodyStart,
    end,
    fields: parseFields(raw, start, bodyStart),
    type: "",
    subtype: "",
    params: [],
    children: [],
    message: null,
  };

  const parsed = parseValue(field(entity, "content-type"));
  const named = /^([^\s/]+)\/([^\s/]+)$/.exec(parsed.value);
  const [type, subtype] = named ? [named[1], named[2]] : defaultType.split("/");
  entity.type = type.toLowerCase();
  entity.subtype = subtype.toLowerCase();
  entity.params = parsed.params;

  const canGoDeeper = depth < MAX_DEPTH && count.parts < MAX_PARTS;
  if (entity.type === "multipart") {
    const boundary = param(entity.params, "boundary");
    const ranges = boundary && canGoDeeper ? splitParts(raw, bodyStart, end, boundary) : [];
    const childDefault = entity.subtype === "digest" ? "message/rfc822" : "text/plain";
    for (const [from, to] of ranges.slice(0, MAX_PARTS)) {
      entity.children.push(parseEntity(raw, from, to, depth + 1, childDefault, count));
    }
    if (!entity.children.length) {
      // A multipart without parts can't be described, so it is shown as text.
      entity.type = "text";
      entity.subtype = "plain";
      entity.params = [];
    }
  } else if (entity.type === "message" && entity.subtype === "rfc822") {
    const encoded = /^(base64|quoted-printable)$/i.test(field(entity, "content-transfer-encoding"));
    if (canGoDeeper && !encoded) {
      entity.message = parseEntity(raw, bodyStart, end, depth + 1, "text/plain", count);
    } else {
      entity.type = "application";
      entity.subtype = "octet-stream";
    }
  }
  return entity;
}

/** Quoted string that can't break out of the reply line. */
export function imapString(value: string): string {
  return `"${value.replace(/[\r\n\0]+/g, " ").replace(/(["\\])/g, "\\$1")}"`;
}

function nstring(value: string): string {
  return value ? imapString(value) : "NIL";
}

function paramList(params: Array<[string, string]>): string {
  if (!params.length) return "NIL";
  return `(${params.map(([k, v]) => `${imapString(k.toUpperCase())} ${imapString(v)}`).join(" ")})`;
}

function addressList(value: string): string {
  if (!value) return "NIL";
  const list = addressparser(value, { flatten: true });
  if (!list.length) return "NIL";
  const tuples = list.map(({ name, address }) => {
    const at = address.lastIndexOf("@");
    const local = at === -1 ? address : address.slice(0, at);
    const domain = at === -1 ? "" : address.slice(at + 1);
    return `(${nstring(name)} NIL ${imapString(local)} ${imapString(domain)})`;
  });
  return `(${tuples.join("")})`;
}

function envelope(entity: MimeEntity): string {
  const from = addressList(field(entity, "from"));
  const orFrom = (name: string) => (field(entity, name) ? addressList(field(entity, name)) : from);
  return `(${[
    nstring(field(entity, "date")),
    nstring(field(entity, "subject")),
    from,
    orFrom("sender"),
    orFrom("reply-to"),
    addressList(field(entity, "to")),
    addressList(field(entity, "cc")),
    addressList(field(entity, "bcc")),
    nstring(field(entity, "in-reply-to")),
    nstring(field(entity, "message-id")),
  ].join(" ")})`;
}

function countLines(raw: Buffer, start: number, end: number): number {
  let lines = 0;
  for (let at = raw.indexOf(10, start); at !== -1 && at < end; at = raw.indexOf(10, at + 1)) lines += 1;
  if (end > start && raw[end - 1] !== 10) lines += 1;
  return lines;
}

/** `extended` = BODYSTRUCTURE; without it, the shorter BODY form. */
export function formatBodyStructure(raw: Buffer, entity: MimeEntity, extended: boolean): string {
  const disposition = parseValue(field(entity, "content-disposition"));
  const tail = [
    disposition.value ? `(${imapString(disposition.value.toUpperCase())} ${paramList(disposition.params)})` : "NIL",
    nstring(field(entity, "content-language")),
    nstring(field(entity, "content-location")),
  ].join(" ");

  if (entity.children.length) {
    const parts = entity.children.map((child) => formatBodyStructure(raw, child, extended)).join("");
    const ext = extended ? ` ${paramList(entity.params)} ${tail}` : "";
    return `(${parts} ${imapString(entity.subtype.toUpperCase())}${ext})`;
  }

  const params: Array<[string, string]> =
    entity.type === "text" && !param(entity.params, "charset")
      ? [...entity.params, ["CHARSET", "US-ASCII"]]
      : entity.params;
  const out = [
    imapString(entity.type.toUpperCase()),
    imapString(entity.subtype.toUpperCase()),
    paramList(params),
    nstring(field(entity, "content-id")),
    nstring(field(entity, "content-description")),
    imapString((field(entity, "content-transfer-encoding") || "7bit").toUpperCase()),
    String(entity.end - entity.bodyStart),
  ];
  if (entity.message) {
    out.push(envelope(entity.message), formatBodyStructure(raw, entity.message, extended));
  }
  if (entity.message || entity.type === "text") {
    out.push(String(countLines(raw, entity.bodyStart, entity.end)));
  }
  if (extended) out.push(nstring(field(entity, "content-md5")), tail);
  return `(${out.join(" ")})`;
}

export interface MimeSection {
  /** The email or part the section is about. */
  headers: Buffer;
  body: Buffer;
  /** What is left after the part number: "", HEADER, TEXT, MIME, HEADER.FIELDS (...). */
  rest: string;
}

/** Looks up a numbered section such as `1`, `2.1`, `2.MIME` or `3.HEADER`. Null when there is no such part. */
export function findMimeSection(raw: Buffer, root: MimeEntity, section: string): MimeSection | null {
  const m = /^(\d+(?:\.\d+)*)(?:\.(.+))?$/.exec(section);
  if (!m) return null;
  const rest = m[2] || "";

  let part = root;
  let isRoot = true;
  for (const number of m[1].split(".").map(Number)) {
    // The parts of an attached email are numbered below the attachment itself.
    const holder: MimeEntity | null = isRoot ? root : part.message || part;
    const holdsEmail = isRoot || part.message !== null;
    if (holder.children.length) {
      const child = holder.children[number - 1];
      if (!child) return null;
      part = child;
    } else if (holdsEmail && number === 1) {
      part = holder;
    } else {
      return null;
    }
    isRoot = false;
  }

  const about = rest === "" || rest.toUpperCase() === "MIME" ? part : part.message;
  if (!about) return null;
  return {
    headers: raw.subarray(about.start, about.bodyStart),
    body: raw.subarray(about.bodyStart, about.end),
    rest,
  };
}
