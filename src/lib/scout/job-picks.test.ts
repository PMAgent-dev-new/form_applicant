import { expect, it } from "vitest";
import { messageJobs, pickJobIds, pickReasons } from "./job-picks";
const job={id:"first",title:"整備士",company:"見本企業",region:"埼玉県",url:"https://ridejob.jp/job/first",updatedAt:"2026-12-03"};
it("accepts one to three unique public IDs and rejects malformed picks",()=>{
 expect(pickJobIds(["first","second","third"])).toHaveLength(3);
 for(const ids of [[],["a","a"],["a","b","c","d"],["https://other.example"],[null]])expect(()=>pickJobIds(ids)).toThrow();
 expect(messageJobs({job_id:"first",job_snapshot:job})).toEqual([job]);
 expect(()=>messageJobs({job_id:"other",job_snapshot:job,job_picks:[job]})).toThrow();
});
it("requires a bounded plain-text reason for every selected job",()=>{
 expect(pickReasons([" 整備の仕事です。 "],1)).toEqual(["整備の仕事です。"]);
 for(const reasons of [[],[""],["https://other.example"],["<img src=x>"],["a\nb"],["あ".repeat(241)]])expect(()=>pickReasons(reasons,1)).toThrow();
});
