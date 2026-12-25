-- Remove client execution grants from the internal event-trigger helper.
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
