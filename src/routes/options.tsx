import { createFileRoute } from "@tanstack/react-router";
import { Options } from "@/components/idt/screens/Options";
import { pageHead } from "@/lib/idt/head";

export const Route = createFileRoute("/options")({
  head: () => pageHead("Option chain", "Open interest, put-call ratio, max pain, implied volatility and expected move for index options."),
  component: Options,
});
