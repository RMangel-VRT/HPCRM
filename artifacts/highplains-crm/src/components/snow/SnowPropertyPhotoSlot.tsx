import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertCircle } from "lucide-react";
import { Input } from "@/components/ui/input";
import { PhotoDropZone } from "@/components/photos/PhotoDropZone";
import { queryClient } from "@/lib/queryClient";
import { INVOICES_API } from "@/lib/invoices";
import { apiErrorText, snowJson } from "@/lib/snow";
import {
  formatSnowPhotoFileName,
  invalidateStorm,
  SNOW_PHOTO_CAPTION_MAX,
  SNOW_PHOTO_MAX_BYTES,
  type SnowStormPhoto,
} from "@/lib/snowRun";
import { cn } from "@/lib/utils";

interface SnowPropertyPhotoSlotProps {
  eventId: string;
  customerId: string;
  companyId: string | null;
  photo: SnowStormPhoto | null;
  canEdit: boolean;
  mode: "stop" | "check";
  testIdPrefix?: string;
}

export function SnowPropertyPhotoSlot({
  eventId,
  customerId,
  companyId,
  photo,
  canEdit,
  mode,
  testIdPrefix,
}: SnowPropertyPhotoSlotProps) {
  const { t } = useTranslation();
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const [captionDraft, setCaptionDraft] = useState(photo?.caption ?? "");
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  useEffect(() => {
    setCaptionDraft(photo?.caption ?? "");
  }, [photo?.id, photo?.caption]);

  const locked = !canEdit || !companyId || Boolean(photo?.invoiceIssued);
  const prefix = testIdPrefix ?? (mode === "stop" ? `stop-photo-${customerId}` : `check-photo-${customerId}`);

  async function uploadFile(file: File, onProgress: (percent: number) => void) {
    if (!companyId) return;
    setInlineError(null);
    if (file.size <= 0 || file.size > SNOW_PHOTO_MAX_BYTES) {
      throw new Error("That file isn't a photo we can attach. Use a JPG, PNG or iPhone (HEIC) photo.");
    }
    onProgress(15);
    let grant: { uploadUrl: string; uploadToken: string };
    try {
      grant = await snowJson<{ uploadUrl: string; uploadToken: string }>(
        "POST",
        `/api/snow-events/${encodeURIComponent(eventId)}/photos/upload-url`,
        companyId,
        {
          customerId,
          contentType: file.type || "application/octet-stream",
          size: file.size,
          originalFileName: file.name || "photo.jpg",
        },
      );
    } catch (err) {
      throw new Error(apiErrorText(err) || t("snow.photos.uploadFailed"));
    }

    onProgress(40);
    const putRes = await fetch(grant.uploadUrl, {
      method: "PUT",
      body: file,
      headers: { "Content-Type": file.type || "application/octet-stream" },
    });
    if (!putRes.ok) {
      throw new Error(t("snow.photos.uploadFailed"));
    }

    onProgress(75);
    try {
      await snowJson<SnowStormPhoto>(
        "POST",
        `/api/snow-events/${encodeURIComponent(eventId)}/photos`,
        companyId,
        {
          uploadToken: grant.uploadToken,
          originalFileName: file.name || "photo.jpg",
        },
      );
      onProgress(100);
      invalidateStorm(queryClient);
      void queryClient.invalidateQueries({ queryKey: [INVOICES_API] });
    } catch (err) {
      throw new Error(apiErrorText(err) || t("snow.photos.uploadFailed"));
    }
  }

  async function handleReplaceFile(file: File | undefined) {
    if (!file || locked) return;
    setBusy(true);
    setInlineError(null);
    try {
      await uploadFile(file, () => undefined);
    } catch (err) {
      setInlineError(err instanceof Error && err.message ? err.message : t("snow.photos.uploadFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveCaption() {
    if (!photo || locked || !companyId) return;
    const trimmed = captionDraft.trim() || null;
    if (trimmed === (photo.caption ?? null)) return;
    setBusy(true);
    setInlineError(null);
    try {
      await snowJson<SnowStormPhoto>(
        "PATCH",
        `/api/snow-events/${encodeURIComponent(eventId)}/photos/${encodeURIComponent(photo.id)}`,
        companyId,
        { caption: trimmed },
      );
      invalidateStorm(queryClient);
      void queryClient.invalidateQueries({ queryKey: [INVOICES_API] });
    } catch (err) {
      setCaptionDraft(photo.caption ?? "");
      setInlineError(apiErrorText(err) || t("snow.run.error"));
    } finally {
      setBusy(false);
    }
  }

  async function handleRemove() {
    if (!photo || locked || !companyId) return;
    setBusy(true);
    setInlineError(null);
    try {
      await snowJson(
        "DELETE",
        `/api/snow-events/${encodeURIComponent(eventId)}/photos/${encodeURIComponent(photo.id)}`,
        companyId,
      );
      invalidateStorm(queryClient);
      void queryClient.invalidateQueries({ queryKey: [INVOICES_API] });
    } catch (err) {
      setInlineError(apiErrorText(err) || t("snow.run.error"));
    } finally {
      setBusy(false);
    }
  }

  const displayFileName = formatSnowPhotoFileName(photo?.originalFileName);

  if (mode === "check") {
    if (!photo) {
      if (!canEdit) return null;
      return (
        <div className="mt-1.5" data-testid={prefix}>
          <PhotoDropZone
            variant="inline"
            multiple={false}
            disabled={locked || busy}
            label={t("snow.photos.checkDropLabel")}
            onUploadFile={uploadFile}
            testId={`${prefix}-dropzone`}
          />
        </div>
      );
    }

    return (
      <div
        className={cn(
          "mt-1.5 space-y-1 rounded-md border p-1.5 transition-colors",
          dragOver && !locked ? "border-primary bg-primary/10" : "border-border bg-muted/20",
        )}
        onDragOver={(e) => {
          if (locked) return;
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (!locked) void handleReplaceFile(e.dataTransfer.files?.[0]);
        }}
        data-testid={prefix}
      >
        <input
          ref={replaceInputRef}
          type="file"
          hidden
          accept="image/*,.heic,.heif"
          disabled={locked || busy}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            void handleReplaceFile(file);
          }}
          data-testid={`${prefix}-replace-input`}
        />
        <div className="flex items-center gap-2">
          <img
            src={photo.url}
            alt={photo.caption || t("snow.photos.title")}
            className="h-8 w-11 shrink-0 rounded border object-cover"
            data-testid={`${prefix}-thumb`}
          />
          <div className="min-w-0 flex-1 text-xs">
            {displayFileName && (
              <div className="truncate text-[11px] text-muted-foreground" data-testid={`${prefix}-filename`}>
                {displayFileName}
              </div>
            )}
            <div className="flex items-center gap-2">
              {!locked ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline disabled:opacity-50"
                    onClick={() => replaceInputRef.current?.click()}
                    data-testid={`${prefix}-replace`}
                  >
                    {t("snow.photos.replace")}
                  </button>
                  <span className="text-muted-foreground">·</span>
                  <button
                    type="button"
                    disabled={busy}
                    className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline disabled:opacity-50"
                    onClick={() => void handleRemove()}
                    data-testid={`${prefix}-remove`}
                  >
                    {t("snow.photos.remove")}
                  </button>
                </>
              ) : (
                photo.invoiceIssued && (
                  <span className="text-[11px] text-muted-foreground">{t("snow.photos.invoiceIssuedLocked")}</span>
                )
              )}
            </div>
          </div>
        </div>
        {inlineError && (
          <div className="flex items-start gap-1 text-[11px] text-destructive" role="alert" data-testid={`${prefix}-error`}>
            <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
            <span>{inlineError}</span>
          </div>
        )}
      </div>
    );
  }

  // mode === "stop" (Step 2 stop card)
  return (
    <div className="pt-2 border-t border-dashed space-y-1.5" data-testid={prefix}>
      <div className="text-[11px] font-semibold text-foreground">{t("snow.photos.title")}</div>
      {!photo ? (
        <PhotoDropZone
          variant="compact"
          multiple={false}
          disabled={locked || busy}
          hint={t("snow.photos.optionalHint")}
          onUploadFile={uploadFile}
          testId={`${prefix}-dropzone`}
        />
      ) : (
        <div
          className={cn(
            "rounded-md border p-2 space-y-1.5 transition-colors",
            dragOver && !locked ? "border-primary bg-primary/10" : "border-border bg-muted/20",
          )}
          onDragOver={(e) => {
            if (locked) return;
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (!locked) void handleReplaceFile(e.dataTransfer.files?.[0]);
          }}
        >
          <input
            ref={replaceInputRef}
            type="file"
            hidden
            accept="image/*,.heic,.heif"
            disabled={locked || busy}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              void handleReplaceFile(file);
            }}
            data-testid={`${prefix}-replace-input`}
          />
          <div className="flex items-start gap-2.5">
            <img
              src={photo.url}
              alt={photo.caption || t("snow.photos.title")}
              className="h-14 w-20 shrink-0 rounded border object-cover"
              data-testid={`${prefix}-thumb`}
            />
            <div className="min-w-0 flex-1 space-y-1">
              {!locked ? (
                <Input
                  value={captionDraft}
                  maxLength={SNOW_PHOTO_CAPTION_MAX}
                  disabled={busy}
                  placeholder={t("snow.photos.captionPlaceholder")}
                  className="h-7 px-2 text-xs"
                  onChange={(e) => setCaptionDraft(e.target.value)}
                  onBlur={() => void handleSaveCaption()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
                    if (e.key === "Escape") { e.preventDefault(); setCaptionDraft(photo.caption ?? ""); e.currentTarget.blur(); }
                  }}
                  data-testid={`${prefix}-caption`}
                />
              ) : (
                photo.caption && (
                  <div className="text-xs text-foreground break-words" data-testid={`${prefix}-caption`}>
                    {photo.caption}
                  </div>
                )
              )}
              {displayFileName && (
                <div className="truncate text-[11px] text-muted-foreground" data-testid={`${prefix}-filename`}>
                  {displayFileName}
                </div>
              )}
              <div className="flex items-center gap-2 text-xs">
                {!locked ? (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      className="font-medium text-blue-700 dark:text-blue-400 hover:underline disabled:opacity-50"
                      onClick={() => replaceInputRef.current?.click()}
                      data-testid={`${prefix}-replace`}
                    >
                      {t("snow.photos.replace")}
                    </button>
                    <span className="text-muted-foreground">·</span>
                    <button
                      type="button"
                      disabled={busy}
                      className="font-medium text-blue-700 dark:text-blue-400 hover:underline disabled:opacity-50"
                      onClick={() => void handleRemove()}
                      data-testid={`${prefix}-remove`}
                    >
                      {t("snow.photos.remove")}
                    </button>
                  </>
                ) : (
                  photo.invoiceIssued && (
                    <span className="text-[11px] text-muted-foreground">{t("snow.photos.invoiceIssuedLocked")}</span>
                  )
                )}
              </div>
            </div>
          </div>
          {inlineError && (
            <div className="flex items-start gap-1 text-[11px] text-destructive" role="alert" data-testid={`${prefix}-error`}>
              <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
              <span>{inlineError}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
