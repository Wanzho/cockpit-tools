import { createContext, useContext, useState, type ReactNode } from 'react';
import {
  Activity,
  ArrowRight,
  Boxes,
  CircleHelp,
  FileClock,
  Home,
  LayoutGrid,
  Plus,
  RefreshCw,
  Settings2,
  Trash2,
  Undo2,
  UsersRound,
  Wrench,
} from 'lucide-react';
import type { Page } from '../types/navigation';
import { CodexIcon } from '../components/icons/CodexIcon';
import { AntigravityIcon } from '../components/icons/AntigravityIcon';
import './focus.css';

export type Destination =
  | 'accounts'
  | 'sessions'
  | 'instances'
  | 'resume'
  | 'members'
  | 'gateway'
  | 'restore'
  | 'home'
  | 'logs'
  | 'add'
  | 'trash';
export const Focus = createContext({
  simple: false,
  target: 'home' as Destination,
  seq: 0,
  go: (_page: Page, _target?: Destination) => {},
  full: () => {},
});
export const useFocus = () => useContext(Focus);
export const preference = 'cockpit.focus.v1';
export function useMode() {
  const [simple, setSimple] = useState(() => {
    try {
      return localStorage.getItem(preference) !== 'full';
    } catch {
      return true;
    }
  });
  return [
    simple,
    (next: boolean) => {
      setSimple(next);
      try {
        localStorage.setItem(preference, next ? 'simple' : 'full');
      } catch {
        /* session only */
      }
    },
  ] as const;
}
export function Brand({ codex }: { codex: boolean }) {
  return codex ? (
    <CodexIcon size={22} />
  ) : (
    <AntigravityIcon className="fc-logo" style={{ width: 22, height: 22 }} />
  );
}
export function FocusNav({ page, onLogs }: { page: Page; onLogs: () => void }) {
  const { go, target, full } = useFocus();
  const recovery = page === 'dashboard' && target === 'restore';
  const item = (
    id: Page,
    icon: ReactNode,
    name: string,
    to: Destination = 'accounts',
    active = page === id,
  ) => (
    <button type="button" aria-current={active ? 'page' : undefined} onClick={() => go(id, to)}>
      {icon}
      {name}
    </button>
  );
  return (
    <nav className="fc-nav" aria-label="常用功能">
      <strong>
        <span>
          <Boxes size={19} />
        </span>
        Cockpit
      </strong>
      {item('dashboard', <Home />, '首页', 'home', page === 'dashboard' && !recovery)}
      <small>账号与额度</small>
      {item('codex', <Brand codex />, 'Codex')}
      {item('overview', <Brand codex={false} />, 'Antigravity')}
      <small>连接与维护</small>
      {item('codex-api-service', <Activity />, 'Codex 网关', 'gateway')}
      {item('dashboard', <Undo2 />, '恢复与排查', 'restore', recovery)}
      <div className="fc-spacer" />
      <button onClick={onLogs}>
        <FileClock />
        运行日志
      </button>
      {item('settings', <Settings2 />, '设置')}
      <button onClick={full}>
        <LayoutGrid />
        完整模式
      </button>
    </nav>
  );
}

export type Metric = { label: string; value: number; reset?: number | string };
export type Row = {
  id: string;
  name: string;
  plan: string;
  current: boolean;
  metrics: Metric[];
  warning?: string;
  blocked?: string;
};
export function Meters({ metrics }: { metrics: Metric[] }) {
  const visible = metrics.filter((m) => Number.isFinite(m.value));
  if (!visible.length) return <small>暂无额度数据</small>;
  const meter = (m: Metric, i: number) => {
    const percent = Math.min(100, Math.max(0, m.value));
    const date = new Date(typeof m.reset === 'number' ? m.reset * 1000 : m.reset || '');
    return (
      <div key={i} className="fc-meter">
        <div>
          <span>{m.label === 'Weekly' ? '每周' : m.label === '5h' ? '5 小时' : m.label}</span>
          <b>{Math.round(percent)}%</b>
        </div>
        <div className="fc-track">
          <i
            style={{ width: percent + '%', background: percent < 20 ? 'var(--fc-alert)' : undefined }}
          />
        </div>
        {Number.isFinite(date.getTime()) && (
          <small>
            {date.toLocaleString('zh-CN', {
              month: 'numeric',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })}{' '}
            重置
          </small>
        )}
      </div>
    );
  };
  return (
    <div className="fc-meters">
      {visible.slice(0, 2).map(meter)}
      {visible.length > 2 && (
        <details>
          <summary>其他 {visible.length - 2} 项额度</summary>
          {visible.slice(2).map(meter)}
        </details>
      )}
    </div>
  );
}
export function AccountList({
  rows,
  codex,
  add,
  trash,
  refresh,
  activate,
  busy,
  title,
}: {
  rows: Row[];
  codex: boolean;
  add: () => void;
  trash: () => void;
  refresh: (id: string) => void;
  activate: (id: string) => void;
  busy: boolean;
  title: string;
}) {
  const { go, full } = useFocus();
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState('');
  const filtered = rows.filter((r) =>
    (r.name + ' ' + r.plan).toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <section className="fc-page">
      <header>
        <div>
          <h1>{title}</h1>
          <p>查看剩余额度和重置时间。切换登录可能重启客户端。</p>
        </div>
        <button className="fc-primary" onClick={add}>
          <Plus />
          添加账号
        </button>
      </header>
      <div className="fc-actions">
        <input
          type="search"
          aria-label="搜索账号或套餐"
          placeholder="搜索账号或套餐"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {codex ? (
          <button onClick={() => go('codex-api-service', 'members')}>
            <UsersRound />
            成员与优先级
          </button>
        ) : (
          <button onClick={() => go('antigravity-usage')}>
            <Activity />
            用量明细
          </button>
        )}
        <button onClick={trash}>
          <Trash2 />
          回收站
        </button>
      </div>
      {!filtered.length && <p>{rows.length ? '没有匹配的账号' : '还没有账号，点击右上角添加。'}</p>}
      {filtered.map((r) => (
        <article className="fc-row" key={r.id}>
          <div>
            <strong>{r.name}</strong>
            <div className="fc-tags">
              {r.current && <em>当前</em>} {r.plan}
            </div>
            {r.warning && <small className="fc-warning">{r.warning}</small>}
            {r.blocked && <small>{r.blocked}</small>}
          </div>
          <Meters metrics={r.metrics} />
          <div className="fc-actions">
            <button disabled={busy} onClick={() => refresh(r.id)}>
              <RefreshCw />
              刷新
            </button>
            {!r.current && !r.blocked && (
              <button disabled={busy} onClick={() => setPending(r.id)}>
                切换登录
              </button>
            )}
          </div>
          {pending === r.id && !r.current && !r.blocked && (
            <div className="fc-confirm">
              切换到此账号可能中断当前任务。确认已保存工作？
              <button onClick={() => setPending('')}>取消</button>
              <button
                disabled={busy}
                onClick={() => {
                  setPending('');
                  activate(r.id);
                }}
              >
                继续切换
              </button>
            </div>
          )}
        </article>
      ))}
      <div className="fc-actions">
        {codex && <button onClick={() => go('codex', 'sessions')}>会话管理</button>}
        <button onClick={() => go(codex ? 'codex' : 'instances', 'instances')}>应用多开</button>
        <button onClick={full}>
          更多工具与批量操作 <ArrowRight />
        </button>
      </div>
    </section>
  );
}

export function Recovery() {
  const { go } = useFocus();
  const link = (name: string, desc: string, page: Page, dest: Destination) => (
    <button className="fc-link" key={name} onClick={() => go(page, dest)}>
      <span>
        <strong>{name}</strong>
        <small>{desc}</small>
      </span>
      <ArrowRight />
    </button>
  );
  return (
    <section className="fc-page">
      <header>
        <div>
          <h1>恢复与排查</h1>
          <p>先选择遇到的问题。打开这些页面不会重发消息或覆盖记录。</p>
        </div>
        <Wrench />
      </header>
      <h2>聊天与连接</h2>
      {link('找回 Codex 会话', '检查聊天记录和所属实例。', 'codex', 'sessions')}
      {link('启动时续跑任务', '选择实例和会话。启用并保存后，启动时会自动发送续跑提示。', 'codex', 'resume')}
      {link(
        '网关断开，消息一直重连',
        '检查服务是否运行，以及默认实例是否依赖网关。',
        'codex-api-service',
        'gateway',
      )}
      {link(
        '查看失败请求',
        '429 可能是限流或额度不足，504 表示超时。先确认任务是否执行过。',
        'codex-api-service',
        'logs',
      )}
      <h2>已删除的账号</h2>
      {link('Codex 回收站', '选择要恢复的账号。', 'codex', 'trash')}
      {link('Antigravity 回收站', '选择要恢复的账号。', 'overview', 'trash')}
      <details>
        <summary>
          <CircleHelp size={15} /> 为什么恢复后没有自动回复？
        </summary>
        <p>找回聊天记录不会自动重跑任务。确认最后一次操作的结果，再从原对话继续。</p>
      </details>
    </section>
  );
}
