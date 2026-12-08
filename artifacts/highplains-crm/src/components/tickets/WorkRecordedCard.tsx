import { useTranslation } from "react-i18next";
import { Calendar, Camera, Check, Clock, Lock, Pencil } from "lucide-react";
import type { TicketWorkDto } from "@shared/schema";
import { formatCents } from "@/lib/hardscapeCatalog";
import { formatTicketDateField } from "@/lib/ticketDateFields";
import { calculateLaborTotalCents, calculateWorkLineExtendedCents } from "./RecordWorkDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

interface WorkRecordedCardProps {
  workData: TicketWorkDto | undefined;
  fallbackSummary?: string | null;
  fallbackInternalNotes?: string | null;
  fallbackRecommendations?: string | null;
  fallbackMaterialsUsed?: string | null;
  completionPhotoUrls: { key: string; url: string }[];
  canEdit: boolean;
  onEdit: () => void;
}

export function WorkRecordedCard({
  workData,
  fallbackSummary,
  fallbackInternalNotes,
  fallbackRecommendations,
  fallbackMaterialsUsed,
  completionPhotoUrls,
  canEdit,
  onEdit,
}: WorkRecordedCardProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;

  const workDate = workData?.workDate ?? null;
  const laborHours = workData?.laborHours ?? null;
  const rate = workData?.resolvedLaborRate ?? null;
  const lines = workData?.lines ?? [];
  const summary = workData?.summary ?? fallbackSummary ?? null;
  const internalNotes = workData?.internalNotes ?? fallbackInternalNotes ?? null;
  const recommendations = workData?.recommendations ?? fallbackRecommendations ?? null;
  const legacyMaterials = workData?.materialsUsedLegacy ?? fallbackMaterialsUsed ?? null;
  const locked = workData ? !workData.editable : false;

  const hoursNum = laborHours ? Number(laborHours) : 0;
  const hasLabor = !!laborHours && Number.isFinite(hoursNum) && hoursNum > 0;
  const laborTotalCents =
    hasLabor && rate && rate.source !== "unset" && rate.rateCents != null
      ? calculateLaborTotalCents(laborHours, rate.rateCents)
      : null;

  const lineAmounts = lines.map((line) => ({
    line,
    extendedCents: calculateWorkLineExtendedCents(line.quantity, line.unitPriceCents),
  }));
  const linesSum = lineAmounts.reduce((sum, item) => sum + (item.extendedCents ?? 0), 0);

  const canShowTotal =
    (hasLabor || lines.length > 0) &&
    (!hasLabor || laborTotalCents != null);
  const grandTotalCents = canShowTotal ? (laborTotalCents ?? 0) + linesSum : null;

  return (
    <Card data-testid="card-work-recorded" className="overflow-hidden">
      <div className="bg-emerald-700 dark:bg-emerald-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-white">
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex items-center gap-1.5 font-semibold text-sm">
            <Check className="w-4 h-4" />
            {t("recordWork.cardTitle")}
          </span>
          {workDate && (
            <span className="flex items-center gap-1 text-emerald-100 text-xs" data-testid="work-recorded-date">
              <Calendar className="w-3.5 h-3.5" />
              {formatTicketDateField(workDate)}
            </span>
          )}
          {hasLabor && (
            <span className="flex items-center gap-1 text-emerald-100 text-xs" data-testid="work-recorded-hours">
              <Clock className="w-3.5 h-3.5" />
              {hoursNum} {t("recordWork.hrsShort")}
            </span>
          )}
          {completionPhotoUrls.length > 0 && (
            <span className="flex items-center gap-1 text-emerald-100 text-xs" data-testid="work-recorded-photo-count">
              <Camera className="w-3.5 h-3.5" />
              {completionPhotoUrls.length}{" "}
              {completionPhotoUrls.length === 1 ? t("ticketDetail.photo") : t("ticketDetail.photos")}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {locked && (
            <Badge variant="secondary" className="text-xs gap-1" data-testid="badge-work-locked">
              <Lock className="w-3 h-3" />
              {t("recordWork.lockedInvoiceIssued")}
            </Badge>
          )}
          {canEdit && !locked && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onEdit}
              data-testid="button-edit-work-recorded"
              className="text-white hover:text-white hover:bg-white/15 h-7 px-2"
            >
              <Pencil className="w-3.5 h-3.5 mr-1" />
              {t("common.edit")}
            </Button>
          )}
        </div>
      </div>

      <CardContent className="pt-3.5 space-y-3.5">
        {/* Labor + Items breakdown */}
        {(hasLabor || lines.length > 0) && (
          <div className="rounded-md border divide-y text-sm">
            {hasLabor && (
              <div className="flex items-center justify-between gap-2 px-3 py-2" data-testid="work-recorded-labor-row">
                <div className="min-w-0">
                  <span className="font-medium">{rate?.label || t("recordWork.generalLabor")}</span>
                  <span className="text-xs text-muted-foreground ml-2">
                    {hoursNum} {t("recordWork.hrsShort")}
                    {rate && rate.source !== "unset" && rate.rateCents != null
                      ? ` × ${formatCents(rate.rateCents, lang)}/hr (${
                          rate.source === "contract"
                            ? t("recordWork.sourceSeasonRate")
                            : t("recordWork.sourceCompanyRateCard")
                        })`
                      : ` · ${t("recordWork.rateUnsetShort")}`}
                  </span>
                </div>
                <span className="font-medium tabular-nums shrink-0">
                  {laborTotalCents != null ? formatCents(laborTotalCents, lang) : "—"}
                </span>
              </div>
            )}

            {lineAmounts.map(({ line, extendedCents }) => (
              <div
                key={line.id}
                className="flex items-center justify-between gap-2 px-3 py-2"
                data-testid={`work-recorded-line-${line.id}`}
              >
                <div className="min-w-0">
                  <span className="font-medium">{line.name}</span>
                  <span className="text-xs text-muted-foreground ml-2">
                    {Number(line.quantity)} {line.unit} × {formatCents(line.unitPriceCents, lang)}
                  </span>
                </div>
                <span className="font-medium tabular-nums shrink-0">
                  {extendedCents != null ? formatCents(extendedCents, lang) : "—"}
                </span>
              </div>
            ))}

            {grandTotalCents != null && (
              <div
                className="flex items-center justify-between gap-2 px-3 py-2 bg-muted/30 font-semibold"
                data-testid="work-recorded-total"
              >
                <span>{t("recordWork.totalRecorded")}</span>
                <span className="tabular-nums">{formatCents(grandTotalCents, lang)}</span>
              </div>
            )}
          </div>
        )}

        {summary && (
          <div>
            <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">
              {t("recordWork.summaryForCustomer")}
            </p>
            <p className="text-sm whitespace-pre-wrap" data-testid="work-recorded-summary">
              {summary}
            </p>
          </div>
        )}

        {legacyMaterials && (
          <div data-testid="work-recorded-legacy-materials">
            <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">
              {t("recordWork.legacyMaterialsLabel")}
            </p>
            <p className="text-sm whitespace-pre-wrap text-muted-foreground">{legacyMaterials}</p>
          </div>
        )}

        {recommendations && (
          <div>
            <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">
              {t("ticketDetail.recommendations")}
            </p>
            <p className="text-sm whitespace-pre-wrap">{recommendations}</p>
          </div>
        )}

        {internalNotes && (
          <div>
            <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">
              {t("recordWork.internalNotes")}
            </p>
            <p className="text-sm whitespace-pre-wrap text-muted-foreground" data-testid="work-recorded-internal-notes">
              {internalNotes}
            </p>
          </div>
        )}

        {completionPhotoUrls.length > 0 && (
          <div>
            <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">
              {t("ticketDetail.completionPhotos")}
            </p>
            <div className="grid grid-cols-3 gap-1.5">
              {completionPhotoUrls.slice(0, 6).map((p) => (
                <a
                  key={p.key}
                  href={p.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid={`completion-photo-${p.key}`}
                >
                  <img src={p.url} alt="Site photo" className="w-full h-20 object-cover rounded-md border" />
                </a>
              ))}
            </div>
          </div>
        )}

        {!hasLabor && lines.length === 0 && !summary && !legacyMaterials && !internalNotes && completionPhotoUrls.length === 0 && (
          <p className="text-xs text-muted-foreground italic">{t("recordWork.noWorkRecordedYet")}</p>
        )}
      </CardContent>
    </Card>
  );
}
