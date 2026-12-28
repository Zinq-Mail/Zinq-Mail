import { COMPANY_KEY } from "./company-look";

/**
 * Lets the loading outline (InboxOutline) match this person's inbox from the
 * first paint, before any app code has loaded: a script in <head> copies the
 * layout choices kept on this device to data-inbox-* attributes on <html>, and
 * the outline's CSS reads them. Only for looks; the session is still checked
 * by /api/auth/me.
 */

/** Set while someone is signed in here, so visitors never see an inbox outline before the sign-in page. */
export const INBOX_KNOWN_KEY = "zinq_inbox_known";

/** Webmail text sizes, as page zoom. */
export const TEXT_ZOOM = { small: 0.92, default: 1, large: 1.12, xlarge: 1.25 } as const;

const ATTRIBUTES = ["known", "dense", "wide", "left-hidden", "no-tabs", "company"].map((name) => `data-inbox-${name}`);

export const INBOX_BOOT = `(function(){try{
if(location.pathname!=="/"&&location.pathname!=="/login")return;
if(/[?&]add=1(&|$)/.test(location.search||""))return;
var L=localStorage,d=document.documentElement;
if(L.getItem("${INBOX_KNOWN_KEY}")!=="1")return;
var on=function(n){d.setAttribute("data-inbox-"+n,"");};
on("known");
if(L.getItem("zinq_density")==="compact")on("dense");
if(L.getItem("zinq_layout")==="row")on("wide");
if(L.getItem("zinq_left_hidden")==="1")on("left-hidden");
if(L.getItem("zinq_inbox_tabs")==="off")on("no-tabs");
if(L.getItem("${COMPANY_KEY}"))on("company");
var z=${JSON.stringify(TEXT_ZOOM)}[L.getItem("zinq_text_size")];
if(z)d.style.setProperty("--zq-outline-zoom",String(z));
}catch(e){}})();`;

/** Remembers, or forgets, that an inbox opens on this device. */
export function rememberInbox(signedIn: boolean) {
  try {
    if (signedIn) localStorage.setItem(INBOX_KNOWN_KEY, "1");
    else localStorage.removeItem(INBOX_KNOWN_KEY);
  } catch {
    // private mode: the plain loading mark is shown instead
  }
}

/** Once the inbox is open its own settings decide, so the start-up copy must not linger. */
export function clearInboxBoot() {
  const root = document.documentElement;
  for (const name of ATTRIBUTES) root.removeAttribute(name);
  root.style.removeProperty("--zq-outline-zoom");
}
