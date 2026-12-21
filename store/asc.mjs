// Minimal App Store Connect API client. Key comes from Bitwarden via env (ASC_KEY_B64, ASC_KEY_ID, ASC_ISSUER).
import crypto from "node:crypto";
const key = crypto.createPrivateKey(Buffer.from(process.env.ASC_KEY_B64, "base64").toString());
function jwt() {
  const h = { alg: "ES256", kid: process.env.ASC_KEY_ID, typ: "JWT" };
  const now = Math.floor(Date.now() / 1000);
  const p = { iss: process.env.ASC_ISSUER, iat: now, exp: now + 900, aud: "appstoreconnect-v1" };
  const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const sig = crypto.sign("sha256", Buffer.from(`${b(h)}.${b(p)}`), { key, dsaEncoding: "ieee-p1363" });
  return `${b(h)}.${b(p)}.${sig.toString("base64url")}`;
}
export async function api(method, path, body) {
  const r = await fetch("https://api.appstoreconnect.apple.com" + path, {
    method, headers: { authorization: `Bearer ${jwt()}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  return { status: r.status, json: t ? JSON.parse(t) : null };
}
