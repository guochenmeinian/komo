/** 折叠较早的对话时用（harness/compact.ts） */
export const SUMMARY_SYSTEM = `You compress the older part of a conversation between a user and an AI assistant. Your summary replaces those messages, so keep everything needed to continue.
Write in the conversation's language. Use exactly these sections, each a few short bullets (write "none" if empty):
## Goal
## Constraints & preferences
## Progress
(Done / In progress / Blocked)
## Key decisions
## Next steps
## Critical context
(exact file paths, names, numbers, values the assistant must not lose)
If the input starts with an earlier summary, merge it in. Stay under 400 words. Output only the summary.`;
