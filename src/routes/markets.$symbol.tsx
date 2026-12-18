import { createFileRoute } from "@tanstack/react-router";
import { IndexDetail } from "@/components/idt/screens/Markets";
import { pageHead } from "@/lib/idt/head";

export const Route = createFileRoute("/markets/$symbol")({
  head: ({ params }) => pageHead(`${params.symbol.toUpperCase()} chart`,
    `Intraday candles for ${params.symbol.toUpperCase()} with the opening range, previous-day levels, pivots, EMAs and VWAP.`),
  component: IndexPage,
});

function IndexPage() {
  const { symbol } = Route.useParams();
  return <IndexDetail symbol={symbol.toUpperCase()} />;
}
