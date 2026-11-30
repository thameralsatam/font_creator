/**
 * أدوات مقارنة الخطوط للاختبارات فقط (شبكة الأمان): تستدعي python3 مع fontTools وuharfbuzz وnumpy وscipy.
 * لا تدخل في بناء الموقع. إن غابت المكتبات تُتخطى الاختبارات بسبب مكتوب، كما في composites.test.ts.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const probe = spawnSync('python3', ['-I', '-c', 'import fontTools, uharfbuzz, numpy, scipy'], { encoding: 'utf8' });
export const SKIP_PY: string | false = !probe.error && probe.status === 0 ? false : 'python3 with fontTools, uharfbuzz, numpy and scipy is not available';

export function writeTemp(buf: ArrayBuffer, name = 'f.otf'): string {
  const file = join(mkdtempSync(join(tmpdir(), 'safety-')), name);
  writeFileSync(file, Buffer.from(buf));
  return file;
}

function py<T>(script: string, args: string[]): T {
  const r = spawnSync('python3', ['-I', '-c', script, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(r.stderr || 'python failed');
  return JSON.parse(r.stdout) as T;
}

export interface Snapshot {
  count: number;
  names: string[];
  /** رمز Unicode ← رقم المحرف (من جدولي Windows 3,1 و3,10) */
  cmap: Record<string, number>;
  adv: number[];
  /** بصمة بايتات جداول التنضيد */
  layout: Record<string, string | null>;
  head: { upm: number; ascent: number; descent: number };
  os2: { weight: number; width: number; fsSelection: number; typoAsc: number; typoDesc: number; winAsc: number; winDesc: number };
}

const SNAP = `
import json, sys, hashlib
from fontTools.ttLib import TTFont
f = TTFont(sys.argv[1]); go = f.getGlyphOrder(); ix = {n: i for i, n in enumerate(go)}
cm = {}
for t in f['cmap'].tables:
    if (t.platformID, t.platEncID) in ((3, 1), (3, 10)):
        for k, v in t.cmap.items(): cm[str(k)] = ix[v]
lay = {t: (hashlib.sha1(f.getTableData(t)).hexdigest() if t in f else None) for t in ('GSUB', 'GPOS', 'GDEF')}
o = f['OS/2']
print(json.dumps({'count': len(go), 'names': go, 'cmap': cm, 'adv': [f['hmtx'][n][0] for n in go], 'layout': lay,
  'head': {'upm': f['head'].unitsPerEm, 'ascent': f['hhea'].ascent, 'descent': f['hhea'].descent},
  'os2': {'weight': o.usWeightClass, 'width': o.usWidthClass, 'fsSelection': o.fsSelection, 'typoAsc': o.sTypoAscender, 'typoDesc': o.sTypoDescender, 'winAsc': o.usWinAscent, 'winDesc': o.usWinDescent}}))
`;
export const snapshot = (file: string) => py<Snapshot>(SNAP, [file]);

const DIST = `
import json, sys, numpy as np, uharfbuzz as hb
from fontTools.pens.recordingPen import RecordingPen
from scipy.spatial import cKDTree
T = np.linspace(0, 1, 33)
def load(p): return hb.Font(hb.Face(hb.Blob.from_file_path(p)))
def contours(font, gid):
    p = RecordingPen(); font.draw_glyph_with_pen(gid, p)
    out = []; cur = start = None
    for op, a in p.value:
        if op == 'moveTo': cur = start = np.array(a[0], float); sub = [cur]; out.append(sub)
        elif op == 'lineTo':
            n = np.array(a[0], float); sub += [cur + (n - cur) * t for t in T]; cur = n
        elif op == 'qCurveTo':
            c, e = np.array(a[0], float), np.array(a[1], float); sub += [(1-t)**2*cur + 2*(1-t)*t*c + t*t*e for t in T]; cur = e
        elif op == 'curveTo':
            c1, c2, e = [np.array(x, float) for x in a]; sub += [(1-t)**3*cur + 3*(1-t)**2*t*c1 + 3*(1-t)*t*t*c2 + t**3*e for t in T]; cur = e
        elif op == 'closePath': sub += [cur + (start - cur) * t for t in T]; cur = start
    res = [np.array(s) for s in out]
    return [s for s in res if np.ptp(s, axis=0).max() > 0.01]
def dist(A, B):
    if not A and not B: return 0.0
    if not A or not B: return 1e9
    A = np.vstack(A); B = np.vstack(B)
    return float(max(cKDTree(B).query(A)[0].max(), cKDTree(A).query(B)[0].max()))
a, b = load(sys.argv[1]), load(sys.argv[2]); spec = json.loads(sys.argv[3])
res = {}
for pair in spec['pairs']:
    ga, gb = pair
    ca = contours(a, ga)
    if spec.get('shift'):
        dx, dy = spec['shift']; ca = [c + np.array([dx, dy]) for c in ca]
    res[str(ga) + ':' + str(gb)] = dist(ca, contours(b, gb))
print(json.dumps(res))
`;
/** أقصى مسافة بين مخططي المحرفين (عينات من المنحنيات)، لكل زوج [رقم في الأول، رقم في الثاني]، مع إزاحة اختيارية للأول. */
export function outlineDistances(fileA: string, fileB: string, pairs: Array<[number, number]>, shift?: [number, number]): Record<string, number> {
  return py<Record<string, number>>(DIST, [fileA, fileB, JSON.stringify({ pairs, shift })]);
}
export const identityPairs = (n: number): Array<[number, number]> => Array.from({ length: n }, (_, i) => [i, i]);

const SHAPE = `
import json, sys, uharfbuzz as hb
font = hb.Font(hb.Face(hb.Blob.from_file_path(sys.argv[1])))
out = []
for t in json.loads(sys.argv[2]):
    buf = hb.Buffer(); buf.add_str(t); buf.guess_segment_properties(); hb.shape(font, buf, {})
    out.append([[i.codepoint, p.x_advance, p.x_offset, p.y_offset] for i, p in zip(buf.glyph_infos, buf.glyph_positions)])
print(json.dumps(out))
`;
export const shape = (file: string, texts: string[]) => py<number[][][]>(SHAPE, [file, JSON.stringify(texts)]);
