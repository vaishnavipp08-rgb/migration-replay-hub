import { createFileRoute } from "@tanstack/react-router";
import { Alerts } from "@/components/idt/screens/Alerts";
import { pageHead } from "@/lib/idt/head";

export const Route = createFileRoute("/alerts")({
  head: () => pageHead("Alerts", "Stop, target, combined P/L and square-off alerts checked against quotes."),
  component: Alerts,
});
