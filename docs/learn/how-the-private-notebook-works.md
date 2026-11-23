# Who can see my notebook?

Open **Notebook** in the sidebar. The service reads the notebook for the authenticated connection, not a user ID supplied by the editor. It never puts the text in workspace broadcasts, agent prompts, or team messages. Like the rest of the local database, notes are not encrypted against someone with access to the service's disk.

**Save notebook** commits the text to SQLite. A revision check prevents two windows from silently overwriting one another. If there is a conflict, compare the saved text with your draft, choose the new base, edit and save. **Find next** selects a literal match and wraps at the end. **Export Markdown** downloads the text currently in the editor, including unsaved changes.

Unsaved work is stored in this tab's session storage, scoped to the service, user and pane. Returning to the notebook after a reload restores the draft. Closing the tab or clearing its storage can discard the draft; only a successful save is durable across devices. A viewer cannot write. Removing a team user deletes that user's saved notebook, rather than giving it to the owner.
