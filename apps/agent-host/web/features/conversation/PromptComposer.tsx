import { Send, Square } from 'lucide-react';
import type { HostClient } from '../../api/index.js';
import { PromptInput } from '../../components/ai-elements/index.js';
import { Button } from '../../components/ui/index.js';
import type { ModelPreferenceStore } from '../../stores/index.js';
import { ModelSelector } from '../models/index.js';

export interface PromptComposerProps {
  client: HostClient;
  modelStore: ModelPreferenceStore;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel?: (() => void) | undefined;
  isRunning: boolean;
  isCancelling?: boolean | undefined;
  canStart: boolean;
  placeholder: string;
}

export function PromptComposer({
  client,
  modelStore,
  value,
  onChange,
  onSubmit,
  onCancel,
  isRunning,
  isCancelling = false,
  canStart,
  placeholder,
}: PromptComposerProps) {
  return (
    <PromptInput
      ariaLabel="任务输入"
      value={value}
      onChange={onChange}
      onSubmit={onSubmit}
      disabled={isRunning || !canStart}
      placeholder={placeholder}
      footer={
        <>
          <div className="flex items-center gap-2">
            <ModelSelector
              client={client}
              modelStore={modelStore}
              disabled={isRunning}
            />
            <span className="text-[11px] text-muted-foreground">
              Cmd/Ctrl + Enter 发送
            </span>
          </div>
          <div className="flex items-center gap-2">
            {isRunning && onCancel ? (
              <Button
                size="sm"
                variant="destructive"
                disabled={isCancelling}
                onClick={onCancel}
              >
                <Square aria-hidden="true" className="h-3.5 w-3.5" />
                {isCancelling ? '停止中...' : '停止'}
              </Button>
            ) : null}
            <Button
              size="sm"
              disabled={isRunning || !canStart || !value.trim()}
              onClick={onSubmit}
            >
              <Send aria-hidden="true" className="h-3.5 w-3.5" />
              发送
            </Button>
          </div>
        </>
      }
    />
  );
}
