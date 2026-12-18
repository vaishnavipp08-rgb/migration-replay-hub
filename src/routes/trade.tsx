import { createFileRoute } from "@tanstack/react-router";
import { Trade } from "@/components/idt/screens/Trade";
import { pageHead } from "@/lib/idt/head";

export const Route = createFileRoute("/trade")({
  validateSearch: (search): { from?: string } => (typeof search["from"] === "string" ? { from: search["from"] } : {}),
  head: () => pageHead("Trade", "Check the entry trigger, set the stop and target, simulate the odds, size from the loss, pass the risk check and get the order ticket."),
  component: TradePage,
});

function TradePage() {
  const { from } = Route.useSearch();
  return <Trade fromStrategy={from === "strategy"} />;
}
