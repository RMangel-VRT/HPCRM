import type { InvoiceDocumentModel } from "../invoicePdf";
import { displayDate, quantity, documentHtml, escapeHtml as e, firstHeader, keyFigureBox, money, multiline, tableHead } from "./layout";
import { safeExhibitImage } from "./exhibitImage";
import { documentPhotoPagesCss, documentPhotosFragment } from "./photoPages";

const invoicePhotoCss = `<style>
  .memo-with-photo{display:grid;grid-template-columns:1fr 2.2in;gap:14px;align-items:start}
  .memo-photo{margin:0;width:2.2in}
  .memo-photo img{display:block;width:2.2in;max-height:1.7in;object-fit:cover;border-radius:3px}
  .memo-photo figcaption{margin-top:4px;font-size:8.5pt;color:#4f5a53;overflow-wrap:anywhere}
  ${documentPhotoPagesCss}
</style>`;

export function invoiceDocumentHtml(m: InvoiceDocumentModel, attachments = true): string {
  const preTax = m.preTaxTotalCents ?? m.subtotalCents;
  const discountRows = (m.discounts ?? []).map(d => `<div class="pair" data-discount="${d.kind}"><span>${e(d.label)}${d.displayValue ? ` (${e(d.displayValue)})` : ""}</span><span>−${money(d.cents)}</span></div>`).join("");
  const surchargeRow = m.fuelSurcharge && m.fuelSurcharge.cents > 0
    ? `<div class="pair" data-surcharge="fuel"><span>${e(m.fuelSurcharge.label)}</span><span>+${money(m.fuelSurcharge.cents, true)}</span></div>` : "";
  const header = firstHeader({ title: "Invoice", number: `No. ${m.number}${m.revision > 0 ? ` · Rev ${m.revision}` : ""}`,
     dateLine: `${displayDate(m.documentDate)}${m.termsLabel ? ` · ${m.termsLabel}` : ""}`, draft: m.draft, settings: m.companyDocument });
  const columns = `<div class="columns"><div><div class="label">Bill to</div><strong>${e(m.customerName)}</strong><div class="secondary">${multiline(m.customerAddress)}</div></div><div><div class="label">Work location</div>${m.workLocation ? multiline(m.workLocation) : "—"}${m.poNumber ? `<div class="label" style="margin-top:12px">PO number</div>${e(m.poNumber)}` : ""}</div>
     ${keyFigureBox(m.draft ? "Subtotal before tax" : "Amount due", m.draft ? preTax : m.balanceCents ?? m.totalCents ?? preTax, m.draft ? "Sales tax calculated by QuickBooks" : m.dueDate ? `Due ${displayDate(m.dueDate)}` : "")}</div>`;
  const rows = m.groups.map(group => `<tbody>${group.lines.map((line, i) => {
    const unpriced = line.quantity === null || line.rateCents === null || line.amountCents === null;
     return `<tr data-line data-category="${e(group.label)}" class="${i === group.lines.length - 1 ? "group-end" : ""}"><td style="font-weight:700;color:#37443D">${i === 0 ? e(group.label) : ""}</td><td>${multiline(line.description)}${line.detail ? `<div class="secondary">${multiline(line.detail)}</div>` : ""}</td><td class="num">${line.quantity === null ? "—" : e(quantity(line.quantity))}</td><td class="num">${e(line.unit)}</td><td class="num">${unpriced ? "—" : money(line.rateCents!)}</td><td class="num">${unpriced ? "—" : money(line.amountCents!)}</td></tr>`;
  }).join("")}${m.sectioned ? `<tr data-section-total><td colspan="5" class="num">${e(group.label)} total</td><td class="num">${money(Number(group.lines.reduce((s, l) => s + BigInt(l.amountCents ?? 0), 0n)))}</td></tr>` : ""}</tbody>`).join("");
  const payment = m.companyDocument.paymentInstructions.replaceAll("{company name}", () => m.companyName);
  const final = `<div class="final keep" data-totals><div class="final-grid"><div>${payment || m.companyDocument.remitTo ? `<h2>How to pay</h2>${payment ? `<div class="boilerplate">${multiline(payment)}</div>` : ""}` : ""}</div>
     <div><div class="pair"><span>Subtotal</span><span>${money(m.subtotalCents, true)}</span></div>${discountRows}${surchargeRow}<div class="pair secondary"><span>Sales tax</span><span>${m.draft ? "Calculated by QuickBooks" : m.taxCents === null ? "—" : money(m.taxCents, true)}</span></div><div class="pair total"><span>${m.draft ? "Subtotal before tax" : "Amount due"}</span><span>${money(m.draft ? preTax : m.balanceCents ?? m.totalCents ?? preTax, true)}</span></div></div></div>${m.companyDocument.remitTo ? `<div class="remit">Mail to: ${e(m.companyDocument.remitTo.split(/\r?\n/).map(s => s.trim()).filter(Boolean).join(", "))}</div>` : ""}<div class="mountain-space"></div></div>`;

  const memoPhotoUri = safeExhibitImage(m.memoPhoto?.dataUri);
  const pagePhotos = m.pagePhotos ?? [];
  const hasAnyPhotos = Boolean(memoPhotoUri) || pagePhotos.length > 0;
  const memoHtml = memoPhotoUri
    ? `<div class="memo memo-with-photo" data-memo-photo><div><strong>${e(m.title)}</strong>${m.memo ? `<div>${multiline(m.memo)}</div>` : ""}</div><figure class="memo-photo"><img alt="" src="${memoPhotoUri}">${m.memoPhoto?.caption ? `<figcaption>${e(m.memoPhoto.caption.replace(/\s+/g, " "))}</figcaption>` : ""}</figure></div>`
    : `<div class="memo"><strong>${e(m.title)}</strong>${m.memo ? `<div>${multiline(m.memo)}</div>` : ""}</div>`;
  const trailingPhotos = attachments && pagePhotos.length > 0 ? documentPhotosFragment(pagePhotos) : "";

  return documentHtml(`${hasAnyPhotos ? invoicePhotoCss : ""}${header}<main class="content invoice-content">${columns}${memoHtml}<table data-pricing>${tableHead([m.sectioned ? "Section" : "Category", "Description", "Qty", "Unit", "Rate", "Amount"], [20, 33, 9, 10, 13, 15])}${rows}</table>${final}</main>${trailingPhotos}`);
}
