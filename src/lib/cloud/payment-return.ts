/** What the billing page does when a buyer comes back from the Creem checkout. */

export type PaidItem = "plan" | "storage" | "mailboxes" | "domains";

export const PAYMENT_CHECK_MS = 3_000;
/** After this long the page says it is slow, and looks less often. */
export const PAYMENT_WAIT_MS = 90_000;

const RETURN_VALUES: Record<string, PaidItem> = {
  success: "plan",
  "storage-success": "storage",
  "mailboxes-success": "mailboxes",
  "domains-success": "domains",
};

export function paidItemFromUrl(search: string): PaidItem | null {
  return RETURN_VALUES[new URLSearchParams(search).get("billing") || ""] || null;
}

export function paymentHasArrived(
  item: PaidItem,
  info: {
    access: { state: string };
    storageAddon?: { current: unknown };
    sizeAddons?: Array<{ kind: string; current: unknown }>;
  }
): boolean {
  if (item === "storage") return Boolean(info.storageAddon?.current);
  if (item === "mailboxes" || item === "domains") return Boolean(info.sizeAddons?.find((a) => a.kind === item)?.current);
  return info.access.state === "active" || info.access.state === "exempt";
}
