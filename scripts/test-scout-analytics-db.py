#!/usr/bin/env python3
"""ローカル専用DBで反応集計・応募帰属・更新権限を検証。実在者・外部通信なし。"""
import os, json, subprocess, uuid
from pathlib import Path
host=os.environ['SCOUT_TEST_PG_HOST']; port=os.environ.get('SCOUT_TEST_PG_PORT','55483')
if not host.startswith('/tmp/pma-scout-'): raise SystemExit('local socket required')
name='pma_scout_analytics_'+uuid.uuid4().hex[:10]
base=['psql','-X','-v','ON_ERROR_STOP=1','-h',host,'-p',port,'-At']
def sql(q,database=name):
 r=subprocess.run(base+['-d',database],input=q,text=True,capture_output=True)
 if r.returncode: raise AssertionError(r.stderr)
 return [x for x in r.stdout.splitlines() if x]
def value(q):return sql(q)[-1]
staff='10000000-0000-4000-8000-000000000001'; mid='20000000-0000-4000-8000-000000000001'
sql('create database '+name,'postgres')
try:
 sql('''do $$ begin
 if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
 if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
 if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
 end $$;
 create schema auth; create table auth.users(id uuid primary key);
 create table submissions(source text,submission_id text,applicant jsonb,context jsonb,received_at timestamptz,kind text,outcome jsonb);
 create table submission_vault(source text,submission_id text,payload jsonb,created_at timestamptz);''')
 root=Path(__file__).resolve().parents[1]
 for n in ['202611240001_scout.sql','202611240002_scout_groups.sql','202612020001_scout_engagement.sql']:sql((root/'supabase/migrations'/n).read_text())
 sql(f"insert into auth.users values('{staff}'); insert into scout_staff(id,email,display_name,active) values('{staff}','operator@example.test','テスト担当',true)")
 sql(f"""insert into scout_messages(id,staff_id,candidate_id,candidate_name,candidate_snapshot,email,contact_keys,job_id,job_snapshot,subject,body,from_email,reply_to,consent_snapshot,expires_at,status,sent_at,tracking_version)
 select case when i=1 then '{mid}'::uuid else gen_random_uuid() end,'{staff}','demo:'||i,'架空の見本','{{}}','user'||i||'@example.test',array['email:demo:'||i],'demo','{{"company":"見本企業"}}','件名','本文','sender@example.test','reply@example.test','{{}}',now()+interval '1 day','accepted',now()-interval '1 hour',case when i<=2 then 'scout-engagement-v1' else null end from generate_series(1,125) i""")
 assert value("select has_table_privilege('anon','scout_engagement_daily','select'),has_function_privilege('authenticated','scout_analytics(timestamptz,timestamptz,text,uuid,uuid)','execute')")=='f|f'
 assert value(f"set role service_role; select scout_record_engagement('{mid}','open',false)")=='t'
 sql(f"select scout_record_engagement('{mid}','open',false) from generate_series(1,1010); select scout_record_engagement('{mid}','click',true); select scout_record_engagement('{mid}','visit',false)")
 assert value(f"select events from scout_engagement_daily where message_id='{mid}' and kind='open'")=='1000'
 legacy=value("select id from scout_messages where tracking_version is null limit 1")
 assert value(f"select scout_record_engagement('{legacy}','open',false)")=='f'
 assert value(f"select scout_update_outcome('{mid}','{staff}','meeting')")=='t'
 assert value(f"select count(*) from scout_audit where message_id='{mid}' and event='outcome_updated'")=='1'
 sql(f"update scout_staff set active=false where id='{staff}'")
 assert value(f"select scout_update_outcome('{mid}','{staff}','replied')")=='f'
 sql(f"update scout_staff set active=true where id='{staff}'")
 context={'utm':{'source':'ridejob_scout','medium':'email','campaign':'pma_scout','content':mid}}
 for i in range(6):
  c=json.loads(json.dumps(context)); a={'email':'user1@example.test','job':{'id':'demo'}}; outcome={'http_status':200}
  if i==1:c['test_mode']=True
  if i==2:outcome['http_status']=500
  if i==3:a['job']['id']='different'
  if i==4:a['email']='different@example.test'
  if i==5:c['utm']['source']='google'
  enc=lambda x:"'"+json.dumps(x).replace("'","''")+"'::jsonb"
  sql(f"insert into submissions values('jobmadley/submit-application','app{i}',{enc(a)},{enc(c)},now(),'application',{enc(outcome)})")
 # A retry of the same submission must not count twice.
 sql("insert into submissions select * from submissions where submission_id='app0'")
 report=json.loads(value("set role service_role; select scout_analytics(now()-interval '1 day',now()+interval '1 day')"))
 s=report['summary']; assert s['accepted']==125 and s['recipients']==125,s
 assert s['measurable']==2 and s['opened']==1 and s['clicked']==0 and s['visited']==1,s
 assert s['applications']==1 and s['meeting']==1 and s['replied']==0 and s['automated_requests']==1,s
 assert len(report['byJob'])==1 and report['byJob'][0]['accepted']==125
 assert report['byStaff'][0]['accepted']==125
 assert json.loads(value("select scout_analytics(now()-interval '1 day',now()+interval '1 day','unknown')"))['summary']['accepted']==0
 # Upgrade existing event rows without changing legacy analytics.
 sql((root/'supabase/migrations/202612030001_scout_job_picks.sql').read_text())
 upgraded=json.loads(value("select scout_analytics(now()-interval '1 day',now()+interval '1 day')"))
 assert upgraded['summary']==report['summary'] and upgraded['byJob']==report['byJob'],(upgraded,report)
 assert value(f"select count(*) from scout_engagement_daily where message_id='{mid}' and kind in ('click','visit') and job_id='demo'")=='2'
 # Three jobs are one message, with separate job-level click/visit/application attribution.
 sql(f"update scout_messages set job_snapshot='{{\"id\":\"demo\",\"company\":\"見本企業\"}}',job_picks='[{{\"id\":\"demo\",\"company\":\"見本企業\"}},{{\"id\":\"second\",\"company\":\"第二企業\"}},{{\"id\":\"third\",\"company\":\"第三企業\"}}]' where id='{mid}'")
 assert value("select has_function_privilege('anon','scout_record_job_engagement(uuid,text,boolean,text)','execute')")=='f'
 assert value(f"set role service_role; select scout_record_job_engagement('{mid}','click',false,'second')")=='t'
 assert value(f"select scout_record_job_engagement('{mid}','visit',false,'third')")=='t'
 assert value(f"select scout_record_job_engagement('{mid}','click',false,'not-selected')")=='f'
 assert value(f"select scout_record_job_engagement('{mid}','open',false,'second')")=='f'
 a={'email':'user1@example.test','job':{'id':'second'}}
 sql(f"insert into submissions values('jobmadley/submit-application','app_second',{enc(a)},{enc(context)},now(),'application','{{\"http_status\":200}}')")
 report=json.loads(value("select scout_analytics(now()-interval '1 day',now()+interval '1 day')"))
 assert report['summary']['accepted']==125 and report['summary']['applications']==2 and report['summary']['clicked']==1 and report['summary']['visited']==1,report['summary']
 jobs={j['job_id']:j for j in report['byJob']}
 assert jobs['second']['accepted']==1 and jobs['second']['clicked']==1 and jobs['second']['visited']==0 and jobs['second']['applications']==1,jobs
 assert jobs['third']['accepted']==1 and jobs['third']['clicked']==0 and jobs['third']['visited']==1 and jobs['third']['applications']==0,jobs
 filtered=json.loads(value("select scout_analytics(now()-interval '1 day',now()+interval '1 day','second')"))
 assert filtered['summary']['accepted']==1 and filtered['summary']['clicked']==1 and filtered['summary']['visited']==0 and len(filtered['byJob'])==1,filtered
 for picks in ['[]','[{},{}]','[{"id":"demo"},{"id":"demo"}]','[{"id":"other"}]']:
  assert value("select scout_valid_job_picks('{\"id\":\"demo\"}',"+enc(json.loads(picks))+")")=='f'
 print('PASS multi-job unique-mail totals, selected-job clicks/visits/applications, filter, constraints, service-only RPC')
 print('PASS full 125-row aggregation, legacy denominator, bot exclusion, capped events, application dedup/test/job/email/source checks, atomic outcome audit, server-only privileges')
finally: sql('drop database '+name+' with (force)','postgres')
