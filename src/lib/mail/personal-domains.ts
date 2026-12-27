/**
 * Public mail providers, where the domain says nothing about who a person is:
 * anyone can own an address there, so the provider's logo must not stand in for
 * them. Only the exact address domain counts. Service mail from a provider's
 * own subdomain or company domain (id.yandex.ru, accounts.google.com) is not
 * personal and keeps its logo.
 */

const PERSONAL_DOMAINS = new Set(
  `
  gmail.com googlemail.com
  ymail.com rocketmail.com myyahoo.com aol.com aim.com
  live.com live.co.uk live.fr live.de live.it live.nl live.be live.dk live.se live.no
  live.ca live.cn live.in live.jp live.com.au live.com.mx live.com.pt live.com.ar
  msn.com passport.com windowslive.com
  icloud.com me.com mac.com
  proton.me protonmail.com protonmail.ch pm.me
  tuta.com tuta.io tutanota.com tutanota.de tutamail.com keemail.me
  fastmail.com fastmail.fm hey.com hushmail.com mailfence.com posteo.de posteo.net
  mailbox.org runbox.com disroot.org riseup.net duck.com
  zoho.com zohomail.com zohomail.eu zohomail.in
  zinqmail.app zinq.im
  ya.ru narod.ru mail.ru bk.ru inbox.ru list.ru internet.ru rambler.ru
  ukr.net i.ua seznam.cz email.cz centrum.cz wp.pl o2.pl onet.pl op.pl interia.pl
  abv.bg freemail.hu citromail.hu inbox.lv
  mail.com email.com usa.com web.de t-online.de freenet.de arcor.de bluewin.ch
  orange.fr wanadoo.fr free.fr sfr.fr laposte.net neuf.fr
  libero.it virgilio.it tiscali.it alice.it tin.it
  telenet.be skynet.be ziggo.nl kpnmail.nl home.nl planet.nl sapo.pt
  btinternet.com sky.com virginmedia.com ntlworld.com talktalk.net
  comcast.net verizon.net att.net sbcglobal.net bellsouth.net cox.net charter.net
  earthlink.net juno.com optonline.net shaw.ca rogers.com sympatico.ca
  bigpond.com bigpond.net.au optusnet.com.au xtra.co.nz
  uol.com.br bol.com.br terra.com.br ig.com.br
  qq.com foxmail.com 163.com 126.com yeah.net sina.com sina.cn sohu.com 139.com 189.cn aliyun.com
  naver.com hanmail.net daum.net nate.com kakao.com docomo.ne.jp ezweb.ne.jp softbank.ne.jp
  rediffmail.com
  `
    .trim()
    .split(/\s+/)
);

/** Providers with one address domain per country: yahoo.co.uk, hotmail.fr, yandex.com.tr. */
const PER_COUNTRY = /^(?:yahoo|hotmail|outlook|yandex|gmx)\.(?:[a-z]{2,3}|com?\.[a-z]{2})$/;

/** True when an address at this exact domain belongs to a person, not to the company running it. */
export function isPersonalMailDomain(domain: string): boolean {
  const d = domain.trim().toLowerCase();
  return PERSONAL_DOMAINS.has(d) || PER_COUNTRY.test(d);
}
