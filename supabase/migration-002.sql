-- ============================================================================
-- Posso Buscar — migration-002 (ajustes de uso real)
-- ============================================================================
-- Cole este arquivo inteiro no SQL Editor do Supabase e clique em "Run".
-- Idempotente: pode rodar de novo sem quebrar.
--
-- O que ela faz:
--   1. Emojis: profiles.emoji (meu emoji) + tabela contact_emojis
--      (emoji que EU escolhi para cada contato; só eu leio/escrevo).
--   2. Chat unificado: aceitar amizade coloca os dois em UM círculo só
--      (o de quem convidou), em vez de cada um no círculo do outro —
--      era isso que dividia a conversa em dois círculos idênticos.
--   3. Mescla círculos duplicados existentes com EXATAMENTE os mesmos
--      membros: mensagens e membros vão para o círculo mais antigo e o
--      duplicado é apagado. Assim mensagens antigas divididas (ex.: um
--      "oii" que caiu no círculo da outra pessoa) voltam para a mesma
--      conversa e ficam visíveis para todos os membros.
--   4. Garante que todo par de amigos mútuos compartilhe pelo menos um
--      círculo (o de quem fez o pedido de amizade).
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Emojis
-- ----------------------------------------------------------------------------

alter table public.profiles
  add column if not exists emoji text
  check (emoji is null or char_length(emoji) between 1 and 16);

-- Emoji que o dono da escolha atribuiu a um contato. Privado: só o
-- owner_id lê/escreve as próprias escolhas (ninguém vê como você
-- apelidou os outros).
create table if not exists public.contact_emojis (
  owner_id   uuid not null references public.profiles (id) on delete cascade,
  contact_id uuid not null references public.profiles (id) on delete cascade,
  emoji      text not null check (char_length(emoji) between 1 and 16),
  created_at timestamptz not null default now(),
  primary key (owner_id, contact_id),
  check (owner_id <> contact_id)
);

alter table public.contact_emojis enable row level security;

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

revoke all on public.contact_emojis from anon;
grant select, insert, update, delete on public.contact_emojis to authenticated;

alter table public.contact_emojis replica identity full;

do $$
begin
  alter publication supabase_realtime add table public.contact_emojis;
exception when duplicate_object then null;
end $$;

-- ----------------------------------------------------------------------------
-- 2. Aceitar amizade = UM círculo só (o de quem convidou)
-- ----------------------------------------------------------------------------
-- Antes: cada um entrava no círculo do outro, criando dois círculos com
-- os mesmos membros e dividindo as mensagens entre eles.
-- Agora: quem aceita entra no círculo de quem fez o pedido. Quem entra
-- por link de convite já caía no círculo do dono (join_circle_by_token
-- não muda).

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

  -- Um círculo só: o de quem convidou, com os dois dentro.
  v_circle := public.ensure_circle_for(p_requester_id);

  insert into public.circle_members (circle_id, user_id)
  values (v_circle, v_uid)
  on conflict (circle_id, user_id) do nothing;
end;
$$;

revoke all on function public.accept_friendship(uuid) from public, anon;
grant execute on function public.accept_friendship(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- 3. Mesclar círculos duplicados (mesmos membros) já existentes
-- ----------------------------------------------------------------------------
-- Para cada grupo de círculos com o conjunto de membros idêntico, mantém
-- o mais antigo, move as mensagens dos outros para ele e apaga os
-- duplicados. Rodar de novo não faz nada (não sobram duplicados).

do $$
declare
  v_keep uuid;
  v_dup  uuid;
begin
  loop
    -- Acha um par (manter, duplicado) com membros idênticos.
    select keep.id, dup.id
      into v_keep, v_dup
    from public.circles keep
    join public.circles dup
      on dup.id <> keep.id
     and dup.created_at >= keep.created_at
     -- mesmo conjunto de membros, nos dois sentidos
     and not exists (
           select 1 from public.circle_members km
           where km.circle_id = keep.id
             and not exists (select 1 from public.circle_members dm
                             where dm.circle_id = dup.id
                               and dm.user_id = km.user_id))
     and not exists (
           select 1 from public.circle_members dm
           where dm.circle_id = dup.id
             and not exists (select 1 from public.circle_members km
                             where km.circle_id = keep.id
                               and km.user_id = dm.user_id))
     -- desempate determinístico quando created_at é igual
     and (dup.created_at > keep.created_at or dup.id > keep.id)
    order by keep.created_at asc, dup.created_at asc
    limit 1;

    exit when v_dup is null;

    -- Move as mensagens do duplicado para o círculo mantido.
    update public.messages
    set circle_id = v_keep
    where circle_id = v_dup;

    -- Membros já são os mesmos; apagar o círculo duplicado remove as
    -- linhas de circle_members dele em cascata, sem afetar o mantido.
    delete from public.circles where id = v_dup;

    v_keep := null;
    v_dup := null;
  end loop;
end $$;

-- ----------------------------------------------------------------------------
-- 4. Todo par mútuo compartilha pelo menos um círculo
-- ----------------------------------------------------------------------------
-- Para amizades aceitas antigas que por algum motivo não dividem círculo
-- nenhum: coloca os dois no círculo de quem fez o pedido.

do $$
declare
  f record;
  v_circle uuid;
begin
  for f in
    select requester_id, addressee_id
    from public.friendships
    where status = 'accepted'
  loop
    if not exists (
      select 1
      from public.circle_members m1
      join public.circle_members m2 on m2.circle_id = m1.circle_id
      where m1.user_id = f.requester_id
        and m2.user_id = f.addressee_id
    ) then
      v_circle := public.ensure_circle_for(f.requester_id);
      insert into public.circle_members (circle_id, user_id)
      values (v_circle, f.addressee_id)
      on conflict (circle_id, user_id) do nothing;
    end if;
  end loop;
end $$;

-- Fim da migration-002.
