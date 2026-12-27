const projectIdFromUrl =
  import.meta.env.VITE_SUPABASE_URL?.trim() ||
  import.meta.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ||
  "https://ygtlhzlpgmpnvtysqbcs.supabase.co"

export const projectId =
  import.meta.env.VITE_SUPABASE_PROJECT_ID?.trim() ||
  (() => {
    try {
      return projectIdFromUrl
        ? new URL(projectIdFromUrl).hostname.split(".")[0]
        : ""
    } catch {
      return ""
    }
  })()

export const publicAnonKey =
  import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() ||
  import.meta.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ||
  "sb_publishable_ugRuZl-Sc4YW0vfTMXos5A_d-6O5gxP"