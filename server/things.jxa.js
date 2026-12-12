// JXA bridge to Things 3. Runs via: osascript -l JavaScript things.jxa.js '<json>'
// Talks to Things only through its AppleScript dictionary: no database files, no Full Disk Access.
// Built-in lists are addressed by ID, so it works when Things runs in any language.

const LISTS = {
  inbox: 'TMInboxListSource',
  today: 'TMTodayListSource',
  anytime: 'TMNextListSource',
  upcoming: 'TMCalendarListSource',
  someday: 'TMSomedayListSource',
  logbook: 'TMLogbookListSource',
  trash: 'TMTrashListSource',
};

function ymd(d) {
  if (!d || !(d instanceof Date) || isNaN(d)) return null;
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) throw new Error('Date must be YYYY-MM-DD, got: ' + s);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function safe(fn, fallback) {
  try { const v = fn(); return v === undefined ? fallback : v; } catch (e) { return fallback; }
}

function splitTags(t) {
  return t ? String(t).split(',').map((s) => s.trim()).filter(Boolean) : [];
}

function clip(s, n) {
  const a = Array.from(String(s));
  return a.length > n ? a.slice(0, n).join('') + '…' : String(s);
}

function exists(spec) { return safe(() => spec.exists(), false); }

function trashList(T) { return T.lists.byId(LISTS.trash); }
function inTrash(T, id) { return exists(trashList(T).toDos.byId(id)); }
function trashIds(T) { return new Set(safe(() => trashList(T).toDos.id(), [])); }

function info(T, item, full) {
  const o = {
    id: item.id(),
    name: item.name(),
    status: safe(() => item.status(), null),
    due: ymd(safe(() => item.dueDate(), null)),
    scheduled: ymd(safe(() => item.activationDate(), null)),
    tags: splitTags(safe(() => item.tagNames(), '')),
    project: safe(() => { const p = item.project(); return p ? p.name() : null; }, null),
    area: safe(() => { const a = item.area(); return a ? a.name() : null; }, null),
  };
  const notes = safe(() => item.notes(), '');
  if (full) {
    o.notes = notes;
    o.completed = ymd(safe(() => item.completionDate(), null));
    o.created = ymd(safe(() => item.creationDate(), null));
    o.in_trash = inTrash(T, o.id);
  } else if (notes) {
    o.notes = clip(notes, 200);
  }
  return o;
}

// Bulk getters: one Apple Event per property for the whole collection, then per-item
// events only for project/area of the items actually returned.
function collect(coll, limit, offset, keep) {
  const ids = safe(() => coll.id(), []);
  const n = ids.length;
  const names = safe(() => coll.name(), []);
  const st = safe(() => coll.status(), []);
  const due = safe(() => coll.dueDate(), []);
  const act = safe(() => coll.activationDate(), []);
  const tg = safe(() => coll.tagNames(), []);
  const nt = safe(() => coll.notes(), []);
  const out = [];
  let matched = 0;
  for (let i = 0; i < n && out.length < limit; i++) {
    if (keep && !keep(i, ids[i], st[i])) continue;
    if (matched++ < (offset || 0)) continue;
    const o = {
      id: ids[i], name: names[i], status: st[i] || null,
      due: ymd(due[i]), scheduled: ymd(act[i]), tags: splitTags(tg[i]),
    };
    const it = coll.byId(ids[i]);
    o.project = safe(() => { const p = it.project(); return p ? p.name() : null; }, null);
    o.area = safe(() => { const x = it.area(); return x ? x.name() : null; }, null);
    if (nt[i]) o.notes = clip(nt[i], 200);
    out.push(o);
  }
  return { total: n, returned: out.length, items: out };
}

function findItem(T, id) {
  if (!id) throw new Error('id is required');
  const cands = [T.toDos.byId(id), T.projects.byId(id), trashList(T).toDos.byId(id)];
  for (const c of cands) if (exists(c)) return c;
  throw new Error('No to-do or project with id ' + id);
}

function byNameOrThrow(coll, name, kind) {
  if (!name) throw new Error(kind + ' name is required');
  const x = coll.byName(name);
  if (!exists(x)) throw new Error('No ' + kind + ' named "' + name + '"');
  return x;
}

function listRef(T, key) {
  const id = LISTS[String(key || '').toLowerCase()];
  if (!id) throw new Error('Unknown list: ' + key + '. Use one of ' + Object.keys(LISTS).join(', '));
  return T.lists.byId(id);
}

function applyWhen(T, item, when) {
  if (!when) return;
  const w = String(when).toLowerCase();
  if (w === 'today' || w === 'anytime' || w === 'someday' || w === 'inbox') {
    throw new Error('internal: list moves are handled outside JXA');
  } else {
    T.schedule(item, { for: parseDate(when) });
  }
}

const OPS = {
  check(T) {
    const have = safe(() => T.lists.id(), []);
    return {
      ok: true,
      things_version: safe(() => T.version(), null),
      missing_list_ids: Object.values(LISTS).filter((x) => have.indexOf(x) < 0),
    };
  },

  list_todos(T, a) {
    const coll = listRef(T, a.list).toDos;
    return collect(coll, a.limit || 50, a.offset || 0);
  },

  search_todos(T, a) {
    const q = String(a.query || '').toLowerCase();
    if (!q) throw new Error('query is required');
    const includeDone = !!a.include_completed;
    const coll = T.toDos;
    const names = safe(() => coll.name(), []);
    const notes = safe(() => coll.notes(), []);
    const trash = trashIds(T);
    return collect(coll, a.limit || 50, 0, (i, id, st) =>
      !trash.has(id) &&
      (includeDone || st === 'open') &&
      ((names[i] || '').toLowerCase().includes(q) || (notes[i] || '').toLowerCase().includes(q)));
  },

  get_item(T, a) { return info(T, findItem(T, a.id), true); },

  list_projects(T, a) {
    const trash = trashIds(T);
    return collect(T.projects, a.limit || 200, 0, (i, id, st) =>
      !trash.has(id) && (a.include_completed || (st || 'open') === 'open'));
  },

  list_project_todos(T, a) {
    if (!a.id && !a.name) throw new Error('id or name is required');
    const p = a.id ? T.projects.byId(a.id) : byNameOrThrow(T.projects, a.name, 'project');
    if (!exists(p)) throw new Error('No project with id ' + a.id);
    return collect(p.toDos, a.limit || 100, 0);
  },

  list_areas(T) {
    const coll = T.areas;
    const ids = safe(() => coll.id(), []), names = safe(() => coll.name(), []);
    return { items: ids.map((id, i) => ({ id, name: names[i] })) };
  },

  list_tags(T) { return { items: safe(() => T.tags.name(), []) }; },

  add_todo(T, a) {
    if (!a.title) throw new Error('title is required');
    const props = { name: a.title };
    if (a.notes) props.notes = a.notes;
    if (a.tags && a.tags.length) props.tagNames = a.tags.join(', ');
    const target = a.project ? byNameOrThrow(T.projects, a.project, 'project')
      : a.area ? byNameOrThrow(T.areas, a.area, 'area')
      : T.lists.byId(LISTS.inbox);
    const td = T.ToDo(props);
    target.toDos.push(td);
    if (a.deadline) td.dueDate = parseDate(a.deadline);
    applyWhen(T, td, a.when);
    return info(T, td, true);
  },

  add_project(T, a) {
    if (!a.title) throw new Error('title is required');
    const area = a.area ? byNameOrThrow(T.areas, a.area, 'area') : null;
    const props = { name: a.title };
    if (a.notes) props.notes = a.notes;
    const pj = T.Project(props);
    T.projects.push(pj);
    if (area) pj.area = area;
    if (a.deadline) pj.dueDate = parseDate(a.deadline);
    applyWhen(T, pj, a.when);
    return info(T, pj, true);
  },

  update_item(T, a) {
    const item = findItem(T, a.id);
    if (inTrash(T, a.id)) throw new Error('Item is in the Trash. Restore it first.');
    if (a.title != null) item.name = a.title;
    if (a.notes != null) item.notes = a.notes;
    if (a.tags != null) item.tagNames = a.tags.join(', ');
    if (a.deadline) item.dueDate = parseDate(a.deadline);
    if (a.project) item.project = byNameOrThrow(T.projects, a.project, 'project');
    else if (a.area) item.area = byNameOrThrow(T.areas, a.area, 'area');
    applyWhen(T, item, a.when);
    if (a.status) item.status = a.status;
    return info(T, item, true);
  },

  set_status(T, a) {
    const ids = [].concat(a.ids || []);
    if (!ids.length) throw new Error('ids is required');
    return { items: ids.map((id) => { const it = findItem(T, id); it.status = a.status; return info(T, it, false); }) };
  },

  delete_items(T, a) {
    const ids = [].concat(a.ids || []);
    if (!ids.length) throw new Error('ids is required');
    const done = [];
    for (const id of ids) {
      const it = findItem(T, id);
      // Never delete from inside the Trash: that could be permanent.
      if (inTrash(T, id)) { done.push({ id, skipped: 'already in Trash' }); continue; }
      const name = it.name();
      T.delete(it);
      done.push({ id, name, moved_to_trash: inTrash(T, id) });
    }
    return { items: done };
  },

};

function run(argv) {
  const req = JSON.parse(argv[0]);
  const T = Application('com.culturedcode.ThingsMac');
  const fn = OPS[req.op];
  if (!fn) throw new Error('Unknown op: ' + req.op);
  return JSON.stringify(fn(T, req.args || {}));
}
