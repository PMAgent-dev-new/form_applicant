import { NextRequest } from "next/server";
import { protectedHandler,json } from "@/lib/scout/auth";
import { scoutSenderReady } from "@/lib/scout/readiness";
import { smsPreflight } from "@/lib/scout/newsletter-sms";
export const dynamic="force-dynamic";
export async function GET(req:NextRequest) {
 return protectedHandler(req,async(staff)=>{
   const [senderReady,sms]=await Promise.all([scoutSenderReady(),smsPreflight([]).catch(()=>null)]);
   const enabled=process.env.SCOUT_SEND_ENABLED==="true"&&process.env.NEWSLETTER_SEND_ENABLED==="true";
   return json({staff,senderReady,sendingEnabled:enabled&&senderReady,smsSendingEnabled:enabled&&process.env.NEWSLETTER_SMS_ENABLED==="true"&&sms?.ready===true,smsUnitYen:sms?.unitYen??null,aiEnabled:process.env.SCOUT_AI_ENABLED==="true"});
 });
}
