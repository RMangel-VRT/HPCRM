import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, rectSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { AlertTriangle, GripVertical, ImagePlus, LayoutList, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { companyHeaders } from "@/lib/hardscapeCatalog";
import { PhotoDropZone } from "@/components/photos/PhotoDropZone";
import {
  INVOICES_API,
  invoiceErrorMessage,
  invoiceGet,
  invoiceKeys,
  invoiceSend,
  useCompanyGuard,
} from "@/lib/invoices";
import {
  INVOICE_PHOTO_CAPTION_MAX,
  INVOICE_PHOTO_MAX_BYTES,
  type InvoiceAvailablePhotoDto,
  type InvoicePhotoDto,
  type InvoicePhotosResponseDto,
  type InvoicePrefix,
} from "@shared/schema";

interface InvoicePhotosCardProps {
  invoiceId: string;
  invoicePrefix: InvoicePrefix;
  companyId: string;
  userId: string;
  editable: boolean;
}

function extractServerErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  const m = /^\d{3}: ([\s\S]*)$/.exec(err.message);
  if (m) {
    try {
      const body = JSON.parse(m[1]) as { message?: string };
      if (typeof body.message === "string" && body.message.trim()) return body.message.trim();
    } catch {
      /* plain text */
    }
  }
  return err.message || fallback;
}

export function InvoiceAvailablePhotosDialog({
  open,
  onOpenChange,
  available,
  isStorm,
  attaching,
  onAttach,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  available: InvoiceAvailablePhotoDto[];
  isStorm: boolean;
  attaching: boolean;
  onAttach: (items: InvoiceAvailablePhotoDto[]) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!open) setSelected(new Set());
  }, [open]);

  const keyOf = (item: InvoiceAvailablePhotoDto) => `${item.sourceType}:${item.sourceRef}`;
  const toggle = (item: InvoiceAvailablePhotoDto) => {
    const key = keyOf(item);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const chosen = available.filter((a) => selected.has(keyOf(a)));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] max-w-2xl overflow-y-auto" data-testid="dialog-available-invoice-photos">
        <DialogHeader>
          <DialogTitle>
            {t(isStorm ? "invoiceCenter.photos.fromStorm" : "invoiceCenter.photos.fromJob")}
          </DialogTitle>
          <DialogDescription>{t("invoiceCenter.photos.pickerDescription")}</DialogDescription>
        </DialogHeader>
        {available.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {t("invoiceCenter.photos.noneAvailable")}
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" data-testid="grid-available-invoice-photos">
            {available.map((item) => {
              const key = keyOf(item);
              const checked = selected.has(key);
              return (
                <label
                  key={key}
                  className={cn(
                    "relative cursor-pointer overflow-hidden rounded-md border bg-card transition-colors",
                    checked ? "border-primary ring-2 ring-primary/30" : "hover:border-primary/50",
                  )}
                  data-testid={`available-photo-${item.sourceRef}`}
                >
                  <div className="relative aspect-[4/3] bg-muted">
                    <img
                      src={item.url}
                      alt={item.label}
                      className="h-full w-full object-cover"
                      loading="lazy"
                    />
                    <div className="absolute left-2 top-2 rounded bg-background/95 p-0.5">
                      <Checkbox
                        checked={checked}
                        disabled={attaching}
                        onCheckedChange={() => toggle(item)}
                        data-testid={`checkbox-available-photo-${item.sourceRef}`}
                      />
                    </div>
                  </div>
                  <div className="px-2 py-1.5 text-xs text-muted-foreground truncate">
                    {item.label}
                  </div>
                </label>
              );
            })}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" size="sm" disabled={attaching} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            size="sm"
            disabled={attaching || chosen.length === 0}
            onClick={async () => {
              await onAttach(chosen);
              onOpenChange(false);
            }}
            data-testid="button-confirm-attach-photos"
          >
            {t("invoiceCenter.photos.addSelected", { count: chosen.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function InvoicePhotoTile({
  photo,
  index,
  editable,
  disabled,
  onCaption,
  onToggleMemo,
  onRemove,
}: {
  photo: InvoicePhotoDto;
  index: number;
  editable: boolean;
  disabled: boolean;
  onCaption: (photoId: string, caption: string | null) => Promise<void>;
  onToggleMemo: (photoId: string, nextMemo: boolean) => Promise<void>;
  onRemove: (photoId: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [imgBroken, setImgBroken] = useState(false);
  const [caption, setCaption] = useState(photo.caption ?? "");
  const focusedRef = useRef(false);
  useEffect(() => {
    if (!focusedRef.current) setCaption(photo.caption ?? "");
  }, [photo.caption]);

  const { setNodeRef, setActivatorNodeRef, transform, transition, attributes, listeners, isDragging } =
    useSortable({ id: photo.id, disabled: !editable || disabled });

  const isMemo = photo.placement === "memo";
  const missing = !photo.available || imgBroken;

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        "relative flex min-w-0 flex-col overflow-hidden rounded-md border bg-card",
        isDragging && "z-10 shadow-lg",
        isMemo && "border-primary/60",
      )}
      data-testid={`invoice-photo-${photo.id}`}
    >
      <div className="relative aspect-[4/3] bg-muted">
        {missing ? (
          <div
            className="flex h-full flex-col items-center justify-center gap-1 p-3 text-center text-xs text-muted-foreground"
            data-testid={`invoice-photo-missing-${photo.id}`}
          >
            <AlertTriangle className="h-4 w-4 text-amber-600" aria-hidden />
            <span>{t("invoiceCenter.photos.unavailable")}</span>
          </div>
        ) : (
          <img
            src={photo.url}
            alt={photo.caption || t("invoiceCenter.photos.photoNumber", { number: index + 1 })}
            className="h-full w-full object-cover"
            loading="lazy"
            draggable={false}
            onError={() => setImgBroken(true)}
            data-testid={`img-invoice-photo-${photo.id}`}
          />
        )}
        <span
          className={cn(
            "absolute left-2 top-2 rounded px-1.5 py-0.5 text-[11px] font-semibold",
            isMemo
              ? "bg-primary text-primary-foreground"
              : "bg-background/95 text-foreground tabular-nums",
          )}
          data-testid={`badge-invoice-photo-${photo.id}`}
        >
          {isMemo ? t("invoiceCenter.photos.besideSummaryBadge") : index + 1}
        </span>
        {editable && (
          <div className="absolute right-1 top-1 flex gap-1">
            <Button
              type="button"
              variant="secondary"
              size="icon"
              className="h-7 w-7 touch-none cursor-grab"
              ref={setActivatorNodeRef}
              {...attributes}
              {...listeners}
              disabled={disabled}
              aria-label={t("invoiceCenter.photos.reorder", { number: index + 1 })}
              data-testid={`button-drag-invoice-photo-${photo.id}`}
            >
              <GripVertical className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="icon"
              className="h-7 w-7"
              disabled={disabled}
              aria-label={t("invoiceCenter.photos.remove", { number: index + 1 })}
              onClick={() => void onRemove(photo.id)}
              data-testid={`button-remove-invoice-photo-${photo.id}`}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-1.5 p-2">
        {editable ? (
          <>
            <Input
              value={caption}
              disabled={disabled}
              maxLength={INVOICE_PHOTO_CAPTION_MAX}
              placeholder={t("invoiceCenter.photos.captionPlaceholder")}
              aria-label={t("invoiceCenter.photos.captionFor", { number: index + 1 })}
              className="h-7 px-2 text-xs"
              onFocus={() => { focusedRef.current = true; }}
              onChange={(e) => setCaption(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
                if (e.key === "Escape") { e.preventDefault(); setCaption(photo.caption ?? ""); e.currentTarget.blur(); }
              }}
              onBlur={() => {
                focusedRef.current = false;
                const trimmed = caption.trim() || null;
                if (trimmed !== (photo.caption ?? null)) {
                  void onCaption(photo.id, trimmed);
                }
              }}
              data-testid={`input-invoice-photo-caption-${photo.id}`}
            />
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground">
              <Checkbox
                checked={isMemo}
                disabled={disabled}
                onCheckedChange={(v) => void onToggleMemo(photo.id, v === true)}
                data-testid={`checkbox-memo-photo-${photo.id}`}
              />
              <LayoutList className="h-3 w-3 shrink-0" aria-hidden />
              <span>{t("invoiceCenter.photos.showBesideSummary")}</span>
            </label>
          </>
        ) : (
          photo.caption && (
            <p className="break-words text-xs text-foreground" data-testid={`text-invoice-photo-caption-${photo.id}`}>
              {photo.caption}
            </p>
          )
        )}
      </div>
    </li>
  );
}

export function InvoicePhotosCard({
  invoiceId,
  invoicePrefix,
  companyId,
  userId,
  editable,
}: InvoicePhotosCardProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const sameCompany = useCompanyGuard(companyId);
  const base = `${INVOICES_API}/${encodeURIComponent(invoiceId)}/photos`;
  const photosKey = invoiceKeys.photos(companyId, userId, invoiceId);

  const q = useQuery<InvoicePhotosResponseDto>({
    queryKey: photosKey,
    queryFn: ({ signal }) => invoiceGet<InvoicePhotosResponseDto>(base, companyId, signal),
    enabled: !!companyId && !!invoiceId,
    refetchOnMount: true,
  });

  const [mutating, setMutating] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor),
  );

  const photos = q.data?.photos ?? [];
  const available = q.data?.available ?? [];
  const missingCount = q.data?.missingCount ?? 0;
  const isStorm =
    invoicePrefix === "SN" ||
    (available.length > 0 && available.every((a) => a.sourceType === "snow_storm_photo"));

  // On read-only invoices with no photos, show an understated empty card only if loaded
  if (!editable && !q.isLoading && photos.length === 0) {
    return null;
  }

  function applyResult(captured: string, data: InvoicePhotosResponseDto) {
    if (!sameCompany(captured)) return;
    queryClient.setQueryData(photosKey, data);
    void queryClient.invalidateQueries({ queryKey: invoiceKeys.events(captured, userId, invoiceId) });
    void queryClient.invalidateQueries({ queryKey: invoiceKeys.detail(captured, userId, invoiceId) });
  }

  async function handleUploadFile(file: File, onProgress: (pct: number) => void) {
    const captured = companyId;
    if (file.size <= 0 || file.size > INVOICE_PHOTO_MAX_BYTES) {
      throw new Error(t("invoiceCenter.photos.invalidFile"));
    }
    onProgress(15);
    let grant: { uploadUrl: string; uploadToken: string };
    try {
      grant = await invoiceSend<{ uploadUrl: string; uploadToken: string }>(
        "POST",
        `${base}/upload-url`,
        captured,
        {
          filename: file.name || "photo.jpg",
          mimeType: file.type || "application/octet-stream",
          fileSize: file.size,
        },
      );
    } catch (err) {
      throw new Error(extractServerErrorMessage(err, t("photos.dropZone.uploadFailed")));
    }

    onProgress(40);
    const putRes = await fetch(grant.uploadUrl, {
      method: "PUT",
      body: file,
      headers: { "Content-Type": file.type || "application/octet-stream" },
    });
    if (!putRes.ok) {
      throw new Error(t("photos.dropZone.uploadFailed"));
    }

    onProgress(75);
    try {
      const res = await apiRequest("POST", base, { uploadToken: grant.uploadToken }, {
        headers: companyHeaders(captured),
      });
      const updated = (await res.json()) as InvoicePhotosResponseDto;
      onProgress(100);
      applyResult(captured, updated);
    } catch (err) {
      throw new Error(extractServerErrorMessage(err, t("photos.dropZone.uploadFailed")));
    }
  }

  async function handleAttachMany(items: InvoiceAvailablePhotoDto[]) {
    const captured = companyId;
    setMutating(true);
    try {
      let latest: InvoicePhotosResponseDto | null = null;
      for (const item of items) {
        latest = await invoiceSend<InvoicePhotosResponseDto>("POST", `${base}/attach`, captured, {
          sourceType: item.sourceType,
          sourceRef: item.sourceRef,
        });
      }
      if (latest) applyResult(captured, latest);
    } catch (err) {
      if (sameCompany(captured)) {
        toast({ title: invoiceErrorMessage(err, t, invoicePrefix), variant: "destructive" });
      }
    } finally {
      if (sameCompany(captured)) setMutating(false);
    }
  }

  async function handleCaption(photoId: string, caption: string | null) {
    const captured = companyId;
    setMutating(true);
    try {
      const updated = await invoiceSend<InvoicePhotosResponseDto>(
        "PATCH",
        `${base}/${encodeURIComponent(photoId)}`,
        captured,
        { caption },
      );
      applyResult(captured, updated);
    } catch (err) {
      if (sameCompany(captured)) {
        toast({ title: invoiceErrorMessage(err, t, invoicePrefix), variant: "destructive" });
      }
    } finally {
      if (sameCompany(captured)) setMutating(false);
    }
  }

  async function handleToggleMemo(photoId: string, nextMemo: boolean) {
    const captured = companyId;
    setMutating(true);
    try {
      const updated = await invoiceSend<InvoicePhotosResponseDto>(
        "PATCH",
        `${base}/${encodeURIComponent(photoId)}`,
        captured,
        { placement: nextMemo ? "memo" : "pages" },
      );
      applyResult(captured, updated);
    } catch (err) {
      if (sameCompany(captured)) {
        toast({ title: invoiceErrorMessage(err, t, invoicePrefix), variant: "destructive" });
      }
    } finally {
      if (sameCompany(captured)) setMutating(false);
    }
  }

  async function handleRemove(photoId: string) {
    const captured = companyId;
    setMutating(true);
    try {
      const updated = await invoiceSend<InvoicePhotosResponseDto>(
        "DELETE",
        `${base}/${encodeURIComponent(photoId)}`,
        captured,
      );
      applyResult(captured, updated);
    } catch (err) {
      if (sameCompany(captured)) {
        toast({ title: invoiceErrorMessage(err, t, invoicePrefix), variant: "destructive" });
      }
    } finally {
      if (sameCompany(captured)) setMutating(false);
    }
  }

  async function handleDragEnd({ active, over }: DragEndEvent) {
    if (!editable || mutating || !over || active.id === over.id) return;
    const from = photos.findIndex((p) => p.id === active.id);
    const to = photos.findIndex((p) => p.id === over.id);
    if (from < 0 || to < 0) return;
    const nextOrder = arrayMove(photos, from, to).map((p) => p.id);
    const captured = companyId;
    setMutating(true);
    try {
      const updated = await invoiceSend<InvoicePhotosResponseDto>("PUT", `${base}/order`, captured, {
        photoIds: nextOrder,
      });
      applyResult(captured, updated);
    } catch (err) {
      if (sameCompany(captured)) {
        toast({ title: invoiceErrorMessage(err, t, invoicePrefix), variant: "destructive" });
      }
    } finally {
      if (sameCompany(captured)) setMutating(false);
    }
  }

  return (
    <section className="rounded-md border bg-card p-4 space-y-3" data-testid="card-invoice-photos">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">{t("invoiceCenter.photos.title")}</h2>
          <p className="text-xs text-muted-foreground">{t("invoiceCenter.photos.description")}</p>
        </div>
        {editable && available.length > 0 && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={mutating}
            onClick={() => setPickerOpen(true)}
            data-testid="button-open-available-photos"
          >
            <ImagePlus className="mr-1.5 h-3.5 w-3.5" />
            {t(isStorm ? "invoiceCenter.photos.fromStormCount" : "invoiceCenter.photos.fromJobCount", {
              count: available.length,
            })}
          </Button>
        )}
      </div>

      {editable && missingCount > 0 && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
          data-testid="banner-missing-invoice-photos"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>{t("invoiceCenter.photos.missingWarning", { count: missingCount })}</span>
        </div>
      )}

      {editable && (
        <PhotoDropZone
          multiple
          disabled={mutating}
          onUploadFile={handleUploadFile}
          testId="invoice-photo-drop-zone"
        />
      )}

      {photos.length > 0 && (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(e) => void handleDragEnd(e)}>
          <SortableContext items={photos.map((p) => p.id)} strategy={rectSortingStrategy}>
            <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3" data-testid="list-invoice-photos">
              {photos.map((photo, index) => (
                <InvoicePhotoTile
                  key={photo.id}
                  photo={photo}
                  index={index}
                  editable={editable}
                  disabled={mutating}
                  onCaption={handleCaption}
                  onToggleMemo={handleToggleMemo}
                  onRemove={handleRemove}
                />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      )}

      {editable && (
        <InvoiceAvailablePhotosDialog
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          available={available}
          isStorm={isStorm}
          attaching={mutating}
          onAttach={handleAttachMany}
        />
      )}
    </section>
  );
}
