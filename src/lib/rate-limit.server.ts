import { getRequestIP } from '@tanstack/react-start/server';
import { supabaseAdmin } from '@/integrations/supabase/client.server';

/** Throws a friendly error when the caller's IP has used up its allowance for `bucket`. */
export async function enforceRateLimit(bucket: string, limit: number, windowSeconds: number) {
  const ip = getRequestIP({ xForwardedFor: true }) ?? 'unknown';
  const { data, error } = await supabaseAdmin.rpc('check_rate_limit', {
    p_bucket: bucket, p_key: ip, p_limit: limit, p_window_seconds: windowSeconds,
  });
  if (error) {
    console.error('Rate limit check failed', error.message);
    throw new Error('Something went wrong. Please try again in a moment.');
  }
  if (data === false) throw new Error('Too many attempts. Please wait a little while and try again.');
}
