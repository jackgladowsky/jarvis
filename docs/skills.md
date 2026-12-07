# Owner-installed workflow skills

Install skills under **`~/.jarvis/skills/<name>/SKILL.md`**, outside the checkout and tool workspace. Nothing is automatically imported from `~/jarvis/.agents`, Pi packages or parent directories. When host tools are enabled, the owner can also ask JARVIS to list Pi’s installed skills. This is a read-only inspection of Pi’s skill directories, not a search of the JARVIS registry. Requests to move, rename or edit existing local skills use the same host operator rule as other files. Inspect the paths first, protect unrelated content and verify the result. Authoring a new JARVIS registry skill still uses the exact-Markdown save card. An on-disk listing is not proof that a particular Pi session loaded a skill. The primary owner chat (standalone web or verified Telegram) can search and load skills. The standalone owner web chat can also create them. The legacy web mirror has no skill tools.

**Reload from chat:** After adding or editing a `<name>/SKILL.md` folder manually, send `/reload` as a standalone message in the owner web chat. It rescans the library, reports valid and skipped folders, refreshes `SOUL.md` and rediscovers configured MCP tools. It keeps conversation context and won't interrupt a reply or pending approval. Exact loads and searches also read the current files without a reload. Reload does not activate new backend code or reread service environment variables.

**Create from chat:** Paste the workflow and ask, for example, “Save this as a skill called `compare-quotes`.” JARVIS proposes the name, description and Markdown body. Review the exact file and click **Save skill**. `create_skill` installs one new `SKILL.md`; it cannot overwrite an existing folder, add scripts or execute the workflow. Denying or letting the card expire saves nothing. A saved skill can be loaded immediately without a restart. An optional authoring guide is in [`examples/skills/skill-author/SKILL.md`](../examples/skills/skill-author/SKILL.md).

```sh
install -d -m 700 ~/.jarvis/skills ~/.jarvis/skills/compare-quotes
install -m 600 ./SKILL.md ~/.jarvis/skills/compare-quotes/SKILL.md
```

Example `SKILL.md`:

```markdown
---
name: compare-quotes
description: Compare two vendor quotes, including recurring costs and exit terms.
---
Normalize both quotes to an annual cost. Call out cancellation fees and missing assumptions before recommending a plan.
```

Names are lowercase alphanumeric words separated by hyphens (max 64 characters); the frontmatter name must match the folder. `SKILL.md` must be UTF-8, at most 32 KiB, with a description and a nonempty body. Keep the library owner-private, files and subdirectories owned by the service owner and not group/world writable. Use ordinary files, not links. A skill may have `compare.py`, `references/terms.md`, etc. beside the Markdown; loading returns relative filenames, **never their contents or an execution grant**. Don't put secrets in skills or filenames: loaded material goes into the model context and private tool trace.

- **`search_skills({query, limit?})`**: semantic candidates with name, description, revision and a short matching passage; default 5, max 8. A match isn't a command. Search scans current definitions, embeds metadata and body passages locally with the same pinned MiniLM weights as conversation recall (`pnpm memory:setup`), and caches only vectors and keys in `~/.jarvis/skills-index.sqlite`. New and changed Markdown is indexed on the next search; removed or invalid definitions are excluded. The first search may take longer. `skipped` counts unreadable/invalid candidate folders. `disable-model-invocation: true` excludes a skill from search but not an explicit load.
- **`load_skills({names: ["compare-quotes"]})`**: reads up to three exact names directly from disk, returning the complete current Markdown, SHA-256 revision and bundle listing. Works without SQLite or model weights. If a file changes between search and load, the load returns the new revision. Root and folder symlinks aren't followed. No script runner, filesystem browser, network download or new permission is added.

Ask “Use compare-quotes on these plans” to bypass search, or describe the task to let JARVIS find a relevant skill. Edits don't need a service restart. Removing a folder disables future discovery and loads, not copies already in a conversation or trace. Existing per-turn isolation still applies: use a separate turn for Gmail, Calendar or private conversation recall. Set `JARVIS_SKILLS=off` and coordinate a restart to disable these tools without deleting skills.
