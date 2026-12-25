import test from 'node:test';
import assert from 'node:assert/strict';
import { fontFileName } from './fontBuild';
import { type FontProject } from '../types/font';

const p = (name: string) => ({ name, version: '1', designer: '', description: '', glyphs: [] }) as unknown as FontProject;

test('اسم ملف التصدير يحمل اسم المشروع العربي، واللاتيني كما كان', () => {
  assert.equal(fontFileName(p('قمرة تجربة')), 'قمرة-تجربة-Regular.otf');
  assert.equal(fontFileName(p('My Font')), 'MyFont-Regular.otf');
  assert.equal(fontFileName(p('خط/جديد')), 'خطجديد-Regular.otf');
});
