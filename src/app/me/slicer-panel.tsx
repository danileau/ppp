import { getTranslations } from "next-intl/server";

import { Notice } from "@/components/ui";
import { SLICER_CHOICES, SLICER_NAME, isSlicerChoice, isSlicerProfile, type SlicerChoice } from "@/lib/slicers";
import { setSlicerAction } from "./actions";

/**
 * The person's own slicer, on /me (#102): which slicer a ticket's "Open in …"
 * button names, or no button. The instance's default first, named for what
 * it is, then the helper's five slicers by their own names, then "Another
 * slicer" and "No slicer button".
 *
 * The slicer runs on this person's machine, so the choice says how to point
 * the helper at the same one — the `PPP_SLICER_PROFILE` that goes with it.
 * The server never learns what is installed; the label is all it decides.
 *
 * A plain server-rendered form, like the language picker beside it: no client
 * component, no messages sent to the browser, works with JavaScript off. A
 * stored value this version does not know shows as the default, which is what
 * the person is then getting (`slicerFor` passes over it).
 */
export async function SlicerPanel({
  preference,
  instance,
  status,
}: {
  preference: string | null;
  /** What applies without a choice: the instance's default, resolved. */
  instance: SlicerChoice;
  status?: string;
}) {
  const [t, choice] = await Promise.all([getTranslations("me.slicer"), getTranslations("slicerChoice")]);
  const current = isSlicerChoice(preference) ? preference : "";
  const nameOf = (c: SlicerChoice) => (isSlicerProfile(c) ? SLICER_NAME[c] : choice(c));
  const inForce = current || instance;
  const mono = (chunks: React.ReactNode) => <span className="font-mono">{chunks}</span>;

  return (
    <section
      id="slicer"
      aria-labelledby="slicer-heading"
      className="mt-[35.2px] max-w-[780px] rounded-panel border-[3px] border-ink bg-porcelain p-[22px] shadow-stamp"
    >
      <h2 id="slicer-heading" className="m-0 mb-[6px] font-display text-[22px] text-ink">
        {t("heading")}
      </h2>
      {status === "refused" && (
        <div className="mb-[13.2px]">
          <Notice tone="warn">{t("refused")}</Notice>
        </div>
      )}
      <p className="m-0 mb-[13.2px] text-[15px] leading-[1.5] text-ink-2">{t("lead")}</p>
      <form action={setSlicerAction} className="flex flex-wrap items-center gap-[13.2px]">
        <select
          name="slicer"
          defaultValue={current}
          aria-labelledby="slicer-heading"
          className="cursor-pointer rounded-card border-[3px] border-ink bg-cream-2 px-[12px] py-[10px] text-[15px] text-ink"
        >
          <option value="">{t("instanceDefault", { slicer: nameOf(instance) })}</option>
          {SLICER_CHOICES.map((c) => (
            <option key={c} value={c}>
              {nameOf(c)}
            </option>
          ))}
        </select>
        <button
          type="submit"
          className="stamp cursor-pointer rounded-chip border-[3px] border-ink bg-porcelain px-[20px] py-[11px] text-[15px] font-semibold text-ink hover:bg-cream-2"
        >
          {t("save")}
        </button>
      </form>
      <p className="m-0 mt-[11px] text-[13.5px] leading-[1.5] text-ink-2" data-slicer-hint={inForce}>
        {isSlicerProfile(inForce)
          ? t.rich("profileHint", { mono, profile: inForce })
          : inForce === "other"
            ? t.rich("otherHint", { mono })
            : t("noneHint")}
      </p>
    </section>
  );
}
