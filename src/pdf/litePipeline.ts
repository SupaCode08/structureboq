/**
 * StructBOQ v2 Lite Pipeline:
 * - Instant pdf.js document load + bounded LRU page renderer (<50 MB RAM)
 * - Vector-text page classifier (<50ms for 30 pages, zero OCR)
 * - Fast vector-text member/notes/BOQ extractor (<150ms, zero full-page OCR)
 * - Lazy On-Demand ROI Crop OCR (loads tesseract.js ONLY when user crops a small table/label)
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { DEFAULT_MATERIAL_SPECS, type ExtractedMember, type MaterialSpecs, type MemberType } from '../engine/qsEngine';
import { toPageText } from './pdfText';
import { parseBoqPages, boqTotalsByVariant } from './boqParser';
import { extractStructuralNotesFromWords, applyGeneralNotesToSpecs } from './structuralNotesParser';
import type { PageText } from './types';

export type PdfDoc = PDFDocumentProxy;

let pdfjsReady = false;
async function ensurePdfJs() {
  const pdfjsLib = await import('pdfjs-dist');
  if (!pdfjsReady && typeof window !== 'undefined') {
    const workerMod = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;
    pdfjsReady = true;
  }
  return pdfjsLib;
}

/** Load a PDF ArrayBuffer in-browser via pdf.js only (zero OCR). */
export async function loadPdf(data: ArrayBuffer | Uint8Array): Promise<PdfDoc> {
  const pdfjsLib = await ensurePdfJs();
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  return pdfjsLib.getDocument({ data: bytes, useSystemFonts: true }).promise;
}

// Bounded LRU cache (max 10 rendered page URLs) so RAM stays tiny on large drawing sets.
const MAX_CACHE = 10;
const pageCache = new Map<string, string>();

export function clearRenderCache() {
  for (const url of pageCache.values()) URL.revokeObjectURL(url);
  pageCache.clear();
}

export async function renderPageUrl(doc: PdfDoc, page: number, dpi: number, docKey: string): Promise<string> {
  const key = `${docKey}:${page}:${dpi}`;
  const hit = pageCache.get(key);
  if (hit) {
    pageCache.delete(key);
    pageCache.set(key, hit);
    return hit;
  }
  const pg = await doc.getPage(page);
  const vp = pg.getViewport({ scale: dpi / 72 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(vp.width);
  canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await pg.render({ canvasContext: ctx, viewport: vp } as any).promise;
  pg.cleanup();

  const blob = await new Promise<Blob>((res, rej) =>
    canvas.toBlob(b => (b ? res(b) : rej(new Error('canvas render failed'))), 'image/jpeg', 0.92),
  );
  const url = URL.createObjectURL(blob);
  pageCache.set(key, url);
  while (pageCache.size > MAX_CACHE) {
    const oldest = pageCache.keys().next().value;
    if (oldest) {
      URL.revokeObjectURL(pageCache.get(oldest)!);
      pageCache.delete(oldest);
    }
  }
  return url;
}

export interface FastPageClass {
  page: number;
  sheetId?: string;
  skip: boolean;
  reason?: string;
}

const STRUCT_CODE_RE = /\b(S|ST|STR)\s*[-–]?\s*0?\d{1,2}[A-Z]?\b/i;
const SKIP_CODE_RE = /\b(A|AR|ARCH|E|EE|EL|SN|SAN|M|ME|AC|ID)\s*[-–]?\s*0?\d{1,2}[A-Z]?\b/i;
const STRUCT_KW_RE = /(โครงสร้าง|ฐานราก|ผังคาน|แปลนคาน|แปลนพื้น|แบบขยายคาน|แบบขยายเสา|แบบขยายฐานราก|ตารางเสา|ตารางคาน|รายการประกอบแบบโครงสร้าง|FOOTING|COLUMN|BEAM\s*SCHEDULE|FRAMING\s*PLAN|FOUNDATION)/i;
const SKIP_KW_RE = /(สารบัญ|ผังบริเวณ|รูปด้าน|รูปตัดสถาปัตย์|แปลนไฟฟ้า|แปลนสุขาภิบาล|แปลนประปา|ประตู[\s-]*หน้าต่าง|ELEVATION|ELECTRICAL|SANITARY|PLUMBING)/i;

/** Classify a single PageText in <1ms using native PDF text layer only (pure & testable). */
export function classifyPageTextFast(pt: PageText, isBoqPage: boolean): FastPageClass {
  if (isBoqPage) return { page: pt.page, sheetId: 'BOQ', skip: true, reason: 'หน้า BOQ ปร.4' };
  const full = pt.items.map(i => i.str).join(' ');
  if (full.trim().length < 12) {
    return { page: pt.page, skip: false, reason: 'หน้าสแกน (ไม่มี text layer)' };
  }
  return classifySheetCodeText(pt.page, full);
}

/** Pure sheet-code classifier shared by vector text & fast corner-strip OCR. */
export function classifySheetCodeText(page: number, text: string): FastPageClass {
  const sCode = text.match(STRUCT_CODE_RE)?.[0]?.toUpperCase().replace(/\s+/g, '');
  if (sCode) return { page, sheetId: sCode, skip: false };
  if (STRUCT_KW_RE.test(text)) return { page, sheetId: 'โครงสร้าง', skip: false };
  const aCode = text.match(SKIP_CODE_RE)?.[0]?.toUpperCase().replace(/\s+/g, '');
  if (aCode || SKIP_KW_RE.test(text)) {
    return { page, sheetId: aCode, skip: true, reason: 'ไม่ใช่แผ่นโครงสร้าง' };
  }
  return { page, skip: false, reason: 'ไม่ระบุรหัสแผ่น' };
}

// Ultra-light eng-only whitelist worker for reading 200x120px title-block sheet codes (S-01, A-01, E-01)
let codeWorkerPromise: Promise<any> | null = null;
async function getCodeWorker() {
  if (!codeWorkerPromise) {
    codeWorkerPromise = (async () => {
      const { createWorker } = await import('tesseract.js');
      const w = await createWorker('eng');
      await w.setParameters({ tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-/' });
      return w;
    })();
  }
  return codeWorkerPromise;
}

/** Render ONLY the bottom-right 22%×18% title-block corner (4% of page pixels) and read sheet code in ~40ms. */
async function classifyScannedCornerFast(doc: PdfDoc, page: number): Promise<FastPageClass> {
  if (typeof document === 'undefined') return { page, skip: false, reason: 'หน้าสแกน' };
  const pg = await doc.getPage(page);
  const scale = 110 / 72;
  const vp = pg.getViewport({ scale });
  const cx = Math.floor(vp.width * 0.78);
  const cy = Math.floor(vp.height * 0.82);
  const cw = Math.max(40, Math.ceil(vp.width - cx));
  const ch = Math.max(30, Math.ceil(vp.height - cy));

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, cw, ch);
  // Clip directly into corner via transform offset — never allocates full-page canvas
  await pg.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -cx, -cy] } as any).promise;
  pg.cleanup();

  // 0.5ms photo/3D-render check: high color saturation means cover/perspective, not CAD blueprint
  const d = ctx.getImageData(0, 0, cw, ch).data;
  let colorful = 0;
  const step = 16;
  const total = Math.max(1, Math.floor(d.length / (4 * step)));
  for (let i = 0; i < d.length; i += 4 * step) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    if (Math.max(r, g, b) - Math.min(r, g, b) > 38) colorful++;
  }
  if (colorful / total > 0.18) {
    return { page, skip: true, reason: 'ภาพประกอบ/หน้าปก' };
  }

  // Contrast boost for crisp corner sheet code
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const v = lum < 185 ? 0 : 255;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(new ImageData(d, cw, ch), 0, 0);

  const worker = await getCodeWorker();
  const { data } = await worker.recognize(canvas);
  return classifySheetCodeText(page, (data.text || '').trim());
}

/**
 * 2-Tier Fast Page Classifier:
 * - Tier 1 (<30ms total): native PDF vector text layer
 * - Tier 2 (~40ms/page, scanned pages only): bottom-right corner strip + eng-only whitelist OCR
 */
export async function classifyPagesFast(
  doc: PdfDoc,
  fileName: string,
  onProgress?: (page: number, cls: FastPageClass) => void,
  signal?: AbortSignal,
): Promise<Record<number, FastPageClass>> {
  const texts: PageText[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    if (signal?.aborted) return {};
    const pg = await doc.getPage(p);
    texts.push(toPageText(p, pg.getViewport({ scale: 1 }), (await pg.getTextContent()) as any));
    pg.cleanup();
  }
  const boqPages = new Set(parseBoqPages(texts, fileName).lines.map(l => l.page));
  const out: Record<number, FastPageClass> = {};
  const scannedPages: number[] = [];

  for (const pt of texts) {
    if (signal?.aborted) return out;
    if (boqPages.has(pt.page)) {
      const cls: FastPageClass = { page: pt.page, sheetId: 'BOQ', skip: true, reason: 'หน้า BOQ ปร.4' };
      out[pt.page] = cls;
      onProgress?.(pt.page, cls);
      continue;
    }
    const full = pt.items.map(i => i.str).join(' ');
    if (full.trim().length < 12) {
      scannedPages.push(pt.page);
      continue;
    }
    const cls = classifySheetCodeText(pt.page, full);
    out[pt.page] = cls;
    onProgress?.(pt.page, cls);
  }

  for (const p of scannedPages) {
    if (signal?.aborted) return out;
    try {
      const cls = await classifyScannedCornerFast(doc, p);
      out[p] = cls;
      onProgress?.(p, cls);
    } catch {
      const cls: FastPageClass = { page: p, skip: false, reason: 'หน้าสแกน' };
      out[p] = cls;
      onProgress?.(p, cls);
    }
  }
  return out;
}

const DIM_LINE_RE = /\b(?<tag>(?:F|C|PC|B|GB|TB|RB|SB|WB|S|PS|GS|ST|W)\d+[A-Z]?)\b[^\n]{0,24}?(?<a>\d+(?:\.\d+)?)\s*[xX×*]\s*(?<b>\d+(?:\.\d+)?)(?:\s*[xX×*]\s*(?<c>\d+(?:\.\d+)?))?/i;
const REBAR_RE = /\b\d*\s*[-–]?\s*(?:DB|RB)\s*\d+(?:\s*@\s*0?\.\d+)?/gi;

function inferMemberType(tag: string): MemberType {
  const t = tag.toUpperCase();
  if (/^F\d/.test(t)) return 'FOOTING';
  if (/^(?:C|PC)\d/.test(t)) return 'COLUMN';
  if (/^(?:B|GB|TB|RB|SB|WB)\d/.test(t)) return 'BEAM';
  if (/^(?:S|PS|GS)\d/.test(t)) return 'SLAB';
  if (/^ST\d/.test(t)) return 'STAIR';
  if (/^W\d/.test(t)) return 'WALL';
  return 'BEAM';
}

function toMeters(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  if (v >= 150) return Number((v / 1000).toFixed(3)); // mm -> m (e.g. 200x400)
  if (v > 3) return Number((v / 100).toFixed(3));     // cm -> m (e.g. 20x40, 100x100)
  return Number(v.toFixed(3));                        // already m
}

/** Parse member tag, dimensions (m), and rebar text from either vector text or an on-demand ROI OCR crop. */
export function parseMemberFromText(
  rawText: string,
  page: number,
  bboxNorm?: [number, number, number, number],
  method: 'pdf_text' | 'vision' = 'vision',
): ExtractedMember | null {
  const cleaned = rawText.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  const m = cleaned.match(DIM_LINE_RE);
  if (!m?.groups) return null;

  const tag = m.groups.tag.toUpperCase();
  const memberType = inferMemberType(tag);
  const a = toMeters(Number(m.groups.a));
  const b = toMeters(Number(m.groups.b));
  const c = m.groups.c ? toMeters(Number(m.groups.c)) : 0;

  const rebars = (cleaned.match(REBAR_RE) || []).map(r => r.trim());
  const mainBar = rebars.find(r => /DB/i.test(r) && !/@/.test(r)) || rebars[0];
  const stirrup = rebars.find(r => /@/.test(r));

  let width = a, depth = b, length = memberType === 'COLUMN' ? 3.0 : memberType === 'BEAM' ? 4.0 : b;
  if (memberType === 'FOOTING') {
    width = a;
    length = b;
    depth = c > 0 ? c : 0.3;
  } else if (memberType === 'SLAB') {
    width = a;
    length = b;
    depth = c > 0 ? c : 0.1;
  }

  return {
    tag,
    memberType,
    width,
    depth,
    length,
    count: 1,
    unit: 'm',
    level: 'ชั้น 1',
    gridLocation: `น.${page}`,
    topRebar: mainBar,
    bottomRebar: mainBar,
    stirrupRebar: stirrup,
    rawDimensionStr: cleaned.slice(0, 120),
    provenance: {
      confidence: method === 'pdf_text' ? 0.92 : 0.8,
      fieldSources: {
        width: 'drawing',
        depth: memberType === 'FOOTING' && c === 0 ? 'assumed' : 'drawing',
        length: memberType === 'FOOTING' || memberType === 'SLAB' ? 'drawing' : 'assumed',
      },
      evidence: [{ page, bboxNorm, label: method === 'pdf_text' ? `ข้อความเวกเตอร์ ${tag}` : `ครอบอ่าน OCR ${tag}`, text: cleaned.slice(0, 120), method }],
    },
  };
}

export interface LiteExtractionResult {
  members: ExtractedMember[];
  pageCount: number;
  materialSpecs?: Partial<MaterialSpecs>;
  boq: { fileName: string; variants: string[]; structuralByVariant: Record<string, any>; warnings: string[] } | null;
  warnings: string[];
  elapsedMs: number;
  hasTextLayer: boolean;
}

/** Ultra-fast (<150ms) vector-text extraction for selected pages — ZERO full-page OCR. */
export async function extractLitePages(
  doc: PdfDoc,
  selectedPages: number[],
  fileName: string,
  onProgress?: (message: string, frac: number) => void,
): Promise<LiteExtractionResult> {
  const t0 = performance.now();
  const pages = selectedPages.length ? selectedPages : Array.from({ length: doc.numPages }, (_, i) => i + 1);
  const texts: PageText[] = [];
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    onProgress?.(`อ่านข้อความเวกเตอร์หน้า ${p} (${i + 1}/${pages.length})…`, (i + 1) / (pages.length + 1));
    const pg = await doc.getPage(p);
    texts.push(toPageText(p, pg.getViewport({ scale: 1 }), (await pg.getTextContent()) as any));
    pg.cleanup();
  }

  const totalChars = texts.reduce((s, t) => s + t.items.reduce((a, it) => a + it.str.length, 0), 0);
  const hasTextLayer = totalChars >= 40;

  // Parse BOQ ปร.4 if present
  const boqParsed = parseBoqPages(texts, fileName);
  const boqTotals = boqTotalsByVariant(boqParsed);
  const boq = Object.keys(boqTotals).length
    ? { fileName, variants: Object.keys(boqTotals), structuralByVariant: boqTotals, warnings: boqParsed.warnings }
    : null;

  // Parse structural notes (f'c, fy, cover) from vector text items
  const pagesWords = texts.map(t => ({
    page: t.page,
    words: t.items.map(it => ({
      text: it.str,
      x0: it.nb?.[0] ?? it.x0 / Math.max(1, t.width),
      y0: it.nb?.[1] ?? it.y0 / Math.max(1, t.height),
      x1: it.nb?.[2] ?? it.x1 / Math.max(1, t.width),
      y1: it.nb?.[3] ?? it.y1 / Math.max(1, t.height),
      conf: 1,
      vertical: false,
    })),
  }));
  const notes = extractStructuralNotesFromWords(pagesWords);
  const materialSpecs: Partial<MaterialSpecs> | undefined =
    notes.evidenceSnippets.length ? applyGeneralNotesToSpecs(DEFAULT_MATERIAL_SPECS, notes) : undefined;

  // Extract unique vector-text member specs (F1, C1, B1, S1...)
  const members: ExtractedMember[] = [];
  const seen = new Set<string>();
  for (const pt of texts) {
    const lineText = pt.items.map(i => i.str).join(' ');
    for (const item of pt.items) {
      const parsed = parseMemberFromText(item.str, pt.page, item.nb, 'pdf_text');
      if (parsed && !seen.has(`${parsed.memberType}:${parsed.tag}`)) {
        seen.add(`${parsed.memberType}:${parsed.tag}`);
        members.push(parsed);
      }
    }
    // Also check combined line if tag and dims were split across adjacent text runs
    const combo = parseMemberFromText(lineText, pt.page, undefined, 'pdf_text');
    if (combo && !seen.has(`${combo.memberType}:${combo.tag}`)) {
      seen.add(`${combo.memberType}:${combo.tag}`);
      members.push(combo);
    }
  }

  const warnings: string[] = [];
  if (!hasTextLayer) {
    warnings.push('ไฟล์นี้เป็นภาพสแกน (ไม่มี text layer) — ใช้ "ลากครอบแถวบับเบิล" เพื่อสร้างกริด และ "ครอบอ่านตาราง (OCR)" เฉพาะจุดที่ต้องการได้เลย');
  }

  return {
    members,
    pageCount: doc.numPages,
    materialSpecs,
    boq,
    warnings,
    elapsedMs: Math.round(performance.now() - t0),
    hasTextLayer,
  };
}

// Lazy singleton Tesseract worker — loaded ONLY when user clicks "ครอบอ่านตาราง (OCR)"
let tessWorkerPromise: Promise<any> | null = null;

async function getTessWorker() {
  if (!tessWorkerPromise) {
    tessWorkerPromise = (async () => {
      const { createWorker } = await import('tesseract.js');
      return createWorker('eng+tha');
    })();
  }
  return tessWorkerPromise;
}

/**
 * On-Demand ROI Crop OCR: crops ONLY the user-selected rectangle from the rendered page image,
 * boosts contrast at 2x scale, and runs lazy tesseract.js on that small patch (~0.5s).
 */
export async function ocrCropFromImage(
  img: HTMLImageElement,
  box: [number, number, number, number],
): Promise<{ text: string; confidence: number }> {
  const [x0, y0, x1, y1] = box;
  const sx = Math.floor(x0 * img.naturalWidth);
  const sy = Math.floor(y0 * img.naturalHeight);
  const sw = Math.max(8, Math.ceil((x1 - x0) * img.naturalWidth));
  const sh = Math.max(8, Math.ceil((y1 - y0) * img.naturalHeight));

  const scale = Math.min(2.5, Math.max(1.5, 900 / Math.max(sw, sh)));
  const cw = Math.round(sw * scale);
  const ch = Math.round(sh * scale);
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, cw, ch);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);

  // Light grayscale contrast stretch for sharp CAD text
  const imData = ctx.getImageData(0, 0, cw, ch);
  const d = imData.data;
  for (let i = 0; i < d.length; i += 4) {
    const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const v = g < 185 ? Math.max(0, (g - 40) * 1.15) : 255;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(imData, 0, 0);

  const worker = await getTessWorker();
  const { data } = await worker.recognize(canvas);
  return { text: (data.text || '').trim(), confidence: Math.round(data.confidence || 0) };
}

/** Parse "1,3-5" page spec string into sorted 1-based page numbers. */
export function parsePageSpec(spec: string | undefined, maxPages: number): number[] {
  if (!spec?.trim()) return Array.from({ length: maxPages }, (_, i) => i + 1);
  const out = new Set<number>();
  for (const part of spec.split(',')) {
    const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) continue;
    const a = Math.max(1, Math.min(maxPages, Number(m[1])));
    const b = m[2] ? Math.max(1, Math.min(maxPages, Number(m[2]))) : a;
    for (let p = Math.min(a, b); p <= Math.max(a, b); p++) out.add(p);
  }
  return [...out].sort((a, b) => a - b);
}

/** Minimal IndexedDB key-value store for autosave backups (returns null when unavailable). */
export interface KeyValueStore<T> {
  get: (key: string) => Promise<T | undefined>;
  put: (key: string, value: T) => Promise<void>;
  delete: (key: string) => Promise<void>;
  keys: () => Promise<string[]>;
}

export function indexedDbStore<T>(dbName: string, storeName: string): KeyValueStore<T> | null {
  if (typeof indexedDB === 'undefined') return null;
  let dbp: Promise<IDBDatabase> | null = null;
  const open = () => {
    if (!dbp) {
      dbp = new Promise((res, rej) => {
        const req = indexedDB.open(dbName, 1);
        req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(storeName)) req.result.createObjectStore(storeName); };
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
      });
    }
    return dbp;
  };
  const run = <R>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<R>) =>
    open().then(db => new Promise<R>((res, rej) => {
      const tx = db.transaction(storeName, mode);
      const req = fn(tx.objectStore(storeName));
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    }));
  return {
    get: k => run<T | undefined>('readonly', s => s.get(k)),
    put: (k, v) => run('readwrite', s => s.put(v, k)).then(() => undefined),
    delete: k => run('readwrite', s => s.delete(k)).then(() => undefined),
    keys: () => run<IDBValidKey[]>('readonly', s => s.getAllKeys()).then(ks => ks.map(String)),
  };
}
