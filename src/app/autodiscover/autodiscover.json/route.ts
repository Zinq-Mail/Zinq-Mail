import { NextRequest, NextResponse } from "next/server";
import {
  buildOutlookAutodiscoverJson,
  resolveMailClientConfig,
} from "@/lib/mail/autoconfig";

function getParam(searchParams: URLSearchParams, ...names: string[]): string | undefined {
  for (const [key, value] of searchParams.entries()) {
    if (names.includes(key.toLowerCase()) && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const email = getParam(searchParams, "email", "emailaddress");
  const protocol = getParam(searchParams, "protocol");
  const cfg = resolveMailClientConfig({
    email,
    requestHost: req.headers.get("host") || undefined,
  });

  const payload = buildOutlookAutodiscoverJson(cfg, protocol);
  if (!payload) {
    return NextResponse.json(
      {
        ErrorCode: "InvalidProtocol",
        ErrorMessage: "The requested protocol is not supported.",
      },
      { status: 400 },
    );
  }

  return NextResponse.json(payload, {
    status: 200,
    headers: {
      "Cache-Control": "public, max-age=3600",
    },
  });
}
