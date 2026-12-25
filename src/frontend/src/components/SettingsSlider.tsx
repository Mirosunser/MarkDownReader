import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { RotateCcw } from 'lucide-react';

interface SettingsSliderProps {
  label: string;
  hint?: string;
  value: number;
  defaultValue: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  disabled?: boolean;
  onChange: (value: number) => void;
}

function trimNumber(value: number, step: number): string {
  if (step < 0.1) return value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  if (step < 1) return value.toFixed(1).replace(/0+$/, '').replace(/\.$/, '');
  return String(Math.round(value));
}

function normalize(value: number, min: number, max: number, step: number): number {
  const clamped = Math.min(max, Math.max(min, value));
  const rounded = Math.round(clamped / step) * step;
  const precision = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  return Number(rounded.toFixed(precision));
}

export function SettingsSlider({
  label,
  hint,
  value,
  defaultValue,
  min,
  max,
  step,
  unit = '',
  disabled = false,
  onChange,
}: SettingsSliderProps) {
  const [draft, setDraft] = useState(trimNumber(value, step));
  useEffect(() => {
    setDraft(trimNumber(value, step));
  }, [value, step]);

  const percentage = max === min ? 0 : Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));
  const isModified = Math.abs(value - defaultValue) > step / 2;
  const inputId = `setting-${label.replace(/[^a-zA-Z0-9\u4e00-\u9fff]+/g, '-')}`;

  function commitDraft(raw: string) {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      setDraft(trimNumber(value, step));
      return;
    }
    const next = normalize(parsed, min, max, step);
    setDraft(trimNumber(next, step));
    onChange(next);
  }

  return (
    <div className={`settings-slider${disabled ? ' disabled' : ''}`}>
      <div className="settings-slider-label">
        <label htmlFor={inputId}>{label}</label>
        {hint && <span className="settings-slider-hint">{hint}</span>}
      </div>
      <div className="settings-slider-controls">
        <input
          className="settings-range"
          type="range"
          aria-label={label}
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          style={{ '--slider-pct': `${percentage}%` } as CSSProperties}
          onChange={(event) => onChange(normalize(Number(event.target.value), min, max, step))}
        />
        <div className={`settings-number${isModified ? ' modified' : ''}`}>
          <input
            id={inputId}
            type="number"
            aria-label={`${label}数值`}
            min={min}
            max={max}
            step={step}
            value={draft}
            disabled={disabled}
            onChange={(event) => {
              const raw = event.target.value;
              setDraft(raw);
              if (raw.trim() !== '') {
                const parsed = Number(raw);
                if (Number.isFinite(parsed)) onChange(normalize(parsed, min, max, step));
              }
            }}
            onBlur={() => commitDraft(draft)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commitDraft(draft);
                (event.currentTarget as HTMLInputElement).blur();
              }
            }}
          />
          {unit && <span className="settings-unit">{unit}</span>}
        </div>
        <button
          type="button"
          className="settings-reset-one"
          disabled={!isModified || disabled}
          title={`还原${label}`}
          aria-label={`还原${label}`}
          onClick={() => onChange(defaultValue)}
        >
          <RotateCcw size={14} />
        </button>
      </div>
    </div>
  );
}
