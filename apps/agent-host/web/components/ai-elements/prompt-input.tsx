import {
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { cn } from '../../lib/utils.js';
import { Textarea } from '../ui/textarea.js';

export interface PromptInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  header?: ReactNode;
  footer?: ReactNode;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  className?: string;
}

export function PromptInput({
  value,
  onChange,
  onSubmit,
  onKeyDown,
  placeholder,
  disabled,
  ariaLabel,
  header,
  footer,
  textareaRef,
  className,
}: PromptInputProps) {
  const composingRef = useRef(false);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composingRef.current || event.nativeEvent.isComposing) {
      return;
    }
    onKeyDown?.(event);
    if (event.defaultPrevented || event.key !== 'Enter') {
      return;
    }
    if (!event.shiftKey || event.metaKey || event.ctrlKey) {
      event.preventDefault();
      if (!disabled) {
        onSubmit();
      }
    }
  };

  return (
    <div
      className={cn(
        'flex flex-col gap-2 rounded-xl border border-border-strong bg-surface p-2.5 shadow-xs transition-shadow focus-within:border-accent focus-within:ring-2 focus-within:ring-ring/20',
        className,
      )}
    >
      {header ? (
        <div className="border-b border-border pb-2">{header}</div>
      ) : null}
      <Textarea
        ref={textareaRef}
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
