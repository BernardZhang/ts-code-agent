import {
  Check,
  ChevronUp,
  Plus,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import {
  ApprovalDecision,
  ApprovalMode,
  ApprovalRuleKind,
  ExecutionMode,
  type ApprovalRule,
} from '../../../src/ui-contract.js';
import { Badge, Button } from '../../components/ui/index.js';
import type { ApprovalPolicyStore } from '../../stores/approval-policy-store.js';
import {
  APPROVAL_MODE_OPTIONS,
  PRESET_APPROVAL_RULES,
  formatRulePattern,
  parseCommandPrefixInput,
} from './approval-policy.js';

const DECISION_LABELS: Record<ApprovalDecision, string> = {
  [ApprovalDecision.ALLOW]: '允许',
  [ApprovalDecision.ASK]: '询问',
  [ApprovalDecision.DENY]: '拒绝',
};

const DECISION_BADGE_VARIANTS: Record<
  ApprovalDecision,
  'success' | 'outline' | 'destructive'
> = {
  [ApprovalDecision.ALLOW]: 'success',
  [ApprovalDecision.ASK]: 'outline',
  [ApprovalDecision.DENY]: 'destructive',
};

function ModeIcon({
  mode,
  className,
}: {
  mode: ApprovalMode;
  className?: string;
}) {
  switch (mode) {
    case ApprovalMode.MANUAL:
      return <Shield aria-hidden="true" className={className} />;
    case ApprovalMode.AUTO:
      return <ShieldCheck aria-hidden="true" className={className} />;
    case ApprovalMode.FULL_ACCESS:
      return <ShieldAlert aria-hidden="true" className={className} />;
    case ApprovalMode.CUSTOM:
      return <SlidersHorizontal aria-hidden="true" className={className} />;
  }
}

export interface ApprovalModeSelectorProps {
  store: ApprovalPolicyStore;
  executionMode: ExecutionMode;
  disabled?: boolean;
}

export function ApprovalModeSelector({
  store,
  executionMode,
  disabled = false,
}: ApprovalModeSelectorProps) {
  const mode = useStore(store, (state) => state.mode);
  const rules = useStore(store, (state) => state.rules);
  const [open, setOpen] = useState(false);
  const [confirmingFullAccess, setConfirmingFullAccess] = useState(false);
  const [newPrefix, setNewPrefix] = useState('');
  const [newDecision, setNewDecision] = useState<ApprovalDecision>(
    ApprovalDecision.ALLOW,
  );
  const [ruleError, setRuleError] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
        setConfirmingFullAccess(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        setConfirmingFullAccess(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const currentOption =
    APPROVAL_MODE_OPTIONS.find((option) => option.mode === mode) ??
    APPROVAL_MODE_OPTIONS[0]!;

  const isFullAccess = mode === ApprovalMode.FULL_ACCESS;
  const presetIds = new Set(PRESET_APPROVAL_RULES.map((rule) => rule.id));
  const customRules = rules.filter((rule) => !presetIds.has(rule.id));

  const handleSelectMode = (nextMode: ApprovalMode) => {
    setRuleError('');
    if (
      nextMode === ApprovalMode.FULL_ACCESS &&
      mode !== ApprovalMode.FULL_ACCESS
    ) {
      setConfirmingFullAccess(true);
      return;
    }
    setConfirmingFullAccess(false);
    store.getState().setMode(nextMode);
    if (nextMode !== ApprovalMode.CUSTOM) {
      setOpen(false);
    }
  };

  const handleConfirmFullAccess = () => {
    store.getState().setMode(ApprovalMode.FULL_ACCESS);
    setConfirmingFullAccess(false);
    setOpen(false);
  };

  const handleAddCustomRule = () => {
    const tokens = parseCommandPrefixInput(newPrefix);
    if (!tokens) {
      setRuleError('请输入 1–8 个命令前缀词元（例如 pnpm test）');
      return;
    }
    const rule: ApprovalRule = {
      id: `custom-${crypto.randomUUID().slice(0, 8)}`,
      kind: ApprovalRuleKind.COMMAND_PREFIX,
      pattern: tokens,
      decision: newDecision,
    };
    store.getState().addRule(rule);
    setNewPrefix('');
    setRuleError('');
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={`审批权限：${currentOption.title}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setConfirmingFullAccess(false);
          setOpen((prev) => !prev);
        }}
        className={
          isFullAccess
            ? 'inline-flex h-8 items-center gap-1.5 rounded-md border border-warning/60 bg-warning-surface px-2.5 text-xs font-medium text-warning transition-colors hover:bg-warning-surface/80 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50'
            : 'inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-surface-subtle px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50'
        }
      >
        <ModeIcon
          mode={mode}
          className={
            isFullAccess
              ? 'h-3.5 w-3.5 shrink-0 text-warning'
              : 'h-3.5 w-3.5 shrink-0 text-accent'
          }
        />
        <span>{currentOption.title}</span>
        <ChevronUp
          aria-hidden="true"
          className="h-3 w-3 shrink-0 text-muted-foreground"
        />
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="审批权限设置"
          className="absolute bottom-full left-0 z-30 mb-2 w-80 rounded-lg border border-border-strong bg-surface p-2 shadow-md"
        >
          <div className="flex flex-col gap-1">
            {APPROVAL_MODE_OPTIONS.map((option) => {
              const selected = option.mode === mode;
              return (
                <button
                  key={option.mode}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => handleSelectMode(option.mode)}
                  className={
                    selected
                      ? 'flex w-full items-start gap-2.5 rounded-md bg-surface-muted px-2.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-ring'
                      : 'flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-ring'
                  }
                >
                  <ModeIcon
                    mode={option.mode}
                    className={
                      option.dangerous
                        ? 'mt-0.5 h-4 w-4 shrink-0 text-warning'
                        : 'mt-0.5 h-4 w-4 shrink-0 text-accent'
                    }
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={
                          option.dangerous
                            ? 'text-xs font-medium text-warning'
                            : 'text-xs font-medium text-foreground'
                        }
                      >
                        {option.title}
                      </span>
                      {option.dangerous ? (
                        <Badge
                          variant="warning"
                          className="px-1.5 py-0 text-[10px]"
                        >
                          高风险
                        </Badge>
                      ) : null}
                    </div>
                    <p className="m-0 mt-0.5 text-[11px] text-muted-foreground">
                      {option.subtitle}
                    </p>
                  </div>
                  {selected ? (
                    <Check
                      aria-hidden="true"
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent"
                    />
                  ) : null}
                </button>
              );
            })}
          </div>

          {confirmingFullAccess ? (
            <div
              role="alert"
              className="mt-2 rounded-md border border-warning/50 bg-warning-surface p-2.5 text-xs"
            >
              <p className="m-0 font-medium text-warning">
                确认开启「完全访问」？
              </p>
              <p className="m-0 mt-1 text-[11px] text-muted-foreground">
                开启后将自动放行本机命令执行授权，请仅在完全信任当前任务时使用。
              </p>
              <div className="mt-2 flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setConfirmingFullAccess(false)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={handleConfirmFullAccess}
                >
                  确认开启
                </Button>
              </div>
            </div>
          ) : null}

          {mode === ApprovalMode.CUSTOM ? (
            <div className="mt-2 space-y-2 border-t border-border pt-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-foreground">
                  自定义规则（优先级：拒绝 &gt; 询问 &gt; 允许）
                </span>
              </div>

              <div className="space-y-1">
                {PRESET_APPROVAL_RULES.map((preset) => {
                  const enabled = rules.some((rule) => rule.id === preset.id);
                  return (
                    <label
                      key={preset.id}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 text-[11px] hover:bg-surface-subtle"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={enabled}
                          onChange={() =>
                            store.getState().togglePresetRule(preset.id)
                          }
                          className="h-3.5 w-3.5 accent-accent"
                        />
                        <span className="truncate text-foreground">
                          {preset.note ?? formatRulePattern(preset)}
                        </span>
                      </span>
                      <Badge
                        variant={DECISION_BADGE_VARIANTS[preset.decision]}
                        className="shrink-0 px-1.5 py-0 text-[10px]"
                      >
                        {DECISION_LABELS[preset.decision]}
                      </Badge>
                    </label>
                  );
                })}
              </div>

              {customRules.length > 0 ? (
                <div className="space-y-1 border-t border-border pt-1.5">
                  {customRules.map((rule) => (
                    <div
                      key={rule.id}
                      className="flex items-center justify-between gap-1.5 rounded bg-surface-subtle px-2 py-1 text-[11px]"
                    >
                      <span className="truncate font-mono text-foreground">
                        {formatRulePattern(rule)}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <Badge
                          variant={DECISION_BADGE_VARIANTS[rule.decision]}
                          className="px-1.5 py-0 text-[10px]"
                        >
                          {DECISION_LABELS[rule.decision]}
                        </Badge>
                        <button
                          type="button"
                          aria-label={`删除规则 ${formatRulePattern(rule)}`}
                          onClick={() => store.getState().removeRule(rule.id)}
                          className="rounded p-0.5 text-muted-foreground hover:bg-surface-muted hover:text-destructive"
                        >
                          <Trash2 aria-hidden="true" className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="flex items-center gap-1 pt-1">
                <input
                  type="text"
                  aria-label="自定义命令前缀"
                  value={newPrefix}
                  onChange={(event) => {
                    setNewPrefix(event.target.value);
                    if (ruleError) {
                      setRuleError('');
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      handleAddCustomRule();
                    }
                  }}
                  placeholder="如 pnpm build"
                  className="h-7 min-w-0 flex-1 rounded border border-border-strong bg-surface px-2 font-mono text-[11px] text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
                />
                <select
                  aria-label="自定义规则动作"
                  value={newDecision}
                  onChange={(event) =>
                    setNewDecision(event.target.value as ApprovalDecision)
                  }
                  className="h-7 rounded border border-border-strong bg-surface px-1.5 text-[11px] text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <option value={ApprovalDecision.ALLOW}>允许</option>
                  <option value={ApprovalDecision.ASK}>询问</option>
                  <option value={ApprovalDecision.DENY}>拒绝</option>
                </select>
                <button
                  type="button"
                  aria-label="添加自定义规则"
                  onClick={handleAddCustomRule}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded border border-border-strong bg-surface-subtle text-foreground hover:bg-surface-muted"
                >
                  <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </div>
              {ruleError ? (
                <p role="alert" className="m-0 text-[11px] text-destructive">
                  {ruleError}
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="mt-2 border-t border-border pt-2 text-[11px] text-muted-foreground">
            {executionMode === ExecutionMode.ISOLATED_REVIEW
              ? '当前会话为隔离审阅模式：审批策略仅作用于命令执行授权，候选变更仍需人工审阅后批准交付。'
              : '当前会话为直接执行模式：审批策略作用于本机命令执行授权。'}
          </div>
        </div>
      ) : null}
    </div>
  );
}
