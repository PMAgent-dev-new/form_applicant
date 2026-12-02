import { ScoutError } from "./config";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const validScoutId = (id: unknown): id is string => typeof id === "string" && uuid.test(id);
function day(value:string) {
 if(!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new ScoutError("日付を確認してください",400);
 const d=new Date(value+"T00:00:00+09:00");
 if(!Number.isFinite(d.getTime()) || new Date(d.getTime()+9*3600000).toISOString().slice(0,10)!==value)throw new ScoutError("日付を確認してください",400);
 return d;
}
export function analyticsFilter(q:URLSearchParams) {
 for(const k of q.keys())if(!["from","to","job","staff","batch","offset"].includes(k)||q.getAll(k).length!==1)throw new ScoutError("集計条件を確認してください",400);
 const now=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
 const from=q.get("from")||now.slice(0,7)+"-01",to=q.get("to")||now;
 const start=day(from),end=new Date(day(to).getTime()+86400000);
 if(end<=start || end.getTime()-start.getTime()>366*86400000)throw new ScoutError("集計期間は366日以内で指定してください",400);
 const job=q.get("job")||null,staff=q.get("staff")||null,batch=q.get("batch")||null;
 if(job&&!/^[a-zA-Z0-9_-]{1,100}$/.test(job) || staff&&!uuid.test(staff) || batch&&!uuid.test(batch))throw new ScoutError("集計条件を確認してください",400);
 const offsetText=q.get("offset")||"0";
 if(!/^\d{1,6}$/.test(offsetText)||Number(offsetText)>100000)throw new ScoutError("ページを確認してください",400);
 return {from,to,start:start.toISOString(),until:end.toISOString(),job,staff,batch,offset:Number(offsetText)};
}
