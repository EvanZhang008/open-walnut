/** ORG rules and memory of one node (src/web/routes/org-rules-v1.ts). */
import { apiDelete, apiGet, apiPost, apiPut } from './client';

export type OrgRuleKind = 'rule' | 'memory';

export interface OrgRuleItem { text: string; source?: string; at?: string; by?: string }

export interface OrgRulesView {
  node: { id: string; name: string; level: 'ceo' | 'vp' | 'director' };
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
  apiPost<OrgRulesView>(at(node), { kind, text, ...(source ? { source } : {}) }, { quietStatuses: [400] });

export const editOrgRule = (node: string, kind: OrgRuleKind, n: number, change: { text?: string; source?: string }): Promise<OrgRulesView> =>
  apiPut<OrgRulesView>(`${at(node)}/${kind}/${n}`, change, { quietStatuses: [400] });

export const deleteOrgRule = (node: string, kind: OrgRuleKind, n: number): Promise<OrgRulesView> =>
  apiDelete<OrgRulesView>(`${at(node)}/${kind}/${n}`, { quietStatuses: [400] });
