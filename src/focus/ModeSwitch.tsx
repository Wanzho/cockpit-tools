import { useRef, useState } from 'react';
import { Check, Network, UserRound } from 'lucide-react';
import { listCodexAccounts } from '../services/codexService';
import { listInstances } from '../services/codexInstanceService';
import { activateCodexLocalAccess, getCodexLocalAccessState } from '../services/codexLocalAccessService';
import { useCodexAccountStore } from '../stores/useCodexAccountStore';
import { useApiServiceAccountMask } from '../components/codex/CodexApiServiceFields';
import {
  getCodexPlanBadgePresentation,
  isStandardCodexOAuthAccount,
  isCodexChatgptPlanAccount,
} from '../types/codex';
import { CODEX_API_SERVICE_BIND_ID } from '../types/instance';
import { useFocus } from './Focus';

type Choice = { id: string; email: string; plan: string };
type Target = 'native' | 'gateway';

export function ModeSwitch({
  bound,
  running,
  loading,
  refresh,
  nativeId,
}: {
  bound?: boolean;
  running?: boolean;
  loading: boolean;
  refresh: () => void;
  nativeId?: string;
}) {
  const { go } = useFocus();
  const mask = useApiServiceAccountMask();
  const [target, setTarget] = useState<Target | null>(null);
  const [options, setOptions] = useState<Choice[]>([]);
  const [id, setId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const blocked = busy || loading;
  const nativeActive = bound === false && !!nativeId;
  async function prepare(next: Target) {
    if (blocked || lock.current) return;
    setNote('');
    setTarget(next);
    if (next === 'gateway') return;
    setBusy(true);
    lock.current = true;
    setOptions([]);
    setId('');
    try {
      const choices = (await listCodexAccounts())
        .filter((a) => isStandardCodexOAuthAccount(a) && !isCodexChatgptPlanAccount(a))
        .map((a) => ({ id: a.id, email: a.email, plan: getCodexPlanBadgePresentation(a).label }));
      setOptions(choices);
      const pro = choices.filter((a) => a.plan.toUpperCase() === 'PRO 200');
      if (pro.length === 1) setId(pro[0].id);
      else if (choices.length === 1) setId(choices[0].id);
    } catch {
      setTarget(null);
      setNote('无法读取本机账号，请重新读取后再试。');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function apply() {
    if (blocked || lock.current || !target) return;
    const gateway = target === 'gateway';
    if (!gateway && !options.some((a) => a.id === id)) return;
    lock.current = true;
    setBusy(true);
    setNote('正在核对默认实例…');
    try {
      const before = (await listInstances()).find((p) => p.isDefault);
      if (
        !before ||
        bound === undefined ||
        (before.bindAccountId === CODEX_API_SERVICE_BIND_ID) !== bound
      ) {
        setNote('实例状态已变化或无法确认，请核对后重新选择。');
        return;
      }
      if (before.modelRouting?.enabled) {
        setNote('默认实例已配置分模型路由。请在完整模式的应用多开中检查设置，避免覆盖现有规则。');
        return;
      }
      setNote('正在切换默认实例，请稍候…');
      if (gateway) {
        const service = await getCodexLocalAccessState();
        const pool = service.collection;
        if (!pool?.accountIds.some((x) => !pool.pausedAccountIds?.includes(x))) {
          setNote('网关没有启用的成员，请先检查成员与优先级。');
          return;
        }
        const result = await activateCodexLocalAccess();
        if (result.terminalLaunchError || result.projectStateDeferred || !result.running) {
          setNote('网关或客户端尚未就绪，请检查连接和启动状态。');
          return;
        }
      } else {
        const result = await useCodexAccountStore
          .getState()
          .switchAccount(id, { launchAfterSwitch: true });
        if (result.id !== id) throw new Error('account mismatch');
      }
      const after = (await listInstances()).find((p) => p.isDefault);
      const confirmed =
        after &&
        after.id === before.id &&
        (gateway
          ? after.bindAccountId === CODEX_API_SERVICE_BIND_ID
          : !after.modelRouting?.enabled && (!after.bindAccountId || after.bindAccountId === id));
      setNote(
        confirmed
          ? gateway
            ? '默认实例已配置为使用网关。'
            : '默认实例已切回原生账号。'
          : '未确认切换结果，请核对默认实例。',
      );
    } catch {
      setNote('切换未完成或已取消。请核对当前状态，避免重复启动。');
    } finally {
      lock.current = false;
      setBusy(false);
      setTarget(null);
      refresh();
    }
  }
  return (
    <div className="fc-modes">
      <div className="fc-actions" role="group" aria-label="默认 Codex 实例连接方式">
        <button
          disabled={blocked || nativeActive || bound === undefined}
          aria-pressed={nativeActive}
          onClick={() => void prepare('native')}
        >
          {nativeActive ? <Check /> : <UserRound />}使用原生账号
        </button>
        <button
          disabled={blocked || bound === true || bound === undefined}
          aria-pressed={bound === true}
          onClick={() => void prepare('gateway')}
        >
          {bound ? <Check /> : <Network />}使用 Cockpit 网关
        </button>
      </div>
      {target && (
        <div className="fc-mode-confirm">
          <strong>{target === 'native' ? '切回原生登录' : '切换到 Cockpit 网关'}</strong>
          {target === 'native' &&
            (!options.length ? (
              busy ? (
                <p>读取账号中…</p>
              ) : (
                <button onClick={() => go('codex', 'add')}>添加原生账号</button>
              )
            ) : (
              <label>
                登录账号{' '}
                <select disabled={busy} value={id} onChange={(e) => setId(e.target.value)}>
                  <option value="">选择账号</option>
                  {options.map((a, i) => (
                    <option key={a.id} value={a.id}>
                      {i + 1}. {mask(a.email)} · {a.plan}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          <p>
            {target === 'native'
              ? '将重新启动默认 Codex，网关服务保持原状态。'
              : (running ? '默认 Codex 将改用网关。' : '将启用网关并切换默认 Codex。') +
                '请求可能由其他成员账号处理。'}
            切换可能中断当前对话和运行中的任务，请先保存工作。
          </p>
          <div className="fc-actions">
            <button disabled={busy} onClick={() => setTarget(null)}>
              取消
            </button>
            <button
              className="fc-primary"
              disabled={blocked || (target === 'native' && !id)}
              onClick={() => void apply()}
            >
              确认切换
            </button>
          </div>
        </div>
      )}
      {note && <p role="status">{note}</p>}
    </div>
  );
}
