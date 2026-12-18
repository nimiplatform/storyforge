# StoryForge Novel (Nimi Edition)

StoryForge Novel is a focused long-form and short-form fiction studio adapted for Nimi Desktop (`managed-web`) and Hosted Web (`web`). It delivers the novel authoring core of [StoryForge](https://github.com/yuanbw2025/storyforge) without non-novel media suites, standalone servers, or embedded provider API keys.

## What You Can Do Today

- **Start writing immediately**: Open the studio, create a long-form or short-form novel project, organize volumes and chapters, and edit prose in the TipTap rich-text editor with inline entity references and chapter staging read-back verification.
- **Import existing manuscripts**: Parse `.txt`, `.md`, `.docx`, `.pdf`, `.csv`, and `.xlsx` files locally in the browser and split manuscripts into chapters or reference materials.
- **Track continuity and edit impact**: Maintain characters, worldviews, outlines, foreshadowing, temporal facts, and character knowledge ledgers. Run spoiler-safe information-boundary checks and inspect cross-volume edit impact graphs after revising earlier chapters.
- **Deliver manuscripts**: Export your work to `.txt`, `.md`, or portable project `.json` backups.
- **Use Nimi-managed AI capabilities**: Draft, continue, polish, expand, run durable selection edits, organize chapters, and audit consistency through Nimi Center model slots (`writing`, `planning`, `review`, and optional `embedding`).

## First Steps & Connection Modes

1. **Guest preview on Hosted Web**: Before connecting Nimi, the full writing studio opens immediately using an isolated browser database (`storyforge-guest`) so you can write, import, organize, and export locally. Guest drafts are clearly labeled as local preview drafts and are never synced until you choose to connect.
2. **Connect Nimi PC for AI and managed library sync**: Trigger any AI action, click a model pill, or select **Sync to Nimi PC** to open Nimi Center. Model configuration is owned by Nimi Center—StoryForge does not ask for or store provider API keys.
3. **Explicit guest import**: When you sign in to a Nimi account while non-empty guest drafts exist, StoryForge asks once whether to import those guest novels into your authenticated Nimi library or discard them. Guest data is never silently merged.

## Data Storage & Privacy

- **Authenticated library**: Formal novel records, chapters (including chapters larger than 256 KiB), histories, and same-project durable checkpoints are persisted to Nimi Runtime managed storage (`scope.client.storage` for bounded indexes and `scope.client.assets` for large per-book manifests, chapters, and artifacts) with atomic `expectedSha256` manifest replacement.
- **Working replica & isolation**: Each authenticated Nimi account uses its own local IndexedDB working replica hydrated from Runtime. On sign-out, revocation, or account switch, private working databases and in-memory state are cleared cleanly.
- **Uncommitted status**: If a Hosted Web session disconnects from your PC Runtime mid-save, StoryForge displays an explicit uncommitted state so you know changes have not yet been confirmed on your PC.

## Scope & Limitations

- **Novel-only build**: Non-novel upstream modules (screenplay, comic, motion drama, TTRPG, AVG, AI Town, character chat, plugin workshop, and bundled demo games) are excluded to stay well within the Nimi Desktop package budget.
- **No background execution when closed**: AI generation stops if the page closes or disconnects. Interrupted streams preserve inspectable partial output and never overwrite formal chapter prose automatically.
- **Cross-origin library separation**: Desktop `managed-web` and Hosted Web maintain separate Nimi Runtime registrations; use explicit project JSON export/import when moving copies between separate registrations.

## Help & Attribution

- Upstream repository: [https://github.com/yuanbw2025/storyforge](https://github.com/yuanbw2025/storyforge) (MIT License)
- Issues and support: [https://github.com/yuanbw2025/storyforge/issues](https://github.com/yuanbw2025/storyforge/issues)
