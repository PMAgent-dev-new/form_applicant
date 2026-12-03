import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';
vi.mock('./db',()=>({db:vi.fn(),rpc:vi.fn()}));
import {visitToken,verifyVisitToken,clickToken,verifyClickToken,engagementToken,verifyEngagementToken,trackedDestination,scoutEmailHtml,automatedAgent} from './engagement';
import {analyticsFilter} from './analytics';
const id='10000000-0000-4000-8000-000000000001';
beforeEach(()=>{for(const [k,v] of Object.entries({SCOUT_ENABLED:'true',SUBMISSION_VAULT_URL:'https://example.test',SUBMISSION_VAULT_SERVICE_KEY:'test',SCOUT_SUPABASE_ANON_KEY:'test',SCOUT_PUBLIC_URL:'https://ridejob.jp/entry',SCOUT_TOKEN_SECRET:'x'.repeat(32)}))vi.stubEnv(k,v);});
afterEach(()=>vi.unstubAllEnvs());
describe('signed engagement without applicant PII',()=>{
 it('separates purposes, binds job and rejects tampering/open redirects',()=>{
  const visit=visitToken(id,'jobExample');expect(verifyVisitToken(visit)).toEqual({id,jobId:'jobExample'});expect(verifyVisitToken(visit.replace('jobExample','other'))).toBeNull();expect(verifyVisitToken(engagementToken(id,'visit'))).toEqual({id,jobId:null});expect(verifyVisitToken(clickToken(id,'jobExample'))).toBeNull();
  const click=clickToken(id,'jobExample');expect(verifyClickToken(click)).toEqual({id,jobId:'jobExample'});
  expect(verifyClickToken(click.replace('jobExample','otherJob'))).toBeNull();expect(verifyClickToken(click+'.extra')).toBeNull();
  expect(()=>clickToken(id,'https://evil.example')).toThrow();expect(()=>trackedDestination(id,'../else')).toThrow();
  const token=engagementToken(id,'open');expect(verifyEngagementToken(token,'open')).toBe(id);expect(verifyEngagementToken(token,'visit')).toBeNull();expect(verifyEngagementToken('invalid','open')).toBeNull();
  const url=new URL(trackedDestination(id,'jobExample'));expect(url.origin).toBe('https://ridejob.jp');expect(url.searchParams.get('utm_content')).toBe(id);expect(url.searchParams.has('rj_scout')).toBe(false);
 });
 it('preserves readable escaped copy and only adds a pixel for new tracked messages',()=>{
  const plain=scoutEmailHtml('<script>not executable</script>\nhttps://ridejob.jp/job/example',id,false);expect(plain).not.toContain('<script>');expect(plain).not.toContain('<img');expect(plain).toContain('<a href="https://ridejob.jp/job/example">');
  expect(scoutEmailHtml('本文',id,true)).toContain('/engagement/open?token=');
  expect(automatedAgent('Proofpoint URL scanner')).toBe(true);expect(automatedAgent('Mozilla/5.0 Safari')).toBe(false);
 });
 it('keeps JST day boundaries and validates periods/IDs',()=>{
  expect(analyticsFilter(new URLSearchParams('from=2026-12-01&to=2026-12-02')).start).toBe('2026-11-30T15:00:00.000Z');
  expect(analyticsFilter(new URLSearchParams('from=2026-12-01&to=2026-12-02')).until).toBe('2026-12-02T15:00:00.000Z');
  for(const q of ['from=2026-02-30','from=2026-12-02&to=2026-12-01','from=2025-01-01&to=2026-12-01','batch=invalid','offset=-1','from=2026-12-01&from=2026-12-02','unknown=x'])expect(()=>analyticsFilter(new URLSearchParams(q))).toThrow();
 });
});
