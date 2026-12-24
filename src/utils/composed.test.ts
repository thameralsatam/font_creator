import test from 'node:test';
import assert from 'node:assert/strict';
import { composedText } from './composed';

test('composedText: لا ولفظ الجلالة تُكتب من حروفها، والحرف المفرد وغيره لا', () => {
  assert.equal(composedText('U+FEFB'), 'لا');
  assert.equal(composedText('U+FEFC'), 'ـلا');
  assert.equal(composedText('U+FDF2'), 'الله');
  assert.equal(composedText('U+FE8F'), null); // باء منفصلة: حرف واحد
  assert.equal(composedText('U+0628'), null);
  assert.equal(composedText(''), null);
});
