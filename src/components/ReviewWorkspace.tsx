import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2, XCircle, ChevronLeft, ChevronRight, AlertTriangle,
  Info, Undo2, Eye, Plus, Trash2, Table2, ListChecks, History, Copy, MapPin, Grid3X3, Ruler, ScanSearch, PanelRightClose, PanelRightOpen, Type,
} from 'lucide-react';
import type { CalculatedQuantity, EvidenceRef, ExtractedMember, FieldSource, MemberType, ReviewDecision } from '../engine/qsEngine';
import { approvalFor, conflictStatuses, fieldsApprovalCannotCover } from '../engine/qsEngine';
import {
  applyGridSpansToMembers, copyGridToPage, createDefaultPageGrid, createPlacedMember,
  listMemberLevels, mergeDetectedGridAxis, seedPageGridFromReading, type PageGrid, type PageGridMap,
} from '../engine/projectTools';
import type { GridMode } from './PdfViewer';
import type { CompletenessFinding, SheetReading } from '../engine/sheetMerge';
import { isPlanSheetType, SHEET_TYPE_LABEL_TH } from '../pdf/liteHelpers';
import type { ReviewLogEntry } from '../engine/reviewLog';
import { FootingRebarSets } from './FootingRebarSets';
import { SourceViewer } from './SourceViewer';
import { SectionTable, TYPE_TH, SOURCE_BADGE } from './SectionTable';
import { ReviewHistory } from './ReviewHistory';
import { RebarInput } from './RebarInput';
import { createBlankMember, fieldsForInstance, type ReviewFieldDef } from './reviewFields';

type QueueFilter = 'todo' | 'spot' | 'auto' | 'done' | 'all';
type ReviewStep = 'table' | 'items' | 'history';

interface ReviewWorkspaceProps {
  items: CalculatedQuantity[];
  members: ExtractedMember[];
  docId?: string;
  theme?: 'light' | 'dark';
  completeness?: CompletenessFinding[];
  onAddSuggested?: (index: number) => void;
  onUpdateMembers: (updates: { index: number; patch: Partial<ExtractedMember> }[]) => void;
  onAddMember?: (member: ExtractedMember) => void;
  onDeleteMember?: (index: number) => void;
  onCloneFloor?: (fromLevel: string, toLevel: string) => void;
  readings?: SheetReading[];
  totalPages?: number;
  pageGrids?: PageGridMap;
  onUpdatePageGrid?: (page: number, grid: PageGrid | null) => void;
  reviewLog?: ReviewLogEntry[];
  onUndo?: (id: string) => void;
  onOpenItem?: (item: CalculatedQuantity) => void;
  reviewer?: string;
  onReviewerChange?: (name: string) => void;
  revision?: string;
}

const COVER_SOURCE_TH: Record<string, string> = {
  drawing: 'จากแบบของชิ้นนี้', manual: 'ผู้ตรวจกรอก', drawing_notes: 'หมายเหตุทั่วไปในแบบ',
  project_spec: 'สเปกโครงการ', legacy_spec: 'สเปกระยะหุ้มรวม', default: 'ค่ามาตรฐาน — แบบ/สเปกไม่ได้ให้',
};

const ADD_TYPES: MemberType[] = ['FOOTING', 'COLUMN', 'BEAM', 'SLAB', 'STAIR', 'WALL'];

function pickSpotChecks(items: CalculatedQuantity[]): Set<string> {
  const auto = items.filter(i => i.status === 'AUTO_RELEASE' && !i.review && i.provenance);
  const n = Math.min(auto.length, Math.max(auto.length ? 1 : 0, Math.ceil(auto.length * 0.1)));
  const byRisk = [...auto].sort((a, b) => (a.confidencePct ?? 100) - (b.confidencePct ?? 100) || b.volumeNetM3 - a.volumeNetM3);
  return new Set(byRisk.slice(0, n).map(i => i.itemId));
}

export const ReviewWorkspace: React.FC<ReviewWorkspaceProps> = ({
  items,
  members,
  docId,
  theme = 'light',
  completeness = [],
  onAddSuggested,
  onUpdateMembers,
  onAddMember,
  onDeleteMember,
  onCloneFloor,
  readings = [],
  totalPages = 0,
  pageGrids = {},
  onUpdatePageGrid,
  reviewLog = [],
  onUndo,
  onOpenItem,
  reviewer = '',
  onReviewerChange,
  revision,
}) => {
  const [filter, setFilter] = useState<QueueFilter>('todo');
  const [step, setStep] = useState<ReviewStep>('table');
  const [sectionEvidence, setSectionEvidence] = useState<EvidenceRef[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Partial<ExtractedMember>>({});
  const [applyToSameTag, setApplyToSameTag] = useState(true);
  const [note, setNote] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [newType, setNewType] = useState<MemberType>('BEAM');
  const [newTag, setNewTag] = useState('B1');
  const [newLevel, setNewLevel] = useState('ชั้น 1');
  const [showCloneForm, setShowCloneForm] = useState(false);
  const [cloneFrom, setCloneFrom] = useState('');
  const [cloneTo, setCloneTo] = useState('');
  const [placeMode, setPlaceMode] = useState(false);
  const [viewerPage, setViewerPage] = useState(1);
  const [gridMode, setGridMode] = useState<GridMode>('view');
  const [ocrStatus, setOcrStatus] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(true); // closed: the drawing takes the whole width
  const [sectionMember, setSectionMember] = useState<ExtractedMember | undefined>(undefined);
  const levels = useMemo(() => listMemberLevels(members), [members]);
  const pageTypes = useMemo(() => {
    const map: Record<number, string> = {};
    for (const r of readings) {
      const label = SHEET_TYPE_LABEL_TH[r.sheet_type];
      if (!label) continue;
      map[r.page] = map[r.page] && map[r.page] !== label ? 'แปลน+แบบขยาย' : label;
    }
    return map;
  }, [readings]);
  const viewerReading = useMemo(() => readings.find(r => r.page === viewerPage), [readings, viewerPage]);

  const reviewerRef = useRef<HTMLInputElement>(null);

  const handleSectionEvidence = useCallback((ev: EvidenceRef[]) => {
    setSectionEvidence(ev);
  }, []);

  const spot = useMemo(() => pickSpotChecks(items), [items]);
  const counts = useMemo(() => ({
    todo: items.filter(i => i.status === 'NEEDS_REVIEW' && !i.review).length,
    spot: items.filter(i => spot.has(i.itemId)).length,
    auto: items.filter(i => i.status === 'AUTO_RELEASE' && !i.review).length,
    done: items.filter(i => i.review).length,
    all: items.length,
  }), [items, spot]);

  const totals = useMemo(() => {
    let vol = 0, fw = 0, rb = 0;
    for (const it of items) {
      if (it.review?.status === 'rejected' || it.status === 'REJECTED') continue;
      vol += it.volumeNetM3 || 0;
      fw += it.formworkNetM2 || 0;
      rb += it.rebarWeightKg || 0;
    }
    return { vol, fw, rb };
  }, [items]);

  const queue = useMemo(() => {
    const f = items.filter(i =>
      filter === 'all' ? true :
      filter === 'todo' ? i.status === 'NEEDS_REVIEW' && !i.review :
      filter === 'spot' ? spot.has(i.itemId) :
      filter === 'auto' ? i.status === 'AUTO_RELEASE' && !i.review :
      !!i.review);
    return filter === 'todo' || filter === 'spot'
      ? [...f].sort((a, b) => (a.confidencePct ?? 100) - (b.confidencePct ?? 100))
      : f;
  }, [items, filter, spot]);

  const selected = items.find(i => i.itemId === selectedId) || queue[0] || null;
  const member = selected?.memberIndex !== undefined ? members[selected.memberIndex] : undefined;
  const placeTarget = step === 'table' && sectionMember ? sectionMember : member;
  const sameTag = useMemo(
    () => (member ? members.map((m, i) => ({ m, i })).filter(({ m }) => m.tag === member.tag && m.memberType === member.memberType) : []),
    [members, member],
  );

  useEffect(() => { setDraft({}); setNote(''); }, [selected?.itemId]);

  const openFields = member && selected ? [...new Set(fieldsApprovalCannotCover(member, selected.flags || []).map(f => f.label))] : [];

  const move = (delta: number) => {
    if (!queue.length || !selected) return;
    const idx = queue.findIndex(q => q.itemId === selected.itemId);
    const next = queue[Math.max(0, Math.min(queue.length - 1, (idx === -1 ? 0 : idx) + delta))];
    setSelectedId(next.itemId);
  };

  const decide = (status: ReviewDecision['status'] | null) => {
    if (!selected || selected.memberIndex === undefined || !member) return;
    if (status && !reviewer.trim()) { reviewerRef.current?.focus(); return; }
    const instFields = fieldsForInstance(member.memberType);
    const fs = { ...(member.provenance?.fieldSources || {}) };
    for (const k of Object.keys(draft)) {
      const src = instFields.find(f => f.key === k)?.source || (k === 'coveringCm' ? 'cover' : k);
      fs[src] = 'reviewer';
    }
    const edited = Object.keys(draft).length > 0;
    const trust = (prov: ExtractedMember['provenance'], sources: Record<string, FieldSource>) => prov && ({
      ...prov,
      fieldSources: sources,
      conflicts: edited ? (prov.conflicts || []).filter(c => !c.startsWith('ไม่พบแบบขยาย')) : prov.conflicts,
      confidence: edited ? Math.max(prov.confidence, 0.9) : prov.confidence,
    });
    const patch: Partial<ExtractedMember> = {
      ...draft,
      provenance: trust(member.provenance, fs),
      review: status === 'approved' ? approvalFor({ ...member, ...draft }, note || undefined)
        : status ? { status, note: note || undefined, at: new Date().toISOString() } : undefined,
    };
    const targets = Object.keys(draft).length && applyToSameTag ? sameTag.map(s => s.i) : [selected.memberIndex];
    onUpdateMembers(targets.map(index => ({
      index,
      patch: index === selected.memberIndex ? patch : {
        ...draft,
        provenance: trust(members[index].provenance, {
          ...(members[index].provenance?.fieldSources || {}),
          ...Object.fromEntries(Object.keys(fs).filter(k => fs[k] === 'reviewer').map(k => [k, 'reviewer' as FieldSource])),
        }),
        review: undefined,
      },
    })));
    if (status) {
      const idx = queue.findIndex(q => q.itemId === selected.itemId);
      const next = queue[idx + 1] || queue[idx - 1];
      if (next && filter !== 'all' && filter !== 'done') setSelectedId(next.itemId);
    }
  };

  useEffect(() => {
    if (step !== 'items') return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); move(1); }
      else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
      else if (e.key === 'a') decide('approved');
      else if (e.key === 'x') decide('rejected');
      else if (e.key === 'u') decide(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const reduction = items.length ? Math.round((1 - counts.todo / items.length) * 100) : 0;

  const readyToApprove = useMemo(
    () => items.filter(i => {
      if (i.status !== 'NEEDS_REVIEW' || i.review || i.memberIndex === undefined) return false;
      const m = members[i.memberIndex];
      if (!m || !(m.width > 0 && m.depth > 0 && m.length > 0)) return false;
      if (i.duplicate && i.duplicate.group.classification !== 'SAME_SPECIFICATION' && !i.duplicate.group.decision) return false;
      if (conflictStatuses(m).some(c => c.state !== 'resolved')) return false;
      if (fieldsApprovalCannotCover(m, i.flags || []).length > 0) return false;
      return true;
    }),
    [items, members],
  );

  const approveAllReady = () => {
    if (!readyToApprove.length) return;
    if (!reviewer.trim()) { reviewerRef.current?.focus(); return; }
    onUpdateMembers(readyToApprove.map(it => {
      const m = members[it.memberIndex!];
      return {
        index: it.memberIndex!,
        patch: { review: approvalFor(m, 'อนุมัติรายการค่าครบทั้งหมด') },
      };
    }));
  };

  const handleCreateMember = (e: React.FormEvent) => {
    e.preventDefault();
    if (!onAddMember || !newTag.trim()) return;
    onAddMember(createBlankMember(newType, newTag, newLevel));
    setShowAddForm(false);
    setStep('items');
    setFilter('all');
  };

  const activeEvidence: EvidenceRef[] = useMemo(() => {
    if (step === 'table' && sectionEvidence.length > 0) return sectionEvidence;
    if (selected?.provenance?.evidence?.length) {
      return selected.provenance.evidence.map(e => ({ ...e, memberType: selected.memberType }));
    }
    const first = items.find(i => i.provenance?.evidence?.length);
    return first?.provenance?.evidence || [];
  }, [step, sectionEvidence, selected, items]);

  if (!items.length && !onAddMember) {
    return <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">ยังไม่มีรายการ — อัปโหลดแบบหรือเลือกชุดข้อมูลก่อน</div>;
  }

  const renderInstanceField = (f: ReviewFieldDef) => {
    if (!member) return null;
    const src = (f.source && member.provenance?.fieldSources[f.source]) as FieldSource | undefined;
    const raw = (draft[f.key] ?? member[f.key] ?? '') as any;
    const value = raw === 0 && src === 'missing' && draft[f.key] === undefined ? '' : raw;
    const changed = draft[f.key] !== undefined;
    return (
      <div key={String(f.key)} className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-medium text-slate-700">{f.label}{f.unit ? ` (${f.unit})` : ''}</span>
          <div className="flex items-center gap-1">
            {src && src !== 'drawing' && src !== 'grid' && src !== 'reviewer' && !changed && value !== '' && (
              <button
                type="button"
                onClick={() => setDraft(d => ({ ...d, [f.key]: member[f.key] }))}
                className="px-1.5 py-0.5 rounded border border-slate-300 text-slate-700 text-[11px] font-medium hover:bg-slate-100"
              >
                ยืนยันค่า
              </button>
            )}
            {src && (
              <span className={`px-1.5 py-0.5 rounded border text-[11px] font-medium ${SOURCE_BADGE[changed ? 'reviewer' : src].cls}`}>
                {SOURCE_BADGE[changed ? 'reviewer' : src].th}
              </span>
            )}
          </div>
        </div>
        {f.kind === 'rebar' ? (
          <RebarInput
            value={String(value || '')}
            rebarKind={f.rebarKind}
            placeholder={src === 'missing' ? 'กรอกจากแบบ' : f.placeholder}
            onChange={next => setDraft(d => ({ ...d, [f.key]: next }))}
          />
        ) : f.kind === 'select' && f.options ? (
          <select
            value={String(value || f.options[0].value)}
            onChange={e => setDraft(d => ({ ...d, [f.key]: e.target.value }))}
            className="w-full h-10 rounded-lg border border-slate-200 hover:border-slate-300 focus:border-slate-900 px-3 text-sm bg-white outline-none transition-colors"
          >
            {f.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        ) : (
          <input
            value={value}
            type={f.kind === 'text' ? 'text' : 'number'}
            step="0.01"
            onChange={e => setDraft(d => ({ ...d, [f.key]: f.kind === 'text' ? e.target.value : Number(e.target.value) }))}
            placeholder={src === 'missing' ? 'กรอกจากแบบ' : f.placeholder}
            className={`w-full h-10 rounded-lg border px-3 font-mono text-sm outline-none transition-colors ${
              changed ? 'border-slate-900 ring-1 ring-slate-200 bg-white' : 'border-slate-200 hover:border-slate-300 focus:border-slate-900 bg-white'
            }`}
          />
        )}
      </div>
    );
  };

  return (
    <div className="flex-1 min-h-0 h-full flex flex-col overflow-hidden bg-slate-50">
      {/* Pinned Compact Control Strip */}
      <div className="shrink-0 border-b border-slate-200 bg-white px-4 py-2 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Segmented Stepper */}
          <div className="inline-flex flex-wrap items-center gap-1 bg-slate-100 p-0.5 rounded-lg">
            {([
              ['table', '1. หน้าตัดตามเบอร์', Table2],
              ['items', `2. ตรวจรายชิ้น (${counts.todo})`, ListChecks],
              ['history', `ประวัติ (${reviewLog.filter(e => !e.undoneAt).length})`, History],
            ] as const).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => setStep(id)}
                className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-xs font-semibold transition-all ${
                  step === id ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900 hover:bg-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          {/* Right Controls: Reviewer + Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={reviewerRef}
              aria-label="ชื่อผู้ตรวจ"
              value={reviewer}
              onChange={e => onReviewerChange?.(e.target.value)}
              placeholder="ชื่อผู้ตรวจ (กรอกก่อนอนุมัติ)"
              className={`h-9 w-48 rounded-lg border px-3 text-xs outline-none transition-colors ${
                reviewer.trim() ? 'border-slate-200 focus:border-slate-900' : 'border-amber-400 bg-amber-50/40 focus:border-[#EA580C]'
              }`}
            />
            {readyToApprove.length > 0 && (
              <button onClick={approveAllReady} className="h-9 px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold transition-colors">
                อนุมัติที่พร้อม ({readyToApprove.length})
              </button>
            )}
            {onAddMember && (
              <button
                type="button"
                onClick={() => { setShowAddForm(v => !v); setShowCloneForm(false); }}
                className="inline-flex items-center gap-1 h-9 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>เพิ่มชิ้นส่วน</span>
              </button>
            )}
            {onCloneFloor && levels.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setShowCloneForm(v => !v);
                  setShowAddForm(false);
                  if (!cloneFrom) setCloneFrom(levels[0]);
                  if (!cloneTo) setCloneTo(`${levels[0]} (โคลน)`);
                }}
                className={`inline-flex items-center gap-1 h-9 px-3 rounded-lg border text-xs font-semibold transition-colors ${showCloneForm ? 'bg-slate-900 border-slate-900 text-white' : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-800'}`}
              >
                <Copy className="w-3.5 h-3.5" />
                <span>โคลนชั้น</span>
              </button>
            )}
            {onAddMember && placeTarget && (
              <button
                type="button"
                onClick={() => setPlaceMode(v => !v)}
                className={`inline-flex items-center gap-1 h-9 px-3 rounded-lg border text-xs font-semibold transition-colors ${placeMode ? 'bg-[#EA580C] border-[#EA580C] text-white' : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-800'}`}
                title="คลิกบนแปลน PDF เพื่อวางชิ้นส่วนเบอร์ที่เลือกอยู่"
              >
                <MapPin className="w-3.5 h-3.5" />
                <span>{placeMode ? `กำลังวาง ${placeTarget.tag}` : 'วางหมุดบนแบบ'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Quiet KPI & Progress Line */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-2.5 border-t border-slate-100 text-xs text-slate-600">
          <div className="flex items-center gap-2.5 min-w-[12rem]">
            <span>คืบหน้า <b className="font-mono text-slate-900">{reduction}%</b></span>
            <div className="w-28 h-1.5 rounded-full overflow-hidden bg-slate-200">
              <div className="h-full bg-[#EA580C] transition-all" style={{ width: `${reduction}%` }} />
            </div>
            <span className="text-slate-400">รอตรวจ {counts.todo}/{items.length}</span>
          </div>
          <div className="flex flex-wrap items-center gap-4 font-mono">
            <span>คอนกรีต <b className="text-slate-900">{totals.vol.toFixed(2)}</b> ลบ.ม.</span>
            <span>ไม้แบบ <b className="text-slate-900">{totals.fw.toFixed(1)}</b> ตร.ม.</span>
            <span>เหล็ก <b className="text-slate-900">{totals.rb.toFixed(0)}</b> กก.</span>
          </div>
        </div>

        {/* Inline Clone Floor Drawer */}
        {showCloneForm && onCloneFloor && levels.length > 0 && (
          <form
            onSubmit={e => {
              e.preventDefault();
              if (!cloneFrom.trim() || !cloneTo.trim() || cloneFrom.trim() === cloneTo.trim()) return;
              onCloneFloor(cloneFrom.trim(), cloneTo.trim());
              setShowCloneForm(false);
            }}
            className="flex flex-wrap items-end gap-3 pt-3 border-t border-slate-100"
          >
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">โคลนจากชั้น</label>
              <select value={cloneFrom} onChange={e => setCloneFrom(e.target.value)} className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs">
                {levels.map(lv => <option key={lv} value={lv}>{lv}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">ชื่อชั้นใหม่</label>
              <input value={cloneTo} onChange={e => setCloneTo(e.target.value)} placeholder="เช่น ชั้น 3" className="h-9 w-40 rounded-lg border border-slate-200 px-2.5 text-xs" />
            </div>
            <button type="submit" disabled={!cloneTo.trim() || cloneTo.trim() === cloneFrom.trim()} className="h-9 px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold disabled:opacity-40">
              ยืนยันโคลนชั้น
            </button>
            <button type="button" onClick={() => setShowCloneForm(false)} className="h-9 px-3 rounded-lg border border-slate-200 text-xs text-slate-600 hover:bg-slate-50">
              ยกเลิก
            </button>
          </form>
        )}

        {/* Inline Add Member Drawer */}
        {showAddForm && onAddMember && (
          <form onSubmit={handleCreateMember} className="flex flex-wrap items-end gap-3 pt-3 border-t border-slate-100">
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">ประเภท</label>
              <select
                value={newType}
                onChange={e => {
                  const t = e.target.value as MemberType;
                  setNewType(t);
                  const defTag: Record<string, string> = { FOOTING: 'F1', COLUMN: 'C1', BEAM: 'B1', SLAB: 'S1', STAIR: 'ST1', WALL: 'W1' };
                  setNewTag(defTag[t] || 'M1');
                }}
                className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
              >
                {ADD_TYPES.map(t => <option key={t} value={t}>{TYPE_TH[t]}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">รหัส (Tag)</label>
              <input
                value={newTag}
                onChange={e => setNewTag(e.target.value)}
                required
                placeholder="เช่น GB1, C2"
                className="h-9 w-28 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">ชั้น</label>
              <input
                value={newLevel}
                onChange={e => setNewLevel(e.target.value)}
                placeholder="ชั้น 1"
                className="h-9 w-28 rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
              />
            </div>
            <button type="submit" className="h-9 px-4 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold">
              บันทึกเพิ่ม
            </button>
            <button type="button" onClick={() => setShowAddForm(false)} className="h-9 px-3 rounded-lg border border-slate-200 text-xs text-slate-600 hover:bg-slate-50">
              ยกเลิก
            </button>
          </form>
        )}
      </div>

      {/* Collapsible Completeness Notice (1 clean line instead of 4 loud crimson bars) */}
      {completeness.length > 0 && (
        <details className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-2.5 text-xs text-amber-900">
          <summary className="cursor-pointer font-semibold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#EA580C] shrink-0" />
            <span>อาจมีชิ้นส่วนตกหล่น {completeness.length} รายการ (กดเพื่อดูและเพิ่มเข้าคิว)</span>
          </summary>
          <div className="mt-2.5 pt-2.5 border-t border-amber-200/70 space-y-2">
            {completeness.map((c, i) => (
              <div key={i} className="flex flex-wrap items-center justify-between gap-2">
                <span>{c.message}</span>
                {c.suggested.length > 0 && onAddSuggested && (
                  <button onClick={() => onAddSuggested(i)} className="h-7 px-3 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium shrink-0">
                    + เพิ่ม {c.suggested.length} ชิ้นเข้าคิว
                  </button>
                )}
              </div>
            ))}
          </div>
        </details>
      )}

      {/* History Step */}
      {step === 'history' && (
        <div className="flex-1 overflow-y-auto p-5">
          <div className="max-w-4xl mx-auto rounded-xl border border-slate-200 bg-white p-5">
            <ReviewHistory
              log={reviewLog}
              memberCount={members.length}
              onUndo={onUndo}
              onOpen={i => { const it = items.find(x => x.memberIndex === i); if (it && onOpenItem) onOpenItem(it); }}
            />
          </div>
        </div>
      )}

      {/* Full-Viewport QuantaBOQ-style CAD Workspace (zero page scroll) */}
      {step !== 'history' && (
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          {/* LEFT PANE (~68%): Full-height CAD Canvas + Pinned Gridline Bar */}
          <div className="flex-1 min-w-0 min-h-[52vh] lg:min-h-0 flex flex-col bg-slate-200 relative overflow-hidden">
            {onUpdatePageGrid && (
              <div className="shrink-0 flex flex-wrap items-center gap-1.5 px-3 py-1.5 bg-white border-b border-slate-200 text-xs">
                <span className="inline-flex items-center gap-1 font-semibold text-slate-700 mr-1">
                  <Grid3X3 className="w-3.5 h-3.5" style={{ color: '#2343C4' }} />
                  ผังกริด น.{viewerPage}
                </span>
                {pageTypes[viewerPage] && (
                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold mr-1 ${isPlanSheetType(viewerReading?.sheet_type) ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-800 border border-amber-200'}`}>
                    {pageTypes[viewerPage]}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setInspectorOpen(o => !o)}
                  aria-pressed={!inspectorOpen}
                  className="hidden lg:inline-flex order-last ml-auto items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 font-medium"
                >
                  {inspectorOpen ? <PanelRightClose className="w-3.5 h-3.5" /> : <PanelRightOpen className="w-3.5 h-3.5" />}
                  {inspectorOpen ? 'ขยายแบบเต็มกว้าง' : 'แสดงแผงรายการ'}
                </button>
                {!pageGrids[viewerPage] ? (
                  <>
                    <button
                      type="button"
                      onClick={() => { setGridMode(gridMode === 'crop' ? 'view' : 'crop'); setPlaceMode(false); }}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded font-semibold ${gridMode === 'crop' ? 'bg-[#1A3399] text-white' : 'bg-[#2343C4] hover:bg-[#1A3399] text-white'}`}
                    >
                      <ScanSearch className="w-3.5 h-3.5" />
                      {gridMode === 'crop' ? 'กำลังลากครอบบับเบิล…' : 'ลากครอบแถวบับเบิล'}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setGridMode(gridMode === 'ocr_crop' ? 'view' : 'ocr_crop'); setPlaceMode(false); setOcrStatus(null); }}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded border font-medium ${gridMode === 'ocr_crop' ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white hover:bg-indigo-50 text-indigo-700 border-indigo-200'}`}
                      title="ลากครอบช่องตารางหน้าตัดหรือเบอร์ชิ้นส่วนเพื่ออ่าน OCR เฉพาะจุดนั้น"
                    >
                      <Type className="w-3.5 h-3.5" />
                      ครอบอ่าน OCR
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const seeded = seedPageGridFromReading(readings.find(r => r.page === viewerPage)) || createDefaultPageGrid();
                        onUpdatePageGrid(viewerPage, seeded);
                        setGridMode('edit');
                      }}
                      className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-medium"
                    >
                      + กริดเริ่มต้น
                    </button>
                    {Object.keys(pageGrids).length > 0 && (
                      <select
                        defaultValue=""
                        onChange={e => {
                          const srcP = Number(e.target.value);
                          if (pageGrids[srcP]) {
                            onUpdatePageGrid(viewerPage, copyGridToPage(pageGrids[srcP]));
                            setGridMode('edit');
                          }
                          e.target.value = '';
                        }}
                        className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-700"
                      >
                        <option value="">คัดลอกผังจากหน้า…</option>
                        {Object.keys(pageGrids).map(Number).sort((a, b) => a - b).map(p => (
                          <option key={p} value={p}>คัดลอกจากหน้า {p}</option>
                        ))}
                      </select>
                    )}
                  </>
                ) : (
                  <>
                    {([
                      ['crop', 'ครอบบับเบิล'],
                      ['ocr_crop', 'ครอบอ่าน OCR'],
                      ['view', 'แสดง'],
                      ['edit', 'ลากปรับเส้น'],
                      ['calibrate', 'ปรับระยะ 2 เส้น'],
                      ['off', 'ซ่อน'],
                    ] as [GridMode, string][]).map(([m, label]) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => { setGridMode(m); setOcrStatus(null); if (m === 'edit' || m === 'calibrate' || m === 'crop' || m === 'ocr_crop') setPlaceMode(false); }}
                        className={`px-2 py-1 rounded border font-medium ${
                          gridMode === m
                            ? m === 'ocr_crop' ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-[#2343C4] text-white border-[#2343C4]'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {m === 'crop' && <ScanSearch className="w-3 h-3 inline mr-1" />}
                        {m === 'ocr_crop' && <Type className="w-3 h-3 inline mr-1" />}
                        {m === 'calibrate' && <Ruler className="w-3 h-3 inline mr-1" />}
                        {label}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => { onUpdatePageGrid(viewerPage, null); setGridMode('view'); }}
                      className="px-2 py-1 rounded border border-rose-200 bg-white text-rose-600 hover:bg-rose-50 font-medium"
                      title="ล้างผังกริดเฉพาะหน้านี้เพื่อลากครอบบับเบิลใหม่"
                    >
                      ล้างกริดหน้านี้
                    </button>
                    {gridMode === 'edit' && (() => {
                      const g = pageGrids[viewerPage];
                      const nextXLabel = () => String(g.x.length + 1);
                      const nextYLabel = () => String.fromCharCode(65 + (g.y.length % 26));
                      const addLine = (axis: 'x' | 'y') => {
                        const arr = g[axis];
                        const last = arr[arr.length - 1];
                        const prev = arr[arr.length - 2];
                        const stepPos = last && prev ? Math.min(0.18, Math.max(0.06, last.pos - prev.pos)) : 0.12;
                        const nextPos = Math.min(0.95, Number(((last?.pos ?? 0.5) + stepPos).toFixed(4)));
                        // the new bay's length is unknown ("?") until the user enters it, never copied or guessed
                        const line = { label: axis === 'x' ? nextXLabel() : nextYLabel(), pos: nextPos, offsetM: last?.offsetM ?? 0 };
                        onUpdatePageGrid(viewerPage, axis === 'x' ? { ...g, x: [...g.x, line] } : { ...g, y: [...g.y, line] });
                      };
                      const dropLast = (axis: 'x' | 'y') => {
                        if (g[axis].length <= 2) return;
                        onUpdatePageGrid(viewerPage, axis === 'x' ? { ...g, x: g.x.slice(0, -1) } : { ...g, y: g.y.slice(0, -1) });
                      };
                      const otherPages = Object.keys(pageGrids).map(Number).filter(p => p !== viewerPage).sort((a, b) => a - b);
                      return (
                        <span className="inline-flex flex-wrap items-center gap-1 ml-auto">
                          <button type="button" onClick={() => addLine('x')} className="px-1.5 py-0.5 rounded border border-[#2343C4]/40 bg-white text-[#2343C4] font-medium">+X</button>
                          <button type="button" onClick={() => dropLast('x')} disabled={g.x.length <= 2} className="px-1.5 py-0.5 rounded border border-slate-200 bg-white text-slate-600 disabled:opacity-40">−X</button>
                          <button type="button" onClick={() => addLine('y')} className="px-1.5 py-0.5 rounded border border-[#2343C4]/40 bg-white text-[#2343C4] font-medium">+Y</button>
                          <button type="button" onClick={() => dropLast('y')} disabled={g.y.length <= 2} className="px-1.5 py-0.5 rounded border border-slate-200 bg-white text-slate-600 disabled:opacity-40">−Y</button>
                          {otherPages.length > 0 && (
                            <select
                              defaultValue=""
                              onChange={e => {
                                const srcP = Number(e.target.value);
                                if (pageGrids[srcP]) onUpdatePageGrid(viewerPage, copyGridToPage(pageGrids[srcP]));
                                e.target.value = '';
                              }}
                              className="px-1.5 py-0.5 rounded border border-slate-300 bg-white text-slate-700"
                            >
                              <option value="">ก๊อปจากหน้า…</option>
                              {otherPages.map(p => <option key={p} value={p}>น.{p}</option>)}
                            </select>
                          )}
                        </span>
                      );
                    })()}
                  </>
                )}
              </div>
            )}
            <div className="flex-1 min-h-0 flex flex-col relative">
              <SourceViewer
                docId={docId}
                evidence={activeEvidence}
                theme={theme}
                height="100%"
                totalPages={totalPages}
                pageTypes={pageTypes}
                onPageChange={setViewerPage}
                pageGrids={pageGrids}
                gridMode={gridMode}
                onGridChange={onUpdatePageGrid}
                onBubbleCrop={onUpdatePageGrid ? (page, axis, positions, onDrawnLine) => {
                  const next = mergeDetectedGridAxis(pageGrids[page], axis, positions, onDrawnLine);
                  onUpdatePageGrid(page, next);
                  if (next.x.length > 0 && next.y.length > 0) setGridMode('view');
                } : undefined}
                onOcrCrop={async (page, box, img) => {
                  setOcrStatus('กำลังอ่าน OCR เฉพาะกรอบที่เลือก…');
                  try {
                    const { mergeCroppedMemberIntoExisting, ocrCropFromImage, parseMembersFromText } = await import('../pdf/litePipeline');
                    const { text, confidence } = await ocrCropFromImage(img, box);
                    const parsedList = parseMembersFromText(text, page, box, 'vision');
                    if (parsedList.length > 0 && onAddMember) {
                      let added = 0, updated = 0;
                      const working = [...members];
                      const patches: { index: number; patch: Partial<ExtractedMember> }[] = [];
                      for (const p of parsedList) {
                        const res = mergeCroppedMemberIntoExisting(working, p);
                        if (res.action === 'update') {
                          patches.push({ index: res.index, patch: res.patch });
                          working[res.index] = { ...working[res.index], ...res.patch };
                          updated++;
                        } else {
                          onAddMember(res.member);
                          working.push(res.member);
                          added++;
                        }
                      }
                      if (patches.length > 0) onUpdateMembers(patches);
                      const summary = parsedList.map(p => `${p.tag} (${p.width}×${p.depth}ม.)`).join(', ');
                      setOcrStatus(`อ่านสำเร็จ (${confidence}%): เพิ่ม ${added} · อัปเดตหน้าตัดเดิม ${updated} (ไม่นับซ้ำ) — ${summary}`);
                      setGridMode('view');
                    } else {
                      setOcrStatus(text ? `อ่านได้ (${confidence}%): “${text.slice(0, 120)}” — ไม่พบรูปแบบขนาด เช่น B1 0.20x0.40` : 'ไม่พบข้อความในกรอบที่เลือก');
                    }
                  } catch (err) {
                    setOcrStatus('อ่าน OCR ไม่สำเร็จ: ' + (err as Error).message);
                  }
                }}
                onGridCalibrated={(page, nextGrid, axis) => {
                  const updates = applyGridSpansToMembers(members, nextGrid, page, axis);
                  if (updates.length > 0) onUpdateMembers(updates);
                }}
                onPickPoint={placeMode && gridMode !== 'edit' && gridMode !== 'calibrate' && gridMode !== 'crop' && gridMode !== 'ocr_crop' && placeTarget && onAddMember ? (page, pt) => onAddMember(createPlacedMember(placeTarget, page, pt, undefined, readings.find(r => r.page === page), pageGrids[page])) : undefined}
                context={items
                  .filter(i => i.itemId !== selected?.itemId)
                  .map(i => {
                    const ev = i.provenance?.evidence?.[0];
                    return ev ? { ...ev, memberType: i.memberType } : undefined;
                  })
                  .filter(Boolean) as any}
              />
              {/* Floating bottom-left mode hint (never shifts canvas height) */}
              {gridMode === 'crop' && (
                <div className="pointer-events-none absolute bottom-3 left-14 z-30 max-w-md px-3 py-1.5 rounded-lg bg-slate-900/90 text-white text-xs shadow-lg">
                  {(() => {
                    const g = pageGrids[viewerPage];
                    if (g?.x.length && !g.y.length) return `ได้แกน X แล้ว (${g.x.length} เส้น) — ลากครอบแถวบับเบิลแกน Y ต่อได้เลย`;
                    if (g?.y.length && !g.x.length) return `ได้แกน Y แล้ว (${g.y.length} เส้น) — ลากครอบแถวบับเบิลแกน X ต่อได้เลย`;
                    return 'ลากกรอบครอบแถวบับเบิลแกน X (แนวนอน) หรือแกน Y (แนวตั้ง) เพื่อสร้างเส้นกริด';
                  })()}
                </div>
              )}
              {gridMode === 'ocr_crop' && (
                <div className="pointer-events-none absolute bottom-3 left-14 z-30 max-w-md px-3 py-1.5 rounded-lg bg-indigo-900/90 text-white text-xs shadow-lg">
                  {ocrStatus || 'ลากกรอบครอบช่องตารางหน้าตัดหรือป้ายชิ้นส่วน (เช่น B1 0.20x0.40) เพื่อรัน OCR เฉพาะจุดนั้น'}
                </div>
              )}
              {ocrStatus && gridMode !== 'ocr_crop' && (
                <div className="absolute bottom-3 left-14 z-30 flex items-center gap-2 max-w-md px-3 py-1.5 rounded-lg bg-slate-900/90 text-white text-xs shadow-lg">
                  <span>{ocrStatus}</span>
                  <button type="button" onClick={() => setOcrStatus(null)} className="px-1.5 py-0.5 rounded bg-white/20 hover:bg-white/30">×</button>
                </div>
              )}
              {gridMode === 'calibrate' && pageGrids[viewerPage] && (
                <div className="pointer-events-none absolute bottom-3 left-14 z-30 max-w-md px-3 py-1.5 rounded-lg bg-[#1B2230]/90 text-white text-xs shadow-lg">
                  คลิกเส้นนอกสุด <b>2 เส้น</b> แล้วใส่ระยะรวม (ม.) เพื่อตั้งสเกลทั้งแกนก่อน จากนั้นคลิกทีละ 2 เส้นที่ติดกันเพื่อใส่ระยะแต่ละช่วง (แก้เฉพาะช่วงนั้น)
                </div>
              )}
              {placeMode && placeTarget && (
                <div className="absolute bottom-3 left-14 z-30 flex items-center gap-2 px-3 py-1.5 rounded-lg bg-orange-600 text-white text-xs shadow-lg">
                  <span>คลิกบนแบบเพื่อวาง <b>{placeTarget.tag}</b> ({TYPE_TH[placeTarget.memberType] || placeTarget.memberType})</span>
                  <button type="button" onClick={() => setPlaceMode(false)} className="px-2 py-0.5 rounded bg-white/20 hover:bg-white/30 font-semibold">เสร็จสิ้น</button>
                </div>
              )}
            </div>
          </div>

          {/* RIGHT PANE (~32%): Independent-scroll Inspector */}
          <div className={`w-full lg:w-[400px] xl:w-[450px] shrink-0 border-t lg:border-t-0 lg:border-l border-slate-200 bg-white overflow-y-auto p-4 space-y-4 ${inspectorOpen ? '' : 'lg:hidden'}`}>
            {step === 'table' && (members.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">เริ่มถอดปริมาณบนผังกริด (โหมดเร็ว)</h3>
                  <p className="text-xs text-slate-500 mt-1">ยังไม่มีรายการชิ้นส่วนในโครงการ — จัดผังกริดด้านซ้ายแล้วเพิ่มชิ้นส่วนด้านล่างได้เลย</p>
                </div>
                <ol className="text-xs text-slate-700 space-y-1.5 bg-slate-50 border border-slate-200 rounded-lg p-3 list-decimal list-inside">
                  <li>กด <b>ลากปรับเส้น</b> เพื่อลากเส้นประสีเหลืองหรือจุดกำเนิด X/Y ให้ตรงแบบหน้านี้</li>
                  <li>กด <b>ปรับระยะ 2 เส้น</b> แล้วคลิกเส้นกริด 2 เส้นเพื่อใส่ระยะจริง (เมตร)</li>
                  <li>เพิ่มเบอร์ชิ้นส่วนด้านล่าง แล้วกด <b>วางบนแบบ</b> เพื่อจิ้มลงจุดตัดกริด</li>
                </ol>
                {onAddMember && (
                  <form onSubmit={handleCreateMember} className="space-y-3 pt-2 border-t border-slate-200">
                    <div className="grid grid-cols-3 gap-2">
                      <label className="text-xs text-slate-600">
                        ประเภท
                        <select value={newType} onChange={e => setNewType(e.target.value as MemberType)} className="mt-1 w-full h-9 rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-900">
                          {ADD_TYPES.map(t => <option key={t} value={t}>{TYPE_TH[t]}</option>)}
                        </select>
                      </label>
                      <label className="text-xs text-slate-600">
                        เบอร์ชิ้นส่วน
                        <input value={newTag} onChange={e => setNewTag(e.target.value)} placeholder="เช่น B1, C1, F1" className="mt-1 w-full h-9 rounded-md border border-slate-300 px-2.5 text-sm text-slate-900" />
                      </label>
                      <label className="text-xs text-slate-600">
                        ชั้น
                        <input value={newLevel} onChange={e => setNewLevel(e.target.value)} placeholder="ชั้น 1" className="mt-1 w-full h-9 rounded-md border border-slate-300 px-2.5 text-sm text-slate-900" />
                      </label>
                    </div>
                    <button type="submit" className="w-full h-9 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold">
                      + เพิ่มชิ้นส่วนแรก
                    </button>
                  </form>
                )}
              </div>
            ) : (
              <SectionTable
                items={items}
                members={members}
                docId={docId}
                theme={theme}
                onUpdateMembers={onUpdateMembers}
                canApprove={!!reviewer.trim()}
                onRequestReviewer={() => reviewerRef.current?.focus()}
                hideSourceViewer
                onEvidenceChange={handleSectionEvidence}
                onActiveMemberChange={setSectionMember}
                onJumpToItem={(id) => {
                  setFilter('todo');
                  setSelectedId(id);
                  setStep('items');
                }}
              />
            ))}

            {step === 'items' && (
              <div className="space-y-4">
                {/* Clean Queue Selector */}
                <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    {([
                      ['todo', 'ต้องตรวจ'], ['spot', 'สุ่มตรวจ'], ['done', 'ตรวจแล้ว'], ['auto', 'อัตโนมัติ'], ['all', 'ทั้งหมด'],
                    ] as [QueueFilter, string][]).map(([k, label]) => (
                      <button
                        key={k}
                        onClick={() => { setFilter(k); setSelectedId(null); }}
                        className={`px-2.5 py-1 rounded-lg border transition-colors ${
                          filter === k ? 'bg-slate-900 border-slate-900 text-white font-semibold' : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {label} <span className="opacity-75">{counts[k]}</span>
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <button onClick={() => move(-1)} className="h-10 w-10 inline-flex items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700" title="ก่อนหน้า (K)">
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <select
                      aria-label="เลือกรายการตรวจ"
                      value={selected?.itemId || ''}
                      onChange={e => setSelectedId(e.target.value)}
                      className="flex-1 h-10 rounded-lg border border-slate-200 focus:border-slate-900 bg-white px-3 text-xs font-mono text-slate-900 outline-none"
                    >
                      {queue.length === 0 && <option value="">ไม่มีรายการในหมวดนี้</option>}
                      {queue.map((it, idx) => (
                        <option key={it.itemId} value={it.itemId}>
                          {idx + 1}/{queue.length} · {it.tag} ({TYPE_TH[it.memberType] || it.memberType}) · {it.gridLocation} [{it.confidencePct ?? '-'}%]
                        </option>
                      ))}
                    </select>
                    <button onClick={() => move(1)} className="h-10 w-10 inline-flex items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700" title="ถัดไป (J)">
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Clean Member Inspector */}
                <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                  {selected && member ? (
                    <>
                      <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <input
                            aria-label="แก้ไข Tag รายชิ้น"
                            value={String(draft.tag ?? member.tag)}
                            onChange={e => setDraft(d => ({ ...d, tag: e.target.value.toUpperCase() }))}
                            className="w-44 h-9 px-2.5 rounded-lg border border-slate-200 focus:border-slate-900 font-mono font-bold text-sm text-slate-900 outline-none"
                          />
                          <span className="px-2.5 py-1 rounded-md bg-slate-100 text-xs font-semibold text-slate-700">{TYPE_TH[selected.memberType] || selected.memberType}</span>
                          <span className="text-xs text-slate-500">{selected.gridLocation} · {selected.level}</span>
                        </div>
                        {onDeleteMember && selected.memberIndex !== undefined && (
                          <button
                            type="button"
                            onClick={() => onDeleteMember(selected.memberIndex!)}
                            className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-slate-200 text-slate-500 hover:border-rose-300 hover:text-rose-600 hover:bg-rose-50 text-xs transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>ลบ</span>
                          </button>
                        )}
                      </div>

                      {selected.review && (
                        <div className={`text-xs px-3.5 py-2.5 rounded-lg border flex items-center gap-2 ${selected.review.status === 'approved' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-800'}`}>
                          {selected.review.status === 'approved' ? <CheckCircle2 className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
                          <span>{selected.review.status === 'approved' ? 'อนุมัติแล้ว' : 'ไม่นับรายการนี้'}{selected.review.note ? ` — ${selected.review.note}` : ''}</span>
                          <button onClick={() => decide(null)} className="ml-auto inline-flex items-center gap-1 underline"><Undo2 className="w-3 h-3" />ยกเลิก</button>
                        </div>
                      )}

                      {selected.approvalState === 'STALE' && (
                        <div data-stale className="text-xs p-3 rounded-lg border bg-amber-50 border-amber-200 text-amber-900 space-y-1">
                          <div className="font-semibold">อนุมัติหมดอายุ — ค่าที่ใช้คำนวณเปลี่ยน ต้องอนุมัติใหม่</div>
                          <ul className="list-disc pl-4 font-mono break-all">{(selected.staleChanges || []).map((c, i) => <li key={i}>{c}</li>)}</ul>
                        </div>
                      )}

                      {((selected.flags || []).length > 0 || selected.rejectionReasons.length > 0) && (
                        <div className="rounded-lg bg-slate-50 border border-slate-200 px-3.5 py-2.5 space-y-1">
                          {selected.rejectionReasons.map((r, i) => (
                            <div key={'r' + i} className="text-xs flex gap-1.5 text-rose-700"><XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />{r}</div>
                          ))}
                          {(selected.flags || []).map((f, i) => (
                            <div key={i} className={`text-xs flex gap-1.5 ${f.severity === 'block' ? 'text-rose-700' : f.severity === 'warn' ? 'text-amber-800' : 'text-slate-500'}`}>
                              {f.severity === 'info' ? <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" /> : <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />}
                              {f.message}
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Spacious 2-column form */}
                      <div className="grid sm:grid-cols-2 gap-4">
                        {fieldsForInstance(member.memberType).map(renderInstanceField)}
                      </div>

                      {member.memberType === 'FOOTING' && (() => {
                        const cmode = ('coverMode' in draft ? draft.coverMode : member.coverMode) || '';
                        const cm = (draft.coveringCm ?? member.coveringCm ?? '') as number | '';
                        return (
                          <div className="rounded-lg border border-slate-200 px-3.5 py-2.5 text-xs space-y-2" data-cover-block>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-slate-600">ระยะหุ้ม</span>
                              <select value={cmode} onChange={e => setDraft(d => ({ ...d, coverMode: (e.target.value || undefined) as ExtractedMember['coverMode'] }))}
                                className="h-9 rounded-lg border border-slate-200 px-2.5 bg-white">
                                <option value="">อัตโนมัติ (ชิ้นนี้ → สเปก → มาตรฐาน)</option>
                                <option value="FROM_DRAWING">จากแบบ</option>
                                <option value="FROM_PROJECT_SPEC">ตามสเปกโครงการ</option>
                                <option value="MANUAL">กรอกเอง</option>
                              </select>
                              {cmode === 'MANUAL' && (
                                <input type="number" step="0.5" value={cm} placeholder="ซม."
                                  onChange={e => setDraft(d => ({ ...d, coveringCm: e.target.value === '' ? undefined : Number(e.target.value) }))}
                                  className="h-9 w-20 rounded-lg border border-slate-200 px-2.5 font-mono" />
                              )}
                            </div>
                            {selected.coverM !== undefined && (
                              <div className="text-slate-500">
                                ใช้จริง <b className="font-mono text-slate-800">{(selected.coverM * 100).toFixed(1)} ซม.</b> · {COVER_SOURCE_TH[selected.coverSource || ''] || selected.coverSource}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {member.memberType === 'FOOTING' && (
                        <FootingRebarSets
                          member={member}
                          sets={'rebarSets' in draft ? draft.rebarSets : member.rebarSets}
                          results={selected.rebarDetails?.sets}
                          flags={selected.flags || []}
                          dirty={'rebarSets' in draft && JSON.stringify(draft.rebarSets) !== JSON.stringify(member.rebarSets)}
                          reviewer={reviewer}
                          revision={revision}
                          onChange={sets => setDraft(d => ({ ...d, rebarSets: sets }))}
                        />
                      )}

                      {Object.keys(draft).length > 0 && sameTag.length > 1 && (
                        <label className="flex items-center gap-2 text-xs text-slate-700">
                          <input type="checkbox" checked={applyToSameTag} onChange={e => setApplyToSameTag(e.target.checked)} />
                          ใช้ค่าที่แก้กับ {member.tag} ทุกตำแหน่ง ({sameTag.length} ชิ้น)
                        </label>
                      )}

                      {/* Resulting Quantities Strip */}
                      <div className="grid grid-cols-3 gap-3 pt-2 border-t border-slate-100">
                        {[
                          ['คอนกรีต', selected.volumeNetM3.toFixed(3), 'ลบ.ม.'],
                          ['ไม้แบบ', selected.formworkNetM2.toFixed(2), 'ตร.ม.'],
                          ['เหล็กเสริม', (selected.rebarWeightKg || 0).toFixed(1), 'กก.'],
                        ].map(([l, v, u]) => (
                          <div key={l} className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2">
                            <div className="text-[11px] text-slate-500">{l}</div>
                            <div className="font-mono font-bold text-base text-slate-900">{v} <span className="text-[11px] font-normal text-slate-500">{u}</span></div>
                          </div>
                        ))}
                      </div>

                      <input
                        value={note}
                        onChange={e => setNote(e.target.value)}
                        placeholder="หมายเหตุผู้ตรวจ (ไม่บังคับ)"
                        className="w-full h-9 rounded-lg border border-slate-200 focus:border-slate-900 px-3 text-xs outline-none"
                      />

                      {openFields.length > 0 && (
                        <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                          ต้องแก้หรือกด "ยืนยันค่า" ในช่อง: {openFields.join(', ')} ก่อนอนุมัติ
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-2.5">
                        <button onClick={() => decide('approved')} className="h-10 inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold transition-colors">
                          <CheckCircle2 className="w-4 h-4" />
                          <span>{Object.keys(draft).length ? 'บันทึก + อนุมัติ' : 'อนุมัติ'} (A)</span>
                        </button>
                        <button onClick={() => decide('rejected')} className="h-10 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 text-slate-700 hover:border-rose-300 hover:text-rose-700 hover:bg-rose-50 text-sm font-semibold transition-colors">
                          <XCircle className="w-4 h-4" />
                          <span>ไม่นับ (X)</span>
                        </button>
                      </div>
                      {Object.keys(draft).length > 0 && (
                        <button onClick={() => decide(selected.review?.status === 'rejected' ? 'rejected' : null)} className="w-full h-9 text-xs inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">
                          <Eye className="w-3.5 h-3.5" /> บันทึกค่าแล้วดูผลก่อน (ยังไม่อนุมัติ)
                        </button>
                      )}
                    </>
                  ) : (
                    <div className="text-sm py-10 text-center text-slate-400">ไม่มีรายการในหมวดนี้</div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
