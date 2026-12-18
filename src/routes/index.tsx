import { createFileRoute } from "@tanstack/react-router";
import { Markets } from "@/components/idt/screens/Markets";
import { pageHead } from "@/lib/idt/head";

export const Route = createFileRoute("/")({
  head: () => pageHead("Markets", "Nifty, Bank Nifty, Sensex and India VIX at a glance: opening-range breakouts, trend and the day's range."),
  component: Markets,
});
