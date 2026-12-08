/**
 * StructBOQ: structural concrete takeoff read in the browser, in four checked steps —
 * import the drawing (and check what was read), review, quantities (ปร.4 / ปร.5), compare with the real BOQ.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Header, type AppTab } from './components/Header';
import type { CompletenessFinding } from './engine/sheetMerge';
import { compareTakeoffWithBoq } from './engine/boqCompare';
import * as XLSX from 'xlsx';
import { buildBoqWorkbook, workbookFileName } from './export/excelWorkbook';
import { DocSourceContext } from './pdf/docContext';
import type { PdfDoc } from './pdf/browserPipeline';
import { ReviewWorkspace } from './components/ReviewWorkspace';
import { ReadingLog, type ReadingLogData } from './components/ReadingLog';
import { logEntryFor, addEntry, undoEntry, latestUndoable, readingSignature, savedReviewState, type ReviewLogEntry } from './engine/reviewLog';
import { indexedDbStore } from './pdf/pageCache';
import { base64ToBytes, bytesToBase64, cloneFloorMembers, DEFAULT_PRIVATE_PRICING, evaluateProjectQa, parseProjectArchive, type ProjectArchive, type ProjectBackup, seedPageGridFromReading, serializeProjectArchive, unusedBackupPdfs, type PageGrid, type PageGridMap, type PrivatePricingConfig } from './engine/projectTools';
import { buildPinnedPdfBlob } from './export/pinnedPdf';
import { BoqComparison, type BoqState, type DatasetInfo } from './components/BoqComparison';
import { UploadSection } from './components/UploadSection';
import { SummaryCards } from './components/SummaryCards';
import { QuantityTable } from './components/QuantityTable';
import { TraceabilityModal } from './components/TraceabilityModal';
import { ManualCalculator } from './components/ManualCalculator';
import { MaterialSpecsModal } from './components/MaterialSpecsModal';
import { FactorFModal } from './components/FactorFModal';
import { OfficialReportModal } from './components/OfficialReportModal';
import { SAMPLE_PROJECTS, SampleProject } from './data/sampleProjects';
import {
  computeProject,
  approvalFor,
  calcSnapshot,
  fingerprintOf,
  type DrawingRef,
  BOQProjectResult,
  CalculatedQuantity,
  ExtractedMember,
  MaterialSpecs,
  DEFAULT_MATERIAL_SPECS,
  normalizeMaterialSpecs,
  FactorFParams,
  DEFAULT_FACTOR_F_PARAMS,
} from './engine/qsEngine';

/** the PDF goes into saved/backup projects up to this size so reopening restores the drawing without blowing RAM */
const MAX_EMBED_PDF = 20 * 1024 * 1024;
/** last work in this browser (null where IndexedDB is unavailable); one record, key 'last' */
const backupStore = indexedDbStore<ProjectBackup>('structboq-backup', 'projects');
const BACKUP_SLOTS = ['last', 'previous'];
// the drawing is kept once per file here, not copied into every 2 s backup record
const backupPdfStore = indexedDbStore<Uint8Array>('structboq-backup-pdf', 'pdfs');
import type { Language } from './utils/translations';
import { swapDoc as swapSlot, destroyOnError } from './pdf/docLifecycle';
import { CheckCircle2, XCircle, Info, X, ClipboardCheck } from 'lucide-react';

import { fileIdentity as fileDrawing, fileKey } from './pdf/fileIdentity';
import type { PageSelection } from './pdf/pageSelection';
const revisionOf = (d: DrawingRef) => `${d.file} · ${d.sha256 ? d.sha256.slice(0, 16) : '(ไม่มี hash: เบราว์เซอร์ไม่อนุญาต)'}`;

export default function App() {
  const lang: Language = 'th';
  const theme = 'light' as const;

  const [activeTab, setActiveTab] = useState<AppTab>('import');
  const [selectedSampleId, setSelectedSampleId] = useState<string>('');
  
  // Material Specs & Unit Rates
  const [activeMaterialSpecs, setActiveMaterialSpecs] = useState<MaterialSpecs>(DEFAULT_MATERIAL_SPECS);
  const [isMaterialModalOpen, setIsMaterialModalOpen] = useState(false);

  // Factor F Parameters (แบบ ปร.5) & Private Pricing Mode
  const [activeFactorFParams, setActiveFactorFParams] = useState<FactorFParams>(DEFAULT_FACTOR_F_PARAMS);
  const [privatePricing, setPrivatePricing] = useState<PrivatePricingConfig>(DEFAULT_PRIVATE_PRICING);
  const [isFactorFModalOpen, setIsFactorFModalOpen] = useState(false);

  // Official Report Print Modal
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);

  // Store raw members so we can append custom ones cleanly
  const [activeMembers, setActiveMembers] = useState<ExtractedMember[]>([]);
  // Starts empty: nothing is shown until a drawing (or a demo) is opened
  const [currentProject, setCurrentProject] = useState<BOQProjectResult>(() => computeProject([], '', DEFAULT_MATERIAL_SPECS, DEFAULT_FACTOR_F_PARAMS));
  const [readingLog, setReadingLog] = useState<ReadingLogData | null>(null);
  const [ocrPages, setOcrPages] = useState<any[]>([]);
  const [pageGrids, setPageGrids] = useState<PageGridMap>({});
  const [cadPreviewUrl, setCadPreviewUrl] = useState<string | null>(null);
  const [reviewLog, setReviewLog] = useState<ReviewLogEntry[]>([]);
  /** typed reviewer name (kept in this browser) and the opened drawing file as name · SHA-256 prefix */
  const [reviewer, setReviewer] = useState(() => { try { return localStorage.getItem('structboq_reviewer') || ''; } catch { return ''; } });
  const [revision, setRevision] = useState<string>();
  /** the opened drawing file every approval is bound to (null for samples and datasets) */
  const drawingRef = useRef<DrawingRef | null>(null);
  /** stops the read in progress (a file read in this browser can take minutes) */
  const readAbort = useRef<AbortController | null>(null);
  const compute = (members: ExtractedMember[], name: string, specs: MaterialSpecs, factorF: FactorFParams) =>
    computeProject(members, name, specs, factorF, drawingRef.current);
  const changeReviewer = (name: string) => {
    setReviewer(name);
    try { localStorage.setItem('structboq_reviewer', name); } catch { /* blocked storage: name lasts this session */ }
  };
  const stamp = <T,>(x: T): T => ({ ...x, by: reviewer.trim() || undefined, revision });
  /** storage key + the reading the saved review was made on */
  const reviewStore = useRef<{ key: string; base: string } | null>(null);
  /** the last opened drawing had a review of an earlier reading, now in the 'previous' backup */
  const staleReview = useRef(false);

  const [isProcessing, setIsProcessing] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [filterStatus, setFilterStatus] = useState<string>('ALL');
  const [selectedItemForTrace, setSelectedItemForTrace] = useState<CalculatedQuantity | null>(null);
  const [notification, setNotification] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);

  // Source drawing loaded in the browser (pages rendered locally for evidence) and the real BOQ
  const [docId, setDocId] = useState<string | undefined>(undefined);
  const drawingDoc = useRef<{ doc: PdfDoc; key: string } | null>(null);
  const drawingPdfBytes = useRef<{ name: string; bytes: Uint8Array } | null>(null);
  const saveFileHandle = useRef<any>(null);
  const boqDoc = useRef<{ doc: PdfDoc; key: string } | null>(null);
  const [docVersion, setDocVersion] = useState(0);
  const [progress, setProgress] = useState<{ message: string; frac: number } | null>(null);
  const pipeline = () => import('./pdf/browserPipeline');
  const pageUrlFor = (ref: React.MutableRefObject<{ doc: PdfDoc; key: string } | null>) =>
    async (page: number, dpi: number) => {
      if (!ref.current) throw new Error('no document');
      const { renderPageUrl } = await pipeline();
      return renderPageUrl(ref.current.doc, page, dpi, ref.current.key);
    };
  const drawingPageUrl = useCallback(pageUrlFor(drawingDoc), [docVersion]);
  const boqPageUrl = useCallback(pageUrlFor(boqDoc), [docVersion]);
  const swapDoc = (ref: typeof drawingDoc, next: { doc: PdfDoc; key: string } | null) => swapSlot(ref, next, [drawingDoc, boqDoc]);
  const [boq, setBoq] = useState<BoqState | null>(null);
  const [boqVariant, setBoqVariant] = useState<string>('');
  const [isBoqUploading, setIsBoqUploading] = useState(false);
  const [datasets, setDatasets] = useState<DatasetInfo[]>([]);
  const [loadingDatasetId, setLoadingDatasetId] = useState<string | null>(null);
  const [completeness, setCompleteness] = useState<CompletenessFinding[]>([]);

  useEffect(() => { window.scrollTo({ top: 0 }); }, [activeTab]);

  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}datasets/index.json`).then(r => r.json()).then(d => setDatasets(d.datasets || [])).catch(() => {});
  }, []);

  /** What the automatic reading produced — a saved review only applies to the same reading. */
  /** Restores reviewer edits, decisions and their history saved for the same drawing in this browser. */
  const restoreReview = (name: string, members: ExtractedMember[]): { members: ExtractedMember[]; log: ReviewLogEntry[]; stale?: boolean } => {
    const key = `structboq_review2::${name}`;
    const base = readingSignature(members);
    reviewStore.current = { key, base };
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return { members, log: [] };
      const saved = JSON.parse(raw);
      const state = savedReviewState(saved, members);
      if (state === 'same') return { members: saved.members, log: saved.log || [] };
      // a review of an earlier reading of this drawing: the next save overwrites its key, so it goes to the 'previous' backup first
      if (state === 'stale' && backupStore && saved.members?.length) {
        backupPdf().then(pdf => backupStore.put('previous', {
          savedAt: new Date().toISOString(), projectName: `${name.split('#')[0]} (ผลตรวจทานของผลอ่านรุ่นก่อน)`, memberCount: saved.members.length,
          raw: serializeProjectArchive({ projectName: name.split('#')[0], members: saved.members, reviewLog: saved.log || [] }),
          ...pdf,
        })).then(refreshBackupInfo).catch(() => {});
        return { members, log: [], stale: true };
      }
      return { members, log: [] };
    } catch {
      return { members, log: [] };
    }
  };
  const saveReview = (members: ExtractedMember[], log: ReviewLogEntry[]) => {
    if (!reviewStore.current) return;
    const payload = JSON.stringify({ base: reviewStore.current.base, members, log });
    try {
      localStorage.setItem(reviewStore.current.key, payload);
    } catch {
      // Prune oldest review entry from another file and retry once before alerting the reviewer
      try {
        const otherKeys = Object.keys(localStorage).filter(k => k.startsWith('structboq_review2::') && k !== reviewStore.current!.key);
        if (otherKeys.length) {
          localStorage.removeItem(otherKeys[0]);
          localStorage.setItem(reviewStore.current.key, payload);
          setNotification({ message: `พื้นที่เบราว์เซอร์เต็ม — ลบผลตรวจทานที่เก็บไว้ของแบบ "${otherKeys[0].slice('structboq_review2::'.length)}" เพื่อเก็บงานนี้ (ถ้ายังต้องใช้ ให้เปิดไฟล์ .structboq.json ของแบบนั้น)`, type: 'info' });
          return;
        }
      } catch { /* fall through to notify */ }
      setNotification({ message: 'พื้นที่เก็บข้อมูลในเบราว์เซอร์เต็ม — กด "บันทึกโปรเจกต์" เพื่อสำรองผลตรวจทานไว้เป็นไฟล์', type: 'error' });
    }
  };

  const applyExtraction = (data: any, label: string) => {
    setRevision(undefined);
    const members0: ExtractedMember[] = data.members || [];
    const restored0 = restoreReview(data.reviewKey || data.fileName || label, members0);
    const members = restored0.members;
    setReviewLog(restored0.log);
    staleReview.current = !!restored0.stale;
    const effectiveSpecs = data.audit?.material_specs
      ? normalizeMaterialSpecs({ ...DEFAULT_MATERIAL_SPECS, ...data.audit.material_specs })
      : DEFAULT_MATERIAL_SPECS;
    setActiveMaterialSpecs(effectiveSpecs);
    setActiveMembers(members);
    const result = compute(members, data.datasetName || data.fileName || label, effectiveSpecs, activeFactorFParams);
    const a = data.audit || {};
    result.audit = {
      fileName: a.file_name || data.fileName,
      fileType: a.file_type || 'PDF',
      isScanned: !!a.is_scanned,
      pageOrLayerCount: a.page_or_layer_count || 0,
      detectedUnit: a.detected_unit || 'm',
      entitiesParsed: members.length,
      warnings: [...(a.warnings || []), ...(data.mergeNotes || []), ...((data.visionErrors || []).map((e: any) => `Vision อ่านหน้า ${e.page} ไม่สำเร็จ: ${e.error}`))],
      textDensity: a.text_density,
      materialSpecs: effectiveSpecs,
      docId: data.docId,
      pages: a.pages,
    };
    setCurrentProject(result);
    setDocId(data.docId);
    setCompleteness(data.completeness || []);
    if (data.boq) {
      setBoq({ ...data.boq, docId: data.docId });
      const v = data.boq.variants.find((x: string) => data.boqVariant && x.includes(data.boqVariant)) || data.boq.variants[0];
      setBoqVariant(v);
    } else {
      setBoq(null);
      setBoqVariant('');
      swapDoc(boqDoc, null);
    }
    setSelectedSampleId('');
    setFilterStatus('ALL');
    return { result, restored: members !== members0 };
  };

  /** Runs the in-browser pipeline on a loaded PDF and shows the result. */
  const processPdf = async (doc: PdfDoc, fileName: string, opts: { pages?: string; cachedOcr?: any[]; cachedBoqOcr?: any[]; boqVariant?: string; datasetName?: string; footingVariant?: string; reviewKey?: string; abortSignal?: AbortSignal; roiPages?: number[] }) => {
    const key = `${fileName}:${Date.now()}`;
    // the shown document changes only once this file was read: a failed read leaves the previous file on screen
    const out = await destroyOnError(doc, async () => (await pipeline()).extractInBrowser(doc, fileName, { pages: opts.pages, cachedOcr: opts.cachedOcr, cachedBoqOcr: opts.cachedBoqOcr, footingVariant: opts.footingVariant, fileSha: drawingRef.current?.sha256, abortSignal: opts.abortSignal, roiPages: opts.roiPages }, (message, frac) => { if (!opts.abortSignal?.aborted) setProgress({ message, frac }); }));
    swapDoc(drawingDoc, { doc, key });
    if (out.boq) swapDoc(boqDoc, { doc, key });
    const readPages = new Set(out.readings.map(r => r.page));
    setReadingLog({ readings: out.readings, skipped: out.skipped, emptyPages: out.ocrPages.map(p => p.page).filter(p => !readPages.has(p)), notes: out.mergeNotes, timing: out.timing });
    setOcrPages(out.ocrPages || []);
    setCadPreviewUrl(null);
    const seededGrids: PageGridMap = {};
    for (const r of out.readings) {
      const g = seedPageGridFromReading(r);
      if (g) seededGrids[r.page] = g;
    }
    setPageGrids(seededGrids);
    setDocVersion(v => v + 1);
    return applyExtraction({
      fileName, datasetName: opts.datasetName, reviewKey: opts.reviewKey, docId: 'local', members: out.members, completeness: out.completeness,
      mergeNotes: out.mergeNotes, boq: out.boq, boqVariant: opts.boqVariant,
      audit: {
        file_name: fileName, file_type: out.ocrPages.length ? 'PDF (อ่านในเบราว์เซอร์ + OCR)' : 'PDF (ข้อความดิจิทัล)',
        is_scanned: out.ocrPages.length > 0, page_or_layer_count: out.pageCount, detected_unit: 'm', warnings: out.warnings,
        material_specs: out.materialSpecs,
      },
    }, fileName);
  };

  /** Opening another drawing replaces the open work; ask once the user has reviewed something. */
  const keepOpenWork = () => reviewLog.length > 0 && !window.confirm(`เปิดงานใหม่แทนงานที่เปิดอยู่ "${currentProject.projectName || ''}" (ตรวจทานแล้ว ${reviewLog.length} รายการ)? งานเดิมเก็บไว้ที่สำเนาสำรอง (ก่อนหน้า)`);

  const handleLoadDataset = async (id: string) => {
    const ds: any = datasets.find(d => d.id === id);
    if (!ds || keepOpenWork()) return;
    setLoadingDatasetId(id);
    drawingRef.current = null;
    try {
      setProgress({ message: `ดาวน์โหลดแบบ ${ds.name}…`, frac: 0.05 });
      const [pdfBuf, ocr, boqOcr] = await Promise.all([
        fetch(`${import.meta.env.BASE_URL}${ds.pdf}`).then(r => { if (!r.ok) throw new Error(r.statusText); return r.arrayBuffer(); }),
        fetch(`${import.meta.env.BASE_URL}${ds.ocr}`).then(r => r.json()),
        ds.boqOcr ? fetch(`${import.meta.env.BASE_URL}${ds.boqOcr}`).then(r => r.json()) : Promise.resolve(null),
      ]);
      const { loadPdf } = await pipeline();
      drawingPdfBytes.current = { name: ds.pdf.split('/').pop(), bytes: new Uint8Array(pdfBuf.slice(0)) };
      saveFileHandle.current = null;
      const doc = await loadPdf(pdfBuf);
      const { result, restored } = await processPdf(doc, ds.pdf.split('/').pop(), { cachedOcr: ocr.pages, cachedBoqOcr: boqOcr?.pages, boqVariant: ds.boqVariant, datasetName: ds.name, footingVariant: ds.footingVariant });
      setNotification({
        message: `${ds.name.split(' — ')[0]}: ${result.totalItemsCount} รายการ · รอตรวจ ${result.needsReviewCount}${restored ? ' · กู้คืนผลตรวจทานเดิม' : ''}${staleReview.current ? ' · ผลอ่านเปลี่ยนจากครั้งก่อน: ผลตรวจทานเดิมเก็บไว้ที่สำเนาสำรอง (ก่อนหน้า)' : ''}`,
        type: 'success',
      });
    } catch (err) {
      setNotification({ message: 'โหลดชุดแบบจริงไม่สำเร็จ: ' + (err as Error).message, type: 'error' });
    } finally {
      setLoadingDatasetId(null);
      setProgress(null);
    }
  };

  const handleUploadBoq = async (file: File) => {
    setIsBoqUploading(true);
    try {
      const { loadPdf } = await pipeline();
      const { toPageText } = await import('./pdf/pdfText');
      const { parseBoqPages, boqTotalsByVariant } = await import('./pdf/boqParser');
      const doc = await loadPdf(await file.arrayBuffer());
      const { parsed, totals } = await destroyOnError(doc, async () => {
        const texts = [];
        for (let i = 1; i <= doc.numPages; i++) {
          const pg = await doc.getPage(i);
          const vp = pg.getViewport({ scale: 1 });
          texts.push(toPageText(i, vp, (await pg.getTextContent()) as any));
        }
        let parsed = parseBoqPages(texts, file.name);
        let totals = boqTotalsByVariant(parsed);
        if (!Object.keys(totals).length) {
          // ปร.4 drawn with outlined Thai fonts: read the pages without a text layer by Thai OCR
          const { ocrBoqInBrowser } = await pipeline();
          const textless = texts.filter(t => t.items.map(i => i.str).join('').trim().length < 40).map(t => t.page);
          const ocrPages = await ocrBoqInBrowser(doc, textless, (message, frac) => setProgress({ message, frac }));
          setProgress(null);
          parsed = parseBoqPages([...texts, ...ocrPages], file.name);
          totals = boqTotalsByVariant(parsed);
          if (Object.keys(totals).length) parsed.warnings.push(`อ่านด้วย OCR ภาษาไทย ${ocrPages.length} หน้า — ตรวจตัวเลขกับหน้า BOQ ก่อนใช้`);
        }
        if (!Object.keys(totals).length) throw new Error('ไม่พบตาราง ปร.4 ที่อ่านได้ในไฟล์นี้');
        return { parsed, totals };
      });
      swapDoc(boqDoc, { doc, key: `${file.name}:${Date.now()}` });
      setDocVersion(v => v + 1);
      setBoq({ fileName: file.name, variants: Object.keys(totals), structuralByVariant: totals, warnings: parsed.warnings, docId: 'local' });
      setBoqVariant(Object.keys(totals)[0]);
      setNotification({ message: `อ่าน BOQ ${file.name} สำเร็จ (${parsed.lines.length} บรรทัด, ${Object.keys(totals).length} รูปแบบ)`, type: 'success' });
    } catch (err) {
      setNotification({ message: 'อ่าน BOQ ไม่สำเร็จ: ' + (err as Error).message, type: 'error' });
    } finally {
      setIsBoqUploading(false);
    }
  };

  /** Members changed by the reviewer: recompute, log the change, remember in this browser. */
  const commitMembers = (next: ExtractedMember[], log: ReviewLogEntry[]) => {
    setActiveMembers(next);
    setReviewLog(log);
    const recomputed = compute(next, currentProject.projectName, activeMaterialSpecs, activeFactorFParams);
    recomputed.audit = currentProject.audit;
    setCurrentProject(recomputed);
    saveReview(next, log);
  };

  const handleUpdateMembers = (updates: { index: number; patch: Partial<ExtractedMember> }[]) => {
    // a decision must say who made it (the review screens ask for the name first; this is the backstop)
    const decided = (u: { index: number; patch: Partial<ExtractedMember> }) => !!u.patch.review && u.patch.review !== activeMembers[u.index]?.review;
    if (updates.some(decided) && !reviewer.trim()) {
      setNotification({ message: 'กรอกชื่อผู้ตรวจก่อนอนุมัติหรือไม่นับ', type: 'error' });
      return;
    }
    const next = activeMembers.map((m, i) => {
      const u = updates.filter(x => x.index === i);
      return u.length ? u.reduce((acc, x) => {
        const merged = { ...acc, ...x.patch };
        if (!decided(x)) return merged;
        // an approval is bound to everything its quantities were calculated from: these specs, this drawing, this engine
        const review = stamp(x.patch.review!);
        return { ...merged, review: review.status === 'approved' ? { ...approvalFor(merged, review.note, activeMaterialSpecs, drawingRef.current), by: review.by, revision: review.revision } : review };
      }, m) : m;
    });
    const entry = logEntryFor(activeMembers, next, updates.map(u => u.index));
    const fp = (m: ExtractedMember) => fingerprintOf(calcSnapshot(m, activeMaterialSpecs, drawingRef.current));
    commitMembers(next, entry ? [...reviewLog, stamp({
      ...entry,
      fingerprintBefore: entry.indices.map(i => fp(activeMembers[i])),
      fingerprintAfter: entry.indices.map(i => fp(next[i])),
      refs: entry.indices.map(i => ({ itemId: currentProject.items.find(it => it.memberIndex === i)?.itemId, tag: next[i].tag, grid: next[i].gridLocation, level: next[i].level })),
    })] : reviewLog);
  };

  const handleUndo = (id: string) => {
    const e = reviewLog.find(x => x.id === id);
    if (!e) return;
    commitMembers(undoEntry(activeMembers, e), reviewLog.map(x => (x.id === id ? { ...x, undoneAt: new Date().toISOString() } : x)));
    setNotification({ message: `ย้อนการแก้ ${e.tags.join(', ')} แล้ว`, type: 'info' });
  };

  const pendingReview = useMemo(
    () => currentProject.items.filter(it => it.status === 'NEEDS_REVIEW' && !it.review).length,
    [currentProject],
  );

  // Switch to another preloaded sample
  const handleSelectSample = (sample: SampleProject) => {
    if (keepOpenWork()) return;
    setSelectedSampleId(sample.id);
    setReadingLog(null);
    setReviewLog([]);
    reviewStore.current = null;
    setRevision(undefined);
    drawingRef.current = null;
    setDocId(undefined);
    swapDoc(drawingDoc, null);
    drawingPdfBytes.current = null;
    saveFileHandle.current = null;
    setPageGrids({});
    setCadPreviewUrl(null);
    swapDoc(boqDoc, null);
    setBoq(null);
    setCompleteness([]);
    setActiveMembers(sample.members);
    const computed = compute(sample.members, sample.name, activeMaterialSpecs, activeFactorFParams);
    computed.audit = {
      fileName: sample.fileName,
      fileType: sample.fileFormat === 'HYBRID' ? 'PDF' : sample.fileFormat,
      isScanned: sample.fileFormat === 'HYBRID',
      pageOrLayerCount: sample.fileFormat === 'PDF' ? 2 : 8,
      detectedUnit: sample.fileFormat === 'DXF' && sample.id.includes('warehouse') ? 'mm' : 'm',
      entitiesParsed: sample.members.length,
      warnings: sample.fileFormat === 'HYBRID' ? [lang === 'th' ? 'ตรวจพบชุดทดสอบแบบสแกน; เปิดระบบตรวจสอบภาพสแกน' : 'Scanned drawing test detected; raster image validation active'] : [],
      materialSpecs: activeMaterialSpecs,
    };
    setCurrentProject(computed);
    setFilterStatus('ALL');
    setNotification({
      message: `ตัวอย่างสาธิต (ข้อมูลสมมติ): ${sample.name}`,
      type: 'info',
    });
  };

  // Handle adding custom manual member from the Sandbox
  const handleAddManualMember = (newMember: ExtractedMember) => {
    const updatedMembers = [...activeMembers, newMember];
    setActiveMembers(updatedMembers);
    const log = [...reviewLog, stamp(addEntry([newMember], activeMembers.length, 'เพิ่มเองจากหน้าคำนวณเอง'))];
    setReviewLog(log);
    saveReview(updatedMembers, log);
    const updatedProject = compute(updatedMembers, currentProject.projectName || 'Custom Project', activeMaterialSpecs, activeFactorFParams);
    
    if (currentProject.audit) {
      updatedProject.audit = {
        ...currentProject.audit,
        entitiesParsed: updatedMembers.length,
        materialSpecs: activeMaterialSpecs,
      };
    }

    setCurrentProject(updatedProject);
    setNotification({
      message: `เพิ่ม ${newMember.tag} แล้ว`,
      type: 'success',
    });
  };

  // Handle saving & updating material specifications
  const handleSaveMaterialSpecs = (updatedSpecs: MaterialSpecs) => {
    setActiveMaterialSpecs(updatedSpecs);
    const recomputed = compute(activeMembers, currentProject.projectName || 'Project', updatedSpecs, activeFactorFParams);
    if (currentProject.audit) {
      recomputed.audit = {
        ...currentProject.audit,
        materialSpecs: updatedSpecs,
      };
    }
    setCurrentProject(recomputed);
    setNotification({
      message: `ใช้สเปก ${updatedSpecs.concreteGrade} และคำนวณราคาใหม่แล้ว`,
      type: 'success',
    });
  };

  // Handle saving Factor F parameters
  const handleSaveFactorF = (params: FactorFParams) => {
    setActiveFactorFParams(params);
    const recomputed = compute(activeMembers, currentProject.projectName || 'Project', activeMaterialSpecs, params);
    if (currentProject.audit) {
      recomputed.audit = currentProject.audit;
    }
    setCurrentProject(recomputed);
    setNotification({
      message: `Factor F = ${recomputed.factorF}`,
      type: 'success',
    });
  };

  // Upload of PDF or DXF — read entirely in the browser
  /** optional step before reading: find the bubble grid of each chosen page (no OCR), show it, and let the user OCR only inside it */
  const askRoiPages = async (doc: PdfDoc, pages: string | undefined, signal: AbortSignal): Promise<number[]> => {
    const { parsePageSpec, detectPageGridInBrowser } = await pipeline();
    const list = parsePageSpec(pages, doc.numPages) ?? Array.from({ length: doc.numPages }, (_, i) => i + 1);
    const lines: string[] = [], found: number[] = [];
    for (const [i, p] of list.entries()) {
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      setProgress({ message: `ตรวจกริดหน้า ${p} (${i + 1}/${list.length})…`, frac: 0.05 + 0.1 * (i / list.length) });
      const g = await detectPageGridInBrowser(doc, p);
      const label = (ls: string[]) => ls.map(l => l || '?').join(',');
      if (!('reason' in g)) found.push(p);
      lines.push('reason' in g ? `หน้า ${p}: ไม่พบกริด (${g.reason}) → อ่านเต็มหน้า`
        : `หน้า ${p}: กริด ${g.x.length}×${g.y.length} เส้น · ${label(g.labels.x)} / ${label(g.labels.y)}`);
    }
    const ok = window.confirm(`ผลตรวจกริด (ป้ายที่อ่านไม่ออกแสดงเป็น ?)\n\n${lines.join('\n')}\n\nตกลง = OCR เฉพาะในกรอบกริด (เร็วขึ้น แต่หมายเหตุนอกกรอบและกรอบชื่อแบบด้านข้างจะไม่ถูกอ่าน) · ยกเลิก = อ่านเต็มหน้าตามปกติ`);
    return ok ? found : [];
  };

  const handleFileUpload = async (file: File, pages?: string, selection?: PageSelection, trackGrid = false) => {
    if (keepOpenWork()) return;
    setIsProcessing(true);
    setNotification(null);
    const ac = new AbortController();
    readAbort.current = ac;
    // the file on screen keeps its own bytes if this read fails or is stopped: approvals are bound to them
    const shownDrawing = drawingRef.current;
    let finished = false;
    try {
      const drawing = await fileDrawing(file);
      // pages chosen on other bytes are not pages of this file
      if (selection && selection.fileHash !== fileKey(file, drawing)) throw new Error('หน้าที่เลือกเป็นของไฟล์อื่น — เปิดไฟล์แล้วเลือกหน้าใหม่');
      drawingRef.current = drawing;
      // a saved review belongs to these bytes, not to whatever file later has the same name
      const reviewKey = `${file.name}#${drawing.sha256 ?? fileKey(file, drawing)}`;
      const rev = revisionOf(drawing);
      const ext = file.name.split('.').pop()?.toLowerCase();
      let outcome: { result: BOQProjectResult; restored: boolean };
      let foundBoq = false;
      if (ext === 'dxf' || ext === 'dwg') {
        if (ext === 'dwg') setProgress({ message: 'กำลังแปลงไฟล์ DWG ในเบราว์เซอร์ (WASM)…', frac: 0.25 });
        const { parseDxf, renderCadPreviewUrl } = await import('./pdf/dxfParser');
        const r = ext === 'dwg'
          ? await (await import('./pdf/dwgParser')).parseDwg(await file.arrayBuffer(), file.name)
          : parseDxf(await file.text(), file.name);
        swapDoc(drawingDoc, null);
        drawingPdfBytes.current = null;
        saveFileHandle.current = null;
        setPageGrids({});
        setReadingLog(null);
        const cadUrl = renderCadPreviewUrl(r.preview);
        setCadPreviewUrl(cadUrl);
        outcome = applyExtraction({
          fileName: file.name, reviewKey, members: r.members, completeness: [], mergeNotes: [],
          audit: { file_name: file.name, file_type: ext === 'dwg' ? 'DWG' : 'DXF', page_or_layer_count: r.layerCount, detected_unit: r.unit, warnings: r.warnings },
        }, file.name);
        setDocId(cadUrl ? 'cad' : undefined);
        if (cadUrl) setActiveTab('review');
      } else {
        setProgress({ message: 'เปิดไฟล์ PDF…', frac: 0.02 });
        const { loadPdf } = await pipeline();
        const rawBuf = await file.arrayBuffer();
        drawingPdfBytes.current = { name: file.name, bytes: new Uint8Array(rawBuf.slice(0)) };
        saveFileHandle.current = null;
        const doc = await loadPdf(rawBuf);
        const roiPages = trackGrid ? await askRoiPages(doc, pages, ac.signal) : undefined;
        outcome = await processPdf(doc, file.name, { pages, reviewKey, abortSignal: ac.signal, roiPages });
        foundBoq = !!boqDoc.current && boqDoc.current.doc === doc;
      }
      finished = true;
      const { result, restored } = outcome;
      setRevision(rev);
      setNotification({
        message: `${file.name}: ${result.totalItemsCount} รายการ · รอตรวจ ${result.needsReviewCount}${foundBoq ? ' · พบ BOQ ปร.4 ในไฟล์' : ''}${restored ? ' · กู้คืนผลตรวจทานเดิม' : ''}${staleReview.current ? ' · ผลอ่านเปลี่ยนจากครั้งก่อน: ผลตรวจทานเดิมเก็บไว้ที่สำเนาสำรอง (ก่อนหน้า)' : ''}`,
        type: result.totalItemsCount ? 'success' : 'info',
      });
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        setNotification({ message: 'หยุดการอ่านแล้ว — หน้าที่อ่านเสร็จแล้วถูกเก็บไว้ ไม่ต้องอ่านซ้ำ', type: 'info' });
        return;
      }
      console.error('File reading failed', err);
      setNotification({
        message: `อ่านแบบไม่สำเร็จ: ${(err as Error).message}`,
        type: 'error',
      });
    } finally {
      if (!finished) drawingRef.current = shownDrawing;
      if (readAbort.current === ac) readAbort.current = null;
      setIsProcessing(false);
      setProgress(null);
    }
  };

  const archiveData = () => ({
    projectName: currentProject.projectName || 'structboq',
    members: activeMembers,
    materialSpecs: activeMaterialSpecs,
    factorFParams: activeFactorFParams,
    privatePricing,
    reviewLog,
    ...(Object.keys(pageGrids).length ? { pageGrids } : {}),
  });
  const embeddablePdf = () => {
    const pdfRec = drawingPdfBytes.current;
    return pdfRec && pdfRec.bytes.length <= MAX_EMBED_PDF ? pdfRec : null;
  };

  const handleSaveProject = async () => {
    if (!activeMembers.length) return;
    const embedPdf = embeddablePdf();
    const raw = serializeProjectArchive({
      ...archiveData(),
      ...(embedPdf ? { pdfFileName: embedPdf.name, pdfBase64: bytesToBase64(embedPdf.bytes) } : {}),
    });
    const suggestedName = `${(currentProject.projectName || 'project').replace(/[\\/:*?"<>|]+/g, '_')}.structboq.json`;
    try {
      const picker = (window as any).showSaveFilePicker;
      if (typeof picker === 'function') {
        const handle = saveFileHandle.current || await picker({
          suggestedName,
          types: [{ description: 'StructBOQ Project', accept: { 'application/json': ['.structboq.json', '.json'] } }],
        });
        saveFileHandle.current = handle;
        const writable = await handle.createWritable();
        await writable.write(raw);
        await writable.close();
        setNotification({ message: `บันทึก ${suggestedName}${embedPdf ? ' (รวมไฟล์แบบ PDF)' : ''} แล้ว`, type: 'success' });
        return;
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      saveFileHandle.current = null;
    }
    const blob = new Blob([raw], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = suggestedName;
    a.click();
    URL.revokeObjectURL(url);
    setNotification({ message: `บันทึกไฟล์โปรเจกต์${embedPdf ? ' (รวมไฟล์แบบ PDF)' : ''} แล้ว`, type: 'success' });
  };

  // Backup: 2 s after the last change, keep the whole project (and its PDF) in this browser
  // two slots: opening another project moves the old backup to 'previous' instead of overwriting it
  const [backupInfo, setBackupInfo] = useState<{ slot: string; savedAt: string; projectName: string; memberCount: number }[]>([]);
  const refreshBackupInfo = () => {
    if (!backupStore) return;
    Promise.all(BACKUP_SLOTS.map(slot => backupStore.get(slot).then(b => (b ? { slot, savedAt: b.savedAt, projectName: b.projectName, memberCount: b.memberCount } : null))))
      .then(list => setBackupInfo(list.filter(x => x !== null)))
      .catch(() => {});
  };
  useEffect(refreshBackupInfo, []);
  /** Store the open drawing in the backup PDF store once (per loaded file) and give the record's pointer to it. */
  const storedPdf = useRef<{ bytes: Uint8Array; key: string } | null>(null);
  const backupPdf = async (): Promise<Pick<ProjectBackup, 'pdfFileName' | 'pdfKey'>> => {
    const pdf = embeddablePdf();
    if (!pdf || !backupPdfStore) return {};
    if (storedPdf.current?.bytes !== pdf.bytes) {
      const key = `${Date.now()}:${pdf.name}`;
      await backupPdfStore.put(key, pdf.bytes);
      storedPdf.current = { bytes: pdf.bytes, key };
    }
    return { pdfFileName: pdf.name, pdfKey: storedPdf.current.key };
  };
  const pruneBackupPdfs = async () => {
    if (!backupStore || !backupPdfStore) return;
    const backups = await Promise.all(BACKUP_SLOTS.map(s => backupStore.get(s)));
    for (const k of unusedBackupPdfs(backups, await backupPdfStore.keys())) await backupPdfStore.delete(k);
  };
  useEffect(() => {
    if (!activeMembers.length || !backupStore) return;
    const t = setTimeout(() => {
      const base = {
        savedAt: new Date().toISOString(),
        projectName: currentProject.projectName || 'structboq',
        memberCount: activeMembers.length,
        raw: serializeProjectArchive(archiveData()),
      };
      let rec: ProjectBackup;
      backupPdf()
        .then(pdf => { rec = { ...base, ...pdf }; return backupStore.get('last'); })
        .then(old => (old && old.projectName !== rec.projectName ? backupStore.put('previous', old) : undefined))
        .then(() => backupStore.put('last', rec))
        .then(pruneBackupPdfs)
        .then(refreshBackupInfo)
        .catch(() => { /* storage full or blocked: Ctrl+S still saves a file */ });
    }, 2000);
    return () => clearTimeout(t);
  }, [activeMembers, reviewLog, pageGrids, activeMaterialSpecs, activeFactorFParams, privatePricing]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && activeMembers.length > 0) {
        e.preventDefault();
        void handleSaveProject();
      }
      // Ctrl+Z undoes the newest review action — but not while typing, where it undoes the text
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing && reviewLog.some(x => !x.undoneAt)) {
        e.preventDefault();
        const last = latestUndoable(reviewLog, activeMembers.length);
        if (last) handleUndo(last.id);
        else setNotification({ message: 'ย้อนรายการล่าสุดด้วย Ctrl+Z ไม่ได้ — ดูที่แท็บประวัติ', type: 'info' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const handleImportProject = async (file: File) => {
    if (keepOpenWork()) return;
    try {
      await openArchive(parseProjectArchive(await file.text()), file.name);
    } catch (err) {
      setNotification({ message: 'เปิดไฟล์โปรเจกต์ไม่สำเร็จ: ' + (err as Error).message, type: 'error' });
    }
  };

  const handleRestoreBackup = async (slot: string) => {
    try {
      const b = await backupStore?.get(slot);
      if (!b) return;
      if (activeMembers.length > 0 && !window.confirm(`แทนที่งานที่เปิดอยู่ด้วยสำเนาสำรอง "${b.projectName}" (${new Date(b.savedAt).toLocaleString('th-TH')})?`)) return;
      const pdfBytes = b.pdfBytes ?? (b.pdfKey ? await backupPdfStore?.get(b.pdfKey) : undefined);
      await openArchive(parseProjectArchive(b.raw), b.pdfFileName || b.projectName, pdfBytes);
    } catch (err) {
      setNotification({ message: 'กู้คืนสำเนาสำรองไม่สำเร็จ: ' + (err as Error).message, type: 'error' });
    }
  };

  /** pdfBytes, when given, is the drawing (a backup keeps raw bytes instead of base64) */
  const openArchive = async (archive: ProjectArchive, fileName: string, pdfBytes?: Uint8Array) => {
    const specs = archive.materialSpecs ? normalizeMaterialSpecs(archive.materialSpecs) : DEFAULT_MATERIAL_SPECS;
    const ff = archive.factorFParams || DEFAULT_FACTOR_F_PARAMS;
    const priv = archive.privatePricing || DEFAULT_PRIVATE_PRICING;
    setActiveMaterialSpecs(specs);
    setActiveFactorFParams(ff);
    setPrivatePricing(priv);
    setActiveMembers(archive.members);
    setReviewLog(archive.reviewLog || []);
    setPageGrids(archive.pageGrids || {});
    setCadPreviewUrl(null);
    reviewStore.current = null;
    drawingRef.current = null;
    saveFileHandle.current = null;
    setRevision(undefined);
    setReadingLog(null);
    setBoq(null);
    setBoqVariant('');
    swapDoc(boqDoc, null);
    setCompleteness([]);

    let restoredPdf = false;
    if (pdfBytes || archive.pdfBase64) {
      try {
        const bytes = pdfBytes ?? base64ToBytes(archive.pdfBase64!);
        const { loadPdf } = await pipeline();
        const doc = await loadPdf(bytes.slice().buffer);
        drawingPdfBytes.current = { name: archive.pdfFileName || fileName, bytes };
        swapDoc(drawingDoc, { doc, key: `${archive.pdfFileName || fileName}:${Date.now()}` });
        setDocVersion(v => v + 1);
        setDocId('local');
        restoredPdf = true;
      } catch {
        drawingPdfBytes.current = null;
        swapDoc(drawingDoc, null);
        setDocId(undefined);
      }
    } else {
      drawingPdfBytes.current = null;
      swapDoc(drawingDoc, null);
      setDocId(undefined);
    }

    const computed = compute(archive.members, archive.projectName, specs, ff);
    computed.audit = { fileName: archive.pdfFileName || fileName, fileType: restoredPdf ? 'StructBOQ Project (+ PDF)' : 'StructBOQ Project (.json)', isScanned: false, pageOrLayerCount: 0, detectedUnit: 'm', entitiesParsed: archive.members.length, warnings: [], materialSpecs: specs };
    setCurrentProject(computed);
    setActiveTab('review');
    setNotification({ message: `เปิดโปรเจกต์ ${archive.projectName} (${archive.members.length} ชิ้นส่วน${restoredPdf ? ' + แบบ PDF' : ''}) แล้ว`, type: 'success' });
  };

  /** QA gate: list what to check before an export; the reviewer may still export (a signal, not a block) */
  const passQaGate = () => {
    const qa = evaluateProjectQa(currentProject);
    return !qa.warnings.length || window.confirm(`ตรวจก่อน Export — พบ ${qa.warnings.length} ข้อควรเช็ก:\n\n• ${qa.warnings.join('\n• ')}\n\nOK = Export ต่อ · Cancel = กลับไปแก้`);
  };

  const handleExportPinnedPdf = async () => {
    if (!drawingDoc.current || !currentProject.items.length || !passQaGate()) return;
    setIsExporting(true);
    try {
      const { blob, pageCount, pinCount } = await buildPinnedPdfBlob(currentProject.items, drawingPageUrl);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(currentProject.projectName || 'drawing').replace(/[\\/:*?"<>|]+/g, '_')}_pinned.pdf`;
      a.click();
      URL.revokeObjectURL(url);
      setNotification({ message: `ส่งออก Pinned PDF แล้ว (${pageCount} หน้า · ${pinCount} หมุด)`, type: 'success' });
    } catch (err) {
      setNotification({ message: 'ส่งออก Pinned PDF ไม่สำเร็จ: ' + (err as Error).message, type: 'error' });
    } finally {
      setIsExporting(false);
    }
  };

  const handleUpdatePageGrid = useCallback((page: number, grid: PageGrid) => {
    setPageGrids(prev => ({ ...prev, [page]: grid }));
  }, []);

  /** Ultra-light QuantaBOQ-style open: load PDF pages with pdf.js only (zero OCR), ready for manual gridline + click-to-place. */
  const handleQuickOpenPdf = async (file: File) => {
    setIsProcessing(true);
    setNotification(null);
    try {
      const { loadPdf } = await pipeline();
      const rawBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(rawBuf.slice(0));
      const doc = await loadPdf(rawBuf);
      drawingRef.current = await fileDrawing(file);
      drawingPdfBytes.current = { name: file.name, bytes };
      saveFileHandle.current = null;
      swapDoc(drawingDoc, { doc, key: `${file.name}:${Date.now()}` });
      swapDoc(boqDoc, null);
      setDocVersion(v => v + 1);
      setDocId('local');
      setReadingLog(null);
      setOcrPages([]);
      setBoq(null);
      setBoqVariant('');
      setCompleteness([]);
      setSelectedSampleId('');
      setActiveMembers([]);
      setReviewLog([]);
      setPageGrids({});
      setCadPreviewUrl(null);
      const emptyProj = compute([], file.name.replace(/\.pdf$/i, ''), activeMaterialSpecs, activeFactorFParams);
      emptyProj.audit = {
        fileName: file.name,
        fileType: 'PDF (เปิดแบบเร็ว · ไม่รัน OCR)',
        isScanned: false,
        pageOrLayerCount: doc.numPages,
        detectedUnit: 'm',
        entitiesParsed: 0,
        warnings: [],
        materialSpecs: activeMaterialSpecs,
      };
      setCurrentProject(emptyProj);
      setActiveTab('review');
      setNotification({ message: `เปิด ${file.name} แบบเร็ว (${doc.numPages} หน้า) — กด "ลากครอบแถวบับเบิล" เพื่อสร้างผังกริดแกน X/Y`, type: 'success' });
    } catch (err) {
      setNotification({ message: 'เปิดไฟล์ PDF ไม่สำเร็จ: ' + (err as Error).message, type: 'error' });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCloneFloor = (fromLevel: string, toLevel: string) => {
    const cloned = cloneFloorMembers(activeMembers, fromLevel, toLevel);
    if (!cloned.length) {
      setNotification({ message: `ไม่พบชิ้นส่วนใน ${fromLevel} หรือชื่อชั้นซ้ำกัน`, type: 'info' });
      return;
    }
    const next = [...activeMembers, ...cloned];
    commitMembers(next, [...reviewLog, stamp(addEntry(cloned, activeMembers.length, `โคลนชั้น ${fromLevel} ไป ${toLevel}`))]);
    setNotification({ message: `โคลน ${cloned.length} ชิ้นส่วนจาก ${fromLevel} ไป ${toLevel} แล้ว`, type: 'success' });
  };

  // Export BOQ to Excel (ปร.4, ปร.5, BOQ comparison, review log) — built in the browser
  const handleExportExcel = async () => {
    if (!currentProject || currentProject.items.length === 0 || !passQaGate()) return;
    setIsExporting(true);
    try {
      const wb = buildBoqWorkbook({
        ...currentProject,
        materialSpecs: activeMaterialSpecs,
        factorFParams: activeFactorFParams,
        boqComparison: boq?.structuralByVariant[boqVariant] ? compareTakeoffWithBoq(currentProject, boq.structuralByVariant[boqVariant]) : null,
        boqFileName: boq?.fileName,
        boqVariant,
        reviewLog,
        revision,
      });
      XLSX.writeFile(wb, workbookFileName(currentProject.projectName));
      setNotification({
        message: 'ส่งออก Excel แล้ว (ปร.4, ปร.5, เทียบ BOQ, บันทึกการตรวจทาน)',
        type: 'success',
      });
    } catch (err) {
      console.error('Excel export error', err);
      setNotification({ message: 'ส่งออก Excel ไม่สำเร็จ: ' + (err as Error).message, type: 'error' });
    } finally {
      setIsExporting(false);
    }
  };

  const hasProject = currentProject.items.length > 0;
  // the open trace follows edits and undo (items are recomputed, ids stay the same)
  const traceItem = selectedItemForTrace ? currentProject.items.find(i => i.itemId === selectedItemForTrace.itemId) ?? selectedItemForTrace : null;
  const empty = (
    <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center">
      <p className="text-slate-700 font-medium">ยังไม่ได้เปิดแบบ</p>
      <p className="text-sm text-slate-500 mt-1">เริ่มที่ขั้นที่ 1 — เปิดไฟล์แบบ หรือเลือกแบบจริงพร้อม BOQ</p>
      <button onClick={() => setActiveTab('import')} className="mt-4 h-9 px-4 rounded-md bg-blue-600 text-white text-sm font-medium hover:bg-blue-700">ไปขั้นที่ 1</button>
    </div>
  );
  const warnings = currentProject.audit?.warnings || [];

  const activePageUrl = useMemo(
    () => (drawingDoc.current ? drawingPageUrl : cadPreviewUrl ? (async () => cadPreviewUrl) : undefined),
    [drawingPageUrl, cadPreviewUrl, docVersion],
  );

  return (
    <DocSourceContext.Provider value={{ pageUrl: activePageUrl }}>
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-800">
      <Header
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        reviewPendingCount={pendingReview}
        onExportExcel={handleExportExcel}
        isExporting={isExporting}
        hasItems={hasProject}
        projectName={currentProject.projectName}
        onOpenMaterialSpecs={() => setIsMaterialModalOpen(true)}
        onOpenFactorF={() => setIsFactorFModalOpen(true)}
        onPrintReport={() => setIsReportModalOpen(true)}
        onSaveProject={handleSaveProject}
        onExportPinnedPdf={handleExportPinnedPdf}
        hasPdfDoc={!!drawingDoc.current}
        pricingMode={privatePricing.mode}
      />

      {notification && (
        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 pt-3 w-full">
          <div className={`px-3 py-2 rounded-lg border text-sm flex items-center gap-2 ${
            notification.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : notification.type === 'error' ? 'bg-rose-50 border-rose-200 text-rose-900'
              : 'bg-blue-50 border-blue-200 text-blue-900'
          }`}>
            {notification.type === 'success' && <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />}
            {notification.type === 'error' && <XCircle className="w-4 h-4 shrink-0 text-rose-600" />}
            {notification.type === 'info' && <Info className="w-4 h-4 shrink-0 text-blue-600" />}
            <span className="flex-1">{notification.message}</span>
            <button onClick={() => setNotification(null)} className="p-1 rounded hover:bg-black/5" title="ปิด"><X className="w-4 h-4" /></button>
          </div>
        </div>
      )}

      <main className={activeTab === 'review' && (hasProject || !!drawingDoc.current || !!cadPreviewUrl)
        ? 'flex-1 min-h-0 w-full flex flex-col'
        : 'flex-1 max-w-[1600px] mx-auto px-4 sm:px-6 py-5 w-full space-y-5'}>
        {activeTab === 'import' && (
          <>
            <UploadSection
              onFileUpload={handleFileUpload}
              onSelectSample={handleSelectSample}
              selectedSampleId={selectedSampleId}
              isProcessing={isProcessing}
              progress={progress}
              onCancelRead={() => readAbort.current?.abort()}
              audit={currentProject.audit}
              datasets={datasets}
              onLoadDataset={handleLoadDataset}
              loadingDatasetId={loadingDatasetId}
              onImportProject={handleImportProject}
              onQuickOpenPdf={handleQuickOpenPdf}
              backup={backupInfo}
              onRestoreBackup={handleRestoreBackup}
            />

            {hasProject && (
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
                <div className="text-sm text-slate-700">
                  อ่านได้ <b className="tabular-nums">{currentProject.totalItemsCount}</b> รายการ ·
                  ผ่าน <b className="tabular-nums text-emerald-700">{currentProject.autoReleaseCount}</b> ·
                  รอตรวจ <b className="tabular-nums text-amber-700">{pendingReview}</b>
                  {currentProject.rejectedCount > 0 && <> · ใช้ไม่ได้ <b className="tabular-nums text-rose-700">{currentProject.rejectedCount}</b></>}
                </div>
                <button onClick={() => setActiveTab('review')} className="ml-auto h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-blue-600 text-white text-sm font-medium hover:bg-blue-700">
                  <ClipboardCheck className="w-4 h-4" />ไปตรวจทาน
                </button>
              </div>
            )}

            {readingLog && (
              <section className="rounded-xl border border-slate-200 bg-white p-5">
                <h2 className="text-base font-semibold text-slate-900">ตรวจผลการอ่านแบบ</h2>
                <p className="text-sm text-slate-500 mb-4">แต่ละแผ่นที่อ่าน: ชนิดแผ่น กริด และทุกเบอร์ที่ผูกกับกริดหรืออ่านจากแบบขยาย — คลิกแถวหรือกรอบในแบบเพื่อดูจุดนั้น</p>
                <ReadingLog data={readingLog} pageUrl={drawingDoc.current ? drawingPageUrl : undefined} />
              </section>
            )}

            {warnings.length > 0 && (
              <section className="rounded-xl border border-slate-200 bg-white p-5">
                <h2 className="text-base font-semibold text-slate-900 mb-2">ข้อสังเกตจากการอ่าน</h2>
                <ul className="text-sm text-slate-700 space-y-1 list-disc pl-5">
                  {warnings.map((w, i) => <li key={i}>{w}</li>)}
                </ul>
              </section>
            )}
          </>
        )}

        {activeTab === 'quantities' && (hasProject ? (
          <>
            <SummaryCards
              items={currentProject.items}
              onSelectItem={item => setSelectedItemForTrace(item)}
              totalVolumeM3={currentProject.totalConcreteVolumeM3}
              totalFormworkM2={currentProject.totalFormworkM2}
              totalItemsCount={currentProject.totalItemsCount}
              autoReleaseCount={currentProject.autoReleaseCount}
              needsReviewCount={currentProject.needsReviewCount}
              rejectedCount={currentProject.rejectedCount}
              passRatePct={currentProject.passRatePct}
              currentFilterStatus={filterStatus}
              onFilterChange={setFilterStatus}
              lang={lang}
              theme={theme}
              totalRebarWeightKg={currentProject.totalRebarWeightKg || 0}
              totalCostThb={currentProject.totalProjectCostThb}
              factorF={currentProject.factorF}
              totalCostWithFactorF={currentProject.totalCostWithFactorF}
              categorySummaries={currentProject.categorySummaries}
              onOpenMaterialSpecs={() => setIsMaterialModalOpen(true)}
              onOpenFactorF={() => setIsFactorFModalOpen(true)}
              privatePricing={privatePricing}
              projectResult={currentProject}
            />
            <QuantityTable
              items={currentProject.items}
              filterStatus={filterStatus}
              setFilterStatus={setFilterStatus}
              onSelectItem={(item) => setSelectedItemForTrace(item)}
              lang={lang}
              theme={theme}
            />
          </>
        ) : empty)}

        {activeTab === 'review' && ((hasProject || !!drawingDoc.current || !!cadPreviewUrl) ? (
          <ReviewWorkspace
            items={currentProject.items}
            members={activeMembers}
            docId={docId}
            theme={theme}
            completeness={completeness}
            onAddSuggested={(idx) => {
              const f = completeness[idx];
              if (!f?.suggested.length) return;
              const next = [...activeMembers, ...f.suggested];
              commitMembers(next, [...reviewLog, stamp(addEntry(f.suggested, activeMembers.length, f.message))]);
              setCompleteness(completeness.filter((_, i) => i !== idx));
              setNotification({ message: `เพิ่ม ${f.suggested.length} ชิ้นส่วนเข้าคิวตรวจ — กรอกค่าที่ขาดแล้วอนุมัติ`, type: 'info' });
            }}
            onUpdateMembers={handleUpdateMembers}
            onAddMember={(m) => {
              const next = [...activeMembers, m];
              commitMembers(next, [...reviewLog, stamp(addEntry([m], activeMembers.length, `เพิ่มชิ้นส่วน ${m.tag} โดยผู้ตรวจ`))]);
              setNotification({ message: `เพิ่ม ${m.tag} เข้าโครงการเรียบร้อยแล้ว`, type: 'success' });
            }}
            onDeleteMember={(idx) => {
              const target = activeMembers[idx];
              if (!target) return;
              const next = activeMembers.filter((_, i) => i !== idx);
              commitMembers(next, reviewLog);
              setNotification({ message: `ลบ ${target.tag} ออกจากโครงการแล้ว`, type: 'info' });
            }}
            onCloneFloor={handleCloneFloor}
            readings={readingLog?.readings}
            totalPages={drawingDoc.current?.doc.numPages || (cadPreviewUrl ? 1 : 0)}
            pageGrids={pageGrids}
            onUpdatePageGrid={handleUpdatePageGrid}
            ocrPages={ocrPages}
            reviewLog={reviewLog}
            onUndo={handleUndo}
            onOpenItem={setSelectedItemForTrace}
            reviewer={reviewer}
            onReviewerChange={changeReviewer}
            revision={revision}
          />
        ) : empty)}

        {activeTab === 'boq' && (
          <BoqComparison
            result={currentProject}
            boq={boq}
            variant={boqVariant}
            setVariant={setBoqVariant}
            onUploadBoq={handleUploadBoq}
            isUploading={isBoqUploading}
            datasets={datasets}
            onLoadDataset={handleLoadDataset}
            loadingDatasetId={loadingDatasetId}
            pageUrl={boqDoc.current ? boqPageUrl : undefined}
            progress={progress}
            theme={theme}
            onOpenItem={id => {
              const it = currentProject.items.find(i => i.itemId === id);
              if (it) setSelectedItemForTrace(it);
            }}
          />
        )}

        {activeTab === 'manual' && (
          <ManualCalculator onAddMemberToProject={handleAddManualMember} lang={lang} />
        )}
      </main>

      <TraceabilityModal
        item={traceItem}
        member={traceItem?.memberIndex !== undefined ? activeMembers[traceItem.memberIndex] : undefined}
        reviewLog={reviewLog}
        onUndo={handleUndo}
        onGoReview={() => { setSelectedItemForTrace(null); setActiveTab('review'); }}
        docId={docId}
        onClose={() => setSelectedItemForTrace(null)}
        lang={lang}
        theme={theme}
      />
      <MaterialSpecsModal
        isOpen={isMaterialModalOpen}
        onClose={() => setIsMaterialModalOpen(false)}
        specs={activeMaterialSpecs}
        pdfExtractedSpecs={currentProject.audit?.materialSpecs}
        onSave={handleSaveMaterialSpecs}
        lang={lang}
        reviewer={reviewer}
      />
      <FactorFModal
        isOpen={isFactorFModalOpen}
        onClose={() => setIsFactorFModalOpen(false)}
        currentParams={activeFactorFParams}
        onSave={handleSaveFactorF}
        directCost={currentProject.totalProjectCostThb || 0}
        privatePricing={privatePricing}
        onSavePrivatePricing={(cfg) => {
          setPrivatePricing(cfg);
          if (cfg.mode === 'private') {
            setNotification({ message: `ใช้โหมดราคาเอกชน (OH ${cfg.overheadPct}% · กำไร ${cfg.profitPct}% · VAT ${cfg.vatPct}%)`, type: 'success' });
          }
        }}
      />
      <OfficialReportModal
        isOpen={isReportModalOpen}
        onClose={() => setIsReportModalOpen(false)}
        result={currentProject}
      />
    </div>
    </DocSourceContext.Provider>
  );
}
