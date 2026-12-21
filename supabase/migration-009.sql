-- ============================================================================
-- Posso Buscar — migration-009: mensagem de voz (áudio) no chat
-- ============================================================================
-- Cole este arquivo inteiro no SQL Editor do Supabase e clique em "Run".
-- Idempotente: pode rodar de novo sem quebrar.
--
-- O que ela faz:
--   1. messages.kind passa a aceitar 'audio' (mensagem de voz);
--      media_url aponta para o arquivo e body guarda a duração em
--      segundos (o player mostra a duração sem baixar o arquivo).
--   2. Bucket chat-media passa a aceitar áudio (webm/mp4/m4a/mp3/ogg,
--      formatos que o MediaRecorder gera no Chrome/Android e no
--      Safari/iPhone), mantendo o limite de 25 MB por arquivo.
-- Mensagens antigas e políticas de acesso não mudam.
-- ============================================================================

alter table public.messages drop constraint if exists messages_kind_check;
alter table public.messages
  add constraint messages_kind_check
    check (kind in ('text', 'image', 'video', 'video_note', 'sticker', 'audio'));

alter table public.messages drop constraint if exists messages_content_check;
alter table public.messages
  add constraint messages_content_check
    check (
      (kind = 'text' and body is not null)
      or (kind in ('image', 'video', 'video_note', 'audio') and media_url is not null)
      or (kind = 'sticker' and (media_url is not null or body is not null))
    );

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'chat-media', 'chat-media', true, 26214400,
  array[
    'image/jpeg', 'image/png', 'image/webp', 'image/gif',
    'video/mp4', 'video/webm', 'video/quicktime',
    'audio/webm', 'audio/mp4', 'audio/x-m4a', 'audio/mpeg', 'audio/ogg'
  ]
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
