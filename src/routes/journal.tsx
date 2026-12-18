import { createFileRoute } from "@tanstack/react-router";
import { Journal } from "@/components/idt/screens/Journal";
import { pageHead } from "@/lib/idt/head";

export const Route = createFileRoute("/journal")({
  head: () => pageHead("Journal", "Confirmed tickets and closed trades, with today's realised P/L against the daily loss cap."),
  component: Journal,
});
