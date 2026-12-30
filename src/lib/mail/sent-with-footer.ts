/**
 * The "Sent with Zinq Mail" line under mail from free and trial accounts.
 * It sets no text colour of its own, so it stays readable in both light and
 * dark mail apps; only the thin line above it has a fixed mid grey.
 */
export const FREE_FOOTER_TAGLINE = "free and business email";
export const TRIAL_FOOTER_TAGLINE = "business email at one flat price";
/** What compose shows a free user, word for word as it is sent. */
export const FREE_FOOTER_LINE = `Sent with Zinq Mail, ${FREE_FOOTER_TAGLINE}`;

export function sentWithText(tagline: string, url: string): string {
  return `Sent with Zinq Mail, ${tagline}: ${url}`;
}

export function sentWithHtml(tagline: string, url: string): string {
  return (
    '<div style="margin-top:20px;padding-top:10px;border-top:1px solid #9ca3af;font-size:13px;line-height:1.5">' +
    `Sent with <a href="${url}" style="color:inherit;font-weight:bold;text-decoration:underline">Zinq Mail</a>, ${tagline}</div>`
  );
}
