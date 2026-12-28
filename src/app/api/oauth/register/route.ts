import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isValidRedirectUri, registerOAuthClient } from "@/lib/oauth/mcp-oauth";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

const registerSchema = z.object({
  client_name: z.string().max(120).optional(),
  redirect_uris: z.array(z.string().min(1).max(2000)).min(1).max(20),
  token_endpoint_auth_method: z.string().max(60).optional(),
});

export async function POST(req: NextRequest) {
  // Open to everyone by design. The limit is generous because an AI assistant
  // registers for all of its users from the same few addresses.
  const rl = checkRateLimit(`oauth-register:${getClientIp(req.headers)}`, 100, 10 * 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "temporarily_unavailable", error_description: "Too many registrations. Try again later." },
      { status: 429, headers: { ...CORS_HEADERS, "Retry-After": String(rl.retryAfterSec) } }
    );
  }
  const body = await req.json().catch(() => null);
  const parsed = registerSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_client_metadata", error_description: "redirect_uris is required" },
      { status: 400, headers: CORS_HEADERS }
    );
  }

  for (const uri of parsed.data.redirect_uris) {
    if (!isValidRedirectUri(uri)) {
      return NextResponse.json(
        { error: "invalid_redirect_uri", error_description: `Invalid redirect_uri: ${uri}` },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  const client = registerOAuthClient({
    clientName: parsed.data.client_name,
    redirectUris: parsed.data.redirect_uris,
    tokenEndpointAuthMethod: parsed.data.token_endpoint_auth_method,
  });

  return NextResponse.json(client, { status: 201, headers: CORS_HEADERS });
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}
