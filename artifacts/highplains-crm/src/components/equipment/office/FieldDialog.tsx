import { useState } from "react";
import { format } from "date-fns";
import { Plus, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { DatePickerField } from "@/components/DatePickerField";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { parseCents, parseNumber } from "@/lib/shop";

export interface FieldDef {
  key: string;
  label: string;
  kind?: "text" | "number" | "money" | "date" | "select" | "textarea" | "check" | "specs";
  options?: { value: string; label: string }[];
  required?: boolean;
  help?: string;
}

type Draft = string | boolean | [string, string][];

function toDraft(field: FieldDef, value: unknown): Draft {
  if (field.kind === "check") return value === true;
  if (field.kind === "specs") return Object.entries((value ?? {}) as Record<string, string>);
  if (value === null || value === undefined) return "";
  if (field.kind === "money") return String(Number(value) / 100);
  if (field.kind === "date") return String(value).slice(0, 10);
  return String(value);
}

/** The value to send, or undefined when what was typed cannot be read. */
function fromDraft(field: FieldDef, draft: Draft): unknown {
  if (field.kind === "check") return draft;
  if (field.kind === "specs") {
    const rows = (draft as [string, string][]).filter(([key]) => key.trim());
    return rows.length ? Object.fromEntries(rows) : null;
  }
  const value = (draft as string).trim();
  if (field.kind === "number" || field.kind === "money") {
    const number = field.kind === "money" ? parseCents(value) : parseNumber(value);
    return number === null ? null : Number.isFinite(number) && number >= 0 ? number : undefined;
  }
  return value || null;
}

export interface FieldDialogProps {
  title: string;
  fields: FieldDef[];
  initial: object;
  saving: boolean;
  onClose: () => void;
  /** Receives only the fields that changed. */
  onSave: (changes: Record<string, unknown>) => void;
}

/** A small edit dialog for one card's own fields. Mount it only while open. */
export function FieldDialog({ title, fields, initial, saving, onClose, onSave }: FieldDialogProps) {
  const { t } = useTranslation();
  const source = initial as Record<string, unknown>;
  const [start] = useState(() => Object.fromEntries(fields.map(f => [f.key, toDraft(f, source[f.key])])));
  const [draft, setDraft] = useState<Record<string, Draft>>(start);
  const set = (key: string, value: Draft) => setDraft(current => ({ ...current, [key]: value }));
  const invalid = fields.filter(f => fromDraft(f, draft[f.key]) === undefined
    || (f.required && !String(draft[f.key]).trim())).map(f => f.key);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (invalid.length) return;
    const changes = Object.fromEntries(fields
      .filter(f => JSON.stringify(draft[f.key]) !== JSON.stringify(start[f.key]))
      .map(f => [f.key, fromDraft(f, draft[f.key])]));
    if (Object.keys(changes).length) onSave(changes); else onClose();
  };

  const control = (field: FieldDef) => {
    const id = `field-${field.key}`;
    const value = draft[field.key];
    switch (field.kind) {
      case "check":
        return <input id={id} type="checkbox" className="h-5 w-5" checked={value as boolean}
          onChange={e => set(field.key, e.target.checked)} data-testid={id} />;
      case "textarea":
        return <Textarea id={id} rows={3} value={value as string} onChange={e => set(field.key, e.target.value)} data-testid={id} />;
      case "date":
        return <DatePickerField value={value ? new Date(`${value}T00:00:00`) : undefined} placeholder={field.label}
          onChange={date => set(field.key, date ? format(date, "yyyy-MM-dd") : "")} data-testid={id} />;
      case "select":
        return (
          <Select value={(value as string) || "none"} onValueChange={v => set(field.key, v === "none" ? "" : v)}>
            <SelectTrigger id={id} data-testid={id}><SelectValue /></SelectTrigger>
            <SelectContent>
              {field.options!.map(option => (
                <SelectItem key={option.value || "none"} value={option.value || "none"}>{option.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        );
      case "specs": {
        const rows = value as [string, string][];
        const change = (index: number, part: 0 | 1, text: string) => set(field.key,
          rows.map((row, i) => i === index ? (part === 0 ? [text, row[1]] : [row[0], text]) : row));
        return (
          <div className="space-y-2">
            {rows.map(([name, detail], index) => (
              <div key={index} className="flex items-center gap-2">
                <Input aria-label={t("common.name")} placeholder={t("common.name")} value={name} onChange={e => change(index, 0, e.target.value)} />
                <Input aria-label={t("common.details")} placeholder={t("common.details")} value={detail} onChange={e => change(index, 1, e.target.value)} />
                <Button type="button" variant="ghost" size="icon" aria-label={t("common.delete")}
                  onClick={() => set(field.key, rows.filter((_, i) => i !== index))}><X className="h-4 w-4" /></Button>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={() => set(field.key, [...rows, ["", ""]])}>
              <Plus className="mr-2 h-4 w-4" />{t("common.add")}
            </Button>
          </div>
        );
      }
      default:
        return <Input id={id} value={value as string} onChange={e => set(field.key, e.target.value)}
          inputMode={field.kind ? "decimal" : undefined} aria-invalid={invalid.includes(field.key)} data-testid={id} />;
    }
  };

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <form className="space-y-4" onSubmit={submit}>
          <div className="grid gap-3 sm:grid-cols-2">
            {fields.map(field => (
              <div key={field.key} className={field.kind === "textarea" || field.kind === "specs" ? "space-y-1.5 sm:col-span-2" : "space-y-1.5"}>
                <Label htmlFor={`field-${field.key}`} className="block">{field.label}</Label>
                {control(field)}
                {field.help && <p className="text-xs text-muted-foreground">{field.help}</p>}
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={saving || invalid.length > 0} data-testid="button-save-fields">{t("common.save")}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
