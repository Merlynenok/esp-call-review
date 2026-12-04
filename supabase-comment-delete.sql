begin;

alter table public.esp_review_comments
  add column if not exists deleted_at timestamptz;
grant select (deleted_at) on public.esp_review_comments to anon, authenticated;

create or replace function public.esp_review_deletable()
returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(c.id), array[]::uuid[])
    from public.esp_review_comments c
    where c.deleted_at is null and auth.uid() is not null
      and (c.author_id = auth.uid() or public.esp_review_is_owner());
$$;

create or replace function public.esp_review_delete(p_id uuid)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  account uuid := auth.uid();
begin
  if account is null then raise exception 'Сессия автора недоступна.'; end if;
  update public.esp_review_comments
    set deleted_at = now(), author_name = 'Удалено', body = 'Комментарий удалён.'
    where id = p_id and deleted_at is null
      and (author_id = account or public.esp_review_is_owner());
  return found;
end;
$$;

-- Replies already posted keep their parent. A new reply needs a live parent.
create or replace function public.esp_review_check_reply_parent()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.parent_id is not null then
    perform 1 from public.esp_review_comments c
      where c.id = new.parent_id and c.target_key = new.target_key and c.deleted_at is null
      for share;
    if not found then raise exception 'Исходный комментарий удалён или недоступен.'; end if;
  end if;
  return new;
end;
$$;

drop trigger if exists esp_review_reply_parent on public.esp_review_comments;
create trigger esp_review_reply_parent before insert on public.esp_review_comments
  for each row execute function public.esp_review_check_reply_parent();

revoke all on function public.esp_review_deletable(), public.esp_review_delete(uuid),
  public.esp_review_check_reply_parent() from public, anon, authenticated;
grant execute on function public.esp_review_deletable(), public.esp_review_delete(uuid) to authenticated;

commit;
