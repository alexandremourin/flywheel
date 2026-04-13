# flywheel

**A content pipeline that turns reference videos into ready-to-film short-form scripts — adapted, written, and organized in Notion automatically.**

flywheel takes source ideas (reference reels/videos), transcribes and adapts them
into your language and voice, generates the **script + captions**, and populates a
**Notion** board so all that's left is to film. It's a set of small Node.js
scripts wired around the Notion API and an LLM.

> Work in progress — a personal content-ops automation, shared as a reusable
> skeleton. Bring your own Notion database and API keys.

## What it does

```
ideas ──> transcribe ──> adapt (translate + rewrite in your voice)
      ──> generate script + captions (LLM) ──> Notion board (Status flow)
```

- **`add-posts.js`** — seed new ideas into the Notion DB at status `To process`.
- **`pipeline.js`** — the main loop: process each entry end-to-end.
- **`gen-scripts.js`** — generate the filming script + captions with an LLM.
- **`organize.js` / `fill-scripts.js` / `migrate-scripts.js`** — housekeeping on
  the Notion board.
- **`audit-notion.js` / `check-scripts.js` / `fix-titles.js` / `fix-dates.js`** —
  data-quality checks and fixers.
- **`setup-notion.js`** — create the database with the expected schema.

Everything talks to Notion via its REST API and to an LLM (Anthropic) for the
writing; transcription uses OpenAI Whisper.

## Run it yourself

```bash
npm install
cp .env.example .env     # add your Notion token + DB id + LLM keys
node setup-notion.js     # create the Flywheel database (once)
node add-posts.js        # seed some ideas (edit the POSTS array first)
node pipeline.js         # run the pipeline
```

Your `.env`, any cookies, and your content folders (`audio/`, `posts/`,
`carousels/`, `sites/`) are git-ignored — nothing personal is committed.

## Notes

This repo is the **automation engine** only; the actual content, brand voice, and
business logic are intentionally left out. The scripts are written to be adapted
to your own Notion schema and prompts.

## License

[MIT](LICENSE) © 2026 Alexandre Mourin.
