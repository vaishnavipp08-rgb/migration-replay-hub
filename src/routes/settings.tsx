import { createFileRoute } from "@tanstack/react-router";
import { Settings } from "@/components/idt/screens/Settings";
import { pageHead } from "@/lib/idt/head";

export const Route = createFileRoute("/settings")({
  head: () => pageHead("Settings", "Risk limits, paper or live mode, the Dhan session and appearance."),
  component: Settings,
});
