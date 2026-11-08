/*
 * Pure: no database, no request, no `server-only`. Imported by `notify`
 * (src/lib/authz.ts), the header, mail, and the suites, which hold the
 * stored form to the sentence it stands for.
 */
import { FeaturePriority, FeatureStatus, StoryPriority, StoryStatus, type Prisma } from "@prisma/client";

import type { Messages, Translator } from "@/i18n/catalogue";

/**
 * What a notification says, as a message key and its values rather than a
 * sentence — so that whoever reads it, in the Activity panel or in an email,
 * reads it in their own language, and from the same two things.
 */
export type NotificationKey = keyof Messages["notification"];

/**
 * The values each notification takes. A JSON import types its strings as
 * `string`, so the placeholders cannot be read off en.json by the compiler;
 * this lists them, every key of the catalogue's `notification` group must be
 * here (`satisfies`), and `verify:queue` holds the list to en.json's
 * placeholders. A call that leaves a value out then fails the typecheck.
 */
export const NOTIFICATION_VALUES = {
  storyUploaded: ["actor", "title"],
  storyImported: ["actor", "title"],
  storyMoved: ["actor", "title", "status"],
  storyDeclined: ["actor", "title"],
  storyFlagged: ["actor", "title", "reason"],
  storyFlagCleared: ["actor", "title"],
  storyWithdrawn: ["actor", "ref", "title"],
  storyRequeued: ["actor", "title"],
  storyPriority: ["actor", "title", "priority"],
  storyCommented: ["actor", "title"],
  featureFiled: ["actor", "title"],
  featureWithdrawn: ["actor", "ref", "title"],
  featurePriority: ["actor", "title", "priority"],
  featureMoved: ["actor", "title", "status"],
  featureDeclined: ["actor", "title"],
  featureCommented: ["actor", "title"],
} as const satisfies Record<NotificationKey, readonly string[]>;

export type NotificationMessage = {
  [K in NotificationKey]: {
    key: K;
    values: Record<(typeof NOTIFICATION_VALUES)[K][number], string>;
  };
}[NotificationKey];

/**
 * The values that are codes rather than words, and the codes each may be.
 *
 * A status or a priority is stored as the column's own value — `Printing`,
 * `InProgress`, `high` — and turned into words by the message's `select`, in
 * whichever language the reader has. Stored as English words instead, a
 * French reader would get "Impression" for the sentence and "Printing" in the
 * middle of it, and the stored row could never be said any other way.
 *
 * Everything else is what somebody typed or is called — a title, a name, a
 * flag's reason — or a reference (`PPP-104`), and is stored as it was, since
 * there is nothing to translate: a title written in English stays English in
 * every language, as it does on the ticket.
 *
 * The codes are the enums', read from the generated client, so a status added
 * to the schema is a code here the same day. A stored code this list does not
 * know — written by a later version that added one, and read after rolling
 * back — makes the row show its stored English rather than whatever the
 * message's `other` branch would make of an unknown word.
 *
 * Typed so that it cannot be forgotten: every kind whose values include a
 * `status` or a `priority` must be here, with the codes for each of them
 * (`Coded`), and no other kind may be. A kind left out would let `messageOf`
 * accept any string and the message print it raw through `other {{status}}`.
 * A coded value under a third name would need adding to `CodedName` too;
 * `verify:queue` also checks, for every kind here, that an invented code is
 * refused.
 */
type CodedName = "status" | "priority";
type CodedValues<K extends NotificationKey> = Extract<(typeof NOTIFICATION_VALUES)[K][number], CodedName>;
type Coded = {
  [K in NotificationKey as [CodedValues<K>] extends [never] ? never : K]: Record<CodedValues<K>, readonly string[]>;
};

export const CODED: Coded = {
  storyMoved: { status: Object.values(StoryStatus) },
  storyPriority: { priority: Object.values(StoryPriority) },
  featureMoved: { status: Object.values(FeatureStatus) },
  featurePriority: { priority: Object.values(FeaturePriority) },
};

/** The sentence, in the language of `t`. */
export const notificationText = (t: Translator, message: NotificationMessage): string =>
  // The values are a closed set per key, checked where each notification is
  // raised; the catalogue's types cannot follow a key chosen at run time.
  (t as unknown as (key: string, values: Record<string, string>) => string)(
    `notification.${message.key}`,
    message.values,
  );

/**
 * The two columns `notify` writes beside `text`: the key, as it is under
 * `notification` in the catalogue (`storyMoved`, not the full path), and the
 * values as a JSON object of strings.
 */
export function storedMessage(message: NotificationMessage): {
  messageKey: NotificationKey;
  messageValues: Prisma.InputJsonObject;
} {
  return { messageKey: message.key, messageValues: { ...message.values } };
}

/**
 * A stored row back to a message, or null when it cannot be one.
 *
 * Null — and so the row's stored English — for a row with no key (every row
 * written before the columns existed, and every row the previous image writes
 * after a rollback), for a key this version does not have (one a later version
 * added, or one since removed), and for values that are not what the key
 * takes: not an object, a value missing, a value that is not a string, a code
 * that is not one of its codes. JSON in a column is whatever was written, and
 * the panel must never show a key's name, an unfilled `{title}`, or throw.
 *
 * Values the key does not take are dropped rather than refused: a later
 * version that adds one to a sentence leaves rows this one can still say, in
 * the words it has.
 */
export function messageOf(row: {
  messageKey: string | null;
  messageValues: Prisma.JsonValue | null;
}): NotificationMessage | null {
  const { messageKey: key, messageValues: stored } = row;
  if (key === null || !Object.hasOwn(NOTIFICATION_VALUES, key)) return null;
  if (stored === null || typeof stored !== "object" || Array.isArray(stored)) return null;
  const names: readonly string[] = NOTIFICATION_VALUES[key as NotificationKey];
  const codes = ((CODED as Partial<Record<string, Record<string, readonly string[]>>>)[key] ?? {}) as Record<
    string,
    readonly string[] | undefined
  >;
  const values: Record<string, string> = {};
  for (const name of names) {
    const value = Object.hasOwn(stored, name) ? stored[name] : undefined;
    if (typeof value !== "string") return null;
    if (codes[name] && !codes[name].includes(value)) return null;
    values[name] = value;
  }
  return { key, values } as NotificationMessage;
}

/**
 * What the Activity panel shows for a row, in the language of `t`: the
 * sentence said from its key and values when they are usable (`messageOf`),
 * else the English `text` stored with it.
 *
 * `t` is a translator over a whole catalogue (`translatorFor`), so a
 * translation that fails to format is English for that key, formatted with
 * the same values. If even English fails — it cannot with values `messageOf`
 * accepted, but a failure there is the key's path, not an exception — the
 * stored text is shown instead of the path.
 */
export function notificationSaid(
  t: Translator,
  row: { text: string; messageKey: string | null; messageValues: Prisma.JsonValue | null },
): string {
  const message = messageOf(row);
  if (!message) return row.text;
  const said = notificationText(t, message);
  return said === "" || said === `notification.${message.key}` ? row.text : said;
}
