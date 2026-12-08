-- PicFinder: tables for saved collections. Run once in Supabase > SQL Editor > New query > Run.
-- Safe to run again (it will not delete anything).

create table if not exists public.collections (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 30),
  created_at  timestamptz not null default now()
);
create unique index if not exists collections_user_name_uq on public.collections (user_id, lower(name));

create table if not exists public.collection_items (
  id            bigint generated always as identity primary key,
  collection_id uuid not null references public.collections(id) on delete cascade,
  user_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  pic_id        text not null check (pic_id ~ '^([0-9]{1,12}|ov_[0-9a-f-]{36})$'),
  tags          text not null default '' check (char_length(tags) <= 300),
  added_at      timestamptz not null default now(),
  unique (collection_id, pic_id)
);
create index if not exists collection_items_col_idx on public.collection_items (collection_id);

-- Limits: 20 collections per person, 30 pictures per collection.
create or replace function public.pf_limit_collections() returns trigger language plpgsql as $$
begin
  if (select count(*) from public.collections where user_id = new.user_id) >= 20 then
    raise exception 'limit_collections';
  end if;
  return new;
end $$;
drop trigger if exists pf_limit_collections on public.collections;
create trigger pf_limit_collections before insert on public.collections
  for each row execute function public.pf_limit_collections();

create or replace function public.pf_limit_items() returns trigger language plpgsql as $$
begin
  if (select count(*) from public.collection_items where collection_id = new.collection_id) >= 30 then
    raise exception 'limit_items';
  end if;
  return new;
end $$;
drop trigger if exists pf_limit_items on public.collection_items;
create trigger pf_limit_items before insert on public.collection_items
  for each row execute function public.pf_limit_items();

-- Privacy: each person can only ever see and change their OWN rows.
alter table public.collections      enable row level security;
alter table public.collection_items enable row level security;

drop policy if exists "own collections" on public.collections;
create policy "own collections" on public.collections for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "own items" on public.collection_items;
create policy "own items" on public.collection_items for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and exists (
    select 1 from public.collections c where c.id = collection_id and c.user_id = auth.uid()));

revoke all on public.collections, public.collection_items from anon;
grant select, insert, update, delete on public.collections, public.collection_items to authenticated;
