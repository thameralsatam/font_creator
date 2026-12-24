import { useEffect, useRef, useState } from 'react';
import { type FontProject } from '../types/font';
import { buildFontBuffer } from '../utils/fontBuild';

let counter = 0;

/** يبني الخط في الخلفية ويحمّله في المتصفح، ليُعرض النص كما سيظهر فعلاً بميزات الخط. */
export function useLiveFont(project: FontProject, enabled: boolean): string | null {
  const [family, setFamily] = useState<string | null>(null);
  const face = useRef<FontFace | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let stale = false;
    const id = window.setTimeout(async () => {
      try {
        const name = `FSLive${++counter}`;
        const next = new FontFace(name, await buildFontBuffer(project));
        await next.load();
        if (stale) return;
        document.fonts.add(next);
        if (face.current) document.fonts.delete(face.current);
        face.current = next;
        setFamily(name);
      } catch {
        /* تبقى المعاينة العادية */
      }
    }, 300);
    return () => {
      stale = true;
      window.clearTimeout(id);
    };
  }, [project, enabled]);

  useEffect(
    () => () => {
      if (face.current) document.fonts.delete(face.current);
    },
    []
  );

  return enabled ? family : null;
}
