-- ============================================================================
-- Posso Buscar — migration-007: adicionar amigo por e-mail
-- ============================================================================
-- Cole este arquivo inteiro no SQL Editor do Supabase e clique em "Run".
-- Idempotente: pode rodar de novo sem quebrar.
--
-- O que ela faz:
--   Cria a RPC buscar_perfil_por_email(p_email), para a aba Pessoas
--   achar uma pessoa pelo e-mail que ela usou para criar a conta,
--   além da busca por nome/código (que já funciona direto em profiles).
--
-- Privacidade:
--   - E-mails NÃO ficam expostos em massa: não há como listar nem
--     buscar parcial. A função só responde para o e-mail EXATO
--     (sem diferenciar maiúsculas, ignorando espaços nas pontas).
--   - Ela devolve só o perfil público (id, nome, código, emoji, foto
--     e cor) — nunca o e-mail em si, nem localização.
--   - Só usuário logado (authenticated) pode executar; anon/public não.
--   - Quem não tem perfil criado ainda não aparece (precisa ter
--     entrado no app e escolhido o nome pelo menos uma vez).
--
-- A amizade continua igual: buscar só mostra o perfil; a localização
-- só aparece depois que a pessoa aceitar o pedido (friendships).
-- ============================================================================

create or replace function public.buscar_perfil_por_email(p_email text)
returns table (
  id           uuid,
  display_name text,
  code         text,
  avatar_emoji text,
  avatar_url   text,
  color        text
)
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if auth.uid() is null then
    raise exception 'Faça login para continuar.';
  end if;

  if p_email is null or btrim(p_email) = '' then
    return;
  end if;

  return query
  select p.id,
         p.display_name,
         p.invite_code,
         p.emoji,
         p.avatar_url,
         p.avatar_color
  from public.profiles p
  join auth.users u on u.id = p.id
  where lower(btrim(u.email)) = lower(btrim(p_email))
  limit 1;
end;
$$;

revoke all on function public.buscar_perfil_por_email(text) from public, anon;
grant execute on function public.buscar_perfil_por_email(text) to authenticated;
