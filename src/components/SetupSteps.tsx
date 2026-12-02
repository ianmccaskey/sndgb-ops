import React from 'react';
import { Check } from 'lucide-react';

/**
 * The step rail of a guided page: ordered steps, each done or still to do,
 * one of them open. A column beside the form on wide screens, a scrolling
 * strip above it on phones. Every step can be opened at any time; a step
 * that is waiting on an earlier one says so itself.
 */
export interface StepRailItem<K extends string> {
  key: K;
  label: string;
  done: boolean;
  /** a short amber note under the label, e.g. "unsaved changes" */
  note?: string;
  disabled?: boolean;
}

export function SetupSteps<K extends string>({ steps, active, onSelect, label }: {
  steps: StepRailItem<K>[]; active: K; onSelect: (key: K) => void; label: string;
}) {
  return (
    <nav aria-label={label}>
      <ol className="flex lg:flex-col gap-1 overflow-x-auto lg:overflow-visible pb-1 lg:pb-0">
        {steps.map((s, i) => {
          const current = s.key === active;
          return (
            <li key={s.key} className="shrink-0 lg:shrink">
              <button
                type="button"
                onClick={() => onSelect(s.key)}
                disabled={s.disabled}
                aria-current={current ? 'step' : undefined}
                className={`w-full flex items-center gap-2.5 rounded-md border px-2.5 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan-300 disabled:opacity-40 disabled:cursor-not-allowed ${
                  current ? 'border-cyan-300/50 bg-cyan-300/5' : 'border-transparent hover:bg-muted/40'}`}
              >
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                    s.done ? 'bg-emerald-400/15 text-emerald-300' : current ? 'bg-cyan-300/15 text-cyan-200' : 'bg-muted text-muted-foreground'}`}
                  aria-hidden="true"
                >
                  {s.done ? <Check className="h-3.5 w-3.5" /> : i + 1}
                </span>
                <span className="min-w-0">
                  <span className={`block whitespace-nowrap lg:whitespace-normal ${current ? 'font-semibold' : ''}`}>{s.label}</span>
                  <span className={`block text-[11px] leading-tight ${s.note ? 'text-amber-300' : 'text-muted-foreground'}`}>
                    {s.note ?? (s.done ? 'Done' : 'To do')}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
