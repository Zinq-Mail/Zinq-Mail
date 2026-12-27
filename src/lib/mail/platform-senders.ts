/** Shared senders of big platforms: scams and genuine mail come from the same address. */
export const TESTFLIGHT_SENDER = "testflight_no_reply@email.apple.com";
export const FACEBOOK_BUSINESS_SENDER = "noreply@business.facebook.com";

const SENDERS = new Set([TESTFLIGHT_SENDER, FACEBOOK_BUSINESS_SENDER]);

/** True when the raw message's From header is one of the shared platform senders. */
export function isFromPlatformSender(raw: Buffer): boolean {
  const text = raw.subarray(0, 64 * 1024).toString("latin1");
  const headers = text.split(/\r?\n\r?\n/, 1)[0].replace(/\r?\n[ \t]+/g, " ");
  const from = /^from:(.*)$/im.exec(headers)?.[1] || "";
  const address = (/<([^<>]+)>\s*$/.exec(from)?.[1] || from).trim().toLowerCase();
  return SENDERS.has(address);
}
