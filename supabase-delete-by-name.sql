begin;

create table if not exists public.esp_review_deleted_archive (
  comment_id uuid primary key references public.esp_review_comments(id),
  original_name text not null,
  original_body text not null,
  deleted_at timestamptz not null default now()
);
alter table public.esp_review_deleted_archive enable row level security;
revoke all on public.esp_review_deleted_archive from public, anon, authenticated;

create or replace function public.esp_review_delete_as(p_id uuid, p_name text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  previous_name text;
  previous_body text;
begin
  if p_id is null or not coalesce(char_length(btrim(p_name)) between 1 and 80,false) then
    return false;
  end if;
  select c.author_name, c.body into previous_name, previous_body
    from public.esp_review_comments c
    where c.id = p_id and c.deleted_at is null
      and lower(btrim(c.author_name)) = lower(btrim(p_name))
    for update;
  if not found then return false; end if;
  insert into public.esp_review_deleted_archive(comment_id, original_name, original_body)
    values (p_id, previous_name, previous_body)
    on conflict(comment_id) do update
      set original_name=excluded.original_name, original_body=excluded.original_body,
          deleted_at=now();
  update public.esp_review_comments
    set deleted_at=now(), author_name='Удалено', body='Комментарий удалён.'
    where id=p_id;
  return true;
end;
$$;

revoke all on function public.esp_review_delete_as(uuid,text) from public, anon, authenticated;
grant execute on function public.esp_review_delete_as(uuid,text) to anon, authenticated;

commit;
