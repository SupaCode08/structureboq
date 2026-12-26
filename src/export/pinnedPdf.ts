/**
 * Zero-dependency Pinned PDF exporter.
 * Draws color-coded member pins (tag badges + bounding boxes) onto each drawing page
 * and packages them into a valid multi-page PDF-1.4 using native JPEG DCTDecode streams.
 */
import type { CalculatedQuantity } from '../engine/qsEngine';

export interface JpegPdfPage {
  jpeg: Uint8Array;
  widthPx: number;
  heightPx: number;
}

const enc = new TextEncoder();

/** Assemble JPEG images into a valid multi-page PDF-1.4 binary (zero external deps). */
export function buildPdfFromJpegs(pages: JpegPdfPage[]): Uint8Array {
  if (!pages.length) throw new Error('ไม่มีหน้าแบบสำหรับสร้าง Pinned PDF');

  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let pos = 0;
  const push = (u8: Uint8Array) => { chunks.push(u8); pos += u8.length; };
  const pushStr = (s: string) => push(enc.encode(s));

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  const pageObjIds: number[] = [];
  // Obj 1 = Catalog, Obj 2 = Pages, then 3 objects per page (Page, Image, Content)
  for (let i = 0; i < pages.length; i++) pageObjIds.push(3 + i * 3);

  const beginObj = (id: number) => { offsets[id] = pos; pushStr(`${id} 0 obj\n`); };

  beginObj(1);
  pushStr('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  beginObj(2);
  pushStr(`<< /Type /Pages /Kids [${pageObjIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj\n`);

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const pageId = 3 + i * 3;
    const imgId = pageId + 1;
    const contentId = pageId + 2;
    // Scale to fit A3-ish points (max 1190 pt on long side) while preserving exact aspect ratio
    const maxPt = 1190;
    const scale = maxPt / Math.max(p.widthPx, p.heightPx, 1);
    const wPt = Number((p.widthPx * scale).toFixed(2));
    const hPt = Number((p.heightPx * scale).toFixed(2));

    beginObj(pageId);
    pushStr(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt} ${hPt}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`);

    beginObj(imgId);
    pushStr(`<< /Type /XObject /Subtype /Image /Width ${p.widthPx} /Height ${p.heightPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`);
    push(p.jpeg);
    pushStr('\nendstream\nendobj\n');

    const streamStr = `q ${wPt} 0 0 ${hPt} 0 0 cm /Im0 Do Q\n`;
    const streamBytes = enc.encode(streamStr);
    beginObj(contentId);
    pushStr(`<< /Length ${streamBytes.length} >>\nstream\n`);
    push(streamBytes);
    pushStr('endstream\nendobj\n');
  }

  const totalObjs = 3 + pages.length * 3;
  const xrefPos = pos;
  pushStr(`xref\n0 ${totalObjs}\n0000000000 65535 f \n`);
  for (let id = 1; id < totalObjs; id++) {
    pushStr(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

  const out = new Uint8Array(pos);
  let cursor = 0;
  for (const c of chunks) { out.set(c, cursor); cursor += c.length; }
  return out;
}

const PIN_COLOR: Record<string, { stroke: string; fill: string; badge: string }> = {
  FOOTING: { stroke: '#059669', fill: 'rgba(16,185,129,0.16)', badge: '#047857' },
  COLUMN: { stroke: '#d97706', fill: 'rgba(245,158,11,0.18)', badge: '#b45309' },
  BEAM: { stroke: '#2563eb', fill: 'rgba(37,99,235,0.16)', badge: '#1d4ed8' },
  SLAB: { stroke: '#7c3aed', fill: 'rgba(124,58,237,0.16)', badge: '#6d28d9' },
  STAIR: { stroke: '#dc2626', fill: 'rgba(220,38,38,0.16)', badge: '#b91c1c' },
  WALL: { stroke: '#ea580c', fill: 'rgba(234,88,12,0.16)', badge: '#c2410c' },
};

/** Render every referenced drawing page with member pins and return a multi-page PDF Blob. */
export async function buildPinnedPdfBlob(
  items: CalculatedQuantity[],
  pageUrl: (page: number, dpi: number) => Promise<string>,
  opts?: { revokeUrls?: boolean },
): Promise<{ blob: Blob; pageCount: number; pinCount: number }> {
  const byPage = new Map<number, { box: [number, number, number, number]; label: string; type: string }[]>();
  let pinCount = 0;
  for (const it of items) {
    if (it.status === 'REJECTED' || it.review?.status === 'rejected') continue;
    for (const ev of it.provenance?.evidence || []) {
      if (!ev.bboxNorm || ev.bboxNorm.length !== 4) continue;
      const list = byPage.get(ev.page) || [];
      list.push({ box: ev.bboxNorm, label: it.tag, type: it.memberType });
      byPage.set(ev.page, list);
      pinCount++;
    }
  }
  const pageNums = [...byPage.keys()].sort((a, b) => a - b);
  if (!pageNums.length) throw new Error('ไม่มีตำแหน่งหมุดบนแบบ PDF ให้ส่งออก');

  const pdfPages: JpegPdfPage[] = [];
  for (const pno of pageNums) {
    const url = await pageUrl(pno, 150);
    const im = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`โหลดหน้า ${pno} ไม่สำเร็จ`));
      img.src = url;
    });
    const c = document.createElement('canvas');
    c.width = im.width;
    c.height = im.height;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(im, 0, 0);
    if (opts?.revokeUrls) URL.revokeObjectURL(url);

    const fontPx = Math.max(12, Math.round(Math.min(c.width, c.height) * 0.011));
    ctx.font = `bold ${fontPx}px sans-serif`;
    for (const pin of byPage.get(pno)!) {
      const [x0, y0, x1, y1] = pin.box;
      const rx = x0 * c.width, ry = y0 * c.height;
      const rw = Math.max(8, (x1 - x0) * c.width), rh = Math.max(8, (y1 - y0) * c.height);
      const clr = PIN_COLOR[pin.type] || { stroke: '#334155', fill: 'rgba(51,65,85,0.14)', badge: '#334155' };
      ctx.fillStyle = clr.fill;
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = clr.stroke;
      ctx.lineWidth = Math.max(2, Math.round(fontPx * 0.16));
      ctx.strokeRect(rx, ry, rw, rh);

      const tw = ctx.measureText(pin.label).width + 8;
      const th = fontPx + 6;
      const bx = Math.max(0, Math.min(c.width - tw, rx));
      const by = Math.max(0, ry - th - 2);
      ctx.fillStyle = clr.badge;
      ctx.fillRect(bx, by, tw, th);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(pin.label, bx + 4, by + fontPx + 1);
    }

    const blob = await new Promise<Blob>((resolve, reject) =>
      c.toBlob(b => (b ? resolve(b) : reject(new Error('แปลงภาพหน้า PDF ไม่สำเร็จ'))), 'image/jpeg', 0.85),
    );
    const jpeg = new Uint8Array(await blob.arrayBuffer());
    pdfPages.push({ jpeg, widthPx: c.width, heightPx: c.height });
    c.width = 0;
    c.height = 0;
  }

  const pdfBytes = buildPdfFromJpegs(pdfPages);
  return { blob: new Blob([pdfBytes as unknown as BlobPart], { type: 'application/pdf' }), pageCount: pdfPages.length, pinCount };
}
