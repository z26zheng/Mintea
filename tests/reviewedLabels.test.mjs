import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { updateTag, deleteTag, updateCategoryGroup } from './support/reviewedLabels.mjs';

const tag = { id: 'test-tag', name: 'Sample & notes + café', color: '#74808E' };
const group = { id: 'test-group', name: 'Sample: group, one', type: 'expense' };
const rename = 'Revised example';
const cases = [
  ['rename a tag', 'update_reviewed_tag', c => updateTag(c, tag, { name: rename }),
    { p_tag_id: tag.id, p_expected_name: tag.name, p_expected_color: tag.color, p_name: rename, p_color: tag.color }],
  ['recolor a tag', 'update_reviewed_tag', c => updateTag(c, tag, { color: '#112233' }),
    { p_tag_id: tag.id, p_expected_name: tag.name, p_expected_color: tag.color, p_name: tag.name, p_color: '#112233' }],
  ['delete a tag', 'delete_reviewed_tag', c => deleteTag(c, tag),
    { p_tag_id: tag.id, p_expected_name: tag.name, p_expected_color: tag.color }],
  ['rename a group', 'update_reviewed_category_group', c => updateCategoryGroup(c, group.id, { name: rename }, group),
    { p_group_id: group.id, p_expected_name: group.name, p_expected_type: group.type, p_name: rename, p_type: group.type }],
  ['reclassify a group', 'update_reviewed_category_group', c => updateCategoryGroup(c, group.id, { type: 'income' }, group),
    { p_group_id: group.id, p_expected_name: group.name, p_expected_type: group.type, p_name: group.name, p_type: 'income' }],
];

function capture(reply) {
  const requests = [];
  const client = createClient('https://fixture.example.test', 'fixture', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch(url, init) {
      const request = new URL(String(url));
      requests.push({ path: request.pathname, query: request.search.length > 0,
        method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null });
      return Promise.resolve(reply());
    } },
  });
  return { client, requests };
}

test('an incomplete review makes no request', async () => {
  const { client, requests } = capture(() => Response.json(true));
  for (const invalid of [undefined, { ...tag, name: null }, { ...tag, color: undefined }]) {
    await assert.rejects(updateTag(client, invalid, { name: rename }), /tag changed/);
    await assert.rejects(deleteTag(client, invalid), /tag changed/);
  }
  for (const invalid of [undefined, { ...group, type: undefined }, { ...group, name: null }]) {
    await assert.rejects(updateCategoryGroup(client, group.id, { name: rename }, invalid), /group changed/);
  }
  assert.equal(requests.length, 0);
});

for (const [name, routine, apply, expected] of cases) {
  test(name + ' keeps the previous and replacement labels out of the URL', async () => {
    const saved = routine === 'update_reviewed_tag' ?
      { ...tag, name: expected.p_name, color: expected.p_color } :
      { ...group, name: expected.p_name, type: expected.p_type };
    const { client, requests } = capture(() => Response.json(routine === 'delete_reviewed_tag' ? true : [saved]));
    const result = await apply(client);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].query, false);
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].path, '/rest/v1/rpc/' + routine);
    assert.deepEqual(requests[0].body, expected);
    assert.deepEqual(result, routine === 'delete_reviewed_tag' ? undefined : saved);
  });
  test(name + ' rejects a stale or inaccessible row', async () => {
    const { client, requests } = capture(() => Response.json(routine === 'delete_reviewed_tag' ? false : []));
    await assert.rejects(apply(client), /changed\. Refresh/);
    assert.equal(requests.length, 1);
  });
  test(name + ' requires a response for the reviewed record', async () => {
    const { client, requests } = capture(() =>
      Response.json(routine === 'delete_reviewed_tag' ? 'false' : [{ id: 'other' }]));
    await assert.rejects(apply(client), /changed\. Refresh/);
    assert.equal(requests.length, 1);
  });
  test(name + ' never retries on a missing RPC using a label in the URL', async () => {
    const { client, requests } = capture(() => Response.json({ message: 'RPC unavailable', code: 'PGRST202' }, { status: 404 }));
    await assert.rejects(apply(client), /RPC unavailable/);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].query, false);
  });
}
