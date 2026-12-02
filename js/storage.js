/* storage.js — persistence for Avatar Studio.
   Thin delegate: the actual IndexedDB machinery (memoized attach, upgrade
   chain, per-store helpers) lives in util.js and is pointed at the
   `avatar-studio` database with stores: projects, library, session.
   Keeping this file dumb guarantees exactly one connection path. */

import { idbPut, idbGet, idbAll, idbDelete, idbClear, db } from './util.js';

export const STORES = ['projects', 'library', 'session'];

export const storage = {
  init: () => db(),                       // attach (and create stores if needed)
  put: (store, rec) => idbPut(store, rec),
  get: (store, id) => idbGet(store, id),
  all: store => idbAll(store),
  delete: (store, id) => idbDelete(store, id),
  clear: store => idbClear(store),
};
