import React from 'react';
import { CalculatedQuantity, MemberType } from '../engine/qsEngine';
import { Language } from '../utils/translations';

interface MemberDiagramProps {
  item: CalculatedQuantity;
  lang?: Language;
  theme?: 'light' | 'dark';
}

const HEADER_LABEL: Record<MemberType, [string, string]> = {
  FOOTING: ['ฐานราก ค.ส.ล.', 'RC Footing'],
  COLUMN: ['เสา ค.ส.ล.', 'RC Column'],
  BEAM: ['คาน ค.ส.ล.', 'RC Beam'],
  SLAB: ['พื้น ค.ส.ล.', 'RC Slab'],
  STAIR: ['บันได ค.ส.ล.', 'RC Stair'],
  WALL: ['ผนัง ค.ส.ล.', 'RC Wall'],
  DOOR: ['ประตู', 'Door'],
  WINDOW: ['หน้าต่าง', 'Window'],
  FINISH: ['ผิวตกแต่ง', 'Finish'],
};

export const MemberDiagram: React.FC<MemberDiagramProps> = ({ item, lang = 'th', theme = 'light' }) => {
  const isLight = theme === 'light';
  const type = item.memberType;
  const isFooting = type === 'FOOTING';
  const isColumn = type === 'COLUMN';
  const isSlab = type === 'SLAB';
  const isBeam = type === 'BEAM';

  const widthM = Math.max(0.05, item.widthM);
  const depthM = Math.max(0.05, item.depthM);
  const lengthGrossM = Math.max(0.05, item.lengthGrossM);
  const lengthNetM = Math.max(0.05, item.lengthNetM);
  const deductionM = item.deductionM;
  const coverCm = item.coverM ? (item.coverM * 100).toFixed(1) : isFooting ? '7.5' : isSlab ? '2.5' : '3.5';

  // Aspect ratio for Panel 1 box (Plan B×L for footing/slab, Cross-section b×d for beam/column)
  const dimX = widthM;
  const dimY = isFooting || isSlab ? lengthGrossM : depthM;
  const aspect = dimY / dimX;
  let boxW = 92;
  let boxH = 92 * aspect;
  if (boxH > 128) { boxH = 128; boxW = boxH / aspect; }
  if (boxW > 128) { boxW = 128; boxH = boxW * aspect; }
  boxW = Math.max(44, boxW);
  boxH = Math.max(44, boxH);
  const secX = (180 - boxW) / 2;
  const secY = (180 - boxH) / 2;
  const cover = 8;

  const titlePair = HEADER_LABEL[type] || ['โครงสร้าง ค.ส.ล.', 'RC Member'];
  const cardCls = isLight ? 'bg-white border-slate-200' : 'bg-slate-900/60 border-slate-800/80';
  const dimStroke = isLight ? '#475569' : '#cbd5e1';
  const dimText = isLight ? '#334155' : '#cbd5e1';

  const formworkLabel = isFooting
    ? `ไม้แบบข้างฐานราก 4 ด้าน = ${item.formworkNetM2.toFixed(2)} ตร.ม.`
    : isColumn
    ? `ไม้แบบรอบเสา 4 ด้าน = ${item.formworkNetM2.toFixed(2)} ตร.ม.`
    : isSlab
    ? `ไม้แบบท้องพื้น = ${item.formworkNetM2.toFixed(2)} ตร.ม.`
    : isBeam
    ? `ไม้แบบ 2 ข้าง + ท้องคาน = ${item.formworkNetM2.toFixed(2)} ตร.ม.`
    : `พื้นที่ไม้แบบ = ${item.formworkNetM2.toFixed(2)} ตร.ม.`;

  return (
    <div className={`rounded-xl p-3.5 border ${isLight ? 'bg-slate-50 border-slate-200' : 'bg-slate-950 border-slate-800'}`}>
      <div className={`flex items-center justify-between mb-3 border-b pb-2 ${isLight ? 'border-slate-200' : 'border-slate-800/80'}`}>
        <span className={`text-xs font-bold ${isLight ? 'text-slate-800' : 'text-slate-300'}`}>
          {lang === 'th' ? 'แบบจำลองหน้าตัดและรูปด้าน' : 'Section & Elevation Schematic'}
        </span>
        <span className="text-[11px] font-mono font-bold text-blue-700">
          {lang === 'th' ? titlePair[0] : titlePair[1]}
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {/* 1. Plan (Footing/Slab) or Cross-Section (Beam/Column) */}
        <div className={`flex flex-col items-center p-3 rounded-xl border ${cardCls}`}>
          <span className={`text-[11px] font-bold mb-1 ${isLight ? 'text-slate-600' : 'text-slate-400'}`}>
            {isFooting
              ? '1. รูปแปลนฐานราก (Plan B × L)'
              : isSlab
              ? '1. รูปแปลนพื้น (Plan W × L)'
              : '1. รูปตัดขวาง (Cross-Section b × d)'}
          </span>
          <svg viewBox="0 0 180 180" className="w-36 h-36">
            <defs>
              <pattern id="diagGrid" width="10" height="10" patternUnits="userSpaceOnUse">
                <path d="M 10 0 L 0 0 0 10" fill="none" stroke={isLight ? '#e2e8f0' : '#1e293b'} strokeWidth="0.5" />
              </pattern>
            </defs>
            <rect width="180" height="180" fill="url(#diagGrid)" rx="6" />

            <rect
              x={secX} y={secY} width={boxW} height={boxH}
              fill={isLight ? '#E2E8F0' : '#334155'}
              stroke={isLight ? '#64748B' : '#94a3b8'}
              strokeWidth="1.5" rx="2"
            />

            {isFooting || isSlab ? (
              <>
                {/* 2-way bottom rebar mesh */}
                {[0.2, 0.4, 0.6, 0.8].map(f => (
                  <g key={f}>
                    <line x1={secX + cover} y1={secY + boxH * f} x2={secX + boxW - cover} y2={secY + boxH * f} stroke="#0E7A55" strokeWidth="1" strokeDasharray="3,1.5" />
                    <line x1={secX + boxW * f} y1={secY + cover} x2={secX + boxW * f} y2={secY + boxH - cover} stroke="#1E40AF" strokeWidth="1" strokeDasharray="3,1.5" />
                  </g>
                ))}
                {/* Center column stub on footing */}
                {isFooting && (
                  <rect
                    x={90 - Math.min(18, boxW * 0.22) / 2}
                    y={90 - Math.min(18, boxH * 0.22) / 2}
                    width={Math.min(18, boxW * 0.22)}
                    height={Math.min(18, boxH * 0.22)}
                    fill="#16233B" rx="1"
                  />
                )}
              </>
            ) : (
              <>
                <rect x={secX + cover} y={secY + cover} width={Math.max(10, boxW - cover * 2)} height={Math.max(10, boxH - cover * 2)} fill="none" stroke="#f59e0b" strokeWidth="1.5" strokeDasharray="2,1" rx="3" />
                <circle cx={secX + cover + 4} cy={secY + cover + 4} r="3.5" fill="#38bdf8" stroke="#0284c7" strokeWidth="0.8" />
                <circle cx={secX + boxW - cover - 4} cy={secY + cover + 4} r="3.5" fill="#38bdf8" stroke="#0284c7" strokeWidth="0.8" />
                <circle cx={secX + cover + 4} cy={secY + boxH - cover - 4} r="3.5" fill="#10b981" stroke="#059669" strokeWidth="0.8" />
                <circle cx={secX + boxW - cover - 4} cy={secY + boxH - cover - 4} r="3.5" fill="#10b981" stroke="#059669" strokeWidth="0.8" />
              </>
            )}

            {/* Bottom dimension */}
            <line x1={secX} y1={secY + boxH + 11} x2={secX + boxW} y2={secY + boxH + 11} stroke={dimStroke} strokeWidth="1" />
            <text x="90" y={secY + boxH + 23} textAnchor="middle" fill={dimText} fontSize="9" fontFamily="monospace" fontWeight="bold">
              {isFooting ? `B = ${widthM.toFixed(2)} m` : `b = ${widthM.toFixed(2)} m`}
            </text>

            {/* Left dimension */}
            <line x1={secX - 9} y1={secY} x2={secX - 9} y2={secY + boxH} stroke={dimStroke} strokeWidth="1" />
            <text x={secX - 14} y={secY + boxH / 2 + 3} textAnchor="end" fill={dimText} fontSize="9" fontFamily="monospace" fontWeight="bold">
              {isFooting || isSlab ? `L=${dimY.toFixed(2)}` : `d=${dimY.toFixed(2)}`}
            </text>
          </svg>

          <div className="mt-1.5 text-[10px] space-y-0.5 text-center">
            <span className="text-amber-700 font-semibold block">ระยะหุ้มคอนกรีต {coverCm} ซม.</span>
            {isFooting || isSlab ? (
              <div className="flex justify-center gap-2 text-[9px] font-semibold">
                <span className="text-emerald-700">━ ตะแกรง X</span>
                <span className="text-blue-700">┃ ตะแกรง Y</span>
                {isFooting && <span className="text-slate-800">■ ตอม่อ</span>}
              </div>
            ) : (
              <div className="flex justify-center gap-2 text-[9px] font-semibold">
                <span className="text-sky-600">● เหล็กบน</span>
                <span className="text-emerald-600">● เหล็กล่าง</span>
                <span className="text-amber-600">■ ปลอก</span>
              </div>
            )}
          </div>
        </div>

        {/* 2. Member-Specific Elevation / Section */}
        <div className={`flex flex-col items-center p-3 rounded-xl border ${cardCls}`}>
          <span className={`text-[11px] font-bold mb-1 ${isLight ? 'text-slate-600' : 'text-slate-400'}`}>
            {isFooting
              ? '2. รูปตัดด้านข้างฐานราก (Section)'
              : isColumn
              ? '2. รูปด้านความสูงเสา (Elevation H)'
              : isSlab
              ? '2. รูปตัดความหนาพื้น (Thickness t)'
              : '2. รูปด้านคานและการหักเสารองรับ'}
          </span>

          {isFooting ? (
            <svg viewBox="0 0 240 150" className="w-48 h-36">
              {/* Column stub */}
              <rect x="104" y="18" width="32" height="44" fill="#CBD5E1" stroke="#475569" strokeWidth="1.2" />
              <text x="120" y="13" textAnchor="middle" fill={dimText} fontSize="8" fontWeight="bold">เสาตอม่อ</text>
              {/* Footing concrete pad */}
              <rect x="44" y="62" width="152" height="36" fill="#E0F2FE" stroke="#1E40AF" strokeWidth="1.5" rx="1" />
              {/* Bottom rebar mat with upturned hooks */}
              <path d="M 52 70 L 52 90 L 188 90 L 188 70" fill="none" stroke="#0E7A55" strokeWidth="2" />
              {/* Lean concrete (5 cm) */}
              <rect x="38" y="98" width="164" height="10" fill="#E2E8F0" stroke="#94A3B8" strokeWidth="1" />
              <text x="120" y="106" textAnchor="middle" fill="#475569" fontSize="7">คอนกรีตหยาบ 5 ซม.</text>
              {/* Compacted sand (10 cm) */}
              <rect x="38" y="108" width="164" height="12" fill="#FEF3C7" stroke="#D97706" strokeWidth="0.8" />
              <text x="120" y="117" textAnchor="middle" fill="#92400E" fontSize="7">ทรายหยาบบดอัด 10 ซม.</text>
              {/* Thickness dimension h */}
              <line x1="204" y1="62" x2="204" y2="98" stroke="#1E40AF" strokeWidth="1.2" />
              <text x="208" y="83" fill="#1E40AF" fontSize="8" fontFamily="monospace" fontWeight="bold">h={depthM.toFixed(2)}</text>
              {/* Width B */}
              <line x1="44" y1="132" x2="196" y2="132" stroke={dimStroke} strokeWidth="1" />
              <text x="120" y="143" textAnchor="middle" fill={dimText} fontSize="8" fontFamily="monospace" fontWeight="bold">
                ฐาน {widthM.toFixed(2)} × {lengthGrossM.toFixed(2)} × หนา {depthM.toFixed(2)} ม.
              </text>
            </svg>
          ) : isColumn ? (
            <svg viewBox="0 0 240 150" className="w-48 h-36">
              {/* Upper beam */}
              <rect x="30" y="16" width="180" height="20" fill="#F1F5F9" stroke="#94A3B8" strokeWidth="1" />
              {/* Vertical Column shaft */}
              <rect x="98" y="36" width="44" height="84" fill="#E0F2FE" stroke="#1E40AF" strokeWidth="1.5" />
              {/* Longitudinal bars */}
              <line x1="106" y1="22" x2="106" y2="124" stroke="#0E7A55" strokeWidth="1.5" />
              <line x1="134" y1="22" x2="134" y2="124" stroke="#0E7A55" strokeWidth="1.5" />
              {/* Stirrup ties */}
              {[46, 60, 74, 88, 102, 114].map(y => (
                <line key={y} x1="104" y1={y} x2="136" y2={y} stroke="#f59e0b" strokeWidth="1" />
              ))}
              {/* Floor slab */}
              <rect x="30" y="120" width="180" height="14" fill="#E2E8F0" stroke="#64748B" strokeWidth="1" />
              {/* Height dimension */}
              <line x1="158" y1="36" x2="158" y2="120" stroke="#0E7A55" strokeWidth="1.2" />
              <text x="164" y="81" fill="#0E7A55" fontSize="8.5" fontFamily="monospace" fontWeight="bold">H={lengthNetM.toFixed(2)}ม.</text>
            </svg>
          ) : isSlab ? (
            <svg viewBox="0 0 240 150" className="w-48 h-36">
              <rect x="24" y="54" width="192" height="28" fill="#E0F2FE" stroke="#1E40AF" strokeWidth="1.5" />
              <line x1="30" y1="74" x2="210" y2="74" stroke="#0E7A55" strokeWidth="1.8" />
              <line x1="222" y1="54" x2="222" y2="82" stroke="#1E40AF" strokeWidth="1.2" />
              <text x="120" y="106" textAnchor="middle" fill={dimText} fontSize="8.5" fontFamily="monospace" fontWeight="bold">
                หนา t = {depthM.toFixed(2)} ม. · พื้นที่ {(widthM * lengthGrossM).toFixed(2)} ตร.ม.
              </text>
            </svg>
          ) : (
            <svg viewBox="0 0 240 150" className="w-48 h-36">
              <rect x="20" y="26" width="28" height="86" fill={isLight ? '#F1F5F9' : '#1e293b'} stroke="#94A3B8" strokeWidth="1" rx="2" />
              <text x="34" y="122" textAnchor="middle" fill="#475569" fontSize="8" fontWeight="bold">เสาซ้าย</text>
              <rect x="192" y="26" width="28" height="86" fill={isLight ? '#F1F5F9' : '#1e293b'} stroke="#94A3B8" strokeWidth="1" rx="2" />
              <text x="206" y="122" textAnchor="middle" fill="#475569" fontSize="8" fontWeight="bold">เสาขวา</text>
              <rect x="48" y="42" width="144" height="34" fill="#E0F2FE" stroke="#0284C7" strokeWidth="1.5" rx="2" />
              {deductionM > 0 ? (
                <>
                  <rect x="34" y="42" width="14" height="34" fill="#f59e0b" fillOpacity="0.3" stroke="#f59e0b" strokeWidth="1" strokeDasharray="2,2" />
                  <rect x="192" y="42" width="14" height="34" fill="#f59e0b" fillOpacity="0.3" stroke="#f59e0b" strokeWidth="1" strokeDasharray="2,2" />
                  <text x="120" y="36" textAnchor="middle" fill="#d97706" fontSize="8" fontFamily="monospace" fontWeight="bold">
                    หักรอยต่อเสา -{deductionM.toFixed(3)} ม.
                  </text>
                </>
              ) : (
                <text x="120" y="36" textAnchor="middle" fill="#059669" fontSize="8" fontFamily="monospace" fontWeight="bold">
                  ระยะเคลียร์สุทธิ (Clear Span)
                </text>
              )}
              <line x1="34" y1="90" x2="206" y2="90" stroke="#64748B" strokeWidth="1" />
              <text x="120" y="100" textAnchor="middle" fill="#475569" fontSize="8" fontFamily="monospace" fontWeight="bold">
                ระยะรวม c-c = {lengthGrossM.toFixed(3)} ม.
              </text>
              <line x1="48" y1="110" x2="192" y2="110" stroke="#10b981" strokeWidth="1.2" />
              <text x="120" y="121" textAnchor="middle" fill="#059669" fontSize="8" fontFamily="monospace" fontWeight="bold">
                ระยะสุทธิ L_net = {lengthNetM.toFixed(3)} ม.
              </text>
            </svg>
          )}

          <div className="mt-1.5 text-[10px] space-y-0.5 text-center">
            <span className="text-emerald-700 font-bold block">
              ปริมาตรคอนกรีตสุทธิ = {item.volumeNetM3.toFixed(4)} ลบ.ม.
            </span>
            <span className="block text-[9px] text-slate-500">{formworkLabel}</span>
          </div>
        </div>
      </div>
    </div>
  );
};
