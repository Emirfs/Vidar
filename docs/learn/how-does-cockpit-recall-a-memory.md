# How does Cockpit recall a memory?

In **Memory**, add a fact, a source, and optionally a project and expiry. Save an entry with the wrong revision and the service refuses the write instead of overwriting another window's edit. Forget removes the entry and its search index; expired records are purged on the next memory lookup. Neither operation erases backups or an existing chat transcript.

A search looks only at the signed-in user's entries. With a project selected, personal entries and that project's entries can match. The SQLite full-text index searches titles and text without calling a model. Empty searches show the most recent records. Memories are not part of team workspace broadcasts.

Use `/recall search words` in your own chat with forwarding off. Cockpit derives the project from the chat's folder and includes at most three matching excerpts (600 characters of fact each) with their sources. Those excerpts enter the model request and chat history, which the service owner can read. No match means no model call. Incoming gateway messages, schedules, helpers and ordinary chat turns do not invoke recall. There is no automatic learning or company-wide sharing here.
