import React from 'react';
import { FileSpreadsheet, Printer, Sliders, Percent, Calculator, Save, MapPin } from 'lucide-react';

export type AppTab = 'import' | 'review' | 'quantities' | 'boq' | 'manual';

interface HeaderProps {
  activeTab: AppTab;
  setActiveTab: (tab: AppTab) => void;
  reviewPendingCount?: number;
  onExportExcel: () => void;
  isExporting: boolean;
  hasItems: boolean;
  projectName?: string;
  onOpenMaterialSpecs?: () => void;
  onOpenFactorF?: () => void;
  onPrintReport?: () => void;
  onSaveProject?: () => void;
  onExportPinnedPdf?: () => void;
  hasPdfDoc?: boolean;
  pricingMode?: 'gov' | 'private';
}

const STEPS: { id: AppTab; label: string }[] = [
  { id: 'import', label: 'นำเข้าแบบ' },
  { id: 'review', label: 'ตรวจทาน' },
  { id: 'quantities', label: 'ปริมาณงาน' },
  { id: 'boq', label: 'เทียบ BOQ' },
];

export const Header: React.FC<HeaderProps> = ({
  activeTab, setActiveTab, reviewPendingCount, onExportExcel, isExporting, hasItems, projectName,
  onOpenMaterialSpecs, onOpenFactorF, onPrintReport, onSaveProject, onExportPinnedPdf, hasPdfDoc = false, pricingMode = 'gov',
}) => {
  const tool = 'h-9 px-2.5 inline-flex items-center gap-1.5 rounded-md text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors disabled:opacity-40';
  const toolOn = 'bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100 hover:text-blue-800';

  return (
    <header className="sticky top-0 z-40 bg-white border-b border-slate-200">
      <div className="max-w-[1600px] mx-auto px-4 sm:px-6 flex flex-wrap items-center gap-x-6 gap-y-2 py-2.5">
        {/* Brand (BuildLedger Drafting Ledger mark) */}
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-2.5 h-6 rounded-sm bg-blue-600 shrink-0" aria-hidden="true" />
          <div className="flex items-baseline gap-2.5 min-w-0">
            <span className="font-bold text-base text-slate-900 tracking-tight">StructBOQ</span>
            {projectName && (
              <span className="text-xs text-slate-500 truncate max-w-[20ch] sm:max-w-[32ch] border-l border-slate-200 pl-2.5" title={projectName}>
                {projectName}
              </span>
            )}
          </div>
        </div>

        {/* Drafting Ledger Stepper */}
        <nav aria-label="ขั้นตอนการทำงาน" className="order-3 lg:order-none w-full lg:w-auto flex items-center gap-1 bg-slate-100 p-1 rounded-lg overflow-x-auto">
          {STEPS.map((s, i) => {
            const on = activeTab === s.id;
            return (
              <button
                key={s.id}
                onClick={() => setActiveTab(s.id)}
                className={`h-8 px-3 inline-flex items-center gap-2 rounded-md text-xs font-semibold whitespace-nowrap transition-all ${
                  on ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900 hover:bg-white'
                }`}
              >
                <span className={`text-[11px] font-mono ${on ? 'text-blue-200' : 'text-slate-400'}`}>0{i + 1}</span>
                <span>{s.label}</span>
                {s.id === 'review' && !!reviewPendingCount && (
                  <span className={`min-w-5 h-5 px-1.5 rounded-full text-[11px] font-mono font-bold inline-flex items-center justify-center ${
                    on ? 'bg-[#EA580C] text-white' : 'bg-amber-50 text-amber-700 border border-amber-200'
                  }`}>
                    {reviewPendingCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Quiet Tools + Single Primary Export CTA */}
        <div className="ml-auto flex items-center gap-1">
          <button className={`${tool} ${activeTab === 'manual' ? toolOn : ''}`} onClick={() => setActiveTab('manual')} title="คำนวณเอง">
            <Calculator className="w-4 h-4" /><span className="hidden xl:inline">คำนวณเอง</span>
          </button>
          <button className={tool} onClick={onOpenMaterialSpecs} title="สเปกวัสดุและราคา">
            <Sliders className="w-4 h-4" /><span className="hidden xl:inline">สเปก/ราคา</span>
          </button>
          <button className={tool} onClick={onOpenFactorF} title={pricingMode === 'private' ? 'โหมดราคาเอกชน (OH&P + VAT)' : 'Factor F (ปร.5)'}>
            <Percent className="w-4 h-4" /><span className="hidden xl:inline">{pricingMode === 'private' ? 'เอกชน' : 'Factor F'}</span>
          </button>
          {onSaveProject && (
            <button className={tool} onClick={onSaveProject} disabled={!hasItems} title="บันทึกไฟล์โปรเจกต์ (.structboq.json) [Ctrl+S]">
              <Save className="w-4 h-4" /><span className="hidden xl:inline">บันทึก</span>
            </button>
          )}
          {onExportPinnedPdf && (
            <button className={tool} onClick={onExportPinnedPdf} disabled={!hasItems || !hasPdfDoc} title="ส่งออก PDF พร้อมหมุดเบอร์ชิ้นส่วนบนแบบ">
              <MapPin className="w-4 h-4" /><span className="hidden xl:inline">PDF หมุด</span>
            </button>
          )}
          <button className={tool} onClick={onPrintReport} disabled={!hasItems} title="พิมพ์ ปร.4 / ปร.5">
            <Printer className="w-4 h-4" /><span className="hidden xl:inline">พิมพ์</span>
          </button>
          <button
            onClick={onExportExcel}
            disabled={!hasItems || isExporting}
            className="ml-1.5 h-9 px-3.5 inline-flex items-center gap-1.5 rounded-md text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors disabled:opacity-40"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>{isExporting ? 'กำลังส่งออก…' : 'ส่งออก Excel'}</span>
          </button>
        </div>
      </div>
    </header>
  );
};
