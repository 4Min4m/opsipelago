import type { AnchorHTMLAttributes, ButtonHTMLAttributes, MouseEvent, ReactNode } from 'react';
import { cx } from './cx';

/** components.md §1. Context = a boss, exam or badge action, in an island colour or the warning colour. */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'text' | 'context';
export type ButtonSize = 'lg' | 'md' | 'sm';
export type Tone = 'basecamp' | 'devops' | 'cloud' | 'sre' | 'platform' | 'linux' | 'devsecops' | 'dbre' | 'openshift' | 'ai' | 'ml' | 'warning';

interface Common {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** The colour of a `context` button. */
  tone?: Tone;
  /**
   * `true` shows the trailing dots and sets aria-busy. Pass `false` (not undefined) on a button that can load: its
   * dots slot is then always kept, so the width never changes when it starts or stops (width locked).
   */
  loading?: boolean;
  /** Disabled but still focusable (aria-disabled), so it can be found and explained; clicks do nothing. */
  disabled?: boolean;
  children: ReactNode;
}

type AsButton = Common & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'disabled'> & { href?: undefined };
type AsLink = Common & AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };
export type ButtonProps = AsButton | AsLink;

export function buttonClass({ variant = 'primary', size = 'md', tone, loading, disabled }: Partial<Common>, extra?: string): string {
  return cx('dq-btn', `dq-btn--${variant}`, `dq-btn--${size}`, variant === 'context' && `dq-tone--${tone ?? 'warning'}`, loading && 'is-loading', disabled && 'is-disabled', extra);
}

export function Button(props: ButtonProps) {
  const { variant, size, tone, loading, disabled, children, className, ...rest } = props;
  const cls = buttonClass({ variant, size, tone, loading, disabled }, className);
  const blocked = disabled || loading;
  const guard = (e: MouseEvent<HTMLElement>) => {
    if (blocked) {
      e.preventDefault();
      e.stopPropagation();
      return true;
    }
    return false;
  };
  const inner = (
    <>
      <span className="dq-btn__label">{children}</span>
      {loading !== undefined && (
        <span className="dq-btn__dots" aria-hidden="true">
          <span>.</span>
          <span>.</span>
          <span>.</span>
        </span>
      )}
    </>
  );
  const aria = { 'aria-disabled': disabled || undefined, 'aria-busy': loading || undefined };
  if (rest.href !== undefined) {
    const { onClick, ...a } = rest as AnchorHTMLAttributes<HTMLAnchorElement>;
    return (
      <a {...a} {...aria} className={cls} onClick={(e) => guard(e) || onClick?.(e)}>
        {inner}
      </a>
    );
  }
  const { onClick, type, ...b } = rest as ButtonHTMLAttributes<HTMLButtonElement>;
  return (
    <button {...b} {...aria} type={type ?? 'button'} className={cls} onClick={(e) => guard(e) || onClick?.(e)}>
      {inner}
    </button>
  );
}
