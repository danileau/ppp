/**
 * Which slicer the "Open in …" control on a ticket names, and whether it is
 * there at all (#102).
 *
 * The slicer runs on each person's own machine, behind the `ppp://` helper
 * (`scripts/prusa-open.sh`), so the server never launches anything: what is
 * chosen here is only the control's label. The link and its credential are
 * the same whatever is chosen, and the helper decides what it opens from its
 * own `slicer.conf`.
 *
 * The five profiles are the helper's, by the same names, so /me can say which
 * `PPP_SLICER_PROFILE` goes with a choice. Their display names are the
 * helper's too, and are product names: they are not translated.
 *
 *   other  a slicer the helper has no profile for (`PPP_SLICER`): the control
 *          says "Open in your slicer".
 *   none   no control at all; Download stays. For whoever never installs the
 *          helper, to whom the control would be a dead end.
 *
 * Resolved per person: their own choice, else the instance's default (set on
 * /admin/settings or by `DEFAULT_SLICER`), else PrusaSlicer, which is what
 * every ticket offered before there was a choice.
 *
 * Plain values only — no server imports — so the settings resolver, the pages
 * and the suites can all share it.
 */

export const SLICER_PROFILES = ["prusa", "orca", "elegoo", "bambu", "cura"] as const;
export type SlicerProfile = (typeof SLICER_PROFILES)[number];

export const SLICER_CHOICES = [...SLICER_PROFILES, "other", "none"] as const;
export type SlicerChoice = (typeof SLICER_CHOICES)[number];

/** As `scripts/prusa-open.sh` names them in its own messages. */
export const SLICER_NAME: Record<SlicerProfile, string> = {
  prusa: "PrusaSlicer",
  orca: "OrcaSlicer",
  elegoo: "ElegooSlicer",
  bambu: "Bambu Studio",
  cura: "UltiMaker Cura",
};

/** What a ticket offered before there was a choice, and still offers by default. */
export const BUILT_IN_SLICER: SlicerProfile = "prusa";

export function isSlicerChoice(value: unknown): value is SlicerChoice {
  return typeof value === "string" && (SLICER_CHOICES as readonly string[]).includes(value);
}

export function isSlicerProfile(value: SlicerChoice): value is SlicerProfile {
  return (SLICER_PROFILES as readonly string[]).includes(value);
}

/**
 * The choice in force for one person. A stored value this version does not
 * know — a later version's, after a rollback — is passed over, not trusted.
 */
export function slicerFor(personal: string | null | undefined, instance: SlicerChoice | null): SlicerChoice {
  if (isSlicerChoice(personal)) return personal;
  return instance ?? BUILT_IN_SLICER;
}
