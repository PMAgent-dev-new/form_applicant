#!/usr/bin/env python3
"""専用ローカルDBのみ。用途分離、チャネル共通ロック、停止、集計を実測する。"""
import concurrent.futures, hashlib, json, os, subprocess, uuid
from pathlib import Path
host=os.environ['SCOUT_TEST_PG_HOST']; port=os.environ.get('SCOUT_TEST_PG_PORT','55483')
if not host.startswith('/tmp/pma-scout-'): raise SystemExit('local socket required')
name='pma_newsletter_test_'+uuid.uuid4().hex[:10]
base=['psql','-X','-v','ON_ERROR_STOP=1','-h',host,'-p',port,'-At']
def sql(q, database=name):
 r=subprocess.run(base+['-d',database],input=q,text=True,capture_output=True)
 if r.returncode:raise AssertionError(r.stderr)
 return [x for x in r.stdout.splitlines() if x]
def value(q):return sql(q)[-1]
def enc(v):return "'"+json.dumps(v,ensure_ascii=False).replace("'","''")+"'::jsonb"
staff='10000000-0000-4000-8000-000000000001'
email='demo@example.test';phone='09012345678'
ek='email:'+hashlib.sha256(email.encode()).hexdigest();pk='phone:'+hashlib.sha256(phone.encode()).hexdigest()
def message(channel='email',kind='newsletter',job=None,number=phone):
 mid=str(uuid.uuid4());key='phone:'+hashlib.sha256(number.encode()).hexdigest()
 j='null' if job is None else enc({'id':job,'company':'見本企業'})
 jid='null' if job is None else "'"+job+"'"
 sql(f"""insert into scout_messages(id,staff_id,candidate_id,candidate_name,candidate_snapshot,email,contact_keys,job_id,job_snapshot,subject,body,from_email,reply_to,consent_snapshot,expires_at,delivery_kind,delivery_channel,phone,sms_estimate,tracking_version)
 values('{mid}','{staff}','driver:recDemo','架空の見本','{{}}','{email}',array['{ek}','{key}'],{jid},{j},'見本件名','見本文','sender@example.test','reply@example.test','{{}}',now()+interval '1 day','{kind}','{channel}','{number}','{{"length":71,"segments":2,"unitYen":6,"estimatedYen":12}}','scout-engagement-v1')""")
 return mid
sql('create database '+name,'postgres')
try:
 sql('''do $$ begin
 if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
 if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
 if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
 end $$;
 create schema auth;create table auth.users(id uuid primary key);
 create table submissions(source text,submission_id text,applicant jsonb,context jsonb,received_at timestamptz,kind text,outcome jsonb);
 create table submission_vault(source text,submission_id text,payload jsonb,created_at timestamptz);''')
 root=Path(__file__).resolve().parents[1]
 for n in ['202611240001_scout.sql','202611240002_scout_groups.sql','202612020001_scout_engagement.sql','202612030001_scout_job_picks.sql','202612070001_newsletter.sql']:sql((root/'supabase/migrations'/n).read_text())
 sql(f"insert into auth.users values('{staff}');insert into scout_staff(id,email,display_name,active) values('{staff}','operator@example.test','見本担当',true)")
 assert value("select has_function_privilege('anon','newsletter_analytics(timestamptz,timestamptz,text,uuid,uuid)','execute'),has_table_privilege('authenticated','scout_messages','select')")=='f|f'
 a,b=message(),message('sms',job='demo')
 with concurrent.futures.ThreadPoolExecutor(2) as pool:
  results=list(pool.map(lambda mid:value(f"set role service_role;select scout_claim('{mid}','{staff}',168)"),[a,b]))
 assert sorted(results)==['claimed','unresolved'],results
 winner=a if results[0]=='claimed' else b
 sql(f"select scout_finish('{winner}','{staff}','accepted','demo-provider')")
 other=b if winner==a else a
 assert value(f"select scout_claim('{other}','{staff}',168)")=='cooldown'
 print('PASS email/SMS cross-channel concurrent lock and 7-day cooldown')
 sql('delete from scout_contact_locks')
 sql(f"insert into scout_suppressions(email_key) values('{ek}')")
 assert value(f"select scout_claim('{message()}','{staff}',168)")=='suppressed'
 sm=message('sms',job='demo')
 assert value(f"select scout_claim('{sm}','{staff}',168)")=='claimed'
 sql(f"select scout_finish('{sm}','{staff}','accepted','sms-demo');delete from scout_contact_locks")
 sql(f"insert into scout_suppressions(email_key) values('{pk}')")
 assert value(f"select scout_claim('{message('sms')}','{staff}',168)")=='suppressed'
 print('PASS channel-specific suppression without email suppression blocking SMS')
 sql(f"update scout_messages set status='accepted',sent_at=now()-interval '1 hour',delivery_result='{{\"status\":\"delivered\"}}' where id='{b}';update scout_messages set status='accepted',sent_at=now()-interval '1 hour' where id='{a}'")
 sc=message(kind='scout',job='legacy');sql(f"update scout_messages set status='accepted',sent_at=now()-interval '1 hour' where id='{sc}'")
 sql(f"select scout_record_job_engagement('{b}','click',false,'demo');select scout_record_job_engagement('{b}','visit',false,'demo');select scout_record_job_engagement('{b}','open',false,null)")
 context={'utm':{'source':'ridejob_newsletter','medium':'sms','campaign':'pma_newsletter','content':b}}
 app={'phone_number':'+81 90-1234-5678','email':'different@example.test','job':{'id':'demo'}}
 sql(f"insert into submissions values('jobmadley/submit-application','sms-app',{enc(app)},{enc(context)},now(),'application','{{\"http_status\":200}}')")
 report=json.loads(value("select newsletter_analytics(now()-interval '1 day',now()+interval '1 day')"));s=report['summary']
 assert s['applications']==1 and s['clicked']==1 and s['visited']==1 and s['opened']==0,s
 assert s['sms_delivered']==1 and s['sms_pending']>=1,s
 assert s['link_measurable']==2 and s['measurable']==1 and s['accepted']==3,s
 assert json.loads(value("select scout_analytics(now()-interval '1 day',now()+interval '1 day')"))['summary']['accepted']==1
 assert all(j['job_id']!='legacy' for j in report['byJob'])
 print('PASS scoped newsletter analytics, SMS phone attribution, no SMS opens and jobless mail')
 # Prepare the actual transaction shape used by the API.
 proposal=str(uuid.uuid4());bid=str(uuid.uuid4());mid=str(uuid.uuid4())
 sql(f"insert into scout_proposals(id,staff_id,delivery_kind,newsletter_config,plan,model,provenance,expires_at) values('{proposal}','{staff}','newsletter','{{\"channel\":\"sms\",\"title\":\"見本\"}}','{{}}','template','{{}}',now()+interval '1 day')")
 item={'id':mid,'staff_id':staff,'candidate_id':'driver:recDemo','candidate_name':'見本','candidate_snapshot':{},'email':email,'contact_keys':[ek,pk],'subject':'見本','body':'見本文','from_email':'sender@example.test','reply_to':'reply@example.test','consent_snapshot':{},'created_at':'2026-12-07T00:00:00Z','expires_at':'2099-01-01T00:00:00Z','status':'draft','outcome':'none','batch_id':bid,'batch_index':0,'delivery_kind':'newsletter','delivery_channel':'sms','phone':phone,'sms_estimate':{'length':71,'segments':2,'unitYen':6,'estimatedYen':12}}
 batch={'id':bid,'staff_id':staff,'proposal_id':proposal,'total':1,'delivery_kind':'newsletter','delivery_channel':'sms','label':'見本配信'}
 tokens=[{'token_hash':'demo-hash','email_key':pk,'email':email,'phone':phone,'message_id':mid}]
 assert value(f"set role service_role;select scout_prepare_batch({enc(batch)},{enc([item])},{enc(tokens)})")==bid
 assert value(f"select delivery_channel from scout_unsubscribe_tokens where message_id='{mid}'")=='sms'
 try:
  sql(f"update scout_messages set delivery_kind='scout' where id='{mid}'")
  raise RuntimeError('scope constraint did not reject')
 except AssertionError:pass
 print('PASS atomic newsletter batch and token linkage; cross-kind mutation rejected')
 # A lost HTTP response is reconciled from an exact stored receipt, never by resending.
 sql(f"update scout_messages set status='unknown',sent_at=now(),body='見本文' where id='{mid}';update scout_batches set status='approved',active_message='{mid}' where id='{bid}';delete from scout_contact_locks;insert into scout_contact_locks(contact_key,last_message,last_sent_at) values('{pk}','{mid}',now())")
 receipt={"status":"accepted","acceptedAt":value("select now()"),"checkedAt":None,"refreshed":False}
 assert value(f"select newsletter_sms_reconcile('{mid}','{staff}','{phone}','別の本文','12345',{enc(receipt)})")=='f'
 assert value(f"select status from scout_messages where id='{mid}'")=='unknown'
 assert value(f"set role service_role;select newsletter_sms_reconcile('{mid}','{staff}','{phone}','見本文','12345',{enc(receipt)})")=='t'
 assert value(f"select status from scout_messages where id='{mid}'")=='accepted'
 assert value(f"select status||'|'||(active_message is null)::text from scout_batches where id='{bid}'")=='paused|true'
 sql('delete from scout_suppressions')
 assert value(f"select scout_claim('{message('sms')}','{staff}',168)")=='cooldown'
 assert value("select has_function_privilege('anon','newsletter_sms_reconcile(uuid,uuid,text,text,text,jsonb)','execute')")=='f'
 print('PASS exact-receipt-only reconciliation, paused batch and preserved cooldown without resend')

finally:sql('drop database '+name+' with (force)','postgres')
