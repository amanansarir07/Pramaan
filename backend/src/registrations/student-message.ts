export const studentLinkLifetime = 48 * 60 * 60 * 1000
export const studentSmsPrompt = 'Hello from Pramaan. Some details in your Grade 12 registration need review. Please check them and submit your response within 48 hours.'

export function studentSmsMessage(link: string) {
  return `${studentSmsPrompt} ${link}`
}
