CREATE TABLE public.idt_owner (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  user_id uuid NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON public.idt_owner TO authenticated;
GRANT ALL ON public.idt_owner TO service_role;
ALTER TABLE public.idt_owner ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Owner can see the owner record" ON public.idt_owner FOR SELECT TO authenticated USING (user_id = (select auth.uid()));
CREATE POLICY "First account claims ownership" ON public.idt_owner FOR INSERT TO authenticated WITH CHECK (user_id = (select auth.uid()));

CREATE TABLE public.idt_state (
  user_id uuid NOT NULL,
  name text NOT NULL,
  data jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, name)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.idt_state TO authenticated;
GRANT ALL ON public.idt_state TO service_role;
ALTER TABLE public.idt_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users manage their own workspace state" ON public.idt_state FOR ALL TO authenticated
  USING (user_id = (select auth.uid())) WITH CHECK (user_id = (select auth.uid()));

CREATE TABLE public.idt_journal (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL,
  entry jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idt_journal_user_idx ON public.idt_journal (user_id, id);
GRANT SELECT, INSERT ON public.idt_journal TO authenticated;
GRANT ALL ON public.idt_journal TO service_role;
ALTER TABLE public.idt_journal ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users read their own journal" ON public.idt_journal FOR SELECT TO authenticated USING (user_id = (select auth.uid()));
CREATE POLICY "Users add to their own journal" ON public.idt_journal FOR INSERT TO authenticated WITH CHECK (user_id = (select auth.uid()));

CREATE TABLE public.idt_secrets (
  user_id uuid PRIMARY KEY,
  dhan_session jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON public.idt_secrets TO service_role;
ALTER TABLE public.idt_secrets ENABLE ROW LEVEL SECURITY;

CREATE TABLE public.idt_instruments (
  key text PRIMARY KEY,
  rows jsonb NOT NULL,
  refreshed_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.idt_instruments TO authenticated;
GRANT ALL ON public.idt_instruments TO service_role;
ALTER TABLE public.idt_instruments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Signed-in users read the instrument list" ON public.idt_instruments FOR SELECT TO authenticated USING (true);