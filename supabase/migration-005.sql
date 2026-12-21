-- ============================================================================
-- Posso Buscar — migration-005: foto de perfil (avatar)
-- ============================================================================
-- Cole este arquivo inteiro no SQL Editor do Supabase e clique em "Run".
-- Idempotente: pode rodar de novo sem quebrar.
--
-- O que ela faz:
--   1. profiles.avatar_url — link público da foto de perfil da pessoa.
--   2. Bucket público `avatars` no Storage (limite 1 MB, só imagens):
--      o cliente já recorta/redimensiona para 512×512 JPEG antes de
--      enviar, então cada foto fica bem leve no plano grátis.
--   3. Políticas do bucket: leitura pública das fotos (é foto de
--      perfil entre amigos; quem tem o link vê a foto, e ela aparece
--      para todo mundo que tem perfil no app/chat geral), mas
--      enviar/trocar/apagar só o dono, e só dentro da própria pasta
--      ({user_id}/...). Ninguém mexe na foto de outra pessoa.
--
-- Regra central continua a mesma: localização só entre amigos mútuos
-- com compartilhamento ligado. Foto de perfil não expõe localização.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Coluna da foto no perfil
-- ----------------------------------------------------------------------------
alter table public.profiles
  add column if not exists avatar_url text
  check (avatar_url is null or char_length(avatar_url) <= 2048);

-- ----------------------------------------------------------------------------
-- 2. Bucket público de avatares (1 MB, só imagens)
-- ----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'avatars', 'avatars', true, 1048576,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- ----------------------------------------------------------------------------
-- 3. Políticas: leitura pública; escrita só do dono na própria pasta
-- ----------------------------------------------------------------------------
drop policy if exists "avatars_select_public" on storage.objects;
create policy "avatars_select_public"
  on storage.objects for select
  to public
  using (bucket_id = 'avatars');

drop policy if exists "avatars_insert_own" on storage.objects;
create policy "avatars_insert_own"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "avatars_update_own" on storage.objects;
create policy "avatars_update_own"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "avatars_delete_own" on storage.objects;
create policy "avatars_delete_own"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );
