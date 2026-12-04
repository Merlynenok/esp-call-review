begin;

create table if not exists public.esp_review_comments (
  id uuid primary key default gen_random_uuid(),
  target_key text not null check (target_key ~ '^(arrow|block)-[0-9]{3,8}$'),
  parent_id uuid,
  author_id uuid not null references auth.users(id),
  author_name text not null check (char_length(btrim(author_name)) between 1 and 80),
  body text not null check (char_length(btrim(body)) between 1 and 2500),
  created_at timestamptz not null default now(),
  unique (id, target_key),
  foreign key (parent_id, target_key) references public.esp_review_comments(id, target_key)
);
create index if not exists esp_review_comments_order on public.esp_review_comments(created_at, id);
create index if not exists esp_review_comments_author on public.esp_review_comments(author_id, created_at desc);

create table if not exists public.esp_review_owners (
  user_id uuid primary key references auth.users(id) on delete cascade
);
create table if not exists public.esp_review_visits (
  id uuid primary key,
  viewed_at timestamptz not null default now(),
  signed_in boolean not null
);
create index if not exists esp_review_visits_order on public.esp_review_visits(viewed_at desc, id desc);

alter table public.esp_review_comments enable row level security;
alter table public.esp_review_owners enable row level security;
alter table public.esp_review_visits enable row level security;

revoke all on public.esp_review_comments, public.esp_review_owners, public.esp_review_visits from public, anon, authenticated;
grant select (id,target_key,parent_id,author_name,body,created_at)
  on public.esp_review_comments to anon, authenticated;

drop policy if exists esp_review_comments_public_read on public.esp_review_comments;
create policy esp_review_comments_public_read on public.esp_review_comments
  for select to anon, authenticated using (true);

create or replace function public.esp_review_post(p_target text, p_parent uuid, p_name text, p_body text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  account uuid := auth.uid();
  new_id uuid;
begin
  if account is null then raise exception 'Войди, чтобы оставить комментарий.'; end if;
  if p_target is null or p_target !~ '^(arrow|block)-[0-9]{3,8}$'
     or not coalesce(char_length(btrim(p_name)) between 1 and 80,false)
     or not coalesce(char_length(btrim(p_body)) between 1 and 2500,false) then
    raise exception 'Проверь элемент схемы, имя автора и текст комментария.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(account::text,0));
  if (select count(*) from public.esp_review_comments
       where author_id=account and created_at > now() - interval '1 minute') >= 10 then
    raise exception 'Подожди минуту перед следующим комментарием.';
  end if;
  insert into public.esp_review_comments(target_key,parent_id,author_id,author_name,body)
    values (p_target,p_parent,account,btrim(p_name),btrim(p_body)) returning id into new_id;
  return new_id;
end;
$$;

create or replace function public.esp_review_record_visit(p_visit uuid)
returns void language sql security definer set search_path = '' as $$
  insert into public.esp_review_visits(id, signed_in)
    values(p_visit, auth.uid() is not null)
    on conflict(id) do nothing;
$$;

create or replace function public.esp_review_is_owner()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.esp_review_owners where user_id=auth.uid());
$$;

create or replace function public.esp_review_visit_history(p_before timestamptz, p_before_id uuid)
returns table(id uuid, viewed_at timestamptz, signed_in boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.esp_review_is_owner() then raise exception 'История доступна владельцу.'; end if;
  return query select v.id,v.viewed_at,v.signed_in
    from public.esp_review_visits v
    where p_before is null or (v.viewed_at,v.id) < (p_before,p_before_id)
    order by v.viewed_at desc,v.id desc limit 100;
end;
$$;

revoke all on function public.esp_review_post(text,uuid,text,text),
  public.esp_review_record_visit(uuid), public.esp_review_is_owner(),
  public.esp_review_visit_history(timestamptz,uuid) from public, anon, authenticated;
grant execute on function public.esp_review_post(text,uuid,text,text),
  public.esp_review_is_owner(), public.esp_review_visit_history(timestamptz,uuid) to authenticated;
grant execute on function public.esp_review_record_visit(uuid) to anon, authenticated;

commit;

-- После первого входа владельца: взять UUID пользователя из Authentication → Users
-- и выполнить отдельно в SQL Editor:
-- insert into public.esp_review_owners(user_id) values ('UUID_ВЛАДЕЛЬЦА');
