import test from 'node:test';
import assert from 'node:assert/strict';
import { needsOf, readableName } from './needs';
import { createGlyph } from './fontLogic';
import { type FontProject } from '../types/font';

const g = (name: string, unicode: string) => createGlyph({ char: 'x', name, unicode, category: 'letter' });

test('الشكل المتصل يطلب المنفصل، ولام ألف تطلب اللام والألف، بأسماء مفهومة', () => {
  const seen = g('seen.init', 'U+FEB3');
  const lig = createGlyph({ char: 'لا', name: 'lam_alef', unicode: 'U+FEFB', category: 'ligature' });
  const project = { glyphs: [seen, lig] } as unknown as FontProject;
  assert.deepEqual(needsOf(project, seen).map((n) => n.name), ['seen.isol']);
  assert.deepEqual(needsOf(project, lig).map((n) => n.name), ['lam.isol', 'lam.init', 'alef.isol', 'alef.fina']);
  assert.ok(!readableName('seen.isol').includes('seen'));
});
