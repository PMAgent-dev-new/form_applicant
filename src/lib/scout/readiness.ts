import { senderConfig, scoutGmailUserEmail } from "./config";
import { checkGmailSender } from "@/lib/email/gmail-client";

export async function scoutSenderReady(): Promise<boolean> {
  try {
    senderConfig();
    return await checkGmailSender(scoutGmailUserEmail());
  }
  catch { console.warn('scout_sender_auth_failed', 'sender_configuration'); return false; }
}
