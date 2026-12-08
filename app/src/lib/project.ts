export const projectUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
export const projectScope = projectUrl ? new URL(projectUrl).host : 'local';
