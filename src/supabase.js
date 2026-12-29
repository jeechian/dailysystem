import { createClient } from '@supabase/supabase-js';
import { config } from './config.js';

const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

// Service-role client: bypasses RLS. Server use only; always filter by user_id.
export const admin = createClient(config.supabaseUrl, config.serviceKey, options);

// Fresh anon client per auth action, so sessions never leak between requests.
export const anon = () => createClient(config.supabaseUrl, config.anonKey, options);
