import { NextRequest } from "next/server";
import { protectedHandler,json,readInput } from "@/lib/scout/auth";
import { readProposal } from "@/lib/scout/batch";
import { createNewsletter,generateNewsletterCopy,newsletterList } from "@/lib/scout/newsletter-store";
import { ScoutError } from "@/lib/scout/config";
export const dynamic="force-dynamic";
export const maxDuration=60;
export async function GET(req:NextRequest) {
 return protectedHandler(req,async(staff)=>{
  const id=req.nextUrl.searchParams.get("id");
  return json(id?await readProposal(staff,id,"newsletter"):{proposals:await newsletterList(staff)});
 });
}
export async function POST(req:NextRequest) {
 return protectedHandler(req,async(staff)=>{
  const input=await readInput(req);
  if(input.action==="generate")return json(await generateNewsletterCopy(staff,input.id));
  if(input.action!=="create")throw new ScoutError("操作を確認してください",400);
  return json(await createNewsletter(staff,input));
 });
}
