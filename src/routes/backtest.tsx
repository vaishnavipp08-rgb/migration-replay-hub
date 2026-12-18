import { createFileRoute } from "@tanstack/react-router";
import { Backtest } from "@/components/idt/screens/Backtest";
import { pageHead } from "@/lib/idt/head";

export const Route = createFileRoute("/backtest")({
  head: () => pageHead("Backtest", "Run a strategy over past market sessions: profit and loss, win rate, drawdown, equity curve and every trade, with charges included."),
  component: Backtest,
});
