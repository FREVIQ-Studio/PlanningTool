// 설정창 카테고리 등록부(0.7.1, Orca 142). 설정창은 여기 등록된 카테고리와 칸(section)만 그린다.
//
// 새 칸 끼우는 법
//  1) 이미 자리가 있는 카테고리(모양 'theme', 음성·비디오 'voice')는 slots/<카테고리>.tsx의 배열에
//     { id, title, keywords, Component } 하나를 넣는다. 다른 파일은 건드리지 않아도 된다.
//  2) 그 밖의 카테고리에 칸을 더할 때는 아무 모듈에서나 registerSettingsSection('<카테고리 id>', {...})를
//     부른다(그 모듈이 앱 시작 때 불러와져야 한다).
//  3) 새 카테고리는 categories.tsx의 CORE_CATEGORIES에 더하거나 registerSettingsCategory({...})로 넣는다.
import type { ComponentType, ReactNode } from 'react';

export type SettingsGroup = 'user' | 'app' | 'admin';
export const SETTINGS_GROUP_LABEL: Record<SettingsGroup, string> = { user: '사용자 설정', app: '앱 설정', admin: '관리자 전용' };
export const SETTINGS_GROUP_ORDER: SettingsGroup[] = ['user', 'app', 'admin'];

export interface SettingsSection {
  /** 카테고리 안에서 겹치지 않는 이름 */
  id: string;
  /** 검색 결과와 대응표에 쓰는 칸 이름 */
  title: string;
  /** 설정 검색에 걸릴 낱말 */
  keywords?: string[];
  /** 칸 내용. 보통 <Card>를 돌려준다. 보일 것이 없으면 null */
  Component: ComponentType;
  /** 작을수록 위. 기본 100 */
  order?: number;
}

export interface SettingsContext { isAdminRole: boolean }

export interface SettingsCategory {
  id: string;
  label: string;
  group: SettingsGroup;
  /** 그룹 안 순서. 작을수록 위 */
  order: number;
  Icon?: ComponentType<{ size?: number }>;
  keywords?: string[];
  sections: SettingsSection[];
  /** 칸이 하나도 없을 때 보일 안내(자리만 만든 카테고리) */
  placeholder?: ReactNode;
  /** false면 목록에서 숨긴다. admin 그룹은 따로 isAdminRole을 본다 */
  visible?: (ctx: SettingsContext) => boolean;
}

const extraCategories: SettingsCategory[] = [];
const extraSections = new Map<string, SettingsSection[]>();

export function registerSettingsCategory(category: SettingsCategory) {
  const i = extraCategories.findIndex((c) => c.id === category.id);
  if (i >= 0) extraCategories[i] = category; else extraCategories.push(category);
}

export function registerSettingsSection(categoryId: string, section: SettingsSection) {
  const list = extraSections.get(categoryId) ?? [];
  const i = list.findIndex((s) => s.id === section.id);
  if (i >= 0) list[i] = section; else list.push(section);
  extraSections.set(categoryId, list);
}

/** 기본 카테고리와 등록된 것을 합쳐 보일 순서로 돌려준다 */
export function mergeCategories(core: SettingsCategory[], ctx: SettingsContext): SettingsCategory[] {
  const all = [...core.filter((c) => !extraCategories.some((e) => e.id === c.id)), ...extraCategories];
  return all
    .filter((c) => (c.group !== 'admin' || ctx.isAdminRole) && (c.visible?.(ctx) ?? true))
    .map((c) => ({ ...c, sections: [...c.sections, ...(extraSections.get(c.id) ?? [])].sort((a, b) => (a.order ?? 100) - (b.order ?? 100)) }))
    .sort((a, b) => SETTINGS_GROUP_ORDER.indexOf(a.group) - SETTINGS_GROUP_ORDER.indexOf(b.group) || a.order - b.order);
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '');

/** 검색어의 낱말이 모두 칸(카테고리 이름 포함)에 들어 있으면 맞는 것으로 본다 */
export function matchSection(category: SettingsCategory, section: SettingsSection, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean).map(norm);
  if (!words.length) return true;
  const hay = norm([category.label, ...(category.keywords ?? []), section.title, ...(section.keywords ?? [])].join('|'));
  return words.every((w) => hay.includes(w));
}

/** 검색 결과: 맞는 칸이 있는 카테고리만, 그 안의 맞는 칸만 */
export function searchSettings(categories: SettingsCategory[], query: string): { category: SettingsCategory; sections: SettingsSection[] }[] {
  return categories
    .map((category) => ({ category, sections: category.sections.filter((s) => matchSection(category, s, query)) }))
    .filter((r) => r.sections.length > 0);
}
