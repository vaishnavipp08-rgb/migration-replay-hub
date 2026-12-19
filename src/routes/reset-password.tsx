import { createFileRoute } from "@tanstack/react-router";
import { pageHead } from "@/lib/idt/head";

// The page itself is drawn by the sign-in gate in __root.tsx, which shows it with or without a session.
export const Route = createFileRoute("/reset-password")({
  head: () => pageHead("Set a new password", "Choose a new password for your Indian Day Trader account."),
  component: () => null,
});
