import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../../lib/utils.js';
import { Textarea } from '../ui/textarea.js';

export interface PromptInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  footer?: ReactNode;
  className?: string;
}

export function PromptInput({
  value,
  onChange,
  onSubmit,
  placeholder,
  disabled,
  ariaLabel,
  footer,
  className,
}: PromptInputProps) {
  const composingRef = useRef(false);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      composingRef.current ||
      event.nativeEvent.isComposing ||
      event.key !== 'Enter'
    ) {
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      if (!disabled) {
        onSubmit();
      }
    }
  };

  return (
    <div
      className={cn(
        'flex flex-col gap-2 rounded-lg border border-border-strong bg-surface p-2.5',
        className,
      )}
    >
      <Textarea
        aria-label={ariaLabel}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        rows={3}
        onChange={(event) => onChange(event.target.value)}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
        }}
        onKeyDown={handleKeyDown}
        className="min-h-16 resize-y border-0 bg-transparent p-1 focus-visible:outline-none"
      />
      {footer ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
          {footer}
        </div>
      ) : null}
    </div>
  );
}
