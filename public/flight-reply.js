export async function readFlightReply(response, allowNull = false) {
  const invalidReply = () => new Error(`Could not read the desktop bridge response (HTTP ${response.status}). Restart AkiEFB and retry.`);
  if (!/^application\/json\b/iu.test(response.headers.get('Content-Type') ?? '')) throw invalidReply();
  const text = await response.text();
  let data;
  try { data = JSON.parse(text.trimStart()); }
  catch { throw invalidReply(); }
  if (!response.ok) throw new Error(data?.error || `Flight import failed (HTTP ${response.status}).`);
  if (data == null && !allowNull) throw invalidReply();
  return data;
}
