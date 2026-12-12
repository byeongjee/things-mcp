#!/usr/bin/env node
// Things 3 MCP server that uses only AppleScript (JXA). No database access, no Full Disk Access.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const JXA = path.join(path.dirname(fileURLToPath(import.meta.url)), 'things.jxa.js');

function things(op, args = {}) {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', JXA, JSON.stringify({ op, args })],
      { timeout: 120000, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          if (err.killed || err.signal === 'SIGTERM') {
            return reject(new Error('Things did not respond in time. If a macOS "Claude wants to control Things" dialog is showing, click OK and retry.'));
          }
          const msg = (stderr || '').trim();
          if (/-1743|Not authorized|not allowed to send/i.test(msg)) {
            return reject(new Error('macOS blocked Claude from controlling Things. Open System Settings > Privacy & Security > Automation and allow Claude to control Things, then retry.'));
          }
          return reject(new Error(msg.replace(/^.*?execution error: (Error: )?/, '').replace(/\s*\(-?\d+\)\s*$/, '') || 'Things command failed'));
        }
        try { resolve(JSON.parse(stdout.trim() || 'null')); } catch { resolve(stdout.trim()); }
      });
  });
}

// Moving between lists uses plain AppleScript: JXA's move fails with "Can't convert types" in Things.
const MOVE_AS = [
  'on run argv',
  'set theId to item 1 of argv',
  'set listId to item 2 of argv',
  'tell application id "com.culturedcode.ThingsMac"',
  'try',
  'set t to to do id theId',
  'get name of t',
  'on error',
  'set t to to do id theId of list id "TMTrashListSource"',
  'end try',
  'move t to list id listId',
  'end tell',
  'return "ok"',
  'end run',
];
const LIST_IDS = { inbox: 'TMInboxListSource', today: 'TMTodayListSource', anytime: 'TMNextListSource', someday: 'TMSomedayListSource' };

function moveTo(id, list) {
  const args = ['-l', 'AppleScript'];
  for (const line of MOVE_AS) args.push('-e', line);
  args.push(id, LIST_IDS[list]);
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/osascript', args, { timeout: 120000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error('Could not move to ' + list + ': ' + ((stderr || '').replace(/^.*?execution error: /, '').trim() || err.message)));
      resolve();
    });
  });
}

const isListWhen = (w) => w != null && Object.hasOwn(LIST_IDS, String(w).toLowerCase());

// Ops that may need a list move run in two steps: JXA for fields, AppleScript for the move.
async function runOp(op, args) {
  const m = /^set_status_(.+)$/.exec(op);
  if (m) return things('set_status', { ...args, status: m[1] });
  if ((op === 'add_todo' || op === 'add_project' || op === 'update_item') && isListWhen(args.when)) {
    const { when, ...rest } = args;
    const item = await things(op, rest);
    await moveTo(item.id, String(when).toLowerCase());
    return things('get_item', { id: item.id });
  }
  if (op === 'restore_items') {
    const ids = [].concat(args.ids || []);
    const out = [];
    for (const id of ids) {
      const before = await things('get_item', { id });
      if (!before.in_trash) { out.push({ id, skipped: 'not in Trash' }); continue; }
      await moveTo(id, args.to || 'inbox');
      const after = await things('get_item', { id });
      if (after.in_trash) throw new Error('Things did not take ' + id + ' out of the Trash. Restore it in Things instead.');
      out.push(after);
    }
    return { items: out };
  }
  return things(op, args);
}

const server = new McpServer({ name: 'things-applescript', version: '1.0.0' });

function tool(name, description, schema, op, annotations = {}) {
  server.registerTool(name, { description, inputSchema: schema, annotations }, async (args) => {
    try {
      const result = await runOp(op, args);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: String(e.message || e) }] };
    }
  });
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('YYYY-MM-DD');
const when = z.string().describe('"today", "anytime", "someday", "inbox", or a YYYY-MM-DD start date');
const ids = z.union([z.string(), z.array(z.string())]).describe('One id or a list of ids');
const RO = { readOnlyHint: true };

tool('list_todos', 'List to-dos in a Things list (inbox, today, anytime, upcoming, someday, logbook, trash).', {
  list: z.enum(['inbox', 'today', 'anytime', 'upcoming', 'someday', 'logbook', 'trash']),
  limit: z.number().int().min(1).max(200).optional().describe('Default 50'),
  offset: z.number().int().min(0).optional(),
}, 'list_todos', RO);

tool('search_todos', 'Search to-dos by text in title or notes (Trash excluded). Open to-dos only unless include_completed is true.', {
  query: z.string(),
  include_completed: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(),
}, 'search_todos', RO);

tool('get_item', 'Get full details of a to-do or project by id, including whether it is in the Trash.', { id: z.string() }, 'get_item', RO);

tool('list_projects', 'List projects (open only unless include_completed).', {
  include_completed: z.boolean().optional(),
  limit: z.number().int().min(1).max(500).optional(),
}, 'list_projects', RO);

tool('list_project_todos', 'List to-dos in a project, by project id or name.', {
  id: z.string().optional(), name: z.string().optional(),
  limit: z.number().int().min(1).max(200).optional().describe('Default 100'),
}, 'list_project_todos', RO);

tool('check_connection', 'Check that Things responds and that its built-in lists are reachable.', {}, 'check', RO);

tool('list_areas', 'List areas.', {}, 'list_areas', RO);
tool('list_tags', 'List tag names.', {}, 'list_tags', RO);

tool('add_todo', 'Create a to-do. Goes to the Inbox unless a project or area is given.', {
  title: z.string(),
  notes: z.string().optional(),
  when: when.optional(),
  deadline: date.optional(),
  tags: z.array(z.string()).optional().describe('Existing tag names'),
  project: z.string().optional().describe('Project name'),
  area: z.string().optional().describe('Area name'),
}, 'add_todo');

tool('add_project', 'Create a project.', {
  title: z.string(), notes: z.string().optional(), area: z.string().optional(),
  when: when.optional(), deadline: date.optional(),
}, 'add_project');

tool('update_item', 'Update a to-do or project: title, notes, tags (replaces all), deadline, when, project/area, status.', {
  id: z.string(),
  title: z.string().optional(),
  notes: z.string().optional(),
  tags: z.array(z.string()).optional(),
  deadline: date.optional(),
  when: when.optional(),
  project: z.string().optional().describe('Move into this project (name)'),
  area: z.string().optional().describe('Move into this area (name)'),
  status: z.enum(['open', 'completed', 'canceled']).optional(),
}, 'update_item');

tool('complete_items', 'Mark to-dos or projects as completed.', { ids }, 'set_status_completed');
tool('cancel_items', 'Mark to-dos or projects as canceled.', { ids }, 'set_status_canceled');
tool('reopen_items', 'Mark completed or canceled to-dos or projects as open again.', { ids }, 'set_status_open');

tool('delete_items', 'Delete to-dos or projects by moving them to the Things Trash (restorable). Items already in the Trash are skipped, never permanently deleted.', { ids },
  'delete_items', { destructiveHint: true });

tool('restore_items', 'Move items out of the Trash back to a list.', {
  ids, to: z.enum(['inbox', 'today', 'anytime', 'someday']).optional(),
}, 'restore_items');

await server.connect(new StdioServerTransport());
