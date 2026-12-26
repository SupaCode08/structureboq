/**
 * StructBOQ - In-browser DWG reader via @mlightcad/libredwg-web (WASM).
 * Converts binary AutoCAD .dwg to ASCII DXF in-memory (with DwgDatabase fallback) and reuses parseDxf().
 */
import { Dwg_File_Type, LibreDwg, type LibreDwgEx } from '@mlightcad/libredwg-web';
import { parseDxf } from './dxfParser';

let dwgPromise: Promise<LibreDwgEx> | null = null;

function defaultWasmDir(): string {
  const base = (import.meta as any).env?.BASE_URL ?? '/';
  const rel = `${base.endsWith('/') ? base : `${base}/`}wasm/`;
  return typeof window !== 'undefined' ? new URL(rel, window.location.href).href : rel;
}

async function getLibreDwg(wasmDir?: string): Promise<LibreDwgEx> {
  if (!dwgPromise || wasmDir) {
    const p = LibreDwg.create(wasmDir ?? defaultWasmDir()).catch(err => {
      if (!wasmDir) dwgPromise = null;
      throw err;
    });
    if (!wasmDir) dwgPromise = p;
    return p;
  }
  return dwgPromise;
}

/** Synthesize minimal ASCII DXF from a converted DwgDatabase when dwg_write_dxf returns null. */
export function dbToMinimalDxf(db: any): string {
  const out: string[] = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', String(db?.header?.INSUNITS ?? 0), '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
  for (const e of db?.entities || []) {
    const layer = String(e.layer || '0');
    if (e.type === 'LINE' && e.startPoint && e.endPoint) {
      out.push('0', 'LINE', '8', layer, '10', String(e.startPoint.x), '20', String(e.startPoint.y), '11', String(e.endPoint.x), '21', String(e.endPoint.y));
    } else if ((e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && Array.isArray(e.vertices)) {
      out.push('0', 'LWPOLYLINE', '8', layer, '70', e.closed ? '1' : '0');
      for (const v of e.vertices) out.push('10', String(v.x ?? 0), '20', String(v.y ?? 0), ...(v.bulge ? ['42', String(v.bulge)] : []));
    } else if (e.type === 'CIRCLE' && e.center) {
      out.push('0', 'CIRCLE', '8', layer, '10', String(e.center.x), '20', String(e.center.y), '40', String(e.radius ?? 0));
    } else if ((e.type === 'TEXT' || e.type === 'MTEXT') && (e.text || e.contents)) {
      const pt = e.startPoint || e.insertionPoint || e.position || { x: 0, y: 0 };
      out.push('0', e.type, '8', layer, '10', String(pt.x ?? 0), '20', String(pt.y ?? 0), '40', String(e.textHeight ?? e.height ?? 0), '1', String(e.text ?? e.contents));
    } else if (e.type === 'INSERT' && e.name) {
      const pt = e.insertionPoint || { x: 0, y: 0 };
      out.push('0', 'INSERT', '8', layer, '2', String(e.name), '10', String(pt.x ?? 0), '20', String(pt.y ?? 0));
    }
  }
  out.push('0', 'ENDSEC', '0', 'EOF');
  return out.join('\n');
}

/** Parse a binary AutoCAD .dwg ArrayBuffer in the browser and extract structural members + 2D vector preview. */
export async function parseDwg(buffer: ArrayBuffer, fileName: string, wasmDir?: string) {
  if (!buffer || buffer.byteLength < 6) {
    throw new Error('ไฟล์ DWG ว่างเปล่าหรือไม่สมบูรณ์');
  }
  const header = new TextDecoder('ascii').decode(new Uint8Array(buffer, 0, 6));
  if (!header.startsWith('AC10')) {
    throw new Error('ไม่ใช่ไฟล์ AutoCAD DWG ที่ถูกต้อง (ไม่พบ header AC10xx)');
  }
  const lib = await getLibreDwg(wasmDir);
  const dxfBytes = lib.dwg_write_dxf(buffer);
  if (dxfBytes && dxfBytes.byteLength > 0) {
    const dxfText = new TextDecoder('utf-8', { fatal: false }).decode(dxfBytes);
    return parseDxf(dxfText, fileName);
  }
  // Fallback: read native DWG pointer -> convert to JS DwgDatabase -> synthesize DXF
  const ptr = lib.dwg_read_data(buffer, Dwg_File_Type.DWG);
  if (!ptr) {
    throw new Error('อ่านไฟล์ DWG ไม่สำเร็จ (เวอร์ชันไม่รองรับหรือไฟล์เสียหาย — ลอง Save As เป็น DXF หรือ DWG R2013/R2018)');
  }
  try {
    const db = lib.convert(ptr);
    return parseDxf(dbToMinimalDxf(db), fileName);
  } finally {
    lib.dwg_free(ptr);
  }
}
