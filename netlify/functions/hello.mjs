import { getDatabase } from '@netlify/database';

export default async () => {
  let db;
  try {
    const rows = await getDatabase().sql`SELECT count(*)::int AS sites FROM sites`;
    db = rows[0];
  } catch (e) {
    db = { error: String(e.message || e).slice(0, 160) };
  }
  return Response.json({ ok: true, service: 'antfarm', fn: 'hello', db, dbEnv: Object.keys(process.env).filter((k) => k.startsWith('NETLIFY_DB')), at: new Date().toISOString() });
};
export const config = { path: '/fn/hello' };
