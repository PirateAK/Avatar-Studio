/* storage.js — persistence for Avatar Studio.
   Thin delegate: the actual IndexedDB machinery (memoized attach, upgrade
   chain, per-store helpers) lives in util.js and is pointed at the
   `avatar-studio` database with stores: projects, library, session, models.
   Keeping this file dumb guarantees exactly one connection path. */

import { idbPut, idbGet, idbAll, idbKeys, idbDelete, idbClear, db, uid } from './util.js';

export const STORES = ['projects', 'library', 'session', 'models'];

async function putModel({ id = uid('model'), name, data, thumb = '', createdAt = Date.now() }) {
  if (!(data instanceof Blob) && !(data instanceof ArrayBuffer))
    throw new TypeError('Model data must be a Blob or ArrayBuffer.');
  const size = data instanceof Blob ? data.size : data.byteLength;
  await idbPut('models', { id, name, createdAt, size, thumb, data });
  return { id, name, createdAt, size };
}

async function listModels() {
  const records = [];
  for (const id of await idbKeys('models')) {
    const model = await idbGet('models', id);
    if (!model) continue;
    const { data, ...metadata } = model;
    records.push(metadata);
  }
  return records.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export const storage = {
  init: () => db(),                       // attach (and create stores if needed)
  put: (store, rec) => idbPut(store, rec),
  get: (store, id) => idbGet(store, id),
  all: store => idbAll(store),
  delete: (store, id) => idbDelete(store, id),
  clear: store => idbClear(store),
  putModel,
  getModel: id => idbGet('models', id),
  listModels,
  deleteModel: id => idbDelete('models', id),
};
