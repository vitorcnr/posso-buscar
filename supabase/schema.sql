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
  -- Compartilhar localização é opt-in: nasce desligado.
  sharing_enabled boolean not null default false,
  precision_mode  text not null default 'precisa'
                    check (precision_mode in ('precisa', 'aproximada', 'pausada')),
  created_at      timestamptz not null default now()
);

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

-- Círculo = grupo de chat de uma pessoa. Quem entra pelo link de convite
-- vira membro do círculo do dono e amigo mútuo do dono (ver RPC abaixo).
create table if not exists public.circles (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references public.profiles (id) on delete cascade,
  name         text not null default 'Meu círculo'
                 check (char_length(btrim(name)) between 1 and 80),
  invite_token text not null unique
                 default replace(gen_random_uuid()::text, '-', ''),
  created_at   timestamptz not null default now()
);

create index if not exists circles_owner_idx on public.circles (owner_id);

create table if not exists public.circle_members (
  circle_id uuid not null references public.circles (id) on delete cascade,
  user_id   uuid not null references public.profiles (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (circle_id, user_id)
);

create index if not exists circle_members_user_idx
  on public.circle_members (user_id);

-- Chat básico: só texto neste MVP (figurinhas sincronizadas ficam para depois).
create table if not exists public.messages (
  id         uuid primary key default gen_random_uuid(),
  circle_id  uuid not null references public.circles (id) on delete cascade,
  sender_id  uuid not null references public.profiles (id) on delete cascade,
  body       text not null check (char_length(btrim(body)) between 1 and 2000),
  created_at timestamptz not null default now()
);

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

-- Garante o círculo padrão de um usuário (uso interno das RPCs).
-- Devolve o id do círculo mais antigo da pessoa, criando se não existir.
create or replace function public.ensure_circle_for(p_user_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_circle_id uuid;
begin
  select c.id into v_circle_id
  from public.circles c
  where c.owner_id = p_user_id
  order by c.created_at asc
  limit 1;

  if v_circle_id is null then
    insert into public.circles (owner_id) values (p_user_id)
    returning id into v_circle_id;
  end if;

  insert into public.circle_members (circle_id, user_id)
  values (v_circle_id, p_user_id)
  on conflict (circle_id, user_id) do nothing;

  return v_circle_id;
end;
$$;

-- ----------------------------------------------------------------------------
-- RPCs chamadas pelo cliente
-- ----------------------------------------------------------------------------

-- Cada usuário tem seu círculo padrão. Devolve id + token de convite
-- (o token não é legível via SELECT comum — ver grants mais abaixo —
-- então o dono o recebe só por esta função).
create or replace function public.ensure_my_circle()
returns table (circle_id uuid, invite_token text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_circle_id uuid;
begin
  if v_uid is null then
    raise exception 'Faça login para continuar.';
  end if;
  if not exists (select 1 from public.profiles p where p.id = v_uid) then
    raise exception 'Crie seu perfil antes de continuar.';
  end if;

  v_circle_id := public.ensure_circle_for(v_uid);

  return query
    select c.id, c.invite_token
    from public.circles c
    where c.id = v_circle_id and c.owner_id = v_uid;
end;
$$;

-- Entrar num círculo pelo link de convite (?convite=TOKEN).
-- Efeitos: vira membro do círculo E amigo mútuo do dono do círculo.
-- Não cria amizade com os outros membros: localização continua só entre
-- pares mútuos, mesmo dentro do mesmo chat.
create or replace function public.join_circle_by_token(p_token text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_circle public.circles%rowtype;
begin
  if v_uid is null then
    raise exception 'Faça login para entrar no círculo.';
  end if;
  if not exists (select 1 from public.profiles p where p.id = v_uid) then
    raise exception 'Crie seu perfil antes de entrar no círculo.';
  end if;

  select * into v_circle
  from public.circles c
  where c.invite_token = p_token;

  if not found then
    raise exception 'Convite inválido ou expirado.';
  end if;

  insert into public.circle_members (circle_id, user_id)
  values (v_circle.id, v_circle.owner_id)
  on conflict (circle_id, user_id) do nothing;

  insert into public.circle_members (circle_id, user_id)
  values (v_circle.id, v_uid)
  on conflict (circle_id, user_id) do nothing;

  if v_circle.owner_id <> v_uid then
    -- Cria a amizade já aceita com o dono, ou aceita a que já existia.
    begin
      insert into public.friendships (requester_id, addressee_id, status)
      values (v_circle.owner_id, v_uid, 'accepted');
    exception when unique_violation then
      update public.friendships
      set status = 'accepted'
      where (requester_id = v_circle.owner_id and addressee_id = v_uid)
         or (requester_id = v_uid and addressee_id = v_circle.owner_id);
    end;
  end if;

  return v_circle.id;
end;
$$;

-- Aceitar um pedido de amizade recebido (fluxo "adicionar por código").
-- UM círculo só: quem aceita entra no círculo de quem convidou. (Antes
-- cada um entrava no círculo do outro e a conversa se dividia entre dois
-- círculos idênticos — ver supabase/migration-002.sql.)
create or replace function public.accept_friendship(p_requester_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_circle uuid;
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

  v_circle := public.ensure_circle_for(p_requester_id);

  insert into public.circle_members (circle_id, user_id)
  values (v_circle, v_uid)
  on conflict (circle_id, user_id) do nothing;
end;
$$;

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

-- circles: dono cria; dono e membros leem (sem o invite_token — grants
-- por coluna abaixo); dono edita/apaga o próprio.
drop policy if exists "circles_select_owner_or_member" on public.circles;
create policy "circles_select_owner_or_member"
  on public.circles for select
  to authenticated
  using (owner_id = auth.uid() or public.is_circle_member(id, auth.uid()));

drop policy if exists "circles_insert_own" on public.circles;
create policy "circles_insert_own"
  on public.circles for insert
  to authenticated
  with check (owner_id = auth.uid());

drop policy if exists "circles_update_own" on public.circles;
create policy "circles_update_own"
  on public.circles for update
  to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists "circles_delete_own" on public.circles;
create policy "circles_delete_own"
  on public.circles for delete
  to authenticated
  using (owner_id = auth.uid());

-- circle_members: membro lê os membros do seu círculo. Entrar pelo link
-- de convite é via RPC (join_circle_by_token). Inserção direta só para:
-- o dono se colocar no próprio círculo, ou o dono adicionar amigo mútuo.
-- Sair = apagar a própria linha; dono também pode remover membros.
drop policy if exists "circle_members_select_member" on public.circle_members;
create policy "circle_members_select_member"
  on public.circle_members for select
  to authenticated
  using (public.is_circle_member(circle_id, auth.uid()));

drop policy if exists "circle_members_insert_owner" on public.circle_members;
create policy "circle_members_insert_owner"
  on public.circle_members for insert
  to authenticated
  with check (
    public.is_circle_owner(circle_id, auth.uid())
    and (user_id = auth.uid()
         or public.are_mutual_friends(auth.uid(), user_id))
  );

drop policy if exists "circle_members_delete_self_or_owner" on public.circle_members;
create policy "circle_members_delete_self_or_owner"
  on public.circle_members for delete
  to authenticated
  using (user_id = auth.uid()
         or public.is_circle_owner(circle_id, auth.uid()));

-- messages: só membros leem; só membros enviam, como si mesmos.
-- Sem update/delete neste MVP.
drop policy if exists "messages_select_member" on public.messages;
create policy "messages_select_member"
  on public.messages for select
  to authenticated
  using (public.is_circle_member(circle_id, auth.uid()));

drop policy if exists "messages_insert_member" on public.messages;
create policy "messages_insert_member"
  on public.messages for insert
  to authenticated
  with check (sender_id = auth.uid()
              and public.is_circle_member(circle_id, auth.uid()));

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
grant select, insert, delete          on public.circle_members to authenticated;
grant select, insert                  on public.messages       to authenticated;
grant select, insert, update, delete  on public.contact_emojis to authenticated;

-- circles: SELECT por coluna, SEM invite_token. Assim, mesmo um membro do
-- círculo não consegue ler o token e convidar gente por conta própria;
-- o dono recebe o token pela RPC ensure_my_circle().
revoke select on public.circles from authenticated;
grant select (id, owner_id, name, created_at) on public.circles to authenticated;
grant insert, update, delete on public.circles to authenticated;

-- Funções: só usuário logado executa as RPCs públicas.
revoke all on function public.are_mutual_friends(uuid, uuid)   from public, anon;
revoke all on function public.is_circle_member(uuid, uuid)     from public, anon;
revoke all on function public.is_circle_owner(uuid, uuid)      from public, anon;
revoke all on function public.ensure_circle_for(uuid)          from public, anon, authenticated;
revoke all on function public.ensure_my_circle()               from public, anon;
revoke all on function public.join_circle_by_token(text)       from public, anon;
revoke all on function public.accept_friendship(uuid)          from public, anon;

grant execute on function public.are_mutual_friends(uuid, uuid) to authenticated;
grant execute on function public.is_circle_member(uuid, uuid)   to authenticated;
grant execute on function public.is_circle_owner(uuid, uuid)    to authenticated;
grant execute on function public.ensure_my_circle()             to authenticated;
grant execute on function public.join_circle_by_token(text)     to authenticated;
grant execute on function public.accept_friendship(uuid)        to authenticated;
-- ensure_circle_for fica sem grant: só é chamada de dentro das outras RPCs.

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

-- Fim. Próximo passo: SETUP.md (Auth → URL Configuration e config.js).
-- Banco já existente (criado antes dos ajustes)? Rode também
-- supabase/migration-002.sql (emojis + mescla de círculos duplicados).
