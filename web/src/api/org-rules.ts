/** ORG rules and memory of one node (src/web/routes/org-rules-v1.ts). */
import type { OrgRuleItem, OrgRuleKind, OrgRuleLevel } from '@open-walnut/org-tree';
import { apiDelete, apiGet, apiPost, apiPut } from './client';

export interface OrgRulesView {
  node: { id: string; name: string; level: OrgRuleLevel };
  rules: OrgRuleItem[];
  memory: OrgRuleItem[];
  /** Items a hand edit put past the limit: not read by any session. */
  over: number;
  file: string;
  limits: { items: number; sentences: number; chars: number };
}

const at = (node: string) => `/api/v1/org/rules/${encodeURIComponent(node)}`;

export const fetchOrgRules = (node: string): Promise<OrgRulesView> => apiGet<OrgRulesView>('/api/v1/org/rules', { node });

export const addOrgRule = (node: string, kind: OrgRuleKind, text: string, source?: string): Promise<OrgRulesView> =>
  apiPost<OrgRulesView>(at(node), { kind, text, ...(source ? { source } : {}) }, { quietStatuses: [400, 409] });

/** `was`: the item's words when its box opened; a list changed since is refused (409 changed). */
export const editOrgRule = (node: string, kind: OrgRuleKind, n: number, change: { text?: string; source?: string }, was: string): Promise<OrgRulesView> =>
  apiPut<OrgRulesView>(`${at(node)}/${kind}/${n}`, { ...change, was }, { quietStatuses: [400, 409] });

export const deleteOrgRule = (node: string, kind: OrgRuleKind, n: number, was: string): Promise<OrgRulesView> =>
  apiDelete<OrgRulesView>(`${at(node)}/${kind}/${n}?was=${encodeURIComponent(was)}`, { quietStatuses: [400, 409] });
