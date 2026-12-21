import { forwardRef, type InputHTMLAttributes } from 'react'
import { Search, X } from 'lucide-react'
import { cn } from './cn'

export type InputSize = 'sm' | 'md'

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  inputSize?: InputSize
  invalid?: boolean
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { inputSize = 'md', invalid = false, className, ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      className={cn('ui-input', `ui-input--${inputSize}`, invalid && 'is-invalid', className)}
      {...props}
    />
  )
})

export interface SearchInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  inputSize?: InputSize
  containerClassName?: string
  onClear?: () => void
  clearLabel?: string
}

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  {
    inputSize = 'sm',
    containerClassName,
    className,
    value,
    onClear,
    clearLabel = '清空搜索',
    ...props
  },
  ref,
) {
  const hasValue = typeof value === 'string' ? value.length > 0 : Boolean(value)
  return (
    <div className={cn('ui-search-input', `ui-search-input--${inputSize}`, containerClassName)}>
      <Search size={14} className="ui-search-input-icon" aria-hidden="true" />
      <input
        ref={ref}
        type="text"
        value={value}
        className={cn('ui-search-input-field', className)}
        {...props}
      />
      {hasValue && onClear && (
        <button
          type="button"
          className="ui-search-input-clear"
          aria-label={clearLabel}
          onClick={onClear}
        >
          <X size={12} />
        </button>
      )}
    </div>
  )
})
