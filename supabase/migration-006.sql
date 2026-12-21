-- ============================================================================
-- Posso Buscar — migration-006: estado "já tem senha" no perfil
-- ============================================================================
-- Cole este arquivo inteiro no SQL Editor do Supabase e clique em "Run".
-- Idempotente: pode rodar de novo sem quebrar.
--
-- O que ela faz:
--   profiles.has_password — booleano que diz apenas SE a pessoa já criou
--   uma senha opcional (para o Perfil mostrar "Senha criada ✓" em
--   qualquer aparelho/contexto, sem depender do armazenamento local,
--   que no iOS é separado entre Safari e o app da tela inicial).
--
--   A senha em si NUNCA é guardada aqui nem exposta: ela vive só no
--   Supabase Auth, com hash. Este booleano é inofensivo — perfis já são
--   legíveis por quem está logado (nome/código/avatar), e saber que
--   alguém tem senha não dá acesso a nada.
--
-- Quem marca: o próprio cliente, ao criar/trocar a senha, ao entrar
-- com senha, ou ao detectar uma sessão aberta com senha (claim amr).
-- A política profiles_update_own já garante que só o dono marca o seu.
-- ============================================================================

alter table public.profiles
  add column if not exists has_password boolean;

update public.profiles
set has_password = false
where has_password is null;

alter table public.profiles
  alter column has_password set default false;

alter table public.profiles
  alter column has_password set not null;

comment on column public.profiles.has_password is
  'true se a pessoa já criou a senha opcional de login. Só o booleano: a senha em si fica apenas no Supabase Auth (hash), nunca nesta tabela.';
