/**
 * Notifications held to the sentence they stored, for the suites that raise
 * them through the app's own flows: verify:upload, verify:import,
 * verify:queue, verify:frr, verify:benefits, verify:catalog and verify:api.
 * (Not probe:security, whose notifications are rows it writes itself to aim
 * requests at, and not verify:auth, which plants its own and reads them back
 * in every language.)
 *
 * Every row `notify` writes carries its English `text` and, beside it, the key
 * and values the Activity panel says it from (src/lib/notification-message.ts).
 * The two must be the same sentence in English, word for word, at the time
 * the row is written: English is what every suite reads and what the JSON API
 * returns, and a row whose key says something its text does not would show
 * one thing in the panel and another in the API. So whatever a suite has just
 * done — accepted, declined, flagged, re-queued, commented — each row it
 * caused is read back from the database, its key and values turned back into
 * a message the way the panel does it, and said in English against the text
 * stored with it.
 *
 * Every row in the table, or those `where` picks: each of these suites empties
 * the table in its setup, so what is there is what it caused. `where` is for
 * a suite that is about to delete a story, and its notifications with it
 * (they cascade), before its last section.
 *
 * `messageOf` and `notificationText`, not `notificationSaid`: the panel's
 * reader falls back to `text` whenever a row's key cannot be used, so asking
 * it would pass for a row whose key were missing or broken. Here such a row
 * is a failure of its own (`unusable`). Which reader the panel really uses,
 * and that it says the key in the reader's language, is verify:auth's.
 */
import type { Prisma } from "@prisma/client";

import { english } from "../src/i18n/catalogue";
import { db } from "../src/lib/db";
import { messageOf, notificationText } from "../src/lib/notification-message";

/**
 * The notifications `where` picks (all of them by default): how many, which
 * kinds, the ones with no usable key, and the ones whose key says something
 * else in English than their text.
 */
export async function storedSentences(where: Prisma.NotificationWhereInput = {}) {
  const rows = await db.notification.findMany({ where, orderBy: { createdAt: "asc" } });
  const unusable: string[] = [];
  const drifted: string[] = [];
  for (const row of rows) {
    const message = messageOf(row);
    if (!message) {
      unusable.push(`${row.messageKey ?? "no key"}: "${row.text}"`);
      continue;
    }
    const said = notificationText(english, message);
    if (said !== row.text) drifted.push(`${message.key}: "${said}" against "${row.text}"`);
  }
  const kinds = [...new Set(rows.map((n) => n.messageKey ?? "no key"))].sort();
  return { count: rows.length, kinds, unusable, drifted };
}
