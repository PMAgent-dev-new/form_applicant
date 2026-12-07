import { beforeEach, expect, it, vi } from "vitest";
import { newsletterInput, newsletterTemplate, groupNewsletterCandidates } from "./newsletter";
import { mobileNumber, phoneKey, smsEligibility, smsEstimate, smsContactKeys } from "./newsletter-sms-policy";
import { buildNewsletterRequest } from "./newsletter-ai";
import { clickToken, verifyClickToken, trackedDestination } from "./engagement";
import { emailKey } from "./policy";
import { readMarketingConsent, marketingConsentPayload } from "@/lib/marketing-consent";
import type {Candidate,ConsentEvidence} from "./types";
import { assertScoutBatchAllowed } from "./config";
const now=Date.parse("2026-12-07T00:00:00Z");
const c:Candidate={id:"driver:recExample",name:"見本 太郎",email:"example@example.test",phone:"09012345678",role:"タクシー",region:"埼玉県",qualifications:"普通免許",status:"リード",appliedAt:"2026-12-01",consentDate:now-86400000,consentMethod:"応募フォーム",stopKnown:true,emailStopped:false,smsStopKnown:true,smsStopped:false,isTest:false};
const e:ConsentEvidence={source:"form_applicant/applicants",submissionId:"example",email:c.email,phone:c.phone,recordedAt:"2026-12-01T00:00:00Z",isTest:false,consent:readMarketingConsent(marketingConsentPayload("register"),{receivedAt:"2026-12-01T00:00:00Z",pageUrl:"https://ridejob.jp/entry",email:c.email,phone:c.phone})};
const config={title:"準備",channel:"sms" as const,theme:"preparation" as const,roles:["タクシー" as const],regions:[]};
beforeEach(()=>{vi.stubEnv("SCOUT_ENABLED","true");vi.stubEnv("SUBMISSION_VAULT_URL","https://example.supabase.co");vi.stubEnv("SUBMISSION_VAULT_SERVICE_KEY","test-key");vi.stubEnv("SCOUT_TOKEN_SECRET","s".repeat(64));vi.stubEnv("SCOUT_PUBLIC_URL","https://ridejob.jp/entry");vi.stubEnv("SCOUT_SUPABASE_ANON_KEY","test-key");});
it("normalizes only Japanese mobile numbers and shares contact keys",()=>{
 expect(mobileNumber("＋８１ ９０-１２３４-５６７８")).toBe(c.phone);
 expect(mobileNumber("0312345678")).toBeNull();expect(mobileNumber("090<script>12345678")).toBeNull();
 expect(smsContactKeys(c)).toContain(emailKey(c.email));expect(smsContactKeys(c)).toContain(phoneKey(c.phone));
});
it("keeps pilot restrictions separate for scout and newsletter without relaxing either configured list",()=>{
 const scout="10000000-0000-4000-8000-000000000001",newsletter="10000000-0000-4000-8000-000000000002";
 vi.stubEnv("SCOUT_SEND_BATCH_ID",scout);vi.stubEnv("NEWSLETTER_SEND_BATCH_ID",undefined);
 expect(()=>assertScoutBatchAllowed(newsletter,"scout")).toThrow();
 expect(()=>assertScoutBatchAllowed(newsletter,"newsletter")).not.toThrow();
 vi.stubEnv("NEWSLETTER_SEND_BATCH_ID",newsletter);
 expect(()=>assertScoutBatchAllowed(scout,"newsletter")).toThrow();
 expect(()=>assertScoutBatchAllowed(newsletter,"newsletter")).not.toThrow();
 expect(()=>assertScoutBatchAllowed(scout,"scout")).not.toThrow();
 vi.stubEnv("NEWSLETTER_SEND_BATCH_ID","");expect(()=>assertScoutBatchAllowed(newsletter,"newsletter")).toThrow();
});
it("requires original SMS consent and stops across every record of the phone, independently of email",()=>{
 expect(smsEligibility(c,[c],[e],new Set(),now).allowed).toBe(true);
 expect(smsEligibility({...c,emailStopped:true},[{...c,emailStopped:true}],[e],new Set([emailKey(c.email)]),now).allowed).toBe(true);
 for(const change of [{smsStopped:true},{smsStopKnown:false}])expect(smsEligibility(c,[c,{...c,...change}],[e],new Set(),now).allowed).toBe(false);
 expect(smsEligibility(c,[c],[e],new Set([phoneKey(c.phone)]),now).allowed).toBe(false);
 const emailOnly={...e,consent:{...e.consent as object,channels:["email"]}};
 expect(smsEligibility(c,[c],[emailOnly],new Set(),now).allowed).toBe(false);
 expect(smsEligibility(c,[c,{...c,name:"別の人"}],[e],new Set(),now).allowed).toBe(false);
 expect(smsEligibility(c,[c],[{...e,phone:"08011111111"}],new Set(),now).allowed).toBe(false);
});
it("shares the 7-day contact interval across channels and excludes active cases",()=>{
 const data={candidates:[c],evidence:[e],suppressed:new Set<string>()};
 expect(groupNewsletterCandidates(config,data,[],now).groups[0].candidates).toHaveLength(1);
 const lock={contact_key:emailKey(c.email),last_sent_at:new Date(now-86400000).toISOString(),message:{status:"accepted"}};
 expect(groupNewsletterCandidates(config,data,[lock],now).groups).toHaveLength(0);
 expect(groupNewsletterCandidates(config,data,[{...lock,last_sent_at:"2025-01-01",message:{status:"unknown"}}],now).groups).toHaveLength(0);
 expect(groupNewsletterCandidates(config,{...data,candidates:[{...c,status:"選考中"}]},[],now).groups).toHaveLength(0);
});
it("calculates full UTF16 segments, fails on excessive length and does not invent a price",()=>{
 expect(smsEstimate("あ".repeat(70),6).estimatedYen).toBe(6);
 expect(smsEstimate("あ".repeat(71),6).segments).toBe(2);
 expect(smsEstimate("あ".repeat(660),null)).toMatchObject({segments:10,estimatedYen:null});
 expect(()=>smsEstimate("あ".repeat(661),6)).toThrow();expect(()=>smsEstimate("求人🚚",6)).toThrow();
 expect(smsEstimate("a\nb",6).length).toBe(4);
});
it("validates channels, optional jobs and bounded public-only AI input",()=>{
 expect(newsletterInput({...config,jobIds:[]}).ids).toEqual([]);
 expect(()=>newsletterInput({...config,theme:"jobs",jobIds:[]})).toThrow();
 expect(()=>newsletterInput({...config,jobIds:["one","two"]})).toThrow();
 expect(()=>newsletterInput({...config,channel:"both",jobIds:[]})).toThrow();
 expect(newsletterTemplate("preparation","sms").body.length).toBeLessThan(141);
 const body=buildNewsletterRequest("preparation",[],"test-model","sms");
 expect(body).not.toContain(c.name);expect(body).not.toContain(c.email);expect(body).not.toContain(c.phone);expect(body).not.toContain("200〜500");
});
it("binds channel to signed links and preserves legacy click tokens",()=>{
 const id="10000000-0000-4000-8000-000000000001";
 const token=clickToken(id,"job1","newsletter","sms");
 expect(verifyClickToken(token)).toEqual({id,jobId:"job1",delivery:"newsletter",channel:"sms"});
 expect(verifyClickToken(token.replace("newsletter-sms","newsletter"))).toBeNull();
 expect(verifyClickToken(clickToken(id,"job1"))).toEqual({id,jobId:"job1"});
 const u=new URL(trackedDestination(id,"job1","newsletter","sms"));expect(u.searchParams.get("utm_source")).toBe("ridejob_newsletter");expect(u.searchParams.get("utm_medium")).toBe("sms");
});
