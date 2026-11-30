import { getLocale, getMessages, getTranslations } from "next-intl/server";

import type { BytesVoice } from "@/lib/upload-limits";

/**
 * What `relativeTime` (src/lib/catalog.ts) needs to write in this request's
 * language: the locale for `Intl.RelativeTimeFormat`, and the catalogue's
 * words for the first 45 seconds. Read on the server, where the times are
 * formatted — the header hands its menu finished strings, so nothing about
 * time goes to the browser as a message.
 */
export async function relativeTimeVoice(): Promise<{ locale: string; justNow: string }> {
  const [locale, t] = await Promise.all([getLocale(), getTranslations("time")]);
  return { locale, justNow: t("justNow") };
}

/**
 * What `formatBytes` (src/lib/upload-limits.ts) needs to write a size in this
 * request's language: the locale for its decimal separator, and the
 * catalogue's units with the number in place (`units.bytes`). Like the voice
 * above, read on the server where the sizes on a ticket, the pass and the
 * too-large notice are written; the request form, which writes its own in the
 * browser, builds the same thing from the `units.bytes` its screens send it
 * (CLIENT_GROUPS.upload).
 */
export async function bytesVoice(): Promise<BytesVoice> {
  const [locale, t] = await Promise.all([getLocale(), getTranslations("units.bytes")]);
  return { locale, say: (unit, size) => t(unit, { size }) };
}

/**
 * This request's messages, cut down to the groups one screen's client
 * components use — what that screen hands to its `NextIntlClientProvider`.
 * Which groups, and why not all of them: ./client-groups.ts.
 */
export async function getClientMessages(groups: readonly string[]): Promise<Record<string, unknown>> {
  const all = (await getMessages()) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const path of groups) {
    const parts = path.split(".");
    let from: unknown = all;
    let to = out;
    parts.forEach((part, i) => {
      from = (from as Record<string, unknown> | undefined)?.[part];
      if (i === parts.length - 1) to[part] = from;
      else to = (to[part] ??= {}) as Record<string, unknown>;
    });
  }
  return out;
}
