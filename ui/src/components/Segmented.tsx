import { useId, type ReactNode } from 'react';

export interface SegmentedOption<T extends string> { value: T; label: string }

/** A radio group drawn as a segmented control: arrow keys, focus and screen-reader semantics come from native radio inputs. */
export function Segmented<T extends string>({ legend, value, options, onChange }: { legend: string; value: T; options: SegmentedOption<T>[]; onChange: (value: T) => void }): ReactNode {
  const name = useId();
  return (
    <fieldset style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
      <legend className="visually-hidden">{legend}</legend>
      <div className="segmented">
        {options.map((option) => (
          <label key={option.value}>
            <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
