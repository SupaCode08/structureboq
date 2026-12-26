import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, ZoomIn, ZoomOut, Scan, Crosshair } from 'lucide-react';
import { calibrateGridPairDistance, detectBubblesInCrop, shiftPageGrid, snapToDrawnLine, type PageGrid } from '../engine/projectTools';

export type GridMode = 'off' | 'view' | 'edit' | 'calibrate' | 'crop' | 'ocr_crop';

export type Box = [number, number, number, number]; // x0, y0, x1, y1 as page fractions

export interface Overlay {
  box: Box;
  /** 'focus' = the value being checked, 'context' = other readings on the page */
  kind: 'focus' | 'context' | 'geometry';
  label?: string;
  memberType?: string;
  onClick?: () => void;
}

interface PdfViewerProps {
  page: number;
  /** renders a page at a dpi, returns an image URL */
  pageUrl: (page: number, dpi: number) => Promise<string>;
  overlays?: Overlay[];
  /** box to zoom to when opened (defaults to the first focus overlay) */
  focusBox?: Box;
  height?: number | string;
  /** extra controls shown at the left of the toolbar */
  toolbarLeft?: React.ReactNode;
  /** when set, clicking (without dragging) on the sheet reports normalized (x, y) in [0..1] */
  onPickPoint?: (pt: { x: number; y: number }) => void;
  /** per-page interactive gridline overlay */
  grid?: PageGrid;
  gridMode?: GridMode;
  onGridChange?: (next: PageGrid) => void;
  onGridCalibrated?: (next: PageGrid, axis: 'x' | 'y') => void;
  /** Called when user drags a marquee over a row/column of grid bubbles in 'crop' mode */
  onBubbleCrop?: (axis: 'x' | 'y', positions: number[], onDrawnLine: boolean[]) => void;
  /** Called when user drags a marquee over a scanned section table/label in 'ocr_crop' mode */
  onOcrCrop?: (box: [number, number, number, number], img: HTMLImageElement) => void;
}

interface View { s: number; tx: number; ty: number }

// gridline ink: distinct palette per plan on the same page; red where the line is not on the gridline drawn on the sheet
const GRID_INK = '#2343C4';
const GRID_PLAN_INKS = ['#2343C4', '#059669', '#7C3AED', '#D97706'];
const planInk = (l: { plan?: number; onDrawnLine?: boolean }) =>
  l.onDrawnLine === false ? GRID_OFF : GRID_PLAN_INKS[(l.plan ?? 0) % GRID_PLAN_INKS.length];
const GRID_OFF = '#B4232F';

/**
 * A drawing page you can read like paper: drag to pan, wheel or buttons to zoom,
 * "จุดที่อ่าน" jumps to the read region, "ทั้งแผ่น" fits the sheet, and the full-screen button
 * opens the same page over the whole window. The page is re-rendered sharper as you zoom in.
 */
export const PdfViewer: React.FC<PdfViewerProps> = props => {
  const [full, setFull] = useState(false);
  const body = <ViewerBody {...props} full={full} onToggleFull={() => setFull(f => !f)} />;
  if (!full) return body;
  return createPortal(
    <div className="fixed inset-0 z-[100] bg-slate-900/70 p-3 sm:p-6 flex" onClick={() => setFull(false)}>
      <div className="flex-1 bg-white rounded-xl shadow-2xl overflow-hidden flex flex-col" onClick={e => e.stopPropagation()}>
        <ViewerBody {...props} height="100%" full onToggleFull={() => setFull(false)} />
      </div>
    </div>,
    document.body,
  );
};

const ViewerBody: React.FC<PdfViewerProps & { full: boolean; onToggleFull: () => void }> = ({
  page, pageUrl, overlays = [], focusBox, height = 520, toolbarLeft, onPickPoint, grid, gridMode = 'view', onGridChange, onGridCalibrated, onBubbleCrop, onOcrCrop, full, onToggleFull,
}) => {
  const wrap = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [img, setImg] = useState<{ url: string; ar: number; dpi: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState<View>({ s: 1, tx: 0, ty: 0 });
  const drag = useRef<{ x: number; y: number; tx: number; ty: number; moved: boolean } | null>(null);
  const gridDrag = useRef<
    | { kind: 'line'; axis: 'x' | 'y'; idx: number }
    | { kind: 'origin'; startX: number; startY: number; snapshot: PageGrid }
    | null
  >(null);
  const [cropBox, setCropBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [calPick, setCalPick] = useState<{ axis: 'x' | 'y'; idxA: number; idxB?: number } | null>(null);
  const [calDist, setCalDist] = useState('');
  const target = focusBox || overlays.find(o => o.kind === 'focus')?.box;

  useEffect(() => { setCalPick(null); setCalDist(''); setCropBox(null); }, [page, gridMode]);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, [full]);

  // Base render, then a sharper one when zoomed in (capped so a large A1 sheet stays within memory)
  const wantDpi = view.s > 3.5 ? 300 : view.s > 1.6 ? 200 : 110;
  useEffect(() => { setImg(null); setFailed(false); }, [page, pageUrl]);
  useEffect(() => {
    let alive = true;
    if (img && img.dpi >= wantDpi) return;
    const dpi = img ? wantDpi : 110;
    pageUrl(page, dpi).then(url => {
      const im = new Image();
      im.onload = () => {
        if (!alive) return;
        // keep sharp renders within ~45 MP
        if (im.width * im.height > 45e6 && dpi > 110) return;
        setImg({ url, ar: im.height / im.width, dpi });
      };
      im.src = url;
    }).catch(() => alive && setFailed(true));
    return () => { alive = false; };
  }, [page, pageUrl, wantDpi, img?.dpi]);

  // Bubbles are found on a 300 dpi render (the view may show 110 dpi, where one pixel is 0.23 mm of paper),
  // then each line is moved onto the gridline drawn from its bubble when there is one.
  const readBubbles = async (bx0: number, by0: number, bx1: number, by1: number) => {
    const im = new Image();
    im.src = await pageUrl(page, 300);
    await im.decode();
    const W = im.naturalWidth, H = im.naturalHeight;
    const axis: 'x' | 'y' = (bx1 - bx0) * W >= (by1 - by0) * H ? 'x' : 'y';
    const mask = (x: number, y: number, w: number, h: number, cw: number, ch: number) => {
      const c = document.createElement('canvas');
      c.width = cw;
      c.height = ch;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, cw, ch);
      ctx.drawImage(im, x, y, w, h, 0, 0, cw, ch);
      const data = ctx.getImageData(0, 0, cw, ch).data;
      const dark = new Uint8Array(cw * ch);
      for (let k = 0; k < dark.length; k++) dark[k] = 0.299 * data[k * 4] + 0.587 * data[k * 4 + 1] + 0.114 * data[k * 4 + 2] < 195 ? 1 : 0;
      return dark;
    };
    const sx = Math.floor(bx0 * W), sy = Math.floor(by0 * H);
    const sw = Math.max(4, Math.ceil(bx1 * W) - sx), sh = Math.max(4, Math.ceil(by1 * H) - sy);
    const scale = Math.min(1, 3000 / Math.max(sw, sh)); // shortcut: very large boxes are read scaled down, only a whole A0 row reaches this
    const cw = Math.max(8, Math.round(sw * scale)), ch = Math.max(8, Math.round(sh * scale));
    const found = detectBubblesInCrop(mask(sx, sy, sw, sh, cw, ch), cw, ch, axis);
    if (found.length < 2) return;
    // the sheet around the row, full resolution, reaching 6 radii past the box on both sides across it
    const k = sw / cw;
    const reach = Math.ceil(6 * Math.max(...found.map(f => f.r)) * k);
    const ox = axis === 'x' ? sx : Math.max(0, sx - reach), oy = axis === 'x' ? Math.max(0, sy - reach) : sy;
    const ow = axis === 'x' ? sw : Math.min(W, sx + sw + reach) - ox, oh = axis === 'x' ? Math.min(H, sy + sh + reach) - oy : sh;
    const sheet = mask(ox, oy, ow, oh, ow, oh);
    const along0 = axis === 'x' ? sx : sy, across0 = axis === 'x' ? sy - oy : sx - ox, size = axis === 'x' ? W : H;
    const lines = found.map(f => {
      const c = f.c * k, r = f.r * k;
      const on = snapToDrawnLine(sheet, ow, oh, axis, c, f.across * k + across0, r);
      return { pos: (along0 + (on ?? c)) / size, onDrawnLine: on !== null };
    });
    onBubbleCrop?.(axis, lines.map(l => l.pos), lines.map(l => l.onDrawnLine));
  };

  const fit = useCallback((): View => {
    if (!img || !size.w) return { s: 1, tx: 0, ty: 0 };
    const s = Math.min(1, size.h / (img.ar * size.w));
    return { s, tx: (size.w - size.w * s) / 2, ty: (size.h - size.w * img.ar * s) / 2 };
  }, [img?.ar, size.w, size.h]);

  const focusOn = useCallback((b?: Box): View => {
    if (!img || !size.w || !b) return fit();
    const bw = Math.max(0.01, b[2] - b[0]), bh = Math.max(0.01, b[3] - b[1]);
    // the read spot takes ~1/6 of the view so the grid and neighbours around it stay visible
    const s = Math.min(6, Math.max(1, 0.16 * Math.min(1 / bw, size.h / (bh * img.ar * size.w))));
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    return { s, tx: size.w / 2 - cx * size.w * s, ty: size.h / 2 - cy * size.w * img.ar * s };
  }, [img?.ar, size.w, size.h, fit]);

  // Open at the read region whenever the page or the target changes
  // Until the user pans or zooms, keep the view on the read spot as the page image and box size settle
  const userMoved = useRef(false);
  const spot = `${page}:${target?.join(',')}`;
  useEffect(() => { userMoved.current = false; }, [spot]);
  useEffect(() => {
    if (img && size.w && !userMoved.current) setView(target ? focusOn(target) : fit());
  }, [spot, img?.ar, img?.dpi, size.w, size.h]); // eslint-disable-line react-hooks/exhaustive-deps

  const zoomAt = (factor: number, px = size.w / 2, py = size.h / 2) => {
    userMoved.current = true;
    setView(v => {
      const s = Math.min(20, Math.max(0.3, v.s * factor));
      const k = s / v.s;
      return { s, tx: px - (px - v.tx) * k, ty: py - (py - v.ty) * k };
    });
  };

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [size.w, size.h]);

  const pw = size.w * view.s, ph = img ? size.w * img.ar * view.s : 0;
  const showGrid = !!grid && gridMode !== 'off';
  const isEdit = gridMode === 'edit' && !!onGridChange;
  const isCal = gridMode === 'calibrate' && !!onGridChange;
  const minX = grid?.x.length ? Math.min(...grid.x.map(l => l.pos)) : 0.2;
  const minY = grid?.y.length ? Math.min(...grid.y.map(l => l.pos)) : 0.2;
  const maxY = grid?.y.length ? Math.max(...grid.y.map(l => l.pos)) : 0.8;
  const lineTitle = (axis: 'x' | 'y', l: PageGrid['x'][number]) =>
    isEdit ? 'ลากเพื่อปรับตำแหน่งเส้นกริด (ดับเบิลคลิกที่ชื่อบนขอบเพื่อเปลี่ยนชื่อ)'
      : isCal ? 'คลิกเลือก 2 เส้นเพื่อกำหนดระยะจริง'
      : `กริด ${l.label}${l.onDrawnLine === false ? ' · ยังไม่ได้วางทับเส้นกริดในแบบ' : l.onDrawnLine ? ' · วางทับเส้นกริดในแบบแล้ว' : ''}`;
  const pickLine = (axis: 'x' | 'y', idx: number, e: React.MouseEvent) => {
    if (!isCal || !grid) return;
    e.stopPropagation();
    if (!calPick || calPick.axis !== axis || calPick.idxB !== undefined) {
      setCalPick({ axis, idxA: idx });
      setCalDist('');
    } else if (calPick.idxA !== idx) {
      const arr = grid[axis];
      const cur = Math.abs(arr[idx].offsetM - arr[calPick.idxA].offsetM);
      setCalPick({ axis, idxA: calPick.idxA, idxB: idx });
      setCalDist(cur > 0 ? cur.toFixed(2) : '');
    }
  };
  const applyCal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!grid || !calPick || calPick.idxB === undefined || !onGridChange) return;
    const d = Number(calDist);
    if (!Number.isFinite(d) || d <= 0) return;
    // adjacent lines: set that bay only, so bays already entered stay as typed; other pairs (e.g. the overall size) rescale the axis
    const next = calibrateGridPairDistance(grid, calPick.axis, calPick.idxA, calPick.idxB, d, Math.abs(calPick.idxA - calPick.idxB) !== 1);
    onGridChange(next);
    onGridCalibrated?.(next, calPick.axis);
    setCalPick(null);
    setCalDist('');
  };
  const rename = (axis: 'x' | 'y', idx: number) => {
    if (!grid || !onGridChange) return;
    const name = window.prompt(
      axis === 'x' ? 'ชื่อเส้นกริดแนวตั้ง (รองรับภาษาไทย เช่น 1, 2, ก, ข):' : 'ชื่อเส้นกริดแนวนอน (รองรับภาษาไทย เช่น ก, ข, ค, ง, A, B):',
      grid[axis][idx].label,
    );
    if (name && name.trim()) onGridChange({ ...grid, [axis]: grid[axis].map((it, i) => (i === idx ? { ...it, label: name.trim() } : it)) });
  };
  const quickEditBay = (axis: 'x' | 'y', idxA: number, idxB: number) => {
    if (!grid || !onGridChange) return;
    const a = grid[axis][idxA], b = grid[axis][idxB];
    const cur = Math.abs(b.offsetM - a.offsetM);
    const val = window.prompt(`ระยะจริงระหว่างเส้น ${a.label} ถึง ${b.label} (เมตร):`, cur > 0 ? cur.toFixed(2) : '');
    if (val === null) return;
    const d = Number(val);
    if (!Number.isFinite(d) || d <= 0) return;
    // If no bay on this axis has a distance yet, rescale the whole axis from this first bay; otherwise update just this bay
    const anyCalibrated = grid[axis].some(l => l.offsetM > 0);
    const next = calibrateGridPairDistance(grid, axis, idxA, idxB, d, !anyCalibrated);
    onGridChange(next);
    onGridCalibrated?.(next, axis);
  };
  // one rail: a hollow bubble per gridline at its screen position, and each bay's distance between two bubbles
  const railItems = (axis: 'x' | 'y') => {
    if (!grid) return [];
    const at = (pos: number) => (axis === 'x' ? view.tx + pos * pw : view.ty + pos * ph);
    const place = (v: number): React.CSSProperties => (axis === 'x' ? { left: v, top: 18 } : { top: v, left: 24 });
    const arr = grid[axis];
    const out: React.ReactNode[] = arr.slice(0, -1).map((a, i) => {
      const b = arr[i + 1];
      if ((a.plan ?? 0) !== (b.plan ?? 0)) return null; // the gap between two plans is not a bay
      const span = Math.abs(b.offsetM - a.offsetM);
      const gap = Math.abs(at(b.pos) - at(a.pos));
      if (gap < 44) return null; // no room between the two bubbles
      return (
        <button
          key={`d${axis}${i}`}
          type="button"
          className="absolute -translate-x-1/2 -translate-y-1/2 text-[11px] font-semibold tabular-nums whitespace-nowrap px-1.5 py-0.5 rounded pointer-events-auto hover:ring-1 hover:ring-blue-500 cursor-pointer"
          style={{ ...place((at(a.pos) + at(b.pos)) / 2), color: span > 0 ? '#1B2230' : GRID_OFF, background: 'rgba(242,244,248,0.96)', ...(axis === 'y' ? { writingMode: 'vertical-rl', transform: 'translate(-50%, -50%) rotate(180deg)' } : {}) }}
          title={`คลิกเพื่อแก้ระยะ ${a.label} ถึง ${b.label} (เมตร)`}
          onPointerDown={e => e.stopPropagation()}
          onClick={e => { e.stopPropagation(); quickEditBay(axis, i, i + 1); }}
        >
          {span > 0 ? span.toFixed(2) : '?'}
        </button>
      );
    });
    arr.forEach((l, idx) => {
      const picked = calPick?.axis === axis && (calPick.idxA === idx || calPick.idxB === idx);
      const ink = planInk(l);
      out.push(
        <button
          key={`b${axis}${idx}`}
          type="button"
          className="absolute -translate-x-1/2 -translate-y-1/2 min-w-7 h-7 px-1 rounded-full border-2 bg-white text-[12px] font-bold leading-none flex items-center justify-center pointer-events-auto cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
          style={{ ...place(at(l.pos)), borderColor: ink, color: picked ? '#FFFFFF' : ink, background: picked ? ink : '#FFFFFF' }}
          title={`${lineTitle(axis, l)} · ดับเบิลคลิกเพื่อเปลี่ยนชื่อ (ไทย/อังกฤษได้)`}
          aria-label={`เส้นกริด ${l.label}`}
          onPointerDown={e => e.stopPropagation()}
          onClick={e => pickLine(axis, idx, e)}
          onDoubleClick={e => { e.stopPropagation(); rename(axis, idx); }}
        >
          {l.label}
        </button>,
      );
    });
    return out;
  };

  const btn = 'h-8 min-w-8 px-2 inline-flex items-center justify-center gap-1 rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 text-xs font-medium';

  const fillHeight = full || height === '100%';
  return (
    <div className={`flex flex-col min-h-0 ${fillHeight ? 'h-full flex-1' : ''}`}>
      <div className="shrink-0 flex items-center gap-1.5 flex-wrap px-2 py-1.5 border-b border-slate-200 bg-slate-50">
        {toolbarLeft}
        <span className="ml-auto text-xs text-slate-500 tabular-nums">หน้า {page} · {Math.round(view.s * 100)}%</span>
        <button className={btn} onClick={() => zoomAt(1 / 1.4)} title="ย่อ"><ZoomOut className="w-4 h-4" /></button>
        <button className={btn} onClick={() => zoomAt(1.4)} title="ขยาย"><ZoomIn className="w-4 h-4" /></button>
        {target && <button className={btn} onClick={() => { userMoved.current = false; setView(focusOn(target)); }}><Crosshair className="w-4 h-4" />จุดที่อ่าน</button>}
        <button className={btn} onClick={() => { userMoved.current = true; setView(fit()); }}><Scan className="w-4 h-4" />ทั้งแผ่น</button>
        <button className={btn} onClick={onToggleFull} title={full ? 'ย่อกลับ' : 'เต็มจอ'}>
          {full ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
        </button>
      </div>
      <div
        ref={wrap}
        className={`relative overflow-hidden bg-slate-200 select-none touch-none ${onPickPoint || gridMode === 'crop' || gridMode === 'ocr_crop' ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'} ${fillHeight ? 'flex-1 min-h-0' : ''}`}
        style={{ height: fillHeight ? undefined : height }}
        onPointerDown={e => {
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          if (((gridMode === 'crop' && onBubbleCrop) || (gridMode === 'ocr_crop' && onOcrCrop)) && wrap.current && pw > 0 && ph > 0) {
            const rect = wrap.current.getBoundingClientRect();
            const nx = Math.max(0, Math.min(1, (e.clientX - rect.left - view.tx) / pw));
            const ny = Math.max(0, Math.min(1, (e.clientY - rect.top - view.ty) / ph));
            setCropBox({ x0: nx, y0: ny, x1: nx, y1: ny });
            return;
          }
          drag.current = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty, moved: false };
        }}
        onPointerMove={e => {
          if (cropBox && wrap.current && pw > 0 && ph > 0) {
            const rect = wrap.current.getBoundingClientRect();
            const nx = Math.max(0, Math.min(1, (e.clientX - rect.left - view.tx) / pw));
            const ny = Math.max(0, Math.min(1, (e.clientY - rect.top - view.ty) / ph));
            setCropBox(b => (b ? { ...b, x1: nx, y1: ny } : null));
            return;
          }
          const gd = gridDrag.current;
          if (gd && grid && onGridChange && wrap.current && pw > 0 && ph > 0) {
            const rect = wrap.current.getBoundingClientRect();
            const nx = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left - view.tx) / pw));
            const ny = Math.max(0.02, Math.min(0.98, (e.clientY - rect.top - view.ty) / ph));
            if (gd.kind === 'line') {
              const nextAxis = grid[gd.axis].map((l, i) => (i === gd.idx ? { ...l, pos: Number((gd.axis === 'x' ? nx : ny).toFixed(4)), onDrawnLine: undefined } : l));
              onGridChange(gd.axis === 'x' ? { ...grid, x: nextAxis } : { ...grid, y: nextAxis });
            } else {
              const dx = (e.clientX - gd.startX) / pw;
              const dy = (e.clientY - gd.startY) / ph;
              onGridChange(shiftPageGrid(gd.snapshot, dx, dy));
            }
            return;
          }
          const d = drag.current;
          if (!d) return;
          if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 3) { d.moved = true; userMoved.current = true; }
          setView(v => ({ ...v, tx: d.tx + e.clientX - d.x, ty: d.ty + e.clientY - d.y }));
        }}
        onPointerUp={e => {
          if (cropBox) {
            const bx0 = Math.min(cropBox.x0, cropBox.x1);
            const bx1 = Math.max(cropBox.x0, cropBox.x1);
            const by0 = Math.min(cropBox.y0, cropBox.y1);
            const by1 = Math.max(cropBox.y0, cropBox.y1);
            setCropBox(null);
            if (gridMode === 'ocr_crop' && onOcrCrop && imgRef.current && bx1 - bx0 > 0.01 && by1 - by0 > 0.01) {
              onOcrCrop([bx0, by0, bx1, by1], imgRef.current);
              return;
            }
            if (onBubbleCrop && bx1 - bx0 > 0.015 && by1 - by0 > 0.015) void readBubbles(bx0, by0, bx1, by1);
            return;
          }
          if (gridDrag.current) {
            if (gridDrag.current.kind === 'line' && grid && onGridChange) {
              const ax = gridDrag.current.axis;
              const sorted = [...grid[ax]].sort((a, b) => a.pos - b.pos);
              onGridChange(ax === 'x' ? { ...grid, x: sorted } : { ...grid, y: sorted });
            }
            gridDrag.current = null;
            return;
          }
          const d = drag.current;
          drag.current = null;
          if (onPickPoint && d && !d.moved && img && wrap.current && pw > 0 && ph > 0) {
            const rect = wrap.current.getBoundingClientRect();
            const x = (e.clientX - rect.left - view.tx) / pw;
            const y = (e.clientY - rect.top - view.ty) / ph;
            if (x >= 0 && x <= 1 && y >= 0 && y <= 1) onPickPoint({ x, y });
          }
        }}
        onDoubleClick={e => {
          if (onPickPoint) return;
          const r = wrap.current!.getBoundingClientRect();
          zoomAt(2, e.clientX - r.left, e.clientY - r.top);
        }}
      >
        {img && (
          <div className="absolute top-0 left-0 shadow-md bg-white" style={{ width: pw, height: ph, transform: `translate(${view.tx}px, ${view.ty}px)` }}>
            <img ref={imgRef} src={img.url} alt={`หน้า ${page}`} draggable={false} className="w-full h-full block" />
            {cropBox && (() => {
              const bx0 = Math.min(cropBox.x0, cropBox.x1);
              const bx1 = Math.max(cropBox.x0, cropBox.x1);
              const by0 = Math.min(cropBox.y0, cropBox.y1);
              const by1 = Math.max(cropBox.y0, cropBox.y1);
              const isOcr = gridMode === 'ocr_crop';
              const isX = (bx1 - bx0) * pw >= (by1 - by0) * ph;
              return (
                <div
                  className={`absolute z-40 pointer-events-none border-2 border-dashed ${isOcr ? 'border-indigo-600 bg-indigo-500/15' : 'border-cyan-500 bg-cyan-400/15'}`}
                  style={{ left: `${bx0 * 100}%`, top: `${by0 * 100}%`, width: `${(bx1 - bx0) * 100}%`, height: `${(by1 - by0) * 100}%` }}
                >
                  <span className={`absolute -top-5 left-0 px-1.5 py-0.5 rounded text-white text-[10px] font-semibold whitespace-nowrap ${isOcr ? 'bg-indigo-600' : 'bg-cyan-600'}`}>
                    {isOcr ? 'กรอบอ่าน OCR เฉพาะจุด' : isX ? 'แถวบับเบิลแกน X (เส้นตั้ง)' : 'แถวบับเบิลแกน Y (เส้นนอน)'}
                  </span>
                </div>
              );
            })()}
            {showGrid && (
              <div className="absolute inset-0 pointer-events-none z-20">
                {(['x', 'y'] as const).flatMap(axis => grid[axis].map((l, idx) => {
                  const vert = axis === 'x';
                  const picked = calPick?.axis === axis && (calPick.idxA === idx || calPick.idxB === idx);
                  const ink = planInk(l);
                  return (
                    <div
                      key={`g${axis}-${idx}`}
                      className={`absolute ${isEdit ? `pointer-events-auto ${vert ? 'cursor-ew-resize' : 'cursor-ns-resize'}` : isCal ? 'pointer-events-auto cursor-pointer' : ''}`}
                      style={vert
                        ? { left: `${l.pos * 100}%`, top: 0, bottom: 0, width: 14, transform: 'translateX(-50%)' }
                        : { top: `${l.pos * 100}%`, left: 0, right: 0, height: 14, transform: 'translateY(-50%)' }}
                      title={lineTitle(axis, l)}
                      onPointerDown={e => {
                        if (!isEdit) return;
                        e.stopPropagation();
                        wrap.current?.setPointerCapture?.(e.pointerId);
                        gridDrag.current = { kind: 'line', axis, idx };
                      }}
                      onClick={e => pickLine(axis, idx, e)}
                    >
                      {/* a see-through band with a hairline core: the drawn gridline should run inside the band */}
                      <div className="absolute" style={vert
                        ? { left: '50%', top: 0, bottom: 0, width: picked ? 10 : 6, transform: 'translateX(-50%)', background: ink, opacity: picked ? 0.28 : 0.14 }
                        : { top: '50%', left: 0, right: 0, height: picked ? 10 : 6, transform: 'translateY(-50%)', background: ink, opacity: picked ? 0.28 : 0.14 }} />
                      <div className="absolute" style={vert
                        ? { left: '50%', top: 0, bottom: 0, width: picked ? 2 : 1, transform: 'translateX(-50%)', background: ink }
                        : { top: '50%', left: 0, right: 0, height: picked ? 2 : 1, transform: 'translateY(-50%)', background: ink }} />
                    </div>
                  );
                }))}

                {/* X/Y origin drag handle (bottom-left intersection) */}
                {grid.x.length > 0 && grid.y.length > 0 && (
                  <div
                    className={`absolute ${isEdit ? 'pointer-events-auto cursor-move' : ''}`}
                    style={{ left: `${minX * 100}%`, top: `${maxY * 100}%` }}
                    title={isEdit ? 'ลากจุดกำเนิด X/Y เพื่อขยับผังกริดทั้งแผ่นของหน้านี้' : 'จุดกำเนิดผังกริด'}
                    onPointerDown={e => {
                      if (!isEdit) return;
                      e.stopPropagation();
                      wrap.current?.setPointerCapture?.(e.pointerId);
                      gridDrag.current = { kind: 'origin', startX: e.clientX, startY: e.clientY, snapshot: grid };
                    }}
                  >
                    <div className="w-3 h-3 -ml-1.5 -mt-1.5 rounded-full border-2 border-white shadow" style={{ background: GRID_INK }} />
                    {isEdit && <span className="absolute left-2 top-1 text-[10px] font-semibold whitespace-nowrap" style={{ color: GRID_INK }}>ลากเพื่อย้ายทั้งผัง</span>}
                  </div>
                )}

                {/* Inline 2-line calibration popover */}
                {isCal && calPick && calPick.idxB !== undefined && (() => {
                  const arr = grid[calPick.axis];
                  const a = arr[calPick.idxA], b = arr[calPick.idxB];
                  if (!a || !b) return null;
                  const leftPct = calPick.axis === 'x' ? ((a.pos + b.pos) / 2) * 100 : Math.min(80, (minX + 0.08) * 100);
                  const topPct = calPick.axis === 'y' ? ((a.pos + b.pos) / 2) * 100 : Math.min(80, (minY + 0.08) * 100);
                  return (
                    <form
                      onSubmit={applyCal}
                      onPointerDown={e => e.stopPropagation()}
                      onClick={e => e.stopPropagation()}
                      className="pointer-events-auto absolute z-40 -translate-x-1/2 -translate-y-1/2 bg-white border-2 rounded-lg shadow-xl p-2 flex items-center gap-1.5"
                      style={{ left: `${leftPct}%`, top: `${topPct}%`, borderColor: GRID_INK }}
                    >
                      <label htmlFor="grid-cal-dist" className="text-xs font-semibold text-slate-700 whitespace-nowrap">ระยะ {a.label} ถึง {b.label}</label>
                      <input
                        id="grid-cal-dist"
                        autoFocus
                        type="number"
                        step="0.01"
                        min="0.01"
                        value={calDist}
                        onChange={e => setCalDist(e.target.value)}
                        placeholder="เมตร"
                        className="w-20 px-1.5 py-0.5 border border-slate-300 rounded text-xs tabular-nums"
                      />
                      <span className="text-xs text-slate-500">ม.</span>
                      <button type="submit" className="px-2 py-0.5 rounded text-white text-xs font-semibold" style={{ background: GRID_INK }}>ตั้งระยะ</button>
                      <button type="button" onClick={() => setCalPick(null)} aria-label="ยกเลิก" className="px-1.5 py-0.5 rounded border border-slate-200 text-xs text-slate-500 hover:bg-slate-50">×</button>
                    </form>
                  );
                })()}
              </div>
            )}
            {overlays.map((o, i) => {
              const [x0, y0, x1, y1] = o.box;
              // Distinct high-contrast colors per member type
              const typeCls = o.memberType === 'COLUMN'
                ? {
                    border: o.kind === 'focus' ? 'border-2 border-amber-500 bg-amber-400/25 ring-2 ring-amber-300' : 'border border-amber-600/80 bg-amber-400/15',
                    badge: 'bg-amber-600 text-white',
                    label: 'เสา C'
                  }
                : o.memberType === 'FOOTING'
                ? {
                    border: o.kind === 'focus' ? 'border-2 border-emerald-600 bg-emerald-500/25 ring-2 ring-emerald-300' : 'border border-emerald-600/80 bg-emerald-400/15',
                    badge: 'bg-emerald-700 text-white',
                    label: 'ฐานราก F'
                  }
                : o.memberType === 'BEAM'
                ? {
                    border: o.kind === 'focus' ? 'border-2 border-blue-600 bg-blue-500/25 ring-2 ring-blue-300' : 'border border-blue-600/80 bg-blue-400/15',
                    badge: 'bg-blue-600 text-white',
                    label: 'คาน B'
                  }
                : o.memberType === 'SLAB'
                ? {
                    border: o.kind === 'focus' ? 'border-2 border-purple-600 bg-purple-500/25 ring-2 ring-purple-300' : 'border border-purple-600/80 bg-purple-400/15',
                    badge: 'bg-purple-700 text-white',
                    label: 'พื้น S'
                  }
                : o.memberType === 'WALL'
                ? {
                    border: o.kind === 'focus' ? 'border-2 border-orange-600 bg-orange-500/25 ring-2 ring-orange-300' : 'border border-orange-600/80 bg-orange-400/15',
                    badge: 'bg-orange-700 text-white',
                    label: 'ผนัง WALL'
                  }
                : {
                    border: o.kind === 'focus' ? 'border-2 border-rose-600 bg-rose-500/25 ring-2 ring-rose-300' : 'border border-slate-600/80 bg-slate-400/15',
                    badge: 'bg-rose-600 text-white',
                    label: ''
                  };

              const cls = `${typeCls.border} ${o.kind === 'focus' ? 'z-30 shadow-lg' : 'z-10 hover:z-20'}`;
              return (
                <div
                  key={i}
                  className={`absolute rounded-[2px] transition-all ${cls} ${o.onClick ? 'cursor-pointer' : 'pointer-events-none'}`}
                  style={{ left: `${x0 * 100}%`, top: `${y0 * 100}%`, width: `${(x1 - x0) * 100}%`, height: `${(y1 - y0) * 100}%` }}
                  onClick={o.onClick && (e => { if (!drag.current?.moved) { e.stopPropagation(); o.onClick!(); } })}
                  title={o.label}
                >
                  {o.label && view.s >= 1.1 && (
                    <span className={`absolute left-0 -top-5 whitespace-nowrap px-1.5 py-0.5 rounded shadow-sm text-[10px] leading-3 font-bold tracking-tight ${typeCls.badge}`}>
                      {o.label}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {/* edge rails: grid names and bay distances stay at the viewer's edges, off the drawing, while it pans and zooms */}
        {showGrid && img && (grid.x.length > 0 || grid.y.length > 0) && (
          <>
            <div className="absolute top-0 left-0 right-0 h-9 z-30 pointer-events-none border-b" style={{ background: 'rgba(242,244,248,0.94)', borderColor: '#C9D0DC' }}>
              {railItems('x').map(it => it)}
            </div>
            <div className="absolute top-0 bottom-0 left-0 w-12 z-30 pointer-events-none border-r" style={{ background: 'rgba(242,244,248,0.94)', borderColor: '#C9D0DC' }}>
              {railItems('y').map(it => it)}
            </div>
            <div className="absolute top-0 left-0 w-12 h-9 z-30 border-b border-r" style={{ background: '#F2F4F8', borderColor: '#C9D0DC' }} />
          </>
        )}
        {!img && !failed && <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-500">กำลังเปิดหน้า {page}…</div>}
        {failed && <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-500">เปิดหน้านี้ไม่ได้ — โหลดไฟล์แบบอีกครั้ง</div>}
      </div>
    </div>
  );
};
