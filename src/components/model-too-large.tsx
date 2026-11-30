import { getTranslations } from "next-intl/server";

import { bytesVoice } from "@/i18n/server";
import { SLICER_NAME, isSlicerProfile, type SlicerChoice } from "@/lib/slicers";
import { VIEWER_MAX_BYTES, formatBytes, oneDecimal } from "@/lib/upload-limits";

/**
 * What a ticket shows instead of the 3D viewer when the model is too large to
 * preview — instead of a viewer that hangs.
 *
 * Two jobs, and the second is the one usually skipped. It has to say *why*
 * nothing is loading — otherwise a blank panel on a perfectly good file reads
 * as a broken app — and it has to give the size some meaning. "180 MB" is a
 * number; "three and a half times what a browser can rotate" is an answer, and
 * the bars make that true at a glance rather than on arithmetic.
 *
 * Amber rather than red: nothing has failed. The file is intact, it is stored,
 * it will print. Only the preview is declined, and the two things that actually
 * get the model onto a plate are both still there.
 *
 * A server component, drawn by the ticket page rather than by the viewer. It
 * used to be the viewer's own first branch, but the viewer is a client
 * component, so its words travel to the browser as a group on every ticket —
 * and these would then sit in the source of every ticket whose model previews
 * perfectly well. The decision needs nothing the server does not have: it is
 * the stored size against `VIEWER_MAX_BYTES`, the same test the viewer makes
 * before it fetches anything (src/components/model-viewer.tsx).
 */
export async function ModelTooLarge({
  fileSize,
  slicer,
}: {
  fileSize: number;
  /**
   * The reader's slicer (`slicerFor`), so this names the control the ticket
   * shows them — and, where they chose none, only the download.
   */
  slicer: SlicerChoice;
}) {
  const [t, bytes] = await Promise.all([getTranslations("modelTooLarge"), bytesVoice()]);
  // The larger bar is the full width; the limit is drawn to scale against it.
  const limitWidth = Math.max(4, (VIEWER_MAX_BYTES / fileSize) * 100);
  const times = fileSize / VIEWER_MAX_BYTES;

  return (
    <div className="rounded-panel border-[3px] border-ink bg-sun-wash p-[22px] shadow-stamp-lg">
      <p className="m-0 font-mono text-[11.5px] font-bold uppercase tracking-[0.12em] text-sun-dk">
        {t("kicker")}
      </p>
      <h3 className="m-0 mt-[6px] font-display text-[21px] leading-[1.15] text-ink">
        {t("title")}
      </h3>
      <p className="m-0 mt-[8px] max-w-[46ch] text-[14.5px] leading-[1.5] text-ink-2">
        {t("body", { size: formatBytes(fileSize, bytes) })}
      </p>

      {/* The comparison. Drawn to scale, because the point is the gap. */}
      <div className="mt-[17.6px] flex flex-col gap-[8px]">
        <div>
          <div className="mb-[3px] flex items-baseline justify-between gap-[8px]">
            <span className="font-mono text-[11px] font-bold uppercase tracking-[0.08em] text-ink-2">
              {t("browserHandles")}
            </span>
            <span className="font-mono text-[11.5px] font-bold text-ink">
              {formatBytes(VIEWER_MAX_BYTES, bytes)}
            </span>
          </div>
          <div aria-hidden className="h-[16px] overflow-hidden rounded-chip border-2 border-ink bg-cream">
            <div className="h-full bg-aqua" style={{ width: `${limitWidth}%` }} />
          </div>
        </div>

        <div>
          <div className="mb-[3px] flex items-baseline justify-between gap-[8px]">
            <span className="font-mono text-[11px] font-bold uppercase tracking-[0.08em] text-ink-2">
              {t("thisModel")}
            </span>
            <span className="font-mono text-[11.5px] font-bold text-cherry-dk">
              {formatBytes(fileSize, bytes)} · {oneDecimal(times, bytes.locale)}&times;
            </span>
          </div>
          <div aria-hidden className="h-[16px] overflow-hidden rounded-chip border-2 border-ink bg-cream">
            <div className="h-full w-full bg-cherry" />
          </div>
        </div>
      </div>

      <p className="m-0 mt-[17.6px] border-t-2 border-dashed border-ink-3 pt-[11px] text-[13.5px] leading-[1.5] text-ink-2">
        {t.rich(isSlicerProfile(slicer) ? "nothingWrong" : slicer === "none" ? "nothingWrongDownload" : "nothingWrongAny", {
          slicer: isSlicerProfile(slicer) ? SLICER_NAME[slicer] : "",
          strong: (chunks) => <strong>{chunks}</strong>,
        })}
      </p>
    </div>
  );
}
