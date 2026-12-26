import { Check } from 'lucide-react';

const IMPORT_STEPS = ['Chọn tài liệu', 'Gửi và xử lý', 'Kiểm tra kết quả'] as const;

export default function ImportSteps({ currentStep }: { currentStep: 0 | 1 | 2 }) {
  return (
    <ol className="import-stepper" aria-label="Các bước nhập tài liệu">
      {IMPORT_STEPS.map((label, index) => {
        const isDone = index < currentStep;
        const isCurrent = index === currentStep;
        const stateClass = isDone ? 'is-done' : isCurrent ? 'is-current' : 'is-upcoming';
        return (
          <li
            key={label}
            className={`import-step ${stateClass}`}
            aria-current={isCurrent ? 'step' : undefined}
          >
            <span className="import-step-indicator" aria-hidden="true">
              {isDone ? <Check size={14} strokeWidth={2.5} aria-hidden="true" /> : index + 1}
            </span>
            <span className="import-step-label">{label}</span>
            {index < IMPORT_STEPS.length - 1 && (
              <span className="step-connector" aria-hidden="true" />
            )}
          </li>
        );
      })}
    </ol>
  );
}
