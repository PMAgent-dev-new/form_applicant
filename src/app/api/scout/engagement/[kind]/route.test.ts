import {afterEach,beforeEach,it,expect,vi} from 'vitest';
import {NextRequest} from 'next/server';
vi.mock('@/lib/scout/db',()=>({db:vi.fn(),rpc:vi.fn()}));
import {db,rpc} from '@/lib/scout/db';
import {clickToken,engagementToken,visitToken,visitCookieName} from '@/lib/scout/engagement';
import {GET,POST,HEAD} from './route';
const id='10000000-0000-4000-8000-000000000001';
const context=(kind:string)=>({params:Promise.resolve({kind})});
beforeEach(()=>{vi.resetAllMocks();vi.mocked(rpc).mockResolvedValue(true);for(const [k,v] of Object.entries({SCOUT_ENABLED:'true',SUBMISSION_VAULT_URL:'https://example.test',SUBMISSION_VAULT_SERVICE_KEY:'test',SCOUT_SUPABASE_ANON_KEY:'test',SCOUT_PUBLIC_URL:'https://ridejob.jp/entry',SCOUT_TOKEN_SECRET:'x'.repeat(32)}))vi.stubEnv(k,v);});
afterEach(()=>vi.unstubAllEnvs());
it('signed job redirect survives metrics outage; HEAD and invalid links never record',async()=>{
 vi.mocked(db).mockRejectedValue(new Error('offline'));
 const req=new NextRequest('https://ridejob.jp/entry/api/scout/engagement/click?token='+clickToken(id,'jobExample'));
 const r=await GET(req,context('click'));expect(new URL(r.headers.get('location')!).pathname).toBe('/job/jobExample');expect(r.headers.get('cache-control')).toContain('no-store');expect(r.headers.get('set-cookie')).toContain('HttpOnly');expect(r.headers.get('location')).not.toContain('rj_scout');
 await HEAD(req,context('click'));await GET(new NextRequest('https://ridejob.jp/?token=bad'),context('click'));expect(rpc).not.toHaveBeenCalled();
});
it('visit requires exact origin and matching job before recording',async()=>{
 vi.mocked(db).mockResolvedValue([{id,job_id:'jobExample',status:'accepted',sent_at:new Date().toISOString(),tracking_version:'scout-engagement-v1'}]);
 const req=(jobId:string,origin='https://ridejob.jp')=>new NextRequest('https://ridejob.jp/entry/api/scout/engagement/visit',{method:'POST',headers:{origin,'content-type':'application/json',cookie:'__Host-rj_scout='+engagementToken(id,'visit')},body:JSON.stringify({messageId:id,jobId})});
 expect((await POST(req('jobExample','https://evil.example'),context('visit'))).status).toBe(400);
 await POST(req('wrong'),context('visit'));expect(rpc).not.toHaveBeenCalled();
 expect((await POST(req('jobExample'),context('visit'))).status).toBe(204);expect(rpc).toHaveBeenCalledWith('scout_record_job_engagement',{p_message:id,p_kind:'visit',p_automated:false,p_job:'jobExample'});
});

it('records both background-tab visits after another job was clicked',async()=>{
 vi.mocked(db).mockResolvedValue([{id,job_id:'first',job_picks:[{id:'first'},{id:'second'}],status:'accepted',sent_at:new Date().toISOString(),tracking_version:'scout-engagement-v1'}]);
 const jar=new Map<string,string>();
 for(const job of ['first','second']) {
  const response=await GET(new NextRequest('https://ridejob.jp/entry/api/scout/engagement/click?token='+clickToken(id,job)),context('click'));
  const [pair]=response.headers.get('set-cookie')!.split(';');
  const separator=pair.indexOf('=');jar.set(pair.slice(0,separator),pair.slice(separator+1));
 }
 expect(jar.size).toBe(2);expect(visitCookieName(id,'first')).not.toBe(visitCookieName('20000000-0000-4000-8000-000000000001','first'));
 vi.mocked(rpc).mockClear();
 for(const jobId of ['first','second']) {
  const req=new NextRequest('https://ridejob.jp/entry/api/scout/engagement/visit',{method:'POST',headers:{origin:'https://ridejob.jp','content-type':'application/json',cookie:[...jar].map(([k,v])=>`${k}=${v}`).join('; ')},body:JSON.stringify({messageId:id,jobId})});
  expect((await POST(req,context('visit'))).status).toBe(204);
 }
 expect(vi.mocked(rpc).mock.calls.map(c=>c[1])).toEqual(['first','second'].map(job=>({p_message:id,p_kind:'visit',p_automated:false,p_job:job})));
});

it('never reports success for missing credentials, rejected records or storage failure',async()=>{
 vi.mocked(db).mockResolvedValue([{id,job_id:'first',job_picks:[{id:'first'}],status:'accepted',sent_at:new Date().toISOString(),tracking_version:'scout-engagement-v1'}]);
 const req=(cookie='')=>new NextRequest('https://ridejob.jp/entry/api/scout/engagement/visit',{method:'POST',headers:{origin:'https://ridejob.jp','content-type':'application/json',cookie},body:JSON.stringify({messageId:id,jobId:'first'})});
 expect((await POST(req(),context('visit'))).status).toBe(403);expect(rpc).not.toHaveBeenCalled();
 const cookie=visitCookieName(id,'first')+'='+visitToken(id,'first');
 vi.mocked(rpc).mockResolvedValue(false);expect((await POST(req(cookie),context('visit'))).status).toBe(409);
 vi.mocked(rpc).mockRejectedValue(new Error('offline'));expect((await POST(req(cookie),context('visit'))).status).toBe(503);
});

it('keeps a visit tied to the clicked job among the three selected jobs',async()=>{
 vi.mocked(db).mockResolvedValue([{id,job_id:'first',job_picks:[{id:'first'},{id:'second'},{id:'third'}],status:'accepted',sent_at:new Date().toISOString(),tracking_version:'scout-engagement-v1'}]);
 const req=(jobId:string)=>new NextRequest('https://ridejob.jp/entry/api/scout/engagement/visit',{method:'POST',headers:{origin:'https://ridejob.jp','content-type':'application/json',cookie:'__Host-rj_scout='+visitToken(id,'second')},body:JSON.stringify({messageId:id,jobId})});
 await POST(req('first'),context('visit'));await POST(req('not-selected'),context('visit'));expect(rpc).not.toHaveBeenCalled();
 await POST(req('second'),context('visit'));expect(rpc).toHaveBeenCalledExactlyOnceWith('scout_record_job_engagement',{p_message:id,p_kind:'visit',p_automated:false,p_job:'second'});
});
