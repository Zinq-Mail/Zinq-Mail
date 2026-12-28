"use client";

import { useContext, useState } from "react";
import { getAvatarColor, getInitials } from "@/lib/avatar";
import { isPersonalMailDomain } from "@/lib/mail/personal-domains";
import { OwnAvatarContext, UserAvatar } from "./UserAvatar";

/** Browsers keep a logo for a day. Raise this when bundled logos change, so everyone sees it at once. */
const LOGO_VERSION = 2;

function extractDomain(email: string): string {
  const clean = (email || "").trim().toLowerCase();
  const at = clean.lastIndexOf("@");
  return at === -1 ? "" : clean.slice(at + 1);
}

/**
 * Round sender picture: the sender domain's logo when we can trust it,
 * otherwise coloured initials. People at public mail providers get initials too.
 *
 * `verified` must be true only when the message passed DMARC (the From domain
 * is proven by aligned SPF or DKIM), or for mail we sent ourselves. Without
 * it a look-alike or forged sender would show a real company's logo.
 */
export function SenderAvatar({
  name,
  email,
  verified = false,
  className = "",
}: {
  name?: string | null;
  email: string;
  verified?: boolean;
  className?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const domain = extractDomain(email);
  const showDomainLogo =
    verified && Boolean(domain) && !isPersonalMailDomain(domain) && !imgFailed;
  const own = useContext(OwnAvatarContext);
  // Only proven mail: a forged copy of our own address must not carry our photo.
  const mine = verified && own !== null && own.email === email.trim().toLowerCase() ? own : null;
  const bg = getAvatarColor(mine?.color, email || name || "zinq");
  const initials = getInitials(name, email);

  if (mine?.photoUrl) {
    return <UserAvatar name={name} email={email} photoUrl={mine.photoUrl} className={className} />;
  }

  return (
    <span
      style={{ backgroundColor: bg }}
      className={`rounded-full flex items-center justify-center text-[12px] font-medium text-white overflow-hidden select-none ${className}`}
    >
      {showDomainLogo ? (
        <img
          src={`/api/avatar/domain?domain=${encodeURIComponent(domain)}&v=${LOGO_VERSION}`}
          alt=""
          className="h-full w-full object-cover bg-white"
          onError={() => setImgFailed(true)}
        />
      ) : (
        initials
      )}
    </span>
  );
}
