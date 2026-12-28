// The code a person sent and the time they sent it, kept until the server's whole answer is here. If it gets lost,
// sending the code again sends the same time, and Pincast counts the same card, person and time once.
const KEPT = 'lantern_walk_check_in'

export async function checkIn(typed) {
  const code = typed.trim().toUpperCase()
  let kept = JSON.parse(localStorage.getItem(KEPT))
  if (kept?.code !== code) kept = { code, at: new Date().toISOString() }
  localStorage.setItem(KEPT, JSON.stringify(kept))

  const res = await fetch('/api/check-in', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(kept),
  }).catch(() => null)
  const body = await res?.json().catch(() => null)
  // Without the whole answer, or after a 429 or a 5xx, the collect may be recorded: keep its time for the next try.
  if (body && res.status !== 429 && res.status < 500) localStorage.removeItem(KEPT)
  if (!res?.ok || !body) throw new Error(body?.error || "Couldn't reach the app. Send the code again.")
  return body
}
