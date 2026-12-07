-- スカウトとメルマガを用途別に分離。接触ロックは共通、停止はメール/SMS別。
begin;
alter table scout_proposals add column delivery_kind text not null default 'scout' check(delivery_kind in ('scout','newsletter')),
 add column newsletter_config jsonb, alter column job_snapshot drop not null;
alter table scout_proposals add constraint proposal_content_valid check (
 (delivery_kind='scout' and job_snapshot is not null and newsletter_config is null) or
 (delivery_kind='newsletter' and newsletter_config is not null and jsonb_typeof(newsletter_config)='object' and coalesce(newsletter_config->>'channel','') in ('email','sms') and length(coalesce(newsletter_config->>'title','')) between 1 and 100));
alter table scout_proposals add unique(id,staff_id,delivery_kind);
alter table scout_batches add column delivery_kind text not null default 'scout' check(delivery_kind in ('scout','newsletter')),
 add column delivery_channel text not null default 'email' check(delivery_channel in ('email','sms')),
 add column label text check(length(label)<=100);
alter table scout_batches add unique(id,staff_id,delivery_kind,delivery_channel);
alter table scout_batches add constraint batch_proposal_kind foreign key(proposal_id,staff_id,delivery_kind) references scout_proposals(id,staff_id,delivery_kind);
alter table scout_messages add column delivery_kind text not null default 'scout' check(delivery_kind in ('scout','newsletter')),
 add column delivery_channel text not null default 'email' check(delivery_channel in ('email','sms')),
 add column phone text, add column recipient_key text, add column sms_estimate jsonb, add column delivery_result jsonb,
 alter column job_id drop not null, alter column job_snapshot drop not null;
update scout_messages set recipient_key='email:'||encode(sha256(convert_to(lower(btrim(email)),'UTF8')),'hex');
alter table scout_messages alter column recipient_key set not null;
alter table scout_messages drop constraint scout_messages_contact_keys_check;
alter table scout_messages add check(cardinality(contact_keys) between 1 and 3);
alter table scout_messages add check ((delivery_kind='newsletter') or (delivery_channel='email' and job_id is not null and job_snapshot is not null));
alter table scout_messages add check ((job_id is null and job_snapshot is null and job_picks is null) or (job_id is not null and job_snapshot is not null and coalesce(job_snapshot->>'id','')=job_id));
alter table scout_messages add check(delivery_channel='email' or (phone is not null and phone ~ '^0[789]0[0-9]{8}$' and sms_estimate is not null));
alter table scout_messages add constraint message_batch_kind foreign key(batch_id,staff_id,delivery_kind,delivery_channel) references scout_batches(id,staff_id,delivery_kind,delivery_channel);
alter table scout_unsubscribe_tokens add column delivery_channel text not null default 'email' check(delivery_channel in ('email','sms')), add column phone text;

-- 旧バージョンのAPIが新しい列を省略してもメールとして安全に記録する。
create function scout_delivery_defaults() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 new.delivery_kind:=coalesce(new.delivery_kind,'scout'); new.delivery_channel:=coalesce(new.delivery_channel,'email');
 if new.delivery_channel='email' then
  new.recipient_key:='email:'||encode(sha256(convert_to(lower(btrim(new.email)),'UTF8')),'hex');
 else
  if new.delivery_kind<>'newsletter' or new.phone is null or new.phone !~ '^0[789]0[0-9]{8}$' then raise exception 'invalid SMS recipient'; end if;
  new.recipient_key:='phone:'||encode(sha256(convert_to(new.phone,'UTF8')),'hex');
 end if;
 if not(new.recipient_key=any(new.contact_keys)) then raise exception 'recipient key not locked'; end if;
 return new;
end $$;
create trigger scout_delivery_defaults before insert on scout_messages for each row execute function scout_delivery_defaults();

create or replace function scout_prepare_batch(p_batch jsonb,p_messages jsonb,p_tokens jsonb) returns uuid language plpgsql security invoker set search_path=public,pg_temp as $$
declare b scout_batches; n integer; row_item jsonb; proposal scout_proposals;
begin
 b.id:=(p_batch->>'id')::uuid; b.staff_id:=(p_batch->>'staff_id')::uuid; b.proposal_id:=(p_batch->>'proposal_id')::uuid;
 b.delivery_kind:=coalesce(p_batch->>'delivery_kind','scout'); b.delivery_channel:=coalesce(p_batch->>'delivery_channel','email');
 b.label:=p_batch->>'label';
 n:=jsonb_array_length(p_messages);
 if n is null or n<1 or n>300 or n is distinct from (p_batch->>'total')::int or n is distinct from jsonb_array_length(p_tokens) then raise exception 'invalid batch size'; end if;
 select * into proposal from scout_proposals where id=b.proposal_id and staff_id=b.staff_id and expires_at>now();
 if not found or not exists(select 1 from scout_staff where id=b.staff_id and active) or proposal.delivery_kind<>b.delivery_kind or
 b.delivery_channel<>(case when proposal.delivery_kind='newsletter' then proposal.newsletter_config->>'channel' else 'email' end) then raise exception 'not authorized'; end if;
 for row_item in select * from jsonb_array_elements(p_messages) loop
  if (row_item->>'staff_id')::uuid is distinct from b.staff_id or (row_item->>'batch_id')::uuid is distinct from b.id or row_item->>'status' is distinct from 'draft'
   or coalesce(row_item->>'delivery_kind','scout')<>b.delivery_kind or coalesce(row_item->>'delivery_channel','email')<>b.delivery_channel then raise exception 'invalid member'; end if;
 end loop;
 insert into scout_batches(id,staff_id,proposal_id,total,expires_at,delivery_kind,delivery_channel,label)
 values(b.id,b.staff_id,b.proposal_id,n,now()+interval '15 minutes',b.delivery_kind,b.delivery_channel,b.label);
 insert into scout_messages select * from jsonb_populate_recordset(null::scout_messages,p_messages);
 -- 停止対象を保存済み本文の送信先に拘束する。URLだけ別の送信先を止めない。
 if (select count(distinct t->>'message_id') from jsonb_array_elements(p_tokens) t)<>n or exists(
  select 1 from jsonb_array_elements(p_tokens) t left join scout_messages m on m.id=(t->>'message_id')::uuid and m.batch_id=b.id
  where m.id is null or t->>'email_key' is distinct from m.recipient_key or t->>'email' is distinct from m.email or (b.delivery_channel='sms' and t->>'phone' is distinct from m.phone)) then raise exception 'invalid unsubscribe recipients'; end if;
 insert into scout_unsubscribe_tokens(token_hash,email_key,email,message_id,delivery_channel,phone)
 select t->>'token_hash',t->>'email_key',t->>'email',(t->>'message_id')::uuid,b.delivery_channel,t->>'phone' from jsonb_array_elements(p_tokens) t;
 insert into scout_audit(staff_id,event,detail) values(b.staff_id,'batch_prepared',jsonb_build_object('batchId',b.id,'count',n,'delivery',b.delivery_kind,'channel',b.delivery_channel));
 return b.id;
end $$;

create or replace function public.scout_claim(p_id uuid,p_staff uuid,p_cooldown_hours integer) returns text language plpgsql security invoker set search_path=public,pg_temp as $$
declare m scout_messages; k text; l scout_contact_locks; previous text; bid uuid;
begin
  if p_cooldown_hours is null or p_cooldown_hours <> 168 then return 'configuration_required'; end if;
  -- batch → message の順にロックし、承認/停止と同じ順序にする。
  select batch_id into bid from scout_messages where id=p_id and staff_id=p_staff;
  if bid is not null then
    perform 1 from scout_batches where id=bid and staff_id=p_staff and status='approved' and active_message=p_id and send_until>now() for update;
    if not found then return 'batch_not_approved'; end if;
  end if;
  select * into m from scout_messages where id=p_id and staff_id=p_staff for update;
  if not found then return 'not_found'; end if;
  if not exists(select 1 from scout_staff where id=p_staff and active) then return 'forbidden'; end if;
  if m.status <> 'draft' then return m.status; end if;
  if m.expires_at < now() then return 'expired'; end if;
  for k in select distinct unnest(m.contact_keys) order by 1 loop
    insert into scout_contact_locks(contact_key) values(k) on conflict do nothing;
    select * into l from scout_contact_locks where contact_key=k for update;
    if exists(select 1 from scout_suppressions where email_key=k and k=m.recipient_key) then return 'suppressed'; end if;
    if l.last_message is not null then
      select status into previous from scout_messages where id=l.last_message;
      if previous in ('sending','unknown') then return 'unresolved'; end if;
      if l.last_sent_at > now()-interval '7 days' then return 'cooldown'; end if;
    end if;
  end loop;
  update scout_messages set status='sending',sent_at=now() where id=p_id;
  update scout_contact_locks set last_message=p_id,last_sent_at=now() where contact_key=any(m.contact_keys);
  insert into scout_audit(staff_id,message_id,event) values(p_staff,p_id,'send_claimed');
  return 'claimed';
end $$;

-- ゲートウェイの確定受付記録との照合専用。送信処理は一切行わない。
create function newsletter_sms_reconcile(p_id uuid,p_staff uuid,p_phone text,p_body text,p_provider text,p_result jsonb)
returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
declare m scout_messages; bid uuid; accepted timestamptz;
begin
 if not exists(select 1 from scout_staff where id=p_staff and active) or p_provider is null or p_provider !~ '^[0-9]+$' then return false; end if;
 accepted:=(p_result->>'acceptedAt')::timestamptz;
 if accepted is null or accepted>now()+interval '5 minutes' then return false; end if;
 select batch_id into bid from scout_messages where id=p_id;
 if bid is not null then perform 1 from scout_batches where id=bid for update; end if;
 select * into m from scout_messages where id=p_id for update;
 if not found or m.delivery_kind<>'newsletter' or m.delivery_channel<>'sms' or m.status not in ('sending','unknown','accepted')
  or m.phone is distinct from p_phone or m.body is distinct from p_body or m.sent_at is null
  or accepted<m.sent_at-interval '5 minutes' or (m.provider_id is not null and m.provider_id<>p_provider) then return false; end if;
 update scout_messages set status='accepted',provider_id=p_provider,delivery_result=p_result where id=p_id;
 -- 結果不明のロックは解消しても7日間隔は維持し、配信再開は担当者の操作に限る。
 update scout_contact_locks set last_sent_at=greatest(last_sent_at,accepted) where last_message=p_id;
 update scout_batches set active_message=null,status='paused',last_error='SMS受付記録を照合しました。未送信分は確認してから再開してください'
  where id=bid and active_message=p_id;
 if m.status<>'accepted' then insert into scout_audit(staff_id,message_id,event,detail) values(p_staff,p_id,'sms_receipt_reconciled',jsonb_build_object('previousStatus',m.status)); end if;
 return true;
end $$;
revoke all on function newsletter_sms_reconcile(uuid,uuid,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function newsletter_sms_reconcile(uuid,uuid,text,text,text,jsonb) to service_role;

create function public.outreach_analytics(p_delivery text,p_from timestamptz,p_until timestamptz,p_job text default null,p_staff uuid default null,p_batch uuid default null)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare result jsonb;
begin
 if p_delivery is null or p_delivery not in ('scout','newsletter') then raise exception 'invalid delivery'; end if;
 if p_from is null or p_until is null or p_until<=p_from or p_until-p_from>interval '366 days' then raise exception 'invalid period'; end if;
 with filtered as materialized (
 select m.*,coalesce(m.sent_at,m.created_at) as activity_at,s.display_name as staff_name from scout_messages m join scout_staff s on s.id=m.staff_id
 where m.delivery_kind=p_delivery and coalesce(m.sent_at,m.created_at)>=p_from and coalesce(m.sent_at,m.created_at)<p_until
 and(p_job is null or m.job_id=p_job or m.job_picks @> jsonb_build_array(jsonb_build_object('id',p_job))) and(p_staff is null or m.staff_id=p_staff) and(p_batch is null or m.batch_id=p_batch)
 ), engagement as (
 select e.message_id,
 coalesce(sum(e.events) filter(where kind='open' and not automated),0) as opens,
 coalesce(sum(e.events) filter(where kind='click' and not automated),0) as clicks,
 coalesce(sum(e.events) filter(where kind='visit' and not automated),0) as visits,
 coalesce(sum(e.events) filter(where automated),0) as automated
 from scout_engagement_daily e join filtered m on m.id=e.message_id
 where p_job is null or e.kind='open' or e.job_id=p_job group by e.message_id
 ), job_apps as (
 select m.id as message_id,coalesce(s.applicant#>>'{job,id}',s.applicant->>'applied_job_id') as job_id,count(distinct(s.source,s.submission_id)) as applications
 from filtered m join submissions s on coalesce(s.context#>>'{utm,content}',s.context#>>'{utm,utm_content}')=m.id::text
 where m.status='accepted' and s.kind='application'
 and s.source in ('jobmadley/submit-application','form_applicant/applicants')
 and coalesce(s.context#>>'{utm,source}',s.context#>>'{utm,utm_source}')='ridejob_'||m.delivery_kind
 and coalesce(s.context#>>'{utm,medium}',s.context#>>'{utm,utm_medium}')=m.delivery_channel
 and coalesce(s.context#>>'{utm,campaign}',s.context#>>'{utm,utm_campaign}')='pma_'||m.delivery_kind
 and s.received_at>=m.sent_at and s.received_at<=m.sent_at+interval '30 days'
 and s.outcome->>'http_status'~'^2[0-9][0-9]$'
 and coalesce(s.applicant->>'is_test','false')<>'true' and coalesce(s.context->>'test_mode','false')<>'true'
 and coalesce(s.outcome->>'excluded_from_applications','false')<>'true'
 and ((m.delivery_channel='email' and lower(btrim(s.applicant->>'email'))=m.email) or (m.delivery_channel='sms' and regexp_replace(regexp_replace(coalesce(s.applicant->>'phone_number',s.applicant->>'phone',''),'[\s() -]','','g'),'^\+?81','0')=m.phone))
 and (coalesce(s.applicant#>>'{job,id}',s.applicant->>'applied_job_id')=m.job_id or exists(select 1 from jsonb_array_elements(coalesce(m.job_picks,'[]')) j where j->>'id'=coalesce(s.applicant#>>'{job,id}',s.applicant->>'applied_job_id')))
 and(p_job is null or coalesce(s.applicant#>>'{job,id}',s.applicant->>'applied_job_id')=p_job)
 group by m.id,coalesce(s.applicant#>>'{job,id}',s.applicant->>'applied_job_id')
 ), apps as (select message_id,sum(applications) as applications from job_apps group by message_id
 ), stops as (
 select distinct message_id from scout_audit where event='unsubscribed'
 ), metrics as materialized (
 select m.*,coalesce(e.opens,0) as opens,coalesce(e.clicks,0) as clicks,coalesce(e.visits,0) as visits,coalesce(e.automated,0) as automated,
 coalesce(a.applications,0) as applications,st.message_id is not null as stopped
 from filtered m left join engagement e on e.message_id=m.id left join apps a on a.message_id=m.id left join stops st on st.message_id=m.id
 ), job_metrics as materialized (
 select m.*,coalesce(j->>'id',m.job_id) as selected_job_id,j->>'company' as selected_company,
 coalesce((select sum(e.events) from scout_engagement_daily e where e.message_id=m.id and e.kind='open' and not e.automated),0) as opens,
 coalesce((select sum(e.events) from scout_engagement_daily e where e.message_id=m.id and e.kind='click' and e.job_id=coalesce(j->>'id',m.job_id) and not e.automated),0) as clicks,
 coalesce((select sum(e.events) from scout_engagement_daily e where e.message_id=m.id and e.kind='visit' and e.job_id=coalesce(j->>'id',m.job_id) and not e.automated),0) as visits,
 coalesce((select sum(e.events) from scout_engagement_daily e where e.message_id=m.id and e.automated and(e.kind='open' or e.job_id=coalesce(j->>'id',m.job_id))),0) as automated,
 coalesce(a.applications,0) as applications,st.message_id is not null as stopped
 from filtered m cross join lateral jsonb_array_elements(coalesce(m.job_picks,case when m.job_snapshot is null then '[]'::jsonb else jsonb_build_array(m.job_snapshot) end)) j
 left join job_apps a on a.message_id=m.id and a.job_id=coalesce(j->>'id',m.job_id)
 left join stops st on st.message_id=m.id
 where p_job is null or coalesce(j->>'id',m.job_id)=p_job
 ), summary as (select count(*) as messages,
 count(distinct recipient_key) filter(where status='accepted') as recipients,
 count(*) filter(where status='draft') as drafts,
 count(*) filter(where status='accepted') as accepted,
 count(*) filter(where status='accepted' and tracking_version='scout-engagement-v1' and job_id is not null) as link_measurable,
 count(*) filter(where status='accepted' and delivery_channel='sms') as sms_accepted,
 count(*) filter(where status='accepted' and delivery_channel='sms' and delivery_result->>'status'='delivered') as sms_delivered,
 count(*) filter(where status='accepted' and delivery_channel='sms' and delivery_result->>'status'='failed') as sms_failed,
 count(*) filter(where status='accepted' and delivery_channel='sms' and coalesce(delivery_result->>'status','') not in ('delivered','failed','undelivered','rejected','expired')) as sms_pending,

 count(*) filter(where status='unknown') as unknown,
 count(*) filter(where status='sending') as sending,
 count(*) filter(where status='accepted' and delivery_channel='email' and tracking_version='scout-engagement-v1') as measurable,
 count(*) filter(where status='accepted' and delivery_channel='email' and opens>0) as opened,
 count(*) filter(where status='accepted' and clicks>0) as clicked,
 count(*) filter(where status='accepted' and visits>0) as visited,
 coalesce(sum(opens) filter(where status='accepted'),0) as open_requests,
 coalesce(sum(clicks) filter(where status='accepted'),0) as click_requests,
 coalesce(sum(visits) filter(where status='accepted'),0) as visit_requests,
 coalesce(sum(automated) filter(where status='accepted'),0) as automated_requests,
 count(*) filter(where status='accepted' and outcome='replied') as replied,
 count(*) filter(where status='accepted' and outcome='meeting') as meeting,
 count(*) filter(where status='accepted' and outcome='declined') as declined,
 count(distinct recipient_key) filter(where stopped) as stopped,
 coalesce(sum(applications),0) as applications from metrics),
 by_job as (select selected_job_id as job_id,max(selected_company) as company,count(*) as messages,
 count(distinct recipient_key) filter(where status='accepted') as recipients,
 count(*) filter(where status='draft') as drafts,
 count(*) filter(where status='accepted') as accepted,
 count(*) filter(where status='accepted' and tracking_version='scout-engagement-v1' and job_id is not null) as link_measurable,
 count(*) filter(where status='accepted' and delivery_channel='sms') as sms_accepted,
 count(*) filter(where status='accepted' and delivery_channel='sms' and delivery_result->>'status'='delivered') as sms_delivered,
 count(*) filter(where status='accepted' and delivery_channel='sms' and delivery_result->>'status'='failed') as sms_failed,
 count(*) filter(where status='accepted' and delivery_channel='sms' and coalesce(delivery_result->>'status','') not in ('delivered','failed','undelivered','rejected','expired')) as sms_pending,

 count(*) filter(where status='unknown') as unknown,
 count(*) filter(where status='sending') as sending,
 count(*) filter(where status='accepted' and delivery_channel='email' and tracking_version='scout-engagement-v1') as measurable,
 count(*) filter(where status='accepted' and delivery_channel='email' and opens>0) as opened,
 count(*) filter(where status='accepted' and clicks>0) as clicked,
 count(*) filter(where status='accepted' and visits>0) as visited,
 coalesce(sum(opens) filter(where status='accepted'),0) as open_requests,
 coalesce(sum(clicks) filter(where status='accepted'),0) as click_requests,
 coalesce(sum(visits) filter(where status='accepted'),0) as visit_requests,
 coalesce(sum(automated) filter(where status='accepted'),0) as automated_requests,
 count(*) filter(where status='accepted' and outcome='replied') as replied,
 count(*) filter(where status='accepted' and outcome='meeting') as meeting,
 count(*) filter(where status='accepted' and outcome='declined') as declined,
 count(distinct recipient_key) filter(where stopped) as stopped,
 coalesce(sum(applications),0) as applications from job_metrics group by selected_job_id),
 by_staff as (select staff_id,max(staff_name) as name,count(*) as messages,
 count(distinct recipient_key) filter(where status='accepted') as recipients,
 count(*) filter(where status='draft') as drafts,
 count(*) filter(where status='accepted') as accepted,
 count(*) filter(where status='accepted' and tracking_version='scout-engagement-v1' and job_id is not null) as link_measurable,
 count(*) filter(where status='accepted' and delivery_channel='sms') as sms_accepted,
 count(*) filter(where status='accepted' and delivery_channel='sms' and delivery_result->>'status'='delivered') as sms_delivered,
 count(*) filter(where status='accepted' and delivery_channel='sms' and delivery_result->>'status'='failed') as sms_failed,
 count(*) filter(where status='accepted' and delivery_channel='sms' and coalesce(delivery_result->>'status','') not in ('delivered','failed','undelivered','rejected','expired')) as sms_pending,

 count(*) filter(where status='unknown') as unknown,
 count(*) filter(where status='sending') as sending,
 count(*) filter(where status='accepted' and delivery_channel='email' and tracking_version='scout-engagement-v1') as measurable,
 count(*) filter(where status='accepted' and delivery_channel='email' and opens>0) as opened,
 count(*) filter(where status='accepted' and clicks>0) as clicked,
 count(*) filter(where status='accepted' and visits>0) as visited,
 coalesce(sum(opens) filter(where status='accepted'),0) as open_requests,
 coalesce(sum(clicks) filter(where status='accepted'),0) as click_requests,
 coalesce(sum(visits) filter(where status='accepted'),0) as visit_requests,
 coalesce(sum(automated) filter(where status='accepted'),0) as automated_requests,
 count(*) filter(where status='accepted' and outcome='replied') as replied,
 count(*) filter(where status='accepted' and outcome='meeting') as meeting,
 count(*) filter(where status='accepted' and outcome='declined') as declined,
 count(distinct recipient_key) filter(where stopped) as stopped,
 coalesce(sum(applications),0) as applications from metrics group by staff_id),
 by_batch as (select batch_id,max((select b.label from scout_batches b where b.id=metrics.batch_id)) as label,max(delivery_channel) as delivery_channel,min(activity_at) as started_at,count(*) as messages,
 count(distinct recipient_key) filter(where status='accepted') as recipients,
 count(*) filter(where status='draft') as drafts,
 count(*) filter(where status='accepted') as accepted,
 count(*) filter(where status='accepted' and tracking_version='scout-engagement-v1' and job_id is not null) as link_measurable,
 count(*) filter(where status='accepted' and delivery_channel='sms') as sms_accepted,
 count(*) filter(where status='accepted' and delivery_channel='sms' and delivery_result->>'status'='delivered') as sms_delivered,
 count(*) filter(where status='accepted' and delivery_channel='sms' and delivery_result->>'status'='failed') as sms_failed,
 count(*) filter(where status='accepted' and delivery_channel='sms' and coalesce(delivery_result->>'status','') not in ('delivered','failed','undelivered','rejected','expired')) as sms_pending,

 count(*) filter(where status='unknown') as unknown,
 count(*) filter(where status='sending') as sending,
 count(*) filter(where status='accepted' and delivery_channel='email' and tracking_version='scout-engagement-v1') as measurable,
 count(*) filter(where status='accepted' and delivery_channel='email' and opens>0) as opened,
 count(*) filter(where status='accepted' and clicks>0) as clicked,
 count(*) filter(where status='accepted' and visits>0) as visited,
 coalesce(sum(opens) filter(where status='accepted'),0) as open_requests,
 coalesce(sum(clicks) filter(where status='accepted'),0) as click_requests,
 coalesce(sum(visits) filter(where status='accepted'),0) as visit_requests,
 coalesce(sum(automated) filter(where status='accepted'),0) as automated_requests,
 count(*) filter(where status='accepted' and outcome='replied') as replied,
 count(*) filter(where status='accepted' and outcome='meeting') as meeting,
 count(*) filter(where status='accepted' and outcome='declined') as declined,
 count(distinct recipient_key) filter(where stopped) as stopped,
 coalesce(sum(applications),0) as applications from metrics group by batch_id),
 by_day as (select (activity_at at time zone 'Asia/Tokyo')::date as day,count(*) as messages,
 count(distinct recipient_key) filter(where status='accepted') as recipients,
 count(*) filter(where status='draft') as drafts,
 count(*) filter(where status='accepted') as accepted,
 count(*) filter(where status='accepted' and tracking_version='scout-engagement-v1' and job_id is not null) as link_measurable,
 count(*) filter(where status='accepted' and delivery_channel='sms') as sms_accepted,
 count(*) filter(where status='accepted' and delivery_channel='sms' and delivery_result->>'status'='delivered') as sms_delivered,
 count(*) filter(where status='accepted' and delivery_channel='sms' and delivery_result->>'status'='failed') as sms_failed,
 count(*) filter(where status='accepted' and delivery_channel='sms' and coalesce(delivery_result->>'status','') not in ('delivered','failed','undelivered','rejected','expired')) as sms_pending,

 count(*) filter(where status='unknown') as unknown,
 count(*) filter(where status='sending') as sending,
 count(*) filter(where status='accepted' and delivery_channel='email' and tracking_version='scout-engagement-v1') as measurable,
 count(*) filter(where status='accepted' and delivery_channel='email' and opens>0) as opened,
 count(*) filter(where status='accepted' and clicks>0) as clicked,
 count(*) filter(where status='accepted' and visits>0) as visited,
 coalesce(sum(opens) filter(where status='accepted'),0) as open_requests,
 coalesce(sum(clicks) filter(where status='accepted'),0) as click_requests,
 coalesce(sum(visits) filter(where status='accepted'),0) as visit_requests,
 coalesce(sum(automated) filter(where status='accepted'),0) as automated_requests,
 count(*) filter(where status='accepted' and outcome='replied') as replied,
 count(*) filter(where status='accepted' and outcome='meeting') as meeting,
 count(*) filter(where status='accepted' and outcome='declined') as declined,
 count(distinct recipient_key) filter(where stopped) as stopped,
 coalesce(sum(applications),0) as applications from metrics group by (activity_at at time zone 'Asia/Tokyo')::date)
 select jsonb_build_object('summary',(select to_jsonb(summary) from summary),
 'byJob',coalesce((select jsonb_agg(to_jsonb(by_job) order by accepted desc,job_id) from by_job),'[]'::jsonb),
 'byStaff',coalesce((select jsonb_agg(to_jsonb(by_staff) order by accepted desc,staff_id) from by_staff),'[]'::jsonb),
 'byBatch',coalesce((select jsonb_agg(to_jsonb(by_batch) order by started_at desc) from by_batch),'[]'::jsonb),
 'byDay',coalesce((select jsonb_agg(to_jsonb(by_day) order by day) from by_day),'[]'::jsonb),
 'pendingStopSync',(select count(*) from scout_suppressions where lark_synced_at is null),'checkedAt',now()) into result;
 return result;
end $$;

create or replace function public.scout_analytics(p_from timestamptz,p_until timestamptz,p_job text default null,p_staff uuid default null,p_batch uuid default null)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$ select outreach_analytics('scout',p_from,p_until,p_job,p_staff,p_batch); $$;
create function public.newsletter_analytics(p_from timestamptz,p_until timestamptz,p_job text default null,p_staff uuid default null,p_batch uuid default null)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$ select outreach_analytics('newsletter',p_from,p_until,p_job,p_staff,p_batch); $$;
revoke all on function public.outreach_analytics(text,timestamptz,timestamptz,text,uuid,uuid), public.newsletter_analytics(timestamptz,timestamptz,text,uuid,uuid),public.scout_delivery_defaults() from public,anon,authenticated;
grant execute on function public.outreach_analytics(text,timestamptz,timestamptz,text,uuid,uuid), public.newsletter_analytics(timestamptz,timestamptz,text,uuid,uuid) to service_role;
commit;
