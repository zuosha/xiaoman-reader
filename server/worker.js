// 小满阅读器账号与同步后端（Cloudflare Workers + D1）
// 接口：
//   POST /api/auth/send-code   { email }                 发送邮箱验证码
//   POST /api/auth/register    { email, code, password } 注册，返回 token
//   POST /api/auth/login       { email, password }       登录，返回 token
//   GET  /api/sync/:key                                  读取同步数据（需 token）
//   PUT  /api/sync/:key        { value, updatedAt }      写入同步数据（需 token，最后写入者胜）
// 同步数据按 key 存 JSON 文本，客户端复用现有 WebDAV 的 library 结构。

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,PUT,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  });
}

function b64url(bytes) {
  let s = '';
  bytes.forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)));
}

async function signToken(env, userId) {
  const header = b64url(new TextEncoder().encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payload = b64url(new TextEncoder().encode(JSON.stringify({
    sub: userId, exp: Math.floor(Date.now() / 1000) + 30 * 24 * 3600,
  })));
  const sig = b64url(await hmac(env.JWT_SECRET, `${header}.${payload}`));
  return `${header}.${payload}.${sig}`;
}

async function verifyToken(env, token) {
  const parts = (token || '').split('.');
  if (parts.length !== 3) return null;
  const sig = b64url(await hmac(env.JWT_SECRET, `${parts[0]}.${parts[1]}`));
  if (sig !== parts[2]) return null;
  try {
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (payload.exp < Date.now() / 1000) return null;
    return payload.sub;
  } catch { return null; }
}

async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 100000, hash: 'SHA-256' },
    key, 256,
  );
  return b64url(new Uint8Array(bits));
}

async function sendCodeEmail(env, email, code) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.MAIL_FROM || 'noreply@xiaomanreader.cn',
      to: [email],
      subject: '小满阅读器验证码',
      text: `你的验证码是 ${code}，10 分钟内有效。如果不是你本人操作，请忽略这封邮件。`,
    }),
  });
  if (!res.ok) throw new Error(`邮件发送失败 ${res.status}`);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const path = url.pathname;

    try {
      if (path === '/api/auth/send-code' && request.method === 'POST') {
        const { email } = await request.json();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email || '')) return json({ error: '邮箱格式不正确' }, 400);
        const code = String(Math.floor(100000 + Math.random() * 900000));
        await env.DB.prepare(
          'INSERT INTO email_codes (email, code, expires_at) VALUES (?, ?, ?) ON CONFLICT(email) DO UPDATE SET code = excluded.code, expires_at = excluded.expires_at',
        ).bind(email, code, Date.now() + 10 * 60 * 1000).run();
        await sendCodeEmail(env, email, code);
        return json({ ok: true });
      }

      if (path === '/api/auth/register' && request.method === 'POST') {
        const { email, code, password } = await request.json();
        if (!password || password.length < 6) return json({ error: '密码至少 6 位' }, 400);
        const row = await env.DB.prepare('SELECT code, expires_at FROM email_codes WHERE email = ?').bind(email).first();
        if (!row || row.code !== code || row.expires_at < Date.now()) return json({ error: '验证码不正确或已过期' }, 400);
        const exists = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
        if (exists) return json({ error: '该邮箱已注册，请直接登录' }, 400);
        const id = crypto.randomUUID();
        const salt = crypto.randomUUID();
        const hash = await hashPassword(password, salt);
        await env.DB.prepare(
          'INSERT INTO users (id, email, password_hash, salt, created_at) VALUES (?, ?, ?, ?, ?)',
        ).bind(id, email, hash, salt, Date.now()).run();
        await env.DB.prepare('DELETE FROM email_codes WHERE email = ?').bind(email).run();
        return json({ token: await signToken(env, id), email });
      }

      if (path === '/api/auth/login' && request.method === 'POST') {
        const { email, password } = await request.json();
        const user = await env.DB.prepare('SELECT id, password_hash, salt FROM users WHERE email = ?').bind(email).first();
        if (!user) return json({ error: '邮箱或密码不正确' }, 400);
        const hash = await hashPassword(password || '', user.salt);
        if (hash !== user.password_hash) return json({ error: '邮箱或密码不正确' }, 400);
        return json({ token: await signToken(env, user.id), email });
      }

      const syncMatch = path.match(/^\/api\/sync\/(.+)$/);
      if (syncMatch) {
        const auth = request.headers.get('Authorization') || '';
        const userId = await verifyToken(env, auth.replace(/^Bearer /, ''));
        if (!userId) return json({ error: '未登录或登录已过期' }, 401);
        const key = decodeURIComponent(syncMatch[1]);
        if (request.method === 'GET') {
          const row = await env.DB.prepare(
            'SELECT value, updated_at FROM sync_data WHERE user_id = ? AND key = ?',
          ).bind(userId, key).first();
          if (!row) return json({ value: null, updatedAt: 0 });
          return json({ value: row.value, updatedAt: row.updated_at });
        }
        if (request.method === 'PUT') {
          const { value, updatedAt } = await request.json();
          const row = await env.DB.prepare(
            'SELECT updated_at FROM sync_data WHERE user_id = ? AND key = ?',
          ).bind(userId, key).first();
          if (row && row.updated_at > updatedAt) {
            return json({ ok: false, error: '云端数据更新', updatedAt: row.updated_at }, 409);
          }
          await env.DB.prepare(
            'INSERT INTO sync_data (user_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
          ).bind(userId, key, value, updatedAt).run();
          return json({ ok: true });
        }
      }

      return json({ error: 'not found' }, 404);
    } catch (err) {
      return json({ error: String(err.message || err) }, 500);
    }
  },
};
