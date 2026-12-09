// v0.5.0 멘션 자동완성에 활성 AI 계정을 넣는다. AI는 명시적으로 멘션됐을 때만 알림을 받는다(서버 규칙).
import { useQuery } from '@tanstack/react-query';
import { select } from '../lib/api';
import { useAuth } from '../auth/AuthProvider';
import type { Mentionable } from '../v3/Mention';

export function useAiMembers() {
  const { offline } = useAuth();
  return useQuery({
    queryKey: ['v050-ai-members'], enabled: !offline, staleTime: 60_000,
    queryFn: () => select<Array<{ id: string; display_name: string }>>((s) => s.from('profiles').select('id,display_name')
      .eq('status', 'active').eq('is_ai', true).order('display_name').order('id')),
  });
}

export function withAi(people: Mentionable[], ai: Array<{ id: string; display_name: string }> | undefined): Mentionable[] {
  const seen = new Set(people.map((p) => p.id));
  return [...people, ...(ai ?? []).filter((a) => !seen.has(a.id)).map((a) => ({ id: a.id, display_name: a.display_name, is_ai: true }))];
}
