import React, { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import type { EvidenceRef } from '../engine/qsEngine';
import type { PageGrid, PageGridMap } from '../engine/projectTools';
import { useDocSource } from '../pdf/docContext';
import { PdfViewer, type GridMode, type Overlay } from './PdfViewer';

interface SourceViewerProps {
  docId?: string;
  /** browser-side page renderer (overrides the context) */
  pageUrl?: (page: number, dpi: number) => Promise<string>;
  evidence: EvidenceRef[];
  theme?: 'light' | 'dark';
  height?: number | string;
  /** Extra boxes to draw on the same page (e.g. all members of a sheet), muted */
  context?: EvidenceRef[];
  /** Optional click-to-place callback (page number + normalized coordinates) */
  onPickPoint?: (page: number, pt: { x: number; y: number }) => void;
  /** Total pages of loaded PDF (enables manual page browsing even without OCR evidence) */
  totalPages?: number;
  /** Optional Thai sheet type label per page (e.g. แปลนคาน/พื้น, แบบขยาย) */
  pageTypes?: Record<number, string>;
  /** Controlled or observed active page callback */
  onPageChange?: (page: number) => void;
  /** Per-page interactive gridlines */
  pageGrids?: PageGridMap;
  gridMode?: GridMode;
  onGridChange?: (page: number, next: PageGrid) => void;
  onGridCalibrated?: (page: number, next: PageGrid, axis: 'x' | 'y') => void;
  onBubbleCrop?: (page: number, axis: 'x' | 'y', positions: number[], onDrawnLine: boolean[]) => void;
  onOcrCrop?: (page: number, box: [number, number, number, number], img: HTMLImageElement) => void;
}

export const METHOD_LABEL: Record<EvidenceRef['method'], string> = {
  vision: 'อ่านจากรูปแบบ (OCR)',
  pdf_text: 'ข้อความใน PDF',
  dxf: 'ข้อความ DXF',
  manual: 'ป้อนเอง',
};

/** The label on a box: the member name the evidence starts with ("B2", "F1 @ A/2"), not the whole line read around it */
export const boxLabel = (text?: string) => {
  const m = text?.match(/^(\S+) @ ([A-Z?]+\/\S+)$/);
  // a placed member reads as written on the plan: "F(0.90x0.90x0.30) at A1"
  if (m) return `${m[1].replace(/^F\(?(\d[\d.X]*)\)?$/, (_, d: string) => `F(${d.toLowerCase()})`)} at ${m[2].replace(/\//g, '')}`;
  return text && !/^\S+ @ \S+$/.test(text) ? text.split(/\s/)[0] : text;
};

/**
 * The drawing page an extracted value came from, opened at the read region,
 * so the reviewer compares against the source instead of re-measuring.
 */
export const SourceViewer: React.FC<SourceViewerProps> = ({
  pageUrl: pageUrlProp,
  evidence,
  height = 480,
  context = [],
  onPickPoint,
  totalPages = 0,
  pageTypes,
  onPageChange,
  pageGrids,
  gridMode = 'view',
  onGridChange,
  onGridCalibrated,
  onBubbleCrop,
  onOcrCrop,
}) => {
  const ctx = useDocSource();
  const pageUrl = pageUrlProp || ctx.pageUrl;
  const [active, setActive] = useState(0);
  const [manualPage, setManualPage] = useState<number | null>(null);
  useEffect(() => {
    setActive(0);
    if (evidence.length > 0) setManualPage(null);
  }, [evidence]);
  const ev = evidence[Math.min(active, Math.max(0, evidence.length - 1))];
  const currentPage = manualPage ?? ev?.page ?? (totalPages > 0 ? 1 : 0);

  useEffect(() => {
    if (currentPage > 0) onPageChange?.(currentPage);
  }, [currentPage, onPageChange]);

  if (!pageUrl || currentPage <= 0) {
    return (
      <div className="rounded-lg border border-slate-200 bg-slate-100 flex flex-col items-center justify-center text-sm gap-2 text-slate-500" style={{ height: 160 }}>
        <ImageOff className="w-6 h-6" />
        {!pageUrl ? 'ไม่มีไฟล์แบบต้นฉบับ — โหลดไฟล์ PDF เพื่อดูเทียบ' : 'รายการนี้ไม่มีตำแหน่งในแบบ (ป้อนเองหรือข้อมูลตัวอย่าง)'}
      </div>
    );
  }

  const overlays: Overlay[] = [
    ...context.filter(c => c.page === currentPage && c.bboxNorm).map(c => ({
      box: c.bboxNorm!,
      kind: 'context' as const,
      label: boxLabel(c.text),
      memberType: c.memberType
    })),
    ...(ev && ev.page === currentPage && ev.bboxNorm ? [{
      box: ev.bboxNorm,
      kind: 'focus' as const,
      label: boxLabel(ev.text),
      memberType: ev.memberType
    }] : []),
  ];

  const fill = height === '100%';
  return (
    <div className={fill ? 'flex flex-col flex-1 min-h-0 h-full overflow-hidden bg-white' : 'rounded-lg border border-slate-200 overflow-hidden bg-white'}>
      <PdfViewer
        page={currentPage}
        pageUrl={pageUrl}
        overlays={overlays}
        height={height}
        onPickPoint={onPickPoint ? pt => onPickPoint(currentPage, pt) : undefined}
        grid={pageGrids?.[currentPage]}
        gridMode={gridMode}
        onGridChange={onGridChange ? next => onGridChange(currentPage, next) : undefined}
        onGridCalibrated={onGridCalibrated ? (next, axis) => onGridCalibrated(currentPage, next, axis) : undefined}
        onBubbleCrop={onBubbleCrop ? (axis, pos, on) => onBubbleCrop(currentPage, axis, pos, on) : undefined}
        onOcrCrop={onOcrCrop ? (box, im) => onOcrCrop(currentPage, box, im) : undefined}
        toolbarLeft={
          <>
            {totalPages > 1 && (
              <div className="inline-flex items-center gap-1 mr-1">
                <button
                  type="button"
                  disabled={currentPage <= 1}
                  onClick={() => setManualPage(Math.max(1, currentPage - 1))}
                  className="h-8 px-2 rounded-md border border-slate-200 bg-white text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                >
                  ‹
                </button>
                <select
                  aria-label="เลือกหน้า PDF"
                  value={currentPage}
                  onChange={e => setManualPage(Number(e.target.value))}
                  className="h-8 px-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700"
                >
                  {Array.from({ length: totalPages }, (_, i) => i + 1).map(p => (
                    <option key={p} value={p}>น.{p}/{totalPages}{pageTypes?.[p] ? ` · ${pageTypes[p]}` : ''}</option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={currentPage >= totalPages}
                  onClick={() => setManualPage(Math.min(totalPages, currentPage + 1))}
                  className="h-8 px-2 rounded-md border border-slate-200 bg-white text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                >
                  ›
                </button>
              </div>
            )}
            {evidence.length > 1 && evidence.map((e, i) => (
              <button
                key={i}
                onClick={() => { setActive(i); setManualPage(null); }}
                className={`h-8 px-2.5 rounded-md text-xs font-medium border ${manualPage === null && i === active ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}
              >
                {e.label} · น.{e.page}
              </button>
            ))}
          </>
        }
      />
      {ev && ev.page === currentPage && ev.text && (
        <div className="text-sm px-3 py-2 border-t border-slate-200 bg-amber-50 text-amber-900 flex flex-wrap gap-x-2">
          <span className="font-medium">{ev.label}:</span>
          <span className="font-mono">“{ev.text}”</span>
          <span className="text-amber-700/70">{METHOD_LABEL[ev.method]}</span>
        </div>
      )}
    </div>
  );
};
