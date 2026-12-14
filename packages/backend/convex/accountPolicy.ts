// Closed by default. Operators invite owners by adding exact email addresses.
export function isBetaEmailAllowed(email: string): boolean {
  const allowed = (process.env.BETA_ALLOWED_EMAILS ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
  return allowed.includes(email.trim().toLowerCase())
}

export async function sendAccountEmail(
  email: string,
  url: string,
  subject: string
) {
  const apiKey = process.env.RESEND_API_KEY
  const from = process.env.AUTH_EMAIL_FROM
  if (!apiKey || !from) throw new Error("ACCOUNT_EMAIL_NOT_CONFIGURED")
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [email],
      subject,
      text: `${subject}: ${url}`,
    }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error("ACCOUNT_EMAIL_FAILED")
}
