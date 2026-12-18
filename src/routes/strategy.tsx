import { createFileRoute } from "@tanstack/react-router";
import { Strategy } from "@/components/idt/screens/Strategy";
import { pageHead } from "@/lib/idt/head";

export const Route = createFileRoute("/strategy")({
  head: () => pageHead("Strategy builder", "Build option spreads, straddles and condors and see payoff, breakevens, Greeks and margin before you commit."),
  component: Strategy,
});
