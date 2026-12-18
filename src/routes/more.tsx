import { createFileRoute } from "@tanstack/react-router";
import { More } from "@/components/idt/Shell";
import { pageHead } from "@/lib/idt/head";

export const Route = createFileRoute("/more")({
  head: () => pageHead("More", "Strategy builder, journal, research and settings."),
  component: More,
});
