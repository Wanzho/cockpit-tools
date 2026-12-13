import {
  getCodexQuotaWindows,
  getCodexPlanBadgePresentation,
  isCodexApiKeyAccount,
  isCodexPendingOAuthAccount,
  type CodexAccount,
} from '../types/codex';
import type { Account } from '../types/account';
import { getAntigravityTierBadge } from '../utils/account';
import type { Row } from './Focus';
type Mask = (v: string) => string;

export function codexRow(a: CodexAccount, id: string | null | undefined, mask: Mask): Row {
  return {
    id: a.id,
    current: id === a.id,
    name: mask(a.email || (isCodexApiKeyAccount(a) ? 'API' : 'Codex')),
    plan: getCodexPlanBadgePresentation(a).label,
    warning: a.quota_error ? '额度读取失败，数据可能已过期' : undefined,
    blocked: isCodexPendingOAuthAccount(a) ? '待授权' : undefined,
    metrics: getCodexQuotaWindows(a.quota).map((w) => ({
      label: w.label,
      value: w.percentage,
      reset: w.resetTime,
    })),
  };
}
export function agyRow(a: Account, id: string | null | undefined, mask: Mask): Row {
  const q = a.quota;
  const groups = q?.quota_summary_groups?.flatMap((g) =>
    g.windows.map((w) => ({
      label: g.name + ' · ' + w.period,
      value: w.summary_exhausted ? 0 : w.percentage,
      reset: w.reset_time,
    })),
  );
  return {
    id: a.id,
    current: id === a.id,
    name: mask(a.email),
    plan: q?.subscription_tier ? getAntigravityTierBadge(q).label : '',
    warning:
      a.quota_error || q?.quota_data_stale || q?.quota_summary_stale ? '额度可能已过期' : undefined,
    blocked: a.pending_oauth ? '待授权' : a.disabled || q?.is_forbidden ? '账号不可用' : undefined,
    metrics: groups?.length
      ? groups
      : (q?.models ?? []).map((m) => ({
          label: m.display_name || m.name,
          value: m.summary_exhausted ? 0 : m.percentage,
          reset: m.reset_time,
        })),
  };
}
