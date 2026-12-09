import React, { useRef, useState } from 'react';
import { UploadCloud, Loader2, FileText } from 'lucide-react';
import type { ExtractionAudit } from '../engine/qsEngine';
import { SAMPLE_PROJECTS, SampleProject } from '../data/sampleProjects';
import type { DatasetInfo } from './BoqComparison';
import { PageSelector } from './PageSelector';
import { toPageSpec, type PageSelection } from '../pdf/pageSelection';
import { fileIdentity, fileKey } from '../pdf/fileIdentity';

interface UploadSectionProps {
  /** pages: original page numbers to read (absent = whole file); selection: what they were chosen on, checked against the file */
  onFileUpload: (file: File, pages?: string, selection?: PageSelection, trackGrid?: boolean) => void;
  progress?: { message: string; frac: number } | null;
  /** stops the file read in progress */
  onCancelRead?: () => void;
  onSelectSample: (sample: SampleProject) => void;
  selectedSampleId: string;
  isProcessing: boolean;
  audit?: ExtractionAudit;
  datasets: DatasetInfo[];
  onLoadDataset: (id: string) => void;
  loadingDatasetId: string | null;
  onImportProject?: (file: File) => void;
  onQuickOpenPdf?: (file: File) => void;
  /** the project kept in this browser by autosave, if any */
  backup?: { slot: string; savedAt: string; projectName: string; memberCount: number }[];
  onRestoreBackup?: (slot: string) => void;
}

/** "บ้านสำเร็จรูป 1 (ระบบประสานพิกัด) — กรมโยธาธิการและผังเมือง" -> title + source */
const splitName = (n: string) => {
  const [title, src] = n.split(' — ');
  return { title: title.replace(/\s*\(.*\)\s*$/, ''), src };
};

export const UploadSection: React.FC<UploadSectionProps> = ({
  onFileUpload, onSelectSample, selectedSampleId, isProcessing, audit, progress, onCancelRead, datasets, onLoadDataset, loadingDatasetId, onImportProject, onQuickOpenPdf, backup, onRestoreBackup,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState('');
  /** a PDF waiting for its pages to be chosen, keyed by its bytes */
  const [pending, setPending] = useState<{ file: File; key: string } | null>(null);
  const busy = isProcessing || !!loadingDatasetId;

  const take = async (file?: File) => {
    if (!file || busy) return;
    const ext = file.name.split('.').pop()?.toLowerCase();
    if (ext === 'json' && onImportProject) { setError(''); if (fileInputRef.current) fileInputRef.current.value = ''; setPending(null); onImportProject(file); return; }
    if (ext !== 'pdf' && ext !== 'dxf' && ext !== 'dwg') { setError('รองรับเฉพาะไฟล์ .pdf, .dwg, .dxf และ .structboq.json'); return; }
    setError('');
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (ext === 'dxf' || ext === 'dwg') { setPending(null); onFileUpload(file); return; }
    setPending({ file, key: fileKey(file, await fileIdentity(file)) });
  };

  const card = 'rounded-xl border border-slate-200 bg-white p-5';

  return (
    <div className="grid lg:grid-cols-[1.4fr_1fr] gap-4">
      <section className={card}>
        <h2 className="text-base font-semibold text-slate-900 mb-3">เปิดไฟล์แบบ</h2>
        {pending ? (
          <PageSelector
            key={pending.key}
            file={pending.file}
            fileHash={pending.key}
            busy={busy}
            onProcess={sel => { onFileUpload(pending.file, toPageSpec(sel), sel); setPending(null); }}
            onReadAll={() => { onFileUpload(pending.file); setPending(null); }}
            onTrackGrid={sel => { onFileUpload(pending.file, toPageSpec(sel), sel, true); setPending(null); }}
            onQuickOpen={onQuickOpenPdf ? () => { onQuickOpenPdf(pending.file); setPending(null); } : undefined}
            onCancel={() => setPending(null)}
          />
        ) : (
          <div
            onDragEnter={e => { e.preventDefault(); setDragActive(true); }}
            onDragOver={e => { e.preventDefault(); setDragActive(true); }}
            onDragLeave={e => { e.preventDefault(); setDragActive(false); }}
            onDrop={e => { e.preventDefault(); setDragActive(false); void take(e.dataTransfer.files?.[0]); }}
            onClick={() => !busy && fileInputRef.current?.click()}
            className={`rounded-lg border-2 border-dashed p-8 text-center cursor-pointer transition-colors ${dragActive ? 'border-blue-500 bg-blue-50' : 'border-slate-300 hover:border-blue-400 bg-slate-50'}`}
          >
            {busy ? <Loader2 className="w-7 h-7 mx-auto text-blue-600 animate-spin" /> : <UploadCloud className="w-7 h-7 mx-auto text-blue-600" />}
            <p className="mt-2 font-medium text-slate-800">{busy ? 'กำลังอ่านแบบ…' : 'ลากไฟล์ PDF, DWG, DXF หรือ .structboq.json มาวาง หรือคลิกเพื่อเลือก'}</p>
            <p className="text-sm text-slate-500">PDF: เลือกหน้าที่จะอ่านจากภาพตัวอย่างก่อน · DWG/DXF: แปลงในเบราว์เซอร์ ไฟล์ไม่ถูกส่งออกไปที่ใด</p>
          </div>
        )}
        <input ref={fileInputRef} type="file" accept=".pdf,.dwg,.dxf,.json" className="hidden" onChange={e => void take(e.target.files?.[0])} />
        {error && <p className="mt-2 text-sm text-rose-700">{error}</p>}
        {onRestoreBackup && !busy && backup?.map(b => (
          <div key={b.slot} className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-600">
            <span>สำเนาสำรองในเบราว์เซอร์{b.slot === 'previous' ? ' (ก่อนหน้า)' : ''}: <b className="text-slate-800">{b.projectName}</b> · {b.memberCount} ชิ้นส่วน · {new Date(b.savedAt).toLocaleString('th-TH')}</span>
            <button type="button" onClick={() => onRestoreBackup(b.slot)} className="h-8 px-3 rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50">กู้คืนจากสำเนาสำรอง</button>
          </div>
        ))}

        {progress && (
          <div className="mt-3 text-sm">
            <div className="flex justify-between text-slate-600 mb-1"><span>{progress.message}</span><span className="flex items-center gap-3"><span className="tabular-nums">{Math.round(progress.frac * 100)}%</span>{isProcessing && onCancelRead && <button type="button" data-cancel-read onClick={onCancelRead} className="px-2 py-0.5 rounded border border-slate-300 text-slate-700 hover:bg-slate-50">หยุดอ่าน</button>}</span></div>
            <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden"><div className="h-full bg-blue-600 transition-all" style={{ width: `${Math.round(progress.frac * 100)}%` }} /></div>
          </div>
        )}

        {audit?.fileName && !progress && (
          <div className="mt-4 pt-3 border-t border-slate-200 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-600">
            <span className="inline-flex items-center gap-1.5 font-medium text-slate-900"><FileText className="w-4 h-4" />{audit.fileName}</span>
            <span>{audit.fileType}</span>
            {!!audit.pageOrLayerCount && <span>{audit.pageOrLayerCount} หน้า/เลเยอร์</span>}
            <span>{audit.entitiesParsed} ชิ้นส่วน</span>
          </div>
        )}
      </section>

      <section className={card}>
        <h2 className="text-base font-semibold text-slate-900">แบบจริงพร้อม BOQ</h2>
        <p className="text-sm text-slate-500 mb-3">ใช้ลองระบบและดูความคลาดเคลื่อนเทียบ BOQ ทางการ</p>
        {datasets.length ? (
          <div className="space-y-2">
            {datasets.map(d => {
              const { title, src } = splitName(d.name);
              return (
                <button
                  key={d.id}
                  onClick={() => onLoadDataset(d.id)}
                  disabled={busy}
                  className="w-full text-left px-3 py-2.5 rounded-lg border border-slate-200 hover:border-blue-400 hover:bg-blue-50/40 disabled:opacity-50"
                >
                  <div className="font-medium text-slate-900">{loadingDatasetId === d.id ? 'กำลังโหลด…' : title}</div>
                  {src && <div className="text-sm text-slate-500">{src}</div>}
                </button>
              );
            })}
          </div>
        ) : (
          <p className="text-sm text-slate-500">ไม่มีชุดแบบในเว็บนี้</p>
        )}

        <details className="mt-4 text-sm">
          <summary className="cursor-pointer text-slate-600">ตัวอย่างสาธิต (ข้อมูลสมมติ ไม่มีไฟล์แบบ)</summary>
          <div className="mt-2 space-y-1">
            {SAMPLE_PROJECTS.map(s => (
              <button
                key={s.id}
                onClick={() => onSelectSample(s)}
                className={`w-full text-left px-3 py-1.5 rounded-md ${selectedSampleId === s.id ? 'bg-slate-100 font-medium' : 'hover:bg-slate-50'} text-slate-700`}
              >
                {s.name}
              </button>
            ))}
          </div>
        </details>
      </section>
    </div>
  );
};
