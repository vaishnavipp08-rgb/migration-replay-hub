import { createFileRoute } from "@tanstack/react-router";

// Every /api/* request is answered by the trading engine. The handler checks the caller's session itself.
const handle = async ({ request }: { request: Request }) => {
  const { handleApi } = await import("@/lib/idt/server/http.server");
  return handleApi(request);
};

export const Route = createFileRoute("/api/$")({
  server: { handlers: { GET: handle, POST: handle, PATCH: handle, DELETE: handle } },
});
