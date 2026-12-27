/** Plain calls to the Creem API. Plans live in creem.ts, add-ons in storage-addon.ts and size-addons.ts. */

export function getCreemApiBase(): string {
  const key = process.env.CREEM_API_KEY || "";
  if (
    process.env.CREEM_TEST_MODE === "true" ||
    key.startsWith("creem_test_")
  ) {
    return "https://test-api.creem.io";
  }
  return (process.env.CREEM_API_BASE || "https://api.creem.io").replace(/\/+$/, "");
}

async function creemSend<T>(method: "POST" | "PATCH", path: string, body: unknown): Promise<T> {
  const apiKey = process.env.CREEM_API_KEY?.trim();
  if (!apiKey) throw new Error("CREEM_API_KEY is not configured");
  const res = await fetch(`${getCreemApiBase()}${path}`, {
    method,
    headers: { "Content-Type": "application/json", "x-api-key": apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Creem ${path} failed (${res.status}): ${text.slice(0, 160)}`);
  }
  return (await res.json()) as T;
}

export function creemPost<T>(path: string, body: unknown): Promise<T> {
  return creemSend<T>("POST", path, body);
}

export function creemPatch<T>(path: string, body: unknown): Promise<T> {
  return creemSend<T>("PATCH", path, body);
}

export async function creemGet<T>(path: string): Promise<T> {
  const apiKey = process.env.CREEM_API_KEY?.trim();
  if (!apiKey) throw new Error("CREEM_API_KEY is not configured");
  const res = await fetch(`${getCreemApiBase()}${path}`, {
    headers: { "x-api-key": apiKey },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Creem GET ${path.split("?")[0]} failed (${res.status})`);
  return (await res.json()) as T;
}

/** Cancel a subscription now, so nothing more is charged (account or org deletion). */
export async function cancelCreemSubscription(subscriptionId: string): Promise<void> {
  await creemPost(`/v1/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, {});
}

/** Stops the renewal. What was paid for stays until the period ends. */
export async function cancelCreemAtPeriodEnd(subscriptionId: string): Promise<void> {
  await creemPost(`/v1/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, {
    mode: "scheduled",
    onExecute: "cancel",
  });
}

/** Changes how many units of a product are paid for. Creem charges or credits the difference now. */
export async function changeCreemUnits(subscriptionId: string, units: number, fallbackProductId: string | null): Promise<void> {
  const sub = await creemGet<{ items?: Array<{ id: string; price_id?: string; product_id?: string }> }>(
    `/v1/subscriptions?subscription_id=${encodeURIComponent(subscriptionId)}`
  );
  const item = sub.items?.[0];
  if (!item?.id) throw new Error("Creem subscription has no item to change");
  await creemPost(`/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
    items: [
      {
        id: item.id,
        ...(item.price_id ? { price_id: item.price_id } : { product_id: item.product_id || fallbackProductId }),
        units,
      },
    ],
    update_behavior: "proration-charge-immediately",
  });
}
