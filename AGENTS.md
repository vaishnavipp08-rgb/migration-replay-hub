<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `get_connector_setup_url` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Project rules

- The trading rules live in `src/lib/idt/engine` as plain TypeScript with no server, database or browser imports. Why: they are tested directly against the recorded session in `tests/fixtures/data` (`src/test/idt-engine.test.ts`), with expected values taken from the original Python project.
- Screens read and write through the `/api/*` contract in `src/lib/idt/server/http.server.ts` (catch-all route `src/routes/api/$.ts`), called with `api()` from `src/lib/idt/api.ts` and React Query, not through server functions. Why: it keeps the original server's API so the screens can also point at a self-hosted server. The handler verifies the session and the single owner itself on every call.
- Market data comes through the `MarketData` interface in `src/lib/idt/data`. With no `DHAN_CLIENT_ID` secret the app runs in demo mode: recorded files from the `idt_demo_files` table and a pinned market clock. Why: the app must work before broker credentials exist.
- The ported screens are styled by `src/idt.css` (the original stylesheet and its CSS variables), not Tailwind or shadcn components. Why: the imported design is kept exactly.
- Broker tokens stay in `idt_secrets`, which has no browser access; only `*.server.ts` code reads it. Why: the Dhan session must never reach the client.
