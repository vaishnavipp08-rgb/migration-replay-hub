DROP POLICY "Signed-in users read demo data" ON public.idt_demo_files;
CREATE POLICY "Owner reads demo data" ON public.idt_demo_files FOR SELECT TO authenticated
  USING ((select exists (select 1 from public.idt_owner o where o.user_id = (select auth.uid()))));

DROP POLICY "Signed-in users read the instrument list" ON public.idt_instruments;
CREATE POLICY "Owner reads the instrument list" ON public.idt_instruments FOR SELECT TO authenticated
  USING ((select exists (select 1 from public.idt_owner o where o.user_id = (select auth.uid()))));