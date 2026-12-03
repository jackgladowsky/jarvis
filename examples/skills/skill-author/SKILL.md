---
name: skill-author
description: Turn a workflow Jack supplies in chat into a reusable Markdown skill, keeping his steps and examples intact.
---
Use this when Jack asks to create or save a skill. A request to explain, summarize, or try instructions is not a request to save them.

1. Identify the task and when the workflow should be used. Pick a short lowercase, hyphenated name unless Jack supplied one. Ask only if the purpose or required steps are unclear.
2. Keep the supplied instructions, examples, and constraints. If Jack pasted a complete SKILL.md, use its name and description and pass its body separately. Don't invent permissions, include credentials, or run the workflow while saving it.
3. Call `create_skill` with the name, a one-sentence trigger description, and the Markdown body. The chat shows the proposed file for Jack to review. Don't treat chat text as the approval click.
4. Confirm the installed name only after the tool succeeds. A denied or expired request saves nothing. For an existing name, offer a new name; never overwrite it or fall back to shell commands.
