-- ============================================================================
-- Posso Buscar — schema do MVP (Supabase / Postgres)
-- ============================================================================
-- Cole este arquivo inteiro no SQL Editor do Supabase e clique em "Run".
-- Ele foi escrito para poder ser executado de novo sem quebrar (idempotente
-- no que é razoável: tabelas/índices com IF NOT EXISTS, políticas recriadas).
--
-- Regra central de privacidade, imposta NO SERVIDOR (RLS):
--   localização só é legível pelo próprio dono ou por amigo MÚTUO
--   (friendships.status = 'accepted') e apenas se o dono estiver com
--   sharing_enabled = true. Pendentes não veem nada.
--
-- Chat: UM chat geral para todo mundo que criar perfil (uso pessoal,
-- só amigos do dono), mesmo sem amizade mútua entre todos. Entrar no
-- chat NÃO expõe localização. Ver supabase/migration-003.sql para a
-- evolução de bancos criados com círculos por pessoa.
--
-- Decisão de perfil: NÃO há trigger criando profile no signup. O cliente
-- cria o profile no primeiro login, depois que a pessoa escolhe o nome de
-- exibição (assim o nome nunca nasce vazio/estranho a partir do e-mail).
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- Tabelas
-- ----------------------------------------------------------------------------

-- Perfil público de cada usuário (1 por conta do Auth).
create table if not exists public.profiles (
  id              uuid primary key references auth.users (id) on delete cascade,
  display_name    text not null check (char_length(btrim(display_name)) between 1 and 60),
  invite_code     text not null unique
                    check (invite_code ~ '^[a-z0-9._-]+#[0-9]{4}$'),
  avatar_color    text not null default '#0b8573',
  -- Emoji que a própria pessoa escolheu para si (pin/listas/chat).
  emoji           text check (emoji is null or char_length(emoji) between 1 and 16),
  -- Foto de perfil (bucket público `avatars`; ver migration-005.sql).
  avatar_url      text check (avatar_url is null or char_length(avatar_url) <= 2048),
  -- Só SE já criou a senha opcional (a senha em si fica no Auth, com
  -- hash; ver migration-006.sql). Serve para o Perfil mostrar
  -- "Senha criada ✓" em qualquer aparelho/contexto.
  has_password    boolean not null default false,
  -- Compartilhar localização é opt-in: nasce desligado.
  sharing_enabled boolean not null default false,
  precision_mode  text not null default 'precisa'
                    check (precision_mode in ('precisa', 'aproximada', 'pausada')),
  created_at      timestamptz not null default now()
);

-- Bancos criados antes da foto de perfil ganham a coluna aqui também.
alter table public.profiles
  add column if not exists avatar_url text
  check (avatar_url is null or char_length(avatar_url) <= 2048);

-- Bancos criados antes do estado "já tem senha" (migration-006).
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

-- Amizades: uma linha por par de pessoas, nos dois sentidos.
create table if not exists public.friendships (
  requester_id uuid not null references public.profiles (id) on delete cascade,
  addressee_id uuid not null references public.profiles (id) on delete cascade,
  status       text not null default 'pending'
                 check (status in ('pending', 'accepted')),
  created_at   timestamptz not null default now(),
  primary key (requester_id, addressee_id),
  check (requester_id <> addressee_id)
);

-- Garante que o par (A,B) não exista também como (B,A).
create unique index if not exists friendships_pair_unique
  on public.friendships (
    least(requester_id, addressee_id),
    greatest(requester_id, addressee_id)
  );

-- Última posição de cada usuário. SEM histórico: uma linha por pessoa,
-- sobrescrita a cada atualização. Pausar/desligar apaga a linha (cliente).
create table if not exists public.locations (
  user_id    uuid primary key references public.profiles (id) on delete cascade,
  lat        double precision not null check (lat between -90 and 90),
  lng        double precision not null check (lng between -180 and 180),
  accuracy_m double precision check (accuracy_m is null or accuracy_m >= 0),
  updated_at timestamptz not null default now()
);

-- Chat geral: existe exatamente UM círculo, marcado is_global = true,
-- com todo mundo que tem perfil dentro. As tabelas circles/circle_members
-- foram mantidas (histórico e compatibilidade), mas não há mais círculo
-- por pessoa. invite_token é legado dos links antigos de convite; os
-- links novos usam o invite_code de quem convidou.
create table if not exists public.circles (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references public.profiles (id) on delete cascade,
  name         text not null default 'Chat geral'
                 check (char_length(btrim(name)) between 1 and 80),
  invite_token text not null unique
                 default replace(gen_random_uuid()::text, '-', ''),
  is_global    boolean not null default false,
  created_at   timestamptz not null default now()
);

-- Bancos criados antes do chat geral ganham a coluna aqui também.
alter table public.circles
  add column if not exists is_global boolean not null default false;

create index if not exists circles_owner_idx on public.circles (owner_id);

create table if not exists public.circle_members (
  circle_id uuid not null references public.circles (id) on delete cascade,
  user_id   uuid not null references public.profiles (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (circle_id, user_id)
);

create index if not exists circle_members_user_idx
  on public.circle_members (user_id);

-- Chat geral estilo Telegram: texto, foto, vídeo, vídeo bola, figurinha
-- e áudio (migrations 008/009). body é texto/legenda/emoji/duração do
-- áudio em segundos; media_url aponta para o
-- bucket chat-media. Mensagens antigas são kind='text'.
create table if not exists public.messages (
  id         uuid primary key default gen_random_uuid(),
  circle_id  uuid not null references public.circles (id) on delete cascade,
  sender_id  uuid not null references public.profiles (id) on delete cascade,
  body       text,
  kind       text not null default 'text'
             check (kind in ('text', 'image', 'video', 'video_note', 'sticker', 'audio')),
  media_url  text,
  created_at timestamptz not null default now(),
  check (body is null or char_length(btrim(body)) between 1 and 2000),
  check (
    (kind = 'text' and body is not null)
    or (kind in ('image', 'video', 'video_note', 'audio') and media_url is not null)
    or (kind = 'sticker' and (media_url is not null or body is not null))
  )
);
-- Bancos antigos ganham as colunas novas sem perder mensagens:
alter table public.messages
  add column if not exists kind text not null default 'text',
  add column if not exists media_url text;
alter table public.messages alter column body drop not null;

create index if not exists messages_circle_created_idx
  on public.messages (circle_id, created_at desc);

-- Emoji que EU escolhi para cada contato (privado: só o owner lê/escreve).
create table if not exists public.contact_emojis (
  owner_id   uuid not null references public.profiles (id) on delete cascade,
  contact_id uuid not null references public.profiles (id) on delete cascade,
  emoji      text not null check (char_length(emoji) between 1 and 16),
  created_at timestamptz not null default now(),
  primary key (owner_id, contact_id),
  check (owner_id <> contact_id)
);

-- Consolidação do chat geral (idempotente; numa instalação nova, sem
-- perfis/círculos ainda, é um no-op e o global nasce no 1º perfil):
-- reaproveita o círculo mais antigo, move todas as mensagens para ele,
-- coloca todos os perfis como membros e apaga os demais círculos.
do $$
declare
  v_global_id uuid;
  v_owner_id uuid;
begin
  -- Já existe um global (reexecução)? Mantém o mais antigo.
  select c.id into v_global_id
  from public.circles c
  where c.is_global
  order by c.created_at asc, c.id asc
  limit 1;

  -- Senão, o círculo mais antigo vira o chat geral.
  if v_global_id is null then
    select c.id into v_global_id
    from public.circles c
    order by c.created_at asc, c.id asc
    limit 1;
  end if;

  -- Sem nenhum círculo, mas já há perfil: cria o global com o perfil
  -- mais antigo como dono (dono é só um registro; o chat é de todos).
  if v_global_id is null then
    select p.id into v_owner_id
    from public.profiles p
    order by p.created_at asc, p.id asc
    limit 1;

    if v_owner_id is not null then
      insert into public.circles (owner_id, name, is_global)
      values (v_owner_id, 'Chat geral', true)
      returning id into v_global_id;
    end if;
  end if;

  if v_global_id is not null then
    -- Exatamente um global, com nome claro.
    update public.circles
    set is_global = (id = v_global_id),
        name = case when id = v_global_id then 'Chat geral' else name end;

    -- Histórico inteiro vai para o chat geral (nada se perde).
    update public.messages
    set circle_id = v_global_id
    where circle_id <> v_global_id;

    -- Todo mundo que já tem perfil entra no chat geral.
    insert into public.circle_members (circle_id, user_id)
    select v_global_id, p.id
    from public.profiles p
    on conflict (circle_id, user_id) do nothing;

    -- Não existe mais outro círculo/conversa.
    delete from public.circles
    where id <> v_global_id;
  end if;
end $$;

-- Trava estrutural: no máximo UM círculo global, para sempre.
create unique index if not exists circles_single_global_idx
  on public.circles (is_global)
  where is_global;

-- ----------------------------------------------------------------------------
-- Funções auxiliares (SECURITY DEFINER para evitar recursão de RLS)
-- ----------------------------------------------------------------------------
-- Rodam como dono da função, então leem as tabelas sem disparar as políticas
-- de novo. search_path fixo por segurança.

create or replace function public.are_mutual_friends(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.friendships f
    where f.status = 'accepted'
      and ((f.requester_id = a and f.addressee_id = b)
        or (f.requester_id = b and f.addressee_id = a))
  );
$$;

create or replace function public.is_circle_member(p_circle_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.circle_members m
    where m.circle_id = p_circle_id and m.user_id = p_user_id
  );
$$;

create or replace function public.is_circle_owner(p_circle_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.circles c
    where c.id = p_circle_id and c.owner_id = p_user_id
  );
$$;

create or replace function public.is_global_circle(p_circle_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.circles c
    where c.id = p_circle_id and c.is_global
  );
$$;

create or replace function public.has_profile(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_user_id is not null and exists (
    select 1 from public.profiles p where p.id = p_user_id
  );
$$;

-- Garante o chat geral e a participação de um usuário (uso interno).
-- Se o global ainda não existe, cria com esse usuário como dono de
-- registro. A trava de unicidade parcial + o ON CONFLICT tornam isso
-- seguro mesmo com dois primeiros perfis ao mesmo tempo.
create or replace function public.ensure_global_chat_for(p_user_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_global_id uuid;
begin
  if p_user_id is null
     or not exists (select 1 from public.profiles p where p.id = p_user_id) then
    return null;
  end if;

  select c.id into v_global_id
  from public.circles c
  where c.is_global
  order by c.created_at asc, c.id asc
  limit 1;

  if v_global_id is null then
    insert into public.circles (owner_id, name, is_global)
    values (p_user_id, 'Chat geral', true)
    on conflict (is_global) where is_global do nothing
    returning id into v_global_id;

    if v_global_id is null then
      select c.id into v_global_id
      from public.circles c
      where c.is_global
      order by c.created_at asc, c.id asc
      limit 1;
    end if;
  end if;

  insert into public.circle_members (circle_id, user_id)
  values (v_global_id, p_user_id)
  on conflict (circle_id, user_id) do nothing;

  return v_global_id;
end;
$$;

-- RPC do cliente ao entrar no app: garante minha entrada no chat geral
-- e devolve o id dele + meu código de convite (para o link ?convite=).
create or replace function public.ensure_global_chat()
returns table (circle_id uuid, invite_code text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_global_id uuid;
begin
  if v_uid is null then
    raise exception 'Faça login para continuar.';
  end if;
  if not public.has_profile(v_uid) then
    raise exception 'Crie seu perfil antes de continuar.';
  end if;

  v_global_id := public.ensure_global_chat_for(v_uid);

  return query
    select v_global_id, p.invite_code
    from public.profiles p
    where p.id = v_uid;
end;
$$;

-- Compatibilidade com o cliente antigo (durante o deploy): devolve o
-- chat geral e o código de convite no lugar do antigo token do círculo.
create or replace function public.ensure_my_circle()
returns table (circle_id uuid, invite_token text)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
    select g.circle_id, g.invite_code
    from public.ensure_global_chat() g;
end;
$$;

-- Compatibilidade interna: qualquer código antigo que pedia "o círculo
-- de um usuário" agora recebe o chat geral.
create or replace function public.ensure_circle_for(p_user_id uuid)
returns uuid
language sql
security definer
set search_path = public
as $$
  select public.ensure_global_chat_for(p_user_id);
$$;

-- Link de convite (?convite=...): o valor é o código de quem convidou
-- (ex.: vitor#8614). Links antigos com o token do círculo também são
-- aceitos. Efeitos: entra no chat geral (como todo perfil) E vira amigo
-- mútuo de quem convidou — é essa amizade que libera a localização.
create or replace function public.join_circle_by_token(p_token text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_inviter_id uuid;
  v_global_id uuid;
begin
  if v_uid is null then
    raise exception 'Faça login para aceitar o convite.';
  end if;
  if not public.has_profile(v_uid) then
    raise exception 'Crie seu perfil antes de aceitar o convite.';
  end if;

  select p.id into v_inviter_id
  from public.profiles p
  where p.invite_code = p_token;

  if v_inviter_id is null then
    -- Link antigo: token que ficava no círculo de quem convidou.
    select c.owner_id into v_inviter_id
    from public.circles c
    where c.invite_token = p_token;
  end if;

  if v_inviter_id is null then
    raise exception 'Convite inválido ou expirado.';
  end if;

  v_global_id := public.ensure_global_chat_for(v_uid);
  perform public.ensure_global_chat_for(v_inviter_id);

  if v_inviter_id <> v_uid then
    begin
      insert into public.friendships (requester_id, addressee_id, status)
      values (v_inviter_id, v_uid, 'accepted');
    exception when unique_violation then
      update public.friendships
      set status = 'accepted'
      where (requester_id = v_inviter_id and addressee_id = v_uid)
         or (requester_id = v_uid and addressee_id = v_inviter_id);
    end;
  end if;

  return v_global_id;
end;
$$;

-- Aceitar amizade (adicionar por código): só muda o status para mútuo
-- (libera a localização entre os dois). O chat já é geral para ambos;
-- nenhum círculo novo é criado.
create or replace function public.accept_friendship(p_requester_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Faça login para continuar.';
  end if;

  update public.friendships
  set status = 'accepted'
  where requester_id = p_requester_id
    and addressee_id = v_uid
    and status = 'pending';

  if not found then
    raise exception 'Pedido não encontrado (talvez já tenha sido aceito ou cancelado).';
  end if;

  perform public.ensure_global_chat_for(v_uid);
  perform public.ensure_global_chat_for(p_requester_id);
end;
$$;

-- Adicionar amigo por e-mail (migration-007): devolve só o perfil
-- público de quem tem EXATAMENTE esse e-mail na conta (case-insensitive,
-- com trim). E-mails não são listáveis nem buscáveis em massa, e o
-- e-mail em si nunca é retornado. Só authenticated executa.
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

-- Perfil novo entra automaticamente no chat geral.
create or replace function public.join_global_chat_on_new_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.ensure_global_chat_for(new.id);
  return new;
end;
$$;

drop trigger if exists profiles_join_global_chat on public.profiles;
create trigger profiles_join_global_chat
  after insert on public.profiles
  for each row execute function public.join_global_chat_on_new_profile();

-- Garantia extra para perfis que já existiam (reexecução inclusive):
insert into public.circle_members (circle_id, user_id)
select c.id, p.id
from public.circles c
cross join public.profiles p
where c.is_global
on conflict (circle_id, user_id) do nothing;

-- ----------------------------------------------------------------------------
-- Row Level Security
-- ----------------------------------------------------------------------------

alter table public.profiles       enable row level security;
alter table public.friendships    enable row level security;
alter table public.locations      enable row level security;
alter table public.circles        enable row level security;
alter table public.circle_members enable row level security;
alter table public.messages       enable row level security;
alter table public.contact_emojis enable row level security;

-- profiles: autenticado lê perfis (necessário para achar por código e
-- mostrar nomes no chat/mapa); só cria/edita o próprio. Sem delete.
drop policy if exists "profiles_select_authenticated" on public.profiles;
create policy "profiles_select_authenticated"
  on public.profiles for select
  to authenticated
  using (true);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
  on public.profiles for insert
  to authenticated
  with check (id = auth.uid());

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- friendships: só os envolvidos leem; quem pede cria como 'pending';
-- quem recebe aceita; qualquer envolvido pode apagar (recusar/cancelar/
-- remover amigo — o que corta o acesso à localização na hora).
drop policy if exists "friendships_select_involved" on public.friendships;
create policy "friendships_select_involved"
  on public.friendships for select
  to authenticated
  using (requester_id = auth.uid() or addressee_id = auth.uid());

drop policy if exists "friendships_insert_requester" on public.friendships;
create policy "friendships_insert_requester"
  on public.friendships for insert
  to authenticated
  with check (requester_id = auth.uid() and status = 'pending');

drop policy if exists "friendships_update_addressee_accept" on public.friendships;
create policy "friendships_update_addressee_accept"
  on public.friendships for update
  to authenticated
  using (addressee_id = auth.uid() and status = 'pending')
  with check (addressee_id = auth.uid() and status = 'accepted');

drop policy if exists "friendships_delete_involved" on public.friendships;
create policy "friendships_delete_involved"
  on public.friendships for delete
  to authenticated
  using (requester_id = auth.uid() or addressee_id = auth.uid());

-- Trava extra: aceitar um pedido nunca pode trocar quem são os envolvidos
-- (sem isto, a política de UPDATE permitiria virar "mútuo" de outra pessoa
-- sem o consentimento dela, só mudando o requester_id ao aceitar).
create or replace function public.prevent_friendship_identity_change()
returns trigger
language plpgsql
as $$
begin
  if new.requester_id <> old.requester_id
     or new.addressee_id <> old.addressee_id
     or new.created_at <> old.created_at then
    raise exception 'Não é permitido alterar os envolvidos de uma amizade.';
  end if;
  return new;
end;
$$;

drop trigger if exists friendships_identity_guard on public.friendships;
create trigger friendships_identity_guard
  before update on public.friendships
  for each row execute function public.prevent_friendship_identity_change();

-- locations: A REGRA MÚTUA. Lê a própria, ou a de amigo mútuo que esteja
-- com o compartilhamento ligado. Só o dono escreve/apaga a própria.
drop policy if exists "locations_select_own_or_mutual" on public.locations;
create policy "locations_select_own_or_mutual"
  on public.locations for select
  to authenticated
  using (
    user_id = auth.uid()
    or (
      public.are_mutual_friends(auth.uid(), user_id)
      and exists (
        select 1 from public.profiles p
        where p.id = locations.user_id and p.sharing_enabled = true
      )
    )
  );

drop policy if exists "locations_insert_own" on public.locations;
create policy "locations_insert_own"
  on public.locations for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists "locations_update_own" on public.locations;
create policy "locations_update_own"
  on public.locations for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "locations_delete_own" on public.locations;
create policy "locations_delete_own"
  on public.locations for delete
  to authenticated
  using (user_id = auth.uid());

-- Chat geral: quem tem perfil lê o círculo global, seus membros e as
-- mensagens, e envia como si mesmo — sem precisar de amizade mútua.
-- Sem perfil (só login) ou anon: nada. Não há escrita direta em
-- circles/circle_members pelo cliente: entrada é por trigger/RPC, e
-- remover amigo corta a localização, não tira ninguém do chat geral.
drop policy if exists "circles_select_owner_or_member" on public.circles;
drop policy if exists "circles_insert_own" on public.circles;
drop policy if exists "circles_update_own" on public.circles;
drop policy if exists "circles_delete_own" on public.circles;
drop policy if exists "circles_select_global" on public.circles;
create policy "circles_select_global"
  on public.circles for select
  to authenticated
  using (is_global and public.has_profile(auth.uid()));

drop policy if exists "circle_members_select_member" on public.circle_members;
drop policy if exists "circle_members_insert_owner" on public.circle_members;
drop policy if exists "circle_members_delete_self_or_owner" on public.circle_members;
drop policy if exists "circle_members_select_global" on public.circle_members;
create policy "circle_members_select_global"
  on public.circle_members for select
  to authenticated
  using (
    public.is_global_circle(circle_id)
    and public.has_profile(auth.uid())
  );

drop policy if exists "messages_select_member" on public.messages;
drop policy if exists "messages_insert_member" on public.messages;
drop policy if exists "messages_select_global" on public.messages;
drop policy if exists "messages_insert_global" on public.messages;
create policy "messages_select_global"
  on public.messages for select
  to authenticated
  using (
    public.is_global_circle(circle_id)
    and public.has_profile(auth.uid())
  );
create policy "messages_insert_global"
  on public.messages for insert
  to authenticated
  with check (
    sender_id = auth.uid()
    and public.is_global_circle(circle_id)
    and public.has_profile(auth.uid())
  );

-- contact_emojis: só o dono da escolha lê/escreve os próprios emojis.
drop policy if exists "contact_emojis_select_own" on public.contact_emojis;
create policy "contact_emojis_select_own"
  on public.contact_emojis for select
  to authenticated
  using (owner_id = auth.uid());

drop policy if exists "contact_emojis_insert_own" on public.contact_emojis;
create policy "contact_emojis_insert_own"
  on public.contact_emojis for insert
  to authenticated
  with check (owner_id = auth.uid());

drop policy if exists "contact_emojis_update_own" on public.contact_emojis;
create policy "contact_emojis_update_own"
  on public.contact_emojis for update
  to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists "contact_emojis_delete_own" on public.contact_emojis;
create policy "contact_emojis_delete_own"
  on public.contact_emojis for delete
  to authenticated
  using (owner_id = auth.uid());

-- ----------------------------------------------------------------------------
-- Grants (a anon key sozinha não lê nada: tudo exige login)
-- ----------------------------------------------------------------------------

revoke all on public.profiles, public.friendships, public.locations,
              public.circles, public.circle_members, public.messages,
              public.contact_emojis
  from anon;

grant select, insert, update          on public.profiles       to authenticated;
grant select, insert, update, delete  on public.friendships    to authenticated;
grant select, insert, update, delete  on public.locations      to authenticated;
grant select                          on public.circle_members to authenticated;
grant select, insert                  on public.messages       to authenticated;
grant select, insert, update, delete  on public.contact_emojis to authenticated;

-- circles: SELECT por coluna do chat geral, SEM invite_token (legado) e
-- sem escrita direta — criar/apagar círculo não é ação do cliente.
revoke select, insert, update, delete on public.circles from authenticated;
grant select (id, owner_id, name, is_global, created_at)
  on public.circles to authenticated;

-- Funções: só usuário logado executa as RPCs públicas.
revoke all on function public.are_mutual_friends(uuid, uuid)   from public, anon;
revoke all on function public.is_circle_member(uuid, uuid)     from public, anon;
revoke all on function public.is_circle_owner(uuid, uuid)      from public, anon;
revoke all on function public.is_global_circle(uuid)           from public, anon;
revoke all on function public.has_profile(uuid)                from public, anon;
revoke all on function public.ensure_global_chat_for(uuid)     from public, anon, authenticated;
revoke all on function public.ensure_global_chat()             from public, anon;
revoke all on function public.ensure_my_circle()               from public, anon;
revoke all on function public.ensure_circle_for(uuid)          from public, anon, authenticated;
revoke all on function public.join_circle_by_token(text)       from public, anon;
revoke all on function public.accept_friendship(uuid)          from public, anon;
revoke all on function public.buscar_perfil_por_email(text)    from public, anon;
revoke all on function public.join_global_chat_on_new_profile() from public, anon, authenticated;

grant execute on function public.are_mutual_friends(uuid, uuid) to authenticated;
grant execute on function public.is_circle_member(uuid, uuid)   to authenticated;
grant execute on function public.is_circle_owner(uuid, uuid)    to authenticated;
grant execute on function public.is_global_circle(uuid)         to authenticated;
grant execute on function public.has_profile(uuid)              to authenticated;
grant execute on function public.ensure_global_chat()           to authenticated;
grant execute on function public.ensure_my_circle()             to authenticated;
grant execute on function public.join_circle_by_token(text)     to authenticated;
grant execute on function public.accept_friendship(uuid)        to authenticated;
grant execute on function public.buscar_perfil_por_email(text)  to authenticated;
-- ensure_global_chat_for / ensure_circle_for / trigger: sem grant direto,
-- só rodam de dentro das RPCs e do trigger (SECURITY DEFINER).

-- ----------------------------------------------------------------------------
-- Realtime
-- ----------------------------------------------------------------------------
-- replica identity full: eventos de UPDATE/DELETE carregam a linha antiga,
-- o que o cliente usa para remover pins/pedidos sem nova consulta.

alter table public.locations      replica identity full;
alter table public.messages       replica identity full;
alter table public.friendships    replica identity full;
alter table public.circle_members replica identity full;
alter table public.profiles       replica identity full;
alter table public.contact_emojis replica identity full;

do $$
begin
  alter publication supabase_realtime add table public.locations;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.messages;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.friendships;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.circle_members;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.profiles;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.contact_emojis;
exception when duplicate_object then null;
end $$;

-- ----------------------------------------------------------------------------
-- "Pedir atualização" por notificação (Web Push) — ver migration-004.sql
-- ----------------------------------------------------------------------------
create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- Inscrições de Web Push (uma por aparelho/navegador)
-- ----------------------------------------------------------------------------
create table if not exists public.push_subscriptions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  endpoint   text not null unique,
  p256dh     text not null,
  auth       text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists push_subscriptions_user_idx
  on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;

drop policy if exists "push_subscriptions_select_own" on public.push_subscriptions;
create policy "push_subscriptions_select_own"
  on public.push_subscriptions for select to authenticated
  using (user_id = auth.uid());

drop policy if exists "push_subscriptions_insert_own" on public.push_subscriptions;
create policy "push_subscriptions_insert_own"
  on public.push_subscriptions for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists "push_subscriptions_update_own" on public.push_subscriptions;
create policy "push_subscriptions_update_own"
  on public.push_subscriptions for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "push_subscriptions_delete_own" on public.push_subscriptions;
create policy "push_subscriptions_delete_own"
  on public.push_subscriptions for delete to authenticated
  using (user_id = auth.uid());

revoke all on public.push_subscriptions from anon;
grant select, insert, update, delete on public.push_subscriptions to authenticated;

-- ----------------------------------------------------------------------------
-- Pedidos de atualização (anti-spam da Edge Function; sem acesso do cliente)
-- ----------------------------------------------------------------------------
create table if not exists public.push_requests (
  id           uuid primary key default gen_random_uuid(),
  requester_id uuid not null references public.profiles (id) on delete cascade,
  target_id    uuid not null references public.profiles (id) on delete cascade,
  created_at   timestamptz not null default now()
);

create index if not exists push_requests_pair_created_idx
  on public.push_requests (requester_id, target_id, created_at desc);
create index if not exists push_requests_requester_created_idx
  on public.push_requests (requester_id, created_at desc);

alter table public.push_requests enable row level security;
-- Sem políticas e sem grants: só a service role (Edge Function) acessa.
revoke all on public.push_requests from anon;
revoke all on public.push_requests from authenticated;

-- ----------------------------------------------------------------------------
-- Foto de perfil (bucket `avatars`) — ver migration-005.sql
-- Leitura pública das fotos; enviar/trocar/apagar só o dono, na
-- própria pasta ({user_id}/...). Cliente recorta para 512×512 JPEG.
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- Mídia do chat + figurinhas da conta — ver migration-008.sql
-- Bucket público chat-media (25 MB, imagem/vídeo/áudio), escrita só do
-- dono na própria pasta; tabela stickers só do dono.
-- ----------------------------------------------------------------------------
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

-- Fim. Próximo passo: SETUP.md (Auth → URL Configuration, config.js e a
-- Edge Function pedir-atualizacao com os segredos VAPID).
-- Banco já existente? Rode as migrations que faltarem, em ordem:
-- supabase/migration-002.sql (emojis), supabase/migration-003.sql
-- (chat geral único), supabase/migration-004.sql (notificações),
-- supabase/migration-005.sql (foto de perfil),
-- supabase/migration-006.sql (estado "já tem senha" no perfil) e
-- supabase/migration-007.sql (adicionar amigo por e-mail) e
-- supabase/migration-008.sql (mídia do chat + figurinhas da conta).
