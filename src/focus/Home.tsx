import { isStandardCodexOAuthAccount } from '../types/codex';
import { ModeSwitch } from './ModeSwitch';
import { invoke } from '@tauri-apps/api/core';
import { getCodexAccount } from '../services/codexService';
import { useEffect, useState } from 'react';
import { ArrowRight, RefreshCw, Plus, Activity, UsersRound } from 'lucide-react';
import { useAccountStore } from '../stores/useAccountStore';
import { useCodexAccountStore } from '../stores/useCodexAccountStore';
import { useApiServiceAccountMask } from '../components/codex/CodexApiServiceFields';
import { useAntigravityRuntimeTarget } from '../hooks/useAntigravityRuntimeTarget';
import { ANTIGRAVITY_CLIENT_LABELS } from '../utils/antigravityRuntimeTarget';
import { getCodexLocalAccessState } from '../services/codexLocalAccessService';
import { listInstances } from '../services/codexInstanceService';
import { CODEX_API_SERVICE_BIND_ID } from '../types/instance';
import { Brand, Meters, useFocus, type Row } from './Focus';
import { codexRow, agyRow } from './rows';

export function FocusHome() {
  const codex = useCodexAccountStore((s) => s.currentAccount);
  const target = useAntigravityRuntimeTarget();
  const agy = useAccountStore((s) => s.currentAccountsByTarget[target]);
  const mask = useApiServiceAccountMask();
  const [nativeRow, setNativeRow] = useState<Row | null>(null);
  const [tick, reload] = useState(0);
  const [status, setStatus] = useState<{ running?: boolean; bound?: boolean; error?: boolean }>({});
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let stale = false;
    setLoading(true);
    void Promise.allSettled([
      getCodexLocalAccessState(),
      listInstances(),
      useCodexAccountStore.getState().fetchCurrentAccount({ throwOnError: true }),
      useAccountStore.getState().fetchCurrentAccount(target, { fresh: true }),
    ]).then(async ([gateway, instances, c, a]) => {
      if (stale) return;
      const profile =
        instances.status === 'fulfilled' ? instances.value.find((i) => i.isDefault) : undefined;
      let native: Row | null = null;
      if (
        profile?.bindAccountId !== CODEX_API_SERVICE_BIND_ID &&
        !useCodexAccountStore.getState().currentAccount
      ) {
        const identity = await invoke<[string, string | null] | null>(
          'codex_profile_display_identity',
        ).catch(() => null);
        if (identity) {
          const [email, id] = identity;
          const match = id ? await getCodexAccount(id).catch(() => null) : null;
          native = match
            ? codexRow(match, id, mask)
            : {
                id: '',
                name: email ? mask(email) : 'ChatGPT',
                plan: '',
                current: true,
                metrics: [],
                warning: '已检测到本机登录，未能唯一匹配保存的账号。',
              };
        }
      }
      if (stale) return;
      setNativeRow(native);
      setStatus({
        running: gateway.status === 'fulfilled' ? gateway.value.running : undefined,
        bound: profile ? profile.bindAccountId === CODEX_API_SERVICE_BIND_ID : undefined,
        error: c.status === 'rejected' || a.status === 'rejected',
      });
      setLoading(false);
    });
    return () => {
      stale = true;
    };
  }, [target, tick, mask]);
  return (
    <HomePanel
      nativeId={nativeRow?.id || (codex && isStandardCodexOAuthAccount(codex) ? codex.id : undefined)}
      codex={codex ? codexRow(codex, codex.id, mask) : nativeRow}
      agy={agy && agyRow(agy, agy.id, mask)}
      title={ANTIGRAVITY_CLIENT_LABELS[target]}
      {...status}
      loading={loading}
      refresh={() => reload((t) => t + 1)}
    />
  );
}

export function HomePanel({
  nativeId,
  codex,
  agy,
  title,
  running,
  bound,
  error,
  loading,
  refresh,
}: {
  nativeId?: string;
  codex?: Row | null;
  agy?: Row | null;
  title: string;
  running?: boolean;
  bound?: boolean;
  error?: boolean;
  loading: boolean;
  refresh: () => void;
}) {
  const { go } = useFocus();
  const card = (row: Row | null | undefined, isCodex: boolean) => {
    const page = isCodex ? 'codex' : 'overview';
    return (
      <article className="fc-card">
        <header>
          <h2>
            <Brand codex={isCodex} />
            {isCodex ? 'Codex' : title}
          </h2>
          <em>{row?.plan}</em>
        </header>
        <small>{isCodex && bound ? '默认实例使用网关 · 下方为登录信息' : '当前登录'}</small>
        <strong>
          {row?.name || (loading ? '正在读取…' : isCodex ? '未能确认本机登录状态' : '未识别到登录账号')}
        </strong>
        {row?.warning && <small className="fc-warning">{row.warning}</small>}
        {row && <Meters metrics={row.metrics} />}
        <footer>
          <button onClick={() => go(page, 'accounts')}>
            管理账号 <ArrowRight />
          </button>
          <button onClick={() => go(page, 'add')}>
            <Plus />
            添加账号
          </button>
        </footer>
      </article>
    );
  };
  return (
    <section className="fc-page">
      <header>
        <div>
          <h1>首页</h1>
          <p>这里显示上次记录的剩余额度。进入账号页可刷新单个账号。</p>
        </div>
        <button onClick={refresh} disabled={loading}>
          <RefreshCw />
          {loading ? '读取中' : '重新读取'}
        </button>
      </header>
      {error && <p role="alert">部分登录状态读取失败，显示的记录可能已过期。</p>}
      <div className="fc-pair">
        {card(codex, true)}
        {card(agy, false)}
      </div>
      <article className="fc-card">
        <header>
          <h2>
            <Activity />
            Codex 连接方式
          </h2>
          <em>{running === undefined ? '网关状态未知' : running ? '网关运行中' : '网关已停止'}</em>
        </header>
        <ModeSwitch
          bound={bound}
          running={running}
          loading={loading}
          refresh={refresh}
          nativeId={nativeId}
        />
        <strong>
          {bound === undefined
            ? '未确认默认实例的连接方式'
            : bound
              ? '默认实例已配置为使用网关'
              : nativeId
                ? '默认实例使用原生账号'
                : '默认实例未绑定此网关'}
        </strong>
        <p>
          {bound
            ? '网关负责分配请求，实际处理账号请看请求记录。停用可能导致断线。'
            : '网关是本机的请求转发服务。直接登录 Codex 时无需启用。'}
        </p>
        <div className="fc-actions">
          <button onClick={() => go('codex-api-service', 'gateway')}>管理网关服务</button>
          <button onClick={() => go('codex-api-service', 'members')}>
            <UsersRound />
            成员与优先级
          </button>
          <button onClick={() => go('codex-api-service', 'logs')}>请求记录</button>
        </div>
      </article>
      <button className="fc-link" onClick={() => go('dashboard', 'restore')}>
        <span>
          <strong>找不到聊天、账号或连接失败？</strong>
          <small>打开恢复与排查</small>
        </span>
        <ArrowRight />
      </button>
    </section>
  );
}
