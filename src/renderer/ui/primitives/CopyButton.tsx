import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { copyText } from '../../lib/clipboard';
import { useUi } from '../../store/ui';
import { Button, IconButton } from './Button';

/**
 * Copies `text`, and says so for a moment. When the copy fails it says that instead: a button
 * that claims a copy that did not happen sends people looking for the fault elsewhere.
 */
export function CopyButton({
  text,
  label = 'Copy',
  variant = 'icon',
  onCopied,
}: {
  text: string;
  label?: string;
  /** `button` shows the word next to the icon, for the main thing to copy on a screen. */
  variant?: 'icon' | 'button';
  onCopied?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const toast = useUi((s) => s.toast);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const copy = (): void => {
    void copyText(text).then((ok) => {
      if (!ok) {
        toast({
          tone: 'error',
          title: 'Could not copy',
          message: 'Select the text and copy it yourself.',
        });
        return;
      }
      setCopied(true);
      onCopied?.();
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1600);
    });
  };
  const icon = copied ? (
    <Check size={13} className="text-success" aria-hidden />
  ) : (
    <Copy size={13} aria-hidden />
  );
  if (variant === 'button')
    return (
      <Button size="sm" icon={icon} onClick={copy} aria-label={copied ? 'Copied' : label}>
        {copied ? 'Copied' : 'Copy'}
      </Button>
    );
  return (
    <IconButton label={copied ? 'Copied' : label} size="xs" onClick={copy}>
      {icon}
    </IconButton>
  );
}
