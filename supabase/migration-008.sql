-- ============================================================================
-- Posso Buscar — migration-008: chat estilo Telegram (mídia + figurinhas)
-- ============================================================================
-- Cole este arquivo inteiro no SQL Editor do Supabase e clique em "Run".
-- Idempotente: pode rodar de novo sem quebrar.
--
-- O que ela faz:
--   1. messages ganha `kind` (text/image/video/video_note/sticker) e
--      `media_url`; `body` vira opcional (legenda da mídia ou emoji da
--      figurinha). Mensagens antigas continuam valendo como texto.
--   2. Bucket público `chat-media` (25 MB por arquivo, só image/* e
--      video/*): leitura pública, escrita só do dono na própria pasta
--      ({user_id}/...), igual ao bucket de avatares.
--   3. Tabela `stickers`: figurinhas importadas ficam salvas na conta
--      (dono + url + nome do pack) e aparecem em qualquer aparelho.
--      Só o dono lê/escreve as próprias figurinhas.
--
-- Privacidade: mídia do chat geral é visível para quem tem o link do
-- arquivo (bucket público, como as fotos de perfil). Não envie nada
-- sensível; localização continua só entre amigos mútuos.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Mensagens com mídia
-- ----------------------------------------------------------------------------
alter table public.messages
  add column if not exists kind text not null default 'text',
  add column if not exists media_url text;

alter table public.messages alter column body drop not null;

-- Troca a regra antiga (body obrigatório 1..2000) pela nova:
-- texto precisa de body; mídia precisa de media_url; body, quando
-- existe (legenda/emoji), continua limitado a 2000 caracteres.
do $$
declare
  v_con text;
begin
  for v_con in
    select conname from pg_constraint
    where conrelid = 'public.messages'::regclass and contype = 'c'
  loop
    execute format('alter table public.messages drop constraint %I', v_con);
  end loop;
end $$;

alter table public.messages
  add constraint messages_kind_check
    check (kind in ('text', 'image', 'video', 'video_note', 'sticker')),
  add constraint messages_body_check
    check (body is null or char_length(btrim(body)) between 1 and 2000),
  add constraint messages_content_check
    check (
      (kind = 'text' and body is not null)
      or (kind in ('image', 'video', 'video_note') and media_url is not null)
      or (kind = 'sticker' and (media_url is not null or body is not null))
    );

-- ----------------------------------------------------------------------------
-- 2. Bucket de mídia do chat (25 MB, imagem/vídeo)
-- ----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'chat-media', 'chat-media', true, 26214400,
  array[
    'image/jpeg', 'image/png', 'image/webp', 'image/gif',
    'video/mp4', 'video/webm', 'video/quicktime'
  ]
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "chat_media_select_public" on storage.objects;
create policy "chat_media_select_public"
  on storage.objects for select
  to public
  using (bucket_id = 'chat-media');

drop policy if exists "chat_media_insert_own" on storage.objects;
create policy "chat_media_insert_own"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'chat-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "chat_media_update_own" on storage.objects;
create policy "chat_media_update_own"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'chat-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'chat-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "chat_media_delete_own" on storage.objects;
create policy "chat_media_delete_own"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'chat-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- ----------------------------------------------------------------------------
-- 3. Figurinhas salvas na conta
-- ----------------------------------------------------------------------------
create table if not exists public.stickers (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.profiles (id) on delete cascade,
  url        text not null check (char_length(url) between 1 and 1000),
  pack_name  text check (pack_name is null or char_length(btrim(pack_name)) between 1 and 60),
  created_at timestamptz not null default now(),
  unique (owner_id, url)
);

create index if not exists stickers_owner_created_idx
  on public.stickers (owner_id, created_at desc);

alter table public.stickers enable row level security;

drop policy if exists "stickers_select_own" on public.stickers;
create policy "stickers_select_own"
  on public.stickers for select
  to authenticated
  using (owner_id = auth.uid());

drop policy if exists "stickers_insert_own" on public.stickers;
create policy "stickers_insert_own"
  on public.stickers for insert
  to authenticated
  with check (owner_id = auth.uid());

drop policy if exists "stickers_delete_own" on public.stickers;
create policy "stickers_delete_own"
  on public.stickers for delete
  to authenticated
  using (owner_id = auth.uid());

revoke all on public.stickers from anon;
grant select, insert, delete on public.stickers to authenticated;
