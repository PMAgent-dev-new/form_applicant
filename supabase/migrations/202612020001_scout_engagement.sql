begin;
alter table public.scout_messages add column tracking_version text;
create index scout_messages_activity on public.scout_messages((coalesce(sent_at,created_at)),id);
create table public.scout_engagement_daily (
 message_id uuid not null references public.scout_messages(id),
 kind text not null check(kind in ('open','click','visit')),
 day date not null,
 automated boolean not null default false,
 events integer not null default 1 check(events between 1 and 1000),
 first_at timestamptz not null default now(), last_at timestamptz not null default now(),
 primary key(message_id,kind,day,automated)
);
alter table public.scout_engagement_daily enable row level security;
revoke all on public.scout_engagement_daily from public,anon,authenticated;
grant select,insert,update on public.scout_engagement_daily to service_role;

create function public.scout_record_engagement(p_message uuid,p_kind text,p_automated boolean)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if p_kind not in ('open','click','visit') or p_automated is null then return false; end if;
 if not exists(select 1 from scout_messages where id=p_message and tracking_version='scout-engagement-v1'
 and status in ('accepted','sending','unknown') and sent_at between now()-interval '90 days' and now()) then return false; end if;
 insert into scout_engagement_daily(message_id,kind,day,automated)
 values(p_message,p_kind,(now() at time zone 'Asia/Tokyo')::date,p_automated)
 on conflict(message_id,kind,day,automated) do update set events=least(scout_engagement_daily.events+1,1000),last_at=now();
 return true;
end $$;
revoke all on function public.scout_record_engagement(uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.scout_record_engagement(uuid,text,boolean) to service_role;

create function public.scout_update_outcome(p_id uuid,p_staff uuid,p_outcome text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare prior text;
begin
 if p_outcome not in ('none','replied','meeting','declined') then return false; end if;
 if not exists(select 1 from scout_staff where id=p_staff and active) then return false; end if;
 select outcome into prior from scout_messages where id=p_id and status='accepted' for update;
 if not found then return false; end if;
 update scout_messages set outcome=p_outcome where id=p_id;
 insert into scout_audit(staff_id,message_id,event,detail) values(p_staff,p_id,'outcome_updated',jsonb_build_object('before',prior,'outcome',p_outcome));
 return true;
end $$;
revoke all on function public.scout_update_outcome(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.scout_update_outcome(uuid,uuid,text) to service_role;

create function public.scout_analytics(p_from timestamptz,p_until timestamptz,p_job text default null,p_staff uuid default null,p_batch uuid default null)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare result jsonb;
begin
 if p_from is null or p_until is null or p_until<=p_from or p_until-p_from>interval '366 days' then raise exception 'invalid period'; end if;
 with filtered as materialized (
 select m.*,coalesce(m.sent_at,m.created_at) as activity_at,s.display_name as staff_name from scout_messages m join scout_staff s on s.id=m.staff_id
 where coalesce(m.sent_at,m.created_at)>=p_from and coalesce(m.sent_at,m.created_at)<p_until
 and(p_job is null or m.job_id=p_job) and(p_staff is null or m.staff_id=p_staff) and(p_batch is null or m.batch_id=p_batch)
 ), engagement as (
 select e.message_id,
 coalesce(sum(e.events) filter(where kind='open' and not automated),0) as opens,
 coalesce(sum(e.events) filter(where kind='click' and not automated),0) as clicks,
 coalesce(sum(e.events) filter(where kind='visit' and not automated),0) as visits,
 coalesce(sum(e.events) filter(where automated),0) as automated
 from scout_engagement_daily e join filtered m on m.id=e.message_id group by e.message_id
 ), apps as (
 select m.id as message_id,count(distinct(s.source,s.submission_id)) as applications
 from filtered m join submissions s on coalesce(s.context#>>'{utm,content}',s.context#>>'{utm,utm_content}')=m.id::text
 where m.status='accepted' and s.kind='application'
 and s.source in ('jobmadley/submit-application','form_applicant/applicants')
 and coalesce(s.context#>>'{utm,source}',s.context#>>'{utm,utm_source}')='ridejob_scout'
 and coalesce(s.context#>>'{utm,medium}',s.context#>>'{utm,utm_medium}')='email'
 and coalesce(s.context#>>'{utm,campaign}',s.context#>>'{utm,utm_campaign}')='pma_scout'
 and s.received_at>=m.sent_at and s.received_at<=m.sent_at+interval '30 days'
 and s.outcome->>'http_status'~'^2[0-9][0-9]$'
 and coalesce(s.applicant->>'is_test','false')<>'true' and coalesce(s.context->>'test_mode','false')<>'true'
 and coalesce(s.outcome->>'excluded_from_applications','false')<>'true'
 and lower(btrim(s.applicant->>'email'))=m.email
 and coalesce(s.applicant#>>'{job,id}',s.applicant->>'applied_job_id')=m.job_id
 group by m.id
 ), stops as (
 select distinct message_id from scout_audit where event='unsubscribed'
 ), metrics as materialized (
 select m.*,coalesce(e.opens,0) as opens,coalesce(e.clicks,0) as clicks,coalesce(e.visits,0) as visits,coalesce(e.automated,0) as automated,
 coalesce(a.applications,0) as applications,st.message_id is not null as stopped
 from filtered m left join engagement e on e.message_id=m.id left join apps a on a.message_id=m.id left join stops st on st.message_id=m.id
 ), summary as (select count(*) as messages,
 count(distinct email) filter(where status='accepted') as recipients,
 count(*) filter(where status='draft') as drafts,
 count(*) filter(where status='accepted') as accepted,
 count(*) filter(where status='unknown') as unknown,
 count(*) filter(where status='sending') as sending,
 count(*) filter(where status='accepted' and tracking_version='scout-engagement-v1') as measurable,
 count(*) filter(where status='accepted' and opens>0) as opened,
 count(*) filter(where status='accepted' and clicks>0) as clicked,
 count(*) filter(where status='accepted' and visits>0) as visited,
 coalesce(sum(opens) filter(where status='accepted'),0) as open_requests,
 coalesce(sum(clicks) filter(where status='accepted'),0) as click_requests,
 coalesce(sum(visits) filter(where status='accepted'),0) as visit_requests,
 coalesce(sum(automated) filter(where status='accepted'),0) as automated_requests,
 count(*) filter(where status='accepted' and outcome='replied') as replied,
 count(*) filter(where status='accepted' and outcome='meeting') as meeting,
 count(*) filter(where status='accepted' and outcome='declined') as declined,
 count(distinct email) filter(where stopped) as stopped,
 coalesce(sum(applications),0) as applications from metrics),
 by_job as (select job_id,max(job_snapshot->>'company') as company,count(*) as messages,
 count(distinct email) filter(where status='accepted') as recipients,
 count(*) filter(where status='draft') as drafts,
 count(*) filter(where status='accepted') as accepted,
 count(*) filter(where status='unknown') as unknown,
 count(*) filter(where status='sending') as sending,
 count(*) filter(where status='accepted' and tracking_version='scout-engagement-v1') as measurable,
 count(*) filter(where status='accepted' and opens>0) as opened,
 count(*) filter(where status='accepted' and clicks>0) as clicked,
 count(*) filter(where status='accepted' and visits>0) as visited,
 coalesce(sum(opens) filter(where status='accepted'),0) as open_requests,
 coalesce(sum(clicks) filter(where status='accepted'),0) as click_requests,
 coalesce(sum(visits) filter(where status='accepted'),0) as visit_requests,
 coalesce(sum(automated) filter(where status='accepted'),0) as automated_requests,
 count(*) filter(where status='accepted' and outcome='replied') as replied,
 count(*) filter(where status='accepted' and outcome='meeting') as meeting,
 count(*) filter(where status='accepted' and outcome='declined') as declined,
 count(distinct email) filter(where stopped) as stopped,
 coalesce(sum(applications),0) as applications from metrics group by job_id),
 by_staff as (select staff_id,max(staff_name) as name,count(*) as messages,
 count(distinct email) filter(where status='accepted') as recipients,
 count(*) filter(where status='draft') as drafts,
 count(*) filter(where status='accepted') as accepted,
 count(*) filter(where status='unknown') as unknown,
 count(*) filter(where status='sending') as sending,
 count(*) filter(where status='accepted' and tracking_version='scout-engagement-v1') as measurable,
 count(*) filter(where status='accepted' and opens>0) as opened,
 count(*) filter(where status='accepted' and clicks>0) as clicked,
 count(*) filter(where status='accepted' and visits>0) as visited,
 coalesce(sum(opens) filter(where status='accepted'),0) as open_requests,
 coalesce(sum(clicks) filter(where status='accepted'),0) as click_requests,
 coalesce(sum(visits) filter(where status='accepted'),0) as visit_requests,
 coalesce(sum(automated) filter(where status='accepted'),0) as automated_requests,
 count(*) filter(where status='accepted' and outcome='replied') as replied,
 count(*) filter(where status='accepted' and outcome='meeting') as meeting,
 count(*) filter(where status='accepted' and outcome='declined') as declined,
 count(distinct email) filter(where stopped) as stopped,
 coalesce(sum(applications),0) as applications from metrics group by staff_id),
 by_batch as (select batch_id,min(activity_at) as started_at,count(*) as messages,
 count(distinct email) filter(where status='accepted') as recipients,
 count(*) filter(where status='draft') as drafts,
 count(*) filter(where status='accepted') as accepted,
 count(*) filter(where status='unknown') as unknown,
 count(*) filter(where status='sending') as sending,
 count(*) filter(where status='accepted' and tracking_version='scout-engagement-v1') as measurable,
 count(*) filter(where status='accepted' and opens>0) as opened,
 count(*) filter(where status='accepted' and clicks>0) as clicked,
 count(*) filter(where status='accepted' and visits>0) as visited,
 coalesce(sum(opens) filter(where status='accepted'),0) as open_requests,
 coalesce(sum(clicks) filter(where status='accepted'),0) as click_requests,
 coalesce(sum(visits) filter(where status='accepted'),0) as visit_requests,
 coalesce(sum(automated) filter(where status='accepted'),0) as automated_requests,
 count(*) filter(where status='accepted' and outcome='replied') as replied,
 count(*) filter(where status='accepted' and outcome='meeting') as meeting,
 count(*) filter(where status='accepted' and outcome='declined') as declined,
 count(distinct email) filter(where stopped) as stopped,
 coalesce(sum(applications),0) as applications from metrics group by batch_id),
 by_day as (select (activity_at at time zone 'Asia/Tokyo')::date as day,count(*) as messages,
 count(distinct email) filter(where status='accepted') as recipients,
 count(*) filter(where status='draft') as drafts,
 count(*) filter(where status='accepted') as accepted,
 count(*) filter(where status='unknown') as unknown,
 count(*) filter(where status='sending') as sending,
 count(*) filter(where status='accepted' and tracking_version='scout-engagement-v1') as measurable,
 count(*) filter(where status='accepted' and opens>0) as opened,
 count(*) filter(where status='accepted' and clicks>0) as clicked,
 count(*) filter(where status='accepted' and visits>0) as visited,
 coalesce(sum(opens) filter(where status='accepted'),0) as open_requests,
 coalesce(sum(clicks) filter(where status='accepted'),0) as click_requests,
 coalesce(sum(visits) filter(where status='accepted'),0) as visit_requests,
 coalesce(sum(automated) filter(where status='accepted'),0) as automated_requests,
 count(*) filter(where status='accepted' and outcome='replied') as replied,
 count(*) filter(where status='accepted' and outcome='meeting') as meeting,
 count(*) filter(where status='accepted' and outcome='declined') as declined,
 count(distinct email) filter(where stopped) as stopped,
 coalesce(sum(applications),0) as applications from metrics group by (activity_at at time zone 'Asia/Tokyo')::date)
 select jsonb_build_object('summary',(select to_jsonb(summary) from summary),
 'byJob',coalesce((select jsonb_agg(to_jsonb(by_job) order by accepted desc,job_id) from by_job),'[]'::jsonb),
 'byStaff',coalesce((select jsonb_agg(to_jsonb(by_staff) order by accepted desc,staff_id) from by_staff),'[]'::jsonb),
 'byBatch',coalesce((select jsonb_agg(to_jsonb(by_batch) order by started_at desc) from by_batch),'[]'::jsonb),
 'byDay',coalesce((select jsonb_agg(to_jsonb(by_day) order by day) from by_day),'[]'::jsonb),
 'pendingStopSync',(select count(*) from scout_suppressions where lark_synced_at is null),'checkedAt',now()) into result;
 return result;
end $$;
revoke all on function public.scout_analytics(timestamptz,timestamptz,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.scout_analytics(timestamptz,timestamptz,text,uuid,uuid) to service_role;
commit;
