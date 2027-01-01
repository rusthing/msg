/**
 * # 死信页（挂在「死信」菜单上的包装页）
 *
 * 三件事：
 * 1. 顶部把未处理死信按原消息主题聚合（定位卡 166 · 邮件 54），点主题即筛选到对应行；
 * 2. 表格自动多选 + 「批量标记已处理」：后端只有单条 `/msg/dead-letter/handle`，
 *    前端串行调用并显示进度，失败项列出并保留勾选可重试；
 * 3. 详情抽屉底部提供「复制原始负载」（格式化 JSON，一键复制）。
 */
import { useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Check, ClipboardCopy, RefreshCw } from 'lucide-react';
import {
  Badge,
  Button,
  ErrorBlock,
  Field,
  Hint,
  Panel,
  PasswordInput,
  Skeleton,
} from '@/components/ui/primitives';
import { Modal, useToast } from '@/components/ui/overlay';
import { verifyAuditPassword } from '@/components/ui/audit-password';
import type { SpecBatchContext } from '@/components/SpecTable';
import type { Row as MsgRow } from '@/api/types';
import { deadLetterApi } from '@/api/deadLetter';
import { entityOf } from '@/entities';
import { useAsync } from '@/lib/useAsync';
import {
  deadSubjectShortName,
  loadDeadOverview,
  type DeadOverview,
} from '@/lib/dead-letter-overview';
import { errorMessage, shortId } from '@/lib/format';
import { copyText } from '@/lib/utils';
import EntityPage from './EntityPage';

const DEAD_LETTER_ENTITY = entityOf('dead-letter')!;

interface BatchItem {
  key: string;
  subject: string;
  reason?: string;
  error?: string;
}

function prettyPayload(raw: unknown): string {
  const text = raw === undefined || raw === null ? '' : String(raw);
  if (!text) return '';
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function CopyPayloadButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="xs"
      icon={copied ? <Check size={13} className="text-success" /> : <ClipboardCopy size={13} />}
      onClick={async () => {
        if (await copyText(value)) {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1400);
        }
      }}
    >
      {copied ? '已复制' : '复制原始负载'}
    </Button>
  );
}

export default function DeadLetterPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const [searchParams] = useSearchParams();
  const subject = searchParams.get('subject') ?? '';

  const overview = useAsync<DeadOverview | null>(
    loadDeadOverview,
    [],
    null,
    'msg-dead-letter-overview',
  );

  /** 当前批次的上下文（用于完成后 reload / clear / setKeys） */
  const batchContextRef = useRef<SpecBatchContext<MsgRow> | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchItems, setBatchItems] = useState<BatchItem[]>([]);
  const [auditPassword, setAuditPassword] = useState('');
  const [batchError, setBatchError] = useState('');
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [failures, setFailures] = useState<BatchItem[]>([]);

  const openBatch = (context: SpecBatchContext<MsgRow>) => {
    batchContextRef.current = context;
    const rowsById = new Map(context.rows.map((row) => [String(row.id), row]));
    setBatchItems(
      context.keys.map((key) => {
        const row = rowsById.get(key);
        return {
          key,
          subject: row ? String(row.subject ?? '') : `#${shortId(key)}`,
          reason: row ? String(row.reason ?? '') : undefined,
        };
      }),
    );
    setAuditPassword('');
    setBatchError('');
    setFailures([]);
    setProgress({ done: 0, total: 0 });
    setBatchOpen(true);
  };

  const runHandle = async (targets: BatchItem[]) => {
    setRunning(true);
    setFailures([]);
    setProgress({ done: 0, total: targets.length });
    const failed: BatchItem[] = [];
    let done = 0;
    for (const item of targets) {
      try {
        await deadLetterApi.markHandled(item.key);
      } catch (reason) {
        failed.push({ ...item, error: errorMessage(reason) });
      }
      done += 1;
      setProgress({ done, total: targets.length });
    }
    setRunning(false);
    setFailures(failed);
    const context = batchContextRef.current;
    const succeeded = targets.length - failed.length;
    if (failed.length === 0) {
      toast.success('已标记为已处理', `共 ${targets.length} 条`);
      setBatchOpen(false);
      context?.reload();
      context?.clear();
    } else {
      toast.error(`有 ${failed.length} 条处理失败`, `成功 ${succeeded} 条，失败项已列出，可重试`);
      // 只保留失败项勾选，方便直接重试
      context?.setKeys(failed.map((item) => item.key));
      context?.reload();
    }
    overview.reload();
  };

  const confirmBatch = async () => {
    if (running) return;
    if (!auditPassword.trim()) {
      setBatchError('请输入审核口令');
      return;
    }
    setBatchError('');
    setRunning(true);
    try {
      await verifyAuditPassword(auditPassword);
    } catch (reason) {
      setRunning(false);
      setBatchError(errorMessage(reason));
      return;
    }
    // 口令已通过，接下来逐条调用标记已处理（内部会再置 running 状态）
    await runHandle(failures.length > 0 ? failures.map(({ error: _error, ...item }) => item) : batchItems);
  };

  const gotoSubject = (next: string) => {
    navigate(next ? `/dead-letter?subject=${encodeURIComponent(next)}` : '/dead-letter');
  };

  const overviewGroups = overview.data?.groups ?? [];
  const activeGroup = overviewGroups.find((group) => group.subject === subject);
  const summaryText = overview.data
    ? `未处理 ${overview.data.total} 条${overview.data.simulated > 0 ? `（含模拟 ${overview.data.simulated} 条）` : ''}`
    : undefined;

  const detailExtra = useMemo(
    () => (record: MsgRow) => {
      const payload = prettyPayload(record.payload);
      return (
        <div className="rounded-lg border border-line bg-sunken/40 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-semibold text-ink">原始负载</span>
            <CopyPayloadButton value={payload} />
          </div>
          {payload ? (
            <pre className="mt-2 max-h-[300px] overflow-auto rounded-md border border-line bg-surface px-2.5 py-2 font-mono text-[11.5px] leading-5 whitespace-pre-wrap break-words text-ink">
              {payload}
            </pre>
          ) : (
            <p className="mt-2 text-[12px] text-muted">原始负载为空。</p>
          )}
        </div>
      );
    },
    [],
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <Panel
        className="shrink-0"
        title="未处理死信"
        description={summaryText}
        actions={
          <Button
            size="xs"
            variant="ghost"
            icon={<RefreshCw size={12} />}
            loading={overview.loading}
            onClick={overview.reload}
          >
            刷新
          </Button>
        }
      >
        {overview.error && !overview.data ? (
          <ErrorBlock error={overview.error} onRetry={overview.reload} title="死信聚合读取失败" />
        ) : !overview.data ? (
          <Skeleton className="h-8 w-full" />
        ) : overviewGroups.length === 0 ? (
          <p className="text-[12.5px] text-muted">没有未处理的死信。</p>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => gotoSubject('')}
              className={
                subject
                  ? 'inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-[12px] text-ink-soft transition-colors hover:border-line-strong hover:text-ink'
                  : 'inline-flex items-center gap-1.5 rounded-full border border-accent/40 bg-accent-soft px-2.5 py-1 text-[12px] font-medium text-accent-strong'
              }
            >
              全部
              <span className="tnum text-[11px] opacity-75">{overview.data.total}</span>
            </button>
            {overviewGroups.map((group) => {
              const active = subject === group.subject;
              return (
                <button
                  key={group.subject}
                  type="button"
                  title={`${group.subject}\n最近原因：${group.latest?.reason ?? '—'}`}
                  onClick={() => gotoSubject(group.subject)}
                  className={
                    active
                      ? 'inline-flex max-w-full items-center gap-1.5 rounded-full border border-accent/40 bg-accent-soft px-2.5 py-1 text-[12px] font-medium text-accent-strong'
                      : 'inline-flex max-w-full items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-[12px] text-ink-soft transition-colors hover:border-line-strong hover:text-ink'
                  }
                >
                  <span className="shrink-0">{deadSubjectShortName(group.subject)}</span>
                  <span className="truncate font-mono text-[10.5px] opacity-70">{group.subject}</span>
                  <span className="tnum shrink-0 font-semibold">{group.count}</span>
                </button>
              );
            })}
            {overview.data.truncated ? (
              <span className="text-[11.5px] text-warn">数量超过单次聚合上限，仅按最近记录统计</span>
            ) : null}
          </div>
        )}
        {subject ? (
          <p className="mt-2 text-[11.5px] text-muted">
            当前按主题筛选：<span className="font-mono text-ink">{subject}</span>
            {activeGroup ? `（未处理 ${activeGroup.count} 条）` : ''}
            {activeGroup?.latest?.reason ? ` · 最近原因：${activeGroup.latest.reason}` : ''}
          </p>
        ) : null}
      </Panel>

      <div className="min-h-0 flex-1">
        <EntityPage
          key={subject || 'all'}
          config={DEAD_LETTER_ENTITY}
          initialDraft={subject ? { subject } : undefined}
          detailExtra={detailExtra}
          batchActions={(context) => (
            <Button
              size="xs"
              variant="primary"
              onClick={() => openBatch(context)}
            >
              批量标记已处理
            </Button>
          )}
        />
      </div>

      {/* 批量标记已处理：逐条串行调用，显示进度与失败项 */}
      <Modal
        open={batchOpen}
        title="批量标记已处理"
        onClose={() => {
          if (!running) setBatchOpen(false);
        }}
        width="max-w-[560px]"
        footer={
          <>
            <Button onClick={() => setBatchOpen(false)} disabled={running}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={running}
              onClick={() => void confirmBatch()}
            >
              {failures.length > 0
                ? `重试失败项（${failures.length} 条）`
                : `标记已处理（${batchItems.length} 条）`}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Hint tone="neutral">
            只把选中死信的「已处理」置为是，原始负载、转入原因与投递次数都保持不变；处理完成后仍可在列表里按条件筛选查看。
          </Hint>
          <div className="rounded-lg border border-line bg-sunken/40 px-3 py-2 text-[12.5px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink-soft">
                已选 <b className="tnum">{batchItems.length}</b> 条未处理死信
              </span>
              {running ? (
                <span className="tnum text-[12px] text-accent">
                  正在处理 {progress.done} / {progress.total}…
                </span>
              ) : null}
            </div>
            {running ? (
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line">
                <div
                  className="h-full rounded-full bg-accent transition-[width]"
                  style={{ width: progress.total > 0 ? `${(progress.done / progress.total) * 100}%` : '0%' }}
                />
              </div>
            ) : null}
            {batchItems.length > 0 ? (
              <div className="mt-2 flex max-h-[96px] flex-wrap gap-1 overflow-y-auto">
                {batchItems.slice(0, 12).map((item) => (
                  <Badge key={item.key} tone="neutral">
                    {deadSubjectShortName(item.subject)} · {shortId(item.key)}
                  </Badge>
                ))}
                {batchItems.length > 12 ? (
                  <span className="text-[11.5px] text-muted">其余 {batchItems.length - 12} 条</span>
                ) : null}
              </div>
            ) : null}
          </div>

          {failures.length > 0 ? (
            <div className="rounded-lg border border-danger/25 bg-danger-soft/50 px-3 py-2">
              <p className="text-[12.5px] font-medium text-danger">
                以下 {failures.length} 条处理失败（已保留勾选，可重试）：
              </p>
              <ul className="mt-1.5 flex max-h-[140px] flex-col gap-1 overflow-y-auto text-[11.5px] leading-5 text-ink-soft">
                {failures.map((item) => (
                  <li key={item.key} className="break-words">
                    <span className="font-mono">{deadSubjectShortName(item.subject)} · {shortId(item.key)}</span>
                    <span className="text-danger"> — {item.error || '未知错误'}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <Field
            label="审核口令（未设置时使用登录口令）"
            htmlFor="dead-letter-batch-audit-password"
            required
            hint="批量标记已处理属于高风险操作，需要输入审核口令确认；没有设置审核口令时，输入登录口令即可。"
            error={batchError || undefined}
          >
            <PasswordInput
              id="dead-letter-batch-audit-password"
              autoComplete="off"
              autoFocus
              value={auditPassword}
              disabled={running}
              placeholder="请输入审核口令（未设置时填登录口令）"
              onChange={(event) => setAuditPassword(event.target.value)}
            />
          </Field>
        </div>
      </Modal>
    </div>
  );
}
