/**
 * StructBOQ v2 Lite Pipeline:
 * - Zero ONNX / PaddleOCR (0 MB heavy models, <50 MB RAM on low-spec machines)
 * - 2-Tier Fast Page Classifier using battle-tested titleBlock.ts + local public/tesseract/
 * - Real 20ms deterministic reading via sheetReader + barNotation + sheetMerge + scheduleParser
 * - Multi-row On-Demand ROI Crop OCR using local public/tesseract/ + barNotation.ts (never guesses unread dims)
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { DEFAULT_MATERIAL_SPECS, type ExtractedMember, type MaterialSpecs, type MemberType } from '../engine/qsEngine';
import { mergeSheetReadings, DEFAULT_MERGE_ASSUMPTIONS, type CompletenessFinding, type SheetReading } from '../engine/sheetMerge';
import { toPageText, pageTextToOcr } from './pdfText';
import { parseBoqPages, boqTotalsByVariant } from './boqParser';
import { extractStructuralNotesFromWords, applyGeneralNotesToSpecs } from './structuralNotesParser';
import { readSheets } from './sheetReader';
import { barPhrases, formatBar } from './barNotation';
import { CORNER_OCR_FAILED, memoizable, photoVerdict, sheetCodeVerdict, titleBlockVerdict } from './titleBlock';
import { indexedDbStore, isPlanSheetType, SHEET_TYPE_LABEL_TH, type KeyValueStore } from './liteHelpers';
import type { OcrWord, PageOcr, PageText } from './types';

export { indexedDbStore, isPlanSheetType, SHEET_TYPE_LABEL_TH, type KeyValueStore };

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

// Bounded LRU cache (max 10 rendered page URLs) so RAM stays <50 MB on large drawing sets.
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

function localTessOpts() {
  const base = (import.meta as any).env?.BASE_URL ?? '/';
  const rel = `${base.endsWith('/') ? base : `${base}/`}tesseract/`;
  // Absolute URL is REQUIRED inside Tesseract v5 Blob workers (relative paths throw Failed to parse URL on GitHub Pages)
  const root = typeof window !== 'undefined' ? new URL(rel, window.location.href).href : rel;
  return {
    workerPath: `${root}worker.min.js`,
    corePath: `${root}core`,
    langPath: `${root}lang`,
    gzip: true,
  };
}

export interface FastPageClass {
  page: number;
  sheetId?: string;
  skip: boolean;
  reason?: string;
}

const STRUCT_KW_RE = /(โครงสร้าง|ฐานราก|ผังคาน|แปลนคาน|แปลนพื้น|แบบขยายคาน|แบบขยายเสา|แบบขยายฐานราก|ตารางเสา|ตารางคาน|รายการประกอบแบบโครงสร้าง|FOOTING|COLUMN|BEAM\s*SCHEDULE|FRAMING\s*PLAN|FOUNDATION)/i;
const SKIP_KW_RE = /(สารบัญ|ผังบริเวณ|รูปด้าน|รูปตัดสถาปัตย์|แปลนไฟฟ้า|แปลนสุขาภิบาล|แปลนประปา|ประตู[\s-]*หน้าต่าง|ELEVATION|ELECTRICAL|SANITARY|PLUMBING)/i;

/** Pure sheet-code classifier using battle-tested titleBlock.ts verdicts. */
export function classifySheetCodeText(page: number, text: string): FastPageClass {
  const lines = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const tb = titleBlockVerdict(lines);
  if (tb.structural) return { page, sheetId: tb.id, skip: false };
  if (tb.skip) return { page, sheetId: tb.id, skip: true, reason: 'ไม่ใช่แผ่นโครงสร้าง' };

  const sc = sheetCodeVerdict(text.toUpperCase());
  if (sc.kind === 'struct') return { page, sheetId: sc.id, skip: false };
  if (sc.kind === 'nonstruct') return { page, sheetId: sc.id, skip: true, reason: 'ไม่ใช่แผ่นโครงสร้าง' };
  if (sc.kind === 'index') return { page, skip: true, reason: 'หน้าสารบัญแบบ' };

  if (STRUCT_KW_RE.test(text)) return { page, sheetId: 'โครงสร้าง', skip: false };
  if (SKIP_KW_RE.test(text)) return { page, skip: true, reason: 'ไม่ใช่แผ่นโครงสร้าง' };
  return { page, skip: false, reason: 'ไม่ระบุรหัสแผ่น' };
}

/** Classify a single PageText in <1ms using native PDF text layer only (pure & testable). */
export function classifyPageTextFast(pt: PageText, isBoqPage: boolean): FastPageClass {
  if (isBoqPage) return { page: pt.page, sheetId: 'BOQ', skip: true, reason: 'หน้า BOQ ปร.4' };
  const full = pt.items.map(i => i.str).join('\n');
  if (full.trim().length < 12) {
    return { page: pt.page, skip: false, reason: 'หน้าสแกน (ไม่มี text layer)' };
  }
  return classifySheetCodeText(pt.page, full);
}

// Pass 1: eng-only whitelist worker (laser-sharp on S-01, A-02, EE-01 codes without Thai glyph confusion)
// Pass 2: eng+tha fallback worker (only spawned when Pass 1 finds no English code, catches pure-Thai titles)
// Both freed via terminateCodeWorker() once PageSelector closes so 4GB RAM machines stay light.
let codeWorkerPromise: Promise<any> | null = null;
let thaiCodeWorkerPromise: Promise<any> | null = null;

async function getCodeWorker() {
  if (!codeWorkerPromise) {
    codeWorkerPromise = (async () => {
      const { createWorker } = await import('tesseract.js');
      const w = await createWorker('eng', 1, localTessOpts());
      await w.setParameters({
        tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-/',
        tessedit_pageseg_mode: '11' as any,
      });
      return w;
    })().catch(err => {
      codeWorkerPromise = null;
      throw err;
    });
  }
  return codeWorkerPromise;
}

async function getThaiCodeWorker() {
  if (!thaiCodeWorkerPromise) {
    thaiCodeWorkerPromise = (async () => {
      const { createWorker } = await import('tesseract.js');
      const w = await createWorker('eng+tha', 1, localTessOpts());
      await w.setParameters({
        tessedit_pageseg_mode: '11' as any,
      });
      return w;
    })().catch(err => {
      thaiCodeWorkerPromise = null;
      throw err;
    });
  }
  return thaiCodeWorkerPromise;
}

export async function terminateCodeWorker() {
  const jobs = [codeWorkerPromise, thaiCodeWorkerPromise];
  codeWorkerPromise = null;
  thaiCodeWorkerPromise = null;
  await Promise.all(
    jobs.map(async p => {
      if (!p) return;
      try {
        const w = await p;
        await w?.terminate?.();
      } catch { /* ignore */ }
    }),
  );
}

let reusableCornerCanvas: HTMLCanvasElement | null = null;

async function ocrTitleCrop(pg: any, vp: any, cx: number, cy: number, cw: number, ch: number, worker: any): Promise<{ photo: boolean; text: string }> {
  if (!reusableCornerCanvas) reusableCornerCanvas = document.createElement('canvas');
  const canvas = reusableCornerCanvas;
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, cw, ch);
  await pg.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -cx, -cy] } as any).promise;

  const imgData = ctx.getImageData(0, 0, cw, ch);
  if (photoVerdict({ data: imgData.data, width: cw, height: ch, kind: 3 }, 1)) {
    return { photo: true, text: '' };
  }
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const v = lum < 185 ? 0 : 255;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(imgData, 0, 0);
  const { data } = await worker.recognize(canvas);
  return { photo: false, text: (data.text || '').trim() };
}

/**
 * 2-Pass Title-Block Classifier:
 * - Pass 1: tight bottom-right corner (x: 0.76..1.00, y: 0.72..1.00) with eng whitelist -> laser-sharp S-01/A-01 codes
 * - Pass 2 (only if Pass 1 finds neither code nor skip): wider right title-block (x: 0.72..1.00, y: 0.58..1.00) with eng+tha -> Thai sheet names
 */
async function classifyScannedCornerFast(doc: PdfDoc, page: number): Promise<FastPageClass> {
  if (typeof document === 'undefined') return { page, skip: false, reason: 'หน้าสแกน' };
  const pg = await doc.getPage(page);
  try {
    const scale = 180 / 72;
    const vp = pg.getViewport({ scale });

    // Pass 1: Tight bottom-right sheet-code box (eng whitelist)
    const x1 = Math.floor(vp.width * 0.76);
    const y1 = Math.floor(vp.height * 0.72);
    const w1 = Math.max(60, Math.min(680, Math.ceil(vp.width - x1)));
    const h1 = Math.max(40, Math.min(520, Math.ceil(vp.height - y1)));
    const engWorker = await getCodeWorker();
    const r1 = await ocrTitleCrop(pg, vp, x1, y1, w1, h1, engWorker);
    if (r1.photo) return { page, skip: true, reason: 'ภาพประกอบ/หน้าปก' };
    const cls1 = classifySheetCodeText(page, r1.text);
    if (cls1.sheetId || cls1.skip) return cls1;

    // Pass 2: Wider right title-block (eng+tha) for Thai-only sheet headers
    const x2 = Math.floor(vp.width * 0.72);
    const y2 = Math.floor(vp.height * 0.58);
    const w2 = Math.max(80, Math.min(760, Math.ceil(vp.width - x2)));
    const h2 = Math.max(60, Math.min(720, Math.ceil(vp.height - y2)));
    const thaWorker = await getThaiCodeWorker();
    const r2 = await ocrTitleCrop(pg, vp, x2, y2, w2, h2, thaWorker);
    if (r2.photo) return { page, skip: true, reason: 'ภาพประกอบ/หน้าปก' };
    return classifySheetCodeText(page, `${r1.text}\n${r2.text}`.trim());
  } finally {
    pg.cleanup();
  }
}

/**
 * 2-Tier Fast Page Classifier with persistent memo cache:
 * - Tier 0 (<5ms total): localStorage memo by fileHash (never caches CORNER_OCR_FAILED)
 * - Tier 1 (<30ms total): native PDF vector text layer
 * - Tier 2 (scanned pages only): eng whitelist corner + eng+tha Thai title fallback
 */
export async function classifyPagesFast(
  doc: PdfDoc,
  fileName: string,
  onProgress?: (page: number, cls: FastPageClass) => void,
  signal?: AbortSignal,
  fileHash?: string,
): Promise<Record<number, FastPageClass>> {
  const memoKey = fileHash ? `structboq_sort_v4::${fileHash}` : '';
  let memo: Record<number, FastPageClass> = {};
  if (memoKey) {
    try {
      const raw = localStorage.getItem(memoKey);
      if (raw) memo = JSON.parse(raw);
    } catch { /* ignore storage errors */ }
  }

  const texts: PageText[] = [];
  const needText: number[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    if (signal?.aborted) return {};
    if (memo[p] && memoizable(memo[p])) {
      onProgress?.(p, memo[p]);
      continue;
    }
    needText.push(p);
  }
  for (const p of needText) {
    if (signal?.aborted) return {};
    const pg = await doc.getPage(p);
    texts.push(toPageText(p, pg.getViewport({ scale: 1 }), (await pg.getTextContent()) as any));
    pg.cleanup();
  }
  const boqPages = new Set(texts.length ? parseBoqPages(texts, fileName).lines.map(l => l.page) : []);
  const out: Record<number, FastPageClass> = { ...memo };
  const scannedPages: number[] = [];

  for (const pt of texts) {
    if (signal?.aborted) return out;
    if (boqPages.has(pt.page)) {
      const cls: FastPageClass = { page: pt.page, sheetId: 'BOQ', skip: true, reason: 'หน้า BOQ ปร.4' };
      out[pt.page] = cls;
      onProgress?.(pt.page, cls);
      continue;
    }
    const full = pt.items.map(i => i.str).join('\n');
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
    // Yield so thumbnails & checkboxes stay responsive on low-spec CPUs
    await new Promise(r => setTimeout(r, 0));
    try {
      const cls = await classifyScannedCornerFast(doc, p);
      out[p] = cls;
      onProgress?.(p, cls);
    } catch {
      const cls: FastPageClass = { page: p, skip: false, reason: CORNER_OCR_FAILED };
      out[p] = cls;
      onProgress?.(p, cls);
    }
  }

  if (scannedPages.length) {
    if (reusableCornerCanvas) { reusableCornerCanvas.width = 1; reusableCornerCanvas.height = 1; }
    void terminateCodeWorker();
  }

  if (memoKey) {
    try {
      const cleanMemo: Record<number, FastPageClass> = {};
      for (const [k, v] of Object.entries(out)) {
        if (memoizable(v)) cleanMemo[Number(k)] = v;
      }
      localStorage.setItem(memoKey, JSON.stringify(cleanMemo));
    } catch { /* quota full: skip memo */ }
  }
  return out;
}

const DIM_LINE_RE = /\b(?<tag>(?:F|C|PC|B|GB|TB|RB|SB|WB|S|PS|GS|ST|W)\d+[A-Z]?)\b[^\n]{0,28}?(?<a>\d+(?:\.\d+)?)\s*[xX×*]\s*(?<b>\d+(?:\.\d+)?)(?:\s*[xX×*]\s*(?<c>\d+(?:\.\d+)?))?/i;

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

/**
 * Parse one line of vector/OCR text into an ExtractedMember using battle-tested barNotation.ts.
 * NEVER guesses unread dimensions (unread length/thickness stays 0 with fieldSource='missing' for review).
 */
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

  // Use barNotation.ts (Thai/English rebar parser) instead of naive regex
  const tokens = cleaned.split(/\s+/).filter(Boolean).map((text, idx) => ({
    text, x0: 0, x1: 0.2, y0: idx * 0.1, y1: idx * 0.1 + 0.04, vertical: false,
  }));
  const phrases = barPhrases(tokens);
  const mainNotes = phrases.filter(p => p.note.kind === 'count');
  const spacedNotes = phrases.filter(p => p.note.kind !== 'count');
  const topBar = mainNotes[0] ? formatBar(mainNotes[0].note) : undefined;
  const botBar = mainNotes[1]
    ? formatBar(mainNotes[1].note)
    : memberType === 'COLUMN' && mainNotes[0]
      ? formatBar(mainNotes[0].note)
      : undefined;
  const stirrup = spacedNotes[0] ? formatBar(spacedNotes[0].note) : undefined;

  let width = a, depth = b, length = 0;
  let depthSrc: 'drawing' | 'missing' = 'drawing';
  let lengthSrc: 'drawing' | 'missing' = 'missing';

  if (memberType === 'FOOTING' || memberType === 'SLAB') {
    width = a;
    length = b;
    depth = c;
    lengthSrc = 'drawing';
    depthSrc = c > 0 ? 'drawing' : 'missing';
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
    topRebar: topBar,
    bottomRebar: botBar,
    stirrupRebar: stirrup,
    rawDimensionStr: cleaned.slice(0, 120),
    provenance: {
      confidence: method === 'pdf_text' ? 0.92 : 0.82,
      fieldSources: { width: 'drawing', depth: depthSrc, length: lengthSrc },
      evidence: [{ page, bboxNorm, label: method === 'pdf_text' ? `ข้อความเวกเตอร์ ${tag}` : `ครอบอ่าน OCR ${tag}`, text: cleaned.slice(0, 120), method }],
    },
  };
}

/** Parse ALL member rows from a multi-line cropped schedule table (e.g. B1, B2, B3 in one crop). */
export function parseMembersFromText(
  rawText: string,
  page: number,
  bboxNorm?: [number, number, number, number],
  method: 'pdf_text' | 'vision' = 'vision',
): ExtractedMember[] {
  const lines = rawText.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const out: ExtractedMember[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const parsed = parseMemberFromText(line, page, bboxNorm, method);
    if (parsed && !seen.has(`${parsed.memberType}:${parsed.tag}`)) {
      seen.add(`${parsed.memberType}:${parsed.tag}`);
      out.push(parsed);
    }
  }
  if (!out.length) {
    const whole = parseMemberFromText(rawText, page, bboxNorm, method);
    if (whole) out.push(whole);
  }
  return out;
}

export interface LiteExtractionResult {
  members: ExtractedMember[];
  readings: SheetReading[];
  completeness: CompletenessFinding[];
  pageCount: number;
  materialSpecs?: Partial<MaterialSpecs>;
  boq: { fileName: string; variants: string[]; structuralByVariant: Record<string, any>; warnings: string[] } | null;
  warnings: string[];
  elapsedMs: number;
  hasTextLayer: boolean;
  ocrPagesRead: number;
  cachedPagesHit: number;
}

const ocrCacheStore = indexedDbStore<PageOcr>('structboq-ocr-cache', 'pages');

/**
 * Pure helper: merge newly cropped/read member specs (from section detail / side view)
 * into existing plan members (top view) WITHOUT creating duplicate counts.
 */
export function mergeCroppedMemberIntoExisting(
  existing: ExtractedMember[],
  incoming: ExtractedMember,
): { action: 'update'; index: number; patch: Partial<ExtractedMember> } | { action: 'add'; member: ExtractedMember } {
  const norm = (s: string) => s.trim().toUpperCase().replace(/\s+/g, '');
  const tagKey = norm(incoming.tag);
  const matchIdxs = existing
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => m.memberType === incoming.memberType && norm(m.tag) === tagKey);

  if (matchIdxs.length === 0) return { action: 'add', member: incoming };

  // Prefer updating the first matching member while preserving its plan count, gridLocation & length
  const { m, i } = matchIdxs[0];
  const patch: Partial<ExtractedMember> = {};
  if (incoming.width > 0) patch.width = incoming.width;
  if (incoming.depth > 0) patch.depth = incoming.depth;
  if (incoming.topRebar) patch.topRebar = incoming.topRebar;
  if (incoming.bottomRebar) patch.bottomRebar = incoming.bottomRebar;
  if (incoming.stirrupRebar) patch.stirrupRebar = incoming.stirrupRebar;
  // Only overwrite length if the existing member has none (never clobber a plan/grid span with side-view crop)
  if (!(m.length > 0) && incoming.length > 0) patch.length = incoming.length;

  const prevEv = m.provenance?.evidence || [];
  const nextEv = incoming.provenance?.evidence || [];
  patch.provenance = {
    confidence: Math.max(m.provenance?.confidence ?? 0.7, incoming.provenance?.confidence ?? 0.8),
    fieldSources: {
      ...(m.provenance?.fieldSources || {}),
      ...(incoming.width > 0 ? { width: 'drawing' as const } : {}),
      ...(incoming.depth > 0 ? { depth: 'drawing' as const } : {}),
      ...(!(m.length > 0) && incoming.length > 0 ? { length: 'drawing' as const } : {}),
    },
    evidence: [...prevEv, ...nextEv.filter(ne => !prevEv.some(pe => pe.page === ne.page && pe.label === ne.label))],
  };
  return { action: 'update', index: i, patch };
}

/**
 * Pure helper: collapse duplicate members when the same tag appears in both
 * Top View (plan placement with grid) and Side/Section View (no grid, e.g. "น.X").
 */
export function dedupeTopAndSideViews(members: ExtractedMember[]): ExtractedMember[] {
  const norm = (s: string) => s.trim().toUpperCase().replace(/\s+/g, '');
  const hasGrid = (m: ExtractedMember) => !!(m.gridLocation && /[\/\-]/.test(m.gridLocation));
  const out: ExtractedMember[] = [];
  const byKey = new Map<string, number>();

  for (const m of members) {
    const k = `${m.memberType}:${norm(m.tag)}`;
    const prevIdx = byKey.get(k);
    if (prevIdx === undefined) {
      byKey.set(k, out.length);
      out.push(m);
      continue;
    }
    const prev = out[prevIdx];
    const prevIsPlan = hasGrid(prev);
    const curIsPlan = hasGrid(m);
    // Two distinct plan grid locations are separate physical members — NEVER merge them!
    if (prevIsPlan && curIsPlan && prev.gridLocation !== m.gridLocation) {
      out.push(m);
      continue;
    }
    // Otherwise merge side/detail view into the plan member so it is counted ONCE
    const base = prevIsPlan ? prev : curIsPlan ? m : prev;
    const detail = base === prev ? m : prev;
    const mergedEv = [
      ...(base.provenance?.evidence || []),
      ...(detail.provenance?.evidence || []).filter(
        de => !(base.provenance?.evidence || []).some(be => be.page === de.page && be.label === de.label),
      ),
    ];
    out[prevIdx] = {
      ...base,
      width: base.width > 0 ? base.width : detail.width,
      depth: base.depth > 0 ? base.depth : detail.depth,
      length: base.length > 0 ? base.length : detail.length,
      topRebar: base.topRebar || detail.topRebar,
      bottomRebar: base.bottomRebar || detail.bottomRebar,
      stirrupRebar: base.stirrupRebar || detail.stirrupRebar,
      provenance: {
        confidence: Math.max(base.provenance?.confidence ?? 0.7, detail.provenance?.confidence ?? 0.7),
        fieldSources: { ...(detail.provenance?.fieldSources || {}), ...(base.provenance?.fieldSources || {}) },
        evidence: mergedEv,
      },
    };
  }
  return out;
}

/**
 * Pure ~3ms raster line extractor from binarized RGBA pixels:
 * recovers normalized horizontal (hsegs: [x0, y, x1]) and vertical (vsegs: [x, y0, y1])
 * structural grid/box lines so sheetReader.ts works on scanned drawings like vector PDFs.
 */
export function extractLineSegmentsFromBinarized(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  maxPerAxis = 350,
): { hsegs: [number, number, number][]; vsegs: [number, number, number][] } {
  const minH = Math.max(24, Math.floor(w * 0.035));
  const minV = Math.max(24, Math.floor(h * 0.035));
  const isDark = (x: number, y: number) => rgba[(y * w + x) * 4] < 140;

  const rawH: [number, number, number][] = [];
  for (let y = 0; y < h; y += 2) {
    let runStart = -1;
    let gap = 0;
    for (let x = 0; x < w; x++) {
      if (isDark(x, y)) {
        if (runStart < 0) runStart = x;
        gap = 0;
      } else if (runStart >= 0) {
        gap++;
        if (gap > 2) {
          const runEnd = x - gap;
          if (runEnd - runStart >= minH) rawH.push([runStart, y, runEnd]);
          runStart = -1;
          gap = 0;
        }
      }
    }
    if (runStart >= 0 && w - 1 - runStart >= minH) rawH.push([runStart, y, w - 1]);
  }

  const rawV: [number, number, number][] = [];
  for (let x = 0; x < w; x += 2) {
    let runStart = -1;
    let gap = 0;
    for (let y = 0; y < h; y++) {
      if (isDark(x, y)) {
        if (runStart < 0) runStart = y;
        gap = 0;
      } else if (runStart >= 0) {
        gap++;
        if (gap > 2) {
          const runEnd = y - gap;
          if (runEnd - runStart >= minV) rawV.push([x, runStart, runEnd]);
          runStart = -1;
          gap = 0;
        }
      }
    }
    if (runStart >= 0 && h - 1 - runStart >= minV) rawV.push([x, runStart, h - 1]);
  }

  // Collapse thick lines (adjacent scan rows/cols within 3px with overlapping spans)
  const mergedH: [number, number, number][] = [];
  for (const seg of rawH) {
    const prev = mergedH.find(m => Math.abs(m[1] - seg[1]) <= 3 && seg[0] <= m[2] + 4 && seg[2] >= m[0] - 4);
    if (prev) {
      prev[0] = Math.min(prev[0], seg[0]);
      prev[2] = Math.max(prev[2], seg[2]);
    } else {
      mergedH.push([...seg]);
    }
  }
  const mergedV: [number, number, number][] = [];
  for (const seg of rawV) {
    const prev = mergedV.find(m => Math.abs(m[0] - seg[0]) <= 3 && seg[1] <= m[2] + 4 && seg[2] >= m[1] - 4);
    if (prev) {
      prev[1] = Math.min(prev[1], seg[1]);
      prev[2] = Math.max(prev[2], seg[2]);
    } else {
      mergedV.push([...seg]);
    }
  }

  mergedH.sort((a, b) => (b[2] - b[0]) - (a[2] - a[0]));
  mergedV.sort((a, b) => (b[2] - b[1]) - (a[2] - a[1]));

  return {
    hsegs: mergedH.slice(0, maxPerAxis).map(([x0, y, x1]) => [x0 / w, y / h, x1 / w]),
    vsegs: mergedV.slice(0, maxPerAxis).map(([x, y0, y1]) => [x / w, y0 / h, y1 / h]),
  };
}

/** Deduplicate OCR words read twice in 4% tile overlap seams, keeping the higher-confidence word. */
export function dedupeTiledWords(words: OcrWord[]): OcrWord[] {
  const out: OcrWord[] = [];
  for (const w of words) {
    const wcx = (w.x0 + w.x1) / 2;
    const wcy = (w.y0 + w.y1) / 2;
    const norm = w.text.trim().toUpperCase();
    const dupIdx = out.findIndex(o => {
      if (o.text.trim().toUpperCase() !== norm) return false;
      const ocx = (o.x0 + o.x1) / 2;
      const ocy = (o.y0 + o.y1) / 2;
      return Math.abs(ocx - wcx) < 0.012 && Math.abs(ocy - wcy) < 0.012;
    });
    if (dupIdx < 0) {
      out.push(w);
    } else if (w.conf > out[dupIdx].conf) {
      out[dupIdx] = w;
    }
  }
  return out;
}

// Adaptive eng-only worker pool: 2 workers on 4-core, 4 on 8-core+, 1 on <=4GB RAM low-spec PCs
function optimalPoolSize(pageCount: number): number {
  if (pageCount <= 1) return 1;
  const mem = typeof navigator !== 'undefined' ? (navigator as any).deviceMemory : undefined;
  if (typeof mem === 'number' && mem <= 4) return 1;
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
  const maxW = cores >= 8 ? 4 : cores >= 4 ? 2 : 1;
  return Math.min(maxW, pageCount);
}

interface ScanWorker {
  recognize: (image: HTMLCanvasElement, options?: Record<string, unknown>, output?: Record<string, unknown>) => Promise<{ data: any }>;
  setParameters: (params: Record<string, any>) => Promise<any>;
  terminate: () => Promise<any>;
}

let scanPool: ScanWorker[] = [];
async function acquireScanPool(n: number): Promise<ScanWorker[]> {
  if (scanPool.length >= n) return scanPool.slice(0, n);
  const { createWorker } = await import('tesseract.js');
  const opts = localTessOpts();
  const needed = n - scanPool.length;
  const created = await Promise.all(
    Array.from({ length: needed }, async () => {
      const w = (await createWorker('eng+tha', 1, opts)) as unknown as ScanWorker;
      await w.setParameters({ tessedit_pageseg_mode: '11' as any });
      return w;
    }),
  );
  scanPool = [...scanPool, ...created];
  return scanPool.slice(0, n);
}

export async function terminateScanPool() {
  const pool = scanPool;
  scanPool = [];
  await Promise.all(pool.map(w => w?.terminate?.().catch(() => {})));
}

/**
 * Render one scanned PDF page (capped 2600px / 240 DPI so 2mm drawing tags & rebar notes stay crisp),
 * skip photos/3D renders in 0.3ms, extract raster hsegs/vsegs in ~3ms,
 * split tight ink area into 2x2 overlapping tiles, and OCR tiles in parallel across the worker pool.
 */
async function ocrScannedPageLight(doc: PdfDoc, page: number, workers: ScanWorker[], signal?: AbortSignal): Promise<PageOcr> {
  if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
  const pg = await doc.getPage(page);
  const vp1 = pg.getViewport({ scale: 1 });
  const maxDim = Math.max(vp1.width, vp1.height);
  const scale = Math.min(2600 / Math.max(1, maxDim), 240 / 72);
  const vp = pg.getViewport({ scale });
  const cw = Math.max(16, Math.ceil(vp.width));
  const ch = Math.max(16, Math.ceil(vp.height));

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, cw, ch);
  await pg.render({ canvasContext: ctx, viewport: vp } as any).promise;
  pg.cleanup();

  const img = ctx.getImageData(0, 0, cw, ch);
  // 0.3ms photo/3D-render skip — never waste OCR time on cover photos or perspectives
  // IMPORTANT: PageOcr.width/height MUST be PDF points (vp1, 72 DPI) because sheetReader.unitsPerMetre divides by pagePt!
  if (photoVerdict({ data: img.data, width: cw, height: ch, kind: 3 }, 1)) {
    canvas.width = 1;
    canvas.height = 1;
    return { page, width: vp1.width, height: vp1.height, words: [] };
  }

  // Contrast stretch + find tight ink bounding box so we don't OCR empty white borders
  const d = img.data;
  let minX = cw, minY = ch, maxX = 0, maxY = 0;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const i = (y * cw + x) * 4;
      const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      if (g < 190) {
        const v = Math.max(0, (g - 35) * 1.2);
        d[i] = d[i + 1] = d[i + 2] = v;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      } else {
        d[i] = d[i + 1] = d[i + 2] = 255;
      }
    }
  }
  ctx.putImageData(img, 0, 0);

  if (maxX <= minX || maxY <= minY) {
    canvas.width = 1;
    canvas.height = 1;
    return { page, width: vp1.width, height: vp1.height, words: [] };
  }

  // Tight ink box (+8px pad) split into 2x2 tiles (4% overlap) when large so 2mm labels are crisp
  // Note: hsegs/vsegs are intentionally omitted on scanned sheets (types.ts: vector sheets only),
  // because sheetReader.trimUndrawn() trims dimension-chain grids if thin dash-dot lines are missing from raster segs.
  const pad = 8;
  const rx = Math.max(0, minX - pad);
  const ry = Math.max(0, minY - pad);
  const rw = Math.min(cw - rx, maxX - rx + pad + 1);
  const rh = Math.min(ch - ry, maxY - ry + pad + 1);

  const cols = rw > 1300 ? 2 : 1;
  const rows = rh > 1300 ? 2 : 1;
  const ovX = cols > 1 ? Math.round(rw * 0.04) : 0;
  const ovY = rows > 1 ? Math.round(rh * 0.04) : 0;
  const tiles: { x: number; y: number; w: number; h: number; canvas: HTMLCanvasElement }[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const tx0 = rx + (c === 0 ? 0 : Math.floor(rw / 2) - ovX);
      const tx1 = rx + (c === cols - 1 ? rw : Math.ceil(rw / 2) + ovX);
      const ty0 = ry + (r === 0 ? 0 : Math.floor(rh / 2) - ovY);
      const ty1 = ry + (r === rows - 1 ? rh : Math.ceil(rh / 2) + ovY);
      const tw = Math.max(8, tx1 - tx0);
      const th = Math.max(8, ty1 - ty0);
      const tc = document.createElement('canvas');
      tc.width = tw;
      tc.height = th;
      tc.getContext('2d')!.drawImage(canvas, tx0, ty0, tw, th, 0, 0, tw, th);
      tiles.push({ x: tx0, y: ty0, w: tw, h: th, canvas: tc });
    }
  }
  canvas.width = 1;
  canvas.height = 1;

  const collected: OcrWord[] = [];
  let nextTile = 0;
  const runTileWorker = async (worker: ScanWorker) => {
    while (nextTile < tiles.length) {
      if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
      const tile = tiles[nextTile++];
      try {
        const { data } = await worker.recognize(tile.canvas, {}, { blocks: true });
        const rawWords: any[] = data.words?.length
          ? data.words
          : (data.blocks || []).flatMap((b: any) => (b.paragraphs || []).flatMap((p: any) => (p.lines || []).flatMap((l: any) => l.words || [])));
        for (const w of rawWords) {
          const text = (w.text || '').trim();
          if (!text || !w.bbox || (w.confidence ?? 0) < 25) continue;
          const x0 = Math.max(0, Math.min(1, (w.bbox.x0 + tile.x) / cw));
          const y0 = Math.max(0, Math.min(1, (w.bbox.y0 + tile.y) / ch));
          const x1 = Math.max(0, Math.min(1, (w.bbox.x1 + tile.x) / cw));
          const y1 = Math.max(0, Math.min(1, (w.bbox.y1 + tile.y) / ch));
          const vertical = (y1 - y0) * ch > (x1 - x0) * cw * 1.3 && text.length > 1;
          collected.push({ text, x0, y0, x1, y1, vertical, conf: Math.round(w.confidence || 0) });
        }
      } finally {
        tile.canvas.width = 1;
        tile.canvas.height = 1;
      }
    }
  };
  try {
    await Promise.all(workers.slice(0, Math.min(workers.length, tiles.length)).map(w => runTileWorker(w)));
  } finally {
    for (const t of tiles) { t.canvas.width = 1; t.canvas.height = 1; }
  }

  return { page, width: vp1.width, height: vp1.height, words: dedupeTiledWords(collected) };
}

/**
 * Full-Accuracy Lightweight Pipeline (0 MB ONNX/Paddle, <60 MB RAM peak, non-blocking):
 * - Digital PDF pages -> pageTextToOcr (<2ms/page)
 * - Built-in datasets with cachedOcr -> instant (<5ms/page)
 * - Scanned PDFs -> IndexedDB cache (<5ms/page) OR local Tesseract (capped 2000px, single reusable canvas)
 * - All pages -> sheetReader (separates plans vs section details) -> mergeSheetReadings -> dedupeTopAndSideViews
 */
export async function extractLitePages(
  doc: PdfDoc,
  selectedPages: number[],
  fileName: string,
  opts?: {
    cachedOcr?: PageOcr[];
    cachedBoqOcr?: PageText[];
    footingVariant?: string;
    fileHash?: string;
    skipScanOcr?: boolean;
    abortSignal?: AbortSignal;
  },
  onProgress?: (message: string, frac: number) => void,
): Promise<LiteExtractionResult> {
  const t0 = performance.now();
  const pages = selectedPages.length ? selectedPages : Array.from({ length: doc.numPages }, (_, i) => i + 1);
  const texts: PageText[] = [];
  for (let i = 0; i < pages.length; i++) {
    if (opts?.abortSignal?.aborted) throw new DOMException('aborted', 'AbortError');
    const p = pages[i];
    onProgress?.(`ตรวจโครงสร้างหน้า ${p} (${i + 1}/${pages.length})…`, 0.05 + 0.15 * ((i + 1) / pages.length));
    const pg = await doc.getPage(p);
    texts.push(toPageText(p, pg.getViewport({ scale: 1 }), (await pg.getTextContent()) as any));
    pg.cleanup();
  }

  const totalChars = texts.reduce((s, t) => s + t.items.reduce((a, it) => a + it.str.length, 0), 0);
  const hasTextLayer = totalChars >= 40;

  // 1. Parse BOQ ปร.4 if present (vector text or cached dataset BOQ)
  const boqSources = [...texts, ...(opts?.cachedBoqOcr || [])];
  const boqParsed = parseBoqPages(boqSources, fileName);
  const boqTotals = boqTotalsByVariant(boqParsed);
  const boq = Object.keys(boqTotals).length
    ? { fileName, variants: Object.keys(boqTotals), structuralByVariant: boqTotals, warnings: boqParsed.warnings }
    : null;

  // 2. Build PageOcr inputs (cached dataset OCR -> vector text -> IndexedDB OCR cache -> light local Tesseract)
  const ocrInputs: PageOcr[] = [];
  let ocrPagesRead = 0;
  let cachedPagesHit = 0;
  const boqPageSet = new Set(boqParsed.lines.map(l => l.page));

  if (opts?.cachedOcr?.length) {
    for (const o of opts.cachedOcr) {
      if (pages.includes(o.page)) { ocrInputs.push(o); cachedPagesHit++; }
    }
  } else {
    const scanQueue: { page: number; cacheKey?: string }[] = [];
    for (let i = 0; i < texts.length; i++) {
      if (opts?.abortSignal?.aborted) throw new DOMException('aborted', 'AbortError');
      const t = texts[i];
      if (boqPageSet.has(t.page)) continue;
      if (t.items.length >= 6) {
        ocrInputs.push(pageTextToOcr(t, t.width || 1000, t.height || 700));
        continue;
      }
      if (opts?.skipScanOcr) continue;
      const cacheKey = opts?.fileHash ? `${opts.fileHash}#v5p${t.page}` : undefined;
      if (cacheKey && ocrCacheStore) {
        try {
          const hit = await ocrCacheStore.get(cacheKey);
          if (hit && hit.words?.length) {
            ocrInputs.push(hit);
            cachedPagesHit++;
            continue;
          }
        } catch { /* ignore cache read errors */ }
      }
      scanQueue.push({ page: t.page, cacheKey });
    }

    if (scanQueue.length > 0) {
      // Each scanned page splits into up to 4 tiles, so even a 1-page drawing utilizes the full parallel pool
      const poolSize = optimalPoolSize(scanQueue.length * 4);
      onProgress?.(`เริ่มอ่านแบบสแกน ${scanQueue.length} หน้า (2×2 ชัดสูง · ${poolSize} workers)…`, 0.2);
      const workers = await acquireScanPool(poolSize);
      try {
        for (let i = 0; i < scanQueue.length; i++) {
          if (opts?.abortSignal?.aborted) throw new DOMException('aborted', 'AbortError');
          const job = scanQueue[i];
          await new Promise(r => setTimeout(r, 0));
          try {
            const ocr = await ocrScannedPageLight(doc, job.page, workers, opts?.abortSignal);
            ocrPagesRead++;
            ocrInputs.push(ocr);
            if (job.cacheKey && ocrCacheStore && ocr.words.length) {
              ocrCacheStore.put(job.cacheKey, ocr).catch(() => {});
            }
          } catch (err) {
            if ((err as Error)?.name === 'AbortError' || opts?.abortSignal?.aborted) throw err;
            ocrInputs.push({ page: job.page, width: 1000, height: 700, words: [] });
          }
          onProgress?.(`อ่านแล้ว ${i + 1}/${scanQueue.length} หน้า (${poolSize}x ขนาน)…`, 0.2 + 0.7 * ((i + 1) / scanQueue.length));
        }
      } finally {
        ocrInputs.sort((a, b) => a.page - b.page);
        void terminateScanPool();
      }
    }
  }

  onProgress?.('แยกแปลน / แบบขยาย และรวมรายการชิ้นส่วน…', 0.92);

  // 3. Parse structural general notes (f'c, fy, covering)
  const notes = extractStructuralNotesFromWords(ocrInputs.map(p => ({ page: p.page, words: p.words })));
  const materialSpecs: Partial<MaterialSpecs> | undefined =
    notes.evidenceSnippets.length ? applyGeneralNotesToSpecs(DEFAULT_MATERIAL_SPECS, notes) : undefined;

  // 4. Run 20ms deterministic sheetReader + sheetMerge (plans vs details, grids, spans, rebar)
  const readings: SheetReading[] = ocrInputs.length ? readSheets(ocrInputs).readings : [];
  const merged = readings.length
    ? mergeSheetReadings(readings, fileName, { ...DEFAULT_MERGE_ASSUMPTIONS, ...(opts?.footingVariant ? { footingVariant: opts.footingVariant } : {}) })
    : { members: [], completeness: [], notes: [] };

  const dedupedMembers = dedupeTopAndSideViews(merged.members);
  const warnings: string[] = [...(merged.notes || [])];
  if (!hasTextLayer && !opts?.cachedOcr?.length && ocrPagesRead === 0 && cachedPagesHit === 0) {
    warnings.push('ไฟล์นี้เป็นภาพสแกน — ใช้ "ลากครอบแถวบับเบิล" เพื่อสร้างผังกริด และ "ครอบอ่าน OCR" เฉพาะตารางแบบขยายได้ทันที');
  }

  return {
    members: dedupedMembers,
    readings,
    completeness: merged.completeness,
    pageCount: doc.numPages,
    materialSpecs,
    boq,
    warnings,
    elapsedMs: Math.round(performance.now() - t0),
    hasTextLayer: hasTextLayer || !!opts?.cachedOcr?.length || ocrPagesRead > 0 || cachedPagesHit > 0,
    ocrPagesRead,
    cachedPagesHit,
  };
}

// Local eng+tha Tesseract worker from public/tesseract/ — loaded ONLY on demand when user crops a region
let tessWorkerPromise: Promise<any> | null = null;

async function getTessWorker() {
  if (!tessWorkerPromise) {
    tessWorkerPromise = (async () => {
      const { createWorker } = await import('tesseract.js');
      return createWorker('eng+tha', 1, localTessOpts());
    })().catch(err => {
      tessWorkerPromise = null;
      throw err;
    });
  }
  return tessWorkerPromise;
}

/**
 * On-Demand ROI Crop OCR: crops ONLY the user-selected rectangle from the rendered page image,
 * boosts contrast at 2x scale, and runs local public/tesseract/ on that small patch.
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

  const scale = Math.min(2.5, Math.max(1.5, 1000 / Math.max(sw, sh)));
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
