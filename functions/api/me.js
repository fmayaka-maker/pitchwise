import { json, readSession } from '../_lib.js';

export async function onRequestGet({ env, request }) {
  let user = null;
  try { user = await readSession(env, request); } catch (e) { /* database not ready */ }
  return json({ user });
}
