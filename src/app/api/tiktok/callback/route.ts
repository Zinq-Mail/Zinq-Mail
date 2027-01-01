import { NextRequest, NextResponse } from "next/server";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function GET(req: NextRequest) {
  const url = req.nextUrl;
  const code = url.searchParams.get("code") || "";
  const scopes = url.searchParams.get("scopes") || "";
  const state = url.searchParams.get("state") || "";
  const error = url.searchParams.get("error") || "";
  const errorDescription = url.searchParams.get("error_description") || "";

  let content: string;
  if (error) {
    content = `
      <h1>Authorization not completed</h1>
      <p class="muted">${escapeHtml(errorDescription || error)}</p>
      <div class="box">error: ${escapeHtml(error)}</div>
    `;
  } else if (code) {
    content = `
      <h1>TikTok connected</h1>
      <p class="muted">Copy the authorization code below into the Zinq Mail Social uploader to finish connecting your account.</p>
      <div class="box" id="code">${escapeHtml(code)}</div>
      <div class="meta">Scopes: ${escapeHtml(scopes || "none")}${state ? ` · State: ${escapeHtml(state)}` : ""}</div>
      <button class="btn" type="button" onclick="navigator.clipboard.writeText(document.getElementById('code').textContent);this.textContent='Copied';">Copy code</button>
    `;
  } else {
    content = `
      <h1>TikTok callback ready</h1>
      <p class="muted">This endpoint receives OAuth redirects from TikTok for Zinq Mail Social. No authorization code was provided in this request.</p>
    `;
  }

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>Zinq Mail — TikTok OAuth Callback</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 48px 20px;
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
      background: #F8F9FB;
      color: #111827;
    }
    .card {
      max-width: 560px;
      margin: 0 auto;
      background: #FFFFFF;
      border: 1px solid #E5E7EB;
      border-radius: 16px;
      padding: 32px;
      box-shadow: 0 12px 32px rgba(17, 24, 39, 0.06);
    }
    h1 { font-size: 24px; margin: 0 0 10px; letter-spacing: -0.02em; }
    p.muted { color: #5B6475; margin: 0 0 20px; line-height: 1.5; font-size: 15px; }
    .box {
      background: #F3F4F6;
      border: 1px solid #E5E7EB;
      border-radius: 10px;
      padding: 12px 14px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      word-break: break-all;
      color: #111827;
    }
    .meta { color: #5B6475; font-size: 12px; margin: 12px 0 20px; }
    .btn {
      display: inline-block;
      background: #C94A1E;
      color: #FFFFFF;
      border: none;
      border-radius: 999px;
      padding: 10px 22px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn:hover { background: #B13D16; }
  </style>
</head>
<body>
  <main class="card">
    ${content}
  </main>
</body>
</html>`;

  return new NextResponse(html, {
    status: error ? 400 : 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
