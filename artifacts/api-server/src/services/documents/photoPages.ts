import { escapeHtml as e } from "./layout";
import { safeExhibitImage } from "./exhibitImage";

export interface DocumentPhotoItem {
  caption: string | null;
  dataUri: string;
}

/** Shared two-per-page trailing "Photos" pages fragment used by both estimates and invoices. */
export function documentPhotosFragment(photos: DocumentPhotoItem[]): string {
  return Array.from({ length: Math.ceil(photos.length / 2) }, (_, page) =>
    `<section class="content estimate-photo-page"><h2>${page ? "Photos (continued)" : "Photos"}</h2>${photos.slice(page * 2, page * 2 + 2).map(photo =>
      `<figure class="keep">${photo.caption ? `<figcaption>${e(photo.caption.replace(/\s+/g, " "))}</figcaption>` : ""}<img alt="" src="${safeExhibitImage(photo.dataUri) ?? ""}"></figure>`).join("")}</section>`).join("");
}

export const documentPhotoPagesCss = `.estimate-photo-page{break-before:page}
  .estimate-photo-page figure{height:375px;margin:0 0 18px;display:flex;flex-direction:column}
  .estimate-photo-page figcaption{margin-bottom:8px;overflow-wrap:anywhere;flex:none}
  .estimate-photo-page img{display:block;width:100%;object-fit:contain;min-height:0;flex:1;height:0}`;
