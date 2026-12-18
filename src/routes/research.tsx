import { createFileRoute } from "@tanstack/react-router";
import { Research } from "@/components/idt/screens/Research";
import { pageHead } from "@/lib/idt/head";

export const Route = createFileRoute("/research")({
  head: () => pageHead("Research", "NSE announcements, F&O ban list, bulk and block deals, insider disclosures and quarterly results."),
  component: Research,
});
