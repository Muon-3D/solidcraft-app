import type { ButtonHTMLAttributes, ComponentChildren } from 'preact'
import { Icon, type IconName } from './Icon.tsx'

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost'
  icon?: IconName
  /** Set for a button that shows only its icon. */
  label?: string
  children?: ComponentChildren
}

export function Button({ variant = 'secondary', icon, label, children, class: extra, ...rest }: Props) {
  return (
    <button type="button" {...rest} aria-label={label ?? rest['aria-label']} title={label ?? rest.title}
      class={`button ${variant}${children ? '' : ' round'}${extra ? ' ' + extra : ''}`}>
      {icon && <Icon name={icon} />}
      {children}
    </button>
  )
}
