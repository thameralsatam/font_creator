import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPatch, createSync } from './projectSync';
import { type ProjectStore, type Stored } from './storage';
import { createProject } from './fontLogic';
import type { FontProject } from '../types/font';

/** مخزن في الذاكرة بنفس قاعدة رقم النسخة. */
function memory() {
  const data = new Map<string, Stored>();
  let n = 0;
  const state = { fail: false, writes: [] as string[] };
  const store: ProjectStore = {
    load: async () => ({ items: [...data.values()].map((s) => structuredClone(s)), broken: 0 }),
    get: async (id) => (data.has(id) ? structuredClone(data.get(id)!) : null),
    commit: async (changes) => {
      if (state.fail) throw new Error('quota');
      const res = { revs: {} as Record<string, string>, conflicts: [] as string[] };
      for (const c of changes) {
        const cur = data.get(c.id);
        if (c.project ? (cur?.rev ?? null) !== c.baseRev : !!cur && cur.rev !== c.baseRev) {
          res.conflicts.push(c.id);
          continue;
        }
        state.writes.push(c.id);
        if (c.project) {
          res.revs[c.id] = `r${++n}`;
          data.set(c.id, { rev: res.revs[c.id], project: structuredClone(c.project) });
        } else data.delete(c.id);
      }
      return res;
    },
  };
  return { store, data, state };
}
const names = (m: ReturnType<typeof memory>) => [...m.data.values()].map((s) => s.project.name).sort();
const rename = (p: FontProject, name: string): FontProject => ({ ...p, name });

async function twoTabs() {
  const m = memory();
  const a = createSync(m.store);
  await a.load();
  let listA = [createProject('أ', '', '')];
  await a.save(() => listA);
  const b = createSync(m.store);
  const listB = (await b.load()).projects;
  return { m, a, b, listA, listB };
}

test('لا يُكتب إلا ما تغيّر', async () => {
  const { m, a, listA } = await twoTabs();
  m.state.writes.length = 0;
  await a.save(() => listA);
  assert.deepEqual(m.state.writes, []);
  const more = [createProject('ب', '', ''), ...listA];
  await a.save(() => more);
  assert.deepEqual(m.state.writes, [more[0].id]);
});

test('تبويب قديم ينشئ مشروعاً: تعديل التبويب الآخر يبقى', async () => {
  const { m, a, b, listA, listB } = await twoTabs();
  await a.save(() => [rename(listA[0], 'أ معدّل')]);
  await b.save(() => [createProject('ب', '', ''), ...listB]);
  assert.deepEqual(names(m), ['أ معدّل', 'ب']);
});

test('المشروع نفسه في تبويبين: تبقى النسختان', async () => {
  const { m, a, b, listA, listB } = await twoTabs();
  await a.save(() => [rename(listA[0], 'من الأول')]);
  const mine = [rename(listB[0], 'من الثاني')];
  const { patch } = await b.save(() => mine);
  const after = applyPatch(mine, patch);
  assert.equal(after.length, 2);
  assert.equal(after.find((p) => p.id === listA[0].id)!.name, 'من الأول');
  assert.equal(m.data.size, 2);
  assert.ok(names(m).some((n) => n.includes('من الثاني')));
});

test('حذف مشروع عُدّل في تبويب آخر لا يحذفه', async () => {
  const { m, a, b, listA } = await twoTabs();
  await a.save(() => [rename(listA[0], 'معدّل')]);
  const { patch } = await b.save(() => []);
  assert.deepEqual(names(m), ['معدّل']);
  assert.equal(applyPatch([], patch).length, 1);
});

test('فشل الكتابة يبقي الفرق معلَّقاً ثم يُحفظ عند المحاولة التالية', async () => {
  const { m, a, listA } = await twoTabs();
  const list = [rename(listA[0], 'جديد')];
  m.state.fail = true;
  await assert.rejects(a.save(() => list));
  assert.equal(a.dirty(list), true);
  m.state.fail = false;
  await a.save(() => list);
  assert.equal(a.dirty(list), false);
  assert.deepEqual(names(m), ['جديد']);
});

test('pull يأخذ الجديد لما لا تعديل عليه، ويترك ما فيه تعديل غير محفوظ', async () => {
  const { a, b, listA, listB } = await twoTabs();
  const id = listA[0].id;
  await a.save(() => [rename(listA[0], 'أحدث')]);
  const dirty = [rename(listB[0], 'قيد التعديل')];
  assert.deepEqual((await b.pull([id], () => dirty)).put, []);
  assert.equal((await b.pull([id], () => listB)).put[0].name, 'أحدث');
});
