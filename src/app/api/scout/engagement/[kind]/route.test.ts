import {afterEach,beforeEach,it,expect,vi} from 'vitest';
import {NextRequest} from 'next/server';
vi.mock('@/lib/scout/db',()=>({db:vi.fn(),rpc:vi.fn()}));
import {db,rpc} from '@/lib/scout/db';
import {clickToken,engagementToken} from '@/lib/scout/engagement';
import {GET,POST,HEAD} from './route';
const id='10000000-0000-4000-8000-000000000001';
const context=(kind:string)=>({params:Promise.resolve({kind})});
beforeEach(()=>{vi.clearAllMocks();for(const [k,v] of Object.entries({SCOUT_ENABLED:'true',SUBMISSION_VAULT_URL:'https://example.test',SUBMISSION_VAULT_SERVICE_KEY:'test',SCOUT_SUPABASE_ANON_KEY:'test',SCOUT_PUBLIC_URL:'https://ridejob.jp/entry',SCOUT_TOKEN_SECRET:'x'.repeat(32)}))vi.stubEnv(k,v);});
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
 await POST(req('jobExample'),context('visit'));expect(rpc).toHaveBeenCalledWith('scout_record_engagement',{p_message:id,p_kind:'visit',p_automated:false});
});
