import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";

import { printerName, requireUser } from "@/lib/authz";
import { listActiveBenefits } from "@/lib/benefits";
import { AppHeader } from "@/components/app-header";
import { Kicker } from "@/components/ui";
import { Notice } from "@/components/ui";
import { availableCatalog } from "@/lib/catalog-data";
import { importSources } from "@/lib/settings";
import { CLIENT_GROUPS } from "@/i18n/client-groups";
import { getClientMessages } from "@/i18n/server";
import { UploadForm } from "./upload-form";

export const dynamic = "force-dynamic";

export default async function UploadPage() {
  const user = await requireUser("/upload");
  const [owner, catalog, activeBenefits, sources, t, formMessages] = await Promise.all([
    printerName(),
    availableCatalog(),
    listActiveBenefits(),
    importSources(),
    getTranslations("upload"),
    getClientMessages(CLIENT_GROUPS.upload),
  ]);
  // The tip options are owner-managed now; the form renders from these.
  const benefits = activeBenefits.map((b) => ({
    label: b.label,
    preferred: b.preferred,
  }));

  return (
    <>
      <AppHeader user={user} active="/upload" />
      <main className="mx-auto w-full max-w-[1180px] px-[26.4px] pb-[80px] pt-[35.2px]">
        <div className="max-w-[780px]">
          <Kicker>{t("kicker")}</Kicker>
          {/* Still a sentence someone would say out loud — which was the
              point of the original H1, and survives the rename. */}
          {/* Still a sentence someone would say out loud, which was the point
              of the original H1 and survives both the rename and the redesign.
              Not in the catalogue: it is the app's name said as a request, and
              a name stays as it is in every language (docs/glossary/fr.md). */}
          <h1 className="m-0 mb-[13.2px] text-[46px] leading-[0.98] text-ink">
            Pretty please print
          </h1>
          <p className="m-0 mb-[26.4px] text-[16.5px] leading-[1.5] text-ink-2 text-pretty">
            {t.rich("lead", {
              owner,
              mono: (chunks) => <span className="font-mono">{chunks}</span>,
            })}
          </p>
        </div>
        {catalog.length > 0 ? (
          // The form is a client component: its words are the `upload` group
          // and nothing else (src/i18n/client-groups.ts).
          <NextIntlClientProvider messages={formMessages} timeZone="UTC">
            <UploadForm
              owner={owner}
              catalog={catalog}
              benefits={benefits}
              importSources={sources}
            />
          </NextIntlClientProvider>
        ) : (
          <div className="max-w-[780px]">
            <Notice tone="warn">{t("noCatalog")}</Notice>
          </div>
        )}
      </main>
    </>
  );
}
