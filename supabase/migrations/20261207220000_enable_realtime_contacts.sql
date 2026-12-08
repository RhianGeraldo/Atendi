-- Habilita Supabase Realtime para a tabela contacts, permitindo que atualizações
-- de nome/foto/tags feitas pela IA ou webhooks reflitam instantaneamente na tela de conversas.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'contacts'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.contacts;
  END IF;
END
$$;
