import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2"

const configured = () => !!(process.env.MAIL_FROM && process.env.AWS_ACCESS_KEY_ID)

const client = new SESv2Client({ region: process.env.SES_REGION || "us-east-1" })

export async function sendEmail(to: string, subject: string, html: string): Promise<void> {
  if (!configured()) return
  try {
    await client.send(
      new SendEmailCommand({
        FromEmailAddress: process.env.MAIL_FROM,
        Destination: { ToAddresses: [to] },
        Content: {
          Simple: {
            Subject: { Data: subject },
            Body: { Html: { Data: html } },
          },
        },
      }),
    )
  } catch (err) {
    console.error("[coop] email send failed:", err)
  }
}
