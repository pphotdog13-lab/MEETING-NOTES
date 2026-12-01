// 簡單的通行碼保護：API 會花你的 Cloudflare / Anthropic 額度，不能讓陌生人隨便呼叫。
// 通行碼放在 Cloudflare 後台的密鑰 APP_PASSCODE；沒設定時一律拒絕（fail closed）。

export function checkPasscode(request: Request): Response | null {
  const expected = process.env.APP_PASSCODE;
  if (!expected) {
    return Response.json(
      { error: "伺服器尚未設定 APP_PASSCODE，請先在 Cloudflare 後台設定。" },
      { status: 500 },
    );
  }
  const given = request.headers.get("x-passcode") ?? "";
  if (!timingSafeEqual(given, expected)) {
    return Response.json({ error: "通行碼錯誤" }, { status: 401 });
  }
  return null;
}

export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  }
  return diff === 0;
}
