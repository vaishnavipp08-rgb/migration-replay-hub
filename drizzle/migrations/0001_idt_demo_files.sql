CREATE TABLE public.idt_demo_files (
  path text PRIMARY KEY,
  content text NOT NULL
);
GRANT SELECT ON public.idt_demo_files TO authenticated;
GRANT ALL ON public.idt_demo_files TO service_role;
ALTER TABLE public.idt_demo_files ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Signed-in users read demo data" ON public.idt_demo_files FOR SELECT TO authenticated USING (true);