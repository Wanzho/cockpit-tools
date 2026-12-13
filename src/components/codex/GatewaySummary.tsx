import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { UserRound, Layers, Activity, ArrowUpRight, TriangleAlert } from 'lucide-react';
import { queryCodexLocalAccessRequestLogs } from '../../services/codexLocalAccessService';
import type { CodexLocalAccessUsageEvent } from '../../types/codexLocalAccess';
import './GatewaySummary.css';

type Recent = Pick<CodexLocalAccessUsageEvent, 'timestamp' | 'email' | 'success' | 'httpStatus'>;

interface Props {
  identity: string;
  current: boolean;
  running: boolean;
  available: number;
  total: number;
  cooling: number;
  mask: (text: string) => string;
  updatedAt: number;
  onLogs: () => void;
  onTimeouts: () => void;
}

export function GatewaySummary(props: Props) {
  const [recent, setRecent] = useState<Recent | null>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stale = false;
    queryCodexLocalAccessRequestLogs({ page: 1, pageSize: 1 }).then(({ events }) => {
      if (stale) return;
      const last = events[0];
      setFailed(false);
      setRecent(last ? { timestamp: last.timestamp, email: last.email,
        success: last.success, httpStatus: last.httpStatus } : null);
    }).catch(() => { if (!stale) setFailed(true); });
    return () => { stale = true; };
  }, [props.updatedAt]);
  return <GatewaySummaryPanel {...props} recent={recent} failed={failed} />;
}

export function GatewaySummaryPanel({ identity, current, running, available, total,
  cooling, mask, onLogs, onTimeouts, recent, failed }: Props & { recent?: Recent | null; failed: boolean }) {
  const { t } = useTranslation();
  const key = 'codex.apiService.summary.';
  const time = recent && new Date(recent.timestamp).toLocaleString();
  const status = recent?.httpStatus;
  return <section className="gateway-summary" aria-label={t(key + 'title')}>
    <div className="gateway-columns">
      <div>
        <span><UserRound />{t(key + 'identity')}</span>
        <strong>{identity || t(key + 'none')}</strong>
        <small>{t(key + 'identityHelp')}</small>
      </div>
      <div>
        <span><Layers />{t(key + 'pool')}</span>
        <strong>{available} / {total} · {t(key + 'cooling', { count: cooling })}</strong>
        <small>{t(key + 'poolHelp')}</small>
      </div>
      <div>
        <span><Activity />{t(key + 'latest')}</span>
        <strong>{failed ? t(key + 'failed') : recent?.email ? mask(recent.email)
          : recent === undefined ? '…' : t(key + 'unknown')}</strong>
        <small>{!failed && recent && <>{time} · <b className={recent.success ? '' : 'gateway-error'}>
          {status || t(key + (recent.success ? 'ok' : 'error'))}</b> · </>}
          <button type="button" onClick={onLogs}>{t(key + 'logs')}<ArrowUpRight /></button>
        </small>
      </div>
    </div>
    {current && <p role="status"><TriangleAlert />{t(key + (running ? 'warning' : 'offline'))}</p>}
    <details>
      <summary>{t(key + 'diagnose')}</summary>
      {['429', '409', '504'].map(code => <div key={code} className="gateway-reason">
        <b>{code}</b><span>{t(key + code)}</span>
      </div>)}
      <button type="button" onClick={onTimeouts}>{t(key + 'timeouts')}<ArrowUpRight /></button>
    </details>
  </section>;
}
