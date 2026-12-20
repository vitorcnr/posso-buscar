-- ============================================================================
-- Posso Buscar — migration-004: "pedir atualização" por notificação (Web Push)
-- ============================================================================
-- Cole este arquivo inteiro no SQL Editor do Supabase e clique em "Run".
-- Idempotente: pode rodar de novo sem quebrar.
--
-- O que ela cria:
--   1. push_subscriptions — inscrição de notificação de cada aparelho.
--      Cada pessoa só lê/escreve/apaga as PRÓPRIAS inscrições (RLS).
--      Quem envia a notificação é a Edge Function pedir-atualizacao,
--      com service role (ignora RLS) depois de conferir amizade mútua
--      e compartilhamento ligado.
--   2. push_requests — registro dos pedidos, só para o limite de
--      frequência (anti-spam) da Edge Function. Nenhum cliente lê ou
--      escreve aqui: RLS ligada sem políticas + sem grants.
--
-- Regra central continua a mesma: localização só entre amigos mútuos
-- com compartilhamento ligado. A notificação NÃO carrega coordenadas;
-- ela só pede para a pessoa abrir o app, e aí a posição atualiza pelo
-- caminho normal (tabela locations, com RLS).
-- ============================================================================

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
