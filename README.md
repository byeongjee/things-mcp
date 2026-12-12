# Things-MCP

An MCP server for Things 3 on macOS, based on AppleScript.

* Supports viewing, adding, editing, and deleting to-dos and projects.
* Does not require Full Disk Access. It uses AppleScript only and never reads the Things database file. macOS asks once to allow control of Things.

## Tools

A parameter with `?` is optional.

View:

* `check_connection()`: check that Things responds.
* `list_todos(list, limit?, offset?)`: list to-dos in `inbox`, `today`, `anytime`, `upcoming`, `someday`, `logbook`, or `trash`.
* `search_todos(query, include_completed?, limit?)`: search to-dos by title or notes.
* `get_item(id)`: get one to-do or project.
* `list_projects(include_completed?, limit?)`: list projects.
* `list_project_todos(id?, name?, limit?)`: list to-dos in a project.
* `list_areas()`: list areas.
* `list_tags()`: list tag names.

Change:

* `add_todo(title, notes?, when?, deadline?, tags?, project?, area?)`: create a to-do.
* `add_project(title, notes?, area?, when?, deadline?)`: create a project.
* `update_item(id, title?, notes?, tags?, deadline?, when?, project?, area?, status?)`: update a to-do or project.
* `complete_items(ids)`, `cancel_items(ids)`, `reopen_items(ids)`: set the status.
* `delete_items(ids)`: move items to the Trash.
* `restore_items(ids, to?)`: move items out of the Trash.

`when` is `today`, `anytime`, `someday`, `inbox`, or a `YYYY-MM-DD` date. `deadline` is a `YYYY-MM-DD` date.
