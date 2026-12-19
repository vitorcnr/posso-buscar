-- ============================================================================
-- Posso Buscar — migration-003: UM chat geral para todo mundo
-- ============================================================================
-- Decisão de produto: o app é de uso pessoal (só amigos do dono), então o
-- chat é uma única conversa geral. Todo mundo que criar perfil entra
-- automaticamente e pode ler/enviar, mesmo sem amizade mútua com todos.
--
-- O que NÃO muda: localização continua só entre amigos MÚTUOS com o
-- compartilhamento ligado (RLS de public.locations intocada aqui).
-- Convite/amizade continua existindo para liberar a localização mútua.
--
-- Como rodar: cole este arquivo inteiro no SQL Editor do Supabase e Run.
-- Idempotente: pode rodar de novo sem duplicar nem apagar o histórico.
-- Rode ANTES ou JUNTO do deploy do cliente novo.
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Identificar o círculo global (is_global) e consolidar o histórico
-- ----------------------------------------------------------------------------
-- Reaproveita o círculo mais antigo como chat geral (no banco atual é o
-- círculo do Vitor, que já contém a conversa Vitor/bibia após a
-- migration-002), move TODAS as mensagens dos outros círculos para ele,
-- coloca todos os perfis existentes como membros e apaga os demais
-- círculos. Se ainda não houver círculo/perfil, o global nasce quando o
-- primeiro perfil for criado (trigger na seção 3).

alter table public.circles
  add column if not exists is_global boolean not null default false;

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
-- 2. Funções auxiliares e RPCs
-- ----------------------------------------------------------------------------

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

-- ----------------------------------------------------------------------------
-- 3. Perfil novo entra automaticamente no chat geral
-- ----------------------------------------------------------------------------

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
-- 4. RLS do chat geral (localização NÃO muda)
-- ----------------------------------------------------------------------------
-- Quem tem perfil lê/envia no chat geral, sem precisar de amizade mútua.
-- Sem perfil (só login) ou anon: nada. Não há escrita direta em
-- circles/circle_members pelo cliente: entrada é por trigger/RPC.

alter table public.circles        enable row level security;
alter table public.circle_members enable row level security;
alter table public.messages       enable row level security;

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

-- ----------------------------------------------------------------------------
-- 5. Grants e Realtime
-- ----------------------------------------------------------------------------

revoke all on public.circles, public.circle_members, public.messages from anon;

-- circles: leitura por coluna do chat geral, sem invite_token e sem
-- escrita direta (criar/apagar círculo não é mais ação do cliente).
revoke select, insert, update, delete on public.circles from authenticated;
grant select (id, owner_id, name, is_global, created_at)
  on public.circles to authenticated;

-- circle_members: só leitura (entrada/saída não são ações do cliente;
-- remover amigo corta a localização, não tira ninguém do chat geral).
revoke insert, update, delete on public.circle_members from authenticated;
grant select on public.circle_members to authenticated;

grant select, insert on public.messages to authenticated;

revoke all on function public.is_global_circle(uuid)              from public, anon;
revoke all on function public.has_profile(uuid)                   from public, anon;
revoke all on function public.ensure_global_chat_for(uuid)        from public, anon, authenticated;
revoke all on function public.ensure_global_chat()                from public, anon;
revoke all on function public.ensure_my_circle()                  from public, anon;
revoke all on function public.ensure_circle_for(uuid)             from public, anon, authenticated;
revoke all on function public.join_circle_by_token(text)          from public, anon;
revoke all on function public.accept_friendship(uuid)             from public, anon;
revoke all on function public.join_global_chat_on_new_profile()   from public, anon, authenticated;

grant execute on function public.is_global_circle(uuid)    to authenticated;
grant execute on function public.has_profile(uuid)         to authenticated;
grant execute on function public.ensure_global_chat()      to authenticated;
grant execute on function public.ensure_my_circle()        to authenticated;
grant execute on function public.join_circle_by_token(text) to authenticated;
grant execute on function public.accept_friendship(uuid)   to authenticated;
-- ensure_global_chat_for / ensure_circle_for / trigger: sem grant direto,
-- só rodam de dentro das RPCs e do trigger (SECURITY DEFINER).

alter table public.messages       replica identity full;
alter table public.circle_members replica identity full;
alter table public.profiles       replica identity full;

do $$
begin
  alter publication supabase_realtime add table public.messages;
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

-- Fim. Depois disto existe exatamente um chat: o geral, com todo o
-- histórico anterior dentro dele e todo perfil como membro.
