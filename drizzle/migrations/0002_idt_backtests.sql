CREATE TABLE public.idt_backtests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  name text NOT NULL,
  config jsonb NOT NULL,
  summary jsonb NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idt_backtests_user_idx ON public.idt_backtests (user_id, created_at DESC);
GRANT SELECT, INSERT, DELETE ON public.idt_backtests TO authenticated;
GRANT ALL ON public.idt_backtests TO service_role;
ALTER TABLE public.idt_backtests ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users read their own backtests" ON public.idt_backtests FOR SELECT TO authenticated USING (user_id = (select auth.uid()));
CREATE POLICY "Users save their own backtests" ON public.idt_backtests FOR INSERT TO authenticated WITH CHECK (user_id = (select auth.uid()));
CREATE POLICY "Users delete their own backtests" ON public.idt_backtests FOR DELETE TO authenticated USING (user_id = (select auth.uid()));