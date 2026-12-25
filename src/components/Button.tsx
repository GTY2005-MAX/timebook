import { forwardRef } from 'react';
import type { ButtonHTMLAttributes } from 'react';

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: 'primary' | 'secondary' | 'danger' | 'ghost' | 'plain';
  small?: boolean;
  wide?: boolean;
};

export const Button = forwardRef<HTMLButtonElement, Props>(
  function Button({ className = '', tone = 'plain', small, wide, type = 'button', ...props }, ref) {
    return <button
      ref={ref}
      type={type}
      className={[
        'button',
        tone === 'plain' ? '' : `button--${tone}`,
        small ? 'button--small' : '',
        wide ? 'button--wide-mobile' : '',
        className,
      ].filter(Boolean).join(' ')}
      {...props}
    />;
  },
);
