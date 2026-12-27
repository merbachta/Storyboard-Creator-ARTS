import { createClient } from "@supabase/supabase-js";
import { projectId, publicAnonKey } from "../utils/supabase/info";

export const isSupabaseConfigured = Boolean(projectId && publicAnonKey)

export const supabase = createClient(
  isSupabaseConfigured
    ? `https://${projectId}.supabase.co`
    : "https://project-not-configured.supabase.co",
  isSupabaseConfigured ? publicAnonKey : "not-configured",
);

export const BUCKET = "storyboard-images";
